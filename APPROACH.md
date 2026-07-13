# Approach

## What I built and why

I built "Roam Photo Curator", a local-first web app that turns a messy trip photo folder into a curated day-by-day recap. The user uploads a folder or set of photos, the app reads local signals, groups photos into days and moments, identifies likely duplicates/bursts, uses AI vision to produce structured metadata, recommends keepers/rejections with explanations, lets the user override decisions, learns from those overrides, and exports a travel-story recap.

I picked this problem because I thought it had a pretty valuable use case especially as I myself have encountered this pain point many times. After a trip, people often have hundreds of photos that are emotionally valuable but tedious to sort. The valuable product is not a chat panel; it is a workflow that does the annoying first pass while keeping the user in control. AI is useful here because it can recognize visible travel context — people moments, food, landmarks, streets, scenery, table details — but the product still needs deterministic guardrails around privacy, latency, duplicates, and failure states. I also allow the AI to learn from user preferences when the user manually overrides AI decisions such as if I repeatedly skip photos where my head is tilted a certain way. Thus, in a deployed version of this app where we save user profiles, this would allow the app to be personalized for my preferences on what I want to keep in a photo album. 

The slice I optimized for is: “I just got back from a trip. Help me quickly get from folder chaos to a recap I can review and export.”

## Key decisions and tradeoffs

### AI is part of the curation workflow, not the UI surface

I intentionally did not build a chatbot. The AI appears as structured decisions in the product:

- per-photo scene, object, people, quality, and story metadata
- visible keep/skip explanations
- uncertainty and fallback language
- day-by-day travel narrative
- preference memory from user overrides

The model does not directly “own” the final album. It enriches each photo with structured metadata, and the app combines that with deterministic local curation logic.

### Local-first browser processing

Original photos stay in the browser as `File`/object URL references. The browser creates compressed thumbnails, computes lightweight local metrics, groups photos, and performs the first curation pass. The backend receives compressed thumbnails and local metrics, not full-resolution originals.

That was a deliberate privacy and simplicity tradeoff. It avoids building user accounts, storage, upload management, background workers, and deletion semantics. The downside is that very large folders can put memory pressure on the browser.

### Structured vision over freeform captions

The OpenAI call uses structured output for per-photo metadata rather than asking for vague captions. The schema includes scene type, subjects, activities, notable objects, location hints, people signals, quality scores, curation signals, uncertainty, and story fields. This made the rest of the app easier to inspect, test, and degrade gracefully.

### Deterministic curation after AI enrichment

The final keep/reject/review suggestion is deterministic. It uses local image metrics, vision metadata, duplicate cluster context, preference controls, and learned override signals. This is more predictable than asking the model to pick an entire album in one prompt.

The tradeoff is that the scoring logic can be imperfect. For example, duplicate detection needed special handling for social/selfie moments because two near-identical people photos may receive slightly different captions or scene labels. I treated those bugs as product bugs in clustering and explanation logic, not just “prompt harder” issues.

### Bounded AI usage for larger folders

The app is designed to handle folders around 100 photos without sending every image to OpenAI. It does a local-first pass over all photos, then selects a bounded set for AI analysis: top cluster representatives, likely keepers, close calls, and diverse samples across days. Obvious duplicate losers, screenshots/admin photos, and very low-quality photos can stay local.

This keeps latency and API usage reasonable, but it means not every photo gets equal model attention. The UI makes that visible with `openai`, `fallback`, and `local_skipped` metadata rather than pretending every decision came from the model. I also give users the option to analyze more photos with AI if the "local_skipped" pass loses too much valuable information. 

### Accounting for different file types 

Travel folders from iPhones often include HEIC/HEIF images, so the app accepts `.heic`, `.HEIC`, `.heif`, and `.HEIF` by extension even when the browser leaves the MIME type blank. The backend attempts HEIC conversion with `sharp` first, then falls back to `heic-convert` when the local `sharp`/libvips build cannot decode an iPhone HEIC. Converted HEICs become JPEG thumbnails for local metrics and AI analysis.

If conversion fails, the app keeps the photo visible, preserves the original, marks it as needing conversion, and exposes the technical error in the debug panel. One failed HEIC should not poison the whole folder import.

### Preference memory learns from explicit review

The app supports manual keep/reject overrides and optional written feedback like “my eyes were closed” or “great group photo.” Those notes stay local in `localStorage` and are converted into simple preference signals. This makes preference memory more legible than silently inferring taste from clicks alone.

