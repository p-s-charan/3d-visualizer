// 3D figure viewer: renders a Scene with three.js inside the sandboxed iframe.
// Drag to rotate all the way round, pinch or scroll to zoom, two fingers or
// right-drag to pan. Labels with callout lines follow the model as it turns.
import * as THREE from "three";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import type { Condition, Effect, Scene, Vec3 } from "../lib/anatomy/scene";
import { buildShape, mergeAll } from "./geometry";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";

// Bounding-volume trees make picking, label anchoring and the "is this label
// hidden?" checks fast even on dense meshes (folded brain, vessel trees).
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
import { makeMaterials, TONES, type PartMaterials } from "./materials";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const NS = "http://www.w3.org/2000/svg";
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const pad2 = (n: number) => String(n).padStart(2, "0");
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const data: Scene = JSON.parse($("#scene").textContent || "{}");
const stage = $("#stage");
const overlay = $("#overlay") as unknown as SVGSVGElement;
const labelsEl = $("#labels");
const info = $("#info");
const legend = $("#legend");
const readout = $("#readout");
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const params = new URLSearchParams(location.search);
let theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;

/* ---------------- renderer */
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
} catch {
  stage.insertAdjacentHTML("beforeend", '<p class="nogl">This figure needs WebGL, which is turned off or not supported in this browser.</p>');
  throw new Error("no webgl");
}
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.localClippingEnabled = true;
renderer.domElement.className = "gl";
renderer.domElement.setAttribute("aria-label", data.title);
renderer.domElement.setAttribute("role", "img");
stage.prepend(renderer.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 5000);

const hemi = new THREE.HemisphereLight("#ffffff", "#8a7a70", 0.55);
scene.add(hemi);
const key = new THREE.DirectionalLight("#fff6ec", 2.1);
key.castShadow = true;
key.shadow.mapSize.set(innerWidth < 700 ? 1024 : 2048, innerWidth < 700 ? 1024 : 2048);
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.6;
scene.add(key, key.target);
const rim = new THREE.DirectionalLight("#cfe0ff", 0.9);
scene.add(rim);

/* ---------------- build the model */
type PartRT = {
  id: string; n: number; name: string; desc: string; shell: boolean;
  group: THREE.Group; meshes: THREE.Mesh[]; inners: THREE.Mesh[];
  /** main material set, plus any second one (a muscle's tendons) */
  mats: PartMaterials; sets: PartMaterials[];
  anchor: THREE.Vector3; center: THREE.Vector3; radius: number;
  screen: { x: number; y: number; z: number; behind: boolean };
  occluded: boolean; side: "left" | "right";
  /** dissection state: peeled away, or see-through */
  hidden: boolean; xray: boolean; layer: string;
  /** disease view: how this part is changed, its torn slab, its lesions */
  sick?: Effect; tearPlanes?: THREE.Plane[]; spots?: THREE.Object3D; gone?: boolean;
  label?: HTMLButtonElement; pin?: HTMLButtonElement;
  leader?: SVGPathElement; tip?: SVGCircleElement;
};
// Tissue layers a student can peel away or bring back.
const LAYERS: [string, string][] = [
  ["skin", "Skin & fat"], ["muscle", "Muscles & tendons"], ["ligament", "Ligaments & cartilage"], ["artery", "Arteries"],
  ["vein", "Veins"], ["nerve", "Nerves"], ["organ", "Organs"], ["bone", "Bones"],
];
function layerOf(material: string): string {
  if (/muscle|tendon/.test(material)) return "muscle";
  if (/ligament|cartilage|membrane/.test(material)) return "ligament";
  if (/artery|capillary/.test(material)) return "artery";
  if (material === "vein") return "vein";
  if (material === "nerve") return "nerve";
  if (/bone|marrow|enamel/.test(material)) return "bone";
  if (/skin|fat/.test(material)) return "skin";
  return "organ";
}
/** solid enough to hide what is behind it */
const solid = (o: { hidden: boolean; xray: boolean; mats: PartMaterials }) => !o.hidden && !o.xray && o.mats.base.opacity >= 0.6;
/**
 * Real muscles end in tendons: blend the last stretch of each end from red
 * muscle into glistening white tendon, as in an atlas plate.
 */
const TENDON = new THREE.Color("#efe7da");
function tendonEnds(g: THREE.BufferGeometry, set: PartMaterials) {
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const size = bb.getSize(new THREE.Vector3());
  const L = size.x >= size.y && size.x >= size.z ? "x" : size.y >= size.z ? "y" : "z";
  const lo = bb.min[L], len = size[L] || 1;
  const pos = g.attributes.position as THREE.BufferAttribute;
  const muscle = set.base.color.clone();
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const t = (v[L] - lo) / len;
    const edge = Math.min(t, 1 - t); // 0 at the ends
    const w = 1 - THREE.MathUtils.smoothstep(edge, 0.03, 0.11);
    c.copy(muscle).lerp(TENDON, w * 0.92);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  set.front.color.set(0xffffff);
  set.inside.color.set(0xffffff);
}
// healthy vs diseased view state (see "healthy vs diseased" below)
let condition: Condition | null = null;
let sickGhost = true;
/** the condition picker card is up (until Confirm) */
let condPicking = false;
const sickFocus = () => !!condition && sickGhost;
const model = new THREE.Group();
scene.add(model);
const parts: PartRT[] = [];
const byMesh = new Map<THREE.Object3D, PartRT>();
const pickables: THREE.Mesh[] = [];

// Overall size first, so texture repeats and flow widths scale with the model.
// "turn" lays the whole model over (an engine built along y lies horizontal);
// it is baked into geometry, anchors, flows and the cut plane.
const DEG = Math.PI / 180;
const turn = data.turn ? new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(data.turn[0] * DEG, data.turn[1] * DEG, data.turn[2] * DEG, "XYZ")) : null;
const turnVec = (p: Vec3) => { const v = new THREE.Vector3(...p); if (turn) v.applyMatrix4(turn); return v; };
const roughBox = new THREE.Box3();
const tmpGeos: THREE.BufferGeometry[][] = data.parts.map((p, i) => {
  const geos = p.shapes.flatMap((s) => buildShape(s, i * 7.31 + 1));
  if (turn) geos.forEach((g) => g.applyMatrix4(turn));
  geos.forEach((g) => {
    g.computeBoundingBox();
    roughBox.union(g.boundingBox!);
  });
  return geos;
});
const roughSize = roughBox.getSize(new THREE.Vector3()).length() || 100;

// Cutaway plane: shell parts are clipped on one side so the inside shows.
const anyShell = data.parts.some((p) => p.shell);
const cutCfg = data.cut ?? (anyShell ? { axis: "z" as const, at: roughBox.getCenter(new THREE.Vector3()).z, side: 1 as const } : null);
const axisVec = (a: "x" | "y" | "z") => new THREE.Vector3(a === "x" ? 1 : 0, a === "y" ? 1 : 0, a === "z" ? 1 : 0);
const cutPlane = cutCfg ? new THREE.Plane(axisVec(cutCfg.axis).multiplyScalar(-(cutCfg.side ?? 1)), (cutCfg.side ?? 1) * cutCfg.at) : null;
if (cutPlane && turn && data.cut) cutPlane.applyMatrix4(turn);
let cutOn = !!cutPlane;

