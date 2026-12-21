import "server-only";
import type { Shape, Vec3 } from "./scene";

// Structures BodyParts3D does not contain (the knee's cruciate and collateral
// ligaments, menisci, patellar ligament), modelled from the real bones they
// attach to: attachment points are measured on the actual femur, tibia,
// fibula and patella meshes, so each ligament runs between its true
// landmarks at its true size.

type Bones = { femur: Float32Array; tibia: Float32Array; fibula?: Float32Array; patella?: Float32Array };
type P = [number, number, number]; // BodyParts3D millimetres: x left(+), y back(+), z up(+)

export const KNEE_EXTRAS: Record<string, string> = {
  "anterior cruciate ligament": "acl",
  "acl": "acl",
  "posterior cruciate ligament": "pcl",
  "pcl": "pcl",
  "medial meniscus": "mm",
  "lateral meniscus": "lm",
  "medial collateral ligament": "mcl",
  "tibial collateral ligament": "mcl",
  "mcl": "mcl",
  "lateral collateral ligament": "lcl",
  "fibular collateral ligament": "lcl",
  "lcl": "lcl",
  "patellar ligament": "pl",
  "patellar tendon": "pl",
  "transverse ligament of knee": "tl",
  "transverse ligament": "tl",
};

export const extraKey = (name: string) =>
  KNEE_EXTRAS[name.toLowerCase().replace(/\b(left|right)\b/g, "").replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim()] ?? null;

function stats(v: Float32Array, keep: (x: number, y: number, z: number) => boolean) {
  const lo: P = [Infinity, Infinity, Infinity], hi: P = [-Infinity, -Infinity, -Infinity];
  const sum: P = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < v.length; i += 3) {
    if (!keep(v[i], v[i + 1], v[i + 2])) continue;
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], v[i + a]); hi[a] = Math.max(hi[a], v[i + a]); sum[a] += v[i + a]; }
    n++;
  }
  return { lo, hi, c: sum.map((s) => s / Math.max(1, n)) as P, n };
}

/** The point of a bone nearest a target, among points matching a filter. */
function nearest(v: Float32Array, t: P, keep: (x: number, y: number, z: number) => boolean = () => true): P {
  let best: P = t, bd = Infinity;
  for (let i = 0; i < v.length; i += 3) {
    if (!keep(v[i], v[i + 1], v[i + 2])) continue;
    const d = (v[i] - t[0]) ** 2 + (v[i + 1] - t[1]) ** 2 + (v[i + 2] - t[2]) ** 2;
    if (d < bd) { bd = d; best = [v[i], v[i + 1], v[i + 2]]; }
  }
  return best;
}

const mix = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const add = (a: P, d: P): P => [a[0] + d[0], a[1] + d[1], a[2] + d[2]];

/**
 * Knee ligaments and menisci in millimetres, for one side.
 * Returns shapes in BodyParts3D space plus a cross-section size (mm).
 */
