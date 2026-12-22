// BodyParts3D has one mesh for the wall of both ventricles (FJ2428). Split it
// into a left and a right ventricular wall, so the heart shows all four
// chambers: each triangle goes to the ventricle whose cavity is nearer.
// Run after scripts/bp3d.mjs (safe to run again).
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const dir = path.join(process.cwd(), "data", "bp3d");
const catPath = path.join(dir, "catalog.json");
const cat = JSON.parse(await readFile(catPath, "utf8"));
const WALL = "FJ2428", CAV = { left: "FJ2422", right: "FJ2423" };

async function load(id) {
  const b = await readFile(path.join(dir, "mesh", `${id}.bin`));
  const n = b.readUInt32LE(4), tris = b.readUInt32LE(8);
  const min = [0, 1, 2].map((a) => b.readFloatLE(12 + a * 4)), max = [0, 1, 2].map((a) => b.readFloatLE(24 + a * 4));
  const v = new Float32Array(n * 3);
  let o = 36;
  for (let i = 0; i < n * 3; i++, o += 2) v[i] = min[i % 3] + (b.readUInt16LE(o) / 65535) * (max[i % 3] - min[i % 3]);
  const big = n > 65535;
  const idx = new Uint32Array(tris * 3);
  for (let i = 0; i < tris * 3; i++) { idx[i] = big ? b.readUInt32LE(o) : b.readUInt16LE(o); o += big ? 4 : 2; }
  return { v, idx };
}
function encode(v, idx) {
  const n = v.length / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], v[i * 3 + a]); max[a] = Math.max(max[a], v[i * 3 + a]); }
  const big = n > 65535;
  const buf = Buffer.alloc(36 + n * 6 + idx.length * (big ? 4 : 2));
  buf.write("BP3D", 0, "latin1");
  buf.writeUInt32LE(n, 4);
  buf.writeUInt32LE(idx.length / 3, 8);
  for (let a = 0; a < 3; a++) { buf.writeFloatLE(min[a], 12 + a * 4); buf.writeFloatLE(max[a], 24 + a * 4); }
  let o = 36;
  for (let i = 0; i < n; i++)
    for (let a = 0; a < 3; a++, o += 2) {
      const span = max[a] - min[a] || 1;
      buf.writeUInt16LE(Math.round(((v[i * 3 + a] - min[a]) / span) * 65535), o);
    }
  for (const k of idx) { if (big) { buf.writeUInt32LE(k, o); o += 4; } else { buf.writeUInt16LE(k, o); o += 2; } }
  return { buf, min, max, n };
}

const wall = await load(WALL);
const cav = { left: (await load(CAV.left)).v, right: (await load(CAV.right)).v };
const near = (pts, x, y, z) => {
  let best = Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const d = (pts[i] - x) ** 2 + (pts[i + 1] - y) ** 2 + (pts[i + 2] - z) ** 2;
    if (d < best) best = d;
  }
  return best;
};
const out = { left: [], right: [] };
for (let t = 0; t < wall.idx.length; t += 3) {
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < 3; k++) { const i = wall.idx[t + k] * 3; x += wall.v[i]; y += wall.v[i + 1]; z += wall.v[i + 2]; }
  x /= 3; y /= 3; z /= 3;
  out[near(cav.left, x, y, z) <= near(cav.right, x, y, z) ? "left" : "right"].push(wall.idx[t], wall.idx[t + 1], wall.idx[t + 2]);
}
cat.structures = cat.structures.filter((s) => !s.id.startsWith(WALL + "-"));
for (const side of ["left", "right"]) {
  // keep only the vertices this half uses
  const map = new Map(), v = [], idx = [];
  for (const i of out[side]) {
    if (!map.has(i)) { map.set(i, v.length / 3); v.push(wall.v[i * 3], wall.v[i * 3 + 1], wall.v[i * 3 + 2]); }
    idx.push(map.get(i));
  }
  const id = `${WALL}-${side[0].toUpperCase()}`;
  const e = encode(v, idx);
  await writeFile(path.join(dir, "mesh", `${id}.bin`), e.buf);
  cat.structures.push({
    id, fma: "", name: `Wall of ${side} ventricle`, key: "wall of ventricle", side, cls: "muscle",
    min: e.min.map((x) => +x.toFixed(1)), max: e.max.map((x) => +x.toFixed(1)), verts: e.n,
  });
  console.log(id, idx.length / 3, "triangles");
}
// the halves replace the whole wall everywhere ("heart", "ventricle" groups)
cat.structures = cat.structures.filter((s) => s.id !== WALL);
for (const g of cat.compounds) if (g.ids.includes(WALL)) g.ids = g.ids.flatMap((id) => (id === WALL ? [`${WALL}-L`, `${WALL}-R`] : [id]));
// the old sided "wall of ventricle" groups were really papillary muscles and leaflets
cat.compounds = cat.compounds.filter((g) => !(g.key === "wall of ventricle" && g.side));
cat.structures.sort((a, b) => a.key.localeCompare(b.key));
await writeFile(catPath, JSON.stringify(cat));
