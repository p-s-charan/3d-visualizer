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
import type { Condition, Effect, Facts, Scene, Vec3 } from "../lib/anatomy/scene";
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
  /** study tags: label colour, outside/inside, basic/detailed */
  cat: Category; depth: "surface" | "internal" | "both"; level: "basic" | "advanced";
  /** outward direction at the label point (model space), and the label's fade 0-1 */
  normal: THREE.Vector3; fade: number; facing: number; unseen?: boolean;
  /** a textbook landmark: a named point on this part (medial epicondyle on the femur) */
  of?: PartRT; letter?: string;
  facts?: Facts;
  /** region or functional group for the filter pills; kids: this part's landmarks; badge: its "+3" */
  region?: string; kids?: PartRT[]; badge?: HTMLSpanElement;
};
type Category = "artery" | "vein" | "valve_muscle" | "chamber";
function categoryOf(p: Scene["parts"][number]): Category {
  if (p.category) return p.category;
  const n = p.name.toLowerCase();
  if (/\bsinus\b|\bvein|venous|vena/.test(n)) return "vein";
  if (p.material === "vein") return "vein";
  if (p.material === "artery" || /arter|aorta/.test(n)) return "artery";
  if (/valve|leaflet|cusp|papillary|chordae|muscle|tendon|ligament|menisc|cartilage/.test(n)) return "valve_muscle";
  if (["muscle", "tendon", "ligament", "cartilage", "membrane"].includes(p.material)) return "valve_muscle";
  return "chamber";
}
function depthOf(p: Scene["parts"][number]): PartRT["depth"] {
  if (p.depth) return p.depth;
  if (!p.shell && /valve|leaflet|cusp|papillary|chordae|cavity|septum|trabecul/i.test(p.name)) return "internal";
  return "both";
}
// Tissue layers a student can peel away or bring back.
// Ordered outside in, so "Peel next layer" strips them one step at a time.
const LAYERS: [string, string][] = [
  ["skin", "Skin & fat"], ["muscle", "Superficial muscles"], ["muscle-deep", "Deep muscles"], ["ligament", "Ligaments & cartilage"],
  ["vessels", "Vessels & nerves"], ["organ", "Organs"], ["bone", "Skeletal / Bone"],
];
// muscles that lie under others (by name, or tagged internal by the model)
const DEEP_MUSCLE = /\bdeep\b|profund|intermedius|rotator cuff|brachialis|coracobrachialis|popliteus|semimembranosus|soleus|supinator|quadratus|interosse|lumbrical|tibialis posterior|adductor (brevis|magnus)|psoas|iliacus|multifidus|rotatores|scalen|transvers/i;
function layerOfPart(p: Scene["parts"][number]): string {
  const k = layerOf(p.material);
  if (k === "muscle" && (p.depth === "internal" || DEEP_MUSCLE.test(p.name))) return "muscle-deep";
  if (k === "artery" || k === "vein" || k === "nerve") return "vessels";
  return k;
}
/** what kind of structure it is, for the part card ("Muscle", "Artery") */
function kindOf(p: PartRT): string {
  if (!data.credit) return "";
  const k = layerOf(data.parts[p.n - 1]?.material ?? "");
  return ({ skin: "Skin & fat", muscle: p.layer === "muscle-deep" ? "Deep muscle" : "Muscle", ligament: "Ligament / cartilage", artery: "Artery", vein: "Vein", nerve: "Nerve", organ: "Organ", bone: "Bone" } as Record<string, string>)[k] ?? "";
}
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
/** per-system opacity from the Layers panel (1 = as drawn) */
const layerAlpha = new Map<string, number>();
const alphaOf = (o: { layer: string }) => layerAlpha.get(o.layer) ?? 1;
const solid = (o: { hidden: boolean; xray: boolean; mats: PartMaterials; layer: string }) => !o.hidden && !o.xray && o.mats.base.opacity * alphaOf(o) >= 0.6;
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
    hidden: false, xray: false, layer: layerOfPart(p), facts: p.facts, region: p.region,
    cat: categoryOf(p), depth: depthOf(p), level: p.level ?? "basic",
    normal: new THREE.Vector3(0, 0, 1), fade: 1, facing: 1,
  };
  rt.anchor.copy(findAnchor(rt, p.anchor));
  parts.push(rt);
  meshes.forEach((m) => byMesh.set(m, rt));
});
// no basic/detailed tags from the model: the outer layers and the larger half are "basic"
if (!data.parts.some((p) => p.level)) {
  const big = [...parts].sort((a, b) => b.radius - a.radius).slice(0, Math.ceil(parts.length * 0.55));
  for (const p of parts) p.level = p.shell || big.includes(p) ? "basic" : "advanced";
}
applyCut();

function kept(pt: THREE.Vector3, rt?: PartRT) {
  if (rt?.tearPlanes) return !rt.tearPlanes.every((pl) => pl.distanceToPoint(pt) < 0);
  return !(cutOn && cutPlane && rt?.shell && cutPlane.distanceToPoint(pt) < 0);
}

// The label point: the model's anchor snapped to the surface, or the surface
// point nearest the part's centre (on the side the cutaway keeps).
function findAnchor(rt: PartRT, hint?: Vec3, eye?: THREE.Vector3, inView = true) {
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
  if (eye && homeCam && inView) {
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
  anchorHidden = true;
  return cands[0].v;
}
/** the last findAnchor found no point of the part that the eye can see */
let anchorHidden = false;
let homeCam: THREE.PerspectiveCamera | null = null;
/** the view direction the label points were last chosen for */
const anchorDir = new THREE.Vector3();
/** Label points: chosen for what the camera sees now (the opening view at first). */
function placeAnchors() {
  const eyePos = camera.position.clone(), look = controls.target.clone();
  homeCam = camera.clone();
  homeCam.position.copy(eyePos);
  homeCam.up.copy(camera.up);
  homeCam.lookAt(look);
  homeCam.updateMatrixWorld();
  homeCam.updateProjectionMatrix();
  anchorDir.copy(eyePos).sub(look).normalize();
  parts.forEach((p) => {
    // a surface vessel is labelled where it really runs (the back of the heart for the PDA),
    // not at the bit of it that peeks round into the view: turning the model shows it
    const own = p.depth === "surface" && !data.parts[p.n - 1].anchor;
    const eye = own ? view.center.clone().add(p.center.clone().sub(view.center).setLength(home.pos.distanceTo(home.target))) : eyePos;
    anchorHidden = false;
    p.anchor.copy(findAnchor(p, data.parts[p.n - 1].anchor, eye, !own));
    // nothing of it shows from here (the patella seen from behind): its label waits
    p.unseen = anchorHidden && !own;
    p.normal.copy(anchorNormal(p, eye));
  });
}
/**
 * Which way the label point faces: the surface normal there, blended with the
 * direction out from the middle of the subject (a thin vessel's own normal
 * points sideways). Inside parts face out through the cutaway opening.
 */
function anchorNormal(p: PartRT, eye: THREE.Vector3) {
  if (p.depth === "internal" && cutPlane) return cutPlane.normal.clone().negate();
  let best = Infinity;
  const vn = new THREE.Vector3(), v = new THREE.Vector3();
  for (const m of p.meshes) {
    const pos = m.geometry.attributes.position as THREE.BufferAttribute, nor = m.geometry.attributes.normal as THREE.BufferAttribute | undefined;
    if (!nor) continue;
    const step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i);
      const d = v.distanceToSquared(p.anchor);
      if (d < best) { best = d; vn.fromBufferAttribute(nor, i); }
    }
  }
  const radial = p.anchor.clone().sub(view.center);
  if (radial.lengthSq() < 1e-6) radial.copy(p.anchor).sub(p.center);
  radial.normalize();
  if (best === Infinity || vn.lengthSq() < 1e-6) return radial;
  // a shell's inner face (seen through the cut) points inward: use the side that faces out
  // the side of the surface the label point was chosen to be seen from (the inside
  // of a casing seen through its intake faces inward)
  if (vn.dot(eye.clone().sub(p.anchor)) < 0) vn.negate();
  vn.normalize();
  // where the surface and "outward" disagree (a tube's top, a casing's inner face), lean
  // on the direction the point was chosen to be seen from
  const n = vn.dot(radial) > 0
    ? vn.multiplyScalar(0.3).add(radial.multiplyScalar(0.7)).normalize()
    : vn.add(eye.clone().sub(p.anchor).normalize()).normalize();
  // an opened wall is read through the cut, from the open side
  if (p.shell && cutOn && cutPlane) n.addScaledVector(cutPlane.normal, -0.8).normalize();
  return n;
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
// two-finger pan on touch screens follows the fingers (the damping multiplies the raw speed about five times)
controls.panSpeed = matchMedia("(pointer:coarse)").matches ? 0.12 : 0.6;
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
/* ---------------- textbook landmarks: named points on the parts */
const marks: PartRT[] = [];
{
  const count = new Map<PartRT, number>();
  for (const lm of data.landmarks ?? []) {
    const of = parts.find((p) => p.id === lm.part);
    if (!of) continue;
    const k = count.get(of) ?? 0;
    if (k >= 26) continue;
    count.set(of, k + 1);
    const placed = placeMark(of, lm.at + (/fossa|groove|notch|sulcus|fovea|pit\b/i.test(lm.name) ? " hollow" : ""));
    if (!placed) continue;
    const at = placed.at;
    marks.push({
      ...of, id: `${of.id}#${k}`, name: lm.name, desc: lm.desc || of.desc, of, letter: "abcdefghijklmnopqrstuvwxyz"[k],
      level: lm.level ?? "advanced", facts: lm.facts, anchor: at, center: at.clone(), radius: of.radius * 0.1,
      screen: { x: 0, y: 0, z: 0, behind: false }, occluded: false, side: "right",
      normal: placed.dir, fade: 1, facing: 1,
      label: undefined, pin: undefined, leader: undefined, tip: undefined,
    });
  }
}
/**
 * Where a landmark sits on its part, from words: a slab from top to bottom
 * ("proximal", "upper", "middle", "lower", "distal"), the directions to go
 * furthest in, and "center" to keep to the part's midline.
 */
