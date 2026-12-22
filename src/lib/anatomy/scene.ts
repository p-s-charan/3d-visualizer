// The 3D scene format the model writes and the viewer renders.
// Kept free of server or browser imports: the server validates with it and
// the viewer bundle (src/viewer3d) imports its types.

export type Vec3 = [number, number, number];

type Placement = {
  /** translation */
  pos?: Vec3;
  /** rotation in degrees, XYZ order */
  rot?: Vec3;
  scale?: Vec3;
};

export type Shape = Placement &
  (
    | { type: "ellipsoid"; r: Vec3; noise?: number; folds?: number; foldFreq?: number }
    | { type: "muscle"; origin: Vec3[]; insertion: Vec3[]; belly: number; count?: number; bulge?: Vec3; tendon?: number }
    | { type: "tree"; path: Vec3[]; r: number | number[]; levels?: number; branches?: number; spread?: number; length?: number; seed?: number; bias?: Vec3 }
    | { type: "band"; path: Vec3[]; width: number; thickness: number; strands?: number; normal?: Vec3 }
    | { type: "tube"; path: Vec3[]; r: number | number[]; closed?: boolean }
    | { type: "lathe"; profile: [number, number][]; arc?: number }
    | { type: "extrude"; outline: [number, number][]; depth: number; bevel?: number }
    | { type: "box"; size: Vec3; round?: number }
    | { type: "cylinder"; r: number; r2?: number; h: number; open?: boolean }
    | { type: "torus"; r: number; tube: number; arc?: number }
    | { type: "array"; count: number; axis?: "x" | "y" | "z"; of: Shape }
    /** a real anatomical mesh from BodyParts3D, by file id (e.g. FJ3659) */
    | { type: "mesh"; ref: string }
  );

export type Part = {
  id: string;
  name: string;
  desc: string;
  material: string;
  color?: string;
  /** Outer layer: cut open by the cutaway so the inside shows. */
  shell?: boolean;
  anchor?: Vec3;
  /** label colour: red arteries, blue veins, amber valves/muscle, neutral walls and the rest */
  category?: PartCategory;
  /** "surface" labels show with the cutaway closed, "internal" ones with it open */
  depth?: PartDepth;
  /** "basic" parts are labelled in Basic mode; "advanced" ones only in Detailed */
  level?: PartLevel;
  /** the region or functional group it belongs to, for the filter pills ("Cortex & Lobes", "Valves") */
  region?: string;
  /** high-yield exam facts shown on its card (origin, insertion, nerve, action, course, supply, clinical pearl) */
  facts?: Facts;
  shapes: Shape[];
};
export const PART_CATEGORIES = ["artery", "vein", "valve_muscle", "chamber"] as const;
export type PartCategory = (typeof PART_CATEGORIES)[number];
export type PartDepth = "surface" | "internal" | "both";
export type PartLevel = "basic" | "advanced";
/** the optional study tags of a part, checked */
export const FACT_KEYS = ["origin", "insertion", "nerve", "action", "course", "branches", "supplies", "articulations", "attachments", "passes", "clinical"] as const;
export type Facts = Partial<Record<(typeof FACT_KEYS)[number], string>>;
/** Keep the known fact fields, as short plain strings. */
export function factsOf(v: unknown): Facts | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const alias: Record<string, string> = { innervation: "nerve", nerve_supply: "nerve", supply: "supplies", territory: "supplies", function: "action", clinical_pearl: "clinical", clinical_correlation: "clinical", passing: "passes", articulates: "articulations" };
  const out: Facts = {};
  for (const [k0, val] of Object.entries(o)) {
    const k = (alias[k0.toLowerCase()] ?? k0.toLowerCase()) as (typeof FACT_KEYS)[number];
    if (!(FACT_KEYS as readonly string[]).includes(k) || typeof val !== "string") continue;
    const t = val.replace(/\s+/g, " ").trim().slice(0, 320);
    if (t && !/^(n\/a|none|-|not applicable)\.?$/i.test(t)) out[k] = t;
  }
  return Object.keys(out).length ? out : undefined;
}
export function studyTags(o: Record<string, unknown>): Pick<Part, "category" | "depth" | "level" | "facts" | "region"> {
  const region = typeof o.region === "string" ? o.region.replace(/\s+/g, " ").trim().slice(0, 32) : "";
  const cat = String(o.category ?? "").toLowerCase();
  const depth = String(o.depth ?? "").toLowerCase();
  const level = String(o.level ?? o.complexity ?? "").toLowerCase();
  return {
    ...((PART_CATEGORIES as readonly string[]).includes(cat) ? { category: cat as PartCategory } : {}),
    ...(depth === "surface" || depth === "internal" || depth === "both" ? { depth } : depth === "external" ? { depth: "surface" as const } : {}),
    ...(level === "basic" || level === "advanced" ? { level } : level === "detailed" ? { level: "advanced" as const } : {}),
    ...(factsOf(o.facts) ? { facts: factsOf(o.facts) } : {}),
    ...(region ? { region } : {}),
  };
}

