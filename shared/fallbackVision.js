import { SCHEMA_VERSION, clamp01 } from "./schema.js";

function exposureScore(brightness = 0.5) {
  return clamp01(1 - Math.abs(brightness - 0.52) * 1.8);
}

function inferScene(photo) {
  const name = `${photo.filename || ""}`.toLowerCase();
  if (photo.localMetrics?.likelyScreenshot || /screen|screenshot|img_\d+\.png/.test(name)) return "screenshot";
  if (/receipt|ticket|boarding|pass|menu|map/.test(name)) return "document";
  if (/food|dinner|lunch|breakfast|restaurant/.test(name)) return "food";
  if (/beach|sea|ocean/.test(name)) return "beach";
  if (/museum|gallery/.test(name)) return "museum";
  if (/train|plane|airport|bus/.test(name)) return "transit";
  return "other";
}

function fallbackStory(sceneType, reason) {
  const food = sceneType === "food";
  const transit = sceneType === "transit";
  const admin = sceneType === "document" || sceneType === "screenshot";
  return {
    visibleMoment: admin ? "trip paperwork or admin image" : food ? "food and table details" : transit ? "in-between travel moment" : "travel photo with limited local-only detail",
    peopleDescription: "",
    settingDescription: food ? "food stop or restaurant table" : transit ? "transit setting" : "",
    foodItems: food ? ["food"] : [],
    drinks: [],
    specificObjects: admin ? ["document"] : [],
    mood: admin ? "practical" : "uncertain",
    storyCaption: admin ? "Trip paperwork or a low-information admin image." : food ? "A food stop with table details." : reason
  };
}

export function buildFallbackVision(photo, reason = "Local fallback analysis") {
  const local = photo.localMetrics || photo.local || {};
  const sceneType = inferScene(photo);
  const sharpness = clamp01(local.blurScore ?? local.sharpness ?? 0.55);
  const exposure = exposureScore(local.brightness);
  const color = clamp01(local.saturation ?? 0.5);
  const composition = clamp01((sharpness * 0.45) + (exposure * 0.35) + (clamp01(local.contrast ?? 0.5) * 0.2));
  const lowInformation = clamp01(local.entropy ?? 0.5) < 0.18 || sceneType === "screenshot" || sceneType === "document";
  const aestheticScore = clamp01((sharpness * 0.35) + (composition * 0.3) + (exposure * 0.2) + (color * 0.15) - (lowInformation ? 0.2 : 0));
  const travelSignals = [];
  if (sceneType === "food") travelSignals.push("local_food");
  if (sceneType === "transit") travelSignals.push("transportation");
  if (sceneType === "document" || sceneType === "screenshot") travelSignals.push("ordinary_admin");
  if (!travelSignals.length) travelSignals.push("scenic_view");

  return {
    source: photo.fallbackSource || "fallback",
    fallbackReason: reason,
    schemaVersion: SCHEMA_VERSION,
    photoId: photo.clientPhotoId || photo.id,
    content: {
      sceneType,
      setting: "unknown",
      timeOfDay: "unknown",
      subjects: sceneType === "food" ? ["food"] : [],
      activities: [],
      notableObjects: [],
      travelSignals,
      locationHints: [],
      isScreenshotOrDocument: sceneType === "screenshot" || sceneType === "document"
    },
    people: {
      peopleCount: 0,
      facesVisible: false,
      mainFacesQuality: "unknown",
      poseQuality: "unknown",
      emotionalWarmth: 0.35
    },
    quality: {
      sharpness,
      exposure,
      composition,
      color,
      clutter: lowInformation ? 0.65 : 0.35,
      aestheticScore,
      issues: lowInformation ? ["low_information"] : ["none"]
    },
    curationSignals: {
      memoryValue: lowInformation ? 0.2 : clamp01(0.35 + aestheticScore * 0.45),
      uniqueness: photo.clusterSize && photo.clusterSize > 1 ? 0.35 : 0.62,
      recapUsefulness: lowInformation ? 0.15 : clamp01(0.4 + aestheticScore * 0.45),
      recommendedRole: lowInformation ? "probably_skip" : sceneType === "food" ? "food" : "supporting",
      skipLikelihood: lowInformation ? 0.82 : clamp01(0.42 - aestheticScore * 0.25),
      shortReason: reason
    },
    story: fallbackStory(sceneType, reason),
    caption: lowInformation ? "Administrative or low-information image." : "Trip photo analyzed with local fallback signals.",
    uncertainty: {
      confidence: lowInformation ? 0.52 : 0.58,
      needsHumanReview: true,
      uncertainFields: ["sceneType", "people", "caption"]
    }
  };
}
