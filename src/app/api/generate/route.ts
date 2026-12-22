import { enrichFacts, getOrCreate } from "@/lib/anatomy/service";

export const maxDuration = 300;

// Online, anyone can open the site: cap how often one visitor can ask for models,
// so a stranger cannot use up the Gemini quota (per server instance, reset hourly).
const LIMIT = 25, WINDOW = 60 * 60 * 1000;
const hits = new Map<string, { n: number; t: number }>();
function allowed(request: Request) {
  if (process.env.NODE_ENV !== "production") return true;
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "anon";
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > WINDOW) { hits.set(ip, { n: 1, t: now }); return true; }
  return ++h.n <= LIMIT;
}


// POST { query, force? } -> text/event-stream of status | progress | done | error.
export async function POST(request: Request) {
  let body: { query?: unknown; force?: unknown; replan?: unknown; facts?: unknown } = {};
  try {
    body = await request.json();
  } catch {}
  const query = typeof body.query === "string" ? body.query.slice(0, 120) : "";
  if (!allowed(request)) {
    const msg = "Too many models asked for from this device in the last hour. Try again later, or open one from the list.";
    return new Response(`event: error\ndata: ${JSON.stringify({ message: msg })}\n\n`, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }
  // replan (development only): rebuild a real-anatomy model from its saved plan, no Gemini call
  const replan = body.replan === true && process.env.NODE_ENV !== "production";
  const force = body.force === true || replan;
  // facts (development only): add exam facts to a saved model
  const facts = body.facts === true && process.env.NODE_ENV !== "production";

  const enc = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const ping = setInterval(() => send("ping", {}), 15000);
      try {
        const { entry, cached } = facts
          ? { entry: await enrichFacts(query, (e) => send("progress", e)), cached: false }
          : await getOrCreate(query, force, (e) => send("progress", e), replan);
        send("done", { entry, cached });
      } catch (e) {
        console.error(`[generate] "${query}" failed:`, (e as Error)?.message ?? e);
        send("error", { message: (e as Error)?.message || "Generation failed." });
      } finally {
        clearInterval(ping);
        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
    cancel() {
      // The client left: keep generating so the result is cached for next time.
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
