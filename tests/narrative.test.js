import test from "node:test";
import assert from "node:assert/strict";
import { buildFallbackTripStory, photoStoryCaption, sanitizeTripStory } from "../shared/narrative.js";

function keeper(id, overrides = {}) {
  return {
    id,
    filename: overrides.filename || `${id}.jpg`,
    dayKey: overrides.dayKey || "2026-07-01",
    decision: { status: "keep", confidence: 0.8, explanation: "Kept for the recap." },
    vision: {
      caption: overrides.caption || "Trip photo analyzed with local fallback signals.",
      content: {
        sceneType: overrides.sceneType || "other",
        subjects: overrides.subjects || [],
        activities: overrides.activities || [],
        notableObjects: overrides.notableObjects || [],
        travelSignals: overrides.travelSignals || [],
        locationHints: overrides.locationHints || [],
        isScreenshotOrDocument: false
      },
      people: {
        peopleCount: overrides.peopleCount || 0,
        emotionalWarmth: overrides.emotionalWarmth ?? 0.4
      },
      curationSignals: {
        recommendedRole: overrides.role || "supporting"
      },
      story: {
        visibleMoment: overrides.visibleMoment || "",
        peopleDescription: overrides.peopleDescription || "",
        settingDescription: overrides.settingDescription || "",
        foodItems: overrides.foodItems || [],
        drinks: overrides.drinks || [],
        specificObjects: overrides.specificObjects || [],
        mood: overrides.mood || "",
        storyCaption: overrides.storyCaption || ""
      }
    }
  };
}

function storyText(story) {
  return [
    story.tripTitle,
    story.openingParagraph,
    ...story.days.flatMap((day) => [day.headline, day.narrative])
  ].join(" ");
}

test("fallback trip story does not emit raw internal labels", () => {
  const story = buildFallbackTripStory([
    keeper("a", { sceneType: "other", role: "supporting" }),
    keeper("b", { sceneType: "other", role: "context" }),
    keeper("c", { sceneType: "document", role: "probably_skip" })
  ]);

  assert.doesNotMatch(storyText(story), /\b(other|supporting|context|probably_skip|fallback|low_information)\b/i);
});

test("fallback boilerplate captions are replaced with travel-friendly captions", () => {
  const caption = photoStoryCaption(keeper("fallback-caption", {
    caption: "Trip photo analyzed with local fallback signals.",
    sceneType: "landscape",
    travelSignals: ["scenic_view"]
  }));

  assert.doesNotMatch(caption, /fallback|local fallback|Trip photo analyzed/i);
  assert.match(caption, /scenic/i);
});

test("missing location hints produce graceful generic travel language", () => {
  const story = buildFallbackTripStory([
    keeper("quiet", { sceneType: "landscape", travelSignals: ["scenic_view"], locationHints: [] })
  ]);

  assert.match(story.days[0].narrative, /open-air landscape moments|story stays/i);
  assert.doesNotMatch(storyText(story), /\bRome|Italy|Paris|London\b/i);
});

test("location hints are used when present", () => {
  const story = buildFallbackTripStory([
    keeper("rome", { sceneType: "landmark", travelSignals: ["landmark"], locationHints: ["Rome"] })
  ]);

  assert.match(story.openingParagraph, /Rome/);
  assert.match(story.days[0].headline, /Rome/);
});

test("OpenAI story sanitation removes implementation-y prose", () => {
  const photos = [keeper("a", { sceneType: "food", travelSignals: ["local_food"] })];
  const story = sanitizeTripStory({
    tripTitle: "other",
    openingParagraph: "Trip photo analyzed with local fallback signals.",
    days: [{
      dayKey: "2026-07-01",
      headline: "supporting",
      narrative: "Local fallback ranked this low_information context.",
      photoIds: ["a"]
    }]
  }, photos);

  assert.doesNotMatch(storyText(story), /\b(other|supporting|context|fallback|low_information)\b/i);
  assert.deepEqual(story.days[0].photoIds, ["a"]);
});

