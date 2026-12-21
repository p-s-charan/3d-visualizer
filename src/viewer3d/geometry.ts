// Turns the scene's shape descriptions into three.js geometry.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Shape, Vec3 } from "../lib/anatomy/scene";

const DEG = Math.PI / 180;

/* ---------- deterministic value noise, for organic surfaces */
function hash(x: number, y: number, z: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
const fade = (t: number) => t * t * (3 - 2 * t);
function noise3(x: number, y: number, z: number) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf,
  );
}
export function fbm(x: number, y: number, z: number, oct = 3) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x * f, y * f, z * f);
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return s / n;
}

function ellipsoid(r: Vec3, noise: number, seed: number, folds = 0, foldFreq = 6) {
  // folds (brain gyri, cerebellar folia) need many more vertices
  const g = folds > 0 ? new THREE.SphereGeometry(1, 180, 128) : new THREE.SphereGeometry(1, 64, 40);
  if (noise > 0 || folds > 0) {
    const p = g.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    // grooves are shaded darker, like the shadowed depths of real sulci
    const col = folds > 0 ? new Float32Array(p.count * 3).fill(1) : null;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      let k = 1;
      if (noise > 0) k += noise * (fbm(v.x * 1.9 + seed, v.y * 1.9 + seed * 0.7, v.z * 1.9 - seed) - 0.5) * 2.2;
      if (folds > 0) {
        // ridged noise: rounded ridges (gyri) separated by narrow grooves (sulci)
        // domain-warped low-frequency noise, folded into bands: wide rounded
        // gyri with narrow sulci, meandering like a real cortex
        const f = foldFreq * 0.5;
        const w = fbm(v.x * f * 0.5 + seed, v.y * f * 0.5, v.z * f * 0.5 - seed, 2) * 1.6;
        const n = fbm(v.x * f + w + seed, v.y * f - w, v.z * f + w, 2);
        const g = 0.5 + 0.5 * Math.cos(n * Math.PI * 2 * 3.2);
        const crest = Math.pow(g, 0.3); // broad rounded crests, narrow deep grooves
        const ridge = 1 - crest;
        k += folds * (crest - 0.65);
        if (col) {
          const d = 0.4 + 0.6 * Math.pow(1 - ridge, 0.7);
          col[i * 3] = d; col[i * 3 + 1] = d * 0.9; col[i * 3 + 2] = d * 0.9;
        }
      }
      v.multiplyScalar(k);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    if (col) g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  }
  g.scale(r[0], r[1], r[2]);
  g.computeVertexNormals();
  return g;
}

function radiusAt(r: number | number[], t: number) {
  if (typeof r === "number") return r;
  if (r.length === 1) return r[0];
  const x = t * (r.length - 1);
  const i = Math.min(r.length - 2, Math.floor(x));
  const f = x - i;
  // smoothstep between control radii keeps muscle bellies and tapers soft
  return r[i] + (r[i + 1] - r[i]) * fade(f);
}

function tube(path: Vec3[], r: number | number[], closed: boolean) {
  const pts = path.map((p) => new THREE.Vector3(...p));
  const curve = new THREE.CatmullRomCurve3(pts, closed, "centripetal", 0.5);
  const len = curve.getLength();
  const maxR = typeof r === "number" ? r : Math.max(...r);
  const seg = Math.round(THREE.MathUtils.clamp(len / Math.max(0.6, maxR * 0.35), 24, 320));
  const radial = maxR > 6 ? 28 : 18;
  const g = new THREE.TubeGeometry(curve, seg, 1, radial, closed);
  const p = g.attributes.position as THREE.BufferAttribute;
  const c = new THREE.Vector3(), v = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    curve.getPointAt(t, c);
    const rr = radiusAt(r, t);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      v.fromBufferAttribute(p, k).sub(c).multiplyScalar(rr).add(c);
      p.setXYZ(k, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  if (closed) return g;
  // round caps so vessels and muscles do not end as open pipes
  const caps: THREE.BufferGeometry[] = [];
  for (const t of [0, 1]) {
    const rr = radiusAt(r, t);
    if (rr < 0.05) continue;
    const s = new THREE.SphereGeometry(rr, radial, Math.max(8, radial / 2));
    const at = curve.getPointAt(t);
    s.translate(at.x, at.y, at.z);
    caps.push(s);
  }
  return caps.length ? mergeGeometries([g.toNonIndexed(), ...caps.map((x) => x.toNonIndexed())]) ?? g : g;
}

function lathe(profile: [number, number][], arc: number) {
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  // smooth the outline so bulbs and bellies are round, not faceted
  const smooth = pts.length >= 3 ? new THREE.SplineCurve(pts).getPoints(Math.min(160, pts.length * 12)) : pts;
  const g = new THREE.LatheGeometry(smooth, 72, 0, arc * DEG);
  g.computeVertexNormals();
  return g;
}

function extrude(outline: [number, number][], depth: number, bevel: number) {
  const shape = new THREE.Shape();
  const pts = outline.map(([x, y]) => new THREE.Vector2(x, y));
  const curve = new THREE.SplineCurve([...pts, pts[0]]);
  const smooth = curve.getPoints(Math.min(240, pts.length * 14));
  shape.setFromPoints(smooth);
  const b = Math.min(bevel, depth * 1.5);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: b > 0,
    bevelThickness: b,
    bevelSize: b * 0.85,
    bevelSegments: b > 0 ? 6 : 0,
    curveSegments: 12,
  });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

