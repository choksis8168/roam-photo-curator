const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|gif|bmp|avif|tiff?|heic|heif)$/i;
const HEIC_EXTENSIONS = /\.(heic|heif)$/i;

export function isHeicFile(file = {}) {
  const name = String(file.name || file.filename || "");
  const type = String(file.type || "").toLowerCase();
  return HEIC_EXTENSIONS.test(name) || type === "image/heic" || type === "image/heif";
}

export function isImageCandidate(file = {}) {
  const type = String(file.type || "");
  const name = String(file.name || file.filename || "");
  if (type.startsWith("image/")) return true;
  return IMAGE_EXTENSIONS.test(name);
}
