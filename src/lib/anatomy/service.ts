import "server-only";
import { type Entry, getEntry, idOf, normalize, save } from "./cache";
import { readText, writeText } from "./store";
import { generate as generateGemini } from "./gemini";
import { generateOpenRouter, openRouterKey } from "./openrouter";
import { catalogText, hasAnatomyData, looksAnatomical, planToScene, type AnatomyPlan } from "./bp3d";
import { anatomySystemPrompt, anatomyUserPrompt, REPAIR_HINT, SYSTEM_PROMPT, userPrompt } from "./prompt";
import { isUsableScene, parseScene, type Scene } from "./scene";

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