function placeMark(p: PartRT, at: string): { at: THREE.Vector3; dir: THREE.Vector3 } | null {
  const w = new Set(at.split(/[\s,-]+/));
  type Pt = THREE.Vector3 & { n?: THREE.Vector3 };
  const pts: Pt[] = [];
  const v = new THREE.Vector3();
  for (const m of p.meshes) {
    const pos = m.geometry.attributes.position as THREE.BufferAttribute;
    const nor = m.geometry.attributes.normal as THREE.BufferAttribute | undefined;
    const step = Math.max(1, Math.floor(pos.count / 30000));
    for (let i = 0; i < pos.count; i += step) {
      const q: Pt = v.fromBufferAttribute(pos, i).clone();
      if (nor) q.n = new THREE.Vector3().fromBufferAttribute(nor, i);
      pts.push(q);
    }
  }
  if (!pts.length) return null;
  const box = new THREE.Box3().setFromPoints(pts);
  const h = box.max.y - box.min.y || 1;
  // an exact level: "92%" of the way up the part
  const pct = at.match(/(\d{1,3})\s*%/);
  const slab = pct ? [Math.min(1, +pct[1] / 100) - 0.035, Math.min(1, +pct[1] / 100) + 0.035] : w.has("proximal") || w.has("top") ? [0.85, 1] : w.has("upper") ? [0.6, 0.85] : w.has("middle") ? [0.4, 0.6]
    : w.has("lower") ? [0.15, 0.4] : w.has("distal") || w.has("bottom") ? [0, 0.15] : [0, 1];
  let sel = pts.filter((q) => { const t = (q.y - box.min.y) / h; return t >= slab[0] - 1e-6 && t <= slab[1] + 1e-6; });
  if (!sel.length) sel = pts;
  if (w.has("center") || w.has("centre")) {
    const sb = new THREE.Box3().setFromPoints(sel);
    const cx = (sb.min.x + sb.max.x) / 2, half = (sb.max.x - sb.min.x) * 0.15;
    const mid = sel.filter((q) => Math.abs(q.x - cx) <= half);
    if (mid.length) sel = mid;
  }
  // medial is toward the body's midline: +x on a right limb, -x on a left one
  const medialX = data.side === "right" ? 1 : data.side === "left" ? -1 : -Math.sign(p.center.x - view.center.x) || 1;
  // "<side> half" keeps to that half of the part first (the right dome of the diaphragm)
  const half = (word: string, axis: "x" | "z", sign: number) => {
    if (!new RegExp(`\\b${word} half\\b`).test(at)) return;
    const sb = new THREE.Box3().setFromPoints(sel);
    const mid = (sb.min[axis] + sb.max[axis]) / 2;
    const keep = sel.filter((q) => (q[axis] - mid) * sign > 0);
    if (keep.length) sel = keep;
    w.delete(word);
  };
  half("left", "x", 1); half("right", "x", -1); half("medial", "x", medialX); half("lateral", "x", -medialX);
  half("anterior", "z", 1); half("posterior", "z", -1);
  const dir = new THREE.Vector3();
  if (w.has("medial")) dir.x += medialX;
  if (w.has("lateral")) dir.x -= medialX;
  if (w.has("left")) dir.x += 1;
  if (w.has("right")) dir.x -= 1;
  if (w.has("anterior") || w.has("front")) dir.z += 1;
  if (w.has("posterior") || w.has("back")) dir.z -= 1;
  if (w.has("superior")) dir.y += 1;
  if (w.has("inferior")) dir.y -= 1;
  if (dir.lengthSq() > 0) {
    let best = sel[0], bd = -Infinity;
    // a hollow (fossa, groove): the deepest of the points that face that way, not the rim
    const dn = dir.clone().normalize();
    const facing = w.has("hollow") ? sel.filter((q) => q.n && q.n.dot(dn) > 0.55) : [];
    if (facing.length > 20) {
      const proj = facing.map((q) => q.dot(dn)).sort((a, b) => a - b);
      const lo = proj[Math.floor(proj.length * 0.05)];
      // the deepest facing point, nearest the middle of that hollow region
      const deep = facing.filter((q) => q.dot(dn) <= lo + 1e-6);
      const c = new THREE.Vector3(); deep.forEach((q) => c.add(q)); c.divideScalar(deep.length);
      for (const q of deep) { const d = -q.distanceToSquared(c); if (d > bd) { bd = d; best = q; } }
    } else for (const q of sel) { const d = q.dot(dir); if (d > bd) { bd = d; best = q; } }
    // look at it from its own side, never straight down the bone
    const face = dir.clone(); if (Math.abs(face.y) > 0.7 * face.length()) face.add(best.clone().sub(p.center).setY(0).normalize());
    face.y *= 0.5;
    return { at: best.clone(), dir: face.normalize() };
  }
  const c = new THREE.Vector3();
  sel.forEach((q) => c.add(q));
  c.divideScalar(sel.length);
  let best = sel[0], bd = Infinity;
  for (const q of sel) { const d = q.distanceToSquared(c); if (d < bd) { bd = d; best = q; } }
  const side = best.clone().sub(p.center).setY(0);
  return { at: best.clone(), dir: side.lengthSq() > 1e-6 ? side.normalize() : new THREE.Vector3(0, 0, 1) };
}
const labeled = [...parts, ...marks];
const hasLevels = labeled.some((p) => p.level === "basic") && labeled.some((p) => p.level === "advanced");
const home = { target: view.center.clone(), pos: new THREE.Vector3() };
let wide = false;
const labelW = () => phoneMq.matches ? clamp(stage.clientWidth * 0.25, 82, 140) : clamp(stage.clientWidth * 0.185, 130, 240);
function homeDistance(radius = view.radius) {
  const W = stage.clientWidth, H = stage.clientHeight;
  const usableW = wide ? W - panelW() - (roomForNames() ? 2 * (labelW() + 40) + (partsOpen() ? 0 : 30) : 40) : W - 24;
  const usableH = H - (W < 700 ? 170 : 180);
  const vfov = (camera.fov * Math.PI) / 180;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (usableW / H));
  const fitH = radius / Math.sin(vfov / 2) * (H / usableH);
  const fitW = radius / Math.sin(hfov / 2);
  return Math.max(fitH, fitW) * 0.92;
}
/* phones: the model fills the screen edge to edge, and the controls float over it */
const phoneMq = matchMedia("(max-width:767px),(max-height:500px)");
/** what the page around the figure covers: its floating header and the phone's own safe areas */
const cover = { top: 0, bottom: 0, full: false };
const onSide = () => stage.clientWidth > stage.clientHeight; // held sideways: the bar stands at the left edge
const coverTop = () => (onSide() ? 24 : cover.top + 6);
const coverDock = () => cover.bottom + (onSide() ? 12 : cover.full ? 66 : 80);
function computeHome() {
  const dir = new THREE.Vector3(0.62, 0.38, 1).normalize();
  home.target.copy(view.center);
  if (phoneMq.matches) { computePhoneHome(dir); return; }
  home.pos.copy(view.center).addScaledVector(dir, homeDistance());
}
/** Closest view that still shows every part, from the real outline rather than a loose sphere round it. */
function computePhoneHome(dir: THREE.Vector3) {
  const W = stage.clientWidth, H = stage.clientHeight;
  const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(right);
  const pts: [number, number, number][] = [];
  const box = new THREE.Box3(), c = new THREE.Vector3();
  for (const p of parts) {
    box.setFromObject(p.group);
    if (box.isEmpty()) continue;
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(view.center);
      pts.push([c.dot(right), c.dot(up), c.dot(dir)]);
    }
  }
  if (!pts.length) { home.pos.copy(view.center).addScaledVector(dir, homeDistance()); return; }
  const mid = (k: 0 | 1) => (Math.min(...pts.map((q) => q[k])) + Math.max(...pts.map((q) => q[k]))) / 2;
  const mx = mid(0), my = mid(1);
  const tanV = Math.tan((camera.fov * Math.PI) / 360);
  const free = Math.max(H * 0.5, H - coverTop() - coverDock() - 16);
  // the labelled diagram keeps a column of names on each side of the model
  const names = labelsOn ? 2 * labelW() + (onSide() ? 180 : 26) : 20;
  const tv = tanV * (free / H), th = tanV * ((W - names) / H);
  let d = 0;
  for (const [x, y, z] of pts) d = Math.max(d, z + Math.abs(x - mx) / th, z + Math.abs(y - my) / tv);
  home.target.addScaledVector(right, mx).addScaledVector(up, my);
  home.pos.copy(home.target).addScaledVector(dir, clamp(d, controls.minDistance, controls.maxDistance));
}
/** Slides the picture so the model sits in the middle of what the header, bar and cards leave free. */
const slide = { x: 0, y: 0, tx: 0, ty: 0 };
function aimSlide() {
  slide.tx = panelW() / 2; slide.ty = 0;
  if (!phoneMq.matches) return;
  const H = stage.clientHeight;
  const open = document.querySelector<HTMLElement>(".tools.open, .legend.show") ?? document.querySelector<HTMLElement>(".info.show, .cond.show, .layers.show");
  const side = !!open && onSide();
  const low = open && !side ? open.offsetHeight + cover.bottom + 8 : coverDock();
  slide.ty = Math.min(H * 0.27, (low - coverTop()) / 2);
  if (open && side) slide.tx = open.offsetWidth / 2;
  // the Parts button rides just above the bar or the open card (held sideways: beside the card)
  partsTab.style.setProperty("--tab-b", `${Math.round(low) + 14}px`);
  partsTab.style.setProperty("--tab-r", `${side ? open.offsetWidth + 8 : 0}px`);
}
function applySlide(dt: number) {
  const k = 1 - Math.exp(-dt * 9);
  slide.x += (slide.tx - slide.x) * k; slide.y += (slide.ty - slide.y) * k;
  if (Math.abs(slide.tx - slide.x) < 0.2) slide.x = slide.tx;
  if (Math.abs(slide.ty - slide.y) < 0.2) slide.y = slide.ty;
  if (!slide.x && !slide.y) { if (camera.view?.enabled) camera.clearViewOffset(); return; }
  const W = stage.clientWidth, H = stage.clientHeight;
  camera.setViewOffset(W, H, slide.x, slide.y, W, H);
}

