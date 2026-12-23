# 3D Visualizer

> This project is vibecoded: built by describing what I wanted to an AI coding assistant (Claude) rather than writing the code by hand.

Live site: https://3d-visualizer-nine.vercel.app

Type any human body part or machine ("human heart", "jet engine", "knee joint") and the app asks Google Gemini to build a 3D model of it. The model opens in a full-screen, touch-friendly iframe: drag to rotate it all the way round, pinch or scroll to zoom, open or close the cutaway, tap parts to read about them, and watch the animated flow (blood, air, fuel) run through it.

## Run it

1. Get a free key at https://aistudio.google.com/apikey and put it in `.env.local`:
   ```
   GEMINI_API_KEY=your-key
   ```
   Optional: `GEMINI_MODEL=...` to pin a model. Otherwise the app lists the models your key can use and picks the newest Flash model, falling back to the next one on a rate limit.
   Or use OpenRouter instead: put `OPENROUTER_API_KEY=...` in `.env.local`. When it is set, the app uses OpenRouter with fast, non-reasoning free models (`qwen/qwen3-coder:free`, then `openrouter/free`, then `google/gemma-4-31b-it:free`), reasoning switched off. A model that stays silent for 30 s or stalls for 20 s is skipped. Pin one with `OPENROUTER_MODEL=...`. Raw OpenRouter status codes, errors and timings are logged in the terminal running the server (lines starting `[openrouter]`).
2. `npm install` (already done), then `npm run dev` and open http://localhost:3000.
   For the production build: `npm run build` then `npm start`.
   To use it from an iPad or phone on the same Wi-Fi: `npm run dev -- -H 0.0.0.0` and open `http://<laptop-ip>:3000`.

## How it works

### Real human anatomy (BodyParts3D)

Human anatomy is shown with **real meshes**, not drawn shapes: every bone, muscle, artery, vein, nerve and organ part comes from [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), segmented from an MRI scan of an adult in anatomical position. Install the library once (about 136 MB download, 65 MB prepared):

```
npm run anatomy-data
```

It downloads `isa_BP3D_4.0_obj_99.zip` and the parts lists into `data/bp3d/` (git-ignored), unpacks them, and writes `catalog.json` plus one compact binary mesh per structure (`scripts/bp3d.mjs`). For an anatomy search, Gemini only **chooses** the structures from that catalog, groups them into labelled parts and writes medical-school descriptions (`anatomySystemPrompt` in `prompt.ts`); `src/lib/anatomy/bp3d.ts` turns the choice into a scene of `mesh` shapes (right or left side, outliers dropped, framed on the subject) and the meshes travel inside the figure page. The viewer smooths them with one round of Loop subdivision. Machines, and anything the library does not contain, still use the shape generator below. Without the library, anatomy also falls back to the shape generator.

The library has no lung tissue, menisci or cruciate ligaments, so those do not appear in real-anatomy models. In development, `POST /api/generate {"query": "...", "replan": true}` rebuilds a real-anatomy model from its saved plan without calling Gemini.

Data credit (shown in every real-anatomy figure): "BodyParts3D, © The Database Center for Life Science licensed under CC Attribution 4.0 International".

### Shape generator

- `src/lib/anatomy/prompt.ts` is the system prompt. The model answers with JSON: named parts made of 3D shapes (tubes with tapering radii for muscles, vessels and nerves; lumpy ellipsoids for organs; lathes, extrusions, boxes, cylinders, tori and radial arrays), a cutaway plane, and flow paths.
- `src/lib/anatomy/scene.ts` defines that format and validates it (limits, numbers, ids, materials), and repairs JSON that was cut off.
- `src/lib/anatomy/gemini.ts` calls the Gemini REST API with streaming (no SDK), so the page shows progress.
- `src/lib/anatomy/cache.ts` stores each model in `.cache/models/<id>.json` plus `index.json`. The id is a hash of the normalised search, so "Human Heart" and "the human heart" hit the same entry and load instantly. The four quick-start models ship in `src/lib/anatomy/seeds3d/` and are restored if deleted. **Regenerate** builds a fresh version; the × on a cached card deletes it.
- `src/viewer3d/` is the 3D viewer (three.js): it builds the geometry, gives each part a physical material (wet tissue, muscle fibres, bone, metals), lights it, clips the outer layers for the cutaway, and draws the labels, callout lines, pins and info card. `scripts/build-viewer.mjs` bundles it with esbuild into `src/lib/anatomy/viewer3d.gen.js` before `dev` and `build` (`npm run viewer` rebuilds it by hand, `node scripts/build-viewer.mjs --watch` while editing the viewer).
- Picking a model first asks how to show it (`ViewChoice` in `src/app/explorer.tsx`): the textbook labelled diagram, or a bare model with parts to tap. On phones the model then opens in full screen. iPhone Safari has no full screen for web pages, so there the model fills the window and Safari's bars stay, unless the site is opened from a Home Screen icon.
- `src/lib/anatomy/document.ts` wraps a model in one self-contained HTML page with the kit's `iso.css` (copied from `kit/iso.css`, MIT), the viewer CSS, the model JSON and the bundled viewer inlined.
- Controls: drag (one finger) to turn the model freely in any direction (it stays still until you do; Spin starts an automatic turn), pinch or wheel to zoom, right-drag or two fingers to pan, double-click to reset; Spin, Cutaway, Pause flow, Labels, zoom and reset buttons; the Parts button on the right edge lists the parts for Basic or Detailed (tap one to highlight it and read its card); keys: arrows rotate or step through parts, +/−, 0 or R reset, S spin, C cutaway, space flow, Esc.
- The iframe is `sandbox="allow-scripts"` (no same-origin access) and the page is served with a strict CSP, so generated content cannot reach the app or the network.

Routes: `POST /api/generate` (server-sent events: progress, done, error), `GET /api/diagram/:id` (the figure page), `DELETE /api/diagram/:id`, `GET /api/diagrams` (cached list).

The skill's own rules ask for no labels or leader lines inside the drawing; this app adds them on purpose, as an overlay outside the figure, because clickable labels with callout lines were part of the brief.
