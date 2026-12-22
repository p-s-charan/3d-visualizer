import "server-only";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { conditionsOf, landmarksOf, studyTags, type Part, type Scene, type Shape, type Vec3 } from "./scene";
import { extraKey, extraShapes, kneeExtras } from "./supplements";

// Real human anatomy from BodyParts3D: meshes of individual bones, muscles,
// vessels, nerves and organs, segmented from a full-body MRI scan.
// "BodyParts3D, © The Database Center for Life Science licensed under CC
// Attribution 4.0 International". Prepared by scripts/bp3d.mjs.

export const BP3D_CREDIT = "Anatomy: BodyParts3D © DBCLS, CC BY 4.0";

type Structure = { id: string; fma: string; name: string; key: string; side: string; cls: string; min: Vec3; max: Vec3; verts: number };
type Compound = { name: string; key: string; side: string; ids: string[] };
type Catalog = { structures: Structure[]; compounds: Compound[] };

const DIR = path.join(process.cwd(), "data", "bp3d");
let cat: (Catalog & { byId: Map<string, Structure> }) | null = null;

export function hasAnatomyData(): boolean {
  return existsSync(path.join(DIR, "catalog.json"));
}

function catalog() {
  if (cat) return cat;
  const c = JSON.parse(readFileSync(path.join(DIR, "catalog.json"), "utf8")) as Catalog;
  cat = { ...c, byId: new Map(c.structures.map((s) => [s.id, s])) };
  return cat;
}

/** One line per structure name (sides folded together), for Gemini to choose from. */
let names: string | null = null;
export function catalogText(): string {
  if (names) return names;
  const c = catalog();
  const keys = new Set(c.structures.map((s) => s.key));
  // group structures that make sense to pick as a whole (e.g. "knee", "heart")
  const groups = c.compounds.filter((g) => g.ids.length <= 60).map((g) => g.key);
  names = [...keys].sort().join("\n") + "\n\nGroups (each expands to all its structures):\n" + [...new Set(groups)].sort().join("\n");
  return names;
}

// Words that mark a subject as human anatomy even when no structure name matches.
const ANATOMY_WORDS = /\b(human|anatomy|anatomical|body|organ|organs|joint|muscles?|bones?|skeleton|skeletal|nerves?|arter(y|ies)|veins?|vessels?|circulat\w*|respirat\w*|digest\w*|urinary|reproductive|endocrine|lymph\w*|nervous|cardiac|cardio\w*|pulmonary|renal|hepatic|cerebr\w*|cranial|spinal|pelvi[cs]|thora\w*|abdom\w*|limb|arm|forearm|leg|thigh|calf|hand|wrist|elbow|shoulder|hip|ankle|foot|neck|head|face|eye|ear|nose|mouth|throat|tongue|teeth|spine|back|chest)\b/;

let vocab: Set<string> | null = null;
/** Cheap local check so machines go straight to the shape generator. */
export function looksAnatomical(q: string): boolean {
  const s = q.toLowerCase();
  if (ANATOMY_WORDS.test(s)) return true;
  if (!vocab) {
    vocab = new Set();
    for (const st of catalog().structures) for (const w of st.key.split(/[^a-z]+/)) if (w.length >= 5) vocab.add(w);
    for (const w of ["of", "and", "part", "branch", "head", "tree", "wall", "segment", "anterior", "posterior", "superior", "inferior", "lateral", "medial", "first", "second", "third", "fourth", "fifth", "proper", "common", "trunk", "deep", "superficial", "external", "internal"]) vocab.delete(w);
  }
  return s.split(/[^a-z]+/).some((w) => w.length >= 5 && (vocab!.has(w) || vocab!.has(w.replace(/s$/, ""))));
}

const clean = (s: string) =>
  s.toLowerCase().replace(/\b(left|right) /g, "").replace(/[^a-z0-9 -]/g, " ").replace(/\s+/g, " ").trim();

