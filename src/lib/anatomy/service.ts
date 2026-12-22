import "server-only";
import { type Entry, getEntry, idOf, normalize, save } from "./cache";
import { readText, writeText } from "./store";
import { generate as generateGemini } from "./gemini";
import { generateOpenRouter, openRouterKey } from "./openrouter";
import { catalogText, hasAnatomyData, looksAnatomical, planToScene, type AnatomyPlan } from "./bp3d";
import { anatomySystemPrompt, anatomyUserPrompt, FACTS_SYSTEM, REPAIR_HINT, SYSTEM_PROMPT, userPrompt } from "./prompt";
import { factsOf, isUsableScene, parseScene, validateScene, type Scene } from "./scene";

export type ProgressEvent = { stage: string; chars?: number; attempt?: number; model?: string; parts?: number; flows?: number };
export type Progress = (e: ProgressEvent) => void;

// One generation per subject at a time; later callers share the same promise.
const inflight = new Map<string, { promise: Promise<Entry>; listeners: Set<Progress> }>();

const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export async function getOrCreate(query: string, force: boolean, onProgress: Progress, replan = false): Promise<{ entry: Entry; cached: boolean }> {
  const q = normalize(query);
  if (!q) throw new Error("Type a body part or a machine.");
  const id = idOf(q);
  if (!force) {
    const hit = await getEntry(id);
    if (hit) return { entry: hit, cached: true };
  }
  const running = inflight.get(id);
  if (running) {
    running.listeners.add(onProgress);
    try {
      return { entry: await running.promise, cached: false };
    } finally {
      running.listeners.delete(onProgress);
    }
  }
  const listeners = new Set<Progress>([onProgress]);
  const emit: Progress = (e) => listeners.forEach((l) => l(e));
  const promise = create(id, q, emit, replan);
  inflight.set(id, { promise, listeners });
  try {
    return { entry: await promise, cached: false };
  } finally {
    inflight.delete(id);
  }
}

async function finish(id: string, q: string, fig: Scene, model: string, emit: Progress): Promise<Entry> {
  emit({ stage: "saving", model, parts: fig.parts.length, flows: fig.flows.length });
  const entry: Entry = {
    id,
    query: q,
    title: fig.title.slice(0, 80),
    summary: fig.summary.slice(0, 400),
    parts: fig.parts.length,
    model,
    createdAt: Date.now(),
  };
  await save(entry, JSON.stringify(fig));
  return entry;
}

/**
 * Development: give a model made before cards had exam facts its facts, by
 * asking Gemini for them alone (the parts and landmarks stay as they are).
 */