data.parts.forEach((p, i) => {
  const geos = mergeAll(tmpGeos[i]);
  const box = new THREE.Box3();
  geos.forEach((g) => { g.computeBoundingBox(); box.union(g.boundingBox!); });
  const size = box.getSize(new THREE.Vector3()).length();
  const mats = makeMaterials(p.material, p.color, size);
  const sets = [mats];
  const alt = new Map<string, PartMaterials>();
  const group = new THREE.Group();
  group.name = p.id;
  const meshes: THREE.Mesh[] = [], inners: THREE.Mesh[] = [];
  for (const g of geos) {
    const key = g.userData.alt as string | undefined;
    let set = mats;
    if (key) {
      if (!alt.has(key)) { alt.set(key, makeMaterials(key, undefined, size)); sets.push(alt.get(key)!); }
      set = alt.get(key)!;
    }
    if (p.material === "muscle" && g.userData.real && !key) tendonEnds(g, set);
    if (g.attributes.color) set.front.vertexColors = set.inside.vertexColors = true;
    g.computeBoundsTree();
    const m = new THREE.Mesh(g, set.front);
    m.castShadow = set.base.opacity > 0.6;
    m.receiveShadow = true;
    m.userData.set = set;
    group.add(m);
    meshes.push(m);
    pickables.push(m);
    if (p.shell) {
      // the inside of the cut wall, seen through the opening
      const inner = new THREE.Mesh(g, set.inside);
      inner.receiveShadow = true;
      group.add(inner);
      inners.push(inner);
    }
  }
  model.add(group);
  const rt: PartRT = {
    id: p.id, n: i + 1, name: p.name, desc: p.desc, shell: !!p.shell, group, meshes, inners, mats, sets,
    anchor: new THREE.Vector3(), center: box.getCenter(new THREE.Vector3()), radius: size / 2,
    screen: { x: 0, y: 0, z: 0, behind: false }, occluded: false, side: "right",
    hidden: false, xray: false, layer: layerOf(p.material),
  };
  rt.anchor.copy(findAnchor(rt, p.anchor));
  parts.push(rt);
  meshes.forEach((m) => byMesh.set(m, rt));
});
applyCut();

function kept(pt: THREE.Vector3, rt?: PartRT) {
  if (rt?.tearPlanes) return !rt.tearPlanes.every((pl) => pl.distanceToPoint(pt) < 0);
  return !(cutOn && cutPlane && rt?.shell && cutPlane.distanceToPoint(pt) < 0);
}

// The label point: the model's anchor snapped to the surface, or the surface
// point nearest the part's centre (on the side the cutaway keeps).
function findAnchor(rt: PartRT, hint?: Vec3, eye?: THREE.Vector3) {
  const target = hint ? turnVec(hint) : rt.center.clone();
  // with a framed subject, aim labels at the part of each structure that is in view
  if (!hint && data.focus) {
    const c = new THREE.Vector3(...data.focus.center);
    const off = target.clone().sub(c);
    if (off.length() > data.focus.radius * 0.75) target.copy(c).add(off.setLength(data.focus.radius * 0.75));
  }
  const cands: { v: THREE.Vector3; d: number }[] = [];
  const v = new THREE.Vector3();
  for (const m of rt.meshes) {
    const pos = m.geometry.attributes.position as THREE.BufferAttribute;
    const step = Math.max(1, Math.floor(pos.count / 3000));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i);
      if (rt.shell && cutOn && cutPlane && cutPlane.distanceToPoint(v) < 0) continue;
      cands.push({ v: v.clone(), d: v.distanceToSquared(target) });
    }
  }
  if (!cands.length) return rt.center.clone();
  // only points the opening view actually shows (a long muscle reaches off screen)
  if (eye && homeCam) {
    const ndc = new THREE.Vector3();
    const inView = cands.filter((c) => {
      ndc.copy(c.v).project(homeCam!);
      return ndc.z < 1 && Math.abs(ndc.x) < 0.8 && Math.abs(ndc.y) < 0.8;
    });
    if (inView.length) cands.splice(0, cands.length, ...inView);
  }
  cands.sort((a, b) => a.d - b.d);
  if (!eye) return cands[0].v;
  // Prefer a point near the hint that can be seen from the starting view,
  // so labels point at something visible rather than into the model.
  const rc = new THREE.Raycaster();
  const tries = cands.filter((_, i) => i < 10 || i % Math.max(1, Math.floor(cands.length / 40)) === 0).slice(0, 50);
  for (const c of tries) {
    const dir = c.v.clone().sub(eye);
    const dist = dir.length();
    rc.set(eye, dir.normalize());
    rc.far = dist - Math.max(0.3, rt.radius * 0.02);
    const blocked = rc.intersectObjects(pickables, false).some((h) => {
      const o = byMesh.get(h.object);
      return !!o && o !== rt && solid(o) && kept(h.point, o);
    });
    if (!blocked) return c.v;
  }
  return cands[0].v;
}
let homeCam: THREE.PerspectiveCamera | null = null;
function placeAnchors() {
  homeCam = camera.clone();
  homeCam.position.copy(home.pos);
  homeCam.up.set(0, 1, 0);
  homeCam.lookAt(home.target);
  homeCam.updateMatrixWorld();
  homeCam.updateProjectionMatrix();
  parts.forEach((p) => p.anchor.copy(findAnchor(p, data.parts[p.n - 1].anchor, home.pos)));
}

