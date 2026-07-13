import { clamp01 } from "./schema.js";

export const defaultPreferences = {
  people: 0.65,
  scenery: 0.6,
  food: 0.45,
  landmarks: 0.7,
  candidMoments: 0.65,
  maxPhotosPerDay: 18,
  allowMultiplePerCluster: true
};

function roleBoost(photo, preferences) {
  const vision = photo.vision || {};
  const scene = vision.content?.sceneType;
  const role = vision.curationSignals?.recommendedRole;
  let boost = 0;
  if ((role === "people" || scene === "portrait" || scene === "group_photo" || scene === "selfie") && preferences.people) boost += preferences.people * 0.08;
  if (["landscape", "beach", "mountain", "city"].includes(scene) && preferences.scenery) boost += preferences.scenery * 0.07;
  if ((role === "food" || scene === "food" || scene === "restaurant") && preferences.food) boost += preferences.food * 0.06;
  if (scene === "landmark" && preferences.landmarks) boost += preferences.landmarks * 0.08;
  if (vision.people?.emotionalWarmth > 0.65 && preferences.candidMoments) boost += preferences.candidMoments * 0.06;
  return boost;
}

export function preferenceTags(photo) {
  const vision = photo.vision || {};
  const content = vision.content || {};
  const role = vision.curationSignals?.recommendedRole;
  const scene = content.sceneType;
  const travelSignals = content.travelSignals || [];
  const tags = new Set();

  if (scene) tags.add(`scene:${scene}`);
  if (role) tags.add(`role:${role}`);
  if (content.isScreenshotOrDocument || photo.local?.likelyScreenshot || photo.localMetrics?.likelyScreenshot) tags.add("screenshots");
  if ((vision.people?.peopleCount || 0) > 0 || ["portrait", "group_photo", "selfie"].includes(scene)) tags.add("people");
  if (role === "food" || ["food", "restaurant"].includes(scene) || travelSignals.includes("local_food")) tags.add("food");
  if (scene === "landmark" || travelSignals.includes("landmark")) tags.add("landmarks");
  if (["landscape", "beach", "mountain", "city"].includes(scene) || travelSignals.includes("scenic_view")) tags.add("scenery");
  if (role === "detail") tags.add("details");
  if (role === "hero") tags.add("hero");

  return [...tags];
}

function learnedPreferenceBoost(photo, preferences) {
  const learnedSignals = preferences.learnedSignals || {};
  let boost = 0;
  for (const tag of preferenceTags(photo)) {
    boost += (learnedSignals[tag]?.weight || 0) * 0.035;
  }
  return Math.max(-0.12, Math.min(0.12, boost));
}

function issuePenalty(photo) {
  const vision = photo.vision || {};
  const local = photo.local || photo.localMetrics || {};
  let penalty = 0;
  if (vision.content?.isScreenshotOrDocument || local.likelyScreenshot) penalty += 0.34;
  if (isActuallyBlurry(photo)) penalty += 0.08;
  if (vision.quality?.issues?.includes("underexposed") || vision.quality?.issues?.includes("overexposed")) penalty += 0.08;
  if (vision.curationSignals?.skipLikelihood > 0.7) penalty += 0.16;
  return penalty;
}

export function scorePhoto(photo, preferences = defaultPreferences) {
  const local = photo.local || photo.localMetrics || {};
  const vision = photo.vision || {};
  const quality = vision.quality || {};
  const signals = vision.curationSignals || {};
  // Scoring blends local image quality with model-derived travel/memory signals.
  // Preference boosts are intentionally small: they steer taste without hiding
  // obvious quality problems or duplicate penalties.
  const base =
    0.07 * clamp01(local.blurScore ?? quality.sharpness ?? 0.5) +
    0.08 * clamp01(local.contrast ?? 0.5) +
    0.08 * clamp01(local.saturation ?? quality.color ?? 0.5) +
    0.17 * clamp01(quality.aestheticScore ?? 0.5) +
    0.14 * clamp01(quality.composition ?? 0.5) +
    0.18 * clamp01(signals.memoryValue ?? 0.5) +
    0.14 * clamp01(signals.uniqueness ?? 0.5) +
    0.14 * clamp01(signals.recapUsefulness ?? 0.5);
  return clamp01(base + roleBoost(photo, preferences) + learnedPreferenceBoost(photo, preferences) - issuePenalty(photo));
}

