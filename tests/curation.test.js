import test from "node:test";
import assert from "node:assert/strict";
import { buildFallbackVision } from "../shared/fallbackVision.js";
import { curatePhotos, defaultPreferences, scorePhoto } from "../shared/curation.js";

function photo(id, clusterId, metrics, overrides = {}) {
  const vision = buildFallbackVision({
    id,
    filename: `${id}.jpg`,
    localMetrics: metrics
  });
  return {
    id,
    filename: `${id}.jpg`,
    dayKey: "2026-07-01",
    clusterId,
    local: metrics,
    vision,
    ...overrides
  };
}

test("curation keeps the strongest photo in a burst cluster", () => {
  const photos = [
    photo("soft", "c1", { blurScore: 0.2, brightness: 0.5, contrast: 0.4, saturation: 0.4, entropy: 0.5, likelyScreenshot: false }),
    photo("sharp", "c1", { blurScore: 0.9, brightness: 0.55, contrast: 0.6, saturation: 0.6, entropy: 0.7, likelyScreenshot: false })
  ];

  const curated = curatePhotos(photos, defaultPreferences);
  const sharp = curated.find((item) => item.id === "sharp");
  const soft = curated.find((item) => item.id === "soft");

  assert.equal(sharp.decision.status, "keep");
  assert.equal(soft.decision.status, "skip");
  assert.match(sharp.decision.explanation, /Kept/);
});

test("user overrides always win", () => {
  const photos = [
    photo("soft", "c1", { blurScore: 0.2, brightness: 0.5, contrast: 0.4, saturation: 0.4, entropy: 0.5, likelyScreenshot: false }, { userOverride: "keep" }),
    photo("sharp", "c1", { blurScore: 0.9, brightness: 0.55, contrast: 0.6, saturation: 0.6, entropy: 0.7, likelyScreenshot: false })
  ];

  const curated = curatePhotos(photos, defaultPreferences);
  assert.equal(curated.find((item) => item.id === "soft").decision.status, "keep");
});

test("duplicate clusters are automatically rejected instead of sent to review", () => {
  const photos = [
    photo("dup-a", "same-landmark", { blurScore: 0.78, brightness: 0.55, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false }),
    photo("dup-b", "same-landmark", { blurScore: 0.76, brightness: 0.54, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false }),
    photo("dup-c", "same-landmark", { blurScore: 0.74, brightness: 0.53, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false })
  ];

  const curated = curatePhotos(photos, defaultPreferences);
  const statuses = curated.map((item) => item.decision.status);

  assert.equal(statuses.filter((status) => status === "keep").length, 1);
  assert.equal(statuses.filter((status) => status === "skip").length, 2);
  assert.equal(statuses.includes("review"), false);
  assert.match(curated.find((item) => item.decision.status === "skip").decision.explanation, /near-duplicate|burst|represented/);
});

test("mildly soft duplicates are not labeled as blurry", () => {
  const photos = [
    photo("clear", "soft-pair", { blurScore: 0.62, brightness: 0.55, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false }),
    photo("usable-soft", "soft-pair", { blurScore: 0.31, brightness: 0.55, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false })
  ];
  photos[1].vision.quality.issues = ["motion_blur"];

  const curated = curatePhotos(photos, defaultPreferences);
  const rejected = curated.find((item) => item.id === "usable-soft");

  assert.equal(rejected.decision.status, "skip");
  assert.match(rejected.decision.explanation, /near-duplicate|burst|represented/);
  assert.doesNotMatch(rejected.decision.explanation, /blurry/);
});

