import "server-only";

// Minimal Gemini REST client (no SDK): picks a model that is available to the
// key, then streams generateContent so the UI can show progress.

const API = "https://generativelanguage.googleapis.com/v1beta";

export class GeminiError extends Error {
  /** every model answered "busy" or "rate limited": worth waiting and trying again */
  busy = false;
  constructor(message: string, public status = 500) {
    super(message);
  }
}

function apiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === "your-key-here") {
    throw new GeminiError(
      "GEMINI_API_KEY is not set. Add it to .env.local in the project folder and restart the server.",
      503,
    );
  }
  return key;
}

let modelCache: { at: number; models: string[] } | null = null;

type ListedModel = { name: string; supportedGenerationMethods?: string[] };

function versionOf(id: string): number {
  const m = id.match(/gemini-(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

/** Ordered list of models to try: GEMINI_MODEL first, then the newest Flash models the key can use. */
export async function candidateModels(): Promise<string[]> {
  const preferred = process.env.GEMINI_MODEL?.trim();
  if (modelCache && Date.now() - modelCache.at < 6 * 3600_000) {
    return preferred ? [preferred, ...modelCache.models.filter((m) => m !== preferred)] : modelCache.models;
  }
  let models: string[] = [];
  try {
    const res = await fetch(`${API}/models?pageSize=200`, {
      headers: { "x-goog-api-key": apiKey() },
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as { models?: ListedModel[] };
      models = (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name.replace(/^models\//, ""))
        .filter((id) => /^gemini-[\d.]+-(flash|pro)/.test(id))
        .filter((id) => !/(image|tts|audio|live|embedding|thinking-exp|robotics|computer-use|customtools|transcribe)/.test(id));
      // Newest first: plain Flash, then Flash-Lite (a separate pool that is
      // often free when Flash is busy), then Pro (small free quota) as the last backup.
      const rank = (id: string) =>
        (/-flash(?!-lite)/.test(id) ? 0 : /-flash-lite/.test(id) ? 1 : 2) + (/preview|exp/.test(id) ? 0.5 : 0);
      models.sort((a, b) => rank(a) - rank(b) || versionOf(b) - versionOf(a));
    } else if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new GeminiError("Gemini rejected the API key. Check GEMINI_API_KEY in .env.local.", 401);
    }
  } catch (e) {
    if (e instanceof GeminiError) throw e;
  }
  // up to 5 Flash, 2 Flash-Lite and 1 Pro backups, then Google's "latest" aliases
  const pick = (re: RegExp, n: number) => models.filter((m) => re.test(m)).slice(0, n);
  models = [
    ...pick(/-flash(?!-lite)/, 5),
    ...pick(/-flash-lite/, 2),
    ...pick(/-pro/, 1),
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
  ];
  models = [...new Set(models)];
  modelCache = { at: Date.now(), models };
  return preferred ? [preferred, ...modelCache.models.filter((m) => m !== preferred)] : modelCache.models;
}

export type StreamOpts = {
  system: string;
  turns: { role: "user" | "model"; text: string }[];
  onProgress?: (chars: number) => void;
  onText?: (text: string) => void;
  onModel?: (model: string) => void;
  signal?: AbortSignal;
  /** ask for a JSON answer */
  json?: boolean;
};

/** Streams one generation, trying each candidate model on 404/429/5xx. Returns { text, model }. */
// Thinking levels a model has rejected, so later requests skip straight past
// them instead of spending a request (and free-tier quota) on a known 400.
const rejectedLevels = new Map<string, Set<string>>();

// When every model is busy (503) or rate-limited (429), wait and go round again.
const BUSY_WAITS = [6, 15, 30];
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); });
  });

export async function generate(opts: StreamOpts): Promise<{ text: string; model: string }> {
  const models = await candidateModels();
  for (let round = 0; ; round++) {
    try {
      return await generateRound(models, opts);
    } catch (e) {
      const err = e as GeminiError;
      const busy = err instanceof GeminiError && err.busy;
      if (!busy || round >= BUSY_WAITS.length || opts.signal?.aborted) {
        if (busy) throw new GeminiError("Every Gemini model is busy right now (Google's free tier is overloaded). Please try again in a few minutes.", 503);
        throw err;
      }
      const wait = BUSY_WAITS[round];
      log(`all ${models.length} models busy, round ${round + 1}; waiting ${wait}s`);
      opts.onModel?.(`all models busy · retrying in ${wait}s`);
      await sleep(wait * 1000, opts.signal);
    }
  }
}