function duplicateKeeperScore(photo, preferences = defaultPreferences) {
  const local = photo.local || photo.localMetrics || {};
  const vision = photo.vision || {};
  const quality = vision.quality || {};
  const scene = vision.content?.sceneType || "";
  const peopleCount = vision.people?.peopleCount || 0;
  const scenicScene = ["landscape", "city", "landmark", "beach", "mountain", "museum"].includes(scene);
  const foodScene = scene === "food" || scene === "restaurant" || vision.curationSignals?.recommendedRole === "food";
  const peopleScene = peopleCount > 0 || ["portrait", "group_photo", "selfie"].includes(scene);
  const aspectRatio = local.aspectRatio || 1;
  const landscapeBonus = scenicScene && aspectRatio > 1.2 ? 0.05 : 0;
  const portraitPenalty = scenicScene && aspectRatio < 0.72 && (local.topSkyFraction ?? 0) > 0.35 ? 0.05 : 0;
  const emptySkyPenalty = scenicScene ? clamp01(((local.topSkyFraction ?? 0) - 0.42) * 0.26) : 0;
  const coverageBonus =
    0.11 * clamp01(local.edgeCoverage ?? 0.45) +
    0.10 * clamp01(local.centerInterest ?? 0.45) +
    0.06 * clamp01(local.lowerInterest ?? 0.45);
  const foodBonus = foodScene ? 0.10 * clamp01(local.edgeCoverage ?? 0.5) + 0.05 * clamp01(local.entropy ?? 0.5) : 0;
  const peopleBonus = peopleScene ? 0.08 * clamp01(vision.people?.emotionalWarmth ?? 0.5) + 0.06 * clamp01(quality.composition ?? 0.5) : 0;
  const issueCost = issuePenalty(photo) * 0.55;

  return clamp01(
    scorePhoto(photo, preferences) * 0.62 +
    coverageBonus +
    foodBonus +
    peopleBonus +
    landscapeBonus -
    portraitPenalty -
    emptySkyPenalty -
    issueCost
  );
}

function strongestDrivers(photo) {
  const drivers = [];
  const vision = photo.vision || {};
  const local = photo.local || {};
  if ((local.blurScore ?? vision.quality?.sharpness ?? 0) > 0.72) drivers.push("sharp image");
  if ((vision.quality?.composition ?? 0) > 0.7) drivers.push("strong composition");
  if ((vision.people?.peopleCount ?? 0) > 0) drivers.push("people moment");
  if ((vision.curationSignals?.uniqueness ?? 0) > 0.7) drivers.push("adds variety");
  if ((vision.content?.travelSignals || []).includes("landmark")) drivers.push("landmark context");
  if ((vision.content?.travelSignals || []).includes("local_food")) drivers.push("local food detail");
  if (!drivers.length) drivers.push("best available local and vision signals");
  return drivers.slice(0, 3);
}

function isActuallyBlurry(photo) {
  const vision = photo.vision || {};
  const local = photo.local || photo.localMetrics || {};
  const sharpness = local.blurScore ?? vision.quality?.sharpness ?? 0.5;
  const modelBlurIssue = vision.quality?.issues?.includes("motion_blur") || vision.quality?.issues?.includes("out_of_focus");
  return sharpness < 0.16 || (sharpness < 0.24 && modelBlurIssue) || ((vision.quality?.sharpness ?? 0.5) < 0.22 && modelBlurIssue);
}

function isCatastrophicallyBlurry(photo) {
  const vision = photo.vision || {};
  const local = photo.local || photo.localMetrics || {};
  const sharpness = local.blurScore ?? vision.quality?.sharpness ?? 0.5;
  const modelBlurIssue = vision.quality?.issues?.includes("motion_blur") || vision.quality?.issues?.includes("out_of_focus");
  return sharpness < 0.08 || (sharpness < 0.12 && modelBlurIssue) || ((vision.quality?.sharpness ?? 0.5) < 0.12 && modelBlurIssue);
}

function duplicateAnalysisReason(photo) {
  const vision = photo.vision || {};
  return [
    vision.story?.storyCaption,
    vision.curationSignals?.shortReason,
    vision.fallbackReason
  ].filter(Boolean).join(" ");
}

function wasSkippedAsDuplicateCandidate(photo) {
  return /duplicate|lower-ranked|lower ranked|burst|near-duplicate|near duplicate/i.test(duplicateAnalysisReason(photo));
}

function primarySkipReason(photo, cluster = [], context = {}) {
  const vision = photo.vision || {};
  const local = photo.local || {};
  const clusteredSkip = cluster.length > 1 || wasSkippedAsDuplicateCandidate(photo);
  if (vision.content?.isScreenshotOrDocument || local.likelyScreenshot) return "screenshot/document";
  if (clusteredSkip) {
    if (isCatastrophicallyBlurry(photo)) return "near-duplicate of a stronger frame; this one is also very blurry";
    if (isActuallyBlurry(photo)) return "near-duplicate of a stronger frame; this one is a little softer";
    if (context.rank > 1) return "lower-ranked frame in a burst; another photo better represents the moment";
    if ((vision.curationSignals?.uniqueness ?? 0.5) < 0.45 || (vision.curationSignals?.recapUsefulness ?? 0.5) < 0.5) return "similar moment already represented in the recap";
    return "near-duplicate of a stronger frame from the same moment";
  }
  if (isActuallyBlurry(photo)) return "extremely blurry";
  if (vision.quality?.issues?.includes("underexposed")) return "too dark";
  if (vision.quality?.issues?.includes("overexposed")) return "too bright";
  if ((vision.curationSignals?.skipLikelihood ?? 0) > 0.65) return "low recap value";
  if ((vision.curationSignals?.recapUsefulness ?? 0.5) < 0.42) return "less useful for the recap than stronger nearby images";
  return "less useful than stronger nearby images";
}