/* ---------------- flows: glowing particles moving along paths */
type FlowRT = { curve: THREE.CatmullRomCurve3; len: number; speed: number; dots: THREE.InstancedMesh; n: number; tube: THREE.Mesh };
const flows: FlowRT[] = [];
const flowR = roughSize * 0.0045;
for (const f of data.flows) {
  const curve = new THREE.CatmullRomCurve3(f.path.map(turnVec), false, "centripetal");
  const len = curve.getLength();
  if (!(len > 1)) continue;
  const color = new THREE.Color(TONES[f.tone] ?? TONES.cyan);
  const r = f.r ?? flowR;
  const tube = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.min(400, Math.max(32, Math.round(len / 2))), r * 0.9, 8),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false }),
  );
  tube.renderOrder = 2;
  const n = clamp(Math.round(len / (roughSize * 0.035)), 4, 70);
  const dots = new THREE.InstancedMesh(
    new THREE.SphereGeometry(r * 1.9, 10, 8),
    new THREE.MeshBasicMaterial({ color: color.clone().lerp(new THREE.Color("#ffffff"), 0.25), transparent: true, depthWrite: false }),
    n,
  );
  dots.renderOrder = 3;
  dots.frustumCulled = false;
  model.add(tube, dots);
  flows.push({ curve, len, speed: f.speed ?? 1, dots, n, tube });
}
let flowing = !reduce, flowT = 0;
const m4 = new THREE.Matrix4(), q0 = new THREE.Quaternion(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
function placeFlows() {
  const unitsPerSec = roughSize * 0.09;
  for (const f of flows) {
    for (let i = 0; i < f.n; i++) {
      const s = ((((flowT * f.speed * unitsPerSec) / f.len + i / f.n) % 1) + 1) % 1;
      f.curve.getPointAt(s, pv);
      const fadeIn = Math.min(1, s * 12, (1 - s) * 12);
      sv.setScalar(Math.max(0.001, fadeIn));
      f.dots.setMatrixAt(i, m4.compose(pv, q0, sv));
    }
    f.dots.instanceMatrix.needsUpdate = true;
  }
}
placeFlows();

/* ---------------- framing, ground and lights */
const box = new THREE.Box3().setFromObject(model);
const sphere = box.getBoundingSphere(new THREE.Sphere());
const R = sphere.radius || 50;
const ground = new THREE.Mesh(new THREE.PlaneGeometry(R * 8, R * 8), new THREE.ShadowMaterial({ opacity: 0.16 }));
ground.rotation.x = -Math.PI / 2;
ground.position.y = box.min.y - R * 0.04;
ground.receiveShadow = true;
scene.add(ground);
key.position.copy(sphere.center).add(new THREE.Vector3(R * 1.2, R * 2.4, R * 1.6));
key.target.position.copy(sphere.center);
const sc = key.shadow.camera;
sc.left = sc.bottom = -R * 1.6;
sc.right = sc.top = R * 1.6;
sc.near = R * 0.5;
sc.far = R * 6;
sc.updateProjectionMatrix();
rim.position.copy(sphere.center).add(new THREE.Vector3(-R * 2, R * 0.8, -R * 1.8));
camera.near = R / 50;
camera.far = R * 40;

// Trackball: drag turns the model freely in every direction (over the top,
// underneath, upside down), not only round a fixed vertical axis.
const controls = Object.assign(new TrackballControls(camera, renderer.domElement), {
  // the model only spins by itself when the Spin button asks for it
  autoRotate: false,
  autoRotateSpeed: 1.4,
});
controls.target.copy(sphere.center);
controls.rotateSpeed = 3.2;
controls.zoomSpeed = 1.1;
controls.panSpeed = 0.6;
controls.dynamicDampingFactor = 0.14;
controls.minDistance = R * 0.25;
controls.maxDistance = R * 7;
controls.keys = ["", "", ""]; // our own keyboard shortcuts use A/S/D

// Ambient occlusion: soft contact shadows where muscles, vessels and bones
// meet, which is most of what makes tissue read as real and solid. Skipped
// on small screens to keep phones smooth.
const aoOn = innerWidth >= 700 && !/Mobi|Android/i.test(navigator.userAgent);
let composer: EffectComposer | null = null;
let aoPass: GTAOPass | null = null;
if (aoOn) {
  try {
    // multisampled target keeps edges as smooth as the plain renderer
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { samples: 4, type: THREE.HalfFloatType }));
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.addPass(new RenderPass(scene, camera));
    aoPass = new GTAOPass(scene, camera, 1, 1);
    aoPass.updateGtaoMaterial({ radius: R * 0.06, distanceExponent: 1.5, thickness: R * 0.02, scale: 1.1, samples: 12 });
    aoPass.blendIntensity = 1;
    composer.addPass(aoPass);
    composer.addPass(new OutputPass());
  } catch {
    composer = null;
  }
}

// the opening view frames the subject (scene.focus) when the model reaches further
const view = data.focus ? new THREE.Sphere(new THREE.Vector3(...data.focus.center), data.focus.radius) : sphere;
const home = { target: view.center.clone(), pos: new THREE.Vector3() };
let wide = false;
const labelW = () => clamp(stage.clientWidth * 0.15, 118, 190);
function homeDistance(radius = view.radius) {
  const W = stage.clientWidth, H = stage.clientHeight;
  const usableW = wide ? W - 2 * (labelW() + 40) : W - 24;
  const usableH = H - (W < 700 ? 170 : 180);
  const vfov = (camera.fov * Math.PI) / 180;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (usableW / H));
  const fitH = radius / Math.sin(vfov / 2) * (H / usableH);
  const fitW = radius / Math.sin(hfov / 2);
  return Math.max(fitH, fitW) * 0.92;
}
function computeHome() {
  const dir = new THREE.Vector3(0.62, 0.38, 1).normalize();
  home.pos.copy(view.center).addScaledVector(dir, homeDistance());
}

/* ---------------- labels, pins and callout lines */
function buildChrome() {
  labelsEl.textContent = "";
  overlay.textContent = "";
  legend.textContent = "";
  const ol = document.createElement("ol");
  for (const p of parts) {
    const leader = document.createElementNS(NS, "path");
    leader.setAttribute("class", "leader");
    const tip = document.createElementNS(NS, "circle");
    tip.setAttribute("class", "tip");
    tip.setAttribute("r", "2.6");
    overlay.append(leader, tip);
    const label = document.createElement("button");
    label.type = "button";
    label.className = "label";
    label.innerHTML = '<span class="n"></span><span class="t"></span>';
    label.firstElementChild!.textContent = pad2(p.n);
    label.lastElementChild!.textContent = p.name;
    label.setAttribute("aria-label", `${p.n}. ${p.name}`);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "pin";
    pin.textContent = String(p.n);
    pin.setAttribute("aria-label", `${p.n}. ${p.name}`);
    for (const el of [label, pin]) {
      el.addEventListener("click", (e) => { e.stopPropagation(); select(selected === p ? null : p, true); });
      // a moving label is hard to hit: stop the spin as soon as a finger or the mouse goes down on it
      el.addEventListener("pointerdown", () => { if (controls.autoRotate) { controls.autoRotate = false; syncSpin(); } });
      el.addEventListener("pointerenter", () => setHover(p));
      el.addEventListener("pointerleave", () => setHover(null));
    }
    labelsEl.append(label, pin);
    Object.assign(p, { label, pin, leader, tip });
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.id = p.id;
    b.innerHTML = '<span class="n"></span><span></span>';
    b.firstElementChild!.textContent = pad2(p.n);
    b.lastElementChild!.textContent = p.name;
    b.addEventListener("click", () => { select(p, true); legend.classList.remove("show"); });
    li.append(b);
    ol.append(li);
  }
  const infoLeader = document.createElementNS(NS, "path");
  infoLeader.setAttribute("class", "leader on info-leader");
  overlay.append(infoLeader);
  legend.append(ol);
}

const v3 = new THREE.Vector3();
function project(p: PartRT) {
  v3.copy(p.anchor);
  model.localToWorld(v3);
  const camSpace = v3.clone().applyMatrix4(camera.matrixWorldInverse);
  v3.project(camera);
  p.screen.x = (v3.x * 0.5 + 0.5) * stage.clientWidth;
  p.screen.y = (-v3.y * 0.5 + 0.5) * stage.clientHeight;
  p.screen.z = -camSpace.z;
  p.screen.behind = camSpace.z > 0;
}

// Is something else in front of this label's point?
const ray = new THREE.Raycaster();
function occlusion() {
  const camPos = camera.position;
  for (const p of parts) {
    const world = p.anchor.clone();
    model.localToWorld(world);
    const dir = world.clone().sub(camPos);
    const dist = dir.length();
    ray.set(camPos, dir.normalize());
    ray.far = dist - R * 0.06; // small gaps (a vessel on a wall) do not count
    const hits = ray.intersectObjects(pickables, false);
    p.occluded = hits.some((h) => {
      const o = byMesh.get(h.object);
      if (!o || o === p) return false;
      if (selected && o !== selected) return false; // ghosted parts do not hide labels
      if (!solid(o)) return false;
      return kept(h.point, o);
    });
  }
}

