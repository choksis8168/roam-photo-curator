import { buildFallbackVision } from "/shared/fallbackVision.js";
import { isHeicFile, isImageCandidate } from "/shared/fileTypes.js";
import { selectAiCandidates } from "/shared/aiSelection.js";
import { curatePhotos, defaultPreferences } from "/shared/curation.js";
import { buildFallbackTripStory, friendlyScene, photoStoryCaption, sanitizeTripStory } from "/shared/narrative.js";
import { applyPreferenceSignal, emptyPreferenceProfile, friendlyTag, preferenceObservations } from "/shared/preferenceMemory.js";

const PREFERENCE_STORAGE_KEY = "roam.preferenceProfile.v1";

const state = {
  photos: [],
  selectedPhotoId: null,
  aiStatus: null,
  lastBatchStatus: null,
  preferenceProfile: emptyPreferenceProfile(),
  learnedMessage: "",
  preferences: { ...defaultPreferences },
  progress: {
    total: 0,
    imported: 0,
    thumbnailsReady: 0,
    localAnalyzed: 0,
    aiQueued: 0,
    aiSelected: 0,
    aiAnalyzed: 0,
    fallbackAnalyzed: 0,
    localSkipped: 0,
    heicConverted: 0,
    heicNeedsConversion: 0,
    curated: 0,
    waitMessage: "",
    stage: "ready"
  }
};

const el = {
  dropzone: document.querySelector("#dropzone"),
  fileInput: document.querySelector("#fileInput"),
  multiInput: document.querySelector("#multiInput"),
  folderButton: document.querySelector("#folderButton"),
  filesButton: document.querySelector("#filesButton"),
  aiStatus: document.querySelector("#aiStatus"),
  progressLabel: document.querySelector("#progressLabel"),
  progressCounts: document.querySelector("#progressCounts"),
  progressBar: document.querySelector("#progressBar"),
  dayNav: document.querySelector("#dayNav"),
  timeline: document.querySelector("#timeline"),
  reviewQueue: document.querySelector("#reviewQueue"),
  summary: document.querySelector("#summary"),
  exportButton: document.querySelector("#exportButton"),
  rerunButton: document.querySelector("#rerunButton"),
  reanalyzeButton: document.querySelector("#reanalyzeButton"),
  analyzeMoreButton: document.querySelector("#analyzeMoreButton"),
  resetMemoryButton: document.querySelector("#resetMemoryButton"),
  preferenceMemoryList: document.querySelector("#preferenceMemoryList"),
  learnedToast: document.querySelector("#learnedToast")
};

const prefInputs = {
  people: document.querySelector("#prefPeople"),
  scenery: document.querySelector("#prefScenery"),
  food: document.querySelector("#prefFood"),
  landmarks: document.querySelector("#prefLandmarks"),
  maxPhotosPerDay: document.querySelector("#prefMax")
};

init();

// Main browser pipeline:
// import originals locally, derive small thumbnails/metrics, ask the backend for
// structured vision metadata, then run deterministic curation in the browser.
async function init() {
  state.preferenceProfile = loadPreferenceProfile();
  bindEvents();
  await loadAiStatus();
  render();
}

function bindEvents() {
  el.folderButton.addEventListener("click", () => el.fileInput.click());
  el.filesButton.addEventListener("click", () => el.multiInput.click());
  el.fileInput.addEventListener("change", (event) => handleFiles([...event.target.files]));
  el.multiInput.addEventListener("change", (event) => handleFiles([...event.target.files]));
  el.dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    el.dropzone.classList.add("drag");
  });
  el.dropzone.addEventListener("dragleave", () => el.dropzone.classList.remove("drag"));
  el.dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    el.dropzone.classList.remove("drag");
    handleFiles([...event.dataTransfer.files]);
  });
  el.exportButton.addEventListener("click", exportRecap);
  el.rerunButton.addEventListener("click", () => {
    readPreferences();
    runCuration();
    el.progressLabel.textContent = "Preferences applied to existing analysis.";
    render();
  });
  el.reanalyzeButton.addEventListener("click", reanalyzeVision);
  el.analyzeMoreButton?.addEventListener("click", analyzeMoreWithAI);
  el.resetMemoryButton.addEventListener("click", () => {
    resetPreferenceMemory();
    if (state.photos.length) runCuration();
    render();
  });
  for (const input of Object.values(prefInputs)) {
    input.addEventListener("input", () => {
      readPreferences();
      if (state.photos.length) {
        runCuration();
        render();
      }
    });
  }
}

async function loadAiStatus() {
  try {
    const response = await fetch("/api/ai/status");
    state.aiStatus = await response.json();
  } catch {
    state.aiStatus = { configured: false, mode: "fallback_only" };
  }
}

async function handleFiles(files) {
  const images = files.filter(isImageCandidate);
  if (!images.length) {
    el.progressLabel.textContent = "No supported image files found. Roam accepts JPG, PNG, WebP, HEIC, and HEIF.";
    el.progressCounts.textContent = `${files.length} file${files.length === 1 ? "" : "s"} ignored`;
    return;
  }
  state.photos.forEach((photo) => URL.revokeObjectURL(photo.objectUrl));
  state.progress = freshProgress(images.length);
  state.photos = images.map((file, index) => {
    const capturedAt = inferDate(file);
    return {
      id: stablePhotoId(file, index),
      filename: file.webkitRelativePath || file.name,
      file,
      objectUrl: URL.createObjectURL(file),
      capturedAt,
      dayKey: dayKey(capturedAt),
      local: {},
      vision: null,
      clusterId: null,
      decision: { status: "review", confidence: 0.5, explanation: "Waiting for analysis.", reasons: [], uncertainty: [], source: "deterministic" }
    };
  });
  state.selectedPhotoId = state.photos[0]?.id || null;
  updateProgress({ total: state.photos.length, imported: state.photos.length, stage: "import" });
  render();
  try {
    await processPhotos();
  } catch (error) {
    updateProgress({ stage: "ready" });
    el.progressLabel.textContent = `Stopped after an unexpected error: ${error.message}`;
  }
}

async function processPhotos() {
  updateProgress({ stage: "local" });
  renderProgress();
  // Originals never leave the browser. This pass creates the compact analysis
  // payload: thumbnail data URL, rough quality metrics, and a visual hash.
  await runWithConcurrency(state.photos, 4, async (photo) => {
    try {
      const prepared = await preparePhoto(photo);
      Object.assign(photo, prepared);
    } catch (error) {
      const local = fallbackLocalMetrics(photo.file);
      const heic = isHeicFile(photo.file);
      const technicalReason = error?.message || "Unknown decode error";
      const message = heic
        ? `HEIC conversion failed: ${technicalReason}`
        : `Browser could not decode this image: ${technicalReason}`;
      Object.assign(photo, {
        local,
        decodeError: technicalReason,
        conversionError: heic ? technicalReason : null,
        needsManualConversion: heic,
        thumbnailDataUrl: makePlaceholderThumbnail(photo.filename, heic ? "HEIC" : "Unsupported", heic ? "Needs conversion" : "Unsupported"),
        vision: heic
          ? buildHeicNeedsConversionVision(photo, local, technicalReason)
          : buildFallbackVision({ ...photo, localMetrics: local, clientPhotoId: photo.id }, message)
      });
      if (heic) updateProgress({ heicNeedsConversion: state.progress.heicNeedsConversion + 1 });
      updateProgress({ fallbackAnalyzed: state.progress.fallbackAnalyzed + 1 });
    }
    updateProgress({
      thumbnailsReady: state.progress.thumbnailsReady + 1,
      localAnalyzed: state.progress.localAnalyzed + 1
    });
    renderProgress();
  });

  clusterPhotos();
  assignLocalFallbackMetadata("Local-first metadata before selective AI analysis.");
  runCuration();
  await analyzeWithBackend();
  refineClustersWithVision();
  updateProgress({ stage: "curation" });
  renderProgress();
  runCuration();
  updateProgress({ stage: "ready", curated: state.photos.length });
  render();
}