export function explainDecision(photo, cluster = [], status = "review", score = 0, context = {}) {
  const drivers = strongestDrivers(photo);
  const clusterText = cluster.length > 1 ? ` in a cluster of ${cluster.length}` : "";
  const confidence = Math.max(0.35, Math.min(0.96, 0.45 + score * 0.45 + ((photo.vision?.uncertainty?.confidence ?? 0.55) - 0.5) * 0.2));
  if (status === "keep") {
    const reason = cluster.length > 1 ? "best of duplicates" : drivers[0];
    return {
      confidence,
      reasons: [reason, ...drivers.slice(0, 2)],
      explanation: `Kept: ${reason}.`
    };
  }
  if (status === "skip") {
    const issue = primarySkipReason(photo, cluster, context);
    return {
      confidence: cluster.length > 1 ? Math.max(confidence, 0.78) : confidence,
      reasons: [issue],
      explanation: `Suggested skip: ${issue}.`
    };
  }
  return {
    confidence: Math.min(confidence, 0.72),
    reasons: ["close call", ...drivers.slice(0, 2)],
    explanation: `Review: uncertain choice${clusterText}.`
  };
}

export function curatePhotos(photos, preferences = defaultPreferences) {
  const byCluster = new Map();
  for (const photo of photos) {
    const key = photo.clusterId || photo.id;
    if (!byCluster.has(key)) byCluster.set(key, []);
    byCluster.get(key).push(photo);
  }

  const next = photos.map((photo) => ({ ...photo, score: scorePhoto(photo, preferences) }));
  const lookup = new Map(next.map((photo) => [photo.id, photo]));

  for (const cluster of byCluster.values()) {
    // Curation happens cluster-first: pick the strongest burst/duplicate member
    // and automatically reject weaker near-duplicates.
    const scored = cluster
      .map((photo) => {
        const nextPhoto = lookup.get(photo.id);
        nextPhoto.duplicateScore = duplicateKeeperScore(nextPhoto, preferences);
        return nextPhoto;
      })
      .sort((a, b) => b.duplicateScore - a.duplicateScore || b.score - a.score);
    const top = scored[0];
    const runner = scored[1];
    const keepCount = preferences.allowMultiplePerCluster && scored.length > 4 && runner && differentRole(top, runner) && runner.score > 0.68 ? 2 : 1;

    scored.forEach((photo, index) => {
      let status = index < keepCount ? "keep" : "skip";
      if (scored.length === 1 && photo.score < 0.34) status = "skip";
      if (scored.length === 1 && photo.score >= 0.34 && photo.score < 0.43 && !photo.vision?.content?.isScreenshotOrDocument) status = "review";
      if (photo.needsManualConversion || photo.vision?.source === "unsupported_heic") status = "review";
      if (photo.userOverride) status = photo.userOverride;
      const decision = explainDecision(photo, scored, status, photo.score, { rank: index + 1, keepCount });
      photo.decision = {
        status,
        confidence: decision.confidence,
        explanation: photo.userOverride ? `User chose ${status === "skip" ? "reject" : status}; original suggestion was ${decision.explanation}` : decision.explanation,
        reasons: decision.reasons,
        uncertainty: photo.vision?.uncertainty?.uncertainFields || [],
        source: photo.userOverride ? "user" : "deterministic"
      };
    });
  }

  return applyDayCaps(next, preferences);
}

function differentRole(a, b) {
  return a.vision?.curationSignals?.recommendedRole !== b.vision?.curationSignals?.recommendedRole ||
    a.vision?.content?.sceneType !== b.vision?.content?.sceneType;
}

function applyDayCaps(photos, preferences) {
  const days = new Map();
  for (const photo of photos) {
    if (!days.has(photo.dayKey)) days.set(photo.dayKey, []);
    days.get(photo.dayKey).push(photo);
  }
  for (const dayPhotos of days.values()) {
    // Day caps keep the recap from becoming another unedited photo dump. User
    // overrides are preserved, so this only softens automatic decisions.
    const autoKeeps = dayPhotos
      .filter((photo) => photo.decision?.status === "keep" && !photo.userOverride)
      .sort((a, b) => b.score - a.score);
    const overflow = autoKeeps.slice(preferences.maxPhotosPerDay || 18);
    for (const photo of overflow) {
      const decision = explainDecision(photo, [photo], "review", photo.score);
      photo.decision = {
        status: "review",
        confidence: decision.confidence,
        explanation: "Moved to review to keep the day recap focused.",
        reasons: ["day cap", ...decision.reasons.slice(0, 1)],
        uncertainty: ["day-level diversity"],
        source: "deterministic"
      };
    }
  }
  return photos;
}
