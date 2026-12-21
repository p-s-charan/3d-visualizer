// Lifelike physical materials with small procedural surface textures.
import * as THREE from "three";
import { fbm } from "./geometry";

type Preset = {
  color: string;
  rough: number;
  metal?: number;
  clearcoat?: number;
  sheen?: number;
  transmission?: number;
  opacity?: number;
  bump?: "fiber" | "organic" | "pitted" | "brushed" | "folds";
  /** colour variation multiplied over the base colour */
  detail?: "fiber" | "mottle" | "speckle" | "lobule";
  bumpScale?: number;
  emissive?: string;
  /** colour of the inside of a cut wall */
  cut?: string;
};

// Anatomy colour code: bone #f5ebd6-#d4c19c, cartilage #7dd3fc, muscle #fb7185-#be123c,
// artery #ef4444, vein #3b82f6, nerve #facc15.
export const PRESETS: Record<string, Preset> = {
  muscle: { detail: "fiber", color: "#a8323a", rough: 0.5, clearcoat: 0.35, sheen: 0.25, bump: "fiber", bumpScale: 1.1, cut: "#8f1d2e" },
  tendon: { detail: "fiber", color: "#eee6d6", rough: 0.38, clearcoat: 0.5, sheen: 0.8, bump: "fiber", bumpScale: 0.7, cut: "#d8ccb4" },
  ligament: { detail: "fiber", color: "#e9ddc6", rough: 0.42, clearcoat: 0.45, sheen: 0.7, bump: "fiber", bumpScale: 0.8, cut: "#cdbd9f" },
  bone: { detail: "speckle", color: "#e9dcbf", rough: 0.72, bump: "pitted", bumpScale: 0.6, cut: "#d9b98a" },
  marrow: { detail: "lobule", color: "#c9744f", rough: 0.85, bump: "pitted", bumpScale: 1.2, cut: "#a85a3c" },
  cartilage: { color: "#c4dcea", rough: 0.25, clearcoat: 0.8, transmission: 0.12, bump: "organic", bumpScale: 0.2, cut: "#6dbde6" },
  artery: { detail: "mottle", color: "#d42f2f", rough: 0.32, clearcoat: 0.7, bump: "organic", bumpScale: 0.25, cut: "#9c1c1c" },
  vein: { detail: "mottle", color: "#2f63d6", rough: 0.34, clearcoat: 0.7, bump: "organic", bumpScale: 0.25, cut: "#1f45a0" },
  capillary: { color: "#e0525a", rough: 0.4, clearcoat: 0.5, cut: "#a33" },
  nerve: { detail: "fiber", color: "#f2c419", rough: 0.42, clearcoat: 0.45, sheen: 0.5, bump: "fiber", bumpScale: 0.5, cut: "#c99a0b" },
  organ: { detail: "mottle", color: "#a8473f", rough: 0.42, clearcoat: 0.55, bump: "organic", bumpScale: 0.5, cut: "#7d2c27" },
  liver: { detail: "lobule", color: "#7a2a22", rough: 0.38, clearcoat: 0.6, bump: "organic", bumpScale: 0.4, cut: "#5a1c17" },
  kidney: { detail: "mottle", color: "#8c3228", rough: 0.4, clearcoat: 0.55, bump: "organic", bumpScale: 0.4, cut: "#6b2119" },
  lung: { detail: "speckle", color: "#d99a9a", rough: 0.7, sheen: 0.4, bump: "pitted", bumpScale: 0.9, cut: "#b86f72" },
  brain: { detail: "mottle", color: "#e6b2aa", rough: 0.55, clearcoat: 0.3, bump: "organic", bumpScale: 0.35, cut: "#c99089" },
  "white-matter": { color: "#f1e7da", rough: 0.6, bump: "organic", bumpScale: 0.3, cut: "#e4d4c0" },
  fat: { detail: "lobule", color: "#f0cf6a", rough: 0.55, clearcoat: 0.3, bump: "organic", bumpScale: 1.4, cut: "#d9b244" },
  skin: { detail: "mottle", color: "#e3b398", rough: 0.6, sheen: 0.5, bump: "organic", bumpScale: 0.3, cut: "#c98c74" },
  mucosa: { detail: "mottle", color: "#e07c86", rough: 0.3, clearcoat: 0.8, bump: "organic", bumpScale: 0.6, cut: "#b85862" },
  membrane: { color: "#f2c7c0", rough: 0.35, clearcoat: 0.6, opacity: 0.55, cut: "#d9a49b" },
  gland: { detail: "lobule", color: "#c9885a", rough: 0.5, clearcoat: 0.4, bump: "pitted", bumpScale: 0.5, cut: "#a86a40" },
  fluid: { color: "#7cc0ee", rough: 0.08, clearcoat: 1, transmission: 0.5, opacity: 0.55, cut: "#5aa0d0" },
  lens: { color: "#e8f4ff", rough: 0.05, clearcoat: 1, transmission: 0.85, opacity: 0.5, cut: "#cfe6ff" },
  enamel: { color: "#f6f2e8", rough: 0.2, clearcoat: 0.9, cut: "#e4d9bf" },
  steel: { color: "#b9c0c8", rough: 0.28, metal: 1, bump: "brushed", bumpScale: 0.15, cut: "#8a9199" },
  "dark-steel": { color: "#5b636c", rough: 0.35, metal: 1, bump: "brushed", bumpScale: 0.15, cut: "#3d434a" },
  titanium: { color: "#a9a49a", rough: 0.32, metal: 1, bump: "brushed", bumpScale: 0.15, cut: "#7d786f" },
  aluminium: { color: "#d4d8dc", rough: 0.3, metal: 1, bump: "brushed", bumpScale: 0.12, cut: "#a5a9ad" },
  brass: { color: "#c9a14a", rough: 0.3, metal: 1, cut: "#9c7a2e" },
  copper: { color: "#c8774a", rough: 0.3, metal: 1, cut: "#9a5530" },
  carbon: { color: "#2a2d31", rough: 0.4, clearcoat: 0.8, cut: "#1b1d20" },
  rubber: { color: "#2b2b2e", rough: 0.85, cut: "#1d1d1f" },
  plastic: { color: "#e8e6e1", rough: 0.45, clearcoat: 0.3, cut: "#c9c6bf" },
  "paint-red": { color: "#c8312b", rough: 0.35, clearcoat: 0.8, cut: "#9a6f6c" },
  "paint-blue": { color: "#2a5fb8", rough: 0.35, clearcoat: 0.8, cut: "#6e7f9a" },
  "paint-yellow": { color: "#e8b923", rough: 0.35, clearcoat: 0.8, cut: "#a99a6e" },
  hot: { color: "#ff7a1a", rough: 0.5, emissive: "#ff5a00", cut: "#c04a00" },
  glass: { color: "#cfe8f2", rough: 0.05, transmission: 0.9, opacity: 0.35, clearcoat: 1, cut: "#a8cfdd" },
  ceramic: { color: "#ece7dc", rough: 0.4, clearcoat: 0.5, cut: "#cfc6b3" },
};