async function preparePhoto(photo) {
  if (isHeicFile(photo.file)) {
    const converted = await convertHeicForAnalysis(photo);
    if (converted) return converted;
  }
  const bitmap = await withTimeout(createImageBitmap(photo.file), 8000, `Timed out decoding ${shortName(photo.filename)}`);
  const thumbnail = await makeThumbnail(bitmap, state.aiStatus?.thumbnailLongEdge || 1280);
  const metrics = computeMetrics(thumbnail.imageData, bitmap.width, bitmap.height, photo.file);
  bitmap.close?.();
  return {
    thumbnailDataUrl: thumbnail.dataUrl,
    local: metrics
  };
}

async function convertHeicForAnalysis(photo) {
  const dataUrl = await fileToDataUrl(photo.file);
  let response;
  try {
    response = await fetch("/api/convert/heic", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: photo.filename,
        dataUrl,
        longEdge: state.aiStatus?.thumbnailLongEdge || 1280
      })
    });
  } catch (error) {
    throw new Error(`Could not reach HEIC conversion endpoint: ${error.message}`);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail ? ` (${payload.detail})` : "";
    throw new Error(`${payload.error || "HEIC conversion failed"}${detail}`);
  }
  if (!payload.thumbnailDataUrl) throw new Error("HEIC conversion returned no JPEG thumbnail.");
  const imageData = await imageDataFromDataUrl(payload.thumbnailDataUrl);
  updateProgress({ heicConverted: state.progress.heicConverted + 1 });
  return {
    thumbnailDataUrl: payload.thumbnailDataUrl,
    local: {
      ...computeMetrics(imageData, payload.width || imageData.width, payload.height || imageData.height, photo.file),
      convertedFromHeic: true
    },
    convertedFromHeic: true,
    conversionError: null,
    needsManualConversion: false
  };
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("Could not read HEIC file"));
    reader.readAsDataURL(file);
  });
}

async function imageDataFromDataUrl(dataUrl) {
  const image = new Image();
  image.decoding = "async";
  image.src = dataUrl;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function makeThumbnail(bitmap, longEdge) {
  const scale = Math.min(1, longEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.78),
    imageData,
    width,
    height
  };
}

function computeMetrics(imageData, originalWidth, originalHeight, file) {
  const data = imageData.data;
  const luminance = [];
  let brightness = 0;
  let saturation = 0;
  const bins = new Array(16).fill(0);
  let skyLikePixels = 0;
  let topSkyLikePixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luminance.push(luma);
    brightness += luma;
    saturation += max === 0 ? 0 : (max - min) / max;
    bins[Math.min(15, Math.floor(luma * 16))] += 1;
    const pixelIndex = i / 4;
    const y = Math.floor(pixelIndex / imageData.width);
    const skyLike = b > r * 1.08 && b > g * 1.02 && luma > 0.42;
    if (skyLike) {
      skyLikePixels += 1;
      if (y < imageData.height * 0.55) topSkyLikePixels += 1;
    }
  }
  const pixels = luminance.length || 1;
  brightness /= pixels;
  saturation /= pixels;
  const contrast = Math.sqrt(luminance.reduce((sum, value) => sum + Math.pow(value - brightness, 2), 0) / pixels) * 2;
  // A lightweight sharpness proxy: more neighboring luminance change generally
  // means a crisper image. It is deliberately simple for fast client-side use.
  let edge = 0;
  let edgePixels = 0;
  let centerEdgePixels = 0;
  let lowerEdgePixels = 0;
  const width = imageData.width;
  for (let y = 1; y < imageData.height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const i = y * width + x;
      const localEdge = Math.abs(luminance[i] - luminance[i - 1]) + Math.abs(luminance[i] - luminance[i - width]);
      edge += localEdge;
      if (localEdge > 0.08) {
        edgePixels += 1;
        if (x > width * 0.2 && x < width * 0.8 && y > imageData.height * 0.18 && y < imageData.height * 0.82) centerEdgePixels += 1;
        if (y > imageData.height * 0.35) lowerEdgePixels += 1;
      }
    }
  }
  const blurScore = clamp(edge / (pixels * 0.11));
  const sampledPixels = Math.max(1, Math.floor((imageData.width - 2) / 2) * Math.floor((imageData.height - 2) / 2));
  let entropy = 0;
  for (const count of bins) {
    if (!count) continue;
    const p = count / pixels;
    entropy -= p * Math.log2(p);
  }
  entropy = clamp(entropy / 4);
  return {
    width: originalWidth,
    height: originalHeight,
    aspectRatio: originalWidth / Math.max(1, originalHeight),
    fileSizeBytes: file.size,
    capturedAtSource: "fileModified",
    blurScore,
    brightness: clamp(brightness),
    contrast: clamp(contrast),
    saturation: clamp(saturation),
    entropy,
    edgeCoverage: clamp(edgePixels / sampledPixels * 3.2),
    centerInterest: clamp(centerEdgePixels / sampledPixels * 5),
    lowerInterest: clamp(lowerEdgePixels / sampledPixels * 3.2),
    skyFraction: clamp(skyLikePixels / pixels),
    topSkyFraction: clamp(topSkyLikePixels / Math.max(1, Math.floor(imageData.width * imageData.height * 0.55))),
    perceptualHash: averageHash(imageData),
    likelyScreenshot: isLikelyScreenshot(file, originalWidth, originalHeight)
  };
}

function averageHash(imageData) {
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 8;
  const temp = document.createElement("canvas");
  temp.width = imageData.width;
  temp.height = imageData.height;
  temp.getContext("2d").putImageData(imageData, 0, 0);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(temp, 0, 0, 8, 8);
  const small = ctx.getImageData(0, 0, 8, 8).data;
  const values = [];
  for (let i = 0; i < small.length; i += 4) {
    values.push(0.2126 * small[i] + 0.7152 * small[i + 1] + 0.0722 * small[i + 2]);
  }
  const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.map((value) => (value >= avg ? "1" : "0")).join("");
}

function assignLocalFallbackMetadata(defaultReason) {
  for (const photo of state.photos) {
    if (photo.decodeError || photo.vision?.source === "openai") continue;
    photo.vision = buildFallbackVision({
      ...photo,
      fallbackSource: "local_skipped",
      localMetrics: photo.local,
      clientPhotoId: photo.id
    }, defaultReason);
  }
}