/* ---------- anatomy generators: muscles, vessel trees, ligament bands */

function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0 || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const V = (p: Vec3) => new THREE.Vector3(...p);
function basis(axis: THREE.Vector3, hint?: THREE.Vector3) {
  const a = axis.clone().normalize();
  let u = new THREE.Vector3().crossVectors(a, hint ?? new THREE.Vector3(0, 1, 0));
  if (u.lengthSq() < 1e-4) u = new THREE.Vector3().crossVectors(a, new THREE.Vector3(1, 0, 0));
  u.normalize();
  const v = new THREE.Vector3().crossVectors(a, u).normalize();
  return { u, v };
}
const tag = (g: THREE.BufferGeometry, alt: string) => { g.userData.alt = alt; return g; };

// A muscle: many parallel fibre bundles running from origin to insertion,
// bulging into a belly, ending in pearly tendons where an end is a point.
function muscle(s: Extract<Shape, { type: "muscle" }>, seed: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const oA = V(s.origin[0]), oB = V(s.origin[1] ?? s.origin[0]);
  const iA = V(s.insertion[0]), iB = V(s.insertion[1] ?? s.insertion[0]);
  const O = oA.clone().lerp(oB, 0.5), I = iA.clone().lerp(iB, 0.5);
  const broadO = oA.distanceTo(oB) > s.belly * 0.3, broadI = iA.distanceTo(iB) > s.belly * 0.3;
  const axis = I.clone().sub(O);
  if (axis.length() < 0.01) return out;
  // a belly much fatter than the muscle is long reads as a blob, not a muscle
  s = { ...s, belly: Math.min(s.belly, axis.length() * 0.16) };
  const bulge = V(s.bulge ?? [0, 0, 0]);
  const { u, v } = basis(axis);
  const tO = broadO ? 0 : (s.tendon ?? 0.15), tI = broadI ? 1 : 1 - (s.tendon ?? 0.15);
  const P = (t: number) => O.clone().lerp(I, t).addScaledVector(bulge, Math.sin(Math.PI * t));
  const n = s.count ?? 8;
  const rnd = rng(seed * 97 + n);
  // fibres overlap so the belly reads as one smooth muscle with fine grooves
  const rf = ((s.belly * 0.66) / Math.sqrt(n)) * 1.8;
  const STEPS = 8;
  for (let k = 0; k < n; k++) {
    const rr = Math.sqrt((k + 0.5) / n), th = k * 2.39996 + rnd() * 0.4;
    const dx = Math.cos(th) * rr, dy = Math.sin(th) * rr;
    const pts: Vec3[] = [];
    for (let j = 0; j <= STEPS; j++) {
      const sN = j / STEPS;
      const t = tO + (tI - tO) * sN;
      // fusiform: long tapering ends, full belly in the middle third
      const w = s.belly * (0.1 + 0.62 * Math.pow(Math.sin(Math.PI * sN), 1.3));
      const p = P(t).addScaledVector(u, dx * w).addScaledVector(v, dy * w);
      // broad attachments: fibres fan out along the origin or insertion line
      if (j === 0 && broadO) p.copy(oA.clone().lerp(oB, (dx + 1) / 2)).addScaledVector(v, dy * s.belly * 0.25);
      if (j === STEPS && broadI) p.copy(iA.clone().lerp(iB, (dx + 1) / 2)).addScaledVector(v, dy * s.belly * 0.25);
      pts.push([p.x, p.y, p.z]);
    }
    const end = rf * 0.55;
    out.push(tube(pts, [broadO ? rf * 0.7 : end, rf * 0.75, rf, rf * 1.05, rf, rf * 0.75, broadI ? rf * 0.7 : end], false));
  }
  // tendons at point-like ends
  const tr = Math.max(0.3, s.belly * 0.2);
  if (!broadO) { const a = P(tO); out.push(tag(tube([[O.x, O.y, O.z], [a.x, a.y, a.z]], [tr * 0.75, tr, tr * 1.25], false), "tendon")); }
  if (!broadI) { const a = P(tI); out.push(tag(tube([[a.x, a.y, a.z], [I.x, I.y, I.z]], [tr * 1.25, tr, tr * 0.75], false), "tendon")); }
  return out;
}