export type Flow = { tone: "red" | "blue" | "green" | "amber" | "cyan" | "yellow"; speed?: number; r?: number; path: Vec3[] };

/** How a disease or fault changes one part. */
export const EFFECT_KINDS = ["tear", "thin", "swell", "shrink", "spots", "tint", "remove", "narrow"] as const;
export type Effect = {
  part: string;
  kind: (typeof EFFECT_KINDS)[number];
  /** what the student should notice on this part */
  note: string;
  /** strength 0..1 (how torn, thinned or swollen) */
  amount?: number;
  /** colour of the diseased tissue (tint, spots) */
  color?: string;
};
export type Condition = {
  name: string;
  /** short: what it is and who gets it */
  summary: string;
  /** signs, tests, imaging, treatment */
  clinical?: string;
  effects: Effect[];
};

export type Scene = {
  title: string;
  summary: string;
  flowLabel: string;
  /** Cutaway plane: everything marked shell is removed on the positive side. */
  cut?: { axis: "x" | "y" | "z"; at: number; side?: 1 | -1 };
  /** Rotation in degrees applied to the finished model (e.g. lay an engine built along y on its side). */
  turn?: Vec3;
  parts: Part[];
  flows: Flow[];
  /** data credit shown in the figure (real anatomy meshes) */
  credit?: string;
  /** what the opening view centres on and frames, when that is less than the whole model */
  focus?: { center: Vec3; radius: number };
  /** diseased states (or, for machines, faults) to compare with the healthy model */
  conditions?: Condition[];
  /** the word for them: "Diseased" for anatomy, "Faulty" for machines */
  conditionLabel?: string;
  /** which side of the body a one-sided region is (sets which way "medial" points) */
  side?: "left" | "right" | "both";
  /** named points on parts, as a textbook figure labels them (medial epicondyle, apex of heart) */
  landmarks?: Landmark[];
};
/**
 * A landmark is placed on its part's own surface from words: a slab along the
 * body ("proximal", "upper", "middle", "lower", "distal"), the direction to go
 * furthest in ("medial", "lateral", "anterior", "posterior", "superior",
 * "inferior", "left", "right") and "center" to stay near the midline of the part.
 */
export type Landmark = { part: string; name: string; desc: string; at: string; level?: PartLevel; facts?: Facts; region?: string };
export function landmarksOf(v: unknown, parts: Part[]): Landmark[] {
  const out: Landmark[] = [];
  for (const raw of Array.isArray(v) ? v.slice(0, 80) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const k = str(o.part, 60).toLowerCase().trim();
    const part = parts.find((p) => p.id === slug(k) || p.name.toLowerCase() === k)?.id;
    const name = str(o.name, 60);
    const at = str(o.at, 80).toLowerCase().replace(/[^a-z0-9% ,-]/g, " ").replace(/\s+/g, " ").trim();
    if (!part || !name || !at) continue;
    const level = String(o.level ?? "").toLowerCase();
    const facts = factsOf(o.facts);
    const region = str(o.region, 32);
    out.push({ part, name, desc: str(o.desc, 400), at, ...(level === "basic" || level === "advanced" ? { level } : {}), ...(facts ? { facts } : {}), ...(region ? { region } : {}) });
  }
  return out;
}