function markLocalSkipped(selection) {
  let count = 0;
  for (const photo of state.photos) {
    if (photo.decodeError || selection.selectedIds.has(photo.id) || photo.vision?.source === "openai") continue;
    const reason = selection.skippedReasons.get(photo.id) || "Skipped OpenAI analysis to stay within the per-run AI budget.";
    photo.vision = buildFallbackVision({
      ...photo,
      fallbackSource: "local_skipped",
      localMetrics: photo.local,
      clientPhotoId: photo.id
    }, reason);
    count += 1;
  }
  return count;
}

async function analyzeWithBackend(options = {}) {
  const alreadyOpenAiIds = options.onlyUnanalyzed ? state.photos.filter((photo) => photo.vision?.source === "openai").map((photo) => photo.id) : [];
  const maxPhotos = options.maxPhotos || state.aiStatus?.maxPhotosPerRun || 40;
  const selection = selectAiCandidates(state.photos, { maxPhotos, alreadyOpenAiIds });
  const candidates = selection.candidates;
  const localSkipped = markLocalSkipped(selection);
  updateProgress({
    stage: "ai",
    aiQueued: candidates.length,
    aiSelected: candidates.length,
    localSkipped,
    fallbackAnalyzed: state.photos.filter((photo) => photo.decodeError || (photo.vision?.source === "local_skipped" && !selection.selectedIds.has(photo.id))).length,
    waitMessage: ""
  });
  renderProgress();

  if (!candidates.length) {
    state.lastBatchStatus = {
      mode: state.aiStatus?.configured ? "local_skipped" : "fallback",
      model: state.aiStatus?.model || null,
      detail: state.aiStatus?.detail || null,
      thumbnailLongEdge: state.aiStatus?.thumbnailLongEdge || null
    };
    return;
  }

  const chunks = chunk(candidates, 6);
  for (const group of chunks) {
    try {
      // The backend owns the OpenAI key. If OpenAI is unavailable, it returns
      // schema-compatible fallback metadata so the rest of the app is unchanged.
      const response = await fetch("/api/ai/analyze-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          photos: group.map((photo) => ({
            clientPhotoId: photo.id,
            filename: photo.filename,
            mimeType: "image/jpeg",
            capturedAt: photo.capturedAt,
            thumbnailDataUrl: photo.thumbnailDataUrl,
            localMetrics: photo.local,
            clusterSize: state.photos.filter((item) => item.clusterId === photo.clusterId).length,
            selectionReason: selection.reasons.get(photo.id) || "Selected for OpenAI analysis."
          }))
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || `API ${response.status}`);
      state.lastBatchStatus = {
        mode: payload.mode || "unknown",
        model: payload.model || state.aiStatus?.model || null,
        detail: payload.detail || state.aiStatus?.detail || null,
        thumbnailLongEdge: payload.thumbnailLongEdge || state.aiStatus?.thumbnailLongEdge || null
      };
      if ((payload.rateLimitWaits || []).length) {
        const wait = payload.rateLimitWaits.at(-1);
        const seconds = Math.max(1, Math.round((wait.waitMs || 0) / 1000));
        updateProgress({ waitMessage: `OpenAI rate limit hit — waited ${seconds}s, then retried.` });
      }
      for (const result of payload.results || []) {
        const photo = state.photos.find((item) => item.id === result.photoId);
        if (photo) {
          photo.vision = result;
          if (result.source === "fallback" || result.source === "local_skipped") updateProgress({ fallbackAnalyzed: state.progress.fallbackAnalyzed + 1 });
          else updateProgress({ aiAnalyzed: state.progress.aiAnalyzed + 1 });
        }
      }
    } catch (error) {
      state.lastBatchStatus = {
        mode: "fallback",
        model: state.aiStatus?.model || null,
        detail: state.aiStatus?.detail || null,
        thumbnailLongEdge: state.aiStatus?.thumbnailLongEdge || null
      };
      for (const photo of group) {
        photo.vision = buildFallbackVision({ ...photo, localMetrics: photo.local, clientPhotoId: photo.id }, `Browser fallback after API error: ${error.message}`);
        updateProgress({ fallbackAnalyzed: state.progress.fallbackAnalyzed + 1 });
      }
    }
    render();
  }
}

async function reanalyzeVision() {
  if (!state.photos.length) {
    el.progressLabel.textContent = "Upload photos before running AI analysis.";
    return;
  }
  await loadAiStatus();
  el.reanalyzeButton.disabled = true;
  el.rerunButton.disabled = true;
  state.progress.aiAnalyzed = 0;
  state.progress.aiSelected = 0;
  state.progress.localSkipped = 0;
  state.progress.fallbackAnalyzed = state.photos.filter((photo) => photo.decodeError).length;
  state.photos.forEach((photo) => {
    if (!photo.decodeError) {
      photo.vision = null;
      photo.decision = { status: "review", confidence: 0.5, explanation: "Waiting for fresh vision analysis.", reasons: [], uncertainty: [], source: "deterministic" };
    }
  });
  try {
    assignLocalFallbackMetadata("Local-first metadata before fresh selective AI analysis.");
    runCuration();
    await analyzeWithBackend();
    refineClustersWithVision();
    updateProgress({ stage: "curation" });
    renderProgress();
    runCuration();
    updateProgress({ stage: "ready", curated: state.photos.length });
    el.progressLabel.textContent = state.aiStatus?.configured ? "AI vision re-analysis complete." : "Fallback re-analysis complete; OpenAI is not configured.";
  } finally {
    el.reanalyzeButton.disabled = false;
    el.rerunButton.disabled = false;
    render();
  }
}

async function analyzeMoreWithAI() {
  if (!state.photos.length) {
    el.progressLabel.textContent = "Upload photos before requesting more AI analysis.";
    return;
  }
  await loadAiStatus();
  el.analyzeMoreButton.disabled = true;
  el.reanalyzeButton.disabled = true;
  el.rerunButton.disabled = true;
  try {
    await analyzeWithBackend({ onlyUnanalyzed: true, maxPhotos: Math.min(12, state.aiStatus?.maxPhotosPerRun || 40) });
    refineClustersWithVision();
    updateProgress({ stage: "curation" });
    renderProgress();
    runCuration();
    updateProgress({ stage: "ready", curated: state.photos.length });
    el.progressLabel.textContent = state.aiStatus?.configured ? "Additional AI analysis complete." : "No OpenAI key configured; kept local fallback metadata.";
  } finally {
    el.analyzeMoreButton.disabled = false;
    el.reanalyzeButton.disabled = false;
    el.rerunButton.disabled = false;
    render();
  }
}

function clusterPhotos() {
  const byDay = groupBy(state.photos, (photo) => photo.dayKey);
  for (const photos of byDay.values()) {
    photos.sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));
    let clusterIndex = 0;
    for (let i = 0; i < photos.length; i += 1) {
      const current = photos[i];
      if (i === 0) {
        current.clusterId = `${current.dayKey}-c${clusterIndex}`;
        continue;
      }
      const previous = photos[i - 1];
      const seconds = Math.abs(new Date(current.capturedAt) - new Date(previous.capturedAt)) / 1000;
      const hashDistance = hamming(current.local.perceptualHash, previous.local.perceptualHash);
      // Burst/duplicate grouping uses either time proximity or visual similarity.
      // This favors useful review clusters without needing a heavy image library.
      if (seconds <= 90 || hashDistance <= 10) {
        current.clusterId = previous.clusterId;
      } else {
        clusterIndex += 1;
        current.clusterId = `${current.dayKey}-c${clusterIndex}`;
      }
    }
  }
}