let labelsOn = true;
function layoutLabels() {
  const W = stage.clientWidth, H = stage.clientHeight;
  overlay.setAttribute("viewBox", `0 0 ${W} ${H}`);
  parts.forEach(project);
  const showLabels = wide && labelsOn;
  const lw = labelW();
  if (showLabels) {
    // left/right by where the point is on screen, so lines never cross the model
    const sorted = [...parts].sort((a, b) => a.screen.x - b.screen.x);
    const half = Math.ceil(sorted.length / 2);
    sorted.forEach((p, i) => {
      const want = i < half ? "left" : "right";
      // hysteresis: only switch when clearly on the other side of the middle
      if (p.side !== want && Math.abs(p.screen.x - W / 2) > 20) p.side = want;
      else if (p.side !== want && !p.label!.dataset.side) p.side = want;
    });
    const top = 54, bottom = H - 136;
    for (const p of parts) if (p.hidden) {
      p.label!.classList.add("off"); p.pin!.classList.add("off");
      p.leader!.setAttribute("d", ""); p.tip!.setAttribute("r", "0");
    }
    for (const side of ["left", "right"] as const) {
      const col = parts.filter((p) => p.side === side && !p.hidden).sort((a, b) => a.screen.y - b.screen.y);
      // spacing from each label's real height (long names wrap to two lines)
      const hs = col.map((p) => Math.max(30, p.label!.offsetHeight || 30));
      const total = hs.reduce((x, y) => x + y + 2, 0);
      const squeeze = Math.min(1, (bottom - top) / Math.max(1, total));
      const gapAt = (i: number) => ((hs[i - 1] + hs[i]) / 2 + 2) * squeeze;
      const ys = col.map((p) => clamp(p.screen.y, top, bottom));
      for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + gapAt(i));
      if (ys.length && ys[ys.length - 1] > bottom) {
        ys[ys.length - 1] = bottom;
        for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - gapAt(i + 1));
      }
      col.forEach((p, i) => {
        const L = p.label!;
        const y = ys[i];
        const x = side === "left" ? 18 : W - 18 - lw;
        L.dataset.side = side;
        L.style.transform = `translate(${x}px, ${y}px) translateY(-50%)`;
        L.style.width = lw + "px";
        L.classList.remove("off");
        L.classList.toggle("dim", p.occluded);
        const edge = side === "left" ? 18 + Math.min(lw, L.offsetWidth || lw) + 4 : W - 18 - Math.min(lw, L.offsetWidth || lw) - 4;
        const elbow = side === "left" ? edge + 14 : edge - 14;
        const ax = p.screen.x, ay = p.screen.y;
        p.leader!.setAttribute("d", `M${ax.toFixed(1)},${ay.toFixed(1)} L${elbow.toFixed(1)},${y.toFixed(1)} L${edge.toFixed(1)},${y.toFixed(1)}`);
        p.leader!.classList.toggle("dim", p.occluded);
        p.tip!.setAttribute("cx", ax.toFixed(1));
        p.tip!.setAttribute("cy", ay.toFixed(1));
        p.tip!.setAttribute("r", "2.6");
        p.tip!.classList.toggle("dim", p.occluded);
        p.pin!.classList.add("off");
      });
    }
  } else {
    // Numbered pins: start at each part's point, then push overlapping pins
    // apart so every number stays readable and tappable; a short line ties a
    // moved pin back to its point.
    const shown = parts.filter((p) => labelsOn && !p.screen.behind && !p.hidden);
    const pos = new Map(shown.map((p) => [p, { x: p.screen.x, y: p.screen.y }]));
    const MIN = 31; // pin 24px + its 3px tap margin on each side
    for (let it = 0; it < 24; it++) {
      let moved = false;
      for (let i = 0; i < shown.length; i++)
        for (let j = i + 1; j < shown.length; j++) {
          const a = pos.get(shown[i])!, b = pos.get(shown[j])!;
          let dx = b.x - a.x, dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          if (d >= MIN) continue;
          if (d < 0.01) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1; }
          const push = (MIN - d) / 2 + 0.2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
          moved = true;
        }
      if (!moved) break;
    }
    for (const p of parts) {
      p.label!.classList.add("off");
      const P = p.pin!;
      const at = pos.get(p);
      P.classList.toggle("off", !at);
      if (!at) { p.leader!.setAttribute("d", ""); p.tip!.setAttribute("r", "0"); continue; }
      at.x = clamp(at.x, 14, W - 14);
      at.y = clamp(at.y, 40, H - 120);
      P.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
      P.classList.toggle("dim", p.occluded && p !== selected);
      P.style.zIndex = String(1000 - Math.round(p.screen.z));
      const off = Math.hypot(at.x - p.screen.x, at.y - p.screen.y) > 6;
      p.leader!.setAttribute("d", off ? `M${p.screen.x.toFixed(1)},${p.screen.y.toFixed(1)} L${at.x.toFixed(1)},${at.y.toFixed(1)}` : "");
      p.leader!.classList.toggle("dim", p.occluded);
      p.tip!.setAttribute("cx", p.screen.x.toFixed(1));
      p.tip!.setAttribute("cy", p.screen.y.toFixed(1));
      p.tip!.setAttribute("r", off ? "1.8" : "0");
    }
  }
  // narrow screens: a callout line from the selected part to its info card
  const il = overlay.querySelector(".info-leader")!;
  if (!wide && selected && info.classList.contains("show")) {
    const r = info.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    const x = clamp(selected.screen.x, r.left - sr.left + 20, r.right - sr.left - 20);
    il.setAttribute("d", `M${selected.screen.x.toFixed(1)},${selected.screen.y.toFixed(1)} L${x.toFixed(1)},${(r.top - sr.top).toFixed(1)}`);
  } else il.setAttribute("d", "");
}

/* ---------------- hover and selection */
let hover: PartRT | null = null;
let selected: PartRT | null = null;
const lit = new THREE.Color("#3b82f6");
function paint() {
  for (const p of parts) {
    const ghost = (!!selected && p !== selected) || (p.xray && p !== selected) || (!selected && sickFocus() && !p.sick);
    const glow = p === selected ? 0.22 : p === hover ? 0.12 : 0;
    p.group.visible = !p.hidden && !p.gone;
    p.label?.classList.toggle("sick", !!p.sick);
    p.pin?.classList.toggle("sick", !!p.sick);
    p.leader?.classList.toggle("sick", !!p.sick);
    p.tip?.classList.toggle("sick", !!p.sick);
    p.label?.classList.toggle("faded", !!condition && !p.sick);
    for (const set of p.sets) {
      const m = set.front;
      const sickGhostOp = p.layer === "bone" ? 0.22 : p.layer === "muscle" || p.layer === "skin" ? 0.05 : 0.12;
      const op = ghost ? Math.min(!selected && sickFocus() && !p.sick ? sickGhostOp : p.xray ? 0.13 : 0.16, set.base.opacity) : set.base.opacity;
      m.transparent = op < 1;
      m.opacity = op;
      m.depthWrite = op >= 0.6;
      set.inside.transparent = m.transparent;
      set.inside.opacity = op;
      set.inside.depthWrite = m.depthWrite;
      if (glow) { m.emissive.copy(lit); m.emissiveIntensity = glow * 1.4; }
      else { m.emissive.copy(set.base.emissive); m.emissiveIntensity = set.base.emissiveIntensity; }
    }
    p.meshes.forEach((mesh) => { mesh.castShadow = !ghost && (mesh.userData.set as PartMaterials).base.opacity > 0.6; mesh.renderOrder = ghost ? 1 : 0; });
    p.label?.classList.toggle("on", p === selected || p === hover);
    p.pin?.classList.toggle("on", p === selected);
    p.leader?.classList.toggle("on", p === selected || p === hover);
    p.tip?.classList.toggle("on", p === selected || p === hover);
  }
  legend.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", !!selected && b.dataset.id === selected.id);
    const q = parts.find((x) => x.id === b.dataset.id);
    b.classList.toggle("peeled", !!q?.hidden);
  });
  syncDissect();
}
function setHover(p: PartRT | null) {
  if (hover === p) return;
  hover = p;
  renderer.domElement.style.cursor = p ? "pointer" : "";
  paint();
}
function select(p: PartRT | null, fromUi = false) {
  selected = p;
  stage.classList.toggle("has-sel", !!p);
  stage.classList.toggle("has-sel-ui", !!p);
  if (p) {
    $("#info-k").textContent = `Part ${pad2(p.n)} of ${pad2(parts.length)}`;
    $("#info-name").textContent = p.name;
    $("#info-desc").textContent = p.desc;
    const sickNote = document.getElementById("info-sick");
    if (sickNote) {
      sickNote.hidden = !(condition && p.sick);
      if (condition && p.sick) sickNote.innerHTML = `<b></b> <span></span>`, sickNote.querySelector("b")!.textContent = condition.name + ":", sickNote.querySelector("span")!.textContent = p.sick.note;
    }
    info.classList.add("show");
    document.getElementById("cond")?.classList.remove("show");
    // swing the orbit centre to the part, keep the distance
    const world = p.center.clone();
    model.localToWorld(world);
    flyTo(world, camera.position.clone().add(world.clone().sub(controls.target)), 650);
    controls.autoRotate = false;
    syncSpin();
  } else {
    info.classList.remove("show");
    syncCondition();
  }
  paint();
  updateReadout();
  parent.postMessage({ type: "anatomy:select", id: p?.id ?? null, name: p?.name ?? null, fromUi }, "*");
}
function step(d: number) {
  const i = selected ? parts.indexOf(selected) : d > 0 ? -1 : 0;
  select(parts[(i + d + parts.length) % parts.length], true);
}