/** Mesh ids for a structure or group name, on the requested side when the body has two. */
export function resolve(name: string, wanted: "left" | "right" | "both"): string[] {
  const c = catalog();
  const k = clean(name);
  // a side written in the name wins ("left coronary artery", "upper lobe of right lung")
  const named = /\bleft\b/i.test(name) ? "left" : /\bright\b/i.test(name) ? "right" : null;
  const side = named ?? wanted;
  // Paired structures: only the requested side (a right knee must not pick up
  // left-sided pieces). One-sided structures (the left coronary artery) are taken as they are.
  const pick = <T extends { side: string }>(xs: T[]) => {
    if (side === "both") return xs;
    // a side written in the name takes exactly that copy when there is one
    const exact = named ? xs.filter((x) => x.side === named) : [];
    if (exact.length) return exact;
    const same = xs.filter((x) => !x.side || x.side === side);
    return same.length || named ? same : xs;
  };
  const s = pick(c.structures.filter((x) => x.key === k));
  const g = pick(c.compounds.filter((x) => x.key === k));
  // "wall of left ventricle": a group on the named side beats a structure with no side
  if (named && s.length && s.every((x) => !x.side) && g.some((x) => x.side === named))
    return [...new Set(g.filter((x) => x.side === named).flatMap((x) => x.ids))].slice(0, 80);
  if (s.length) return s.map((x) => x.id);
  if (g.length) return [...new Set(g.flatMap((x) => x.ids))].slice(0, 80);
  // forgiving match: "vastus lateralis muscle" → "vastus lateralis"
  const loose = pick(c.structures.filter((x) => x.key.length > 5 && ` ${k} `.includes(` ${x.key} `)));
  if (loose.length) return loose.sort((a, b) => b.key.length - a.key.length).slice(0, 1).map((x) => x.id);
  return [];
}

/** Decoded vertex positions of one mesh, in BodyParts3D millimetres. */
function verts(id: string): Float32Array | null {
  try {
    const b = readFileSync(path.join(DIR, "mesh", `${id}.bin`));
    const n = b.readUInt32LE(4);
    const min = [0, 1, 2].map((a) => b.readFloatLE(12 + a * 4)), max = [0, 1, 2].map((a) => b.readFloatLE(24 + a * 4));
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) out[i] = min[i % 3] + (b.readUInt16LE(36 + i * 2) / 65535) * (max[i % 3] - min[i % 3]);
    return out;
  } catch {
    return null;
  }
}
function bone(key: string, side: "left" | "right"): Float32Array | null {
  const s = catalog().structures.find((x) => x.key === key && x.side === side);
  return s ? verts(s.id) : null;
}

export function tissueOf(id: string): string {
  return catalog().byId.get(id)?.cls ?? "organ";
}

export function meshBase64(id: string): string | null {
  if (!/^FJ\d+(-[LR])?$/.test(id)) return null;
  try {
    return readFileSync(path.join(DIR, "mesh", `${id}.bin`)).toString("base64");
  } catch {
    return null;
  }
}

/* ---------- Gemini's answer → a scene of real meshes */

export type AnatomyPlan = {
  kind?: string;
  title?: string;
  summary?: string;
  side?: string;
  view?: string;
  cut?: { axis?: string; side?: number } | null;
  parts?: { name?: string; desc?: string; structures?: string[]; shell?: boolean; category?: string; depth?: string; level?: string }[];
  /** structures the opening view centres on (the subject itself, e.g. the knee joint line) */
  focus?: string[];
  /** diseased states: effects name the plan's own parts */
  conditions?: unknown[];
  /** textbook landmarks on the plan's parts */
  landmarks?: unknown[];
};

