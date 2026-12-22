// Prepares the BodyParts3D anatomy data (real meshes built from a full-body
// MRI scan) for the app:
//   1. downloads the official archive and parts lists if they are missing,
//   2. unpacks the OBJ meshes,
//   3. writes data/bp3d/catalog.json (every structure, its side, its tissue
//      class) and one compact binary mesh per structure in data/bp3d/mesh/.
//
// Data: "BodyParts3D, © The Database Center for Life Science licensed under
// CC Attribution 4.0 International" — https://dbarchive.biosciencedbc.jp/en/bodyparts3d/
//
// Run with: npm run anatomy-data
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "data", "bp3d");
const BASE = "https://dbarchive.biosciencedbc.jp/data/bodyparts3d/LATEST/";
const ZIP = "isa_BP3D_4.0_obj_99.zip";
const LISTS = ["isa_inclusion_relation_list.txt", "partof_element_parts.txt", "partof_parts_list_e.txt"];

await mkdir(path.join(dir, "mesh"), { recursive: true });

async function download(name) {
  const out = path.join(dir, name);
  if (existsSync(out)) return;
  console.log(`downloading ${name} …`);
  const res = await fetch(BASE + name);
  if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(out));
}
for (const f of [...LISTS, ZIP]) await download(f);

const objDir = path.join(dir, "obj", "isa_BP3D_4.0_obj_99");
if (!existsSync(objDir)) {
  console.log("unpacking meshes …");
  await mkdir(path.join(dir, "obj"), { recursive: true });
  // tar (bsdtar) ships with Windows 10+, macOS and most Linux distributions and reads zip files
  execFileSync("tar", ["-xf", path.join(dir, ZIP), "-C", path.join(dir, "obj")], { stdio: "inherit" });
}

/* ---------- tissue class from the FMA is-a tree */
const parents = new Map();
for (const line of (await readFile(path.join(dir, "isa_inclusion_relation_list.txt"), "utf8")).split(/\r?\n/).slice(1)) {
  const [pid, pname, cid] = line.split("\t");
  if (!cid) continue;
  if (!parents.has(cid)) parents.set(cid, []);
  parents.get(cid).push([pid, pname.toLowerCase()]);
}
function ancestors(fma) {
  const seen = new Set(), names = [], stack = [fma];
  while (stack.length) {
    const c = stack.pop();
    for (const [pid, pname] of parents.get(c) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid); names.push(pname); stack.push(pid);
    }
  }
  return names;
}
const RULES = [
  // order matters: the first matching rule wins
  [/cavity of|ventricle of brain|lateral ventricle|third ventricle|fourth ventricle|aqueduct|foramen/, "fluid"],
  [/cartilage|meniscus|intervertebral dis/, "cartilage"],
  [/tensor fasciae/, "muscle"],
  [/ligament|retinaculum|membrane of|interosseous membrane|fascia|aponeurosis/, "ligament"],
  [/cusp of|leaflet of|valve/, "membrane"],
  [/tendon/, "tendon"],
  [/artery|arterial|aorta|arteriol|coronary|pulmonary trunk/, "artery"],
  [/vein|venous|sinus of dura|vena cava|dural venous/, "vein"],
  [/nerve|ganglion|plexus|spinal cord|cauda equina/, "nerve"],
  [/bone|vertebra|rib\b|sternum|skull|cranium|mandible|maxilla|phalan|carpal|tarsal|patella|femur|tibia|fibula|humerus|radius|ulna|scapula|clavicle|pelvis|sacrum|coccyx|hyoid|ossicle|tooth/, "bone"],
  [/papillary muscle|myocardium|wall of (left|right) (atrium|ventricle)|wall of ventricle|wall of heart|heart/, "muscle"],
  [/muscle|head of|belly of|part of .*(trapezius|deltoid|pectoralis)/, "muscle"],
  [/lung|bronch|lobe of lung|segment of lung/, "lung"],
  [/liver|hepatic/, "liver"],
  [/kidney|renal/, "kidney"],
  [/gland|thyroid|thymus|pancrea|adrenal|pituitary|prostate|spleen/, "gland"],
  [/cortex|gyrus|lobe of cerebr|cerebral hemisphere|cerebell|white matter|brain|nucleus|thalamus|hypothalamus|pons|medulla|midbrain|colliculus|hippocamp|amygdala|corpus|putamen|caudate|globus|tract|fornix|commissure|geniculate/, "brain"],
  [/eye|lens|cornea|retina/, "lens"],
  [/stomach|intestin|colon|esophag|duodenum|jejunum|ileum|cecum|rectum|bladder|ureter|urethra|uterus|tongue|pharyn|larynx|trachea|bile|gallbladder|appendix|mucosa/, "mucosa"],
  [/skin/, "skin"],
  [/fat|adipose/, "fat"],
];
function tissue(name, anc) {
  for (const [re, cls] of RULES) if (re.test(name)) return cls;
  const all = anc.join(" | ");
  for (const [re, cls] of RULES) if (re.test(all)) return cls;
  return "organ";
}

