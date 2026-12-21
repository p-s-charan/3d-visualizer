import "server-only";
import { GeminiError as GenError } from "./gemini";

// OpenRouter backend (OpenAI-compatible chat completions, streamed).
// Used instead of Gemini whenever OPENROUTER_API_KEY is set.
// Raw status, errors and timing are logged to the server terminal (never the key).

const URL = "https://openrouter.ai/api/v1/chat/completions";
// Fast, non-reasoning free models first. qwen3-coder:free is tried first as requested;
// OpenRouter has retired it at times, in which case it 404s in under a second and we move on.
const DEFAULT_MODELS = ["qwen/qwen3-coder:free", "openrouter/free", "google/gemma-4-31b-it:free"];
const FIRST_TOKEN_MS = 30_000; // a model that is still silent after this is thinking or stuck: skip it
const IDLE_MS = 20_000; // no new text for this long mid-stream: give up on the model

export function openRouterKey(): string | null {
  const k = process.env.OPENROUTER_API_KEY?.trim();
  return k ? k : null;
}

function models(): string[] {
  const pinned = process.env.OPENROUTER_MODEL?.trim();
  return pinned ? [pinned, ...DEFAULT_MODELS.filter((m) => m !== pinned)] : DEFAULT_MODELS;
}

const log = (...a: unknown[]) => console.log("[openrouter]", ...a);

export type GenEvents = {
  onModel?: (model: string) => void;
  onText?: (text: string) => void;
};
type Opts = GenEvents & { system: string; turns: { role: "user" | "model"; text: string }[]; json?: boolean };

export async function generateOpenRouter(opts: Opts): Promise<{ text: string; model: string }> {
  let last: GenError | null = null;
  for (const model of models()) {
    try {
      opts.onModel?.(model);
      return { text: await streamOnce(model, opts, 24000), model };
    } catch (e) {
      const err = e instanceof GenError ? e : new GenError(String((e as Error)?.message ?? e));
      last = err;
      if (err.status === 401) throw err;
      // Low balance on a paid model: OpenRouter says how many tokens it can afford.
      const afford = err.status === 402 ? Number(err.message.match(/can only afford (\d+)/)?.[1]) : 0;
      if (afford >= 12000) {
        try {
          return { text: await streamOnce(model, opts, afford - 200), model };
        } catch (e2) {
          last = e2 instanceof GenError ? e2 : last;
        }
      }
      log(`falling back from ${model}: ${err.status} ${err.message}`);
    }
  }
  throw last ?? new GenError("No OpenRouter model was available.");
}

async function streamOnce(model: string, { system, turns, onText, json }: Opts, maxTokens: number): Promise<string> {
  const key = openRouterKey();
  if (!key) throw new GenError("OPENROUTER_API_KEY is not set.", 503);
  const t0 = Date.now();
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stalled = "";
  const arm = (ms: number, why: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = why;
      ac.abort();
    }, ms);
  };
  arm(FIRST_TOKEN_MS, `no output within ${FIRST_TOKEN_MS / 1000}s`);
  log(`→ ${model} max_tokens=${maxTokens}`);

  let out = "";
  let reasoning = 0;
  let finish = "";
  let firstAt = 0;
  try {
    const res = await fetch(URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "x-title": "Anatomy cutaways",
      },
      body: JSON.stringify({
        model,
        stream: true,
        temperature: 0.5,
        max_tokens: maxTokens,
        reasoning: { effort: "none", exclude: true },
        ...(json ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: system },
          ...turns.map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.text })),
        ],
      }),
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok || !res.body) {
      const raw = await res.text().catch(() => "");
      log(`← ${model} HTTP ${res.status} ${raw.slice(0, 600)}`);
      let detail = "";
      try {
        detail = JSON.parse(raw)?.error?.message ?? "";
      } catch {}
      const msg =
        res.status === 401
          ? "OpenRouter rejected the API key. Check OPENROUTER_API_KEY in .env.local."
          : res.status === 402
            ? `OpenRouter needs more credits for ${model}: ${detail}`
            : res.status === 429
              ? `${model} is rate-limited right now. Wait a minute and try again.`
              : `OpenRouter error ${res.status} on ${model}${detail ? `: ${detail}` : ""}`;
      throw new GenError(msg, res.status);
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
        if (!line.startsWith("data:")) continue; // ": OPENROUTER PROCESSING" keep-alives
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        if (chunk?.error) {
          log(`← ${model} stream error ${JSON.stringify(chunk.error).slice(0, 600)}`);
          throw new GenError(`OpenRouter error on ${model}: ${chunk.error.message ?? "unknown"}`, Number(chunk.error.code) || 502);
        }
        const choice = chunk?.choices?.[0];
        const delta = choice?.delta ?? {};
        if (typeof delta.reasoning === "string") reasoning += delta.reasoning.length;
        if (choice?.finish_reason) finish = choice.finish_reason;
        if (typeof delta.content === "string" && delta.content) {
          if (!firstAt) firstAt = Date.now() - t0;
          out += delta.content;
          arm(IDLE_MS, `stalled for ${IDLE_MS / 1000}s mid-drawing`);
          onText?.(out);
        }
      }
    }
  } catch (e) {
    if (stalled) {
      log(`× ${model} ${stalled} (reasoning chars ${reasoning}, output ${out.length})`);
      throw new GenError(`${model} ${stalled}.`, 504);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  log(`← ${model} done in ${((Date.now() - t0) / 1000).toFixed(1)}s, first text ${firstAt}ms, ${out.length} chars, reasoning ${reasoning}, finish=${finish || "?"}`);
  if (!out.trim()) throw new GenError(`OpenRouter returned no content from ${model}.`, 502);
  return out;
}
