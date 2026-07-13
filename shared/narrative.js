const INTERNAL_WORDS = /\b(other|unknown|supporting|context|probably_skip|fallback|low_information|schema|local fallback|admin(?:istrative)?)\b/i;
const FALLBACK_CAPTION = /trip photo analyzed with local fallback signals|local fallback ranked|administrative or low-information image/i;

const sceneLabels = {
  landscape: "scenic views",
  city: "city streets",
  landmark: "landmark moments",
  beach: "coastal views",
  mountain: "mountain views",
  museum: "museum and culture moments",
  restaurant: "restaurant moments",
  food: "food and table details",
  hotel: "hotel details",
  transit: "in-between travel moments",
  shopping: "market and shopping stops",
  nightlife: "evening atmosphere",
  portrait: "portraits",
  group_photo: "people moments",
  selfie: "selfies and friend moments",
  animal: "animal encounters",
  document: "trip paperwork",
  screenshot: "trip paperwork"
};

const signalLabels = {
  landmark: "landmark stops",
  scenic_view: "scenic views",
  local_food: "local food",
  street_scene: "street scenes",
  cultural_site: "cultural sites",
  transportation: "travel transitions",
  lodging: "lodging details",
  signage: "signage and place clues",
  souvenir: "souvenir details",
  social_moment: "people moments",
  ordinary_admin: "practical trip details"
};

export const tripStoryJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["tripTitle", "openingParagraph", "days"],
  properties: {
    tripTitle: { type: "string", maxLength: 90 },
    openingParagraph: { type: "string", maxLength: 520 },
    days: {
      type: "array",
      maxItems: 40,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["dayKey", "headline", "narrative", "photoIds"],
        properties: {
          dayKey: { type: "string" },
          headline: { type: "string", maxLength: 120 },
          narrative: { type: "string", maxLength: 620 },
          photoIds: { type: "array", items: { type: "string" }, maxItems: 80 }
        }
      }
    }
  }
};

export function buildFallbackTripStory(photos, options = {}) {
  const dayEntries = [...groupBy(photos, (photo) => photo.dayKey).entries()].sort(([a], [b]) => a.localeCompare(b));
  const locations = locationCounts(photos);
  const reviewed = options.reviewedCount || photos.length;
  const openingScene = phraseList(topSemanticPhrases(photos), "quiet trip details and keeper moments");
  const placePhrase = locations.length ? `with recurring location clues around ${topLocationPhrase(locations)}` : "staying close to what the photos actually show";
  const tripTitle = locations.length
    ? `${topLocationPhrase(locations).split(", ")[0]} Trip Recap`
    : dayEntries.length > 1 ? `${dayEntries.length}-Day Trip Recap` : `${formatDay(dayEntries[0]?.[0])} Trip Recap`;

  return sanitizeTripStory({
    tripTitle,
    openingParagraph: `Roam distilled ${reviewed} photo${reviewed === 1 ? "" : "s"} into ${photos.length} keeper${photos.length === 1 ? "" : "s"} across ${dayEntries.length || 1} day${dayEntries.length === 1 ? "" : "s"}, ${placePhrase}. The recap follows ${openingScene}, using the selected photos as a warm day-by-day thread.`,
    days: dayEntries.map(([dayKey, dayPhotos], index) => buildFallbackDay(dayKey, dayPhotos, index))
  }, photos);
}

export function sanitizeTripStory(story, photos = []) {
  const fallback = buildBareStory(photos);
  const photoIds = new Set(photos.map((photo) => photo.id));
  const daysByKey = new Map(fallback.days.map((day) => [day.dayKey, day]));
  const cleanDays = (Array.isArray(story?.days) ? story.days : []).map((day) => {
    const fallbackDay = daysByKey.get(day.dayKey) || fallback.days[0] || { dayKey: day.dayKey || "", headline: "Trip Moments", narrative: "This day gathers a few distinct travel moments.", photoIds: [] };
    return {
      dayKey: String(day.dayKey || fallbackDay.dayKey),
      headline: cleanNarrativeText(day.headline, fallbackDay.headline),
      narrative: cleanNarrativeText(day.narrative, fallbackDay.narrative),
      photoIds: Array.isArray(day.photoIds) ? day.photoIds.filter((id) => photoIds.has(id)) : fallbackDay.photoIds
    };
  });
  return {
    tripTitle: cleanNarrativeText(story?.tripTitle, fallback.tripTitle),
    openingParagraph: cleanNarrativeText(story?.openingParagraph, fallback.openingParagraph),
    days: cleanDays.length ? cleanDays : fallback.days
  };
}

