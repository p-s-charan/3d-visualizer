import "server-only";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { online, readText, removeText, writeText } from "./store";

// Model cache: <id>.json (a 3D scene) plus index.json with metadata, kept by
// ./store (files on a computer, Vercel Blob online). Repeated searches (same
// words, any case/spacing) load instantly.
// Quick-start figures ship with the app (seeds3d) and are served from there
// whenever the store has no copy of their own.
const SEEDS = path.join(process.cwd(), "src", "lib", "anatomy", "seeds3d");

export type Entry = {
  id: string;
  query: string;
  title: string;
  summary: string;
  parts: number;
  model: string;
  createdAt: number;
};

export function normalize(q: string): string {
  return q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(the|a|an)\s+/, "")
    .slice(0, 80);
}

export function idOf(q: string): string {
  return createHash("sha1").update(normalize(q)).digest("hex").slice(0, 16);
}

const ID = /^[a-f0-9]{16}$/;

let index: Record<string, Entry> | null = null;
let loadedAt = 0;
let writing: Promise<void> = Promise.resolve();
let seeds: Entry[] | null = null;

async function seedList(): Promise<Entry[]> {
  if (seeds) return seeds;
  try {
    seeds = JSON.parse(await fs.readFile(path.join(SEEDS, "index.json"), "utf8")) as Entry[];
  } catch {
    seeds = [];
  }
  return seeds;
}

async function load(): Promise<Record<string, Entry>> {
  // Online, other server instances may have added models: re-read now and then.
  if (index && (!online || Date.now() - loadedAt < 15_000)) return index;
  let idx: Record<string, Entry> = {};
  try {
    idx = JSON.parse((await readText("index.json")) ?? "{}");
  } catch {}
  for (const e of await seedList()) if (!idx[e.id]) idx[e.id] = e;
  index = idx;
  loadedAt = Date.now();
  return idx;
}

async function writeIndex(idx: Record<string, Entry>) {
  const seedIds = new Set((await seedList()).map((e) => e.id));
  // seeds are added back on every load, so only models made here are stored
  const own = Object.fromEntries(Object.entries(idx).filter(([id, e]) => !seedIds.has(id) || e.createdAt !== (seeds ?? []).find((s) => s.id === id)?.createdAt));
  writing = writing.then(() => writeText("index.json", JSON.stringify(own, null, 2)));
  await writing;
}

export async function readScene(id: string): Promise<string | null> {
  if (!ID.test(id)) return null;
  const own = await readText(`${id}.json`);
  if (own) return own;
  if (!(await seedList()).some((e) => e.id === id)) return null;
  try {
    return await fs.readFile(path.join(SEEDS, `${id}.json`), "utf8");
  } catch {
    return null;
  }
}

export async function getEntry(id: string): Promise<Entry | null> {
  if (!ID.test(id)) return null;
  const idx = await load();
  const e = idx[id];
  if (!e) return null;
  return (await readScene(id)) ? e : null;
}

export async function save(entry: Entry, sceneJson: string): Promise<void> {
  await writeText(`${entry.id}.json`, sceneJson);
  const idx = await load();
  idx[entry.id] = entry;
  await writeIndex(idx);
}

export async function list(): Promise<Entry[]> {
  const idx = await load();
  return Object.values(idx).sort((a, b) => b.createdAt - a.createdAt);
}

export async function remove(id: string): Promise<void> {
  if (!ID.test(id)) return;
  const idx = await load();
  delete idx[id];
  await removeText(`${id}.json`);
  // a quick-start figure goes back to its shipped version
  const seed = (await seedList()).find((e) => e.id === id);
  if (seed) idx[id] = seed;
  await writeIndex(idx);
}
