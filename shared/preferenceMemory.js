import { preferenceTags } from "./curation.js";

export function emptyPreferenceProfile() {
  return {
    version: 1,
    updatedAt: null,
    totalOverrides: 0,
    signals: {}
  };
}

export function applyPreferenceSignal(profile, photo, nextStatus, note = "") {
  if (!photo || !["keep", "skip"].includes(nextStatus)) return profile || emptyPreferenceProfile();
  const next = {
    ...emptyPreferenceProfile(),
    ...(profile || {}),
    signals: { ...((profile || {}).signals || {}) }
  };
  const tags = [...preferenceTags(photo), ...feedbackTags(note, nextStatus)].slice(0, 10);
  if (!tags.length) return next;
  const direction = nextStatus === "keep" ? 1 : -1;
  next.totalOverrides += 1;
  next.updatedAt = new Date().toISOString();
  for (const tag of tags) {
    const signal = { weight: 0, keepCount: 0, rejectCount: 0, count: 0, explicit: false, ...(next.signals[tag] || {}) };
    signal.count += 1;
    signal.explicit = signal.explicit || tag.startsWith("note:");
    if (direction > 0) signal.keepCount += 1;
    else signal.rejectCount += 1;
    signal.weight = Math.max(-1, Math.min(1, signal.weight + 0.18 * direction));
    next.signals[tag] = signal;
  }
  return next;
}

export function feedbackTags(note = "", status = "") {
  const text = String(note || "").toLowerCase();
  const tags = new Set();
  if (!text.trim()) return [];

  if (/eyes?\s+(are\s+)?closed|closed\s+eyes?|blink|blinking/.test(text)) tags.add("note:eyes_closed");
  if (/group|friends?|people|everyone/.test(text)) tags.add("note:group_friends");
  if (/view|scenery|scene|landscape|vista/.test(text)) tags.add("note:great_view");
  if (/candid|funny|laugh|laughing|natural/.test(text)) tags.add("note:candid");
  if (/duplicate|same|repeat|redundant/.test(text)) tags.add("note:duplicate");
  if (/bad\s+angle|angle|awkward|crooked/.test(text)) tags.add("note:bad_angle");
  if (/lighting|light|shadow|harsh|washed|dark/.test(text)) tags.add("note:lighting");
  if (/blurry|blur|focus|soft/.test(text)) tags.add("note:blur");
  if (/food|pasta|meal|restaurant|table|drink|wine/.test(text)) tags.add("note:food");

  if (!tags.size && status === "keep") tags.add("note:liked_detail");
  if (!tags.size && status === "skip") tags.add("note:disliked_detail");
  return [...tags];
}

export function preferenceObservations(profile) {
  const entries = Object.entries((profile || {}).signals || {})
    .filter(([, signal]) => isStrongSignal(signal))
    .sort((a, b) => Number(Boolean(b[1].explicit)) - Number(Boolean(a[1].explicit)) || Math.abs(b[1].weight) - Math.abs(a[1].weight) || b[1].count - a[1].count)
    .slice(0, 4);

  if (!entries.length) {
    return ["No strong preferences learned yet. Override a few keep/reject decisions and Roam will adapt."];
  }

  return entries.map(([tag, signal]) => {
    const label = friendlyTag(tag, signal.weight > 0);
    return signal.weight > 0 ? `You often keep ${label}.` : `You often reject ${label}.`;
  });
}

export function friendlyTag(tag, keeping = true) {
  const clean = tag.replace(/^scene:/, "").replace(/^role:/, "").replace(/^note:/, "");
  const labels = {
    eyes_closed: "photos where eyes are closed",
    group_friends: keeping ? "group photos with friends" : "group photos that do not feel right",
    great_view: "views and scenery you like",
    candid: "funny or candid moments",
    duplicate: "duplicate or repeated shots",
    bad_angle: "bad angles",
    lighting: "lighting you do not like",
    blur: "blurry or out-of-focus shots",
    food: "food and table details",
    liked_detail: "details you called out",
    disliked_detail: "details you called out",
    people: "candid people moments",
    landmarks: "landmark moments",
    scenery: "scenic views",
    screenshots: "screenshots or admin photos",
    screenshot: "screenshots or admin photos",
    document: "screenshots or admin photos",
    documents: "screenshots or admin photos",
    details: "supporting detail shots",
    detail: "supporting detail shots",
    hero: "big recap hero shots",
    supporting: "supporting detail shots",
    context: "context-setting travel photos",
    other: "miscellaneous travel moments",
    probably_skip: "low-recap-value photos",
    portrait: "people portraits",
    group_photo: "group photos",
    selfie: "selfies and friend moments",
    restaurant: "restaurant moments",
    landmark: "landmark moments",
    landscape: "scenic views",
    city: "city views",
    beach: "beach photos",
    mountain: "mountain views",
    museum: "museum and culture moments",
    travel: "travel moments",
    people_moment: "candid people moments"
  };
  return labels[tag] || labels[clean] || clean.replaceAll("_", " ");
}

function isStrongSignal(signal = {}) {
  if (signal.explicit) return signal.count >= 1 && Math.abs(signal.weight) >= 0.16;
  return signal.count >= 2 && Math.abs(signal.weight) >= 0.3;
}