export const MATERIAL_NAMES = [
  // anatomy
  "muscle", "tendon", "ligament", "bone", "marrow", "cartilage", "artery", "vein", "capillary", "nerve",
  "organ", "liver", "lung", "brain", "white-matter", "fat", "skin", "mucosa", "membrane", "gland", "kidney",
  "fluid", "lens", "enamel",
  // machines
  "steel", "dark-steel", "titanium", "aluminium", "brass", "copper", "carbon", "rubber", "plastic", "paint-red",
  "paint-blue", "paint-yellow", "hot", "glass", "ceramic",
] as const;

const TONES = ["red", "blue", "green", "amber", "cyan", "yellow"] as const;
const LIMIT = 400; // coordinates are clamped to ±LIMIT

const num = (v: unknown, d = 0, lo = -LIMIT, hi = LIMIT): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const str = (v: unknown, max: number, d = ""): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : d);
function vec(v: unknown, d?: Vec3, lo = -LIMIT, hi = LIMIT): Vec3 | undefined {
  if (!Array.isArray(v) || v.length < 3) return d;
  return [num(v[0], 0, lo, hi), num(v[1], 0, lo, hi), num(v[2], 0, lo, hi)];
}
function path3(v: unknown, max = 80): Vec3[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, max).map((p) => vec(p)).filter((p): p is Vec3 => !!p);
}
function path2(v: unknown, max = 80): [number, number][] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, max)
    .filter((p) => Array.isArray(p) && p.length >= 2)
    .map((p) => [num(p[0]), num(p[1])] as [number, number]);
}

function placement(o: Record<string, unknown>): Placement {
  const out: Placement = {};
  const pos = vec(o.pos);
  if (pos) out.pos = pos;
  const rot = vec(o.rot, undefined, -720, 720);
  if (rot) out.rot = rot;
  const scale = vec(o.scale, undefined, 0.01, 50);
  if (scale) out.scale = scale;
  return out;
}

