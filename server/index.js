import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./env.js";
import { analyzeBatch } from "./openaiVision.js";
import { buildTripStory } from "./openaiNarrative.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg"
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function loadSharp() {
  try {
    return (await import("sharp")).default;
  } catch (error) {
    throw new Error(`sharp is unavailable. Run npm install so image conversion dependencies are installed. ${error.message}`);
  }
}

async function loadHeicConvert() {
  try {
    const mod = await import("heic-convert");
    return mod.default || mod;
  } catch (error) {
    throw new Error(`heic-convert is unavailable. Run npm install so HEIC fallback conversion is installed. ${error.message}`);
  }
}

async function resizeJpegThumbnail(jpegBuffer, longEdge, sharp) {
  const image = sharp(jpegBuffer, { limitInputPixels: 80_000_000 }).rotate();
  const metadata = await image.metadata();
  const width = metadata.width || longEdge;
  const height = metadata.height || longEdge;
  const scale = Math.min(1, longEdge / Math.max(width, height));
  const output = await image
    .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "inside" })
    .jpeg({ quality: 78 })
    .toBuffer();
  const outputMetadata = await sharp(output).metadata();
  return {
    thumbnailDataUrl: `data:image/jpeg;base64,${output.toString("base64")}`,
    width: outputMetadata.width || Math.round(width * scale),
    height: outputMetadata.height || Math.round(height * scale)
  };
}

async function convertHeicToJpegThumbnail({ dataUrl, longEdge = 1280 }) {
  // Browser File objects for HEIC are inconsistent: iPhone exports often arrive
  // as image/heic, while edited/lowercase .heic files can have an empty MIME
  // type. FileReader then emits data:;base64,..., so do not require a MIME
  // subtype here.
  const match = String(dataUrl || "").match(/^data:[^;]*;base64,(.+)$/);
  if (!match) throw new Error("Invalid HEIC payload.");
  const input = Buffer.from(match[1], "base64");
  if (input.length > 35 * 1024 * 1024) throw new Error("HEIC file is too large to convert in this demo.");

  const sharp = await loadSharp();
  try {
    const image = sharp(input, { limitInputPixels: 80_000_000 }).rotate();
    const output = await image.resize(longEdge, longEdge, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
    const outputMetadata = await sharp(output).metadata();
    return {
      thumbnailDataUrl: `data:image/jpeg;base64,${output.toString("base64")}`,
      width: outputMetadata.width || longEdge,
      height: outputMetadata.height || longEdge,
      converter: "sharp"
    };
  } catch (sharpError) {
    try {
      const convert = await loadHeicConvert();
      const jpeg = Buffer.from(await convert({ buffer: input, format: "JPEG", quality: 0.78 }));
      const resized = await resizeJpegThumbnail(jpeg, longEdge, sharp);
      return { ...resized, converter: "heic-convert" };
    } catch (fallbackError) {
      throw new Error(`sharp failed (${sharpError.message}); heic-convert failed (${fallbackError.message})`);
    }
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  // The browser imports a few pure shared modules for schema/fallback/curation
  // parity with tests and backend code; everything else is served from public/.
  const baseDir = requested.startsWith("/shared/") ? root : publicDir;
  const target = path.normalize(path.join(baseDir, requested));
  const allowed = requested.startsWith("/shared/")
    ? target.startsWith(path.join(root, "shared"))
    : target.startsWith(publicDir);
  if (!allowed) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(target, (error, body) => {
    if (error) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(target)] || "application/octet-stream" });
    res.end(body);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, app: "trip-photo-curator" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/convert/heic/status") {
      try {
        const sharp = await loadSharp();
        sendJson(res, 200, {
          available: true,
          formats: sharp.format?.heif || null,
          fallback: "heic-convert",
          detail: sharp.format?.heif?.input?.buffer ? "sharp can attempt HEIC/HEIF buffer input; heic-convert is available as fallback" : "sharp is installed, but HEIC buffer support may depend on libvips; heic-convert is available as fallback"
        });
      } catch (error) {
        sendJson(res, 200, { available: false, error: error.message });
      }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/ai/status") {
      sendJson(res, 200, {
        configured: Boolean(config.openaiApiKey),
        mode: config.openaiApiKey ? "openai_available" : "fallback_only",
        model: config.openaiApiKey ? config.openaiVisionModel : null,
        detail: config.openaiImageDetail,
        thumbnailLongEdge: config.thumbnailLongEdge,
        concurrency: config.concurrency,
        maxPhotosPerRun: config.maxPhotosPerRun,
        maxRetries: config.maxRetries
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/ai/analyze-batch") {
      const body = await readJson(req);
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (photos.length > 150) {
        sendJson(res, 413, { error: "Batch too large for the one-day version. Try 150 photos or fewer." });
        return;
      }
      const results = await analyzeBatch(photos);
      sendJson(res, 200, {
        mode: config.openaiApiKey ? (results.some((item) => item.source === "fallback") ? "mixed" : "openai") : "fallback",
        model: config.openaiApiKey ? config.openaiVisionModel : null,
        detail: config.openaiImageDetail,
        thumbnailLongEdge: config.thumbnailLongEdge,
        concurrency: config.concurrency,
        results,
        rateLimitWaits: results.flatMap((item) => item.rateLimitWaits || []),
        errors: results
          .filter((item) => item.source === "fallback" && item.fallbackReason?.startsWith("OpenAI unavailable"))
          .map((item) => ({ photoId: item.photoId, code: "fallback", message: item.fallbackReason, retryable: true }))
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/convert/heic") {
      const body = await readJson(req);
      try {
        const result = await convertHeicToJpegThumbnail({
          dataUrl: body.dataUrl,
          longEdge: Number(body.longEdge) || config.thumbnailLongEdge
        });
        sendJson(res, 200, result);
      } catch (error) {
        sendJson(res, 422, {
          error: "HEIC conversion failed.",
          detail: error.message || "Unknown conversion error."
        });
      }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/ai/story") {
      const body = await readJson(req);
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (photos.length > 150) {
        sendJson(res, 413, { error: "Too many keeper photos for story generation." });
        return;
      }
      const result = await buildTripStory(photos, { reviewedCount: body.reviewedCount });
      sendJson(res, 200, {
        mode: result.source,
        model: result.source === "openai" ? config.openaiNarrativeModel : null,
        story: result.story,
        error: result.error || null
      });
      return;
    }
    serveStatic(req, res);
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(config.port, () => {
  console.log(`Trip Photo Curator running at http://localhost:${config.port}`);
});