export function photoStoryCaption(photo) {
  const storyCaption = photo.vision?.story?.storyCaption || "";
  if (storyCaption && !isInternalText(storyCaption) && storyCaption.length > 8) return cleanNarrativeText(storyCaption, "Selected travel moment.");
  const raw = photo.vision?.caption || "";
  if (raw && !isInternalText(raw) && raw.length > 12) return cleanNarrativeText(raw, "Selected travel moment.");
  const scene = friendlyScene(photo.vision?.content?.sceneType);
  const signals = friendlySignals(photo).slice(0, 2);
  const location = photoLocation(photo);
  if (location && signals.length) return `${capitalize(scene)} near ${location}, with ${phraseList(signals, "travel details")}.`;
  if (location) return `${capitalize(scene)} near ${location}.`;
  if (signals.length) return `${capitalize(scene)} with ${phraseList(signals, "travel details")}.`;
  return `${capitalize(scene)} from this part of the trip.`;
}

export function friendlyScene(scene) {
  return sceneLabels[scene] || "travel moment";
}

export function cleanNarrativeText(value, fallback) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || isInternalText(text)) return fallback;
  return text;
}

export function isInternalText(text) {
  return INTERNAL_WORDS.test(String(text || "")) || FALLBACK_CAPTION.test(String(text || ""));
}

export function storyMetadataForOpenAI(photos, options = {}) {
  return {
    reviewedCount: options.reviewedCount || photos.length,
    keepersCount: photos.length,
    days: [...groupBy(photos, (photo) => photo.dayKey).entries()].map(([dayKey, dayPhotos]) => ({
      dayKey,
      displayDate: formatDay(dayKey),
      photos: dayPhotos.map((photo) => ({
        id: photo.id,
        dayKey: photo.dayKey,
        filenameHint: weakFilenameHint(photo.filename),
        sceneType: photo.vision?.content?.sceneType || "",
        subjects: photo.vision?.content?.subjects || [],
        activities: photo.vision?.content?.activities || [],
        notableObjects: photo.vision?.content?.notableObjects || [],
        travelSignals: photo.vision?.content?.travelSignals || [],
        peopleCount: photo.vision?.people?.peopleCount || 0,
        emotionalWarmth: photo.vision?.people?.emotionalWarmth || 0,
        recommendedRole: photo.vision?.curationSignals?.recommendedRole || "",
        story: photo.vision?.story || {},
        locationHints: photo.vision?.content?.locationHints || [],
        caption: photoStoryCaption(photo),
        decisionReason: cleanNarrativeText(photo.decision?.explanation, "Selected for the recap."),
        confidence: photo.decision?.confidence || 0.5
      }))
    }))
  };
}