async function generateRound(models: string[], opts: StreamOpts): Promise<{ text: string; model: string }> {
  let lastErr: GeminiError | null = null;
  let allBusy = true;
  for (const model of models) {
    try {
      opts.onModel?.(model);
      // Least thinking the model accepts: "minimal", else "low", else its default.
      for (const level of ["minimal", "low", null] as const) {
        if (level && rejectedLevels.get(model)?.has(level)) continue;
        try {
          return { text: await streamOnce(model, opts, level), model };
        } catch (e) {
          if (!(e instanceof GeminiError && e.status === 400 && /thinking/i.test(e.message)) || level === null) throw e;
          if (!rejectedLevels.has(model)) rejectedLevels.set(model, new Set());
          rejectedLevels.get(model)!.add(level);
        }
      }
      throw new GeminiError(`No thinking level accepted by ${model}.`, 400);
    } catch (e) {
      const err = e instanceof GeminiError ? e : new GeminiError(String((e as Error)?.message ?? e));
      if (opts.signal?.aborted) throw err;
      lastErr = err;
      if (![404, 429, 500, 502, 503, 504].includes(err.status)) throw err;
      // a model that is missing, or broke mid-answer, is not just busy
      if (![404, 429, 503].includes(err.status)) allBusy = false;
      console.log(`[gemini] falling back from ${model}: ${err.status} ${err.message}`);
    }
  }
  const out = lastErr ?? new GeminiError("No Gemini model was available.");
  out.busy = allBusy && !!lastErr;
  throw out;
}

const log = (...a: unknown[]) => console.log("[gemini]", ...a);
const FIRST_TOKEN_MS = 60_000; // still silent after this: overloaded or thinking, try the next model
const IDLE_MS = 25_000;

async function streamOnce(
  model: string,
  { system, turns, onProgress, onText, signal, json }: StreamOpts,
  thinkingLevel: "minimal" | "low" | null,
): Promise<string> {
  const t0 = Date.now();
  const ac = new AbortController();
  signal?.addEventListener("abort", () => ac.abort());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stalled = "";
  const arm = (ms: number, why: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = why;
      ac.abort();
    }, ms);
  };
  arm(FIRST_TOKEN_MS, `gave no output within ${FIRST_TOKEN_MS / 1000}s`);
  log(`→ ${model} thinking=${thinkingLevel ?? "default"}`);
  let out = "";
  let finish = "";
  let firstAt = 0;
  try {
    const res = await fetch(`${API}/models/${model}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey() },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
        // Minimal thinking: start drawing straight away instead of reasoning for minutes.
        generationConfig: {
          temperature: 0.6,
          maxOutputTokens: 60000,
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        },
      }),
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok || !res.body) {
      const raw = await res.text().catch(() => "");
      log(`← ${model} HTTP ${res.status} ${raw.replace(/\s+/g, " ").slice(0, 400)}`);
      let detail = "";
      try {
        detail = JSON.parse(raw)?.error?.message ?? "";
      } catch {}
      const msg =
        res.status === 429
          ? "Gemini free-tier rate limit reached. Wait a minute and try again."
          : res.status === 503
            ? `${model} is overloaded right now.`
            : `Gemini error ${res.status} on ${model}${detail ? `: ${detail}` : ""}`;
      throw new GeminiError(msg, res.status);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        let chunk;
        try {
          chunk = JSON.parse(line.slice(5));
        } catch {
          continue;
        }
        if (chunk?.error) {
          log(`← ${model} stream error ${JSON.stringify(chunk.error).slice(0, 400)}`);
          throw new GeminiError(`Gemini error on ${model}: ${chunk.error.message ?? "unknown"}`, Number(chunk.error.code) || 502);
        }
        if (chunk?.promptFeedback?.blockReason) {
          throw new GeminiError(`Gemini blocked this request (${chunk.promptFeedback.blockReason}).`, 400);
        }
        const cand = chunk?.candidates?.[0];
        let grew = false;
        for (const p of cand?.content?.parts ?? []) {
          if (p.text && !p.thought) {
            out += p.text;
            grew = true;
          }
        }
        if (cand?.finishReason) finish = cand.finishReason;
        if (grew) {
          if (!firstAt) firstAt = Date.now() - t0;
          arm(IDLE_MS, `stalled for ${IDLE_MS / 1000}s mid-drawing`);
          onProgress?.(out.length);
          onText?.(out);
        }
      }
    }
  } catch (e) {
    if (stalled) {
      log(`× ${model} ${stalled} (output ${out.length} chars)`);
      throw new GeminiError(`${model} ${stalled}.`, 504);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  log(`← ${model} done in ${((Date.now() - t0) / 1000).toFixed(1)}s, first text ${firstAt}ms, ${out.length} chars, finish=${finish || "?"}`);
  if (!out.trim()) {
    throw new GeminiError(`Gemini returned no content${finish ? ` (${finish})` : ""}.`, 502);
  }
  return out;
}