function refineClustersWithVision() {
  const byDay = groupBy(state.photos, (photo) => photo.dayKey);
  for (const photos of byDay.values()) {
    const clusters = [];
    for (const photo of photos) {
      const match = clusters.find((cluster) => cluster.some((candidate) => sameSemanticMoment(photo, candidate)));
      if (match) match.push(photo);
      else clusters.push([photo]);
    }
    clusters.forEach((cluster, index) => {
      const clusterId = `${cluster[0].dayKey}-v${index}`;
      cluster.forEach((photo) => {
        photo.clusterId = clusterId;
      });
    });
  }
}

function sameSemanticMoment(a, b) {
  if (a.decodeError || b.decodeError) return false;
  const timeGap = Math.abs(new Date(a.capturedAt) - new Date(b.capturedAt)) / 1000;
  const hashDistance = hamming(a.local?.perceptualHash, b.local?.perceptualHash);
  if (timeGap <= 120 || hashDistance <= 12) return true;

  const aVision = a.vision || {};
  const bVision = b.vision || {};
  const sameScene = aVision.content?.sceneType && aVision.content?.sceneType === bVision.content?.sceneType;
  const objectOverlap = overlapRatio(semanticTokens(aVision), semanticTokens(bVision));
  const locationOverlap = overlapRatio(aVision.content?.locationHints || [], bVision.content?.locationHints || []);
  const bothPeopleMoments = isPeopleMoment(aVision) && isPeopleMoment(bVision);
  const closePeopleBurst = sameScene && timeGap <= 300;
  const samePeopleSetup = bothPeopleMoments &&
    peopleCountsAreCompatible(aVision.people?.peopleCount, bVision.people?.peopleCount) &&
    (
      closePeopleBurst ||
      objectOverlap >= 0.28 ||
      locationOverlap >= 0.35 ||
      hashDistance <= 24
    );

  if (samePeopleSetup) return true;

  return Boolean(
    sameScene &&
    (
      objectOverlap >= 0.55 ||
      locationOverlap >= 0.5 ||
      samePeopleSetup ||
      (aVision.content?.sceneType === "landmark" && objectOverlap >= 0.35)
    )
  );
}

function semanticTokens(vision) {
  const content = vision.content || {};
  const story = vision.story || {};
  return [
    ...(content.subjects || []),
    ...(content.notableObjects || []),
    ...(content.activities || []),
    ...(content.locationHints || []),
    ...(content.travelSignals || []),
    story.visibleMoment,
    story.peopleDescription,
    story.settingDescription,
    story.mood,
    story.storyCaption,
    ...(story.foodItems || []),
    ...(story.drinks || []),
    ...(story.specificObjects || [])
  ].flatMap(expandSemanticToken).filter(Boolean);
}

function isPeopleMoment(vision = {}) {
  const scene = vision.content?.sceneType || "";
  const travelSignals = vision.content?.travelSignals || [];
  const tokens = semanticTokens(vision);
  return (vision.people?.peopleCount || 0) > 0 ||
    ["portrait", "group_photo", "selfie"].includes(scene) ||
    travelSignals.includes("social_moment") ||
    tokens.some((token) => /^(people|person|friend|friends|group|selfie|smile|smiling|portrait|candid)$/.test(token));
}

function peopleCountsAreCompatible(a = 0, b = 0) {
  const left = Number(a) || 0;
  const right = Number(b) || 0;
  if (left >= 2 && right >= 2) return true;
  return Math.abs(left - right) <= 1;
}

function overlapRatio(a = [], b = []) {
  const left = new Set(a.map(normalizeToken).filter(Boolean));
  const right = new Set(b.map(normalizeToken).filter(Boolean));
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  for (const token of left) {
    if (right.has(token)) overlap += 1;
  }
  return overlap / Math.min(left.size, right.size);
}

function normalizeToken(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
}

function expandSemanticToken(value) {
  const normalized = normalizeToken(value);
  if (!normalized) return [];
  const words = normalized
    .split(/\s+/)
    .filter((word) => word.length > 2 && !SEMANTIC_STOP_WORDS.has(word));
  return [normalized, ...words];
}

const SEMANTIC_STOP_WORDS = new Set([
  "the",
  "and",
  "with",
  "from",
  "this",
  "that",
  "photo",
  "photos",
  "image",
  "trip",
  "travel",
  "day",
  "moment",
  "moments"
]);

function runCuration() {
  readPreferences();
  state.photos = curatePhotos(state.photos, state.preferences);
}

function readPreferences() {
  state.preferences = {
    ...defaultPreferences,
    people: Number(prefInputs.people.value),
    scenery: Number(prefInputs.scenery.value),
    food: Number(prefInputs.food.value),
    landmarks: Number(prefInputs.landmarks.value),
    maxPhotosPerDay: Number(prefInputs.maxPhotosPerDay.value) || 18,
    learnedSignals: state.preferenceProfile.signals
  };
}

function loadPreferenceProfile() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFERENCE_STORAGE_KEY) || "null");
    if (!parsed || parsed.version !== 1 || !parsed.signals) return emptyPreferenceProfile();
    return {
      ...emptyPreferenceProfile(),
      ...parsed,
      signals: parsed.signals || {}
    };
  } catch {
    return emptyPreferenceProfile();
  }
}

function savePreferenceProfile() {
  try {
    localStorage.setItem(PREFERENCE_STORAGE_KEY, JSON.stringify(state.preferenceProfile));
  } catch {
    state.learnedMessage = "Roam could not save preference memory in this browser.";
  }
}

function resetPreferenceMemory() {
  state.preferenceProfile = emptyPreferenceProfile();
  state.learnedMessage = "Preference memory reset.";
  try {
    localStorage.removeItem(PREFERENCE_STORAGE_KEY);
  } catch {
    // If storage is unavailable, the in-memory reset still keeps this session honest.
  }
}

function recordPreferenceSignal(photo, previousStatus, nextStatus, note = "") {
  if (!photo || previousStatus === nextStatus && !note.trim() || !["keep", "skip"].includes(nextStatus)) return;
  const before = state.preferenceProfile;
  state.preferenceProfile = applyPreferenceSignal(state.preferenceProfile, photo, nextStatus, note);
  savePreferenceProfile();
  const learnedTag = strongestNewSignal(before, state.preferenceProfile);
  state.learnedMessage = `Roam learned from this: ${nextStatus === "keep" ? "kept" : "rejected"} ${friendlyTag(learnedTag, nextStatus === "keep").toLowerCase()}.`;
}

function strongestNewSignal(before, after) {
  const previous = before?.signals || {};
  return Object.entries(after?.signals || {})
    .sort((a, b) => (b[1].count - (previous[b[0]]?.count || 0)) - (a[1].count - (previous[a[0]]?.count || 0)) || Math.abs(b[1].weight) - Math.abs(a[1].weight))[0]?.[0] || "travel";
}

function render() {
  renderStatus();
  renderProgress();
  renderSummary();
  renderReviewQueue();
  renderDays();
  renderTimeline();
  renderPreferenceMemory();
}