test("people metadata produces a warm people phrase", () => {
  const story = buildFallbackTripStory([
    keeper("friends", {
      sceneType: "group_photo",
      travelSignals: ["social_moment"],
      peopleCount: 3,
      emotionalWarmth: 0.9,
      subjects: ["friends smiling"],
      activities: ["posing together"]
    })
  ]);

  assert.match(story.days[0].narrative, /cheesing with friends|warm group moments/i);
});

test("food metadata produces a food table phrase using detected objects", () => {
  const story = buildFallbackTripStory([
    keeper("meal", {
      sceneType: "restaurant",
      travelSignals: ["local_food"],
      notableObjects: ["pasta", "plates", "drinks", "table"]
    })
  ]);

  assert.match(story.days[0].narrative, /pasta|plates|drinks|food stop|table details/i);
});

test("city and landmark metadata produces city or landmark phrasing", () => {
  const story = buildFallbackTripStory([
    keeper("street", {
      sceneType: "city",
      travelSignals: ["street_scene", "landmark"],
      subjects: ["city street"],
      notableObjects: ["landmark", "buildings"]
    }),
    keeper("view", {
      sceneType: "landmark",
      travelSignals: ["landmark"]
    })
  ]);

  assert.match(story.days[0].narrative, /city streets|landmark views/i);
});

test("transit metadata produces in-between travel phrasing", () => {
  const story = buildFallbackTripStory([
    keeper("station", {
      sceneType: "transit",
      travelSignals: ["transportation"],
      notableObjects: ["platform", "tickets"]
    })
  ]);

  assert.match(story.days[0].narrative, /in-between travel moments/i);
});

test("fallback story avoids generic boilerplate and raw labels", () => {
  const story = buildFallbackTripStory([
    keeper("scene", {
      sceneType: "museum",
      travelSignals: ["cultural_site"],
      notableObjects: ["statue"]
    })
  ]);
  const text = storyText(story);

  assert.doesNotMatch(text, /a few distinct travel moments|visible scenes and details|Without strong location clues|fallback|unknown|supporting|context/i);
  assert.match(text, /museum or cultural stops/i);
});

test("people by river bridge with wine produces concrete story details", () => {
  const story = buildFallbackTripStory([
    keeper("river-friends", {
      sceneType: "group_photo",
      travelSignals: ["social_moment", "street_scene"],
      peopleCount: 3,
      emotionalWarmth: 0.92,
      subjects: ["three people smiling", "river"],
      activities: ["group selfie"],
      notableObjects: ["wine glass", "river", "bridge", "city backdrop"],
      visibleMoment: "three people smiling by a river",
      peopleDescription: "smiling group of friends",
      settingDescription: "river with bridge and city backdrop",
      drinks: ["wine"],
      specificObjects: ["river", "bridge", "wine glass"],
      mood: "warm",
      storyCaption: "Smiling with friends by the river, wine in hand, with a bridge behind them."
    })
  ]);
  const text = storyText(story);

  assert.match(text, /smiling|friends|group/i);
  assert.match(text, /river/i);
  assert.match(text, /bridge/i);
  assert.match(text, /wine/i);
  assert.doesNotMatch(text, /scenic views|visible moments/i);
});

test("pasta gnocchi restaurant table with wine glasses produces concrete food story details", () => {
  const story = buildFallbackTripStory([
    keeper("pasta-table", {
      sceneType: "restaurant",
      travelSignals: ["local_food"],
      subjects: ["restaurant table", "pasta dinner"],
      activities: ["eating dinner"],
      notableObjects: ["pasta", "gnocchi", "plates", "wine glasses", "restaurant table"],
      visibleMoment: "pasta and gnocchi dinner on a restaurant table",
      settingDescription: "cozy restaurant table",
      foodItems: ["pasta", "gnocchi"],
      drinks: ["wine"],
      specificObjects: ["plates", "wine glasses", "restaurant table"],
      mood: "cozy",
      storyCaption: "Pasta, gnocchi, wine glasses, and plates across a cozy restaurant table."
    })
  ]);
  const text = storyText(story);

  assert.match(text, /pasta/i);
  assert.match(text, /gnocchi/i);
  assert.match(text, /restaurant table|food stop/i);
  assert.match(text, /wine/i);
  assert.doesNotMatch(text, /scenic views|visible moments/i);
});