function shape(v: unknown, depth = 0): Shape | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const p = placement(o);
  switch (o.type) {
    case "ellipsoid": {
      const r = vec(o.r, undefined, 0.05, LIMIT) ?? (typeof o.r === "number" ? ([o.r, o.r, o.r].map((x) => num(x, 1, 0.05)) as Vec3) : undefined);
      return r
        ? { type: "ellipsoid", r, noise: num(o.noise, 0, 0, 0.4), folds: num(o.folds, 0, 0, 0.3), foldFreq: num(o.foldFreq, 6, 1, 24), ...p }
        : null;
    }
    case "muscle": {
      const origin = path3(o.origin, 2), insertion = path3(o.insertion, 2);
      if (!origin.length || !insertion.length) return null;
      return {
        type: "muscle", origin, insertion, belly: num(o.belly, 5, 0.2, 120), count: Math.round(num(o.count, 8, 2, 24)),
        ...(vec(o.bulge) ? { bulge: vec(o.bulge) } : {}), tendon: num(o.tendon, 0.15, 0, 0.45), ...p,
      };
    }
    case "tree": {
      const path = path3(o.path, 24);
      if (path.length < 2) return null;
      const r = Array.isArray(o.r) ? o.r.slice(0, 24).map((x) => num(x, 1, 0.02, 120)) : num(o.r, 1, 0.02, 120);
      return {
        type: "tree", path, r, levels: Math.round(num(o.levels, 2, 0, 3)), branches: Math.round(num(o.branches, 4, 1, 10)),
        spread: num(o.spread, 45, 5, 120), length: num(o.length, 0.45, 0.1, 1.2), seed: Math.round(num(o.seed, 1, 0, 9999)),
        ...(vec(o.bias, undefined, -1, 1) ? { bias: vec(o.bias, undefined, -1, 1) } : {}), ...p,
      };
    }
    case "band": {
      const path = path3(o.path, 24);
      if (path.length < 2) return null;
      return {
        type: "band", path, width: num(o.width, 6, 0.1, 200), thickness: num(o.thickness, 1.5, 0.05, 60),
        strands: Math.round(num(o.strands, 5, 1, 16)), ...(vec(o.normal, undefined, -1, 1) ? { normal: vec(o.normal, undefined, -1, 1) } : {}), ...p,
      };
    }
    case "tube": {
      const path = path3(o.path);
      if (path.length < 2) return null;
      const r = Array.isArray(o.r) ? o.r.slice(0, 80).map((x) => num(x, 1, 0.02, 120)) : num(o.r, 1, 0.02, 120);
      return { type: "tube", path, r, closed: o.closed === true, ...p };
    }
    case "lathe": {
      const profile = path2(o.profile).map(([r, y]) => [Math.max(0, r), y] as [number, number]);
      return profile.length >= 2 ? { type: "lathe", profile, arc: num(o.arc, 360, 1, 360), ...p } : null;
    }
    case "extrude": {
      const outline = path2(o.outline);
      return outline.length >= 3
        ? { type: "extrude", outline, depth: num(o.depth, 4, 0.05, LIMIT), bevel: num(o.bevel, 0, 0, 60), ...p }
        : null;
    }
    case "box": {
      const size = vec(o.size, undefined, 0.05, LIMIT * 2);
      return size ? { type: "box", size, round: num(o.round, 0, 0, 60), ...p } : null;
    }
    case "cylinder":
      return { type: "cylinder", r: num(o.r, 5, 0, LIMIT), r2: o.r2 === undefined ? undefined : num(o.r2, 5, 0, LIMIT), h: num(o.h, 10, 0.05, LIMIT * 2), open: o.open === true, ...p };
    case "torus":
      return { type: "torus", r: num(o.r, 10, 0.05, LIMIT), tube: num(o.tube, 2, 0.02, LIMIT), arc: num(o.arc, 360, 1, 360), ...p };
    case "mesh": {
      if (typeof o.ref !== "string" || !/^FJ\d{1,6}(-[LR])?$/.test(o.ref)) return null;
      // real meshes are in millimetres: their offset into the ±100 box can be large
      const pos = vec(o.pos, undefined, -5000, 5000);
      return { type: "mesh", ref: o.ref, ...p, ...(pos ? { pos } : {}) };
    }
    case "array": {
      if (depth > 1) return null;
      const of = shape(o.of, depth + 1);
      const axis = o.axis === "x" || o.axis === "z" ? o.axis : "y";
      return of ? { type: "array", count: Math.round(num(o.count, 6, 1, 64)), axis, of, ...p } : null;
    }
  }
  return null;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function focusOf(v: unknown): Scene["focus"] {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const center = vec(o.center);
  return center ? { center, radius: num(o.radius, 50, 5, 200) } : undefined;
}

export function conditionsOf(v: unknown, parts: Part[]): Condition[] {
  const find = (ref: string) => {
    const k = ref.toLowerCase().trim();
    return parts.find((p) => p.id === slug(k) || p.name.toLowerCase() === k)?.id;
  };
  const out: Condition[] = [];
  for (const raw of Array.isArray(v) ? v.slice(0, 6) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const name = str(o.name, 60);
    if (!name) continue;
    const effects: Effect[] = [];
    for (const e of Array.isArray(o.effects) ? o.effects.slice(0, 12) : []) {
      if (!e || typeof e !== "object") continue;
      const x = e as Record<string, unknown>;
      const part = find(str(x.part, 60));
      const kind = (EFFECT_KINDS as readonly string[]).includes(x.kind as string) ? (x.kind as Effect["kind"]) : null;
      if (!part || !kind) continue;
      const color = typeof x.color === "string" && /^#[0-9a-f]{6}$/i.test(x.color) ? x.color : undefined;
      effects.push({ part, kind, note: str(x.note, 200), amount: num(x.amount, 0.6, 0, 1), ...(color ? { color } : {}) });
    }
    if (!effects.length) continue;
    out.push({ name, summary: str(o.summary, 400), ...(str(o.clinical, 500) ? { clinical: str(o.clinical, 500) } : {}), effects });
  }
  return out;
}

