// Copies the quick-start models from the local cache into src/lib/anatomy/seeds3d
// so they ship with the app and open instantly on a fresh install.
// Usage: node scripts/save-seeds.mjs "human heart" "turbofan jet engine" ...
import { promises as fs } from "node:fs";
import path from "node:path";

const DIR = path.join(".cache", "models");
const OUT = path.join("src", "lib", "anatomy", "seeds3d");
const index = JSON.parse(await fs.readFile(path.join(DIR, "index.json"), "utf8"));
const wanted = process.argv.slice(2);
if (!wanted.length) throw new Error('name the models to ship, e.g. node scripts/save-seeds.mjs "human heart" "knee joint"');
const seeds = [];
for (const q of wanted) {
  const e = Object.values(index).find((x) => x.query === q);
  if (!e) throw new Error(`not in the cache: ${q}`);
  await fs.copyFile(path.join(DIR, `${e.id}.json`), path.join(OUT, `${e.id}.json`));
  seeds.push(e);
  console.log(`${e.id}  ${q}  ${e.parts} parts  ${e.model}`);
}
for (const f of await fs.readdir(OUT)) {
  if (f !== "index.json" && !seeds.some((e) => `${e.id}.json` === f)) await fs.rm(path.join(OUT, f));
}
await fs.writeFile(path.join(OUT, "index.json"), JSON.stringify(seeds, null, 2) + "\n");
