import test from "node:test";
import assert from "node:assert/strict";
import { applyPreferenceSignal, emptyPreferenceProfile, feedbackTags, preferenceObservations } from "../shared/preferenceMemory.js";
import { buildFallbackVision } from "../shared/fallbackVision.js";

function photo(overrides = {}) {
  const vision = buildFallbackVision({
    id: "p1",
    filename: "p1.jpg",
    localMetrics: { blurScore: 0.6, brightness: 0.5, contrast: 0.5, saturation: 0.5, entropy: 0.5, likelyScreenshot: false }
  });
  return {
    id: "p1",
    filename: "p1.jpg",
    local: { likelyScreenshot: false },
    vision,
    ...overrides
  };
}

test("reject note about eyes closed becomes explicit rejection memory", () => {
  const profile = applyPreferenceSignal(emptyPreferenceProfile(), photo(), "skip", "my eyes are closed");
  const observations = preferenceObservations(profile).join(" ");

  assert.deepEqual(feedbackTags("my eyes are closed", "skip"), ["note:eyes_closed"]);
  assert.match(observations, /reject photos where eyes are closed/i);
});

test("keep note about great group photo becomes explicit positive memory", () => {
  const groupPhoto = photo();
  groupPhoto.vision.content.sceneType = "group_photo";
  groupPhoto.vision.people.peopleCount = 4;

  const profile = applyPreferenceSignal(emptyPreferenceProfile(), groupPhoto, "keep", "great group photo with friends");
  const observations = preferenceObservations(profile).join(" ");

  assert.match(observations, /keep group photos with friends/i);
});