export function kneeExtras(bones: Bones, side: "left" | "right"): Record<string, { kind: "band" | "tube" | "ring"; path: P[]; width: number; thickness: number; normal?: P }> {
  const m = side === "right" ? 1 : -1; // +x is medial on the right leg, lateral on the left
  const { femur, tibia } = bones;

  // tibial plateau: the top 9 mm of the tibia
  const tTop = stats(tibia, () => true).hi[2];
  const plat = stats(tibia, (_x, _y, z) => z > tTop - 9);
  const tw = plat.hi[0] - plat.lo[0], td = plat.hi[1] - plat.lo[1];
  const tc = plat.c;
  // femoral condyles: the bottom 28 mm of the femur
  const fBot = stats(femur, () => true).lo[2];
  const cond = stats(femur, (_x, _y, z) => z < fBot + 28);
  const fw = cond.hi[0] - cond.lo[0], fd = cond.hi[1] - cond.lo[1];
  const fc = cond.c;
  const jz = (fBot + tTop) / 2; // joint line

  const medPlat: P = [tc[0] + m * tw * 0.24, tc[1], tTop];
  const latPlat: P = [tc[0] - m * tw * 0.24, tc[1], tTop];

  // the top of the tibia is the intercondylar eminence; each plateau sits a few mm lower
  const surface = (cx: number, cy: number) => stats(tibia, (x, y) => Math.abs(x - cx) < 12 && Math.abs(y - cy) < 12).hi[2];
  medPlat[2] = surface(medPlat[0], medPlat[1]);
  latPlat[2] = surface(latPlat[0], latPlat[1]);
  const plateau = (medPlat[2] + latPlat[2]) / 2;

  // ACL: medial wall of the lateral femoral condyle, high and far back in the notch →
  // anterior intercondylar area, in front of the eminence (about 3 cm long)
  const aclF = nearest(femur, [fc[0] - m * fw * 0.07, cond.hi[1] - fd * 0.12, fBot + 24], (x) => m * (x - fc[0]) < 0);
  const aclT: P = [tc[0] + m * tw * 0.02, plat.lo[1] + td * 0.3, plateau];
  // PCL: lateral wall of the medial femoral condyle, front of the notch →
  // posterior intercondylar area, about 1 cm below the back of the plateau
  const pclF = nearest(femur, [fc[0] + m * fw * 0.07, fc[1] - fd * 0.08, fBot + 22], (x) => m * (x - fc[0]) > 0);
  const pclT = nearest(tibia, [tc[0], plat.hi[1], plateau - 12]);

  // collateral ligaments from the epicondyles (the widest points of the femur just above the condyles)
  const epi = stats(femur, (_x, _y, z) => z > fBot + 25 && z < fBot + 55);
  const medEpi = nearest(femur, [m > 0 ? epi.hi[0] + 5 : epi.lo[0] - 5, epi.c[1], fBot + 40]);
  const latEpi = nearest(femur, [m > 0 ? epi.lo[0] - 5 : epi.hi[0] + 5, epi.c[1], fBot + 40]);
  const mclT = nearest(tibia, [tc[0] + m * tw * 0.6, tc[1] - td * 0.1, plateau - 60]);
  const fibTop = bones.fibula ? stats(bones.fibula, () => true).hi[2] : tTop - 15;
  const fibHead = bones.fibula ? stats(bones.fibula, (_x, _y, z) => z > fibTop - 12).c : ([tc[0] - m * tw * 0.55, tc[1] + td * 0.3, tTop - 15] as P);
  const lclT: P = [fibHead[0], fibHead[1], fibTop - 3];

  // patellar ligament: apex of the patella → tibial tuberosity
  const pat = bones.patella ? stats(bones.patella, () => true) : null;
  const patApex: P = pat ? nearest(bones.patella!, [pat.c[0], pat.lo[1], pat.lo[2]]) : [tc[0], tc[1] - td * 0.6, jz + 25];
  const tub = nearest(tibia, [tc[0] - m * tw * 0.05, tc[1] - td, tTop - 40], (_x, _y, z) => z < tTop - 25 && z > tTop - 55);

  // menisci: C-shaped wedges on each plateau, open toward the middle; the lateral one nearly a ring
  const arc = (c: P, rx: number, ry: number, from: number, to: number, z: number): P[] => {
    const pts: P[] = [];
    for (let i = 0; i <= 16; i++) {
      const a = from + ((to - from) * i) / 16;
      pts.push([c[0] + Math.cos(a) * rx, c[1] + Math.sin(a) * ry, z]);
    }
    return pts;
  };
  const toCenter = m > 0 ? Math.PI : 0; // direction from the medial plateau toward the middle
  const mmPath = arc(medPlat, tw * 0.2, td * 0.36, toCenter + 0.55, toCenter + 2 * Math.PI - 0.55, medPlat[2] + 2.5);
  const lmPath = arc(latPlat, tw * 0.17, td * 0.3, toCenter + Math.PI + 0.35, toCenter + 3 * Math.PI - 0.35, latPlat[2] + 2.5);
  const tl: P[] = [mmPath[mmPath.length - 1], [tc[0], tc[1] - td * 0.42, plateau + 2], lmPath[0]];

  return {
    acl: { kind: "band", path: [aclF, mix(aclF, aclT, 0.5), aclT], width: 10, thickness: 5, normal: [m, 0, 0] },
    pcl: { kind: "band", path: [pclF, add(mix(pclF, pclT, 0.5), [0, 2, 0]), pclT], width: 12, thickness: 6, normal: [m, 0, 0] },
    mm: { kind: "ring", path: mmPath, width: 10, thickness: 5 },
    lm: { kind: "ring", path: lmPath, width: 10, thickness: 5 },
    mcl: { kind: "band", path: [medEpi, add(mix(medEpi, mclT, 0.45), [m * 3, 0, 0]), mclT], width: 13, thickness: 2.5, normal: [m, 0, 0] },
    lcl: { kind: "tube", path: [latEpi, add(mix(latEpi, lclT, 0.5), [-m * 3, 0, 0]), lclT], width: 5, thickness: 5 },
    pl: { kind: "band", path: [patApex, add(mix(patApex, tub, 0.5), [0, -2, 0]), tub], width: 26, thickness: 5, normal: [0, -1, 0] },
    tl: { kind: "tube", path: tl, width: 3, thickness: 3 },
  };
}

/** Converts one extra into scene shapes, given the scene transform. */
export function extraShapes(
  x: ReturnType<typeof kneeExtras>[string],
  toScene: (p: P) => Vec3,
  k: number,
  sceneDir: (d: P) => Vec3,
): Shape[] {
  const path = x.path.map(toScene);
  if (x.kind === "tube") return [{ type: "tube", path, r: [x.width * 0.5 * k, x.width * 0.6 * k, x.width * 0.5 * k] }];
  if (x.kind === "ring")
    // a meniscus: thick at the outer rim, thin inside; drawn as a flat band of fibres following the C
    return [{ type: "band", path, width: x.width * k, thickness: x.thickness * k, strands: 5, normal: [0, 1, 0] }];
  return [{ type: "band", path, width: x.width * k, thickness: x.thickness * k, strands: 7, normal: sceneDir(x.normal ?? [0, -1, 0]) }];
}
