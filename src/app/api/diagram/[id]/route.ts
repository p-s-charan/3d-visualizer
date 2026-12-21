import { hasAnatomyData } from "@/lib/anatomy/bp3d";
import { getEntry, readScene, remove } from "@/lib/anatomy/cache";
import { FIGURE_CSP, figureDocument } from "@/lib/anatomy/document";
import { validateScene } from "@/lib/anatomy/scene";

// GET -> the self-contained figure page (loaded in the sandboxed iframe).
export async function GET(_req: Request, ctx: RouteContext<"/api/diagram/[id]">) {
  const { id } = await ctx.params;
  const [entry, raw] = await Promise.all([getEntry(id), readScene(id)]);
  if (!entry || !raw) return new Response("Not found", { status: 404 });
  let scene = null;
  try {
    scene = validateScene(JSON.parse(raw), entry.title); // re-checked on every read, so a hand-edited file stays safe
  } catch {}
  if (!scene) return new Response("This figure's file is damaged. Regenerate it.", { status: 500 });
  if (scene.parts.some((p) => p.shapes.some((sh) => sh.type === "mesh")) && !hasAnatomyData())
    return new Response("This model uses the real anatomy library, which is not installed. Run: npm run anatomy-data", { status: 503 });
  const html = figureDocument({ scene });
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": FIGURE_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // The URL carries ?v=<createdAt>, so a regenerated figure gets a new URL.
      "cache-control": process.env.NODE_ENV === "production" ? "private, max-age=31536000, immutable" : "no-store",
    },
  });
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/diagram/[id]">) {
  const { id } = await ctx.params;
  await remove(id);
  return Response.json({ ok: true });
}