function buildFallbackDay(dayKey, photos, index) {
  const ordered = photos.slice().sort((a, b) => new Date(a.capturedAt || a.dayKey) - new Date(b.capturedAt || b.dayKey));
  const locations = locationCounts(photos);
  const sequence = ordered.map((photo) => primarySemanticPhrase(photo)).filter(Boolean);
  const deduped = dedupe(sequence);
  const signalDetails = topFriendlySignals(photos).filter((signal) => !deduped.some((phrase) => phrase.includes(signal))).slice(0, 2);
  const locationPhrase = locations.length ? ` around ${topLocationPhrase(locations)}` : "";
  const progression = sequentialSentence(deduped, index);
  const detailLine = signalDetails.length ? ` The keeper set also catches ${phraseList(signalDetails, "small travel textures")}.` : "";
  const noLocationLine = locations.length ? "" : " Roam skips location guesses and lets those concrete details carry the day.";
  const headlinePhrase = deduped[0] || "keeper moments from the day";
  return {
    dayKey,
    headline: locations.length ? `${formatDay(dayKey)} around ${topLocationPhrase(locations)}` : `${formatDay(dayKey)}: ${capitalize(headlinePhrase)}`,
    narrative: `Day ${index + 1}${locationPhrase} keeps ${photos.length} photo${photos.length === 1 ? "" : "s"}. ${progression}${detailLine}${noLocationLine}`,
    photoIds: photos.map((photo) => photo.id)
  };
}

function buildBareStory(photos) {
  const dayEntries = [...groupBy(photos, (photo) => photo.dayKey).entries()];
  return {
    tripTitle: dayEntries.length > 1 ? `${dayEntries.length}-Day Trip Recap` : "Trip Recap",
    openingParagraph: "This recap turns the selected keeper photos into a concise travel story without inventing locations or activities the photos do not clearly show.",
    days: dayEntries.map(([dayKey, dayPhotos], index) => buildFallbackDay(dayKey, dayPhotos, index))
  };
}

function primarySemanticPhrase(photo) {
  const content = photo.vision?.content || {};
  const people = photo.vision?.people || {};
  const role = photo.vision?.curationSignals?.recommendedRole || "";
  const tokens = metadataTokens(photo);
  const scene = content.sceneType;
  const signals = content.travelSignals || [];
  const story = photo.vision?.story || {};
  if (isAdminPhoto(photo) && !photo.userOverride) return "";

  const storyDetail = concreteStoryPhrase(photo);
  if (storyDetail) return storyDetail;

  if (hasPeopleMoment(photo)) {
    if (people.emotionalWarmth > 0.68 && (scene === "group_photo" || scene === "selfie" || tokens.has("friends") || tokens.has("smiling"))) return "cheesing with friends";
    if ((people.peopleCount || 0) >= 2 || scene === "group_photo") return "warm group moments";
    return "people moments";
  }

  if (scene === "food" || scene === "restaurant" || signals.includes("local_food") || role === "food" || hasAny(tokens, ["pasta", "plate", "plates", "drink", "drinks", "coffee", "cafe", "café", "table", "restaurant"])) {
    const foodDetails = foodObjectPhrase(tokens);
    if (foodDetails) return foodDetails;
    return scene === "restaurant" ? "a cozy food stop" : "food and table details";
  }

  if (scene === "transit" || signals.includes("transportation") || hasAny(tokens, ["train", "platform", "ticket", "airport", "station", "bus", "car", "boat"])) return "in-between travel moments";
  if (scene === "museum" || signals.includes("cultural_site") || hasAny(tokens, ["museum", "gallery", "art", "statue", "fountain", "church"])) return "museum or cultural stops";
  if (scene === "landmark" || signals.includes("landmark") || hasAny(tokens, ["landmark", "monument", "tower", "cathedral", "palace", "ruins"])) return "stopping for landmark views";
  if (scene === "city" || signals.includes("street_scene") || hasAny(tokens, ["street", "streets", "alley", "buildings", "city", "square"])) return "wandering through city streets";
  if (["landscape", "beach", "mountain"].includes(scene) || signals.includes("scenic_view")) return scene === "beach" ? "coastal views" : "open-air landscape moments";
  if (scene === "shopping" || signals.includes("souvenir")) return "market and souvenir details";
  if (scene === "nightlife") return "evening atmosphere";

  const caption = cleanCaptionTokens(photo);
  if (caption) return caption;
  return "keeper moments from the day";
}