/* ---------------- picking */
const pointer = new THREE.Vector2();
function pick(cx: number, cy: number): PartRT | null {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(pointer, camera);
  ray.far = Infinity;
  for (const h of ray.intersectObjects(pickables, false)) {
    const p = byMesh.get(h.object);
    if (!p || p.hidden) continue; // peeled away
    if (p.xray && p !== selected) continue; // see-through: pick what is behind
    if (!kept(h.point, p)) continue; // clipped away by the cutaway
    if (selected && p !== selected) continue; // ghosts are see-through
    return p;
  }
  // with a part selected, a click on a ghost picks it
  // with a part selected, a click on a ghost picks it; an X-rayed part is picked when nothing is behind it
  for (const h of ray.intersectObjects(pickables, false)) {
    const p = byMesh.get(h.object);
    if (p && !p.hidden && (selected || p.xray) && kept(h.point, p)) return p;
  }
  return null;
}

/* ---------------- dissection: go deeper, X-ray, isolate, layers */
const dissectBtn = document.getElementById("btn-showall");
const layersEl = document.getElementById("layers");
function syncDissect() {
  const changed = parts.some((p) => p.hidden || p.xray);
  if (dissectBtn) dissectBtn.hidden = !changed;
  if (selected) {
    $("#act-hide").setAttribute("aria-pressed", String(selected.hidden));
    $("#act-xray").setAttribute("aria-pressed", String(selected.xray));
    $("#act-xray").querySelector("span")!.textContent = selected.xray ? "Solid" : "X-ray";
  }
  layersEl?.querySelectorAll<HTMLInputElement>("input[data-layer]").forEach((cb) => {
    const ps = parts.filter((p) => p.layer === cb.dataset.layer);
    cb.checked = ps.some((p) => !p.hidden);
    cb.indeterminate = cb.checked && ps.some((p) => p.hidden);
  });
}
function afterDissect() {
  placeAnchors();
  occlusion();
  paint();
}
/** Peel the part away to see what lies beneath it. */
function goDeeper(p: PartRT) {
  p.hidden = true;
  p.xray = false;
  select(null);
  afterDissect();
}
function isolate(p: PartRT) {
  for (const q of parts) { q.hidden = q !== p; q.xray = false; }
  afterDissect();
  select(p, true);
}
function showAll() {
  for (const q of parts) { q.hidden = false; q.xray = false; }
  afterDissect();
}

/* ---------------- healthy vs diseased */
const condEl = document.getElementById("cond");
const healthBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-health]")];
const baseColors = new Map<PartMaterials, [THREE.Color, THREE.Color]>();
for (const p of parts) for (const set of p.sets) baseColors.set(set, [set.front.color.clone(), set.base.color.clone()]);
const PLAQUE = "#e6cf7a";

