import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const envPath = path.join(root, ".env");

if (fs.existsSync(envPath)) {
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const [key, ...rest] = trimmed.split("=");
    if (!process.env[key]) {
      process.env[key] = rest.join("=").trim().replace(/^['"]|['"]$/g, "");
    }
  }
}

function intEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const config = {
  port: intEnv("PORT", 3000),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  // Configurable by design. Update via .env after checking current OpenAI docs.
  openaiVisionModel: process.env.OPENAI_VISION_MODEL || "gpt-5.5",
  openaiNarrativeModel: process.env.OPENAI_NARRATIVE_MODEL || process.env.OPENAI_VISION_MODEL || "gpt-5.5",
  openaiImageDetail: process.env.OPENAI_IMAGE_DETAIL || "high",
  concurrency: intEnv("OPENAI_ANALYSIS_CONCURRENCY", 1),
  maxRetries: intEnv("OPENAI_ANALYSIS_MAX_RETRIES", 2),
  retryBaseMs: intEnv("OPENAI_ANALYSIS_RETRY_BASE_MS", 1000),
  maxPhotosPerRun: intEnv("OPENAI_MAX_PHOTOS_PER_RUN", 40),
  timeoutMs: intEnv("OPENAI_ANALYSIS_TIMEOUT_MS", 30000),
  thumbnailLongEdge: intEnv("THUMBNAIL_LONG_EDGE", 1280)
};
