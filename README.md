# Trip Photo Curator

Turn a messy trip photo folder into a curated day-by-day recap.

This is a local-first web app for reviewing travel photos. The browser keeps the original files, compresses thumbnails, computes local image-quality metrics, and sends only compressed thumbnails to a small Node backend. If `OPENAI_API_KEY` is configured, the backend uses OpenAI vision with strict structured JSON. If the key is missing or an API call fails, the app intentionally falls back to local heuristics and still produces a useful recap.

## What Works

- Folder or multi-image upload
- Mixed JPG/PNG/WebP/HEIC folder handling
- Browser-side thumbnail compression before API calls
- Browser-side local metrics: brightness, contrast, blur/sharpness, saturation, entropy, simple perceptual hash
- Backend-only OpenAI API key
- Local-first AI candidate selection for larger folders
- Structured per-photo vision metadata
- Schema-compatible fallback metadata
- Day grouping
- Burst/duplicate clustering by timestamp proximity and visual hash
- Deterministic, preference-aware keeper selection
- Keep/skip/review explanations with confidence
- Manual override for every decision
- Printable contact sheet / recap export

## Run Locally

Requires Node 20+.

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## OpenAI Mode

```bash
cp .env.example .env
```

Set:

```env
OPENAI_API_KEY=your_key_here
OPENAI_VISION_MODEL=gpt-5.5
OPENAI_NARRATIVE_MODEL=gpt-5.5
OPENAI_IMAGE_DETAIL=high
THUMBNAIL_LONG_EDGE=1280
OPENAI_MAX_PHOTOS_PER_RUN=40
OPENAI_ANALYSIS_CONCURRENCY=1
OPENAI_ANALYSIS_MAX_RETRIES=2
OPENAI_ANALYSIS_RETRY_BASE_MS=1000
```

The model is intentionally configurable. The current default favors richer semantic recognition for people, food, streets, landmarks, transit, and table details while still sending compressed thumbnails rather than originals. `OPENAI_IMAGE_DETAIL=high` is recommended for travel-photo recognition; `low` is faster/cheaper but can miss concrete objects because the model receives a lower-resolution image.

For larger folders, Roam does a local-first pass over every photo, clusters likely bursts/duplicates, assigns schema-compatible local metadata, then sends only a bounded candidate set to OpenAI. By default that cap is `OPENAI_MAX_PHOTOS_PER_RUN=40`: top cluster representatives, likely keepers, close calls, and diverse day samples. Obvious duplicate losers and screenshots/admin photos stay local unless you manually request more analysis. OpenAI concurrency defaults to `1` to avoid stampeding TPM limits.

## Fallback Mode

Leave `OPENAI_API_KEY` empty or unset:

```bash
npm run dev
```

The status pill will show fallback mode. The app still compresses images, computes local metrics, clusters likely bursts/duplicates, chooses keepers, explains decisions, and exports a recap. Photos skipped by the OpenAI budget are marked as `local_skipped` in the per-photo debug panel.

## HEIC Photos

HEIC/HEIF files are accepted by extension, even when the browser leaves `file.type` blank. The backend includes a `/api/convert/heic` endpoint powered by `sharp`, with `heic-convert` as a JS fallback when the local libvips build cannot decode iPhone HEIC images, to convert HEIC images into JPEG thumbnails for local metrics and OpenAI analysis. Run `npm install` before local testing so `sharp` is present. HEIC decode support depends on the installed `sharp`/libvips build; if conversion is unavailable or a specific HEIC fails, Roam keeps the photo visible as a review item, preserves the original, shows a friendly fallback, and includes the technical conversion error in the photo’s vision metadata/debug panel. Mixed folders continue processing JPG/PNG/WebP photos even when some HEIC files fail.

## Test

```bash
npm test
```

The tests cover schema compatibility, fallback metadata, selective AI candidate selection, narrative behavior, and deterministic curation behavior.

## Privacy Notes

- Full-resolution originals are not uploaded to OpenAI.
- Originals stay in the browser as `File`/object URL references for review and export.
- The backend receives compressed thumbnails and local metrics only.
- The app never permanently deletes photos. It only suggests keep/skip/review.