export function validateScene(data: unknown, fallbackTitle: string): Scene | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const seen = new Set<string>();
  const parts: Part[] = [];
  let shapeCount = 0;
  for (const raw of Array.isArray(d.parts) ? d.parts.slice(0, 40) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const name = str(o.name, 60);
    if (!name) continue;
    let id = slug(str(o.id, 40) || name) || `part-${parts.length + 1}`;
    while (seen.has(id)) id += "-2";
    const shapes = (Array.isArray(o.shapes) ? o.shapes.slice(0, 80) : [])
      .map((s) => shape(s))
      .filter((s): s is Shape => !!s);
    if (!shapes.length || shapeCount + shapes.length > 1200) continue;
    shapeCount += shapes.length;
    seen.add(id);
    const material = str(o.material, 24).toLowerCase();
    const color = typeof o.color === "string" && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : undefined;
    parts.push({
      id,
      name,
      desc: str(o.desc, 600),
      material: (MATERIAL_NAMES as readonly string[]).includes(material) ? material : "organ",
      ...(color ? { color } : {}),
      ...(o.shell === true ? { shell: true } : {}),
      ...(vec(o.anchor) ? { anchor: vec(o.anchor) } : {}),
      ...studyTags(o),
      shapes,
    });
  }
  const flows: Flow[] = [];
  for (const raw of Array.isArray(d.flows) ? d.flows.slice(0, 24) : []) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const path = path3(o.path, 64);
    if (path.length < 2) continue;
    const tone = (TONES as readonly string[]).includes(o.tone as string) ? (o.tone as Flow["tone"]) : "cyan";
    flows.push({ tone, speed: num(o.speed, 1, 0.2, 3), r: num(o.r, 0, 0, 20) || undefined, path });
  }
  const c = d.cut as Record<string, unknown> | undefined;
  const cut =
    c && typeof c === "object" && (c.axis === "x" || c.axis === "y" || c.axis === "z")
      ? { axis: c.axis as "x" | "y" | "z", at: num(c.at, 0), side: (c.side === -1 ? -1 : 1) as 1 | -1 }
      : undefined;
  return {
    title: str(d.title, 80) || fallbackTitle,
    summary: str(d.summary, 400),
    flowLabel: str(d.flowLabel ?? d.flow, 40) || "Flow",
    ...(cut ? { cut } : {}),
    ...(vec(d.turn, undefined, -360, 360) ? { turn: vec(d.turn, undefined, -360, 360) } : {}),
    parts,
    flows,
    ...(str(d.credit, 120) ? { credit: str(d.credit, 120) } : {}),
    ...(focusOf(d.focus) ? { focus: focusOf(d.focus) } : {}),
    ...(conditionsOf(d.conditions, parts).length ? { conditions: conditionsOf(d.conditions, parts) } : {}),
    ...(str(d.conditionLabel, 20) ? { conditionLabel: str(d.conditionLabel, 20) } : {}),
    ...(d.side === "left" || d.side === "right" || d.side === "both" ? { side: d.side } : {}),
    ...(landmarksOf(d.landmarks, parts).length ? { landmarks: landmarksOf(d.landmarks, parts) } : {}),
  };
}

/** Parses the model's answer, repairing JSON that was cut off mid-way. */
export function parseScene(raw: string, fallbackTitle: string): Scene | null {
  let text = raw.replace(/```(?:json)?/gi, "").trim();
  const start = text.indexOf("{");
  if (start < 0) return null;
  text = text.slice(start);
  try {
    return validateScene(JSON.parse(text), fallbackTitle);
  } catch {}
  // Truncated: cut back to the last complete value and close what is open.
  for (let end = text.length; end > 0; ) {
    end = text.lastIndexOf("}", end - 1);
    if (end < 0) break;
    const head = text.slice(0, end + 1);
    const closed = closeJson(head);
    if (!closed) continue;
    try {
      return validateScene(JSON.parse(closed), fallbackTitle);
    } catch {}
  }
  return null;
}

function closeJson(s: string): string | null {
  const stack: string[] = [];
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) return null;
    }
  }
  if (inStr) return null;
  return s.replace(/,\s*$/, "") + stack.reverse().join("");
}

export function isUsableScene(s: Scene | null): s is Scene {
  return !!s && s.parts.length >= 4;
}
