import test from "node:test";
import assert from "node:assert/strict";
import { selectAiCandidates } from "../shared/aiSelection.js";
import { buildFallbackVision } from "../shared/fallbackVision.js";
import { validatePhotoVision } from "../shared/schema.js";

function photo(id, clusterId, metrics = {}, overrides = {}) {
  return {
    id,
    filename: `${id}.jpg`,
    dayKey: "2026-07-01",
    capturedAt: "2026-07-01T12:00:00.000Z",
    clusterId,
    local: {
      blurScore: 0.62,
      brightness: 0.52,
      contrast: 0.48,
      saturation: 0.48,
      entropy: 0.5,
      edgeCoverage: 0.48,
      centerInterest: 0.48,
      lowerInterest: 0.48,
      likelyScreenshot: false,
      ...metrics
    },
    decision: { status: "skip", confidence: 0.7 },
    ...overrides
  };
}

test("100 clustered photos select a bounded AI subset", () => {
  const photos = Array.from({ length: 100 }, (_, index) => photo(`p${index}`, `cluster-${Math.floor(index / 5)}`, {
    centerInterest: 0.35 + (index % 5) * 0.08,
    lowerInterest: 0.35 + (index % 5) * 0.07
  }));

  const selection = selectAiCandidates(photos, { maxPhotos: 40 });

  assert.ok(selection.candidates.length <= 40);
  assert.ok(selection.candidates.length < photos.length);
});

test("obvious duplicate losers are not selected for OpenAI", () => {
  const photos = [
    photo("best", "c1", { centerInterest: 0.82, lowerInterest: 0.8 }),
    photo("middle", "c1", { centerInterest: 0.48, lowerInterest: 0.46 }),
    photo("loser", "c1", { centerInterest: 0.2, lowerInterest: 0.18 })
  ];

  const selection = selectAiCandidates(photos, { maxPhotos: 3 });

  assert.ok(selection.selectedIds.has("best"));
  assert.equal(selection.selectedIds.has("loser"), false);
  assert.match(selection.skippedReasons.get("loser"), /lower-ranked duplicate/);
});

test("close calls are selected for OpenAI", () => {
  const close = photo("close-call", "solo", {
    blurScore: 0.45,
    contrast: 0.35,
    saturation: 0.35,
    entropy: 0.36,
    centerInterest: 0.34,
    lowerInterest: 0.34
  }, {
    decision: { status: "review", confidence: 0.52 }
  });

  const selection = selectAiCandidates([close], { maxPhotos: 1 });

  assert.ok(selection.selectedIds.has("close-call"));
  assert.match(selection.reasons.get("close-call"), /Close call|Top local/);
});

test("non-AI photos can receive schema-compatible local_skipped metadata", () => {
  const result = buildFallbackVision({
    id: "skipped",
    clientPhotoId: "skipped",
    filename: "skipped.jpg",
    fallbackSource: "local_skipped",
    localMetrics: {
      blurScore: 0.52,
      brightness: 0.5,
      contrast: 0.45,
      saturation: 0.45,
      entropy: 0.42,
      likelyScreenshot: false
    }
  }, "Skipped OpenAI analysis because this was a lower-ranked duplicate candidate.");

  assert.equal(result.source, "local_skipped");
  assert.equal(validatePhotoVision(result).ok, true);
});
