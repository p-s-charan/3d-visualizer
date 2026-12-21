import { getOrCreate } from "@/lib/anatomy/service";

export const maxDuration = 300;


// POST { query, force? } -> text/event-stream of status | progress | done | error.
export async function POST(request: Request) {
  let body: { query?: unknown; force?: unknown; replan?: unknown } = {};
  try {
    body = await request.json();
  } catch {}
  const query = typeof body.query === "string" ? body.query.slice(0, 120) : "";
  // replan (development only): rebuild a real-anatomy model from its saved plan, no Gemini call
  const replan = body.replan === true && process.env.NODE_ENV !== "production";
  const force = body.force === true || replan;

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
        const { entry, cached } = await getOrCreate(query, force, (e) => send("progress", e), replan);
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