/* ---------------- labels, pins and callout lines */
function buildChrome() {
  labelsEl.textContent = "";
  overlay.textContent = "";
  for (const p of labeled) {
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
    const num = p.of ? `${p.n}${p.letter}` : pad2(p.n);
    label.firstElementChild!.textContent = num;
    label.lastElementChild!.textContent = p.name;
    if (grouped(p)) {
      // "+3": this part has sub-labels folded under it; tap to open or close them
      const badge = document.createElement("span");
      badge.className = "kids";
      badge.setAttribute("role", "button");
      badge.tabIndex = 0;
      const flip = (e: Event) => {
        e.stopPropagation();
        if (isOpen(p)) { expanded.delete(p); if (autoOpen === p) autoOpen = null; } else expanded.add(p);
        syncBadges();
      };
      // on touch screens the badge is part of the label: a tap opens the part's card and its group together
      badge.addEventListener("click", (e) => { if (!handedOff && !matchMedia("(pointer:coarse)").matches) flip(e); });
      badge.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(e); } });
      label.append(badge);
      p.badge = badge;
    }
    label.setAttribute("aria-label", p.of ? `${p.name}, on the ${p.of.name}` : `${p.n}. ${p.name}`);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "pin";
    pin.textContent = p.of ? `${p.n}${p.letter}` : String(p.n);
    pin.setAttribute("aria-label", label.getAttribute("aria-label")!);
    if (p.of) { label.classList.add("mark"); pin.classList.add("mark"); tip.classList.add("mark"); }
    for (const el of [label, pin, tip]) el.dataset.cat = p.cat;
    for (const el of [label, pin]) {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (handedOff) return; // that press was a drag, not a tap
        if (p.of) { if (selMark === p) select(null); else selectMark(p); }
        else select(selected === p && !selMark ? null : p, true, true);
      });
      // a moving label is hard to hit: stop the spin as soon as a finger or the mouse goes down on it
      el.addEventListener("pointerdown", (e) => { if (controls.autoRotate) { controls.autoRotate = false; syncSpin(); } dragThrough(e); });
      // hovering a label: light its line, dot and part, dim the other labels
      el.addEventListener("pointerenter", (e) => {
        if ((e as PointerEvent).pointerType === "touch") return;
        hoverMark = p.of ? p : null;
        setHover(p.of ?? p, true, true);
      });
      el.addEventListener("pointerleave", () => { hoverMark = null; setHover(null, false, true); });
    }
    labelsEl.append(label, pin);
    Object.assign(p, { label, pin, leader, tip });
  }
  const infoLeader = document.createElementNS(NS, "path");
  infoLeader.setAttribute("class", "leader on info-leader");
  overlay.append(infoLeader);
  buildPartsList();
}

/* ---------------- parts list: opened by the Parts button on the side; follows Basic / Detailed */
const partsTab = $<HTMLButtonElement>("#parts-tab");
const partsHead = document.createElement("div");
const partsOl = document.createElement("ol");
const rowOf = new Map<PartRT, HTMLButtonElement>();
/** room the open list takes from the model on wide screens (on phones it is a sheet over it) */
const PANEL = 296;
const partsOpen = () => legend.classList.contains("show");
const panelW = () => (wide && partsOpen() ? PANEL : 0);
/** names beside the model; with the list open on a tablet there is no room, so numbered pins match the list instead */
const roomForNames = () => wide && (!partsOpen() || stage.clientWidth >= 1180);
/** Basic: the core parts, as labelled. Detailed: every part, with its landmarks under it. */
function listed(p: PartRT) {
  if (detail === "advanced") return true;
  if (p.of && grouped(p.of)) return false;
  return !(hasLevels && p.level === "advanced");
}
function buildPartsList() {
  partsHead.className = "parts-head";
  partsHead.innerHTML = '<b>Parts <span class="c"></span></b><button class="btn" type="button" aria-label="Close parts"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
  partsHead.querySelector("button")!.addEventListener("click", () => { setParts(false); partsTab.focus(); });
  legend.append(partsHead);
  if (hasLevels || parts.some(grouped)) {
    const seg = document.createElement("div");
    seg.className = "parts-levels";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Which parts to list and label");
    for (const [k, name] of [["basic", "Basic"], ["advanced", "Detailed"]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.level = k;
      b.textContent = name;
      b.addEventListener("click", () => setDetail(k));
      levelBtns.push(b);
      seg.append(b);
    }
    legend.append(seg);
  }
  legend.append(partsOl);
  for (const p of parts) for (const q of [p, ...marks.filter((m) => m.of === p)]) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.cat = q.cat;
    b.classList.toggle("mark", !!q.of);
    b.innerHTML = '<span class="n"></span><span></span>';
    b.firstElementChild!.textContent = q.of ? `${q.n}${q.letter}` : pad2(q.n);
    b.lastElementChild!.textContent = q.name;
    b.addEventListener("click", () => pickFromList(q));
    li.append(b);
    partsOl.append(li);
    rowOf.set(q, b);
  }
  syncLevels();
  syncPartsList();
}
/** Show the rows that go with Basic or Detailed. */
function syncPartsList() {
  let n = 0;
  for (const [p, b] of rowOf) {
    const on = listed(p);
    b.parentElement!.hidden = !on;
    if (on) n++;
  }
  partsHead.querySelector(".c")!.textContent = String(n);
}
/** Highlight the part on the model and open its card. A part that was hidden comes back first. */
function pickFromList(p: PartRT) {
  const part = p.of ?? p;
  if (part.hidden) { part.hidden = false; afterDissect(); }
  if (!wide) setParts(false); // phones: the sheet makes way for the model and the card
  if (p.of) selectMark(p); else select(p, true, true);
}
function showRow(p: PartRT | null) {
  const b = p && rowOf.get(p);
  if (!b || !partsOpen() || b.parentElement!.hidden) return;
  const r = b.getBoundingClientRect(), o = partsOl.getBoundingClientRect();
  if (r.top < o.top) partsOl.scrollTop += r.top - o.top - 8;
  else if (r.bottom > o.bottom) partsOl.scrollTop += r.bottom - o.bottom + 8;
}
function setParts(open: boolean) {
  if (open === partsOpen()) return;
  legend.classList.toggle("show", open);
  stage.classList.toggle("parts-open", open);
  partsTab.setAttribute("aria-expanded", String(open));
  if (open) { layersEl?.classList.remove("show"); showRow(selMark ?? selected); }
  if (wide) rehome();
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
  for (const p of labeled) {
    const world = p.anchor.clone();
    model.localToWorld(world);
    const dir = world.clone().sub(camPos);
    const dist = dir.length();
    ray.set(camPos, dir.normalize());
    ray.far = dist - R * 0.06; // small gaps (a vessel on a wall) do not count
    const hits = ray.intersectObjects(pickables, false);
    p.occluded = hits.some((h) => {
      const o = byMesh.get(h.object);
      if (!o || o === p) return false; // a landmark's own part does hide it (a point on the back of a bone)
      if (selected && o !== selected) return false; // ghosted parts do not hide labels
      if (!solid(o)) return false;
      return kept(h.point, o);
    });
  }
}