test("duplicate keeper prefers stronger subject coverage over empty sky", () => {
  const sparseSky = photo("sky-heavy", "italy-landmark", {
    blurScore: 0.74,
    brightness: 0.58,
    contrast: 0.5,
    saturation: 0.55,
    entropy: 0.45,
    edgeCoverage: 0.22,
    centerInterest: 0.18,
    lowerInterest: 0.22,
    topSkyFraction: 0.72,
    aspectRatio: 0.66,
    likelyScreenshot: false
  });
  const composed = photo("better-composed", "italy-landmark", {
    blurScore: 0.72,
    brightness: 0.56,
    contrast: 0.52,
    saturation: 0.54,
    entropy: 0.62,
    edgeCoverage: 0.68,
    centerInterest: 0.66,
    lowerInterest: 0.7,
    topSkyFraction: 0.28,
    aspectRatio: 1.32,
    likelyScreenshot: false
  });
  for (const item of [sparseSky, composed]) {
    item.vision.content.sceneType = "landmark";
    item.vision.curationSignals.recommendedRole = "hero";
  }

  const curated = curatePhotos([sparseSky, composed], defaultPreferences);

  assert.equal(curated.find((item) => item.id === "better-composed").decision.status, "keep");
  assert.equal(curated.find((item) => item.id === "sky-heavy").decision.status, "skip");
  assert.match(curated.find((item) => item.id === "sky-heavy").decision.explanation, /near-duplicate|burst|represented/);
});

test("skip explanation only mentions blur past a clear threshold", () => {
  const mildlySoft = photo("mild", "solo-soft", {
    blurScore: 0.27,
    brightness: 0.5,
    contrast: 0.42,
    saturation: 0.42,
    entropy: 0.42,
    likelyScreenshot: false
  });
  mildlySoft.vision.quality.issues = ["motion_blur"];
  mildlySoft.vision.curationSignals.skipLikelihood = 0.9;
  mildlySoft.vision.curationSignals.recapUsefulness = 0.25;

  const extremelySoft = photo("blurred", "solo-blur", {
    blurScore: 0.12,
    brightness: 0.5,
    contrast: 0.35,
    saturation: 0.35,
    entropy: 0.35,
    likelyScreenshot: false
  });
  extremelySoft.vision.quality.issues = ["motion_blur"];
  extremelySoft.vision.curationSignals.skipLikelihood = 0.9;
  extremelySoft.vision.curationSignals.recapUsefulness = 0.25;

  const curated = curatePhotos([mildlySoft, extremelySoft], defaultPreferences);

  assert.equal(curated.find((item) => item.id === "mild").decision.status, "skip");
  assert.doesNotMatch(curated.find((item) => item.id === "mild").decision.explanation, /blur/i);
  assert.match(curated.find((item) => item.id === "blurred").decision.explanation, /blurry/i);
});

test("OpenAI-skipped duplicate metadata is explained as duplicate before blur", () => {
  const keeper = photo("keeper", "duplicate-story", {
    blurScore: 0.72,
    brightness: 0.55,
    contrast: 0.5,
    saturation: 0.5,
    entropy: 0.65,
    likelyScreenshot: false
  });
  const duplicate = photo("duplicate", "duplicate-story", {
    blurScore: 0.18,
    brightness: 0.55,
    contrast: 0.5,
    saturation: 0.5,
    entropy: 0.6,
    likelyScreenshot: false
  });
  duplicate.vision.quality.issues = ["motion_blur"];
  duplicate.vision.story = {
    storyCaption: "Skipped OpenAI analysis because this was a lower-ranked duplicate candidate."
  };
  duplicate.vision.curationSignals.shortReason = "Skipped OpenAI analysis because this was a lower-ranked duplicate candidate.";

  const curated = curatePhotos([keeper, duplicate], defaultPreferences);
  const rejected = curated.find((item) => item.id === "duplicate");

  assert.equal(rejected.decision.status, "skip");
  assert.match(rejected.decision.explanation, /near-duplicate|lower-ranked|burst|represented/i);
  assert.doesNotMatch(rejected.decision.explanation, /^Suggested skip: extremely blurry/i);
});