// A vessel or nerve tree: the trunk follows the path, then branches split off
// and taper, two or three levels deep.
function tree(s: Extract<Shape, { type: "tree" }>, seed: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const rnd = rng((s.seed ?? 1) * 131 + seed * 7);
  const bias = s.bias ? V(s.bias) : null;
  let budget = 70;
  const grow = (pts: Vec3[], radii: number | number[], level: number) => {
    if (budget-- <= 0) return;
    out.push(tube(pts, radii, false));
    if (level >= (s.levels ?? 2)) return;
    const curve = new THREE.CatmullRomCurve3(pts.map(V), false, "centripetal");
    const len = curve.getLength();
    const nb = level === 0 ? (s.branches ?? 4) : Math.max(1, Math.round((s.branches ?? 4) * 0.6));
    for (let b = 0; b < nb; b++) {
      const t = 0.18 + (0.74 * (b + 0.3 + rnd() * 0.5)) / nb;
      const at = curve.getPointAt(t), T = curve.getTangentAt(t);
      const pr = radiusAt(radii, t);
      const { u, v } = basis(T);
      const ang = rnd() * Math.PI * 2;
      const side = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang));
      const sp = ((s.spread ?? 45) * (0.75 + rnd() * 0.5) * Math.PI) / 180;
      const dir = T.clone().multiplyScalar(Math.cos(sp)).addScaledVector(side, Math.sin(sp));
      if (bias) dir.addScaledVector(bias, 0.35);
      dir.normalize();
      // branches stay in proportion to their parent: no long thin twigs spraying out
      const blen = Math.min(len * (s.length ?? 0.45), pr * (level === 0 ? 30 : 18)) * (0.7 + rnd() * 0.6);
      const bp: Vec3[] = [[at.x, at.y, at.z]];
      const p = at.clone();
      for (let i = 1; i <= 4; i++) {
        dir.addScaledVector(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5), 0.3);
        // curve back along the parent's course, as real branches do
        dir.addScaledVector(T, 0.18);
        if (bias) dir.addScaledVector(bias, 0.12);
        dir.normalize();
        p.addScaledVector(dir, blen / 4);
        bp.push([p.x, p.y, p.z]);
      }
      const r0 = Math.max(0.05, pr * (0.55 + rnd() * 0.15));
      grow(bp, [r0, r0 * 0.8, r0 * 0.62, r0 * 0.45, r0 * 0.3], level + 1);
    }
  };
  grow(s.path, s.r, 0);
  return out;
}

// A ligament or flat tendon: several parallel strands side by side.
function band(s: Extract<Shape, { type: "band" }>, seed: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  const pts = s.path.map(V);
  const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal");
  const n = s.strands ?? 5;
  const rnd = rng(seed * 53 + n);
  const hint = s.normal ? V(s.normal) : undefined;
  const SAMPLES = Math.max(4, pts.length * 3);
  for (let k = 0; k < n; k++) {
    const f = n === 1 ? 0 : (k / (n - 1) - 0.5) * s.width;
    const sp: Vec3[] = [];
    for (let j = 0; j <= SAMPLES; j++) {
      const t = j / SAMPLES;
      const at = curve.getPointAt(t), T = curve.getTangentAt(t);
      const { u } = basis(T, hint);
      const pinch = 0.75 + 0.25 * Math.sin(Math.PI * t); // a little narrower where it attaches
      at.addScaledVector(u, f * pinch);
      sp.push([at.x, at.y, at.z]);
    }
    const r = (s.thickness / 2) * (0.85 + rnd() * 0.3);
    out.push(tube(sp, [r * 0.8, r, r, r * 0.8], false));
  }
  return out;
}