function renderStatus() {
  const status = state.aiStatus;
  if (!status) return;
  el.aiStatus.className = `status-pill ${status.configured ? "openai" : "fallback"}`;
  el.aiStatus.textContent = status.configured
    ? `OpenAI vision: ${status.model} · ${status.detail} · ${status.thumbnailLongEdge}px · max ${status.maxPhotosPerRun || 40}/run`
    : "Fallback mode: no API key";
}

function renderProgress() {
  const total = Math.max(1, state.progress.total);
  const analyzed = state.progress.aiAnalyzed + state.progress.fallbackAnalyzed;
  const percent = progressPercent(total, analyzed);
  el.progressBar.style.width = `${percent}%`;
  const classifier = state.aiStatus?.configured ? "OpenAI vision" : "fallback mode";
  const labels = {
    ready: state.photos.length && state.progress.curated >= state.photos.length
      ? `Classification complete with ${state.progress.fallbackAnalyzed ? `${state.progress.fallbackAnalyzed} fallback result${state.progress.fallbackAnalyzed === 1 ? "" : "s"}` : classifier}.`
      : "Ready for photos",
    import: "Reading photos from your trip folder",
    local: "Creating thumbnails and reading local image signals",
    ai: state.progress.aiSelected
      ? `Selected ${state.progress.aiSelected}/${state.progress.total} photos for ${classifier}`
      : `Analyzing thumbnails with ${classifier}`,
    curation: "Curating keepers and duplicate clusters",
    export: "Building trip story and contact sheet"
  };
  el.progressLabel.textContent = labels[state.progress.stage] || "Working";
  const failed = state.photos.filter((photo) => photo.decodeError && !photo.needsManualConversion).length;
  const heicText = state.progress.heicConverted || state.progress.heicNeedsConversion
    ? ` · converted ${state.progress.heicConverted} HEIC · ${state.progress.heicNeedsConversion} need manual conversion`
    : "";
  const stageText = state.progress.stage === "ai" ? ` · AI ${state.progress.aiAnalyzed}/${state.progress.aiSelected || state.progress.aiQueued} · local ${state.progress.localSkipped}` : "";
  const waitText = state.progress.waitMessage ? ` · ${state.progress.waitMessage}` : "";
  const batchText = state.lastBatchStatus
    ? ` · batch ${state.lastBatchStatus.mode}${state.lastBatchStatus.model ? ` · ${state.lastBatchStatus.model}` : ""}${state.lastBatchStatus.detail ? ` · ${state.lastBatchStatus.detail}` : ""}`
    : "";
  el.progressCounts.textContent = `${state.progress.total} photos · imported ${state.progress.imported}${heicText} · ${state.progress.aiAnalyzed} AI · ${state.progress.fallbackAnalyzed} local/fallback${failed ? ` · ${failed} unsupported` : ""}${stageText}${waitText}${batchText}`;
}

function progressPercent(total, analyzed) {
  if (!state.progress.total) return 0;
  if (state.progress.stage === "ready") return state.progress.curated >= state.progress.total ? 100 : 0;
  if (state.progress.stage === "import") return Math.min(12, Math.round((state.progress.imported / total) * 12));
  if (state.progress.stage === "local") return 12 + Math.round((state.progress.thumbnailsReady / total) * 28);
  if (state.progress.stage === "ai") return 40 + Math.round((analyzed / total) * 42);
  if (state.progress.stage === "curation") return 90 + Math.round((state.progress.curated / total) * 8);
  if (state.progress.stage === "export") return 96;
  return 0;
}

function renderSummary() {
  if (!state.photos.length) {
    el.summary.innerHTML = "";
    return;
  }
  const keep = state.photos.filter((photo) => photo.decision?.status === "keep").length;
  const review = state.photos.filter((photo) => photo.decision?.status === "review").length;
  const days = new Set(state.photos.map((photo) => photo.dayKey)).size;
  const clusters = new Set(state.photos.map((photo) => photo.clusterId)).size;
  el.summary.innerHTML = [
    metric("Photos", state.photos.length),
    metric("Days", days),
    metric("Keepers", keep),
    metric("Review", `${review} · ${clusters} clusters`)
  ].join("");
}

function metric(label, value) {
  return `<div class="metric"><strong>${value}</strong><span>${label}</span></div>`;
}

function renderReviewQueue() {
  if (!el.reviewQueue) return;
  if (!state.photos.length) {
    el.reviewQueue.innerHTML = "";
    return;
  }
  const items = state.photos.filter(needsReviewAttention).slice(0, 12);
  el.reviewQueue.innerHTML = `
    <div class="review-head">
      <div>
        <p class="eyebrow">Close Calls</p>
        <h2>Needs Review</h2>
      </div>
      <span>${items.length ? `${items.length} to check` : "All clear"}</span>
    </div>
    ${items.length ? `<div class="review-strip">${items.map(renderReviewItem).join("")}</div>` : `<p class="review-empty">No urgent review items — you can still adjust any suggestion below.</p>`}
  `;
  el.reviewQueue.querySelectorAll("[data-review-target]").forEach((button) => {
    button.addEventListener("click", () => focusTimelinePhoto(button.dataset.reviewTarget));
  });
}

function needsReviewAttention(photo) {
  return photo.decision?.status === "review";
}

function renderReviewItem(photo) {
  const decision = photo.decision || {};
  return `
    <button class="review-item" data-review-target="${photo.id}">
      <img src="${photo.thumbnailDataUrl || photo.objectUrl}" alt="">
      <span>
        <strong>${escapeHtml(shortName(photo.filename))}</strong>
        <small>${escapeHtml(formatDay(photo.dayKey))} · ${escapeHtml(decision.status || "review")}</small>
        <em>${escapeHtml(reviewReason(photo))}</em>
      </span>
    </button>
  `;
}

function reviewReason(photo) {
  if ((photo.decision?.uncertainty || []).length) return `Uncertain: ${photo.decision.uncertainty[0]}`;
  if ((photo.decision?.confidence || 0) < 0.62) return "Low confidence suggestion";
  return shortRationale(photo);
}