/** main axis of a part: the direction its vertices spread most along */
function principalAxis(p: PartRT) {
  const pts: THREE.Vector3[] = [], nrms: THREE.Vector3[] = [];
  const v = new THREE.Vector3();
  for (const m of p.meshes) {
    const pos = m.geometry.attributes.position, nor = m.geometry.attributes.normal;
    const stride = Math.max(1, Math.floor(pos.count / 1500));
    for (let i = 0; i < pos.count; i += stride) {
      pts.push(v.fromBufferAttribute(pos, i).clone());
      nrms.push(nor ? new THREE.Vector3().fromBufferAttribute(nor, i).normalize() : new THREE.Vector3(0, 1, 0));
    }
  }
  const c = new THREE.Vector3();
  pts.forEach((q) => c.add(q));
  c.divideScalar(Math.max(1, pts.length));
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const q of pts) {
    const d = [q.x - c.x, q.y - c.y, q.z - c.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i * 3 + j] += d[i] * d[j];
  }
  let a = new THREE.Vector3(1, 0.7, 0.4).normalize();
  for (let it = 0; it < 30; it++) {
    a = new THREE.Vector3(cov[0] * a.x + cov[1] * a.y + cov[2] * a.z, cov[3] * a.x + cov[4] * a.y + cov[5] * a.z, cov[6] * a.x + cov[7] * a.y + cov[8] * a.z);
    if (a.lengthSq() < 1e-12) { a.set(0, 1, 0); break; }
    a.normalize();
  }
  let lo = Infinity, hi = -Infinity;
  for (const q of pts) { const t = q.clone().sub(c).dot(a); lo = Math.min(lo, t); hi = Math.max(hi, t); }
  return { center: c, axis: a, length: hi - lo, pts, nrms };
}
function tintPart(p: PartRT, color: string, k: number) {
  const c = new THREE.Color(color);
  for (const set of p.sets) {
    set.front.color.lerp(c, k);
    set.inside.color.lerp(c, k);
    set.base.color.lerp(c, k);
  }
}
function scalePart(p: PartRT, s: number) {
  p.group.scale.setScalar(s);
  p.group.position.copy(p.center).multiplyScalar(1 - s);
}
/** small lumps on the surface: plaques, nodules, osteophytes, infarcts */
function addSpots(p: PartRT, color: string, amount: number, pts: THREE.Vector3[], nrms: THREE.Vector3[]) {
  const n = Math.round(5 + amount * 14);
  const r = Math.max(0.3, Math.min(p.radius, view.radius * 0.3) * (0.03 + amount * 0.03));
  const geo = new THREE.IcosahedronGeometry(r, 2);
  const mat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.55, clearcoat: 0.3 });
  const inst = new THREE.InstancedMesh(geo, mat, n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  let seed = p.n * 97 + 13;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  // gather lesions into 1-3 patches, as real ones are
  const seeds = [0, 1, 2].map(() => pts[Math.floor(rnd() * pts.length)]);
  const near = Math.min(p.radius * 0.45, r * 6);
  const pool = pts.map((_, i) => i).filter((i) => seeds.some((s0) => s0 && pts[i].distanceTo(s0) < near));
  const from = pool.length > n ? pool : pts.map((_, i) => i);
  const Y = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < n; i++) {
    const idx = from[Math.floor(rnd() * from.length)];
    const pt = pts[idx], nrm = nrms[idx] ?? Y;
    const k = 0.6 + rnd() * 0.8;
    sc.set(k, k * 0.45, k); // flat lumps that hug the surface
    q.setFromUnitVectors(Y, nrm);
    inst.setMatrixAt(i, m.compose(pt, q, sc));
  }
  inst.castShadow = true;
  p.group.add(inst);
  return inst;
}
function clearCondition() {
  for (const p of parts) {
    for (const set of p.sets) {
      const b = baseColors.get(set)!;
      set.front.color.copy(b[0]);
      set.inside.color.copy(b[0]);
      set.base.color.copy(b[1]);
    }
    scalePart(p, 1);
    if (p.spots) { p.group.remove(p.spots); (p.spots as THREE.InstancedMesh).geometry.dispose(); p.spots = undefined; }
    p.tearPlanes = undefined;
    p.sick = undefined;
    p.gone = false;
  }
}
function applyCondition(c: Condition | null) {
  clearCondition();
  condition = c;
  if (c) for (const e of c.effects) {
    const p = parts.find((x) => x.id === e.part);
    if (!p) continue;
    p.sick = e;
    const a = e.amount ?? 0.6;
    const { center, axis, length, pts, nrms } = principalAxis(p);
    switch (e.kind) {
      case "tear": {
        const gap = length * (0.08 + a * 0.12);
        const at = center.dot(axis) + length * 0.06;
        p.tearPlanes = [
          new THREE.Plane(axis.clone().negate(), at - gap / 2),
          new THREE.Plane(axis.clone(), -(at + gap / 2)),
        ];
        tintPart(p, "#b5545a", 0.25 * a); // bruised, haemorrhagic ends
        break;
      }
      case "thin": scalePart(p, 1 - 0.4 * a); tintPart(p, e.color ?? "#cbbfae", 0.35 * a); break;
      case "swell": scalePart(p, 1 + 0.3 * a); tintPart(p, e.color ?? "#d0453a", 0.25 * a); break;
      case "shrink": scalePart(p, 1 - 0.3 * a); tintPart(p, e.color ?? "#b8a89a", 0.3 * a); break;
      case "narrow": scalePart(p, 1 - 0.35 * a); p.spots = addSpots(p, e.color ?? PLAQUE, a * 0.7, pts, nrms); break;
      case "spots": p.spots = addSpots(p, e.color ?? "#5a2424", a, pts, nrms); break;
      case "tint": tintPart(p, e.color ?? "#4a1f1f", 0.35 + 0.5 * a); break;
      case "remove": p.gone = true; break;
    }
  }
  applyCut();
  // flow particles would hide the lesions: hide them while a condition shows
  for (const f of flows) { f.dots.visible = !c; f.tube.visible = !c; }
  for (const p of parts) p.anchor.copy(findAnchor(p, data.parts[p.n - 1]?.anchor));
  afterDissect();
  syncCondition();
  // bring the changed parts into view
  if (c) frameSick();
}
/** Fly to the changed parts: small ones weigh more, so a meniscus beats a femur. */
function frameSick() {
  const sick = parts.filter((p) => p.sick);
  if (!sick.length) return;
  const ctr = new THREE.Vector3();
  let wsum = 0;
  for (const p of sick) { const w = 1 / Math.max(1, p.radius); ctr.addScaledVector(p.center, w); wsum += w; }
  ctr.divideScalar(wsum);
  // size of the lesion area: big bones count only by a typical small part's size
  const radii = sick.map((p) => p.radius).sort((x, y) => x - y);
  const typical = radii[Math.floor((radii.length - 1) / 2)];
  let r = 0;
  for (const p of sick) r = Math.max(r, Math.min(p.center.distanceTo(ctr), typical * 2) + Math.min(p.radius, typical));
  r = clamp(r, Math.min(view.radius * 0.35, roughSize * 0.09), view.radius);
  const d = homeDistance(r);
  const dir = camera.position.clone().sub(controls.target).normalize();
  // the card covers the lower part of the screen: lift the region above it
  const H = stage.clientHeight;
  const card = document.getElementById("cond")?.offsetHeight ?? 0;
  const perPx = (2 * d * Math.tan((camera.fov * Math.PI) / 360)) / H;
  const up = camera.up.clone().normalize();
  const tgt = ctr.clone().addScaledVector(up, -(card * 0.5) * perPx);
  flyTo(tgt, tgt.clone().addScaledVector(dir, d), 800);
}
/** The card stays a slim bar (conditions + name) so the diagram is clear; Details opens it. */
function setCondOpen(open: boolean) {
  const el = document.getElementById("cond");
  if (!el) return;
  el.classList.toggle("open", open);
  const t = document.getElementById("cond-toggle");
  if (t) { t.setAttribute("aria-expanded", String(open)); t.textContent = open ? "Hide details" : "Details"; }
}
function syncCondition() {
  const condEl = document.getElementById("cond");
  document.querySelectorAll<HTMLButtonElement>("[data-health]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.health === "sick") === !!condition)));
  stage.classList.toggle("diseased", !!condition);
  if (!condEl) return;
  condEl.classList.toggle("show", !!condition && !selected && condPicking);
  if (!condition) return;
  condEl.querySelectorAll<HTMLButtonElement>(".chip").forEach((b) => b.setAttribute("aria-pressed", String(b.textContent === condition!.name)));
  $("#cond-name").textContent = condition.name;
  $("#cond-sum").textContent = condition.summary;
  $("#cond-clin").textContent = condition.clinical ?? "";
  const ul = $("#cond-fx");
  ul.textContent = "";
  for (const e of condition.effects) {
    const p = parts.find((x) => x.id === e.part);
    if (!p) continue;
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.innerHTML = "<b></b> <span></span>";
    b.querySelector("b")!.textContent = p.name;
    b.querySelector("span")!.textContent = e.note;
    b.addEventListener("click", () => select(p, true));
    li.append(b);
    ul.append(li);
  }
  $("#cond-ghost").setAttribute("aria-pressed", String(sickGhost));
}
if (condEl && data.conditions?.length) {
  stage.classList.add("has-health");
  const chips = $("#cond-chips");
  for (const c of data.conditions) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "chip"; b.textContent = c.name;
    b.addEventListener("click", () => { condPicking = true; applyCondition(c); });
    chips.append(b);
  }
  healthBtns.forEach((b) => b.addEventListener("click", () => {
    // Diseased opens the picker (again); Confirm closes it and leaves only the diagram
    if (b.dataset.health === "sick") { condPicking = true; setCondOpen(false); applyCondition(condition ?? data.conditions![0]); }
    else applyCondition(null);
  }));
  $("#cond-ok").addEventListener("click", () => { condPicking = false; setCondOpen(false); syncCondition(); updateReadout(); frameSick(); });
  $("#cond-toggle").addEventListener("click", () => setCondOpen(!condEl.classList.contains("open")));
  $("#cond-ghost").addEventListener("click", () => { sickGhost = !sickGhost; paint(); syncCondition(); });
  $("#cond-sum").addEventListener("click", (e) => (e.currentTarget as HTMLElement).classList.toggle("open"));
} else {
  document.getElementById("health")?.setAttribute("hidden", "");
}
if (layersEl) {
  const present = LAYERS.filter(([k]) => parts.some((p) => p.layer === k));
  layersEl.innerHTML = '<div class="k">Layers</div>';
  for (const [k, name] of present) {
    const n = parts.filter((p) => p.layer === k).length;
    const row = document.createElement("label");
    row.className = "lay";
    row.innerHTML = `<input type="checkbox" data-layer="${k}" checked><span class="sw sw-${k}"></span><span class="t"></span><span class="c">${n}</span>`;
    row.querySelector(".t")!.textContent = name;
    row.querySelector("input")!.addEventListener("change", (e) => {
      const on = (e.target as HTMLInputElement).checked;
      for (const p of parts) if (p.layer === k) { p.hidden = !on; if (!on) p.xray = false; }
      if (selected?.hidden) select(null);
      afterDissect();
    });
    layersEl.append(row);
  }
  const all = document.createElement("button");
  all.type = "button"; all.className = "btn lay-all"; all.textContent = "Show everything";
  all.addEventListener("click", () => { showAll(); layersEl.classList.remove("show"); });
  layersEl.append(all);
}
document.getElementById("btn-layers")?.addEventListener("click", () => { layersEl?.classList.toggle("show"); legend.classList.remove("show"); });
dissectBtn?.addEventListener("click", showAll);
document.getElementById("act-hide")?.addEventListener("click", () => { if (selected) goDeeper(selected); });
document.getElementById("act-xray")?.addEventListener("click", () => {
  if (!selected) return;
  selected.xray = !selected.xray;
  const p = selected;
  select(null);
  afterDissect();
  if (!p.xray) select(p, true);
});
document.getElementById("act-only")?.addEventListener("click", () => { if (selected) isolate(selected); });
// A tap on a label's dot picks that part; otherwise look a few pixels around
// the tap too, so thin vessels, nerves and blades are easy to hit.
function pickNear(cx: number, cy: number): PartRT | null {
  const r = renderer.domElement.getBoundingClientRect();
  const x = cx - r.left, y = cy - r.top;
  if (labelsOn) {
    let best: PartRT | null = null, bd = 10;
    for (const p of parts) {
      if (p.hidden || p.screen.behind || (selected && p !== selected && p.occluded)) continue;
      const d = Math.hypot(p.screen.x - x, p.screen.y - y);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) return best;
  }
  const direct = pick(cx, cy);
  if (direct) return direct;
  for (const rad of [5, 10])
    for (let k = 0; k < 8; k++) {
      const hit = pick(cx + Math.cos((k * Math.PI) / 4) * rad, cy + Math.sin((k * Math.PI) / 4) * rad);
      if (hit) return hit;
    }
  return null;
}
let down: { x: number; y: number; t: number } | null = null;
const canvas = renderer.domElement;
canvas.addEventListener("pointerdown", (e) => {
  layersEl?.classList.remove("show");
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (controls.autoRotate) { controls.autoRotate = false; syncSpin(); }
  cancelFly();
});
canvas.addEventListener("pointerup", (e) => {
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6;
  const quick = performance.now() - down.t < 500;
  down = null;
  if (moved || !quick) return;
  const p = pickNear(e.clientX, e.clientY);
  select(p && p !== selected ? p : null, false);
});
let hoverPending = false;
canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse" || down || hoverPending) return;
  hoverPending = true;
  requestAnimationFrame(() => { hoverPending = false; setHover(pick(e.clientX, e.clientY)); });
});
canvas.addEventListener("pointerleave", () => setHover(null));
canvas.addEventListener("dblclick", () => resetView());