function base(s: Shape, seed: number): THREE.BufferGeometry | null {
  switch (s.type) {
    case "ellipsoid":
      return ellipsoid(s.r, s.noise ?? 0, seed, s.folds ?? 0, s.foldFreq ?? 6);
    case "tube":
      return tube(s.path, s.r, !!s.closed);
    case "lathe":
      return lathe(s.profile, s.arc ?? 360);
    case "extrude":
      return extrude(s.outline, s.depth, s.bevel ?? 0);
    case "box":
      return s.round && s.round > 0
        ? new RoundedBoxGeometry(s.size[0], s.size[1], s.size[2], 4, Math.min(s.round, Math.min(...s.size) / 2))
        : new THREE.BoxGeometry(...s.size);
    case "cylinder":
      return new THREE.CylinderGeometry(s.r, s.r2 ?? s.r, s.h, 56, 1, !!s.open);
    case "torus":
      return new THREE.TorusGeometry(s.r, s.tube, 24, 96, (s.arc ?? 360) * DEG);
    default:
      return null;
  }
}

function place(g: THREE.BufferGeometry, s: { pos?: Vec3; rot?: Vec3; scale?: Vec3 }) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...(s.pos ?? [0, 0, 0])),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...((s.rot ?? [0, 0, 0]).map((d) => d * DEG) as Vec3), "XYZ")),
    new THREE.Vector3(...(s.scale ?? [1, 1, 1])),
  );
  g.applyMatrix4(m);
  return g;
}

/* ---------- real anatomy meshes (BodyParts3D), shipped inside the page */
let meshData: Record<string, string> | null = null;
function realMesh(ref: string): THREE.BufferGeometry | null {
  if (!meshData) {
    try {
      meshData = JSON.parse(document.getElementById("meshes")?.textContent || "{}");
    } catch {
      meshData = {};
    }
  }
  const b64 = meshData![ref];
  if (!b64) return null;
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const dv = new DataView(bin.buffer);
  if (String.fromCharCode(bin[0], bin[1], bin[2], bin[3]) !== "BP3D") return null;
  const n = dv.getUint32(4, true), tris = dv.getUint32(8, true);
  const min = [0, 1, 2].map((a) => dv.getFloat32(12 + a * 4, true));
  const max = [0, 1, 2].map((a) => dv.getFloat32(24 + a * 4, true));
  const pos = new Float32Array(n * 3);
  let o = 36;
  for (let i = 0; i < n * 3; i++, o += 2) {
    const a = i % 3;
    pos[i] = min[a] + (dv.getUint16(o, true) / 65535) * (max[a] - min[a]);
  }
  const big = n > 65535;
  const idx = big ? new Uint32Array(tris * 3) : new Uint16Array(tris * 3);
  for (let i = 0; i < tris * 3; i++) {
    idx[i] = big ? dv.getUint32(o, true) : dv.getUint16(o, true);
    o += big ? 4 : 2;
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g = smoothMesh(g);
  // UVs wrapped round the structure's long axis, so fibre and grain textures
  // run along muscles, bones and vessels
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const L = size.indexOf(Math.max(...size));
  const A = (L + 1) % 3, B = (L + 2) % 3;
  const c = [0, 1, 2].map((a) => (min[a] + max[a]) / 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  const girth = Math.max(size[A], size[B]) * Math.PI;
  for (let i = 0; i < p.count; i++) {
    const v = [p.getX(i), p.getY(i), p.getZ(i)];
    // u runs along the structure (like a tube's), v around it
    uv[i * 2] = (v[L] - min[L]) / 40;
    // mirrored angle: continuous all the way round, so no seam streaks
    uv[i * 2 + 1] = ((Math.abs(Math.atan2(v[B] - c[B], v[A] - c[A])) / Math.PI) * girth * 0.5) / 40;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  g.userData.real = true;
  return g;
}

/**
 * One round of Loop subdivision: the scanned meshes are light (a femur has
 * ~1,600 points), and subdividing rounds off their facets into smooth,
 * organic surfaces without moving them away from the real shape.
 */
function smoothMesh(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const idx = g.index!.array;
  const n = pos.count;
  if (idx.length / 3 > 60000) return g;
  const P = (i: number) => new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
  const nb: Set<number>[] = Array.from({ length: n }, () => new Set());
  const edges = new Map<string, { a: number; b: number; opp: number[]; mid: number }>();
  const ek = (a: number, b: number) => (a < b ? a + "_" + b : b + "_" + a);
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k], b = idx[t + ((k + 1) % 3)], c = idx[t + ((k + 2) % 3)];
      nb[a].add(b); nb[b].add(a);
      const key = ek(a, b);
      const e = edges.get(key) ?? { a, b, opp: [], mid: -1 };
      e.opp.push(c);
      edges.set(key, e);
    }
  }
  const out: number[] = [];
  // moved original points
  for (let i = 0; i < n; i++) {
    const k = nb[i].size;
    const v = P(i);
    if (k < 3) { out.push(v.x, v.y, v.z); continue; }
    const beta = k === 3 ? 3 / 16 : 3 / (8 * k);
    const sum = new THREE.Vector3();
    nb[i].forEach((j) => sum.add(P(j)));
    v.multiplyScalar(1 - k * beta).addScaledVector(sum, beta);
    out.push(v.x, v.y, v.z);
  }
  // new edge points
  let next = n;
  for (const e of edges.values()) {
    const a = P(e.a), b = P(e.b);
    let m: THREE.Vector3;
    if (e.opp.length === 2) m = a.add(b).multiplyScalar(3 / 8).addScaledVector(P(e.opp[0]).add(P(e.opp[1])), 1 / 8);
    else m = a.add(b).multiplyScalar(0.5);
    out.push(m.x, m.y, m.z);
    e.mid = next++;
  }
  const tris: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ab = edges.get(ek(a, b))!.mid, bc = edges.get(ek(b, c))!.mid, ca = edges.get(ek(c, a))!.mid;
    tris.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  const r = new THREE.BufferGeometry();
  r.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  r.setIndex(next > 65535 ? new THREE.Uint32BufferAttribute(tris, 1) : new THREE.Uint16BufferAttribute(tris, 1));
  return r;
}