/* ---------- meshes */
const files = (await readdir(objDir)).filter((f) => f.endsWith(".obj"));
const catalog = [];
let bytes = 0;
for (const f of files) {
  const text = await readFile(path.join(objDir, f), "utf8");
  const head = text.slice(0, 1200);
  const id = /File ID : (\S+)/.exec(head)?.[1] ?? f.slice(0, -4);
  const fma = /Concept ID : (\S+)/.exec(head)?.[1] ?? "";
  const name = (/English name : (.*)/.exec(head)?.[1] ?? "").trim();
  if (!name) continue; // a few files carry no name: nothing to label them with
  const lower = name.toLowerCase();
  const side = /\bleft\b/.test(lower) ? "left" : /\bright\b/.test(lower) ? "right" : "";
  const key = lower.replace(/\b(left|right) /g, "").replace(/\s+/g, " ").trim();

  const v = [], idx = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.trim().split(/\s+/);
      v.push(+x, +y, +z);
    } else if (line.startsWith("f ")) {
      const ps = line.trim().split(/\s+/).slice(1).map((p) => +p.split("/")[0] - 1);
      for (let k = 1; k + 1 < ps.length; k++) idx.push(ps[0], ps[k], ps[k + 1]);
    }
  }
  const n = v.length / 3;
  if (!n || !idx.length) continue;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], v[i * 3 + a]); max[a] = Math.max(max[a], v[i * 3 + a]); }
  // binary: "BP3D" | u32 verts | u32 tris | f32 min[3] | f32 max[3] | u16 xyz quantized | u16/u32 indices
  const big = n > 65535;
  const buf = Buffer.alloc(4 + 8 + 24 + n * 6 + idx.length * (big ? 4 : 2));
  buf.write("BP3D", 0, "ascii");
  buf.writeUInt32LE(n, 4);
  buf.writeUInt32LE(idx.length / 3, 8);
  for (let a = 0; a < 3; a++) { buf.writeFloatLE(min[a], 12 + a * 4); buf.writeFloatLE(max[a], 24 + a * 4); }
  let o = 36;
  for (let i = 0; i < n; i++)
    for (let a = 0; a < 3; a++) {
      const span = max[a] - min[a] || 1;
      buf.writeUInt16LE(Math.round(((v[i * 3 + a] - min[a]) / span) * 65535), o);
      o += 2;
    }
  for (const k of idx) { if (big) { buf.writeUInt32LE(k, o); o += 4; } else { buf.writeUInt16LE(k, o); o += 2; } }
  await writeFile(path.join(dir, "mesh", `${id}.bin`), buf);
  bytes += buf.length;
  catalog.push({ id, fma, name, key, side, cls: tissue(lower, ancestors(fma)), min: min.map((x) => +x.toFixed(1)), max: max.map((x) => +x.toFixed(1)), verts: n });
}

/* ---------- compound structures (e.g. "right knee", "heart") from the part-of tree */
const known = new Set(catalog.map((c) => c.id));
const groups = new Map();
for (const line of (await readFile(path.join(dir, "partof_element_parts.txt"), "utf8")).split(/\r?\n/).slice(1)) {
  const [, name, file] = line.split("\t");
  if (!file || !known.has(file.trim())) continue;
  const k = name.toLowerCase().trim();
  if (!groups.has(k)) groups.set(k, new Set());
  groups.get(k).add(file.trim());
}
const compounds = [...groups].filter(([, s]) => s.size > 1).map(([name, s]) => {
  const side = /\bleft\b/.test(name) ? "left" : /\bright\b/.test(name) ? "right" : "";
  return { name, key: name.replace(/\b(left|right) /g, "").trim(), side, ids: [...s] };
});

catalog.sort((a, b) => a.key.localeCompare(b.key));
await writeFile(path.join(dir, "catalog.json"), JSON.stringify({ structures: catalog, compounds }));
const by = {};
for (const c of catalog) by[c.cls] = (by[c.cls] ?? 0) + 1;
console.log(`${catalog.length} structures, ${compounds.length} groups, ${(bytes / 1e6).toFixed(1)} MB of meshes`);
console.log(by);
console.log("Then run: node scripts/split-ventricles.mjs (splits the ventricle wall into left and right)");