/* ---------------- camera moves */
let fly: { t0: number; dur: number; fromT: THREE.Vector3; toT: THREE.Vector3; fromP: THREE.Vector3; toP: THREE.Vector3 } | null = null;
function flyTo(target: THREE.Vector3, pos: THREE.Vector3, dur = 600) {
  if (reduce) dur = 1;
  fly = { t0: performance.now(), dur, fromT: controls.target.clone(), toT: target.clone(), fromP: camera.position.clone(), toP: pos.clone() };
}
function cancelFly() { fly = null; }
function resetView() { select(null); camera.up.set(0, 1, 0); flyTo(home.target, home.pos, 700); }
function zoomBy(k: number) {
  const dir = camera.position.clone().sub(controls.target);
  const d = clamp(dir.length() * k, controls.minDistance, controls.maxDistance);
  flyTo(controls.target, controls.target.clone().add(dir.setLength(d)), 320);
}
function rotateBy(deg: number) {
  const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up.clone().normalize(), (deg * Math.PI) / 180);
  flyTo(controls.target, controls.target.clone().add(off), 380);
}
const zoomLevel = () => (home.pos.distanceTo(home.target) || 1) / camera.position.distanceTo(controls.target);
function elevation() {
  const off = camera.position.clone().sub(controls.target);
  return Math.round((Math.asin(clamp(off.y / (off.length() || 1), -1, 1)) * 180) / Math.PI);
}
/* Turn and tilt sliders: set the view to an exact angle round the model,
   made for a finger (one long slide goes all the way round). */
const turnIn = document.getElementById("turn") as HTMLInputElement | null;
const tiltIn = document.getElementById("tilt") as HTMLInputElement | null;
let sliding = false;
function setOrbit(azDeg: number, elDeg: number) {
  const t = controls.target;
  const d = camera.position.distanceTo(t);
  const az = (azDeg * Math.PI) / 180, el = (clamp(elDeg, -89, 89) * Math.PI) / 180;
  cancelFly();
  if (controls.autoRotate) { controls.autoRotate = false; syncSpin(); }
  camera.up.set(0, 1, 0);
  camera.position.set(t.x + d * Math.cos(el) * Math.sin(az), t.y + d * Math.sin(el), t.z + d * Math.cos(el) * Math.cos(az));
  camera.lookAt(t);
}
function syncDials() {
  if (sliding || !turnIn || !tiltIn) return;
  const a = azimuth(), e = elevation();
  turnIn.value = String(a);
  tiltIn.value = String(e);
  $("#turn-v").textContent = `${a}°`;
  $("#tilt-v").textContent = `${e}°`;
}
function applyDials() {
  setOrbit(+turnIn!.value, +tiltIn!.value);
  $("#turn-v").textContent = `${turnIn!.value}°`;
  $("#tilt-v").textContent = `${tiltIn!.value}°`;
}
for (const el of [turnIn, tiltIn]) {
  if (!el) continue;
  // Our own pointer handling, so a finger, pen or mouse can grab the slider
  // anywhere along it and slide (native range inputs differ between browsers on touch).
  const fromX = (x: number) => {
    const r = el.getBoundingClientRect();
    const k = clamp((x - r.left - 12) / Math.max(1, r.width - 24), 0, 1);
    el.value = String(Math.round(+el.min + k * (+el.max - +el.min)));
    applyDials();
  };
  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    sliding = true;
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    fromX(e.clientX);
  });
  el.addEventListener("pointermove", (e) => { if (sliding && el.hasPointerCapture(e.pointerId)) fromX(e.clientX); });
  const end = () => { sliding = false; };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  el.addEventListener("input", applyDials); // keyboard
}
function azimuth() {
  const off = camera.position.clone().sub(controls.target);
  return ((Math.round((Math.atan2(off.x, off.z) * 180) / Math.PI) % 360) + 360) % 360;
}