I removed the manual “Review” action because it was redundant: once the user is manually reviewing a photo, the useful choices are keep or reject.

## Architecture

```text
Browser
  - folder / multi-file upload
  - HEIC detection and client-to-server conversion request
  - thumbnail creation for browser-decodable images
  - local metrics: blur, contrast, brightness, saturation, entropy, interest regions
  - perceptual hash for duplicate/burst grouping
  - day grouping and semantic re-clustering
  - preference controls and local preference memory
  - manual keep/reject overrides with optional feedback notes
  - deterministic curation and explanation rendering
  - trip story/contact-sheet export

Node backend
  - static app serving
  - GET /api/health
  - GET /api/ai/status
  - POST /api/convert/heic
  - POST /api/ai/analyze-batch
  - POST /api/ai/story
  - server-only OpenAI API key
  - OpenAI structured vision metadata
  - OpenAI metadata-based narrative generation
  - schema-compatible fallback responses
```



## What I intentionally left out

- Chat UI
- Accounts/auth
- Database-backed projects
- Cloud photo storage
- Permanent deletion
- Social sharing
- Advanced photo editing
- Face identity recognition
- RAW and video support
- Background job queues
- Multi-provider AI abstraction
- Server-side PDF rendering

These were intentional cuts. For a one-day solo build, the core product risk was not whether I could add more surfaces; it was whether the curation loop could feel useful, inspectable, and safe in front of a real user.

## What breaks first under pressure

- Browser memory is the first scaling limit. The app keeps original `File` references and generated thumbnails in a single browser session. It is reasonable for small/medium trip folders, but a production version would need streaming, caching, and more aggressive object URL cleanup.
- Local metrics are lightweight approximations. Blur, composition, and duplicate detection are useful enough for a first pass, but they are not a substitute for robust image-quality models or embeddings.
- EXIF/date handling is limited. The app uses local file metadata and filename/date fallbacks rather than full EXIF parsing with timezones, GPS, and orientation edge cases.
- HEIC conversion is much better with the `heic-convert` fallback, but image codecs are still a brittle part of any browser-local photo workflow. The important product behavior is that failures are preserved and explained, not silently dropped.
- OpenAI rate limits and quota can affect the richness of the result. The app bounds candidate selection and has fallback metadata, but fewer successful vision calls means less specific story text.
- The narrative can only be as concrete as the structured metadata. I added richer story fields so food/people/location details can appear, but the app should avoid hallucinating places when the model is uncertain.



## What I would build next

1. Add robust EXIF parsing, including orientation, timestamp source, timezone handling, and GPS-derived location hints.
2. Cache per-photo analysis by image hash, model, and schema version so re-uploads are instant and cheaper.
3. Add better duplicate detection with image embeddings or a stronger perceptual hash, especially for social bursts and edited photos.
4. Stream progress from the backend with SSE so rate-limit retries and long HEIC conversions feel less mysterious.
5. Add a “review queue” mode focused only on close calls, duplicates, and low-confidence AI suggestions.
6. Let users export selected originals as a zip with cleaned filenames, alongside the HTML recap.
7. Add a deployed demo URL and a sample trip folder so reviewers can experience the happy path without needing their own photos.
8. Persist projects locally with IndexedDB, so a user can close the tab and resume a curation session later.
9. Build account-backed preference memory. The current version keeps preference memory simple and local: it learns from manual keep/reject overrides and optional feedback notes. A production version should develop a richer user taste profile over time. If a user consistently rejects photos because of a recurring pose, head angle, facial expression, lighting style, or composition, Roam should learn that pattern and apply it to future trips. With auth and accounts, those preferences could persist across sessions and devices, making the curator feel increasingly personalized — closer to “this knows how I choose photos” than a generic album sorter.

## How I used AI tools

I used AI tools to move quickly through implementation, but I tried to keep the product calls explicit: no chat UI, no permanent deletion, no opaque “AI says so” decisions, bounded model usage for large folders, graceful fallbacks, and visible metadata. The most useful iteration came from testing real trip photos and then tightening the product around the failures: duplicate people moments, generic story language, rate limits, manual preference learning, and HEIC edge cases.

The final shape is intentionally modest: one focused workflow, polished where it matters, with AI doing real work inside the curation loop rather than sitting beside it.