let labelsOn = true;
/** Basic: core landmarks only; Detailed: every part */
// every model opens on Basic (the core labels); Detailed shows every part and landmark
let detail: "basic" | "advanced" = "basic";
/** a model that is itself one structure in detail (the humerus): its landmarks are the labels, not sub-labels */
const detailModel = /\bin detail\b/i.test(data.title ?? "") || parts.length <= 3;
for (const m of marks) (m.of!.kids ??= []).push(m);
/** parents whose sub-labels (7a, 7b, 7c) are open while on Basic */
const expanded = new Set<PartRT>();
const grouped = (p: PartRT) => !detailModel && !!p.kids?.length;
/** the selected part's group opens by itself, and closes again when another part is picked */
let autoOpen: PartRT | null = null;
const isOpen = (p: PartRT) => expanded.has(p) || autoOpen === p;
function syncBadges() {
  for (const p of parts) {
    if (!p.badge) continue;
    const open = isOpen(p);
    p.badge.hidden = detail === "advanced";
    p.badge.textContent = `${open ? "\u2212" : "+"}${p.kids!.length}`;
    p.badge.setAttribute("aria-expanded", String(open));
    p.badge.setAttribute("aria-label", `${open ? "Hide" : "Show"} the ${p.kids!.length} landmarks on the ${p.name}`);
  }
}
/** Should this part have a label now (before turning away fades it)? */
function labelWanted(p: PartRT): boolean {
  if (p.of) {
    const o = p.of;
    if (o.hidden || o.gone || p === selMark) return p === selMark;
    if (o.shell && !kept(p.anchor, o)) return false; // cut away with its wall
    if (detail === "advanced") return true;
    // Basic: a part's sub-labels stay folded under it until it is opened
    if (grouped(o)) return isOpen(o) && labelWanted(o);
    return !(hasLevels && p.level === "advanced");
  }
  if (p.hidden || p.gone) return false;
  if (p === selected) return true;
  // a diseased part keeps its label while its condition shows
  if (condition && p.sick) return true;
  // Basic hides the small parts, except while one region is picked out on its own
  if (hasLevels && detail === "basic" && p.level === "advanced" && !activeRegion) return false;
  // every other label stays on, whichever way the model faces and with the cutaway open or closed
  return true;
}
const nW = new THREE.Vector3(), aW = new THREE.Vector3(), toCam = new THREE.Vector3();
let frameDt = 1 / 60;
/** Fade labels whose point faces away from the camera; bring them back as the model turns. */
function updateFades() {
  const k = reduce ? 1 : 1 - Math.exp(-frameDt * 9);
  for (const p of labeled) {
    aW.copy(p.anchor);
    model.localToWorld(aW);
    nW.copy(p.normal).transformDirection(model.matrixWorld);
    toCam.copy(camera.position).sub(aW).normalize();
    const dot = nW.dot(toCam);
    // walls and great vessels stay labelled until well round the back; a surface
    // vessel (the PDA on the back of the heart) only while its side faces you
    const [lo, hi] = p.depth === "surface" ? [0.08, 0.28] : p.depth === "internal" ? [-0.1, 0.2] : [-0.3, 0];
    p.facing = p.unseen ? 0 : THREE.MathUtils.smoothstep(dot, lo, hi);
    // parts on the far side keep their label (its line turns dashed, as for anything hidden)
    const target = labelWanted(p) ? 1 : 0;
    p.fade += (target - p.fade) * k;
    if (Math.abs(target - p.fade) < 0.005) p.fade = target;
    const f = p.fade.toFixed(3);
    for (const el of [p.label!, p.pin!, p.leader!, p.tip!]) el.style.setProperty("--fade", f);
    const faint = p.fade < 0.35;
    p.label!.classList.toggle("faint", faint);
    p.pin!.classList.toggle("faint", faint);
  }
}
/** on screen at all (labels that faded right out give their room to the others) */
const present = (p: PartRT) => p.fade > 0.02;
/** the last layout put names beside the model (otherwise numbered pins) */
let namesShown = false;
function layoutLabels() {
  const W = stage.clientWidth, H = stage.clientHeight;
  overlay.setAttribute("viewBox", `0 0 ${W} ${H}`);
  labeled.forEach(project);
  updateFades();
  // phones: names while looking at the whole model; numbered pins once a card is up or on an exported sheet (it has its own key)
  const phone = phoneMq.matches;
  const phoneNames = phone && labelsOn && !selected && !stage.classList.contains("exporting");
  stage.classList.toggle("names", phoneNames);
  const showLabels = (roomForNames() && labelsOn) || phoneNames;
  namesShown = showLabels;
  const inView = (p: PartRT) => !phone || (p.screen.x > 4 && p.screen.x < W - 4 && p.screen.y > coverTop() && p.screen.y < H - coverDock() + 8);
  const lw = labelW();
  if (showLabels) {
    // left/right by where the point is on screen, so lines never cross the model
    const sorted = [...labeled].sort((a, b) => a.screen.x - b.screen.x);
    const half = Math.ceil(sorted.length / 2);
    sorted.forEach((p, i) => {
      const want = i < half ? "left" : "right";
      // hysteresis: only switch when clearly on the other side of the middle
      if (p.side !== want && Math.abs(p.screen.x - (W - panelW()) / 2) > 20) p.side = want;
      else if (p.side !== want && !p.label!.dataset.side) p.side = want;
    });
    const onScreen = (p: PartRT) => present(p) && (!phone || (!p.screen.behind && inView(p)));
    // phones: clear of the round buttons in the top corners, and of the bar at the bottom (or the left, held sideways)
    const top = phone ? cover.top + (cover.full ? 74 : 20) : 54, bottom = phone ? H - coverDock() - 18 : H - 136;
    const padL = phone ? (onSide() ? 74 : 5) : 18, arm = phone ? 5 : 14;
    // the right column leaves room for the Parts button or the open list: beside it, or above it on an upright phone
    const padR = phone ? (onSide() ? 48 : 5) : partsOpen() ? PANEL + 18 : 48;
    const bottomR = phone && !onSide() ? bottom - partsTab.offsetHeight - 6 : bottom;
    // many labels (textbook landmarks): switch to compact one-line labels when a column would overflow
    const per = labeled.filter(onScreen).length / 2;
    stage.classList.toggle("dense", per * 30 > bottomR - top);
    for (const p of labeled) if (!onScreen(p)) {
      p.label!.classList.add("off"); p.pin!.classList.add("off");
      p.leader!.setAttribute("d", ""); p.tip!.setAttribute("r", "0");
    }
    for (const side of ["left", "right"] as const) {
      const floor = side === "right" ? bottomR : bottom;
      const col = labeled.filter((p) => p.side === side && onScreen(p)).sort((a, b) => a.screen.y - b.screen.y);
      // spacing from each label's real height (long names wrap to two lines)
      const dense = stage.classList.contains("dense");
      const hs = col.map((p) => Math.max(dense ? 16 : 30, p.label!.offsetHeight || 30));
      const total = hs.reduce((x, y) => x + y + 2, 0);
      const squeeze = Math.min(1, (floor - top) / Math.max(1, total));
      const gapAt = (i: number) => ((hs[i - 1] + hs[i]) / 2 + 2) * squeeze;
      const ys = col.map((p) => clamp(p.screen.y, top, floor));
      for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + gapAt(i));
      if (ys.length && ys[ys.length - 1] > floor) {
        ys[ys.length - 1] = floor;
        for (let i = ys.length - 2; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - gapAt(i + 1));
      }
      col.forEach((p, i) => {
        const L = p.label!;
        const y = ys[i];
        const x = side === "left" ? padL : W - padR - lw;
        L.dataset.side = side;
        L.style.transform = `translate(${x}px, ${y}px) translateY(-50%)`;
        L.style.width = lw + "px";
        L.classList.remove("off");
        L.classList.toggle("dim", p.occluded);
        const edge = side === "left" ? padL + Math.min(lw, L.offsetWidth || lw) + 4 : W - padR - Math.min(lw, L.offsetWidth || lw) - 4;
        const elbow = side === "left" ? edge + arm : edge - arm;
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
    // phones: a part that is off the screen has no pin, so none pile up along the edges
    const shown = labeled.filter((p) => labelsOn && !p.screen.behind && present(p) && inView(p));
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
    for (const p of labeled) {
      p.label!.classList.add("off");
      const P = p.pin!;
      const at = pos.get(p);
      P.classList.toggle("off", !at);
      if (!at) { p.leader!.setAttribute("d", ""); p.tip!.setAttribute("r", "0"); continue; }
      at.x = clamp(at.x, 14, W - panelW() - 14);
      at.y = phone ? clamp(at.y, coverTop() + 14, Math.max(60, H - coverDock() - 6)) : clamp(at.y, 40, H - 120);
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
/** the landmark picked or hovered (its part is selected / hovered with it) */
let selMark: PartRT | null = null, hoverMark: PartRT | null = null;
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
      const sickGhostOp = p.layer === "bone" ? 0.22 : p.layer.startsWith("muscle") || p.layer === "skin" ? 0.05 : 0.12;
      const own = set.base.opacity * (p === selected ? Math.max(alphaOf(p), 0.35) : alphaOf(p));
      const op = ghost ? Math.min(!selected && sickFocus() && !p.sick ? sickGhostOp : p.xray ? 0.13 : 0.16, own) : own;
      // three.js builds solid and see-through materials differently: without this, a part drawn solid once never fades
      if (m.transparent !== op < 1) m.needsUpdate = set.inside.needsUpdate = true;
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
    p.label?.classList.toggle("on", (p === selected && !selMark) || (p === hover && !hoverMark));
    p.pin?.classList.toggle("on", p === selected && !selMark);
    p.pin?.classList.toggle("hov", p === hover && !hoverMark);
    p.leader?.classList.toggle("on", (p === selected && !selMark) || (p === hover && !hoverMark));
    p.tip?.classList.toggle("on", (p === selected && !selMark) || (p === hover && !hoverMark));
  }
  for (const m of marks) {
    const on = m === selMark || m === hoverMark;
    m.label?.classList.toggle("on", on);
    m.pin?.classList.toggle("on", m === selMark);
    m.pin?.classList.toggle("hov", m === hoverMark);
    m.leader?.classList.toggle("on", on);
    m.tip?.classList.toggle("on", on);
  }
  for (const [p, b] of rowOf) {
    const on = p === (selMark ?? selected);
    b.classList.toggle("on", on);
    if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
    b.classList.toggle("peeled", (p.of ?? p).hidden);
  }
  showRow(selMark ?? selected);
  syncDissect();
}
function setHover(p: PartRT | null, fromLabel = false, force = false) {
  stage.classList.toggle("hovering", !!p && fromLabel);
  if (hover === p && !force) return;
  hover = p;
  renderer.domElement.style.cursor = p ? "pointer" : "";
  paint();
}
/** High-yield exam facts on the card: the rows that fit this kind of structure, then a clinical pearl. */
const FACT_ROWS: [keyof Facts, string][] = [
  ["origin", "Origin"], ["insertion", "Insertion"], ["nerve", "Nerve supply"], ["action", "Action"],
  ["course", "Course"], ["branches", "Branches"], ["supplies", "Supplies"],
  ["articulations", "Articulates with"], ["attachments", "Attachments"], ["passes", "Passes here"],
];
function showFacts(p: PartRT) {
  const dl = document.getElementById("info-facts");
  const pearl = document.getElementById("info-pearl");
  if (!dl || !pearl) return;
  dl.textContent = "";
  const f = p.facts ?? {};
  for (const [k, label] of FACT_ROWS) {
    if (!f[k]) continue;
    const dt = document.createElement("dt"); dt.textContent = label;
    const dd = document.createElement("dd"); dd.textContent = f[k]!;
    dl.append(dt, dd);
  }
  dl.hidden = !dl.childElementCount;
  // in the Diseased view, the condition's own note on this part comes first
  pearl.textContent = f.clinical ?? "";
  pearl.hidden = !f.clinical;
  const more = document.getElementById("info-more");
  if (phoneMq.matches) { factsOpen = false; info.scrollTop = 0; syncDrawer(); }
  // a phone card shows two lines of the description: "Read more" also opens the rest of a longer one
  const desc = $("#info-desc");
  if (more) more.hidden = dl.hidden && pearl.hidden && !(phoneMq.matches && desc.scrollHeight > desc.clientHeight + 2);
}
/* the key facts drawer: open on wide screens, folded on phones until asked for */
let factsOpen = innerWidth >= 768 && innerHeight >= 500;
function syncDrawer() {
  info.classList.toggle("facts-open", factsOpen);
  const more = document.getElementById("info-more");
  if (!more) return;
  more.setAttribute("aria-expanded", String(factsOpen));
  more.querySelector("span")!.textContent = phoneMq.matches ? (factsOpen ? "Show less" : "Read more") : factsOpen ? "Hide key facts" : "Key facts: origin, supply, clinical";
}
document.getElementById("info-more")?.addEventListener("click", () => { factsOpen = !factsOpen; syncDrawer(); });
syncDrawer();
/** Pick a landmark: its part is selected and the card tells about the landmark. */
function selectMark(m: PartRT) {
  select(m.of!, true, false);
  selMark = m;
  $("#info-k").textContent = `Landmark on the ${m.of!.name}`;
  $("#info-name").textContent = m.name;
  $("#info-desc").textContent = m.desc;
  showFacts(m);
  // turn to face the landmark, centred on it
  const world = m.anchor.clone();
  model.localToWorld(world);
  const n = m.normal.clone().transformDirection(model.matrixWorld);
  flyTo(world, world.clone().addScaledVector(n, camera.position.distanceTo(controls.target)), 900);
  paint();
  updateReadout();
}
function select(p: PartRT | null, fromUi = false, face = false) {
  selMark = null;
  selected = p;
  autoOpen = p && grouped(p) ? p : null;
  syncBadges();
  stage.classList.toggle("has-sel", !!p);
  stage.classList.toggle("has-sel-ui", !!p);
  if (p) {
    const kind = kindOf(p);
    $("#info-k").textContent = `${kind ? kind + " · " : ""}Part ${pad2(p.n)} of ${pad2(parts.length)}`;
    const det = document.getElementById("act-detail");
    if (det) det.hidden = !detailable(p);
    $("#info-name").textContent = p.name;
    $("#info-desc").textContent = p.desc;
    showFacts(p);
    const sickNote = document.getElementById("info-sick");
    if (sickNote) {
      sickNote.hidden = !(condition && p.sick);
      if (condition && p.sick) sickNote.innerHTML = `<b></b> <span></span>`, sickNote.querySelector("b")!.textContent = condition.name + ":", sickNote.querySelector("span")!.textContent = p.sick.note;
    }
    info.classList.add("show");
    document.querySelector(".tap-hint")?.remove();
    document.getElementById("cond")?.classList.remove("show");
    const world = p.center.clone();
    model.localToWorld(world);
    if (face) {
      // turn the model so the landmark faces the student, at the current distance
      const n = p.normal.clone().transformDirection(model.matrixWorld);
      const dist = camera.position.distanceTo(controls.target);
      flyTo(world, world.clone().addScaledVector(n, dist), 900);
    } else {
      // swing the orbit centre to the part, keep the distance
      flyTo(world, camera.position.clone().add(world.clone().sub(controls.target)), 650);
    }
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
  select(parts[(i + d + parts.length) % parts.length], true, true);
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
    if (alphaOf(p) < 0.35 && p !== selected) continue; // a faded system: pick what is behind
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
    $("#act-xray").querySelector("span")!.textContent = selected.xray ? "Make solid" : "Fade part";
    $("#act-xray").dataset.s = selected.xray ? "Solid" : "Fade";
  }
  const reset = document.getElementById("act-reset");
  if (reset) reset.hidden = !changed && !layerAlpha.size;
  layersEl?.querySelectorAll<HTMLButtonElement>("button[data-layer]").forEach((b) => {
    const ps = parts.filter((p) => p.layer === b.dataset.layer);
    const on = ps.some((p) => !p.hidden);
    b.setAttribute("aria-pressed", String(on));
    b.classList.toggle("part", on && ps.some((p) => p.hidden));
    b.closest(".lay")?.classList.toggle("off", !on);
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
  activeRegion = null;
  pillsEl.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(!b.dataset.region)));
  layerAlpha.clear();
  layersEl?.querySelectorAll<HTMLInputElement>("input[data-alpha]").forEach((i) => { i.value = "100"; i.nextElementSibling!.textContent = "100%"; });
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
  // (phones slide the whole picture up instead)
  const card = phoneMq.matches ? 0 : document.getElementById("cond")?.offsetHeight ?? 0;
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
  layersEl.innerHTML = '<div class="k">Systems · show and fade</div>';
  const eye = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3l18 18"/></svg>';
  for (const [k, name] of present) {
    const n = parts.filter((p) => p.layer === k).length;
    const row = document.createElement("div");
    row.className = "lay";
    row.innerHTML = `<button type="button" class="eye" data-layer="${k}" aria-pressed="true">${eye}</button><span class="sw sw-${k}"></span><span class="t"></span><span class="c">${n}</span>`
      + `<label class="op"><input type="range" min="0" max="100" step="5" value="100" data-alpha="${k}"><output>100%</output></label>`;
    row.querySelector(".t")!.textContent = name;
    const eyeBtn = row.querySelector<HTMLButtonElement>(".eye")!;
    eyeBtn.setAttribute("aria-label", `Show or hide ${name}`);
    eyeBtn.addEventListener("click", () => {
      const on = eyeBtn.getAttribute("aria-pressed") !== "true";
      for (const p of parts) if (p.layer === k) { p.hidden = !on; if (!on) p.xray = false; }
      if (selected?.hidden) select(null);
      afterDissect();
    });
    const slider = row.querySelector<HTMLInputElement>("input")!;
    slider.setAttribute("aria-label", `${name} opacity`);
    slider.addEventListener("input", () => {
      const a = +slider.value / 100;
      slider.nextElementSibling!.textContent = `${slider.value}%`;
      if (a >= 0.999) layerAlpha.delete(k); else layerAlpha.set(k, a);
      // 0% is the same as hidden; anything above shows the system again
      for (const p of parts) if (p.layer === k) p.hidden = a === 0;
      if (selected?.hidden) select(null);
      occlusion();
      paint();
      syncDissect();
    });
    layersEl.append(row);
  }
  // strip the next system from the outside in: skin, superficial muscles, deep muscles, vessels…
  const peel = document.createElement("button");
  peel.type = "button"; peel.className = "btn lay-all lay-peel"; peel.textContent = "Peel next layer";
  peel.addEventListener("click", () => {
    const next = present.find(([k]) => parts.some((p) => p.layer === k && !p.hidden) && present.some(([j]) => j !== k && parts.some((p) => p.layer === j && !p.hidden)));
    if (!next) return;
    for (const p of parts) if (p.layer === next[0]) { p.hidden = true; p.xray = false; }
    if (selected?.hidden) select(null);
    afterDissect();
  });
  layersEl.append(peel);
  const all = document.createElement("button");
  all.type = "button"; all.className = "btn lay-all"; all.textContent = "Show everything";
  all.addEventListener("click", () => { showAll(); layersEl.classList.remove("show"); });
  layersEl.append(all);
}
document.getElementById("btn-layers")?.addEventListener("click", () => { layersEl?.classList.toggle("show"); setParts(false); });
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
document.getElementById("act-reset")?.addEventListener("click", () => { const p = selected; showAll(); if (p) select(p, true); });
/**
 * "View in detail": the major parts of a real-anatomy model (bones, organs and
 * other big structures) open as a model of their own, labelled like a
 * textbook figure of that one structure.
 */
function detailable(p: PartRT) {
  if (!data.credit || detailModel || p.of) return false;
  const mat = data.parts[p.n - 1]?.material ?? "";
  if (/bone|organ|cortex|lung|liver|kidney|heart/.test(mat) || /bone/.test(p.layer ?? "")) return true;
  return p.cat === "chamber" && p.radius > R * 0.18;
}
document.getElementById("act-detail")?.addEventListener("click", () => {
  if (!selected) return;
  const side = data.side ?? (/\bleft\b/i.test(data.title) ? "left" : /\bright\b/i.test(data.title) ? "right" : "both");
  const sideWord = /^(left|right)\b/i.test(selected.name) ? "" : side === "left" ? "Left " : side === "right" ? "Right " : "";
  parent.postMessage({ type: "anatomy:detail", query: `${sideWord}${selected.name} in detail` }, "*");
});
// A tap on a label's dot picks that part; otherwise look a few pixels around
// the tap too, so thin vessels, nerves and blades are easy to hit.
function pickNear(cx: number, cy: number): PartRT | null {
  const r = renderer.domElement.getBoundingClientRect();
  const x = cx - r.left, y = cy - r.top;
  // fingers are wider than a mouse pointer: thin vessels and pins get a bigger hit area on touch screens
  const touch = matchMedia("(pointer:coarse)").matches;
  if (labelsOn) {
    let best: PartRT | null = null, bd = touch ? 24 : 10;
    for (const p of parts) {
      if (p.hidden || p.screen.behind || (selected && p !== selected && p.occluded)) continue;
      const d = Math.hypot(p.screen.x - x, p.screen.y - y);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) return best;
  }
  const direct = pick(cx, cy);
  if (direct) return direct;
  for (const rad of touch ? [8, 16, 24] : [5, 10])
    for (let k = 0; k < 8; k++) {
      const hit = pick(cx + Math.cos((k * Math.PI) / 4) * rad, cy + Math.sin((k * Math.PI) / 4) * rad);
      if (hit) return hit;
    }
  return null;
}
let down: { x: number; y: number; t: number } | null = null;
const canvas = renderer.domElement;
/**
 * A drag that starts on a label or pin still turns the model: once the pointer
 * has moved a few pixels, the press is handed to the canvas (a tap stays a click).
 */
let handedOff = 0;
function dragThrough(e: PointerEvent) {
  handedOff = 0;
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY, id = e.pointerId;
  const init = { pointerId: id, pointerType: e.pointerType, isPrimary: e.isPrimary, button: 0, buttons: 1, bubbles: true, cancelable: true };
  const move = (m: PointerEvent) => {
    if (m.pointerId !== id || Math.hypot(m.clientX - x0, m.clientY - y0) < 7) return;
    stop();
    handedOff = performance.now();
    canvas.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: x0, clientY: y0 }));
    document.dispatchEvent(new PointerEvent("pointermove", { ...init, clientX: m.clientX, clientY: m.clientY }));
  };
  const stop = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", stop); document.removeEventListener("pointercancel", stop); };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", stop);
  document.addEventListener("pointercancel", stop);
}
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
type Fly = { t0: number; dur: number; fromT: THREE.Vector3; toT: THREE.Vector3; fromP: THREE.Vector3; toP: THREE.Vector3; turn: THREE.Quaternion; fromLen: number; toLen: number; fromDir: THREE.Vector3; fromUp: THREE.Vector3 };
let fly: Fly | null = null;
function flyTo(target: THREE.Vector3, pos: THREE.Vector3, dur = 600) {
  if (reduce) dur = 1;
  // the camera swings round the target on a sphere (a straight line would pass through the model)
  const fromOff = camera.position.clone().sub(controls.target), toOff = pos.clone().sub(target);
  const fromDir = fromOff.clone().normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(fromDir, toOff.clone().normalize());
  fly = { t0: performance.now(), dur, fromT: controls.target.clone(), toT: target.clone(), fromP: camera.position.clone(), toP: pos.clone(),
    turn, fromLen: fromOff.length(), toLen: toOff.length(), fromDir, fromUp: camera.up.clone() };
}
const qI = new THREE.Quaternion(), qK = new THREE.Quaternion();
function cancelFly() { fly = null; }
/* ---------------- region filter pills: show one region or system at a time */
const layerName = new Map(LAYERS);
const regionOf = (p: PartRT) => p.region || layerName.get(p.layer) || "Other";
const regionNames = [...new Set(parts.map(regionOf))];
let activeRegion: string | null = null;
const pillsEl = document.createElement("div");
function syncPills() {
  pillsEl.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.region || null) === activeRegion)));
}
function showRegion(r: string | null) {
  activeRegion = r;
  for (const q of parts) { q.hidden = r !== null && regionOf(q) !== r; q.xray = false; }
  if (selected?.hidden) select(null);
  afterDissect();
  syncDissect();
  syncPills();
  if (r === null) { flyTo(home.target, home.pos, 700); return; }
  // frame what is left
  const box = new THREE.Box3();
  for (const q of parts) if (!q.hidden) box.union(new THREE.Box3().setFromObject(q.group));
  const sph = box.getBoundingSphere(new THREE.Sphere());
  // the home view frames view.radius at home distance: scale that to the region's size
  // compare like with like: the same loose box sphere around every part
  const all = new THREE.Box3();
  for (const q of parts) all.union(new THREE.Box3().setFromObject(q.group));
  const k = clamp(1.15 * sph.radius / all.getBoundingSphere(new THREE.Sphere()).radius, 0.4, 1);
  const dir = camera.position.clone().sub(controls.target).normalize();
  flyTo(sph.center, sph.center.clone().addScaledVector(dir, home.pos.distanceTo(home.target) * k), 800);
}
if (regionNames.length >= 2 && regionNames.length <= 8) {
  pillsEl.className = "regions";
  pillsEl.setAttribute("role", "toolbar");
  pillsEl.setAttribute("aria-label", "Show one region");
  for (const r of [null, ...regionNames]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "rp";
    b.textContent = r ?? "All";
    if (r) b.dataset.region = r;
    b.addEventListener("click", () => showRegion(r === activeRegion ? null : r));
    pillsEl.append(b);
  }
  stage.append(pillsEl);
  syncPills();
}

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
if (cutPlane) cutBtn.addEventListener("click", () => { cutOn = !cutOn; applyCut(); placeAnchors(); occlusion(); });
else cutBtn.hidden = true;
const levelsEl = document.getElementById("levels");
const levelBtns = [...document.querySelectorAll<HTMLButtonElement>("[data-level]")];
function syncLevels() {
  levelBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.level === detail)));
}
if (levelsEl) levelsEl.hidden = !hasLevels && !parts.some(grouped);
function setDetail(level?: string) {
  detail = level === "advanced" ? "advanced" : "basic";
  // back to Basic folds every group again
  if (detail === "basic") { expanded.clear(); autoOpen = null; }
  syncLevels();
  syncBadges();
  syncPartsList();
  showRow(selMark ?? selected);
}
levelBtns.forEach((b) => b.addEventListener("click", () => setDetail(b.dataset.level)));
syncLevels();
// nothing moves through this model: no Play/Pause
if (!flows.length) $("#btn-flow").hidden = true;
/**
 * View mode. Textbook overview: every label and leader line at once.
 * Tap to identify: the model on its own; tap a part for its card.
 */