/** One geometry per shape, already placed in part space. */
export function buildShape(s: Shape, seed: number): THREE.BufferGeometry[] {
  if (s.type === "mesh") {
    const g = realMesh(s.ref);
    return g ? [place(g, s)] : [];
  }
  if (s.type === "array") {
    const inner = buildShape(s.of, seed);
    const out: THREE.BufferGeometry[] = [];
    const axis = s.axis === "x" ? new THREE.Vector3(1, 0, 0) : s.axis === "z" ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    for (let k = 0; k < s.count; k++) {
      const rot = new THREE.Matrix4().makeRotationAxis(axis, (k / s.count) * Math.PI * 2);
      for (const g of inner) out.push(place(g.clone().applyMatrix4(rot), s));
    }
    inner.forEach((g) => g.dispose());
    return out;
  }
  if (s.type === "muscle" || s.type === "tree" || s.type === "band") {
    const gs = s.type === "muscle" ? muscle(s, seed) : s.type === "tree" ? tree(s, seed) : band(s, seed);
    return gs.map((g) => place(g, s));
  }
  const g = base(s, seed);
  return g ? [place(g, s)] : [];
}

/** Merges a part's shapes into as few geometries as possible. */
export function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry[] {
  // keep geometry for a second material (e.g. tendons of a muscle) apart
  const groups = new Map<string, THREE.BufferGeometry[]>();
  // real anatomy meshes stay whole and separate (each keeps its own shape data)
  const real = geos.filter((g) => g.userData.real);
  geos = geos.filter((g) => !g.userData.real);
  for (const g of geos) {
    const k = (g.userData.alt as string) ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(g);
  }
  return [...real, ...[...groups.entries()].flatMap(([k, list]) => mergeSame(list).map((g) => (k ? tag(g, k) : g)))];
}
function mergeSame(geos: THREE.BufferGeometry[]): THREE.BufferGeometry[] {
  if (geos.length < 2) return geos;
  const withColor = geos.some((g) => g.attributes.color);
  const flat = geos.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (!["position", "normal", "uv", "color"].includes(k)) n.deleteAttribute(k);
    if (!n.attributes.uv) n.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((n.attributes.position.count) * 2), 2));
    if (withColor && !n.attributes.color) n.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(n.attributes.position.count * 3).fill(1), 3));
    n.clearGroups();
    return n;
  });
  const merged = mergeGeometries(flat);
  return merged ? [merged] : geos;
}
