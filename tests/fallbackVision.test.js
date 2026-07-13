import test from "node:test";
import assert from "node:assert/strict";
import { buildFallbackVision } from "../shared/fallbackVision.js";
import { validatePhotoVision } from "../shared/schema.js";

test("fallback vision returns schema-compatible metadata", () => {
  const result = buildFallbackVision({
    id: "p1",
    filename: "beach.jpg",
    localMetrics: {
      blurScore: 0.8,
      brightness: 0.55,
      contrast: 0.5,
      saturation: 0.6,
      entropy: 0.7,
      likelyScreenshot: false
    }
  });

  assert.equal(result.photoId, "p1");
  assert.equal(result.source, "fallback");
  assert.equal(validatePhotoVision(result).ok, true);
});

test("fallback marks screenshots as low usefulness", () => {
  const result = buildFallbackVision({
    id: "p2",
    filename: "Screenshot.png",
    localMetrics: {
      blurScore: 0.6,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.2,
      entropy: 0.1,
      likelyScreenshot: true
    }
  });

  assert.equal(result.content.isScreenshotOrDocument, true);
  assert.equal(result.curationSignals.recommendedRole, "probably_skip");
  assert.ok(result.curationSignals.skipLikelihood > 0.7);
});
