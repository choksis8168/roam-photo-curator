import { clamp01 } from "./schema.js";

export const DEFAULT_MAX_AI_PHOTOS_PER_RUN = 40;

export function localCandidateScore(photo) {
  const local = photo.local || photo.localMetrics || {};
  const screenshotPenalty = local.likelyScreenshot ? 0.45 : 0;
  const veryLowQualityPenalty = isVeryLowQuality(photo) ? 0.28 : 0;
  return clamp01(
    0.22 * clamp01(local.blurScore ?? 0.45) +
    0.16 * clamp01(local.contrast ?? 0.45) +
    0.13 * clamp01(local.saturation ?? 0.45) +
    0.15 * clamp01(local.entropy ?? 0.45) +
    0.18 * clamp01(local.centerInterest ?? 0.45) +
    0.16 * clamp01(local.lowerInterest ?? 0.45) -
    screenshotPenalty -
    veryLowQualityPenalty
  );
}

export function isObviousAdmin(photo) {
  const local = photo.local || photo.localMetrics || {};
  const name = String(photo.filename || "").toLowerCase();
  return Boolean(local.likelyScreenshot || /screenshot|receipt|ticket|boarding|invoice|reservation/.test(name));
}

export function isVeryLowQuality(photo) {
  const local = photo.local || photo.localMetrics || {};
  return (local.blurScore ?? 0.5) < 0.14 ||
    (local.brightness ?? 0.5) < 0.08 ||
    (local.brightness ?? 0.5) > 0.94 ||
    ((local.entropy ?? 0.5) < 0.12 && (local.edgeCoverage ?? 0.4) < 0.16);
}

export function selectAiCandidates(photos, options = {}) {
  const maxPhotos = Math.max(1, options.maxPhotos || DEFAULT_MAX_AI_PHOTOS_PER_RUN);
  const alreadyOpenAi = new Set(options.alreadyOpenAiIds || []);
  const selected = new Map();
  const skipped = new Map();
  const duplicateLosers = new Set();
  const candidates = photos.filter((photo) => !photo.decodeError && !alreadyOpenAi.has(photo.id));
  const byCluster = groupBy(candidates, (photo) => photo.clusterId || photo.id);

  function add(photo, reason, priority = 0) {
    if (!photo || selected.has(photo.id) || alreadyOpenAi.has(photo.id)) return;
    if (isObviousAdmin(photo) && !photo.userOverride) return;
    selected.set(photo.id, { photo, reason, priority, score: localCandidateScore(photo) });
  }

  for (const cluster of byCluster.values()) {
    const ranked = cluster.slice().sort((a, b) => localCandidateScore(b) - localCandidateScore(a));
    const topCount = ranked.length > 4 ? 2 : 1;
    ranked.slice(0, topCount).forEach((photo, index) => {
      add(photo, index === 0 ? "Top local representative from a cluster." : "Second strong candidate from a larger cluster.", 80 - index);
    });
    ranked.slice(topCount).forEach((photo) => {
      duplicateLosers.add(photo.id);
      skipped.set(photo.id, "Skipped OpenAI analysis because this was a lower-ranked duplicate candidate.");
    });
  }

  for (const photo of candidates) {
    const score = localCandidateScore(photo);
    const status = photo.decision?.status;
    if (duplicateLosers.has(photo.id) && !photo.userOverride) continue;
    if (photo.userOverride === "keep" || status === "keep" || score >= 0.62) add(photo, "Likely keeper from local curation.", 95);
    if (photo.userOverride === "review" || status === "review" || (score >= 0.34 && score <= 0.56)) add(photo, "Close call worth vision analysis.", 90);
  }

  for (const dayPhotos of groupBy(candidates, (photo) => photo.dayKey || "trip").values()) {
    dayPhotos
      .filter((photo) => !duplicateLosers.has(photo.id) && !isObviousAdmin(photo) && !isVeryLowQuality(photo))
      .sort((a, b) => localCandidateScore(b) - localCandidateScore(a))
      .slice(0, 3)
      .forEach((photo) => add(photo, "Diverse day sample for story coverage.", 60));
  }

  const bounded = [...selected.values()]
    .sort((a, b) => b.priority - a.priority || b.score - a.score)
    .slice(0, maxPhotos);
  const selectedIds = new Set(bounded.map((item) => item.photo.id));

  for (const photo of candidates) {
    if (selectedIds.has(photo.id)) continue;
    if (!skipped.has(photo.id)) {
      if (isObviousAdmin(photo) && !photo.userOverride) skipped.set(photo.id, "Skipped OpenAI analysis because this looks like a screenshot or admin photo.");
      else if (isVeryLowQuality(photo)) skipped.set(photo.id, "Skipped OpenAI analysis because local quality signals were very low.");
      else skipped.set(photo.id, "Skipped OpenAI analysis to stay within the per-run AI budget.");
    }
  }

  return {
    candidates: bounded.map((item) => item.photo),
    selectedIds,
    reasons: new Map(bounded.map((item) => [item.photo.id, item.reason])),
    skippedReasons: skipped,
    maxPhotos
  };
}

function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}
