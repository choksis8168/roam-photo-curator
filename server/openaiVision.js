import { config } from "./env.js";
import { buildFallbackVision } from "../shared/fallbackVision.js";
import { photoVisionJsonSchema, validatePhotoVision } from "../shared/schema.js";

function imageDataUrl(photo) {
  const data = photo.thumbnailDataUrl || photo.thumbnailBase64 || "";
  if (data.startsWith("data:")) return data;
  const mime = photo.mimeType || "image/jpeg";
  return `data:${mime};base64,${data}`;
}

function extractJsonFromResponse(payload) {
  if (payload.output_parsed) return payload.output_parsed;
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (content.parsed) return content.parsed;
      if (content.type === "output_text" && content.text) {
        return JSON.parse(content.text);
      }
    }
  }
  if (payload.output_text) return JSON.parse(payload.output_text);
  throw new Error("No structured output returned");
}

async function withTimeout(promise, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await promise(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response, body, attempt) {
  const retryAfter = Number.parseFloat(response.headers.get("retry-after") || "");
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const textMatch = String(body || "").match(/try again in\s+(\d+(?:\.\d+)?)s/i);
  if (textMatch) return Number.parseFloat(textMatch[1]) * 1000;
  return config.retryBaseMs * Math.pow(2, attempt);
}

export async function analyzePhotoWithOpenAI(photo) {
  if (!config.openaiApiKey) {
    return buildFallbackVision(photo, "OPENAI_API_KEY is not configured");
  }

  // The model extracts per-photo facts only. Final keep/skip decisions stay in
  // deterministic app code so they remain testable, explainable, and overridable.
  const rateLimitWaits = [];
  for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
    try {
      const response = await withTimeout((signal) => fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        signal,
        headers: {
          "Authorization": `Bearer ${config.openaiApiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: config.openaiVisionModel,
          input: [
            {
              role: "system",
              content: [
                {
                  type: "input_text",
                  text: [
                    "You analyze a compressed travel photo thumbnail for album curation.",
                    "Return only structured metadata matching the schema.",
                    "Do not decide final keep/skip status.",
                    "Do not identify people by name or infer sensitive attributes.",
                    "Base your answer on visible image content plus the provided local metrics.",
                    "Be concrete and visual: describe people/group/candid moments, food items if identifiable, restaurant/cafe/table details, city streets, landmark details, transit moments, activities, notable objects, mood, setting, and time of day.",
                    "Use sceneType other only when no more specific scene type fits. Do not overuse scenic_view when the photo visibly contains people, food, restaurants, city streets, transit, documents, or landmarks.",
                    "Fill subjects, activities, notableObjects, and travelSignals with specific visible evidence. If food is visible but the exact dish is unclear, say food, plates, drinks, or table details instead of inventing a dish.",
                    "Populate story with story-worthy concrete details for recap prose: visibleMoment, peopleDescription, settingDescription, foodItems, drinks, specificObjects, mood, and storyCaption.",
                    "Examples: if visible, capture smiling group selfie, friends/people smiling, wine in hand, drinks or glasses, pasta, gnocchi, plates, restaurant table, cafe setting, river, bridge, city backdrop, street scene, landmark view, transit platform, tickets, or getting from one place to another.",
                    "Do not infer names, exact relationships, sensitive traits, or exact location unless visibly supported. Use cautious words like people, group, friends-like group, restaurant table, river, bridge, or city backdrop.",
                    "Location hints must come only from visible signs, recognizable landmarks, or provided filename/date context; leave them empty when uncertain."
                  ].join(" ")
                }
              ]
            },
            {
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: JSON.stringify({
                    photoId: photo.clientPhotoId || photo.id,
                    filename: photo.filename,
                    capturedAt: photo.capturedAt,
                    localMetrics: photo.localMetrics || {}
                  })
                },
                {
                  type: "input_image",
                  image_url: imageDataUrl(photo),
                  detail: config.openaiImageDetail
                }
              ]
            }
          ],
          text: {
            format: {
              type: "json_schema",
              name: "photo_vision",
              strict: true,
              schema: photoVisionJsonSchema
            }
          }
        })
      }), config.timeoutMs);

      if (!response.ok) {
        const body = await response.text();
        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < config.maxRetries) {
          const waitMs = retryDelayMs(response, body, attempt);
          if (response.status === 429) {
            rateLimitWaits.push({
              photoId: photo.clientPhotoId || photo.id,
              waitMs,
              attempt: attempt + 1
            });
          }
          await sleep(waitMs);
          continue;
        }
        throw new Error(`OpenAI ${response.status}: ${body.slice(0, 240)}`);
      }

      const payload = await response.json();
      const parsed = extractJsonFromResponse(payload);
      parsed.source = "openai";
      parsed.model = config.openaiVisionModel;
      // Treat schema validation as part of the API boundary. A malformed model
      // response degrades to fallback metadata instead of breaking the review UI.
      const validation = validatePhotoVision(parsed);
      if (!validation.ok) {
        throw new Error(`OpenAI schema mismatch: ${validation.errors.join(", ")}`);
      }
      if (rateLimitWaits.length) parsed.rateLimitWaits = rateLimitWaits;
      return parsed;
    } catch (error) {
      if (attempt < config.maxRetries) {
        await sleep(config.retryBaseMs * Math.pow(2, attempt));
        continue;
      }
      const fallback = buildFallbackVision(photo, `OpenAI unavailable after retries: ${error.message}`);
      if (rateLimitWaits.length) fallback.rateLimitWaits = rateLimitWaits;
      return fallback;
    }
  }
  return buildFallbackVision(photo, "OpenAI unavailable");
}

export async function analyzeBatch(photos) {
  const results = new Array(photos.length);
  let cursor = 0;

  // Small worker pool keeps ~100-photo analysis moving without stampeding the
  // OpenAI API or making one failed photo block the whole batch.
  async function worker() {
    while (cursor < photos.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await analyzePhotoWithOpenAI(photos[index]);
    }
  }

  const workerCount = Math.max(1, Math.min(config.concurrency, photos.length || 1));
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}