/* ---------- procedural textures (grayscale, used as bump maps) */
const texCache = new Map<string, THREE.Texture>();
function texture(kind: NonNullable<Preset["bump"]>): THREE.Texture {
  const hit = texCache.get(kind);
  if (hit) return hit;
  const N = 256;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(N, N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      let val = 0.5;
      // all patterns tile: sample noise on a torus
      const a = u * Math.PI * 2, b = v * Math.PI * 2;
      const tx = Math.cos(a), ty = Math.sin(a), tz = Math.cos(b), tw = Math.sin(b);
      if (kind === "fiber") {
        // fibres run along the u direction (the length of a tube)
        const wob = fbm(tx * 1.5, ty * 1.5, tz * 0.6 + tw * 0.6) * 0.06;
        const s = Math.sin((v + wob) * Math.PI * 2 * 46);
        const s2 = Math.sin((v + wob * 1.7) * Math.PI * 2 * 113);
        val = 0.55 + 0.3 * s * s * Math.sign(s) * 0.5 + 0.12 * s2 + (fbm(tx * 4, ty * 4, tz * 9 + tw * 9) - 0.5) * 0.35;
      } else if (kind === "organic") {
        val = fbm(tx * 3 + tz, ty * 3 + tw, tz * 3 - tw, 4);
      } else if (kind === "pitted") {
        const n = fbm(tx * 7 + tz * 2, ty * 7 + tw * 2, tz * 7 - tw * 3, 3);
        val = 0.45 + n * 0.5 - (n > 0.62 ? (n - 0.62) * 2.5 : 0);
      } else if (kind === "brushed") {
        val = 0.5 + (fbm(tx * 0.5, ty * 0.5, tz * 40 + tw * 40, 2) - 0.5) * 0.8;
      } else if (kind === "folds") {
        // gyri and sulci: ridged noise
        const n = fbm(tx * 2.6 + tz, ty * 2.6 + tw, tz * 2.6 - tw, 4);
        val = 1 - Math.abs(Math.sin(n * Math.PI * 7));
      }
      const i = (y * N + x) * 4;
      const g = Math.max(0, Math.min(255, val * 255));
      img.data[i] = img.data[i + 1] = img.data[i + 2] = g;
      img.data[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  texCache.set(kind, t);
  return t;
}

/* ---------- colour detail maps (sRGB, 0.62..1, multiplied over the base colour) */
const detailCache = new Map<string, THREE.Texture>();
function detailTexture(kind: NonNullable<Preset["detail"]>): THREE.Texture {
  const hit = detailCache.get(kind);
  if (hit) return hit;
  const N = 256;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(N, N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const a = (x / N) * Math.PI * 2, b = (y / N) * Math.PI * 2;
      const tx = Math.cos(a), ty = Math.sin(a), tz = Math.cos(b), tw = Math.sin(b);
      let val = 1, warm = 0;
      if (kind === "fiber") {
        // light and dark fibre bundles along u, with fine fascicle lines
        const wob = fbm(tx * 1.2, ty * 1.2, tz * 0.5 + tw * 0.5) * 0.08;
        const bundle = fbm(tz * 5 + wob * 20, tw * 5, tx * 0.3 + ty * 0.3, 3);
        const line = Math.pow(Math.abs(Math.sin((y / N + wob) * Math.PI * 70)), 8);
        val = 0.8 + bundle * 0.28 - line * 0.12;
        warm = (bundle - 0.5) * 0.08;
      } else if (kind === "mottle") {
        const n = fbm(tx * 2.5 + tz, ty * 2.5 + tw, tz * 2.5 - tw, 4);
        const fine = fbm(tx * 9 + tz * 3, ty * 9, tw * 9, 2);
        val = 0.8 + n * 0.25 + (fine - 0.5) * 0.08;
        warm = (n - 0.5) * 0.1;
      } else if (kind === "speckle") {
        const n = fbm(tx * 3 + tz, ty * 3 + tw, tz * 3, 3);
        const sp = fbm(tx * 22 + tz * 5, ty * 22 + tw * 5, tz * 22 - tw * 9, 2);
        val = 0.84 + n * 0.16 - (sp > 0.64 ? (sp - 0.64) * 1.6 : 0);
      } else if (kind === "lobule") {
        // small rounded lobules with darker borders (fat, liver, glands)
        const n = fbm(tx * 6 + tz * 2, ty * 6 + tw * 2, tz * 6 - tw * 2, 2);
        const cell = Math.abs(Math.sin(n * Math.PI * 5));
        val = 0.72 + Math.pow(cell, 0.5) * 0.3;
        warm = (n - 0.5) * 0.06;
      }
      const i = (y * N + x) * 4;
      const v = Math.max(0.55, Math.min(1, val));
      img.data[i] = Math.min(255, (v + warm) * 255);
      img.data[i + 1] = v * 255;
      img.data[i + 2] = Math.max(0, (v - warm) * 255);
      img.data[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  detailCache.set(kind, t);
  return t;
}

export type PartMaterials = { front: THREE.MeshPhysicalMaterial; inside: THREE.MeshPhysicalMaterial; base: { color: THREE.Color; opacity: number; emissive: THREE.Color; emissiveIntensity: number } };

export function makeMaterials(name: string, color: string | undefined, size: number): PartMaterials {
  const p = PRESETS[name] ?? PRESETS.organ;
  const col = new THREE.Color(color ?? p.color);
  const opacity = p.opacity ?? 1;
  const front = new THREE.MeshPhysicalMaterial({
    color: col,
    roughness: p.rough,
    metalness: p.metal ?? 0,
    clearcoat: p.clearcoat ?? 0,
    clearcoatRoughness: 0.35,
    sheen: p.sheen ?? 0,
    sheenColor: new THREE.Color(col).lerp(new THREE.Color("#ffffff"), 0.3),
    sheenRoughness: 0.5,
    transmission: p.transmission ?? 0,
    thickness: p.transmission ? 2 : 0,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 0.6,
    emissive: new THREE.Color(p.emissive ?? "#000000"),
    emissiveIntensity: p.emissive ? 0.8 : 1,
    side: THREE.FrontSide,
  });
  if (p.bump) {
    const t = texture(p.bump).clone();
    t.needsUpdate = true;
    // repeat so the texture scale stays similar on small and large parts
    const rep = p.bump === "fiber" ? [Math.max(1, Math.round(size / 40)), Math.max(1, Math.round(size / 60))] : [Math.max(1, Math.round(size / 30)), Math.max(1, Math.round(size / 30))];
    t.repeat.set(rep[0], rep[1]);
    front.bumpMap = t;
    front.bumpScale = p.bumpScale ?? 0.5;
  }
  if (p.detail) {
    const t = detailTexture(p.detail).clone();
    t.needsUpdate = true;
    const rep = p.detail === "fiber" ? [Math.max(1, Math.round(size / 40)), Math.max(1, Math.round(size / 60))] : [Math.max(1, Math.round(size / 35)), Math.max(1, Math.round(size / 35))];
    t.repeat.set(rep[0], rep[1]);
    front.map = t;
    // the map darkens on average; lift the base colour to keep the intended tone
    front.color.multiplyScalar(1.12);
  }
  const inside = front.clone();
  inside.side = THREE.BackSide;
  inside.color = new THREE.Color(p.cut ?? col).multiplyScalar(0.92);
  inside.clearcoat = 0.2;
  inside.sheen = 0;
  inside.transmission = 0;
  return { front, inside, base: { color: col.clone(), opacity, emissive: front.emissive.clone(), emissiveIntensity: front.emissiveIntensity } };
}

export const TONES: Record<string, string> = {
  red: "#ff4040",
  blue: "#4a7dff",
  green: "#36d77f",
  amber: "#ffaa1f",
  cyan: "#2fd3f2",
  yellow: "#ffe14a",
};