const MATERIAL: Record<string, string> = {
  bone: "bone", muscle: "muscle", artery: "artery", vein: "vein", nerve: "nerve", ligament: "ligament", tendon: "tendon",
  cartilage: "cartilage", lung: "lung", liver: "liver", kidney: "kidney", gland: "gland", brain: "brain", lens: "lens",
  mucosa: "mucosa", skin: "skin", fat: "fat", fluid: "fluid", membrane: "membrane", organ: "organ",
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "part";

export function planToScene(plan: AnatomyPlan, fallbackTitle: string): { scene: Scene; missing: string[] } | null {
  const c = catalog();
  const side = plan.side === "left" ? "left" : plan.side === "both" ? "both" : "right";
  const missing: string[] = [];
  const used = new Set<string>();
  const raw: { name: string; desc: string; ids: string[]; shell: boolean; extras: string[]; tags: ReturnType<typeof studyTags> }[] = [];
  const takenExtras = new Set<string>();
  for (const p of (plan.parts ?? []).slice(0, 40)) {
    const ids: string[] = [];
    const extras: string[] = [];
    for (const s of (p.structures ?? []).slice(0, 40)) {
      // ligaments and menisci the library lacks, modelled on the real bones
      const ex = side !== "both" ? extraKey(String(s)) : null;
      if (ex) { if (!takenExtras.has(ex)) { takenExtras.add(ex); extras.push(ex); } continue; }
      const r = resolve(String(s), side).filter((id) => !used.has(id));
      if (!r.length) missing.push(String(s));
      r.forEach((id) => { used.add(id); ids.push(id); });
    }
    if ((ids.length || extras.length) && p.name) raw.push({ name: String(p.name).slice(0, 60), desc: String(p.desc ?? "").slice(0, 600), ids: ids.slice(0, 80), shell: !!p.shell, extras, tags: studyTags(p as Record<string, unknown>) });
  }
  // Drop strays far from the region (a wrongly matched structure elsewhere in the body).
  const ctr = (id: string) => { const s = c.byId.get(id)!; return [0, 1, 2].map((a) => (s.min[a] + s.max[a]) / 2); };
  const all = [...used];
  const med = [0, 1, 2].map((a) => { const v = all.map((id) => ctr(id)[a]).sort((x, y) => x - y); return v[v.length >> 1]; });
  const dist = (id: string) => Math.hypot(...ctr(id).map((v, a) => v - med[a]));
  const ds = all.map(dist).sort((x, y) => x - y);
  const limit = Math.max(150, ds[Math.floor(ds.length * 0.75)] * 2.2);
  for (const p of raw) p.ids = p.ids.filter((id) => { const ok = dist(id) <= limit; if (!ok) { used.delete(id); missing.push(`(far) ${c.byId.get(id)!.name}`); } return ok; });
  for (let i = raw.length - 1; i >= 0; i--) if (!raw[i].ids.length && !raw[i].extras.length) raw.splice(i, 1);
  // a single structure studied in detail is one part with many landmarks
  if (raw.length < (Array.isArray(plan.landmarks) && plan.landmarks.length >= 8 ? 1 : 3)) return null;

  // Fit the real millimetre coordinates into the viewer's ±100 box:
  // BodyParts3D has z up and -y forward; the viewer has y up and +z toward you.
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const id of used) {
    const s = c.byId.get(id)!;
    for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], s.min[a]); max[a] = Math.max(max[a], s.max[a]); }
  }
  const center = [0, 1, 2].map((a) => (min[a] + max[a]) / 2);
  const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const k = 190 / span;
  // place() does T·R·S with R = -90° about x: (x, y, z) → (x, z, -y)
  const pos: Vec3 = [-center[0] * k, -center[2] * k, center[1] * k];
  const meshShape = (id: string) => ({ type: "mesh" as const, ref: id, rot: [-90, 0, 0] as Vec3, scale: [k, k, k] as Vec3, pos });

  // knee ligaments and menisci, measured on this side's real bones
  const toScene = (p: [number, number, number]): Vec3 => [(p[0] - center[0]) * k, (p[2] - center[2]) * k, -(p[1] - center[1]) * k];
  const sceneDir = (d: [number, number, number]): Vec3 => [d[0], d[2], -d[1]];
  let knee: ReturnType<typeof kneeExtras> | null = null;
  if (takenExtras.size && side !== "both") {
    const femur = bone("femur", side), tibia = bone("tibia", side);
    if (femur && tibia) knee = kneeExtras({ femur, tibia, fibula: bone("fibula", side) ?? undefined, patella: bone("patella", side) ?? undefined }, side);
  }
  const extraTissue: Record<string, string> = { mm: "cartilage", lm: "cartilage", pl: "tendon" };

  const ids = new Set<string>();
  const parts: Part[] = [];
  for (const p of raw) {
    // a part takes the tissue most of its structures are made of
    const count: Record<string, number> = {};
    for (const id of p.ids) count[tissueOf(id)] = (count[tissueOf(id)] ?? 0) + 1;
    for (const ex of p.extras) count[extraTissue[ex] ?? "ligament"] = (count[extraTissue[ex] ?? "ligament"] ?? 0) + 1;
    const shapes: Shape[] = p.ids.map(meshShape);
    for (const ex of p.extras) if (knee?.[ex]) shapes.push(...extraShapes(knee[ex], toScene, k, sceneDir));
    if (!shapes.length) { missing.push(...p.extras); continue; }
    let cls = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
    // a vessel tagged by the blood it carries is drawn in that colour (the coronary sinus is a vein)
    if (p.tags.category === "vein" && cls === "artery") cls = "vein";
    if (p.tags.category === "artery" && cls === "vein") cls = "artery";
    let id = slug(p.name);
    while (ids.has(id)) id += "-2";
    ids.add(id);
    parts.push({ id, name: p.name, desc: p.desc, material: MATERIAL[cls] ?? "organ", shell: p.shell || undefined, ...p.tags, shapes } as Part);
  }

  // opening view: centred on the subject, not on the whole length of the muscles that reach it
  let focus: Scene["focus"];
  const fids = (plan.focus ?? []).flatMap((n) => resolve(String(n), side)).filter((id) => used.has(id));
  if (fids.length) {
    // where the focus structures meet (a joint line), else all of them (an organ)
    const box = (pad: number) => {
      const lo = [-Infinity, -Infinity, -Infinity], hi = [Infinity, Infinity, Infinity];
      for (const id of fids) { const s = c.byId.get(id)!; for (let a = 0; a < 3; a++) { lo[a] = Math.max(lo[a], s.min[a] - pad); hi[a] = Math.min(hi[a], s.max[a] + pad); } }
      return lo.every((v, a) => v < hi[a]) ? { lo, hi } : null;
    };
    const meet = fids.length > 1 && side !== "both" ? box(40) : null;
    const fmin = meet ? meet.lo : [Infinity, Infinity, Infinity], fmax = meet ? meet.hi : [-Infinity, -Infinity, -Infinity];
    if (!meet) for (const id of fids) { const s = c.byId.get(id)!; for (let a = 0; a < 3; a++) { fmin[a] = Math.min(fmin[a], s.min[a]); fmax[a] = Math.max(fmax[a], s.max[a]); } }
    const fc = [0, 1, 2].map((a) => (fmin[a] + fmax[a]) / 2);
    const half = Math.hypot(fmax[0] - fmin[0], fmax[1] - fmin[1], fmax[2] - fmin[2]) / 2;
    const r = Math.max(half * 1.3 * k, 42);
    if (r < 95) focus = { center: [(fc[0] - center[0]) * k, (fc[2] - center[2]) * k, -(fc[1] - center[1]) * k], radius: r };
  }

  const axis = plan.cut?.axis === "x" || plan.cut?.axis === "y" ? plan.cut.axis : "z";
  const scene: Scene = {
    title: String(plan.title || fallbackTitle).slice(0, 80),
    summary: String(plan.summary ?? "").slice(0, 400),
    flowLabel: "Flow",
    side,
    parts,
    ...(landmarksOf(plan.landmarks, parts).length ? { landmarks: landmarksOf(plan.landmarks, parts) } : {}),
    flows: [],
    credit: BP3D_CREDIT,
    ...(focus ? { focus } : {}),
    ...(conditionsOf(plan.conditions, parts).length ? { conditions: conditionsOf(plan.conditions, parts), conditionLabel: "Diseased" } : {}),
    ...(parts.some((p) => p.shell) ? { cut: { axis, at: 0, side: (plan.cut?.side === -1 ? -1 : 1) as 1 | -1 } } : {}),
  };
  return { scene, missing };
}