function setMode(m: "textbook" | "tap", tell = false) {
  labelsOn = m === "textbook";
  stage.classList.toggle("no-labels", !labelsOn);
  stage.classList.toggle("tap-mode", !labelsOn);
  const b = $("#btn-labels");
  b.setAttribute("aria-pressed", String(labelsOn));
  b.setAttribute("aria-label", labelsOn ? "Textbook overview: every label shown. Switch to Tap to identify" : "Tap to identify: labels hidden. Switch to Textbook overview");
  b.title = labelsOn ? "Textbook overview (tap for Tap to identify)" : "Tap to identify (tap for Textbook overview)";
  b.querySelector("span")!.textContent = labelsOn ? "Labels" : "Tap mode";
  if (phoneMq.matches) b.querySelector("span")!.textContent = "Labels";
  // the names need room beside the model on a phone, the bare model takes the whole screen
  if (phoneMq.matches && stage.classList.contains("ready")) rehome();
  if (tell) parent.postMessage({ type: "anatomy:mode", mode: m }, "*");
}
$("#btn-labels").addEventListener("click", () => setMode(labelsOn ? "tap" : "textbook", true));
// phones: the More button slides up a sheet with the secondary controls
const toolsEl = document.querySelector<HTMLElement>(".tools")!;
function setSheet(open: boolean) {
  toolsEl.classList.toggle("open", open);
  stage.classList.toggle("sheet-open", open);
  $("#btn-more").setAttribute("aria-expanded", String(open));
  if (open) { layersEl?.classList.remove("show"); setParts(false); }
}
$("#btn-more").addEventListener("click", () => setSheet(!toolsEl.classList.contains("open")));
// a choice in the sheet closes it, so its result (a condition card, the parts list) can be seen
toolsEl.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b || !toolsEl.classList.contains("open") || b.id === "btn-more" || b.id === "btn-in" || b.id === "btn-out") return;
  setSheet(false);
});
canvas.addEventListener("pointerdown", () => { setSheet(false); if (phoneMq.matches) setParts(false); });
/* phones: region pills and the model's credit live in the sheet, not on top of the model */
const creditEl = document.createElement("p");
creditEl.className = "sheet-credit";
creditEl.textContent = data.credit ?? "";
creditEl.hidden = !data.credit;
toolsEl.append(creditEl);
function placeRegions() {
  if (!pillsEl.childElementCount) return;
  if (phoneMq.matches) toolsEl.prepend(pillsEl); else stage.append(pillsEl);
}
placeRegions();
phoneMq.addEventListener("change", () => { placeRegions(); setSheet(false); setMode(labelsOn ? "textbook" : "tap"); syncDrawer(); });
// the first-time hint goes for good once read or once a part was tapped
const tapHint = document.querySelector<HTMLElement>(".tap-hint");
tapHint?.addEventListener("animationend", () => tapHint.remove());
/* phones: a grab bar on every sheet; swipe down puts it away, swipe up on a part card opens the rest */
function swipeable(el: HTMLElement | null, close: () => void, more?: () => void, scroller = el) {
  if (!el) return;
  let y0 = 0, x0 = 0, top = false;
  el.addEventListener("touchstart", (e) => {
    y0 = e.touches[0].clientY; x0 = e.touches[0].clientX;
    top = (scroller?.scrollTop ?? 0) <= 0 && !(e.target as HTMLElement).closest("input");
  }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (!phoneMq.matches || !top) return;
    const dy = e.changedTouches[0].clientY - y0, dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dy) < 48 || Math.abs(dy) < Math.abs(dx) * 1.5) return;
    if (dy > 0) close(); else more?.();
  }, { passive: true });
}
swipeable(info, () => { if (factsOpen) { factsOpen = false; syncDrawer(); } else select(null); }, () => { factsOpen = true; syncDrawer(); });
swipeable(layersEl, () => layersEl?.classList.remove("show"));
swipeable(legend, () => setParts(false), undefined, partsOl);
swipeable(toolsEl, () => setSheet(false), () => setSheet(true));
function sheetHead(el: HTMLElement | null, name: string) {
  if (!el) return;
  const head = document.createElement("div");
  head.className = "sheet-head";
  head.innerHTML = `<b>${name}</b><button class="btn" type="button" aria-label="Close ${name.toLowerCase()}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
  head.querySelector("button")!.addEventListener("click", () => el.classList.remove("show"));
  el.prepend(head);
}
sheetHead(layersEl, "Layers");
// until the page says otherwise: phones and short screens open on Tap to identify
setMode(innerWidth < 768 || innerHeight < 500 ? "tap" : "textbook");
partsTab.addEventListener("click", () => setParts(true));
$("#btn-in").addEventListener("click", () => zoomBy(1 / 1.45));
$("#btn-out").addEventListener("click", () => zoomBy(1.45));
$("#btn-fit").addEventListener("click", resetView);
$("#info-prev").addEventListener("click", () => step(-1));
$("#info-next").addEventListener("click", () => step(1));
$("#info-close").addEventListener("click", () => select(null));
addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement | null;
  if (e.key === "Escape") { setParts(false); layersEl?.classList.remove("show"); select(null); return; }
  if (t?.closest?.("input,textarea")) return;
  if (e.key === "Escape") { setParts(false); layersEl?.classList.remove("show"); select(null); }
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
  if (e.data && e.data.type === "anatomy:mode" && (e.data.mode === "tap" || e.data.mode === "textbook")) setMode(e.data.mode);
  if (e.data && e.data.type === "anatomy:chrome") {
    const px = (v: unknown) => clamp(Number(v) || 0, 0, 200);
    cover.top = px(e.data.top); cover.bottom = px(e.data.bottom); cover.full = !!e.data.full;
    stage.classList.toggle("full", cover.full);
    stage.style.setProperty("--safe-b", `${cover.bottom}px`);
    stage.style.setProperty("--safe-t", `${cover.top}px`);
    if (phoneMq.matches) rehome();
  }
  if (e.data && e.data.type === "anatomy:export") {
    const blank = !!e.data.blank;
    // a sheet always carries its labels, also when they are switched off on screen (Tap to identify)
    const tap = !labelsOn;
    try {
      stage.classList.add("exporting");
      if (tap) { labelsOn = true; stage.classList.remove("no-labels"); }
      if (tap || phoneMq.matches) { layoutLabels(); layoutLabels(); }
      const url = exportPng(blank);
      const base = data.title.replace(/[^\w\s-]+/g, "").trim().replace(/\s+/g, "-") || "anatomy";
      parent.postMessage({ type: "anatomy:exported", url, name: `${base}-${blank ? "worksheet" : "labeled"}.png` }, "*");
    } catch (err) {
      parent.postMessage({ type: "anatomy:exported", error: String((err as Error)?.message ?? err) }, "*");
    } finally {
      if (tap) { labelsOn = false; stage.classList.add("no-labels"); layoutLabels(); }
      stage.classList.remove("exporting");
    }
  }
});

/**
 * A study sheet of the current view: the model at high resolution with its
 * callout lines, numbered badges and titles. The blank worksheet keeps the
 * lines and numbers but leaves a writing line where each name was.
 */
function exportPng(blank: boolean): string {
  const W = stage.clientWidth, H = stage.clientHeight;
  const k = Math.min(3, 4096 / Math.max(W, H));
  const pr0 = renderer.getPixelRatio();
  renderer.setPixelRatio(k); renderer.setSize(W, H, false);
  composer?.setPixelRatio(k); composer?.setSize(W, H);
  if (composer && aoOn) composer.render(0); else renderer.render(scene, camera);
  const c = document.createElement("canvas");
  // phones have numbered pins instead of side labels: list the names in a key under the model
  const keyed = namesShown ? [] : labeled.filter((p) => present(p) && p.pin && !p.pin.classList.contains("off") && !p.pin.classList.contains("faint"));
  const keyRow = 22, keyH = keyed.length ? Math.ceil(keyed.length / 2) * keyRow + 24 + (blank ? 34 : 0) : 0;
  const sheetH = H + keyH;
  c.width = Math.round(W * k); c.height = Math.round(sheetH * k);
  const g = c.getContext("2d")!;
  const bg = g.createRadialGradient(c.width * 0.5, c.height * 0.42, 0, c.width * 0.5, c.height * 0.42, Math.max(c.width, c.height) * 0.72);
  bg.addColorStop(0, "#2b2b30"); bg.addColorStop(0.52, "#17171a"); bg.addColorStop(1, "#060607");
  g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(renderer.domElement, 0, 0, c.width, Math.round(H * k));
  renderer.setPixelRatio(pr0); renderer.setSize(W, H, false);
  composer?.setPixelRatio(pr0); composer?.setSize(W, H);
  g.scale(k, k);
  const sr = stage.getBoundingClientRect();
  const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height }; };
  // a sheet shows every callout at full strength (no hover or selection dimming); hidden ones stay dashed and a little softer
  const seen = (el: Element) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || el.classList.contains("off") || el.classList.contains("faint")) return 0;
    return el.classList.contains("dim") ? 0.7 : 1;
  };
  // callout lines and their dots
  for (const el of overlay.querySelectorAll<SVGPathElement>("path.leader")) {
    const d = el.getAttribute("d"); const a = seen(el);
    if (!d || a < 0.05) continue;
    const cs = getComputedStyle(el);
    g.globalAlpha = a;
    g.strokeStyle = cs.stroke; g.lineWidth = parseFloat(cs.strokeWidth) || 1;
    const dash = cs.strokeDasharray && cs.strokeDasharray !== "none" ? cs.strokeDasharray.split(/[\s,]+/).map(parseFloat).filter((n) => n >= 0) : [];
    g.setLineDash(dash);
    g.stroke(new Path2D(d));
  }
  g.setLineDash([]);
  for (const el of overlay.querySelectorAll<SVGCircleElement>("circle.tip")) {
    const r = +(el.getAttribute("r") ?? 0); const a = seen(el);
    if (!r || a < 0.05) continue;
    const cs = getComputedStyle(el);
    g.globalAlpha = a;
    g.beginPath(); g.arc(+el.getAttribute("cx")!, +el.getAttribute("cy")!, r, 0, Math.PI * 2);
    g.fillStyle = cs.fill; g.fill();
    if (cs.stroke && cs.stroke !== "none") { g.strokeStyle = cs.stroke; g.lineWidth = parseFloat(cs.strokeWidth) || 1; g.stroke(); }
  }
  // a rounded badge with its number, from the element's own look
  const badge = (el: HTMLElement, round: boolean) => {
    const b = box(el), cs = getComputedStyle(el);
    const fill = cs.backgroundColor, line = cs.borderTopColor, lw = parseFloat(cs.borderTopWidth) || 0;
    g.beginPath();
    if (round) g.arc(b.x + b.w / 2, b.y + b.h / 2, b.w / 2 - lw / 2, 0, Math.PI * 2);
    else g.roundRect(b.x, b.y, b.w, b.h, parseFloat(cs.borderTopLeftRadius) || 3);
    if (fill && !/rgba\(0, 0, 0, 0\)|transparent/.test(fill)) { g.fillStyle = fill; g.fill(); }
    if (lw) { g.strokeStyle = line; g.lineWidth = lw; g.setLineDash(cs.borderTopStyle === "dashed" ? [3, 2] : []); g.stroke(); g.setLineDash([]); }
    g.fillStyle = cs.color; g.font = cs.font; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(el.textContent ?? "", b.x + b.w / 2, b.y + b.h / 2 + 0.5);
  };
  for (const el of labelsEl.querySelectorAll<HTMLElement>(".label:not(.off)")) {
    const a = seen(el);
    if (a < 0.05) continue;
    g.globalAlpha = a;
    badge(el.querySelector<HTMLElement>(".n")!, false);
    const t = el.querySelector<HTMLElement>(".t")!;
    const b = box(t), cs = getComputedStyle(t), right = el.dataset.side === "left";
    if (blank) {
      // a line to write the name on
      g.strokeStyle = "rgba(255,255,255,.45)"; g.lineWidth = 1;
      const w = 150, x0 = right ? b.x + b.w - w : b.x, y = b.y + b.h / 2 + 7;
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + w, y); g.stroke();
      continue;
    }
    g.fillStyle = el.classList.contains("dim") ? "#c9c9c9" : "#f2f2f2"; g.font = cs.font; g.textBaseline = "middle"; g.textAlign = right ? "right" : "left";
    // wrap to the element's width, as the label shows it
    const words = (t.textContent ?? "").split(" "), lines: string[] = [];
    let line = "";
    for (const w of words) { const next = line ? `${line} ${w}` : w; if (g.measureText(next).width > b.w + 1 && line) { lines.push(line); line = w; } else line = next; }
    if (line) lines.push(line);
    const lh = parseFloat(cs.lineHeight) || 15, y0 = b.y + b.h / 2 - ((lines.length - 1) * lh) / 2;
    lines.forEach((l, i) => g.fillText(l, right ? b.x + b.w : b.x, y0 + i * lh));
  }
  for (const el of labelsEl.querySelectorAll<HTMLElement>(".pin:not(.off)")) {
    const a = seen(el);
    if (a < 0.05) continue;
    g.globalAlpha = a;
    badge(el, true);
  }
  g.globalAlpha = 1;
  // the figure's corner titles
  for (const el of document.querySelectorAll<HTMLElement>(".corner.fig, .corner.title, .corner.credit")) {
    if (seen(el) < 0.05) continue;
    const b = box(el), cs = getComputedStyle(el);
    g.fillStyle = cs.color; g.font = cs.font; g.textBaseline = "top";
    g.textAlign = cs.textAlign === "right" || b.x > W / 2 ? "right" : "left";
    const text = cs.textTransform === "uppercase" ? (el.textContent ?? "").toUpperCase() : el.textContent ?? "";
    g.fillText(text, g.textAlign === "right" ? b.x + b.w : b.x, b.y);
  }
  if (keyed.length) {
    const rows = Math.ceil(keyed.length / 2), colW = (W - 36) / 2, font = getComputedStyle(document.body).fontFamily;
    g.textBaseline = "middle"; g.textAlign = "left";
    keyed.forEach((p, i) => {
      const x = 18 + Math.floor(i / rows) * colW, y = H + 14 + (i % rows) * keyRow;
      g.font = `700 11px ${font}`; g.fillStyle = "#f2a93b";
      g.fillText(p.pin!.textContent ?? "", x, y);
      if (blank) { g.strokeStyle = "rgba(255,255,255,.45)"; g.lineWidth = 1; g.beginPath(); g.moveTo(x + 24, y + 6); g.lineTo(x + colW - 12, y + 6); g.stroke(); return; }
      g.fillStyle = "#f2f2f2";
      // a long name shrinks to its column rather than losing its end
      let px = 12; g.font = `500 ${px}px ${font}`;
      while (px > 7 && g.measureText(p.name).width > colW - 34) g.font = `500 ${(px -= 0.5)}px ${font}`;
      g.fillText(p.name, x + 24, y);
    });
  }
  if (blank) {
    g.fillStyle = "rgba(255,255,255,.55)"; g.font = `500 12px ${getComputedStyle(document.body).fontFamily}`; g.textAlign = "left"; g.textBaseline = "bottom";
    g.fillText("Name: ______________________    Date: __________", 18, sheetH - 16);
  }
  return c.toDataURL("image/png");
}
applyTheme(theme);

/* ---------------- size and loop */
let lastW = 0, lastH = 0;
function resize() {
  const W = stage.clientWidth, H = stage.clientHeight;
  if (W === lastW && H === lastH) return;
  const first = !lastW;
  lastW = W; lastH = H;
  wide = W >= 760 && !phoneMq.matches;
  stage.classList.toggle("wide", wide);
  renderer.setSize(W, H, false);
  composer?.setSize(W, H);
  controls.handleResize();
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  if (first) {
    computeHome();
    camera.position.copy(home.pos);
    controls.target.copy(home.target);
  } else rehome();
  controls.update();
  fitHint();
}
/** The room for the model changed: keep the student's angle and zoom, on the new fit. */
function rehome() {
  if (!lastW) return;
  const prevHome = home.pos.distanceTo(home.target), prevT = home.target.clone();
  computeHome();
  if (!prevHome) return;
  const k = home.pos.distanceTo(home.target) / prevHome;
  const off = camera.position.clone().sub(controls.target).multiplyScalar(k);
  if (controls.target.distanceTo(prevT) < 1e-3) controls.target.copy(home.target);
  camera.position.copy(controls.target).add(off);
}
new ResizeObserver(resize).observe(stage);
/** The corner hint never runs under the toolbar: it shortens, then hides, as the window narrows. */
function fitHint() {
  const hint = document.querySelector<HTMLElement>(".corner.hint");
  const tools = document.querySelector<HTMLElement>(".tools");
  if (!hint || !tools) return;
  hint.style.maxWidth = "";
  hint.hidden = false;
  const room = tools.getBoundingClientRect().left - hint.getBoundingClientRect().left - 20;
  if (room < 150) hint.hidden = true;
  else hint.style.maxWidth = `${Math.floor(room)}px`;
}
new ResizeObserver(fitHint).observe(document.querySelector(".tools") ?? stage);

let frame = 0, last = performance.now(), running = true;
const camPrev = new THREE.Vector3(), camDir = new THREE.Vector3();
let lastMove = 0;
function loop(now: number) {
  if (!running) return;
  const dt = clamp((now - last) / 1000, 0, 0.1);
  frameDt = dt || 1 / 60;
  last = now;
  if (fly) {
    const t = clamp((now - fly.t0) / fly.dur, 0, 1);
    const k = ease(t);
    controls.target.lerpVectors(fly.fromT, fly.toT, k);
    qK.slerpQuaternions(qI, fly.turn, k);
    camera.position.copy(fly.fromDir).applyQuaternion(qK).multiplyScalar(THREE.MathUtils.lerp(fly.fromLen, fly.toLen, k)).add(controls.target);
    // turn "up" with the swing so the picture does not roll
    camera.up.copy(fly.fromUp).applyQuaternion(qK).normalize();
    if (t >= 1) fly = null;
  }
  if (controls.autoRotate && !fly) {
    const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up.clone().normalize(), dt * controls.autoRotateSpeed * 0.21);
    camera.position.copy(controls.target).add(off);
  }
  controls.update();
  if (frame % 6 === 0) aimSlide();
  applySlide(dt);
  // once the model has come to rest at a new angle, move the label points to what is
  // now in front (the femur's label goes to its back when you look from behind)
  if (!camPrev.equals(camera.position)) { camPrev.copy(camera.position); lastMove = now; }
  else if (!fly && now - lastMove > 280 && camDir.copy(camera.position).sub(controls.target).normalize().angleTo(anchorDir) > 0.6) {
    placeAnchors();
    occlusion();
  }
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
  syncBadges();
  paint();
  setFlow(flowing);
  syncSpin();
  applyCut();
  stage.classList.add("ready");
  requestAnimationFrame(loop);
  parent.postMessage({ type: "anatomy:ready", parts: parts.length, flows: flows.length, title: data.title }, "*");
}
init();
