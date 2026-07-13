import test from "node:test";
import assert from "node:assert/strict";
import { photoVisionJsonSchema, validatePhotoVision } from "../shared/schema.js";

test("schema is strict and named for per-photo vision", () => {
  assert.equal(photoVisionJsonSchema.additionalProperties, false);
  assert.ok(photoVisionJsonSchema.required.includes("curationSignals"));
});

test("validator rejects incomplete metadata", () => {
  const result = validatePhotoVision({ schemaVersion: "photo-vision-v1" });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 0);
});