/* ---------------- toolbar, keys, theme */
function syncSpin() {
  const b = $("#btn-spin");
  b.setAttribute("aria-pressed", String(controls.autoRotate));
}
function setFlow(on: boolean) {
  flowing = on && flows.length > 0;
  const b = $("#btn-flow");
  b.setAttribute("aria-pressed", String(flowing));
  b.querySelector("span")!.textContent = flowing ? "Pause" : "Play";
  b.querySelector("svg")!.innerHTML = flowing ? '<path d="M7 5v14M17 5v14"/>' : '<path d="M7 5l12 7-12 7z"/>';
  updateReadout();
}
function applyCut() {
  for (const p of parts) {
    const planes = p.tearPlanes ?? (cutOn && p.shell && cutPlane ? [cutPlane] : []);
    for (const set of p.sets) {
      set.front.clippingPlanes = planes;
      set.inside.clippingPlanes = planes;
      set.front.clipIntersection = set.inside.clipIntersection = !!p.tearPlanes;
      set.front.clipShadows = true;
      set.front.needsUpdate = set.inside.needsUpdate = true;
    }
    // the inner face only matters while the wall is open
    p.inners.forEach((m) => (m.visible = cutOn));
  }
  const b = document.getElementById("btn-cut");
  if (b) b.setAttribute("aria-pressed", String(cutOn));
}
function updateReadout() {
  syncDials();
  if (selected) {
    readout.textContent = `${pad2(selected.n)}/${pad2(parts.length)} · ${selected.name}`;
    return;
  }
  if (condition && !condPicking) {
    readout.textContent = `${data.conditionLabel || "Diseased"} · ${condition.name}`;
    return;
  }
  let fl = data.flowLabel || "Flow";
  if (fl.length > 24) fl = fl.slice(0, 23).replace(/\s+\S*$/, "") + "…";
  const f = flows.length ? `${fl} · ${flowing ? "running" : "paused"} · ` : "";
  readout.textContent = `${f}${azimuth()}° · ${zoomLevel().toFixed(1)}×`;
}

$("#btn-spin").addEventListener("click", () => { controls.autoRotate = !controls.autoRotate; syncSpin(); });
$("#btn-flow").addEventListener("click", () => setFlow(!flowing));
const cutBtn = $("#btn-cut");
if (cutPlane) cutBtn.addEventListener("click", () => { cutOn = !cutOn; applyCut(); placeAnchors(); });
else cutBtn.hidden = true;
// nothing moves through this model: no Play/Pause
if (!flows.length) $("#btn-flow").hidden = true;
$("#btn-labels").addEventListener("click", (e) => {
  labelsOn = !labelsOn;
  stage.classList.toggle("no-labels", !labelsOn);
  (e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(labelsOn));
});
$("#btn-parts").addEventListener("click", () => { legend.classList.toggle("show"); layersEl?.classList.remove("show"); });
$("#btn-in").addEventListener("click", () => zoomBy(1 / 1.45));
$("#btn-out").addEventListener("click", () => zoomBy(1.45));
$("#btn-fit").addEventListener("click", resetView);
$("#info-prev").addEventListener("click", () => step(-1));
$("#info-next").addEventListener("click", () => step(1));
$("#info-close").addEventListener("click", () => select(null));
addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement | null;
  if (e.key === "Escape") { legend.classList.remove("show"); layersEl?.classList.remove("show"); select(null); return; }
  if (t?.closest?.("input,textarea")) return;
  if (e.key === "Escape") { legend.classList.remove("show"); layersEl?.classList.remove("show"); select(null); }
  else if (e.key === "ArrowRight") { e.preventDefault(); if (selected) step(1); else rotateBy(-30); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); if (selected) step(-1); else rotateBy(30); }
  else if (e.key === "ArrowDown" || e.key === "n") { e.preventDefault(); step(1); }
  else if (e.key === "ArrowUp" || e.key === "p") { e.preventDefault(); step(-1); }
  else if (e.key === "+" || e.key === "=") zoomBy(1 / 1.3);
  else if (e.key === "-" || e.key === "_") zoomBy(1.3);
  else if (e.key === "0" || e.key === "r") resetView();
  else if (e.key === "s") { controls.autoRotate = !controls.autoRotate; syncSpin(); }
  else if (e.key === "c" && cutPlane) cutBtn.click();
  else if (e.key === " " && !t?.closest?.("button")) { e.preventDefault(); setFlow(!flowing); }
});
// Safari's own pinch would zoom the whole page.
["gesturestart", "gesturechange"].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
// Focusing a button can scroll the stage (overflow:hidden still scrolls).
stage.addEventListener("scroll", () => { if (stage.scrollTop || stage.scrollLeft) stage.scrollTo(0, 0); });

// Atlas studio look (dark backdrop, bright tissue, white labels) whatever the
// app's own theme, like the plates of an anatomy atlas.
const STUDIO = true;
document.documentElement.classList.toggle("studio", STUDIO);
function applyTheme(t: string) {
  theme = STUDIO || t === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  (ground.material as THREE.ShadowMaterial).opacity = theme === "dark" ? 0.35 : 0.16;
  scene.environmentIntensity = theme === "dark" ? 0.6 : 0.75;
  hemi.intensity = theme === "dark" ? 0.4 : 0.55;
}
addEventListener("message", (e) => {
  if (e.data && e.data.type === "anatomy:theme") applyTheme(e.data.theme);
});
applyTheme(theme);

/* ---------------- size and loop */
let lastW = 0, lastH = 0;
function resize() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (W === lastW && H === lastH) return;
  const first = !lastW;
  lastW = W; lastH = H;
  wide = W >= 760;
  stage.classList.toggle("wide", wide);
  $("#btn-parts").hidden = wide;
  renderer.setSize(W, H, false);
  composer?.setSize(W, H);
  controls.handleResize();
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  const prevHome = home.pos.distanceTo(home.target);
  computeHome();
  if (first) {
    camera.position.copy(home.pos);
    controls.target.copy(home.target);
  } else if (prevHome > 0) {
    // keep the user's angle, rescale the distance to the new size
    const k = home.pos.distanceTo(home.target) / prevHome;
    camera.position.sub(controls.target).multiplyScalar(k).add(controls.target);
  }
  controls.update();
}
new ResizeObserver(resize).observe(stage);

let frame = 0, last = performance.now(), running = true;
function loop(now: number) {
  if (!running) return;
  const dt = clamp((now - last) / 1000, 0, 0.1);
  last = now;
  if (fly) {
    const t = clamp((now - fly.t0) / fly.dur, 0, 1);
    const k = ease(t);
    controls.target.lerpVectors(fly.fromT, fly.toT, k);
    camera.position.lerpVectors(fly.fromP, fly.toP, k);
    if (t >= 1) fly = null;
  }
  if (controls.autoRotate && !fly) {
    const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up.clone().normalize(), dt * controls.autoRotateSpeed * 0.21);
    camera.position.copy(controls.target).add(off);
  }
  controls.update();
  if (flowing) { flowT += dt; placeFlows(); }
  if (composer && aoOn) composer.render(dt);
  else renderer.render(scene, camera);
  if (frame % 6 === 0) occlusion();
  layoutLabels();
  if (frame % 4 === 0) updateReadout();
  frame++;
  requestAnimationFrame(loop);
}
document.addEventListener("visibilitychange", () => {
  running = !document.hidden;
  if (running) { last = performance.now(); requestAnimationFrame(loop); }
});

function init() {
  resize();
  placeAnchors();
  buildChrome();
  paint();
  setFlow(flowing);
  syncSpin();
  applyCut();
  stage.classList.add("ready");
  requestAnimationFrame(loop);
  parent.postMessage({ type: "anatomy:ready", parts: parts.length, flows: flows.length, title: data.title }, "*");
}
init();
