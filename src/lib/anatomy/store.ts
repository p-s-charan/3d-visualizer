import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";

// Where generated models are kept.
// - Online (Vercel): Vercel Blob, private, so models survive restarts and every
//   server instance sees the same ones. Used when the Blob store is connected
//   (BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID with Vercel's own sign-in).
// - On a computer: plain files in .cache/models.

const DIR = path.join(process.cwd(), ".cache", "models");
const PREFIX = "models/";

export const online = !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

const safe = (name: string) => {
  if (!/^[a-z0-9._-]{1,64}$/i.test(name) || name.includes("..")) throw new Error(`bad store name: ${name}`);
  return name;
};

export async function readText(name: string): Promise<string | null> {
  safe(name);
  if (online) {
    const { get } = await import("@vercel/blob");
    try {
      const r = await get(PREFIX + name, { access: "private", useCache: false });
      if (!r || r.statusCode !== 200) return null;
      return await new Response(r.stream).text();
    } catch {
      return null;
    }
  }
  try {
    return await fs.readFile(path.join(DIR, name), "utf8");
  } catch {
    return null;
  }
}

export async function writeText(name: string, text: string): Promise<void> {
  safe(name);
  if (online) {
    const { put } = await import("@vercel/blob");
    await put(PREFIX + name, text, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });
    return;
  }
  await fs.mkdir(DIR, { recursive: true });
  await fs.writeFile(path.join(DIR, name), text, "utf8");
}

export async function removeText(name: string): Promise<void> {
  safe(name);
  if (online) {
    const { del } = await import("@vercel/blob");
    await del(PREFIX + name).catch(() => {});
    return;
  }
  await fs.rm(path.join(DIR, name), { force: true });
}