export async function enrichFacts(query: string, emit: Progress): Promise<Entry> {
  const q = normalize(query);
  const id = idOf(q);
  const planText = await readText(planFile(id));
  const plan = planText ? (JSON.parse(planText) as AnatomyPlan & { model?: string; landmarks?: { name?: string; facts?: unknown }[] }) : null;
  const sceneText = plan ? null : await readText(`${id}.json`);
  const scene = sceneText ? validateScene(JSON.parse(sceneText), titleCase(q)) : null;
  if (!plan && !scene) throw new Error(`no saved model for "${q}"`);
  const parts = plan ? (plan.parts ?? []).map((p) => ({ name: String(p.name), desc: String(p.desc ?? "") })) : scene!.parts.map((p) => ({ name: p.name, desc: p.desc }));
  const lms = (plan ? (plan.landmarks ?? []) : (scene!.landmarks ?? [])).map((l) => ({ name: String((l as { name?: string }).name ?? ""), part: String((l as { part?: string }).part ?? "") }));
  const ask = `Model: ${plan ? (plan as { title?: string }).title ?? q : scene!.title}\n\nParts:\n${parts.map((p) => `- ${p.name}: ${p.desc.slice(0, 160)}`).join("\n")}\n\nLandmarks:\n${lms.map((l) => `- ${l.name} (on ${l.part})`).join("\n") || "(none)"}`;
  emit({ stage: "connecting", attempt: 1, chars: 0 });
  const generate = openRouterKey() ? generateOpenRouter : generateGemini;
  const result = await generate({ system: FACTS_SYSTEM, json: true, turns: [{ role: "user", text: ask }], onModel: (m) => emit({ stage: "connecting", attempt: 1, model: m, chars: 0 }) });
  const got = JSON.parse(result.text.replace(/```(?:json)?/gi, "").trim()) as { parts?: Record<string, unknown>; landmarks?: Record<string, unknown> };
  const find = (m: Record<string, unknown> | undefined, name: string) => {
    if (!m) return undefined;
    const bare = (t: string) => t.toLowerCase().replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
    const k = Object.keys(m).find((x) => x.toLowerCase().trim() === name.toLowerCase().trim()) ?? Object.keys(m).find((x) => bare(x) === bare(name));
    return k ? factsOf(m[k]) : undefined;
  };
  // some answers nest landmarks under parts, or key them "Name (on Part)"
  const lmMap = { ...(got.parts ?? {}), ...(got.landmarks ?? {}) } as Record<string, unknown>;
  for (const k of Object.keys(lmMap)) { const short = k.replace(/\s*\(on [^)]*\)\s*$/i, ""); if (short !== k && !(short in lmMap)) lmMap[short] = lmMap[k]; }
  got.landmarks = lmMap;
  console.log(`[facts] answer keys: parts ${Object.keys(got.parts ?? {}).length}, landmarks ${Object.keys(lmMap).length}`);
  let n = 0;
  if (plan) {
    for (const p of plan.parts ?? []) { const f = find(got.parts, String(p.name)); if (f) { (p as { facts?: unknown }).facts = f; n++; } }
    for (const l of plan.landmarks ?? []) { const f = find(got.landmarks, String(l.name ?? "")); if (f) { l.facts = f; n++; } }
    await writeText(planFile(id), JSON.stringify(plan));
    const built = planToScene(plan, titleCase(q));
    if (!built) throw new Error("the plan no longer builds");
    console.log(`[facts] ${q}: ${n} of ${parts.length + lms.length} filled by ${result.model}`);
    return finish(id, q, built.scene, plan.model ?? result.model, emit);
  }
  const raw = JSON.parse(sceneText!) as { parts: { name: string; facts?: unknown }[]; landmarks?: { name: string; facts?: unknown }[] };
  for (const p of raw.parts) { const f = find(got.parts, p.name); if (f) { p.facts = f; n++; } }
  for (const l of raw.landmarks ?? []) { const f = find(got.landmarks, l.name); if (f) { l.facts = f; n++; } }
  console.log(`[facts] ${q}: ${n} of ${parts.length + lms.length} filled by ${result.model}`);
  return finish(id, q, validateScene(raw, titleCase(q))!, result.model, emit);
}

/** Human anatomy: Gemini picks real structures from BodyParts3D; null when the subject is not anatomy. */
const planFile = (id: string) => `${id}.plan.json`;

async function createAnatomy(id: string, q: string, emit: Progress, replan: boolean): Promise<Entry | null> {
  // development: rebuild the scene from the saved plan without asking Gemini again
  if (replan) {
    try {
      const plan = JSON.parse((await readText(planFile(id))) ?? "null") as AnatomyPlan & { model?: string };
      const built = planToScene(plan, titleCase(q));
      if (built) {
        if (built.missing.length) console.log(`[anatomy] left out: ${built.missing.slice(0, 20).join(", ")}`);
        return finish(id, q, built.scene, plan.model ?? "replan", emit);
      }
    } catch {}
  }
  const generate = openRouterKey() ? generateOpenRouter : generateGemini;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let model = "";
    let last = 0;
    emit({ stage: "connecting", attempt, chars: 0 });
    const result = await generate({
      system: anatomySystemPrompt(catalogText()),
      json: true,
      turns: [{ role: "user", text: anatomyUserPrompt(q) }],
      onModel: (m) => {
        model = m;
        emit({ stage: "connecting", attempt, model: m, chars: 0 });
      },
      onText: (text) => {
        const now = Date.now();
        if (now - last < 150) return;
        last = now;
        const parts = (text.match(/"structures"\s*:/g) ?? []).length;
        emit({ stage: parts ? "parts" : "drawing", attempt, model, chars: text.length, parts });
      },
    });
    emit({ stage: "checking", attempt, model: result.model, chars: result.text.length });
    let plan: AnatomyPlan | null = null;
    try {
      plan = JSON.parse(result.text.replace(/```(?:json)?/gi, "").trim()) as AnatomyPlan;
    } catch {}
    if (plan?.kind === "other") return null;
    const built = plan ? planToScene(plan, titleCase(q)) : null;
    if (built) {
      if (built.missing.length) console.log(`[anatomy] left out: ${built.missing.slice(0, 20).join(", ")}`);
      await writeText(planFile(id), JSON.stringify({ ...plan, model: result.model })).catch(() => {});
      return finish(id, q, built.scene, result.model, emit);
    }
    console.log(`[anatomy] unusable plan from ${result.model} (${result.text.length} chars); retrying`);
  }
  return null;
}

async function create(id: string, q: string, emit: Progress, replan = false): Promise<Entry> {
  if (hasAnatomyData() && looksAnatomical(q)) {
    const real = await createAnatomy(id, q, emit, replan);
    if (real) return real;
  }
  const turns: { role: "user" | "model"; text: string }[] = [{ role: "user", text: userPrompt(q) }];
  let lastText = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    let model = "";
    let last = 0;
    emit({ stage: "connecting", attempt, chars: 0 });
    const generate = openRouterKey() ? generateOpenRouter : generateGemini;
    const result = await generate({
      system: SYSTEM_PROMPT,
      json: true,
      turns,
      onModel: (m) => {
        model = m;
        emit({ stage: "connecting", attempt, model: m, chars: 0 });
      },
      onText: (text) => {
        const now = Date.now();
        if (now - last < 150) return; // throttle
        last = now;
        const parts = (text.match(/"shapes"\s*:/g) ?? []).length;
        const flows = (text.match(/"tone"\s*:/g) ?? []).length;
        emit({ stage: flows ? "flows" : parts ? "parts" : "drawing", attempt, model, chars: text.length, parts, flows });
      },
    });
    lastText = result.text;
    emit({ stage: "checking", attempt, model: result.model, chars: result.text.length });
    const fig = parseScene(result.text, titleCase(q));
    if (fig && isUsableScene(fig)) return finish(id, q, fig, result.model, emit);
    console.log(`[generate] unusable model from ${result.model} (${result.text.length} chars); retrying`);
    turns.push({ role: "model", text: result.text.slice(0, 4000) }, { role: "user", text: REPAIR_HINT });
  }
  throw new Error(
    lastText ? "The 3D model that came back could not be used. Try again or rephrase the subject." : "The model returned nothing.",
  );
}
