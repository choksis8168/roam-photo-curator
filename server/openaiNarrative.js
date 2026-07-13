import { config } from "./env.js";
import { buildFallbackTripStory, sanitizeTripStory, storyMetadataForOpenAI, tripStoryJsonSchema } from "../shared/narrative.js";

function extractJsonFromResponse(payload) {
  if (payload.output_parsed) return payload.output_parsed;
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (content.parsed) return content.parsed;
      if (content.type === "output_text" && content.text) return JSON.parse(content.text);
    }
  }
  if (payload.output_text) return JSON.parse(payload.output_text);
  throw new Error("No structured story returned");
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

export async function buildTripStory(photos, options = {}) {
  const fallback = buildFallbackTripStory(photos, options);
  if (!config.openaiApiKey) return { source: "fallback", story: fallback };

  try {
    const metadata = storyMetadataForOpenAI(photos, options);
    const response = await withTimeout((signal) => fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      signal,
      headers: {
        "Authorization": `Bearer ${config.openaiApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: config.openaiNarrativeModel,
        input: [
          {
            role: "system",
            content: [
              {
                type: "input_text",
                text: [
                  "You write concise travel recap prose from structured photo metadata only.",
                  "Do not invent cities, countries, landmarks, activities, or facts that are not in the metadata.",
                  "Never mention implementation details, model names, fallback, schema fields, internal labels, or curation jargon.",
                  "If location hints are weak, omit location and write from visible people, food, objects, setting, mood, and sequence.",
                  "Use concrete per-photo story fields when available: smiling group moments, wine in hand, river or bridge backdrop, pasta, gnocchi, wine glasses, plates, restaurant table, cafe setting, street scene, landmark view, or transit details.",
                  "Return only JSON matching the schema."
                ].join(" ")
              }
            ]
          },
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: JSON.stringify(metadata)
              }
            ]
          }
        ],
        text: {
          format: {
            type: "json_schema",
            name: "trip_story",
            strict: true,
            schema: tripStoryJsonSchema
          }
        }
      })
    }), config.timeoutMs);

    if (!response.ok) throw new Error(`OpenAI ${response.status}: ${(await response.text()).slice(0, 240)}`);
    const parsed = extractJsonFromResponse(await response.json());
    return { source: "openai", story: sanitizeTripStory(parsed, photos) };
  } catch (error) {
    return { source: "fallback", story: fallback, error: error.message };
  }
}