function sequentialSentence(phrases, index) {
  const clean = phrases.filter(Boolean);
  if (!clean.length) return "The day holds together through small keeper moments from this stretch of the trip.";
  if (clean.length === 1) return index === 0 ? `The day starts with ${clean[0]}.` : `The day leans into ${clean[0]}.`;
  if (clean.length === 2) return `The day starts with ${clean[0]}, then moves into ${clean[1]}.`;
  return `The day starts with ${clean[0]}, then moves into ${clean[1]}. Later, the story picks up ${clean[2]}${clean[3] ? ` before ending with ${clean[3]}` : ""}.`;
}

function topSemanticPhrases(photos) {
  const counts = new Map();
  for (const photo of photos) {
    const phrase = primarySemanticPhrase(photo);
    if (phrase) counts.set(phrase, (counts.get(phrase) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([phrase]) => phrase).slice(0, 3);
}

function topFriendlyScenes(sceneEntries) {
  return sceneEntries
    .map(([scene]) => friendlyScene(scene))
    .filter((label) => label !== "travel moment" && label !== "trip paperwork")
    .slice(0, 3);
}

function topFriendlySignals(photos) {
  const counts = new Map();
  for (const photo of photos) {
    for (const signal of friendlySignals(photo)) counts.set(signal, (counts.get(signal) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label).slice(0, 3);
}

function friendlySignals(photo) {
  return [...new Set((photo.vision?.content?.travelSignals || []).map((signal) => signalLabels[signal]).filter(Boolean))];
}

function isAdminPhoto(photo) {
  const content = photo.vision?.content || {};
  return content.isScreenshotOrDocument || ["document", "screenshot"].includes(content.sceneType) || (content.travelSignals || []).includes("ordinary_admin");
}

function hasPeopleMoment(photo) {
  const content = photo.vision?.content || {};
  const people = photo.vision?.people || {};
  const tokens = metadataTokens(photo);
  return (people.peopleCount || 0) > 0 ||
    ["portrait", "group_photo", "selfie"].includes(content.sceneType) ||
    (content.travelSignals || []).includes("social_moment") ||
    hasAny(tokens, ["friend", "friends", "group", "people", "selfie", "smiling"]);
}

function foodObjectPhrase(tokens) {
  const named = [];
  if (tokens.has("pasta")) named.push("pasta");
  if (tokens.has("coffee") || tokens.has("cafe") || tokens.has("café")) named.push("café details");
  if (tokens.has("drink") || tokens.has("drinks") || tokens.has("wine")) named.push("drinks");
  if (tokens.has("plate") || tokens.has("plates")) named.push("plates");
  if (tokens.has("table")) named.push("table details");
  const clean = dedupe(named).slice(0, 3);
  if (!clean.length) return "";
  return `${phraseList(clean, "food")} at a food stop`;
}

function concreteStoryPhrase(photo) {
  const story = photo.vision?.story || {};
  const tokens = metadataTokens(photo);
  const objects = normalizedList([...(story.specificObjects || []), ...(photo.vision?.content?.notableObjects || [])]);
  const foodItems = normalizedList(story.foodItems || []);
  const drinks = normalizedList(story.drinks || []);
  const visible = String(story.visibleMoment || "").toLowerCase();
  const peopleDescription = String(story.peopleDescription || "").toLowerCase();
  const setting = String(story.settingDescription || "").toLowerCase();
  const caption = String(story.storyCaption || "").toLowerCase();
  const allText = [visible, peopleDescription, setting, caption, ...objects, ...foodItems, ...drinks].join(" ");

  if (hasPeopleMoment(photo) && /smil|group|selfie|friend|people/.test(allText)) {
    const placeBits = [];
    if (/river/.test(allText) || objects.includes("river")) placeBits.push("by the river");
    if (/bridge/.test(allText) || objects.includes("bridge")) placeBits.push("with a bridge backdrop");
    if (/wine|glass|drink/.test(allText) || drinks.length) placeBits.push("with wine in hand");
    return `smiling with friends ${placeBits.join(" ")}`.trim();
  }

  if (foodItems.length || drinks.length || /restaurant|cafe|café|table|pasta|gnocchi|plate|wine/.test(allText)) {
    const details = dedupe([
      ...foodItems.filter((item) => /pasta|gnocchi|food|dish/.test(item)),
      ...drinks.filter((item) => /wine|drink|glass|coffee/.test(item)),
      ...objects.filter((item) => /plate|table|glass|wine/.test(item))
    ]).slice(0, 4);
    const settingPhrase = /restaurant|cafe|café/.test(setting + " " + visible + " " + caption) ? "restaurant table" : "food stop";
    return details.length ? `${phraseList(details, "food details")} at a ${settingPhrase}` : `a cozy ${settingPhrase}`;
  }

  if (/river|bridge|city backdrop/.test(allText)) {
    const bits = [];
    if (/river/.test(allText)) bits.push("river");
    if (/bridge/.test(allText)) bits.push("bridge backdrop");
    if (/city/.test(allText)) bits.push("city backdrop");
    return `${phraseList(bits, "city backdrop")} moment`;
  }

  return "";
}

function normalizedList(items) {
  return (items || []).map((item) => String(item || "").toLowerCase().trim()).filter(Boolean);
}

function metadataTokens(photo) {
  const content = photo.vision?.content || {};
  const story = photo.vision?.story || {};
  const values = [
    photo.vision?.caption,
    story.visibleMoment,
    story.peopleDescription,
    story.settingDescription,
    story.mood,
    story.storyCaption,
    ...(story.foodItems || []),
    ...(story.drinks || []),
    ...(story.specificObjects || []),
    ...(content.subjects || []),
    ...(content.activities || []),
    ...(content.notableObjects || [])
  ];
  const tokens = new Set();
  for (const value of values) {
    String(value || "").toLowerCase().split(/[^a-z0-9é]+/).filter(Boolean).forEach((token) => tokens.add(token));
  }
  return tokens;
}

function cleanCaptionTokens(photo) {
  const caption = photo.vision?.caption || "";
  if (!caption || isInternalText(caption)) return "";
  const lowered = caption.toLowerCase();
  if (lowered.includes("street")) return "street-level travel details";
  if (lowered.includes("view")) return "a quiet view from the day";
  if (lowered.includes("meal") || lowered.includes("food")) return "a food stop";
  return "";
}

function hasAny(tokens, values) {
  return values.some((value) => tokens.has(value));
}

function sceneCounts(photos) {
  const counts = new Map();
  for (const photo of photos) {
    const scene = photo.vision?.content?.sceneType || "other";
    counts.set(scene, (counts.get(scene) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function locationCounts(photos) {
  const counts = new Map();
  for (const photo of photos) {
    for (const location of photo.vision?.content?.locationHints || []) {
      const cleaned = cleanLocation(location);
      if (cleaned) counts.set(cleaned, (counts.get(cleaned) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function cleanLocation(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || isInternalText(text)) return "";
  return text;
}

function topLocationPhrase(locationEntries) {
  return locationEntries.slice(0, 3).map(([location]) => location).join(", ");
}

function photoLocation(photo) {
  return cleanLocation((photo.vision?.content?.locationHints || [])[0] || "");
}

function phraseList(items, fallback) {
  const clean = items.filter(Boolean);
  if (!clean.length) return fallback;
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean[0]}, ${clean[1]}, and ${clean[2]}`;
}

function dedupe(items) {
  return [...new Set(items.filter(Boolean))];
}

function weakFilenameHint(filename = "") {
  const parts = String(filename).split(/[\\/]/).slice(0, -1).join(" ");
  const cleaned = parts.replace(/[_-]/g, " ").replace(/\b(jpe?g|png|webp|img|photo|photos|folder|trip)\b/gi, "").replace(/\s+/g, " ").trim();
  return cleaned.length >= 3 && !isInternalText(cleaned) ? cleaned.slice(0, 80) : "";
}

function formatDay(key = "") {
  if (!key) return "Trip Day";
  return new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" });
}

function capitalize(value) {
  return String(value || "").replace(/^\w/, (char) => char.toUpperCase());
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