test("catastrophic duplicate blur still keeps duplicate as the first explanation", () => {
  const keeper = photo("keeper-clear", "catastrophic-duplicate", {
    blurScore: 0.8,
    brightness: 0.55,
    contrast: 0.5,
    saturation: 0.5,
    entropy: 0.65,
    likelyScreenshot: false
  });
  const blurredDuplicate = photo("duplicate-blur", "catastrophic-duplicate", {
    blurScore: 0.05,
    brightness: 0.55,
    contrast: 0.5,
    saturation: 0.5,
    entropy: 0.45,
    likelyScreenshot: false
  });
  blurredDuplicate.vision.quality.issues = ["motion_blur"];

  const curated = curatePhotos([keeper, blurredDuplicate], defaultPreferences);
  const rejected = curated.find((item) => item.id === "duplicate-blur");

  assert.equal(rejected.decision.status, "skip");
  assert.match(rejected.decision.explanation, /^Suggested skip: near-duplicate/i);
  assert.match(rejected.decision.explanation, /blurry/i);
});

test("user override explanation makes the manual choice explicit", () => {
  const photos = [
    photo("candidate", "override-pair", { blurScore: 0.74, brightness: 0.55, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false }, { userOverride: "skip" }),
    photo("other", "override-pair", { blurScore: 0.72, brightness: 0.55, contrast: 0.5, saturation: 0.5, entropy: 0.6, likelyScreenshot: false })
  ];

  const curated = curatePhotos(photos, defaultPreferences);
  const overridden = curated.find((item) => item.id === "candidate");

  assert.equal(overridden.decision.status, "skip");
  assert.equal(overridden.decision.source, "user");
  assert.match(overridden.decision.explanation, /User chose reject/);
});

test("unconverted HEIC photos stay review instead of quality rejection", () => {
  const heic = photo("iphone-heic", "heic-1", {
    blurScore: 0.1,
    brightness: 0.5,
    contrast: 0.3,
    saturation: 0.3,
    entropy: 0.2,
    likelyScreenshot: false
  }, {
    needsManualConversion: true
  });
  heic.vision.source = "unsupported_heic";
  heic.vision.caption = "HEIC photo needs conversion before analysis.";
  heic.vision.curationSignals.skipLikelihood = 0.05;

  const curated = curatePhotos([heic], defaultPreferences);
  const result = curated[0];

  assert.equal(result.decision.status, "review");
  assert.doesNotMatch(result.decision.explanation, /blurry|low recap|bad/i);
});

test("learned keep preferences nudge matching photos upward", () => {
  const food = photo("pasta", "food-1", { blurScore: 0.62, brightness: 0.54, contrast: 0.5, saturation: 0.6, entropy: 0.62, likelyScreenshot: false });
  food.vision.content.sceneType = "food";
  food.vision.content.travelSignals = ["local_food"];
  food.vision.curationSignals.recommendedRole = "food";

  const base = scorePhoto(food, defaultPreferences);
  const learned = scorePhoto(food, {
    ...defaultPreferences,
    learnedSignals: {
      food: { weight: 1, keepCount: 4, rejectCount: 0, count: 4 },
      "scene:food": { weight: 0.6, keepCount: 3, rejectCount: 0, count: 3 }
    }
  });

  assert.ok(learned > base);
});

test("learned rejection preferences nudge screenshots downward", () => {
  const screenshot = photo("receipt", "doc-1", { blurScore: 0.68, brightness: 0.7, contrast: 0.5, saturation: 0.2, entropy: 0.48, likelyScreenshot: true });
  screenshot.vision.content.isScreenshotOrDocument = true;
  screenshot.vision.quality.aestheticScore = 0.8;
  screenshot.vision.quality.composition = 0.75;
  screenshot.vision.curationSignals.memoryValue = 0.7;
  screenshot.vision.curationSignals.uniqueness = 0.65;
  screenshot.vision.curationSignals.recapUsefulness = 0.65;

  const base = scorePhoto(screenshot, defaultPreferences);
  const learned = scorePhoto(screenshot, {
    ...defaultPreferences,
    learnedSignals: {
      screenshots: { weight: -1, keepCount: 0, rejectCount: 4, count: 4 }
    }
  });

  assert.ok(learned < base);
});
