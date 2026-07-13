export const SCHEMA_VERSION = "photo-vision-v1";

export const sceneTypes = [
  "landscape",
  "city",
  "landmark",
  "beach",
  "mountain",
  "museum",
  "restaurant",
  "food",
  "hotel",
  "transit",
  "shopping",
  "nightlife",
  "portrait",
  "group_photo",
  "selfie",
  "animal",
  "document",
  "screenshot",
  "other"
];

const storyProperties = {
  visibleMoment: { type: "string", maxLength: 180 },
  peopleDescription: { type: "string", maxLength: 160 },
  settingDescription: { type: "string", maxLength: 160 },
  foodItems: { type: "array", items: { type: "string" }, maxItems: 8 },
  drinks: { type: "array", items: { type: "string" }, maxItems: 6 },
  specificObjects: { type: "array", items: { type: "string" }, maxItems: 10 },
  mood: { type: "string", maxLength: 80 },
  storyCaption: { type: "string", maxLength: 220 }
};

export const photoVisionJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "photoId", "content", "people", "quality", "curationSignals", "story", "caption", "uncertainty"],
  properties: {
    schemaVersion: { type: "string", enum: [SCHEMA_VERSION] },
    photoId: { type: "string" },
    content: {
      type: "object",
      additionalProperties: false,
      required: ["sceneType", "setting", "timeOfDay", "subjects", "activities", "notableObjects", "travelSignals", "locationHints", "isScreenshotOrDocument"],
      properties: {
        sceneType: { type: "string", enum: sceneTypes },
        setting: { type: "string", enum: ["indoor", "outdoor", "mixed", "unknown"] },
        timeOfDay: { type: "string", enum: ["day", "golden_hour", "night", "unknown"] },
        subjects: { type: "array", items: { type: "string" }, maxItems: 8 },
        activities: { type: "array", items: { type: "string" }, maxItems: 6 },
        notableObjects: { type: "array", items: { type: "string" }, maxItems: 8 },
        travelSignals: {
          type: "array",
          items: {
            type: "string",
            enum: ["landmark", "scenic_view", "local_food", "street_scene", "cultural_site", "transportation", "lodging", "signage", "souvenir", "social_moment", "ordinary_admin"]
          },
          maxItems: 6
        },
        locationHints: { type: "array", items: { type: "string" }, maxItems: 5 },
        isScreenshotOrDocument: { type: "boolean" }
      }
    },
    people: {
      type: "object",
      additionalProperties: false,
      required: ["peopleCount", "facesVisible", "mainFacesQuality", "poseQuality", "emotionalWarmth"],
      properties: {
        peopleCount: { type: "integer", minimum: 0, maximum: 20 },
        facesVisible: { type: "boolean" },
        mainFacesQuality: { type: "string", enum: ["none", "poor", "mixed", "good", "excellent", "unknown"] },
        poseQuality: { type: "string", enum: ["none", "awkward", "ordinary", "good", "excellent", "unknown"] },
        emotionalWarmth: { type: "number", minimum: 0, maximum: 1 }
      }
    },
    quality: {
      type: "object",
      additionalProperties: false,
      required: ["sharpness", "exposure", "composition", "color", "clutter", "aestheticScore", "issues"],
      properties: {
        sharpness: { type: "number", minimum: 0, maximum: 1 },
        exposure: { type: "number", minimum: 0, maximum: 1 },
        composition: { type: "number", minimum: 0, maximum: 1 },
        color: { type: "number", minimum: 0, maximum: 1 },
        clutter: { type: "number", minimum: 0, maximum: 1 },
        aestheticScore: { type: "number", minimum: 0, maximum: 1 },
        issues: {
          type: "array",
          items: {
            type: "string",
            enum: ["motion_blur", "out_of_focus", "underexposed", "overexposed", "harsh_lighting", "poor_framing", "obstruction", "low_information", "none"]
          },
          maxItems: 5
        }
      }
    },
    curationSignals: {
      type: "object",
      additionalProperties: false,
      required: ["memoryValue", "uniqueness", "recapUsefulness", "recommendedRole", "skipLikelihood", "shortReason"],
      properties: {
        memoryValue: { type: "number", minimum: 0, maximum: 1 },
        uniqueness: { type: "number", minimum: 0, maximum: 1 },
        recapUsefulness: { type: "number", minimum: 0, maximum: 1 },
        recommendedRole: { type: "string", enum: ["hero", "supporting", "context", "detail", "people", "food", "transition", "probably_skip"] },
        skipLikelihood: { type: "number", minimum: 0, maximum: 1 },
        shortReason: { type: "string", maxLength: 160 }
      }
    },
    story: {
      type: "object",
      additionalProperties: false,
      required: ["visibleMoment", "peopleDescription", "settingDescription", "foodItems", "drinks", "specificObjects", "mood", "storyCaption"],
      properties: storyProperties
    },
    caption: { type: "string", maxLength: 140 },
    uncertainty: {
      type: "object",
      additionalProperties: false,
      required: ["confidence", "needsHumanReview", "uncertainFields"],
      properties: {
        confidence: { type: "number", minimum: 0, maximum: 1 },
        needsHumanReview: { type: "boolean" },
        uncertainFields: { type: "array", items: { type: "string" }, maxItems: 6 }
      }
    }
  }
};

export function clamp01(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

export function validatePhotoVision(value) {
  const errors = [];
  if (!value || typeof value !== "object") errors.push("result must be an object");
  const root = value || {};
  for (const key of photoVisionJsonSchema.required) {
    if (!(key in root)) errors.push(`missing ${key}`);
  }
  if (root.schemaVersion !== SCHEMA_VERSION) errors.push("invalid schemaVersion");
  if (typeof root.photoId !== "string") errors.push("photoId must be a string");
  if (!sceneTypes.includes(root.content?.sceneType)) errors.push("invalid content.sceneType");
  if (!root.story || typeof root.story !== "object") errors.push("missing story");
  for (const key of Object.keys(storyProperties)) {
    if (!(key in (root.story || {}))) errors.push(`missing story.${key}`);
  }
  for (const path of [
    ["quality", "sharpness"],
    ["quality", "exposure"],
    ["quality", "composition"],
    ["quality", "color"],
    ["quality", "clutter"],
    ["quality", "aestheticScore"],
    ["curationSignals", "memoryValue"],
    ["curationSignals", "uniqueness"],
    ["curationSignals", "recapUsefulness"],
    ["curationSignals", "skipLikelihood"],
    ["uncertainty", "confidence"]
  ]) {
    const number = root[path[0]]?.[path[1]];
    if (typeof number !== "number" || number < 0 || number > 1) {
      errors.push(`${path.join(".")} must be 0..1`);
    }
  }
  return { ok: errors.length === 0, errors };
}