function focusTimelinePhoto(photoId) {
  state.selectedPhotoId = photoId;
  const card = document.querySelector(`.photo-card[data-photo-id="${CSS.escape(photoId)}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.add("spotlight");
  window.setTimeout(() => card.classList.remove("spotlight"), 1400);
}

function renderDays() {
  const days = groupedPhotosByDay();
  el.dayNav.innerHTML = days.map(([key, photos], index) => {
    const keep = photos.filter((photo) => photo.decision?.status === "keep").length;
    return `<button class="day-link ${index === 0 ? "active" : ""}" data-day="${key}">${formatDay(key)}<br><small>${photos.length} photos · ${keep} keep</small></button>`;
  }).join("");
  el.dayNav.querySelectorAll(".day-link").forEach((button) => {
    button.addEventListener("click", () => document.querySelector(`[data-section="${button.dataset.day}"]`)?.scrollIntoView({ behavior: "smooth" }));
  });
}

function renderTimeline() {
  if (!state.photos.length) return;
  const days = groupedPhotosByDay();
  el.timeline.innerHTML = days.map(([key, photos]) => `
    <section class="day-section" data-section="${key}">
      <div class="day-title">
        <h2>${formatDay(key)}</h2>
        <span>${photos.length} photos · ${new Set(photos.map((photo) => photo.clusterId)).size} clusters</span>
      </div>
      <div class="photo-grid">
        ${photos.map(renderPhotoCard).join("")}
      </div>
    </section>
  `).join("");
  el.timeline.querySelectorAll(".photo-card").forEach((card) => {
    card.addEventListener("click", () => {
      state.selectedPhotoId = card.dataset.photoId;
    });
  });
  el.timeline.querySelectorAll("[data-override]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const photo = state.photos.find((item) => item.id === button.dataset.photoId);
      if (!photo) return;
      photo.pendingOverride = button.dataset.override;
      render();
    });
  });
  el.timeline.querySelectorAll("[data-feedback-save]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const photo = state.photos.find((item) => item.id === button.dataset.photoId);
      if (!photo) return;
      const previousStatus = photo.decision?.status;
      const nextStatus = photo.pendingOverride;
      const input = document.querySelector(`[data-feedback-input="${CSS.escape(photo.id)}"]`);
      photo.userFeedbackNote = input?.value.trim() || "";
      photo.userOverride = nextStatus;
      photo.pendingOverride = null;
      recordPreferenceSignal(photo, previousStatus, nextStatus, photo.userFeedbackNote);
      runCuration();
      render();
    });
  });
  el.timeline.querySelectorAll("[data-feedback-cancel]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const photo = state.photos.find((item) => item.id === button.dataset.photoId);
      if (!photo) return;
      photo.pendingOverride = null;
      render();
    });
  });
}

function renderPreferenceMemory() {
  if (!el.preferenceMemoryList) return;
  const observations = preferenceObservations(state.preferenceProfile);
  el.preferenceMemoryList.textContent = observations.join(" ");
  if (state.learnedMessage) {
    el.learnedToast.hidden = false;
    el.learnedToast.textContent = state.learnedMessage;
  } else {
    el.learnedToast.hidden = true;
  }
}

function renderPhotoCard(photo) {
  const decision = photo.decision || {};
  const pending = photo.pendingOverride;
  return `
    <article class="photo-card ${decision.status || "review"}" data-photo-id="${photo.id}">
      <img class="thumb" src="${photo.thumbnailDataUrl || photo.objectUrl}" alt="">
      <div class="card-body">
        <div class="card-top">
          <span class="filename">${escapeHtml(shortName(photo.filename))}</span>
          <span class="badge ${decision.status || "review"}">${decision.status || "review"}</span>
        </div>
        <p class="caption">${escapeHtml(photo.vision?.caption || "Awaiting analysis")}</p>
        <p class="rationale">${escapeHtml(shortRationale(photo))}</p>
        ${photo.userFeedbackNote ? `<p class="user-note">Your note: ${escapeHtml(photo.userFeedbackNote)}</p>` : ""}
        <span class="source-label">${escapeHtml(photo.vision?.source || "pending")}</span>
        ${pending ? renderFeedbackEditor(photo, pending) : renderManualActions(photo)}
      </div>
    </article>
  `;
}

function groupedPhotosByDay() {
  return [...groupBy(state.photos, (photo) => photo.dayKey).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, photos]) => [key, photos.slice().sort(comparePhotoTime)]);
}

function comparePhotoTime(a, b) {
  return new Date(a.capturedAt || a.dayKey) - new Date(b.capturedAt || b.dayKey) || a.filename.localeCompare(b.filename);
}

function renderManualActions(photo) {
  return `
    <div class="card-actions">
      <button data-photo-id="${photo.id}" data-override="keep">Keep</button>
      <button data-photo-id="${photo.id}" data-override="skip">Reject</button>
    </div>
  `;
}

function renderFeedbackEditor(photo, status) {
  const keep = status === "keep";
  const placeholder = keep ? "great group photo, love the view, funny candid" : "my eyes are closed, duplicate, bad angle, don't like this lighting";
  return `
    <div class="feedback-editor" onclick="event.stopPropagation()">
      <label>
        <span>Teach Roam why</span>
        <input data-feedback-input="${escapeHtml(photo.id)}" type="text" value="${escapeHtml(photo.userFeedbackNote || "")}" placeholder="${escapeHtml(placeholder)}">
      </label>
      <div class="feedback-actions">
        <button data-photo-id="${photo.id}" data-feedback-save="${status}" class="primary">${keep ? "Save Keep" : "Save Reject"}</button>
        <button data-photo-id="${photo.id}" data-feedback-cancel type="button">Cancel</button>
      </div>
    </div>
  `;
}

function buildHeicNeedsConversionVision(photo, local, technicalReason = "Conversion unavailable") {
  const friendlyMessage = "HEIC photo preserved, but conversion failed before analysis.";
  const fallbackReason = `HEIC conversion failed: ${technicalReason}`;
  const vision = buildFallbackVision({
    ...photo,
    fallbackSource: "unsupported_heic",
    localMetrics: {
      ...local,
      blurScore: 0.5,
      brightness: 0.5,
      contrast: 0.5,
      saturation: 0.5,
      entropy: 0.5,
      likelyScreenshot: false
    },
    clientPhotoId: photo.id
  }, fallbackReason);
  vision.caption = friendlyMessage;
  vision.conversionError = technicalReason;
  vision.quality.issues = [];
  vision.quality.aestheticScore = 0.5;
  vision.quality.composition = 0.5;
  vision.curationSignals.memoryValue = 0.5;
  vision.curationSignals.uniqueness = 0.5;
  vision.curationSignals.recapUsefulness = 0.5;
  vision.curationSignals.skipLikelihood = 0.05;
  vision.curationSignals.shortReason = friendlyMessage;
  vision.uncertainty.confidence = 0.45;
  vision.uncertainty.uncertainFields = ["heic_conversion_needed"];
  vision.story.storyCaption = friendlyMessage;
  return vision;
}

function shortRationale(photo) {
  if (photo.userOverride) return `Manual: ${photo.userOverride === "skip" ? "reject" : photo.userOverride}.`;
  if (photo.needsManualConversion) return "HEIC original preserved; conversion failed before analysis.";
  const explanation = photo.decision?.explanation || "Waiting for curation.";
  return explanation.length > 78 ? `${explanation.slice(0, 75)}...` : explanation;
}

async function exportRecap() {
  const keepers = state.photos.filter((photo) => photo.decision?.status === "keep");
  if (!keepers.length) {
    el.progressLabel.textContent = "No keepers to export yet. Mark a few photos as keep first.";
    return;
  }
  updateProgress({ stage: "export" });
  renderProgress();
  const story = await loadTripStory(keepers);
  const html = buildNarrativeExport(keepers, story);
  // Use a download instead of window.open()/print(); embedded browsers can close
  // or navigate the app when a popup immediately invokes print.
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `trip-recap-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  updateProgress({ stage: "ready", curated: state.photos.length });
  el.progressLabel.textContent = `Trip story exported with ${keepers.length} keepers.`;
}

async function loadTripStory(keepers) {
  const fallback = buildFallbackTripStory(keepers, { reviewedCount: state.photos.length });
  try {
    const response = await fetch("/api/ai/story", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reviewedCount: state.photos.length,
        photos: keepers.map((photo) => ({
          id: photo.id,
          filename: photo.filename,
          dayKey: photo.dayKey,
          capturedAt: photo.capturedAt,
          vision: photo.vision,
          decision: photo.decision,
          score: photo.score
        }))
      })
    });
    if (!response.ok) throw new Error(`Story API ${response.status}`);
    const payload = await response.json();
    return sanitizeTripStory(payload.story, keepers);
  } catch {
    return fallback;
  }
}

