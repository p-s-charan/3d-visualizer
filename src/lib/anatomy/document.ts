import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { meshBase64 } from "./bp3d";
import type { Scene } from "./scene";

// Wraps a 3D scene in a self-contained HTML page: Anatomy kit CSS, viewer CSS,
// the scene JSON and the bundled three.js viewer, all inline. Nothing loads
// from outside.

const root = process.cwd();
let assets: { css: string; js: string } | null = null;
function load() {
  if (assets && process.env.NODE_ENV === "production") return assets;
  assets = {
    css:
      readFileSync(path.join(root, "src", "lib", "anatomy", "iso.css"), "utf8") +
      "\n" +
      readFileSync(path.join(root, "src", "viewer3d", "viewer.css"), "utf8"),
    js: readFileSync(path.join(root, "src", "lib", "anatomy", "viewer3d.gen.js"), "utf8"),
  };
  return assets;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// JSON inside <script>: make sure it can never close the tag.
const safeJson = (v: unknown) =>
  JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));

// WebGL needs no network; blob: is allowed for three.js texture uploads.
export const FIGURE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src 'none'; connect-src 'none'; worker-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

const icon = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

export function figureDocument(opts: { scene: Scene; fig?: number }): string {
  const { css, js } = load();
  const { scene } = opts;
  const title = esc(scene.title);
  // real anatomy meshes travel inside the page (the frame may not fetch anything)
  const meshes: Record<string, string> = {};
  for (const p of scene.parts)
    for (const sh of p.shapes)
      if (sh.type === "mesh" && !meshes[sh.ref]) {
        const b = meshBase64(sh.ref);
        if (b) meshes[sh.ref] = b;
      }
  return `<!DOCTYPE html>
<html lang="en" class="iso" data-theme="light">
<head>
<meta charset="utf-8">
<script>/* viewport meta only when opened on its own: inside the iframe the frame's own size is the viewport */
if (window.top === window) { const m = document.createElement("meta"); m.name = "viewport"; m.content = "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover"; document.head.appendChild(m); }</script>
<meta http-equiv="Content-Security-Policy" content="${FIGURE_CSP.replace("frame-ancestors 'self'; ", "")}">
<title>${title} · Anatomy</title>
<style>${css}</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="frame"></div>
  <svg class="overlay" id="overlay" aria-hidden="true"></svg>
  <div class="labels" id="labels"></div>
  <div class="corner fig">Fig ${opts.fig ?? 1} · 3D</div>
  <div class="corner title">${title}</div>
  <div class="corner hint">Drag or slide Turn to rotate 360° · pinch or scroll to zoom · tap a part</div>
  <div class="corner readout" id="readout" aria-live="polite"></div>${scene.credit ? `
  <div class="corner credit">${esc(scene.credit)}</div>` : ""}
  <div class="tap-hint" aria-hidden="true">Tap any part to see its name</div>
  <p class="summary">${esc(scene.summary)}</p>
  <section class="cond" id="cond" aria-live="polite">
    <div class="chips" id="cond-chips" role="group" aria-label="Conditions"></div>
    <div class="cond-head"><h2 id="cond-name"></h2><button class="btn cond-more" id="cond-toggle" type="button" aria-expanded="false">Details</button><button class="btn cond-ok" id="cond-ok" type="button">Confirm</button></div>
    <p id="cond-sum"></p>
    <ul class="fx" id="cond-fx"></ul>
    <details class="more"><summary>Signs, tests and treatment</summary><p class="clin" id="cond-clin"></p></details>
    <button class="btn ghost-t" id="cond-ghost" type="button" aria-pressed="true">Fade healthy parts</button>
  </section>
  <section class="info" id="info" aria-live="polite">
    <div class="k" id="info-k"></div>
    <h2 id="info-name"></h2>
    <p id="info-desc"></p>
    <button class="btn info-more" id="info-more" type="button" aria-expanded="false" hidden>${icon('<path d="M6 9l6 6 6-6"/>')}<span>Key facts</span></button>
    <dl class="facts" id="info-facts" hidden></dl>
    <p class="pearl" id="info-pearl" hidden></p>
    <p class="sick-note" id="info-sick" hidden></p>
    <div class="acts">
      <button class="btn act" id="act-hide" data-s="Hide" type="button" title="Peel this part away to see what lies beneath">${icon('<path d="M3 3l18 18"/><path d="M10.6 6.1A10 10 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.4 3M6.6 6.6C4.3 8.1 3 12 3 12s4 6 9 6c1.6 0 3-.4 4.3-1.1"/>')}<span>Hide part</span></button>
      <button class="btn act" id="act-xray" data-s="Fade" type="button" aria-pressed="false" title="Make this part see-through to see what lies behind it">${icon('<circle cx="12" cy="12" r="8" stroke-dasharray="2.5 2.5"/><circle cx="12" cy="12" r="3"/>')}<span>Fade part</span></button>
      <button class="btn act detail" id="act-detail" data-s="Inspect" type="button" hidden title="Open a 3D model of just this part with every textbook landmark labelled">${icon('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M11 8v6M8 11h6"/>')}<span>Inspect in Detail →</span></button>
      <button class="btn act" id="act-only" data-s="Isolate" type="button" title="Show only this part">${icon('<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>')}<span>Only this</span></button>
      <button class="btn act" id="act-reset" data-s="Reset" type="button" hidden title="Bring back every hidden or faded part">${icon('<path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/>')}<span>Reset all</span></button>
    </div>
    <div class="nav">
      <button class="btn" id="info-prev" type="button" aria-label="Previous part">${icon('<path d="M15 6l-6 6 6 6"/>')}</button>
      <button class="btn" id="info-next" type="button" aria-label="Next part">${icon('<path d="M9 6l6 6-6 6"/>')}</button>
      <button class="btn" id="info-close" type="button" aria-label="Close">${icon('<path d="M6 6l12 12M18 6L6 18"/>')}</button>
    </div>
  </section>
  <button class="parts-tab" id="parts-tab" type="button" aria-expanded="false" aria-controls="legend" title="List every part">${icon('<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>')}<span>Parts</span></button>
  <nav class="legend" id="legend" aria-label="Parts"></nav>
  <div class="layers" id="layers" role="group" aria-label="Tissue layers"></div>
  <div class="tools" role="toolbar" aria-label="Figure controls">
    <div class="dials">
      <label class="dial"><span>${icon('<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/>')}Turn</span><input type="range" id="turn" min="0" max="360" step="1" value="0" aria-label="Turn the model all the way round"><output id="turn-v">0°</output></label>
      <label class="dial"><span>${icon('<path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/>')}Tilt</span><input type="range" id="tilt" min="-90" max="90" step="1" value="0" aria-label="Tilt the model up or down"><output id="tilt-v">0°</output></label>
    </div>
    <div class="row">
    <div class="health" id="health" role="group" aria-label="Condition">
      <button class="btn" type="button" data-health="ok" aria-pressed="true">Healthy</button>
      <button class="btn" type="button" data-health="sick" aria-pressed="false">${esc(scene.conditionLabel || "Diseased")}</button>
    </div>
    <button class="btn" id="btn-spin" type="button" aria-pressed="false" aria-label="Spin">${icon('<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/>')}<span>Spin</span></button>
    <button class="btn" id="btn-cut" type="button" aria-pressed="true" aria-label="Cutaway">${icon('<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>')}<span>Cutaway</span></button>
    <button class="btn" id="btn-flow" type="button" aria-pressed="true">${icon("")}<span>Pause</span></button>
    <button class="btn" id="btn-layers" type="button" aria-label="Tissue layers">${icon('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>')}<span>Layers</span></button>
    <button class="btn" id="btn-showall" type="button" hidden aria-label="Show everything again">${icon('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>')}<span>Show all</span></button>
    <button class="btn" id="btn-labels" type="button" aria-pressed="true" aria-label="Show labels">${icon('<path d="M4 7h10M4 12h7M4 17h10"/><circle cx="19" cy="12" r="2"/>')}<span>Labels</span></button>
    <div class="levels" id="levels" role="group" aria-label="How many labels" hidden>
      <button class="btn" type="button" data-level="basic" aria-pressed="true" title="Core landmarks only">Basic</button>
      <button class="btn" type="button" data-level="advanced" aria-pressed="false" title="Every labelled part, small branches too">Detailed</button>
    </div>
    <button class="btn" id="btn-out" type="button" aria-label="Zoom out">${icon('<path d="M5 12h14"/>')}</button>
    <button class="btn" id="btn-in" type="button" aria-label="Zoom in">${icon('<path d="M12 5v14M5 12h14"/>')}</button>
    <button class="btn" id="btn-more" type="button" aria-expanded="false" aria-label="More controls">${icon('<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>')}<span>More</span></button>
    <button class="btn" id="btn-fit" type="button" aria-label="Reset view"><i class="dk">${icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</i><i class="ph">${icon('<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>')}</i><span class="ph">Recentre</span></button>
    </div>
  </div>
</div>
<script type="application/json" id="scene">${safeJson(scene)}</script>
<script type="application/json" id="meshes">${safeJson(meshes)}</script>
<script>${js}</script>
</body>
</html>`;
}
