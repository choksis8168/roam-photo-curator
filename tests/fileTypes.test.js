import test from "node:test";
import assert from "node:assert/strict";
import { isHeicFile, isImageCandidate } from "../shared/fileTypes.js";

test("image candidate detection accepts jpg case variants and empty MIME types", () => {
  assert.equal(isImageCandidate({ name: "IMG_0001.JPG", type: "" }), true);
  assert.equal(isImageCandidate({ name: "IMG_0002.jpg", type: "" }), true);
});

test("image candidate detection accepts heic case variants and empty MIME types", () => {
  assert.equal(isImageCandidate({ name: "IMG_0003.heic", type: "" }), true);
  assert.equal(isImageCandidate({ name: "IMG_0004.HEIC", type: "" }), true);
  assert.equal(isHeicFile({ name: "IMG_0004.HEIC", type: "" }), true);
});

test("image candidate detection still accepts image MIME types", () => {
  assert.equal(isImageCandidate({ name: "camera-export", type: "image/jpeg" }), true);
  assert.equal(isImageCandidate({ name: "camera-export", type: "image/heic" }), true);
  assert.equal(isHeicFile({ name: "camera-export", type: "image/heic" }), true);
});