function buildNarrativeExport(keepers, story) {
  const dayEntries = [...groupBy(keepers, (photo) => photo.dayKey).entries()];
  const locations = locationCounts(keepers);
  const hero = keepers[0];
  const reviewed = state.photos.length;
  const dayStoryByKey = new Map((story.days || []).map((day) => [day.dayKey, day]));
  const dayButtons = dayEntries.map(([day], index) => `<button class="${index === 0 ? "active" : ""}" data-day="${day}">${escapeHtml(formatDay(day))}</button>`).join("");
  const daySections = dayEntries.map(([day, photos], index) => `
    <section class="day ${index === 0 ? "active" : ""}" data-day-section="${day}">
      <div class="day-copy">
        <p class="eyebrow">Day ${index + 1}</p>
        <h2>${escapeHtml(dayStoryByKey.get(day)?.headline || formatDay(day))}</h2>
        <p>${escapeHtml(dayStoryByKey.get(day)?.narrative || buildFallbackTripStory(photos).days[0]?.narrative || "This day gathers a few distinct travel moments.")}</p>
      </div>
      <div class="gallery">
        ${orderedPhotosForStory(photos, dayStoryByKey.get(day)).map((photo, photoIndex) => exportCard(photo, photoIndex)).join("")}
      </div>
    </section>
  `).join("");
  const heroImage = hero?.thumbnailDataUrl || "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Trip Recap</title>
  <style>
    :root{--ink:#2b241d;--muted:#736757;--paper:#fff6e6;--panel:#fffdf8;--sage:#3f725f;--coral:#d66d4a;--sky:#4f91aa;--gold:#c9973d;--line:#ead8bb;--shadow:rgba(92,63,33,.14);--display:"Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif}
    *{box-sizing:border-box} body{margin:0;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink);background:radial-gradient(circle at 12% 10%,rgba(246,203,192,.42),transparent 23%),radial-gradient(circle at 88% 8%,rgba(79,145,170,.16),transparent 28%),repeating-linear-gradient(135deg,transparent 0 30px,rgba(169,79,65,.035) 31px 32px),var(--paper)}
    header{min-height:74vh;display:grid;grid-template-columns:1.05fr .95fr;gap:34px;align-items:center;padding:52px;position:relative;overflow:hidden}
    header:after{content:"Roam";position:absolute;right:48px;top:34px;color:#a94f41;border:1px solid rgba(169,79,65,.42);border-radius:7px;padding:6px 12px;transform:rotate(6deg);font:800 13px/1 ui-sans-serif,system-ui,sans-serif;text-transform:uppercase;background:rgba(255,253,248,.72)}
    .hero-copy{max-width:780px}.eyebrow{margin:0 0 10px;color:var(--coral);font-size:12px;font-weight:900;text-transform:uppercase;letter-spacing:0}.dek{font-size:clamp(18px,2vw,24px)}
    h1{font-family:var(--display);font-size:clamp(48px,8vw,104px);line-height:.88;margin:0 0 20px;letter-spacing:0} h2{font-family:var(--display);font-size:clamp(34px,5vw,62px);line-height:.95;margin:0 0 12px} p{color:var(--muted);line-height:1.62}
    .hero-img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:18px;box-shadow:0 32px 80px var(--shadow);border:10px solid #fff;transform:rotate(1.5deg)}
    .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;padding:0 52px 28px}.stat{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px;box-shadow:0 12px 28px rgba(92,63,33,.08)}.stat strong{display:block;font-size:34px;font-family:var(--display)}.locations{margin:0 52px 22px;background:#fffdf8;border:1px dashed var(--line);border-radius:16px;padding:14px 18px;display:flex;gap:10px;flex-wrap:wrap}.locations span{color:var(--muted)}
    .nav{position:sticky;top:0;z-index:2;display:flex;gap:10px;overflow:auto;padding:14px 52px;background:rgba(255,246,230,.9);backdrop-filter:blur(12px);border-block:1px solid var(--line)}
    button{border:1px solid var(--line);background:#fffdf8;color:var(--ink);border-radius:999px;min-height:40px;padding:0 18px;cursor:pointer;box-shadow:0 6px 14px rgba(92,63,33,.07)}button.active{background:var(--sage);color:#fff;border-color:var(--sage)}
    main{padding:34px 52px 76px}.day{display:none}.day.active{display:block}.day-copy{max-width:920px;margin-bottom:22px;padding-left:18px;border-left:4px solid var(--coral)}
    .gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:18px}.card{background:#fffdf8;border:1px solid var(--line);border-radius:16px;overflow:hidden;box-shadow:0 18px 42px rgba(92,63,33,.1);cursor:pointer;transform:rotate(-.25deg)}.card:nth-child(2n){transform:rotate(.25deg)}.card img{width:100%;aspect-ratio:4/3;object-fit:cover}.card div{padding:14px}.card strong{display:block;margin-bottom:8px}.card p{margin:.35rem 0}.meta{font-size:12px;color:var(--gold);font-weight:800;text-transform:uppercase}
    .modal{position:fixed;inset:0;display:none;place-items:center;background:rgba(35,28,22,.78);padding:24px}.modal.open{display:grid}.modal-card{max-width:940px;background:#fffdf8;border-radius:16px;overflow:hidden}.modal-card img{width:100%;max-height:72vh;object-fit:contain;background:#111}.modal-card div{padding:18px}.close{position:fixed;top:18px;right:18px}
    @media(max-width:820px){header{grid-template-columns:1fr;padding:26px}.stats{grid-template-columns:repeat(2,1fr);padding:0 26px 18px}.locations{margin:0 26px 18px}.nav{padding:12px 26px}main{padding:26px}.hero-img{aspect-ratio:4/3}}
  </style>
</head>
<body>
  <header>
    <div class="hero-copy">
      <p class="eyebrow">Curated Trip Recap</p>
      <h1>${escapeHtml(story.tripTitle)}</h1>
      <p class="dek">${escapeHtml(story.openingParagraph)}</p>
    </div>
    ${heroImage ? `<img class="hero-img" src="${heroImage}" alt="">` : ""}
  </header>
  <section class="stats">
    <div class="stat"><strong>${reviewed}</strong><span>Photos reviewed</span></div>
    <div class="stat"><strong>${keepers.length}</strong><span>Keepers selected</span></div>
    <div class="stat"><strong>${dayEntries.length}</strong><span>Days</span></div>
    <div class="stat"><strong>${locations.length || "Open"}</strong><span>${locations.length ? "Location clues" : "Visible moments"}</span></div>
  </section>
  ${locations.length ? `<section class="locations"><strong>Location clues</strong><span>${escapeHtml(topLocationPhrase(locations))}</span></section>` : `<section class="locations"><strong>Location clues</strong><span>No strong place hints, so the story stays grounded in visible scenes.</span></section>`}
  <nav class="nav">${dayButtons}</nav>
  <main>${daySections}</main>
  <div class="modal" id="modal"><button class="close">Close</button><div class="modal-card"><img id="modalImg" alt=""><div><strong id="modalTitle"></strong><p id="modalCaption"></p></div></div></div>
  <script>
    const buttons=[...document.querySelectorAll('[data-day]')];
    const days=[...document.querySelectorAll('[data-day-section]')];
    buttons.forEach(button=>button.addEventListener('click',()=>{buttons.forEach(b=>b.classList.toggle('active',b===button));days.forEach(day=>day.classList.toggle('active',day.dataset.daySection===button.dataset.day));}));
    const modal=document.querySelector('#modal'), img=document.querySelector('#modalImg'), title=document.querySelector('#modalTitle'), caption=document.querySelector('#modalCaption');
    document.querySelectorAll('.card').forEach(card=>card.addEventListener('click',()=>{img.src=card.dataset.src;title.textContent=card.dataset.title;caption.textContent=card.dataset.caption;modal.classList.add('open');}));
    document.querySelector('.close').addEventListener('click',()=>modal.classList.remove('open'));
    modal.addEventListener('click',event=>{if(event.target===modal)modal.classList.remove('open')});
  </script>
</body>
</html>`;
}

function exportCard(photo, index) {
  const title = shortName(photo.filename);
  const caption = photoStoryCaption(photo);
  const scene = friendlyScene(photo.vision?.content?.sceneType);
  const location = photoLocation(photo);
  const src = photo.thumbnailDataUrl || photo.objectUrl;
  return `<article class="card" data-src="${src}" data-title="${escapeHtml(title)}" data-caption="${escapeHtml(caption)}">
    <img src="${src}" alt="">
    <div>
      <strong>${index + 1}. ${escapeHtml(title)}</strong>
      <p>${escapeHtml(caption)}</p>
      <p class="meta">${escapeHtml(scene)}${location ? ` · ${escapeHtml(location)}` : ""}</p>
    </div>
  </article>`;
}

function orderedPhotosForStory(photos, dayStory) {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  const ordered = (dayStory?.photoIds || []).map((id) => byId.get(id)).filter(Boolean);
  return ordered.length ? ordered : photos;
}

function summarizeDay(day, photos) {
  const scenes = sceneCounts(photos);
  const locations = locationCounts(photos);
  const strongest = photos
    .slice()
    .sort((a, b) => (b.score || 0) - (a.score || 0))[0];
  const scenePhrase = topScenePhrase(scenes);
  const locationPhrase = locations.length ? ` near ${topLocationPhrase(locations)}` : "";
  const moment = strongest?.vision?.caption || strongest?.decision?.explanation || "a few representative moments";
  return `${photos.length} keeper${photos.length === 1 ? "" : "s"} from this day, centered on ${scenePhrase}${locationPhrase}. Highlight: ${moment}`;
}

function sceneCounts(photos) {
  const counts = new Map();
  for (const photo of photos) {
    const scene = photo.vision?.content?.sceneType || "travel";
    counts.set(scene, (counts.get(scene) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function locationCounts(photos) {
  const counts = new Map();
  for (const photo of photos) {
    for (const location of photo.vision?.content?.locationHints || []) {
      const normalized = location.trim();
      if (normalized) counts.set(normalized, (counts.get(normalized) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function topLocationPhrase(locationEntries) {
  return locationEntries.slice(0, 3).map(([location]) => location).join(", ");
}

function photoLocation(photo) {
  return (photo.vision?.content?.locationHints || [])[0] || "";
}

function topScenePhrase(sceneEntries) {
  const top = sceneEntries.slice(0, 3).map(([scene]) => sceneLabel(scene).toLowerCase());
  if (!top.length) return "travel moments";
  if (top.length === 1) return top[0];
  if (top.length === 2) return `${top[0]} and ${top[1]}`;
  return `${top[0]}, ${top[1]}, and ${top[2]}`;
}

function sceneLabel(scene) {
  return String(scene || "travel").replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function tripTitle(dayEntries) {
  if (!dayEntries.length) return "Trip Recap";
  const first = formatDay(dayEntries[0][0]);
  const last = formatDay(dayEntries.at(-1)[0]);
  return first === last ? `${first} Recap` : `${first} to ${last}`;
}

function inferDate(file) {
  const match = file.name.match(/(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)[-_ ]?([0-2]\d)?([0-5]\d)?([0-5]\d)?/);
  if (match) {
    const [, year, month, day, hour = "12", minute = "00", second = "00"] = match;
    return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}`).toISOString();
  }
  return new Date(file.lastModified || Date.now()).toISOString();
}

function dayKey(iso) {
  return new Date(iso).toISOString().slice(0, 10);
}

function formatDay(key) {
  return new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function stablePhotoId(file, index) {
  return `photo-${index}-${file.name.replace(/[^a-z0-9]/gi, "-")}-${file.size}-${file.lastModified}`;
}

function isLikelyScreenshot(file, width, height) {
  const name = file.name.toLowerCase();
  const ratio = width / Math.max(1, height);
  return name.includes("screenshot") || file.type === "image/png" && (ratio > 1.7 || ratio < 0.58);
}

function fallbackLocalMetrics(file) {
  return {
    width: 1,
    height: 1,
    aspectRatio: 1,
    fileSizeBytes: file.size,
    capturedAtSource: "fileModified",
    blurScore: 0.35,
    brightness: 0.5,
    contrast: 0.35,
    saturation: 0.35,
    entropy: 0.25,
    edgeCoverage: 0.25,
    centerInterest: 0.25,
    lowerInterest: 0.25,
    skyFraction: 0,
    topSkyFraction: 0,
    perceptualHash: "",
    likelyScreenshot: /screenshot/i.test(file.name)
  };
}

function makePlaceholderThumbnail(filename, label, sublabel = "") {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 576;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#eef3ef";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#31594d";
  ctx.font = "bold 32px system-ui, sans-serif";
  ctx.fillText(label, 36, 260);
  ctx.fillStyle = "#65706d";
  ctx.font = "24px system-ui, sans-serif";
  ctx.fillText((sublabel || shortName(filename)).slice(0, 42), 36, 310);
  if (sublabel) {
    ctx.font = "20px system-ui, sans-serif";
    ctx.fillText(shortName(filename).slice(0, 42), 36, 350);
  }
  return canvas.toDataURL("image/jpeg", 0.78);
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

function chunk(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
}

function withTimeout(promise, timeoutMs, message) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function hamming(a = "", b = "") {
  if (!a || !b || a.length !== b.length) return 64;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) distance += 1;
  return distance;
}

function updateProgress(patch) {
  Object.assign(state.progress, patch);
}

function freshProgress(total) {
  return {
    total,
    imported: 0,
    thumbnailsReady: 0,
    localAnalyzed: 0,
    aiQueued: 0,
    aiSelected: 0,
    aiAnalyzed: 0,
    fallbackAnalyzed: 0,
    localSkipped: 0,
    heicConverted: 0,
    heicNeedsConversion: 0,
    curated: 0,
    waitMessage: "",
    stage: "ready"
  };
}

function clamp(value) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  })[char]);
}

function shortName(name) {
  return name.split("/").at(-1);
}
