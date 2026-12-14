import sharp from 'sharp';
import zlib from 'node:zlib';
import type {
  TextureExportFormat,
  TextureFromImageOptions,
  TextureGenerateOptions,
  TextureGeneratorKernel,
  TextureLayerMaskMode,
  TextureLayerSpec,
  TextureNormalFormat,
  TextureOverlayLayer,
  TexturePromptAnalysis,
  UnityPbrPreset,
} from '../src/shared/types';

type RGB = [number, number, number];

export interface GeneratedTextureBuffers {
  albedoBuffer: Buffer;
  albedoMime: string;
  bumpPngBuffer: Buffer;
  normalPngBuffer: Buffer;
  roughnessPngBuffer: Buffer;
  metallicPngBuffer: Buffer;
  aoPngBuffer: Buffer;
  heightPngBuffer: Buffer;
  emissivePngBuffer: Buffer;
  hasEmissive: boolean;
  unityMetallicSmoothnessPngBuffer: Buffer;
  unityMaskMapPngBuffer: Buffer;
  width: number;
  height: number;
  normalFormat: TextureNormalFormat;
  promptNotes: string;
  promptAnalysis: TexturePromptAnalysis;
  layers: TextureLayerSpec[];
  palette: string[];
  resolvedColors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

// ---------------------------------------------------------------------------
// Color & Math Utilities
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function hexToRgb(hex: string | undefined, fallback: RGB): RGB {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return [...fallback];
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbToHex(rgb: RGB): string {
  const r = clamp(Math.round(rgb[0]), 0, 255).toString(16).padStart(2, '0');
  const g = clamp(Math.round(rgb[1]), 0, 255).toString(16).padStart(2, '0');
  const b = clamp(Math.round(rgb[2]), 0, 255).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp(t, 0, 1);
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

function rgbToHsl(rgb: RGB): [number, number, number] {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((h % 1) + 1) % 1;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);
  if (sat === 0) {
    const v = Math.round(lig * 255);
    return [v, v, v];
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(hue + 1 / 3) * 255),
    Math.round(hue2rgb(hue) * 255),
    Math.round(hue2rgb(hue - 1 / 3) * 255),
  ];
}

function shiftColor(rgb: RGB, hueDelta: number, satDelta: number, lightDelta: number): RGB {
  const [h, s, l] = rgbToHsl(rgb);
  return hslToRgb(h + hueDelta, clamp(s + satDelta, 0, 1), clamp(l + lightDelta, 0.03, 0.97));
}

function sampleMultiStopPalette(stops: RGB[], t: number): RGB {
  if (stops.length === 0) return [128, 128, 128];
  if (stops.length === 1) return stops[0];
  const clamped = clamp(t, 0, 1);
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const localT = scaled - idx;
  return mixRgb(stops[idx], stops[idx + 1], localT);
}

function buildRampFromBaseColor(base: RGB, second?: RGB): string[] {
  const deep = shiftColor(base, -0.02, 0.06, -0.22);
  const mid = second ? mixRgb(base, second, 0.45) : shiftColor(base, 0.015, -0.04, 0.11);
  const light = second ? shiftColor(second, 0.02, -0.05, 0.18) : shiftColor(base, 0.03, -0.08, 0.24);
  return [rgbToHex(deep), rgbToHex(base), rgbToHex(mid), rgbToHex(light)];
}

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG & Fast Unrolled 4D Toroidal Noise + Periodic Voronoi
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 999983;
}

class ToroidalNoise {
  private readonly perm: Uint8Array;

  constructor(seed: number) {
    const rng = mulberry32(seed || 1337);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    this.perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  value4D(x: number, y: number, z: number, w: number): number {
    const p = this.perm;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const wi = Math.floor(w);

    const dx = x - xi;
    const dy = y - yi;
    const dz = z - zi;
    const dw = w - wi;

    const xf = dx * dx * dx * (dx * (dx * 6 - 15) + 10);
    const yf = dy * dy * dy * (dy * (dy * 6 - 15) + 10);
    const zf = dz * dz * dz * (dz * (dz * 6 - 15) + 10);
    const wf = dw * dw * dw * (dw * (dw * 6 - 15) + 10);

    const x0 = xi & 255;
    const x1 = (xi + 1) & 255;
    const y0 = yi & 255;
    const y1 = (yi + 1) & 255;
    const z0 = zi & 255;
    const z1 = (zi + 1) & 255;
    const w0 = wi & 255;
    const w1 = (wi + 1) & 255;

    const px0 = p[x0];
    const px1 = p[x1];
    const p00 = p[(px0 + y0) & 255];
    const p10 = p[(px1 + y0) & 255];
    const p01 = p[(px0 + y1) & 255];
    const p11 = p[(px1 + y1) & 255];

    const p000 = p[(p00 + z0) & 255];
    const p100 = p[(p10 + z0) & 255];
    const p010 = p[(p01 + z0) & 255];
    const p110 = p[(p11 + z0) & 255];
    const p001 = p[(p00 + z1) & 255];
    const p101 = p[(p10 + z1) & 255];
    const p011 = p[(p01 + z1) & 255];
    const p111 = p[(p11 + z1) & 255];

    const c000 = p[(p000 + w0) & 255] + (p[(p100 + w0) & 255] - p[(p000 + w0) & 255]) * xf;
    const c010 = p[(p010 + w0) & 255] + (p[(p110 + w0) & 255] - p[(p010 + w0) & 255]) * xf;
    const c001 = p[(p001 + w0) & 255] + (p[(p101 + w0) & 255] - p[(p001 + w0) & 255]) * xf;
    const c011 = p[(p011 + w0) & 255] + (p[(p111 + w0) & 255] - p[(p011 + w0) & 255]) * xf;

    const c100 = p[(p000 + w1) & 255] + (p[(p100 + w1) & 255] - p[(p000 + w1) & 255]) * xf;
    const c110 = p[(p010 + w1) & 255] + (p[(p110 + w1) & 255] - p[(p010 + w1) & 255]) * xf;
    const c101 = p[(p001 + w1) & 255] + (p[(p101 + w1) & 255] - p[(p001 + w1) & 255]) * xf;
    const c111 = p[(p011 + w1) & 255] + (p[(p111 + w1) & 255] - p[(p011 + w1) & 255]) * xf;

    const z0w0 = c000 + (c010 - c000) * yf;
    const z1w0 = c001 + (c011 - c001) * yf;
    const z0w1 = c100 + (c110 - c100) * yf;
    const z1w1 = c101 + (c111 - c101) * yf;

    const vw0 = z0w0 + (z1w0 - z0w0) * zf;
    const vw1 = z0w1 + (z1w1 - z0w1) * zf;
    return (vw0 + (vw1 - vw0) * wf) * (1 / 255);
  }

  seamless2D(u: number, v: number, freq: number, offset = 0): number {
    const r = Math.max(0.35, freq) / (2 * Math.PI);
    const a = u * 2 * Math.PI;
    const b = v * 2 * Math.PI;
    return this.value4D(
      Math.cos(a) * r + 11.7 + offset,
      Math.sin(a) * r + 23.1 + offset * 0.7,
      Math.cos(b) * r + 37.3 - offset * 0.5,
      Math.sin(b) * r + 53.9 + offset * 1.1,
    );
  }

  aniso2D(u: number, v: number, freqX: number, freqY: number, offset = 0): number {
    const rx = Math.max(0.35, freqX) / (2 * Math.PI);
    const ry = Math.max(0.35, freqY) / (2 * Math.PI);
    const a = u * 2 * Math.PI;
    const b = v * 2 * Math.PI;
    return this.value4D(
      Math.cos(a) * rx + 7.1 + offset,
      Math.sin(a) * rx + 19.3 + offset,
      Math.cos(b) * ry + 31.7 - offset,
      Math.sin(b) * ry + 47.9 + offset,
    );
  }

  fbm(u: number, v: number, baseFreq: number, octaves: number, seamless: boolean, offset = 0): number {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let freq = baseFreq;
    for (let o = 0; o < octaves; o++) {
      const sample = seamless
        ? this.seamless2D(u, v, freq, offset + o * 13.7)
        : this.value4D(u * freq + offset, v * freq - offset, o * 7.1, 3.3);
      sum += sample * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / (norm || 1);
  }

  ridged(u: number, v: number, baseFreq: number, octaves: number, seamless: boolean, offset = 0): number {
    let sum = 0;
    let amp = 0.55;
    let norm = 0;
    let freq = baseFreq;
    for (let o = 0; o < octaves; o++) {
      const n = seamless
        ? this.seamless2D(u, v, freq, offset + o * 19.3)
        : this.value4D(u * freq + offset, v * freq + offset, o * 5.7, 9.1);
      const ridge = 1 - Math.abs(n * 2 - 1);
      sum += ridge * ridge * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / (norm || 1);
  }

  cellHash(ix: number, iy: number, salt = 0): number {
    const p = this.perm;
    const h = p[(p[(p[ix & 255] + (iy & 255)) & 255] + (salt & 255)) & 255];
    return h / 255;
  }

  voronoi(
    u: number,
    v: number,
    cellsX: number,
    cellsY: number,
    jitter = 0.85,
    seamless = true,
    salt = 0,
  ): {f1: number; f2: number; edge: number; cellId: number; cellRand: number; cellRand2: number} {
    const cx = Math.max(1, Math.round(cellsX));
    const cy = Math.max(1, Math.round(cellsY));
    const gx = u * cx;
    const gy = v * cy;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const fx = gx - ix;
    const fy = gy - iy;

    let d1 = 99;
    let d2 = 99;
    let bestId = 0;
    let bestR1 = 0;
    let bestR2 = 0;

    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = ix + ox;
        const ny = iy + oy;
        const wx = seamless ? ((nx % cx) + cx) % cx : nx;
        const wy = seamless ? ((ny % cy) + cy) % cy : ny;
        const rx = this.cellHash(wx, wy, salt + 11);
        const ry = this.cellHash(wx, wy, salt + 47);
        const px = ox + 0.5 + (rx - 0.5) * jitter - fx;
        const py = oy + 0.5 + (ry - 0.5) * jitter - fy;
        const dist = Math.hypot(px, py);
        if (dist < d1) {
          d2 = d1;
          d1 = dist;
          bestId = (wx * 37 + wy * 101) & 1023;
          bestR1 = this.cellHash(wx, wy, salt + 83);
          bestR2 = this.cellHash(wx, wy, salt + 131);
        } else if (dist < d2) {
          d2 = dist;
        }
      }
    }

    return {
      f1: clamp(d1, 0, 1.5),
      f2: clamp(d2, 0, 2.0),
      edge: clamp(d2 - d1, 0, 1.5),
      cellId: bestId,
      cellRand: bestR1,
      cellRand2: bestR2,
    };
  }
}

// ---------------------------------------------------------------------------
// Bilingual Color Lexicon (Compound German + English Words)
// ---------------------------------------------------------------------------

interface ColorLexiconEntry {
  name: string;
  re: RegExp;
  rgb: RGB;
  isMetallicColor?: boolean;
}

const COLOR_LEXICON: ColorLexiconEntry[] = [
  {name: 'Karmesinrot', re: /\b(?:dunkel|tief|hell)?(karmesin|crimson|rubin|ruby|blutrot|blood\s*red|weinrot|burgundy|bordeaux)[a-zäöüß]*/i, rgb: [168, 22, 46]},
  {name: 'Rot', re: /\b(?:dunkel|hell|tief|neon|feuer|kirsch)?(rot(?:e[mnrs]?)?|red|scarlet|scharlach)\b/i, rgb: [214, 46, 48]},
  {name: 'Orange', re: /\b(?:dunkel|hell|tief|neon|glühend)?(orange[a-z]*|mandarin|terrakotta|terracotta|koralle|coral|lachs)/i, rgb: [238, 114, 24]},
  {name: 'Bernstein', re: /\b(bernstein|amber|honig|honey|ocker|ochre|senf)[a-zäöüß]*/i, rgb: [212, 134, 26]},
  {name: 'Gold', re: /\b(?:alt|hell|dunkel|metallisch)?(gold[a-zäöüß]*|gilded|kintsugi)/i, rgb: [234, 179, 28], isMetallicColor: true},
  {name: 'Gelb', re: /\b(?:dunkel|hell|neon|sonnen|zitronen)?(gelb[a-zäöüß]*|yellow|lemon)\b/i, rgb: [244, 210, 36]},
  {name: 'Limette', re: /\b(?:neon)?(limette|lime|giftgrün|radioaktiv|acid\s*green|chartreuse)[a-zäöüß]*/i, rgb: [132, 230, 38]},
  {name: 'Smaragd', re: /\b(?:dunkel|hell|tief)?(smaragd|emerald|jade|malachit)[a-zäöüß]*/i, rgb: [20, 156, 100]},
  {name: 'Oliv', re: /\b(?:dunkel|hell)?(oliv[a-zäöüß]*|olive|khaki|moosgrün[a-zäöüß]*|waldgrün[a-zäöüß]*|forest\s*green|tannengrün[a-zäöüß]*)/i, rgb: [68, 114, 48]},
  {name: 'Grün', re: /\b(?:dunkel|hell|tief|neon|pastell|saftig|frisch)?(grün[a-zäöüß]*|gruen[a-zäöüß]*|green|mint|minze)\b/i, rgb: [52, 152, 62]},
  {name: 'Türkis', re: /\b(?:dunkel|hell|tief|neon)?(türkis[a-zäöüß]*|tuerkis[a-zäöüß]*|turquoise|teal|petrol|aquamarin|aqua)/i, rgb: [16, 176, 174]},
  {name: 'Cyan', re: /\b(?:dunkel|hell|neon)?(cyan|eisblau[a-zäöüß]*|ice\s*blue|himmelblau[a-zäöüß]*|sky\s*blue|azur|azure)/i, rgb: [28, 206, 246]},
  {name: 'Königsblau', re: /\b(kobalt|cobalt|saphir|sapphire|marine|navy|indigo|nachtblau|midnight\s*blue)[a-zäöüß]*/i, rgb: [28, 62, 162]},
  {name: 'Blau', re: /\b(?:dunkel|hell|tief|neon|pastell|stahl)?(blau[a-zäöüß]*|blue)\b/i, rgb: [38, 116, 232]},
  {name: 'Violett', re: /\b(?:dunkel|hell|tief|neon|pastell)?(violett[a-zäöüß]*|lila|purple|amethyst|lavendel|lavender|pflaume|plum)/i, rgb: [142, 62, 236]},
  {name: 'Magenta', re: /\b(?:dunkel|hell|neon|hot)?(magenta|fuchsia|pink)[a-zäöüß]*/i, rgb: [236, 48, 162]},
  {name: 'Rosa', re: /\b(?:dunkel|hell|zart|pastell)?(rosa|rosé|sakura|kirschblüte[a-zäöüß]*|blossom|pfirsich|peach)/i, rgb: [244, 152, 184]},
  {name: 'Kupfer', re: /\b(?:alt|hell|dunkel)?(kupfer[a-zäöüß]*|copper|rostrot[a-zäöüß]*|rostbraun[a-zäöüß]*)/i, rgb: [192, 104, 62], isMetallicColor: true},
  {name: 'Bronze', re: /\b(?:alt|hell|dunkel)?(bronze[a-zäöüß]*|messing|brass)/i, rgb: [176, 134, 68], isMetallicColor: true},
  {name: 'Braun', re: /\b(?:dunkel|hell|warm|erd|holz|schoko|kastanien|walnuss)?(braun[a-zäöüß]*|brown|mahagoni|sepia|umber)/i, rgb: [112, 72, 42]},
  {name: 'Beige', re: /\b(beige|sandfarben|creme|cream|elfenbein|ivory|champagner|vanille)[a-zäöüß]*/i, rgb: [216, 196, 160]},
  {name: 'Silber', re: /\b(?:hell|dunkel)?(silber[a-zäöüß]*|silver|chrom[a-zäöüß]*|chrome|platin|platinum|titan)/i, rgb: [198, 206, 218], isMetallicColor: true},
  {name: 'Anthrazit', re: /\b(anthrazit|charcoal|graphit|graphite|schiefergrau|gunmetal|obsidian)[a-zäöüß]*/i, rgb: [44, 48, 56]},
  {name: 'Grau', re: /\b(?:dunkel|hell|beton|stein|mittel)?(grau[a-zäöüß]*|gray|grey|asche|ash)\b/i, rgb: [126, 132, 142]},
  {name: 'Schwarz', re: /\b(?:tief|pech|matt|glänzend)?(schwarz[a-zäöüß]*|black|onyx|kohle|ebony)\b/i, rgb: [22, 24, 28]},
  {name: 'Weiß', re: /\b(?:schnee|perl|rein|matt|hell)?(weiß[a-zäöüß]*|weiss[a-zäöüß]*|white|alabaster)\b/i, rgb: [242, 244, 248]},
];

function applyShadeModifiers(rgb: RGB, clauseLower: string, matchIndex: number, matchText: string): RGB {
  const prefix = clauseLower.slice(Math.max(0, matchIndex - 16), matchIndex) + ' ' + matchText.toLowerCase();
  let out = [...rgb] as RGB;
  if (/(neon|leucht|glüh|glow|knall|grell|vivid|cyber|plasma|radioaktiv)/i.test(prefix)) {
    out = shiftColor(out, 0, 0.32, 0.08);
  }
  if (/(dunkel|dark|tief|deep|nacht|midnight|schwarz-?|feucht|nass)/i.test(prefix)) {
    out = shiftColor(out, 0, 0.04, -0.18);
  } else if (/(hell|light|pastell|pastel|blass|pale|zart|soft|trocken|dry)/i.test(prefix)) {
    out = shiftColor(out, 0, -0.06, 0.16);
  }
  if (/(matt|verblasst|muted|alt|staubig|dusty|verwelkt)/i.test(prefix)) {
    out = shiftColor(out, 0, -0.22, -0.03);
  }
  return out;
}

function extractClauseColors(clause: string): {name: string; hex: string; rgb: RGB; isMetallic: boolean}[] {
  const lower = clause.toLowerCase();
  const hits: {name: string; hex: string; rgb: RGB; isMetallic: boolean; idx: number}[] = [];
  for (const entry of COLOR_LEXICON) {
    const m = entry.re.exec(lower);
    if (m && typeof m.index === 'number') {
      const rgb = applyShadeModifiers(entry.rgb, lower, m.index, m[0]);
      hits.push({
        name: entry.name,
        hex: rgbToHex(rgb),
        rgb,
        isMetallic: Boolean(entry.isMetallicColor),
        idx: m.index,
      });
    }
  }
  hits.sort((a, b) => a.idx - b.idx);
  const dedup: typeof hits = [];
  for (const h of hits) {
    const close = dedup.some(
      (d) => Math.abs(d.rgb[0] - h.rgb[0]) + Math.abs(d.rgb[1] - h.rgb[1]) + Math.abs(d.rgb[2] - h.rgb[2]) < 28,
    );
    if (!close) dedup.push(h);
  }
  return dedup.map(({name, hex, rgb, isMetallic}) => ({name, hex, rgb, isMetallic}));
}

// ---------------------------------------------------------------------------
// Universal Composable Material Concept Library (Any Concept Can Be Base OR Layer!)
// ---------------------------------------------------------------------------

interface ConceptBlueprint {
  id: string;
  label: string;
  re: RegExp;
  priority: number;
  kernel: TextureGeneratorKernel;
  variant: string;
  defaultOverlayMask: TextureLayerMaskMode;
  defaultCoverage: number;
  defaultSoftness: number;
  defaultHeightBlend: number;
  defaultScale: number;
  defaultWarp: number;
  defaultAnisotropy: number;
  defaultHeightStrength: number;
  defaultColors: string[];
  defaultRoughness: number;
  defaultMetallic: number;
  defaultEmissive: number;
  /** If true, this concept always acts as an overlay/effect even if mentioned first */
  preferOverlay?: boolean;
}

const MATERIAL_CONCEPTS: ConceptBlueprint[] = [
  // --- Organic Ground, Vegetation & Nature ---
  {
    id: 'grass',
    label: 'Grasstücke & Halme',
    re: /(gras[a-zäöüß]*|rasen[a-zäöüß]*|wiese[a-zäöüß]*|unkraut|kraut|klee|heu|stroh|grass[a-z]*|turf|lawn|weed|clover|straw|foliage)/i,
    priority: 10,
    kernel: 'grass_tufts',
    variant: 'tufts',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.46,
    defaultSoftness: 0.14,
    defaultHeightBlend: 0.78,
    defaultScale: 1.0,
    defaultWarp: 0.35,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.68,
    defaultColors: ['#1a3512', '#356820', '#5a942c', '#8eb83c'],
    defaultRoughness: 0.76,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'soil',
    label: 'Erde & Boden',
    re: /(erde|erdboden|mutterboden|waldboden|acker|lehm|humus|schlamm|matsch|boden|dreck|schmutz|dirt|soil|mud|earth|clay|loam|ground)/i,
    priority: 9,
    kernel: 'soil_organic',
    variant: 'soil',
    defaultOverlayMask: 'crevices',
    defaultCoverage: 0.42,
    defaultSoftness: 0.32,
    defaultHeightBlend: 0.45,
    defaultScale: 1.0,
    defaultWarp: 0.42,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.58,
    defaultColors: ['#24170e', '#4c321e', '#704d30', '#8f6948'],
    defaultRoughness: 0.91,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'pebbles',
    label: 'Kiesel & Steinchen',
    re: /(kiesel[a-zäöüß]*|kies\b|steinchen|steinen?\b|felsbrocken|brocken|geröll|schotter|splitt|muschel[a-zäöüß]*|pebble[a-z]*|gravel|stones?\b|debris|rubble)/i,
    priority: 10,
    kernel: 'pebbles_scatter',
    variant: 'pebbles',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.38,
    defaultSoftness: 0.12,
    defaultHeightBlend: 0.85,
    defaultScale: 1.1,
    defaultWarp: 0.25,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.72,
    defaultColors: ['#2e2c2a', '#63605b', '#8d8880', '#b5afa6'],
    defaultRoughness: 0.78,
    defaultMetallic: 0.04,
    defaultEmissive: 0,
  },
  {
    id: 'moss',
    label: 'Moos & Bewuchs',
    re: /(moos[a-zäöüß]*|flechte[a-zäöüß]*|algen|schimmel|bewachs[a-zäöüß]*|überwachs[a-zäöüß]*|efeu|moss[a-z]*|lichen|algae|mold|overgrown)/i,
    priority: 10,
    kernel: 'soil_organic',
    variant: 'moss',
    defaultOverlayMask: 'crevices',
    defaultCoverage: 0.45,
    defaultSoftness: 0.2,
    defaultHeightBlend: 0.72,
    defaultScale: 1.35,
    defaultWarp: 0.45,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.42,
    defaultColors: ['#193014', '#386327', '#5a8c38', '#83ab49'],
    defaultRoughness: 0.89,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'leaves',
    label: 'Blätter & Laub',
    re: /((?<!ab)(?:herbst|laub|ahorn|eichen|wald|trocken)?bl[äa]ttern?\b|\bblatt\b|\blaub\b|herbstlaub|tannennadel[a-zäöüß]*|kiefernnadel[a-zäöüß]*|\bnadeln?\b|\bleaf\b|\bleaves\b|\bfoliage\b|\bneedles\b)/i,
    priority: 11,
    kernel: 'vector_stamps',
    variant: 'leaves',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.44,
    defaultSoftness: 0.12,
    defaultHeightBlend: 0.8,
    defaultScale: 1.0,
    defaultWarp: 0.2,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.35,
    defaultColors: ['#3f2612', '#8f4719', '#c46c22', '#527a2c'],
    defaultRoughness: 0.68,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'petals',
    label: 'Blüten & Blumen',
    re: /(kirschblüte[a-zäöüß]*|blüte[a-zäöüß]*|blume[a-zäöüß]*|sakura|rose[n]?|blossom[a-z]*|petal[a-z]*|flower[a-z]*|floral)/i,
    priority: 11,
    kernel: 'vector_stamps',
    variant: 'petals',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.42,
    defaultSoftness: 0.1,
    defaultHeightBlend: 0.75,
    defaultScale: 1.0,
    defaultWarp: 0.15,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.3,
    defaultColors: ['#d95f8c', '#f498b8', '#ffd6e5', '#fff2c2'],
    defaultRoughness: 0.55,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'sand',
    label: 'Sand & Dünen',
    re: /(sand[a-zäöüß]*|wüste[a-zäöüß]*|düne[a-zäöüß]*|strand|sahara|desert|dune|beach)/i,
    priority: 9,
    kernel: 'fibers_grain',
    variant: 'sand_ripples',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.45,
    defaultSoftness: 0.35,
    defaultHeightBlend: 0.5,
    defaultScale: 1.0,
    defaultWarp: 0.45,
    defaultAnisotropy: 0.5,
    defaultHeightStrength: 0.45,
    defaultColors: ['#6e5332', '#ab8959', '#cfa976', '#ebd3aa'],
    defaultRoughness: 0.86,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'snow',
    label: 'Schnee & Frost',
    re: /(schnee[a-zäöüß]*|verschneit|frost[a-zäöüß]*|raureif|vereist|winter[a-zäöüß]*|snow[a-z]*|frost[a-z]*)/i,
    priority: 10,
    kernel: 'soil_organic',
    variant: 'snow',
    defaultOverlayMask: 'peaks',
    defaultCoverage: 0.42,
    defaultSoftness: 0.25,
    defaultHeightBlend: 0.72,
    defaultScale: 1.0,
    defaultWarp: 0.3,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.48,
    defaultColors: ['#b6d2e8', '#dcebf7', '#f0f7fc', '#ffffff'],
    defaultRoughness: 0.48,
    defaultMetallic: 0.02,
    defaultEmissive: 0,
  },
  {
    id: 'water',
    label: 'Wasser / Wellen / Teich',
    re: /(wasser|ozean|meer|teich|see\b|fluss|pool|wellen|lagune|water|ocean|pond|lake|waves)/i,
    priority: 9,
    kernel: 'soil_organic',
    variant: 'water',
    defaultOverlayMask: 'crevices',
    defaultCoverage: 0.5,
    defaultSoftness: 0.2,
    defaultHeightBlend: 0.6,
    defaultScale: 1.0,
    defaultWarp: 0.55,
    defaultAnisotropy: 0.2,
    defaultHeightStrength: 0.32,
    defaultColors: ['#06273d', '#0d5378', '#1484ad', '#8ce0f5'],
    defaultRoughness: 0.06,
    defaultMetallic: 0.05,
    defaultEmissive: 0,
  },
  {
    id: 'puddles',
    label: 'Regen & Pfützen',
    re: /(pfütze[a-zäöüß]*|regen[a-zäöüß]*|nass[a-zäöüß]*|feucht[a-zäöüß]*|öl[- ]?fleck|puddle[a-z]*|rain[a-z]*|wet\b|damp|oil\s*stain)/i,
    priority: 11,
    kernel: 'puddles_wet',
    variant: 'puddles',
    defaultOverlayMask: 'crevices',
    defaultCoverage: 0.46,
    defaultSoftness: 0.16,
    defaultHeightBlend: 0.65,
    defaultScale: 0.9,
    defaultWarp: 0.35,
    defaultAnisotropy: 0,
    defaultHeightStrength: -0.1,
    defaultColors: ['#0f172a', '#1e293b', '#475569'],
    defaultRoughness: 0.04,
    defaultMetallic: 0.08,
    defaultEmissive: 0,
    preferOverlay: true,
  },

  // --- Stone, Architecture, Wood & Mineral ---
  {
    id: 'cobble',
    label: 'Kopfstein & Naturstein',
    re: /(kopfstein|pflaster|bruchstein|naturstein|ruine|burgmauer|dungeon|cobble[a-z]*|flagstone|ruins)/i,
    priority: 10,
    kernel: 'voronoi_cells',
    variant: 'cobble',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.15,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0.22,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.78,
    defaultColors: ['#242320', '#54514a', '#78736a', '#9e978c'],
    defaultRoughness: 0.78,
    defaultMetallic: 0.04,
    defaultEmissive: 0,
  },
  {
    id: 'bricks',
    label: 'Ziegel & Mauerwerk',
    re: /(ziegel|backstein|klinker|mauer[a-zäöüß]*|steinwand|brick[a-z]*|masonry|wall)/i,
    priority: 9,
    kernel: 'blocks_grid',
    variant: 'bricks',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.12,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0.18,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.75,
    defaultColors: ['#2a201c', '#7d3a2c', '#a34f3c', '#c97259'],
    defaultRoughness: 0.8,
    defaultMetallic: 0.02,
    defaultEmissive: 0,
  },
  {
    id: 'asphalt',
    label: 'Asphalt & Teer',
    re: /(asphalt|teer|straße|strasse|fahrbahn|landebahn|tarmac|road)/i,
    priority: 10,
    kernel: 'soil_organic',
    variant: 'asphalt',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.25,
    defaultHeightBlend: 0.5,
    defaultScale: 1.2,
    defaultWarp: 0.2,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.45,
    defaultColors: ['#181a1e', '#2a2e35', '#424852', '#646c78'],
    defaultRoughness: 0.84,
    defaultMetallic: 0.02,
    defaultEmissive: 0,
  },
  {
    id: 'concrete_plaster',
    label: 'Beton & Putz',
    re: /(beton|zement|putz|verputz|gips|estrich|kalk|concrete|cement|plaster|stucco)/i,
    priority: 9,
    kernel: 'soil_organic',
    variant: 'plaster',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.55,
    defaultSoftness: 0.12,
    defaultHeightBlend: 0.82,
    defaultScale: 1.0,
    defaultWarp: 0.32,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.42,
    defaultColors: ['#4d5054', '#7a7e84', '#a4a8ae', '#cfd3d8'],
    defaultRoughness: 0.82,
    defaultMetallic: 0.02,
    defaultEmissive: 0,
  },
  {
    id: 'rock',
    label: 'Fels / Basalt / Stein',
    re: /(fels[a-zäöüß]*|basalt|granit|schiefer|vulkan|obsidian|krater|stein\b|rock|basalt|granite|slate|cliff|volcano|stone\b)/i,
    priority: 8,
    kernel: 'soil_organic',
    variant: 'rock',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.55,
    defaultSoftness: 0.2,
    defaultHeightBlend: 0.72,
    defaultScale: 1.0,
    defaultWarp: 0.48,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.78,
    defaultColors: ['#181a1f', '#343840', '#585e6a', '#848b99'],
    defaultRoughness: 0.82,
    defaultMetallic: 0.06,
    defaultEmissive: 0,
  },
  {
    id: 'bark',
    label: 'Baumrinde & Borke',
    re: /(rinde|baumrinde|borke|baumstamm|bark|trunk)/i,
    priority: 10,
    kernel: 'fibers_grain',
    variant: 'bark',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.2,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0.4,
    defaultAnisotropy: -0.75,
    defaultHeightStrength: 0.85,
    defaultColors: ['#1d140d', '#422d1e', '#634631', '#87654a'],
    defaultRoughness: 0.88,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
  },
  {
    id: 'wood',
    label: 'Holzdielen & Maserung',
    re: /(holz[a-zäöüß]*|planke[n]?|diele[n]?|brett[a-zäöüß]*|parkett|eiche|mahagoni|walnuss|fichte|bambus|wood|plank|oak|timber)/i,
    priority: 9,
    kernel: 'blocks_grid',
    variant: 'planks',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.15,
    defaultHeightBlend: 0.65,
    defaultScale: 1.0,
    defaultWarp: 0.35,
    defaultAnisotropy: 0.7,
    defaultHeightStrength: 0.62,
    defaultColors: ['#26160b', '#5e391c', '#87552f', '#b37b4b'],
    defaultRoughness: 0.62,
    defaultMetallic: 0.02,
    defaultEmissive: 0,
  },
  {
    id: 'tiles',
    label: 'Keramik & Fliesen',
    re: /(fliese[n]?|keramik|kachel[n]?|porzellan|schachbrett|terrazzo|tile[s]?|ceramic|checker)/i,
    priority: 10,
    kernel: 'blocks_grid',
    variant: 'tiles',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.08,
    defaultHeightBlend: 0.75,
    defaultScale: 1.0,
    defaultWarp: 0.05,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.58,
    defaultColors: ['#2d323a', '#cfc9be', '#e8e4dc', '#f8f6f2'],
    defaultRoughness: 0.22,
    defaultMetallic: 0.05,
    defaultEmissive: 0,
  },
  {
    id: 'marble',
    label: 'Marmor / Quarz / Energie',
    re: /(marmor|onyx|jade|alabaster|edelstein|achat|nebel|galaxie|kosmos|plasma|aurora|marble|nebula|galaxy|cosmos)/i,
    priority: 9,
    kernel: 'soil_organic',
    variant: 'marble',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.35,
    defaultHeightBlend: 0.4,
    defaultScale: 1.0,
    defaultWarp: 0.75,
    defaultAnisotropy: 0.2,
    defaultHeightStrength: 0.32,
    defaultColors: ['#16181f', '#2f3440', '#cbd5e1', '#f8fafc'],
    defaultRoughness: 0.16,
    defaultMetallic: 0.1,
    defaultEmissive: 0,
  },
  {
    id: 'stained_glass',
    label: 'Kathedralen-Buntglas',
    re: /(buntglas|kirchenfenster|kathedrale|bleiglas|glasfenster|mosaik|stained\s*glass|mosaic)/i,
    priority: 11,
    kernel: 'voronoi_cells',
    variant: 'stained_glass',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.08,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0.1,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.6,
    defaultColors: ['#14161b', '#1d4ed8', '#dc2626', '#f59e0b', '#10b981', '#9333ea'],
    defaultRoughness: 0.12,
    defaultMetallic: 0.25,
    defaultEmissive: 0,
  },
  {
    id: 'ice_crystal',
    label: 'Eis & Kristall',
    re: /(gletscher|kristall|diamant|quarz|amethyst|eis\b|eis-?schicht|ice\b|crystal|glacier|diamond)/i,
    priority: 10,
    kernel: 'voronoi_cells',
    variant: 'crystal',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.5,
    defaultSoftness: 0.15,
    defaultHeightBlend: 0.75,
    defaultScale: 1.0,
    defaultWarp: 0.15,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.65,
    defaultColors: ['#0d2b4c', '#1e6396', '#56b2e0', '#d8f4ff'],
    defaultRoughness: 0.14,
    defaultMetallic: 0.12,
    defaultEmissive: 0,
  },

  // --- Tech, Metal, Fabric & Fantasy ---
  {
    id: 'circuit',
    label: 'Cyber-Platine / PCB',
    re: /(platine|schaltkreis|circuit|pcb|microchip|chip|cyberpunk|cyber|matrix|datenbahn|tron)/i,
    priority: 11,
    kernel: 'geometric_pattern',
    variant: 'circuit',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.08,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.62,
    defaultColors: ['#070b14', '#0f1c2e', '#234469', '#00f0ff', '#ff2e97', '#eab308'],
    defaultRoughness: 0.28,
    defaultMetallic: 0.65,
    defaultEmissive: 1.0,
  },
  {
    id: 'hex',
    label: 'Hexagon / Waben',
    re: /(wabe[n]?|bienenwabe|hexagon|hex\b|sechseck|honeycomb)/i,
    priority: 10,
    kernel: 'geometric_pattern',
    variant: 'hex',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.1,
    defaultHeightBlend: 0.75,
    defaultScale: 1.0,
    defaultWarp: 0,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.64,
    defaultColors: ['#101318', '#222933', '#3f4c5e', '#76869c'],
    defaultRoughness: 0.34,
    defaultMetallic: 0.62,
    defaultEmissive: 0,
  },
  {
    id: 'metal_panels',
    label: 'Metall & Panzerung',
    re: /(panzerung|raumschiff|mech|sci-?fi|blech|stahl|eisen|titan|aluminium|chrom|metall|kupfer-?platte|rüstung|armor|hull|steel|metal|iron|chrome)/i,
    priority: 8,
    kernel: 'blocks_grid',
    variant: 'panels',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.1,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0.05,
    defaultAnisotropy: 0.6,
    defaultHeightStrength: 0.62,
    defaultColors: ['#151920', '#384150', '#5e6b7d', '#9aa8ba'],
    defaultRoughness: 0.3,
    defaultMetallic: 0.88,
    defaultEmissive: 0,
  },
  {
    id: 'fabric',
    label: 'Stoff / Gewebe / Leder / Carbon',
    re: /(stoff|textil|gewebe|leinen|wolle|baumwolle|samt|seide|jeans|denim|teppich|strick|canvas|carbon|karbon|kevlar|leder|fell|fabric|cloth|linen|leather|carbon|fur)/i,
    priority: 9,
    kernel: 'fibers_grain',
    variant: 'weave',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.2,
    defaultHeightBlend: 0.55,
    defaultScale: 1.0,
    defaultWarp: 0.12,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.5,
    defaultColors: ['#1c202c', '#3b445e', '#5d6b8f', '#8d9cbd'],
    defaultRoughness: 0.82,
    defaultMetallic: 0.06,
    defaultEmissive: 0,
  },
  {
    id: 'scales',
    label: 'Schuppen & Chitin',
    re: /(schuppe[n]?|drache[n]?|reptil|schlange|fisch|chitin|dachziegel|scale[s]?|dragon|snake|shingles)/i,
    priority: 10,
    kernel: 'voronoi_cells',
    variant: 'scales',
    defaultOverlayMask: 'full',
    defaultCoverage: 1.0,
    defaultSoftness: 0.1,
    defaultHeightBlend: 0.78,
    defaultScale: 1.0,
    defaultWarp: 0.08,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.76,
    defaultColors: ['#141c18', '#1f4a37', '#327858', '#d4a72c'],
    defaultRoughness: 0.32,
    defaultMetallic: 0.38,
    defaultEmissive: 0,
  },

  // --- Weathering, Cracks, Emissive & Detail Overlays ---
  {
    id: 'rust',
    label: 'Rost & Patina',
    re: /(rost[a-zäöüß]*|korrod[a-zäöüß]*|oxid[a-zäöüß]*|patina|grünspan|rust[a-z]*|corrod[a-z]*)/i,
    priority: 10,
    kernel: 'soil_organic',
    variant: 'rust',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.4,
    defaultSoftness: 0.22,
    defaultHeightBlend: 0.62,
    defaultScale: 1.15,
    defaultWarp: 0.4,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.25,
    defaultColors: ['#4a1f0f', '#9c431c', '#c96624', '#e08d38'],
    defaultRoughness: 0.91,
    defaultMetallic: 0.04,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'kintsugi',
    label: 'Gold-Kintsugi Risse',
    re: /(kintsugi|gold[- ]?riss[a-zäöüß]*|goldene\s+risse|goldader[n]?|gold[- ]?vein[s]?)/i,
    priority: 12,
    kernel: 'veins_cracks',
    variant: 'kintsugi',
    defaultOverlayMask: 'veins',
    defaultCoverage: 0.38,
    defaultSoftness: 0.08,
    defaultHeightBlend: 0.8,
    defaultScale: 1.0,
    defaultWarp: 0.35,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.15,
    defaultColors: ['#9e6d10', '#d9a421', '#f7cb4d', '#fff0a8'],
    defaultRoughness: 0.16,
    defaultMetallic: 0.96,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'magma_glow',
    label: 'Glühende Adern / Magma / Neon',
    re: /(magma|lava|neon[- ]?ader|energie[- ]?ader|plasma[- ]?riss|leucht[a-zäöüß]*\s+riss|glüh[a-zäöüß]*\s+riss|glow[- ]?vein|glowing\s+crack)/i,
    priority: 12,
    kernel: 'veins_cracks',
    variant: 'glow_cracks',
    defaultOverlayMask: 'veins',
    defaultCoverage: 0.42,
    defaultSoftness: 0.1,
    defaultHeightBlend: 0.82,
    defaultScale: 1.0,
    defaultWarp: 0.4,
    defaultAnisotropy: 0,
    defaultHeightStrength: -0.45,
    defaultColors: ['#8c1d0a', '#ff4d00', '#ff9e1b', '#fff5cc'],
    defaultRoughness: 0.25,
    defaultMetallic: 0.05,
    defaultEmissive: 1.35,
    preferOverlay: true,
  },
  {
    id: 'cracks',
    label: 'Risse & Brüche',
    re: /(riss[a-zäöüß]*|gebrochen|gesprungen|spalte[n]?|brüchig|spröde|crack[a-z]*|fissure[s]?|shatter[a-z]*)/i,
    priority: 10,
    kernel: 'veins_cracks',
    variant: 'cracks',
    defaultOverlayMask: 'veins',
    defaultCoverage: 0.38,
    defaultSoftness: 0.08,
    defaultHeightBlend: 0.85,
    defaultScale: 1.0,
    defaultWarp: 0.38,
    defaultAnisotropy: 0,
    defaultHeightStrength: -0.5,
    defaultColors: ['#0c0d10', '#1e2026', '#3a3e47'],
    defaultRoughness: 0.95,
    defaultMetallic: 0.0,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'scratches',
    label: 'Kratzer & Abnutzung',
    re: /(kratzer|zerkratzt|abgenutzt|kampfspur[a-zäöüß]*|schramme[n]?|scratch[a-z]*|worn|edge\s*wear)/i,
    priority: 10,
    kernel: 'fibers_grain',
    variant: 'scratches',
    defaultOverlayMask: 'peaks',
    defaultCoverage: 0.36,
    defaultSoftness: 0.12,
    defaultHeightBlend: 0.55,
    defaultScale: 1.4,
    defaultWarp: 0.15,
    defaultAnisotropy: 0.85,
    defaultHeightStrength: -0.18,
    defaultColors: ['#9ca3af', '#d1d5db', '#f3f4f6'],
    defaultRoughness: 0.24,
    defaultMetallic: 0.85,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'stripes',
    label: 'Streifen & Markierungen',
    re: /(warnstreifen|streifen|hazard|rallye|markierung|linie[n]?|stripe[s]?)/i,
    priority: 10,
    kernel: 'geometric_pattern',
    variant: 'stripes',
    defaultOverlayMask: 'stripes',
    defaultCoverage: 0.45,
    defaultSoftness: 0.06,
    defaultHeightBlend: 0.65,
    defaultScale: 1.0,
    defaultWarp: 0.05,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.08,
    defaultColors: ['#18181b', '#eab308', '#facc15'],
    defaultRoughness: 0.42,
    defaultMetallic: 0.08,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'rivets',
    label: 'Nieten & Bolzen',
    re: /(niete[n]?|schraube[n]?|bolzen|verschraubt|rivet[s]?|bolt[s]?)/i,
    priority: 10,
    kernel: 'vector_stamps',
    variant: 'rivets',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.5,
    defaultSoftness: 0.05,
    defaultHeightBlend: 0.9,
    defaultScale: 1.0,
    defaultWarp: 0,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.55,
    defaultColors: ['#27272a', '#71717a', '#d4d4d8'],
    defaultRoughness: 0.28,
    defaultMetallic: 0.92,
    defaultEmissive: 0,
    preferOverlay: true,
  },
  {
    id: 'runes',
    label: 'Runen & Glyphen',
    re: /(rune[n]?|glyphe[n]?|symbol[e]?|inschrift|hieroglyph[a-zäöüß]*|sigil|arkan)/i,
    priority: 11,
    kernel: 'vector_stamps',
    variant: 'runes',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.48,
    defaultSoftness: 0.05,
    defaultHeightBlend: 0.85,
    defaultScale: 1.0,
    defaultWarp: 0,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.35,
    defaultColors: ['#0284c7', '#38bdf8', '#e0f2fe'],
    defaultRoughness: 0.22,
    defaultMetallic: 0.72,
    defaultEmissive: 1.15,
    preferOverlay: true,
  },
  {
    id: 'stars',
    label: 'Sterne & Glitzer',
    re: /(stern[a-zäöüß]*|funkel[a-zäöüß]*|glitzer[a-zäöüß]*|star[s]?|sparkle|glitter)/i,
    priority: 10,
    kernel: 'vector_stamps',
    variant: 'stars',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.5,
    defaultSoftness: 0.05,
    defaultHeightBlend: 0.7,
    defaultScale: 1.0,
    defaultWarp: 0,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.08,
    defaultColors: ['#93c5fd', '#e0e7ff', '#ffffff'],
    defaultRoughness: 0.2,
    defaultMetallic: 0.4,
    defaultEmissive: 1.25,
    preferOverlay: true,
  },
];

// ---------------------------------------------------------------------------
// Free-Form Clause-Splitting Prompt Compiler (Compiles ANY Prompt -> Layer Stack)
// ---------------------------------------------------------------------------

function splitPromptIntoClauses(prompt: string): string[] {
  const cleaned = prompt.trim();
  if (!cleaned) return ['Braune Erde', 'Grasstücke'];

  // Split on natural German & English composition connectors
  const rawParts = cleaned
    .split(
      /\s*(?:,|;|\+|\b(?:mit|und|auf|über|durchzogen\s+von|bedeckt\s+mit|voller|gespickt\s+mit|sowie|dazu|with|and|on\s+top\s+of|covered\s+in|covered\s+with|scattered\s+with|plus)\b)\s*/i,
    )
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  // Merge color-only or adjective-only fragments back into their parent clause
  // e.g. "Buntglas in blau", "rubinrot", "gold", "smaragdgrün" -> stay one clause!
  const merged: string[] = [];
  for (const part of rawParts) {
    const hasConcept = MATERIAL_CONCEPTS.some((c) => c.re.test(part));
    const hasColor = extractClauseColors(part).length > 0;
    const isShortModifier = !hasConcept && (hasColor || part.split(/\s+/).length <= 2);
    if (isShortModifier && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged.length > 0 ? merged : [cleaned];
}

function buildLayerFromClause(
  clause: string,
  index: number,
  options: TextureGenerateOptions,
): {layer: TextureLayerSpec; conceptId: string; detectedColors: {name: string; hex: string; role: string}[]} {
  const lower = clause.toLowerCase();
  const colors = extractClauseColors(clause);

  // Find best matching concept for this clause
  let bestConcept: ConceptBlueprint | null = null;
  let bestScore = 0;
  for (const c of MATERIAL_CONCEPTS) {
    if (c.re.test(lower)) {
      if (c.priority > bestScore) {
        bestScore = c.priority;
        bestConcept = c;
      }
    }
  }

  const isBaseLayer = index === 0 && !bestConcept?.preferOverlay;

  // Fallback for completely novel/unlisted material concepts (e.g., "geschmolzener Käse", "Schaumstoff", "Lava-Schleim")
  const concept: ConceptBlueprint = bestConcept ?? {
    id: 'custom_organic',
    label: clause.slice(0, 34),
    re: /.*/,
    priority: 1,
    kernel: /(gitter|streifen|muster|karo|grid|pattern)/i.test(lower)
      ? 'geometric_pattern'
      : /(faser|strich|gebürstet|haar|fell|geriffelt|brushed|fiber)/i.test(lower)
        ? 'fibers_grain'
        : /(scherben|zellen|waben|schuppen|blasen|bubbles|cells)/i.test(lower)
          ? 'voronoi_cells'
          : 'soil_organic',
    variant: /(blasen|bubbles|kruste|crust|käse|cheese)/i.test(lower) ? 'rock' : 'soil',
    defaultOverlayMask: 'patches',
    defaultCoverage: 0.45,
    defaultSoftness: 0.25,
    defaultHeightBlend: 0.6,
    defaultScale: 1.0,
    defaultWarp: 0.45,
    defaultAnisotropy: 0,
    defaultHeightStrength: 0.5,
    defaultColors: ['#2a2c33', '#525763', '#848b99', '#b8bfcc'],
    defaultRoughness: 0.65,
    defaultMetallic: 0.08,
    defaultEmissive: 0,
  };

  // Resolve colors for THIS specific layer
  let layerColors = [...concept.defaultColors];
  if (colors.length === 1) {
    // Keep stained glass / circuit multi-color richness if needed, otherwise tint cleanly around mentioned color
    layerColors = buildRampFromBaseColor(colors[0].rgb);
  } else if (colors.length === 2) {
    layerColors = buildRampFromBaseColor(colors[0].rgb, colors[1].rgb);
  } else if (colors.length >= 3) {
    const darkLead = concept.variant === 'stained_glass' ? '#14161b' : rgbToHex(shiftColor(colors[0].rgb, 0, 0.05, -0.22));
    layerColors = [darkLead, ...colors.slice(0, 5).map((c) => c.hex)];
  }

  // Mask mode resolution from German/English spatial & distribution cues
  let maskMode: TextureLayerMaskMode = isBaseLayer ? 'full' : concept.defaultOverlayMask;
  if (!isBaseLayer) {
    if (/(fugen|ritzen|spalten|vertiefung|crevice|grout|crack)/i.test(lower)) {
      maskMode = 'crevices';
    } else if (/(spitzen|oben|kanten|peaks|edges|top)/i.test(lower)) {
      maskMode = 'peaks';
    } else if (/(stück|stücke|stücken|fleck|flecken|büschel|fetzen|stellen|insel|patch|tuft|spot|clump)/i.test(lower)) {
      maskMode = 'patches';
    } else if (/(adern|risse|linien|vein|crack)/i.test(lower)) {
      maskMode = 'veins';
    } else if (/(streifen|band|stripe)/i.test(lower)) {
      maskMode = 'stripes';
    }
  }

  // Coverage & scale modifiers from natural adjectives
  let coverage = isBaseLayer ? 1.0 : concept.defaultCoverage;
  if (!isBaseLayer) {
    if (/(viel|dicht|stark|großflächig|voll|überall|heavy|dense|thick|lots)/i.test(lower)) {
      coverage = clamp(coverage + 0.24, 0.2, 0.9);
    } else if (/(wenig|leicht|einzeln|spärlich|kleine\s+stellen|dezent|subtle|light|few|sparse)/i.test(lower)) {
      coverage = clamp(coverage - 0.18, 0.14, 0.75);
    }
  }

  let scale = concept.defaultScale;
  if (/(klein|fein|winzig|micro|tiny|small|fine)/i.test(lower)) {
    scale = clamp(scale * 1.55, 0.4, 8);
  } else if (/(groß|grob|riesig|breit|large|big|coarse|wide)/i.test(lower)) {
    scale = clamp(scale * 0.65, 0.4, 8);
  }

  // Physical material modifiers per clause
  let roughness = concept.defaultRoughness;
  let metallic = concept.defaultMetallic;
  let emissive = concept.defaultEmissive;

  if (/(glänzend|poliert|lackiert|spiegelnd|glossy|shiny|polished)/i.test(lower)) {
    roughness = Math.min(roughness, 0.14);
  }
  if (/(matt|rau|trocken|staubig|matte|rough|dry|dusty)/i.test(lower)) {
    roughness = Math.max(roughness, 0.84);
  }
  if (/(feucht|nass|damp|wet)/i.test(lower) && concept.id !== 'puddles') {
    roughness = Math.min(roughness, 0.36);
    layerColors = layerColors.map((h) => rgbToHex(shiftColor(hexToRgb(h, [100, 100, 100]), 0, 0.04, -0.09)));
  }
  if (/(metall|stahl|chrom|gold|silber|kupfer|bronze|messing|metal|metallic)/i.test(lower) || colors.some((c) => c.isMetallic)) {
    metallic = Math.max(metallic, 0.82);
    roughness = Math.min(roughness, 0.34);
  }
  if (/(leucht|glüh|neon|glow|emissiv|magma|lava|plasma|radioaktiv|magisch|arkan)/i.test(lower)) {
    emissive = Math.max(emissive, 1.15);
  }
  if (/(trocken|verwelkt|herbst|braun|gelb|dry|dead|autumn)/i.test(lower) && concept.id === 'grass') {
    layerColors = ['#3d3318', '#6b5e27', '#9c8c38', '#c4b454'];
  }

  // Apply global user PBR offsets
  if (typeof options.metallicBoost === 'number') {
    metallic = clamp(metallic + options.metallicBoost, 0, 1);
  }
  if (typeof options.roughnessOffset === 'number') {
    roughness = clamp(roughness + options.roughnessOffset, 0.04, 0.98);
  }
  if (emissive > 0 && typeof options.emissiveIntensity === 'number') {
    emissive = clamp(emissive * Math.max(0.2, options.emissiveIntensity), 0, 2);
  }

  // Friendly concise German display name
  const displayName =
    bestConcept
      ? colors.length > 0 && colors.length <= 2
        ? `${colors[0].name} · ${concept.label}`
        : concept.label
      : clause.slice(0, 32);

  const layer: TextureLayerSpec = {
    id: `layer_${index}_${concept.id}`,
    name: displayName,
    enabled: true,
    kernel: concept.kernel,
    variant: concept.variant,
    maskMode,
    coverage: Number(coverage.toFixed(2)),
    maskSoftness: concept.defaultSoftness,
    heightBlend: concept.defaultHeightBlend,
    scale: Number(scale.toFixed(2)),
    warp: concept.defaultWarp,
    anisotropy: concept.defaultAnisotropy,
    heightStrength: concept.defaultHeightStrength,
    colors: layerColors,
    roughness: Number(roughness.toFixed(2)),
    metallic: Number(metallic.toFixed(2)),
    emissive: Number(emissive.toFixed(2)),
    seedOffset: index * 37 + 11,
  };

  return {
    layer,
    conceptId: concept.id,
    detectedColors: colors.map((c) => ({
      name: c.name,
      hex: c.hex,
      role: isBaseLayer ? 'base' : concept.id,
    })),
  };
}

export function compilePromptToLayerGraph(options: TextureGenerateOptions): {
  layers: TextureLayerSpec[];
  analysis: TexturePromptAnalysis;
} {
  // If user passed an explicit custom layer stack from the UI Layer Editor, use it directly!
  if (Array.isArray(options.layers) && options.layers.length > 0) {
    const enabledLayers = options.layers.filter((l) => l.enabled);
    const active = enabledLayers.length > 0 ? enabledLayers : options.layers;
    const hasEmissive = active.some((l) => l.emissive > 0.05);
    const avgMet = active.reduce((s, l) => s + l.metallic, 0) / active.length;
    const avgRough = active.reduce((s, l) => s + l.roughness, 0) / active.length;
    const base = active[0];
    return {
      layers: options.layers,
      analysis: {
        baseMaterial: base.kernel,
        baseMaterialLabel: active.map((l) => l.name).join(' + '),
        clauses: active.map((l) => l.name),
        detectedColors: [],
        activeLayers: [],
        layerSummaries: active.map((l) => ({
          name: l.name,
          kernel: l.kernel,
          maskMode: l.maskMode,
          colors: l.colors,
        })),
        traits: [
          `${active.length} aktive Ebenen`,
          hasEmissive ? 'Emissive aktiv' : 'PBR Material',
        ],
        hasEmissive,
        metallicHint: Number(avgMet.toFixed(2)),
        roughnessHint: Number(avgRough.toFixed(2)),
        summary: `${active.length} Ebenen: ${active.map((l) => l.name).join(' + ')}`,
      },
    };
  }

  const prompt = (options.prompt || '').trim();
  const clauses = splitPromptIntoClauses(prompt);
  const compiledLayers: TextureLayerSpec[] = [];
  const allDetectedColors: {name: string; hex: string; role: string}[] = [];
  const usedConceptIds = new Set<string>();

  for (let i = 0; i < clauses.length; i++) {
    const built = buildLayerFromClause(clauses[i], compiledLayers.length, options);
    compiledLayers.push(built.layer);
    usedConceptIds.add(built.conceptId);
    allDetectedColors.push(...built.detectedColors);
  }

  // If the first clause was an overlay-only concept (e.g., "Rostige Risse"), insert a natural base layer underneath
  if (compiledLayers.length > 0 && compiledLayers[0].maskMode !== 'full') {
    compiledLayers[0].maskMode = 'full';
    compiledLayers[0].coverage = 1.0;
  }

  // Enrich soil/earth base with subtle embedded micro-pebbles when not explicitly added, for tactile realism!
  if (usedConceptIds.has('soil') && !usedConceptIds.has('pebbles') && compiledLayers.length < 5) {
    compiledLayers.push({
      id: `layer_auto_soil_grit`,
      name: 'Feine Erd-Kiesel (Detail)',
      enabled: true,
      kernel: 'pebbles_scatter',
      variant: 'grit',
      maskMode: 'patches',
      coverage: 0.22,
      maskSoftness: 0.14,
      heightBlend: 0.72,
      scale: 1.75,
      warp: 0.2,
      anisotropy: 0,
      heightStrength: 0.38,
      colors: ['#2e241b', '#524437', '#756657', '#968778'],
      roughness: 0.88,
      metallic: 0.02,
      emissive: 0,
      seedOffset: 173,
    });
  }

  // Ensure rain/puddles sit at the VERY TOP of the layer stack so water coats soil, grass & stone naturally!
  compiledLayers.sort((a, b) => {
    const aWet = a.kernel === 'puddles_wet' ? 1 : 0;
    const bWet = b.kernel === 'puddles_wet' ? 1 : 0;
    return aWet - bWet;
  });

  // Legacy overlay toggles support (if user clicked quick overlay buttons)
  const legacyMap: Record<TextureOverlayLayer, string> = {
    moss: 'Moos',
    rust: 'Rost',
    cracks: 'Risse',
    gold_kintsugi: 'Gold-Kintsugi',
    wet: 'Regen-Pfützen',
    snow: 'Schnee',
    scratches: 'Kratzer',
    dirt: 'Schmutz',
    rivets: 'Nieten',
    glow_veins: 'Glühende Neon-Adern',
    runes: 'Runen',
    petals: 'Kirschblüten',
    stripes: 'Warnstreifen',
    stars: 'Sterne',
  };
  if (Array.isArray(options.overlays)) {
    for (const ov of options.overlays) {
      if (!usedConceptIds.has(ov)) {
        const extra = buildLayerFromClause(legacyMap[ov], compiledLayers.length, options);
        extra.layer.maskMode = extra.layer.maskMode === 'full' ? 'patches' : extra.layer.maskMode;
        compiledLayers.push(extra.layer);
      }
    }
  }

  // Optional global palette override (maps colors cleanly across layers)
  const validPalette = (options.palette || []).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c));
  if (validPalette.length >= 4 && compiledLayers.length > 0) {
    compiledLayers[0].colors = validPalette.slice(0, Math.min(4, validPalette.length));
    for (let li = 1; li < compiledLayers.length; li++) {
      const start = Math.min(validPalette.length - 2, 2 + (li - 1) * 2);
      const slice = validPalette.slice(start, start + 3);
      if (slice.length >= 2) {
        const baseRgb = hexToRgb(slice[0], [90, 90, 90]);
        const secondRgb = hexToRgb(slice[1], [140, 140, 140]);
        compiledLayers[li].colors = buildRampFromBaseColor(baseRgb, secondRgb);
      }
    }
  }

  const hasEmissive = compiledLayers.some((l) => l.enabled && l.emissive > 0.05);
  const avgMet = compiledLayers.reduce((s, l) => s + l.metallic, 0) / Math.max(1, compiledLayers.length);
  const avgRough = compiledLayers.reduce((s, l) => s + l.roughness, 0) / Math.max(1, compiledLayers.length);

  const traits: string[] = [
    `${compiledLayers.length} Layer komponiert`,
    options.seamless ? 'H+V Seamless' : 'Einzelbild',
  ];
  if (hasEmissive) traits.push('Emissive aktiv');
  if (avgMet > 0.45) traits.push('Metallisch');
  if (avgRough < 0.25) traits.push('Glänzend');
  else if (avgRough > 0.78) traits.push('Matt / Organisch');

  const analysis: TexturePromptAnalysis = {
    baseMaterial: compiledLayers[0]?.kernel || 'soil_organic',
    baseMaterialLabel: compiledLayers.map((l) => l.name).join(' + '),
    clauses,
    detectedColors: allDetectedColors,
    activeLayers: [],
    layerSummaries: compiledLayers.map((l) => ({
      name: l.name,
      kernel: l.kernel,
      maskMode: l.maskMode,
      colors: l.colors,
    })),
    traits,
    hasEmissive,
    metallicHint: Number(avgMet.toFixed(2)),
    roughnessHint: Number(avgRough.toFixed(2)),
    summary: compiledLayers.map((l) => l.name).join(' + '),
  };

  return {layers: compiledLayers, analysis};
}

// ---------------------------------------------------------------------------
// Seamless 3x3 Vector / Organic Stamp Rasterizers (Grass Tufts, Pebbles, Leaves, etc.)
// ---------------------------------------------------------------------------

function wrap3x3(size: number, content: string): string {
  const parts: string[] = [];
  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      parts.push(`<g transform="translate(${ox * size} ${oy * size})">${content}</g>`);
    }
  }
  return parts.join('');
}

interface StampBuffers {
  colorRgba: Buffer;
  heightMask: Buffer;
  emissiveRgba: Buffer;
}

/**
 * Generates high-detail 3x3 seamlessly tiled organic grass blade tufts!
 * Places clusters inside the organic patch field so "Braune Erde mit Grasstücken"
 * has genuine crisp individual curved blades poking out of rich soil!
 */
async function rasterizeGrassTuftsLayer(
  size: number,
  layer: TextureLayerSpec,
  noise: ToroidalNoise,
  seed: number,
  globalScale: number,
  seamless: boolean,
): Promise<StampBuffers> {
  const rng = mulberry32((seed + layer.seedOffset * 997) >>> 0);
  const stops = layer.colors.map((c) => hexToRgb(c, [58, 112, 36]));
  const darkRootHex = rgbToHex(shiftColor(stops[0], 0, 0.05, -0.14));
  const midHex = rgbToHex(stops[Math.min(1, stops.length - 1)]);
  const brightHex = rgbToHex(stops[Math.min(2, stops.length - 1)]);
  const tipHex = rgbToHex(stops[stops.length - 1]);
  const strawHex = rgbToHex(mixRgb(stops[stops.length - 1], [176, 152, 74], 0.55));

  const patchFreq = Math.max(1.2, globalScale * layer.scale * 0.78);
  const threshold = clamp(1 - layer.coverage, 0.08, 0.88);
  const isFull = layer.maskMode === 'full';

  // Generate organic clump centers that respect the toroidal patch noise
  const targetClumps = Math.round((isFull ? 220 : 165) * clamp(layer.coverage * 1.45, 0.35, 1.8));
  const colorElems: string[] = [];
  const heightElems: string[] = [];

  const scaleFactor = (size / 512) / Math.max(0.55, Math.sqrt(layer.scale));
  let placed = 0;
  let attempts = 0;

  while (placed < targetClumps && attempts < targetClumps * 6) {
    attempts++;
    const u = rng();
    const v = rng();
    const patchVal = noise.fbm(u, v, patchFreq, 3, seamless, layer.seedOffset + 19);
    if (!isFull && patchVal < threshold - 0.05) continue;

    placed++;
    const cx = u * size;
    const cy = v * size;
    const density = isFull ? 1 : smoothstep(threshold - 0.05, threshold + 0.25, patchVal);
    const bladeCount = Math.round(lerp(7, 18, density));
    const clumpR = (10 + rng() * 14) * scaleFactor * (0.75 + density * 0.55);

    // Subtle dark contact shadow under each grass tuft
    colorElems.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(clumpR * 0.52).toFixed(1)}" fill="${darkRootHex}" opacity="0.58"/>`,
    );
    heightElems.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(clumpR * 0.48).toFixed(1)}" fill="#777777" opacity="0.55"/>`,
    );

    // Radiating curved tapered grass blades
    for (let b = 0; b < bladeCount; b++) {
      const ang = (b / bladeCount) * Math.PI * 2 + (rng() - 0.5) * 0.55;
      const len = clumpR * (0.55 + rng() * 0.85);
      const curve = (rng() - 0.5) * len * 0.65;
      const baseW = Math.max(1.2, (1.4 + rng() * 1.7) * scaleFactor);

      const bx = cx + (rng() - 0.5) * clumpR * 0.32;
      const by = cy + (rng() - 0.5) * clumpR * 0.32;
      const tx = bx + Math.cos(ang) * len;
      const ty = by + Math.sin(ang) * len;
      const perpX = -Math.sin(ang);
      const perpY = Math.cos(ang);
      const mx = (bx + tx) * 0.5 + perpX * curve;
      const my = (by + ty) * 0.5 + perpY * curve;

      const p1x = bx + perpX * baseW;
      const p1y = by + perpY * baseW;
      const p2x = bx - perpX * baseW;
      const p2y = by - perpY * baseW;

      const d = `M ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)} Q ${(mx - perpX * baseW * 0.35).toFixed(1)} ${(my - perpY * baseW * 0.35).toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)} Z`;

      const rPick = rng();
      const col = rPick < 0.14 ? strawHex : rPick < 0.45 ? midHex : rPick < 0.8 ? brightHex : tipHex;
      colorElems.push(`<path d="${d}" fill="${col}" opacity="${(0.84 + rng() * 0.16).toFixed(2)}"/>`);
      heightElems.push(`<path d="${d}" fill="#ffffff" opacity="${(0.65 + rng() * 0.35).toFixed(2)}"/>`);
    }
  }

  const wrap = (elems: string[]) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${seamless ? wrap3x3(size, elems.join('')) : elems.join('')}</svg>`;

  const [colorRgba, heightMask] = await Promise.all([
    sharp(Buffer.from(wrap(colorElems))).ensureAlpha().raw().toBuffer(),
    sharp(Buffer.from(wrap(heightElems))).grayscale().raw().toBuffer(),
  ]);

  return {
    colorRgba,
    heightMask,
    emissiveRgba: Buffer.alloc(size * size * 4, 0),
  };
}

/**
 * Generates seamless 3x3 scattered multi-tone 3D-shaded pebbles / gravel / stones!
 */
async function rasterizePebblesLayer(
  size: number,
  layer: TextureLayerSpec,
  seed: number,
  seamless: boolean,
): Promise<StampBuffers> {
  const rng = mulberry32((seed + layer.seedOffset * 613) >>> 0);
  const stops = layer.colors.map((c) => hexToRgb(c, [110, 106, 100]));
  const isGrit = layer.variant === 'grit';
  const count = Math.round((isGrit ? 220 : 140) * clamp(layer.coverage * 1.5, 0.3, 1.8));
  const scaleFactor = (size / 512) / Math.max(0.5, layer.scale);

  const colorElems: string[] = [];
  const heightElems: string[] = [];

  for (let i = 0; i < count; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const rx = (isGrit ? 2.2 + rng() * 4.5 : 4.5 + rng() * 11.5) * scaleFactor;
    const ry = rx * (0.62 + rng() * 0.42);
    const rot = rng() * 360;
    const baseCol = sampleMultiStopPalette(stops, rng());
    const darkHex = rgbToHex(shiftColor(baseCol, 0, 0.04, -0.22));
    const fillHex = rgbToHex(baseCol);
    const hiHex = rgbToHex(shiftColor(baseCol, 0, -0.05, 0.16));

    // Irregular organic polygon around ellipse for realistic stone silhouette
    const pts: string[] = [];
    const verts = 7;
    for (let k = 0; k < verts; k++) {
      const a = (k / verts) * Math.PI * 2;
      const jitter = 0.8 + rng() * 0.35;
      const px = Math.cos(a) * rx * jitter;
      const py = Math.sin(a) * ry * jitter;
      pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
    }
    const tr = `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${rot.toFixed(1)})`;

    colorElems.push(
      `<g transform="${tr}">` +
        `<polygon points="${pts.join(' ')}" fill="${darkHex}" transform="translate(1.2 1.4)" opacity="0.65"/>` +
        `<polygon points="${pts.join(' ')}" fill="${fillHex}"/>` +
        `<ellipse cx="${(-rx * 0.18).toFixed(1)}" cy="${(-ry * 0.18).toFixed(1)}" rx="${(rx * 0.45).toFixed(1)}" ry="${(ry * 0.35).toFixed(1)}" fill="${hiHex}" opacity="0.48"/>` +
        `</g>`,
    );
    heightElems.push(
      `<g transform="${tr}">` +
        `<polygon points="${pts.join(' ')}" fill="#b8b8b8"/>` +
        `<ellipse cx="0" cy="0" rx="${(rx * 0.62).toFixed(1)}" ry="${(ry * 0.55).toFixed(1)}" fill="#ffffff" opacity="0.85"/>` +
        `</g>`,
    );
  }

  const wrap = (elems: string[]) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${seamless ? wrap3x3(size, elems.join('')) : elems.join('')}</svg>`;

  const [colorRgba, heightMask] = await Promise.all([
    sharp(Buffer.from(wrap(colorElems))).ensureAlpha().raw().toBuffer(),
    sharp(Buffer.from(wrap(heightElems))).grayscale().raw().toBuffer(),
  ]);

  return {
    colorRgba,
    heightMask,
    emissiveRgba: Buffer.alloc(size * size * 4, 0),
  };
}

/**
 * Generates seamless 3x3 vector stamps for leaves, petals, runes, rivets, stars
 */
async function rasterizeVectorStampsLayer(
  size: number,
  layer: TextureLayerSpec,
  seed: number,
  seamless: boolean,
): Promise<StampBuffers> {
  const rng = mulberry32((seed + layer.seedOffset * 733) >>> 0);
  const stops = layer.colors.map((c) => hexToRgb(c, [180, 180, 180]));
  const scaleFactor = (size / 512) / Math.max(0.5, layer.scale);
  const colorElems: string[] = [];
  const heightElems: string[] = [];
  const emissiveElems: string[] = [];

  const variant = layer.variant || 'leaves';

  if (variant === 'leaves') {
    const count = Math.round(65 * clamp(layer.coverage * 1.6, 0.35, 1.8));
    for (let i = 0; i < count; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (9 + rng() * 14) * scaleFactor;
      const rot = rng() * 360;
      const col = sampleMultiStopPalette(stops, rng());
      const fill = rgbToHex(col);
      const vein = rgbToHex(shiftColor(col, 0, 0, -0.18));
      const d = `M 0 ${(-r).toFixed(1)} C ${(r * 0.72).toFixed(1)} ${(-r * 0.35).toFixed(1)}, ${(r * 0.62).toFixed(1)} ${(r * 0.55).toFixed(1)}, 0 ${r.toFixed(1)} C ${(-r * 0.62).toFixed(1)} ${(r * 0.55).toFixed(1)}, ${(-r * 0.72).toFixed(1)} ${(-r * 0.35).toFixed(1)}, 0 ${(-r).toFixed(1)} Z`;
      const tr = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)})`;
      colorElems.push(
        `<g transform="${tr}" opacity="0.92">` +
          `<path d="${d}" fill="${fill}"/>` +
          `<line x1="0" y1="${(-r * 0.85).toFixed(1)}" x2="0" y2="${(r * 0.95).toFixed(1)}" stroke="${vein}" stroke-width="${Math.max(1, r * 0.08).toFixed(1)}"/>` +
          `</g>`,
      );
      heightElems.push(`<path d="${d}" transform="${tr}" fill="#d8d8d8" opacity="0.8"/>`);
    }
  } else if (variant === 'petals') {
    const count = Math.round(40 * clamp(layer.coverage * 1.5, 0.35, 1.8));
    for (let i = 0; i < count; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (10 + rng() * 14) * scaleFactor;
      const rot = rng() * 360;
      const col = stops[i % stops.length];
      const fill = rgbToHex(col);
      const center = rgbToHex(mixRgb(col, [255, 224, 102], 0.65));
      if (i % 3 === 0) {
        let blossom = '';
        for (let p = 0; p < 5; p++) {
          blossom += `<ellipse cx="0" cy="${(-r * 0.6).toFixed(1)}" rx="${(r * 0.35).toFixed(1)}" ry="${(r * 0.55).toFixed(1)}" transform="rotate(${p * 72})" fill="${fill}"/>`;
        }
        blossom += `<circle cx="0" cy="0" r="${(r * 0.24).toFixed(1)}" fill="${center}"/>`;
        colorElems.push(`<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)})" opacity="0.92">${blossom}</g>`);
        heightElems.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 0.9).toFixed(1)}" fill="#ffffff" opacity="0.62"/>`);
      } else {
        const d = `M 0 ${(-r).toFixed(1)} C ${(r * 0.68).toFixed(1)} ${(-r * 0.4).toFixed(1)}, ${(r * 0.5).toFixed(1)} ${(r * 0.6).toFixed(1)}, 0 ${r.toFixed(1)} C ${(-r * 0.5).toFixed(1)} ${(r * 0.6).toFixed(1)}, ${(-r * 0.68).toFixed(1)} ${(-r * 0.4).toFixed(1)}, 0 ${(-r).toFixed(1)} Z`;
        const tr = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)})`;
        colorElems.push(`<path d="${d}" transform="${tr}" fill="${fill}" opacity="0.9"/>`);
        heightElems.push(`<path d="${d}" transform="${tr}" fill="#d0d0d0" opacity="0.58"/>`);
      }
    }
  } else if (variant === 'rivets') {
    const grid = Math.max(2, Math.round(4 * layer.scale));
    const step = size / grid;
    const r = Math.max(3, size * 0.0095);
    const darkHex = rgbToHex(stops[0]);
    const midHex = rgbToHex(stops[stops.length - 1]);
    for (let gx = 0; gx < grid; gx++) {
      for (let gy = 0; gy < grid; gy++) {
        for (const [ox, oy] of [
          [0.1, 0.1],
          [0.9, 0.1],
          [0.1, 0.9],
          [0.9, 0.9],
        ]) {
          const cx = (gx + ox) * step;
          const cy = (gy + oy) * step;
          colorElems.push(
            `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 1.3).toFixed(1)}" fill="${darkHex}" opacity="0.72"/>` +
              `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${midHex}"/>`,
          );
          heightElems.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#ffffff"/>`);
        }
      }
    }
  } else if (variant === 'runes') {
    const glyphs = [
      'M 0 -22 L 0 22 M 0 -22 L 13 -8 L 0 4 M 0 -4 L -11 10',
      'M -12 -20 L 12 20 M 12 -20 L -12 20 M 0 -24 L 0 24',
      'M 0 -22 L 14 0 L 0 22 L -14 0 Z M 0 -10 L 0 10',
      'M -12 -20 L -12 20 M -12 -18 L 12 -6 L -12 6 L 12 20',
      'M -14 -16 L 0 -24 L 14 -16 M 0 -24 L 0 22 M -10 8 L 10 8',
      'M -12 20 L 0 -22 L 12 20 M -8 4 L 8 4',
    ];
    const mainHex = rgbToHex(stops[Math.min(1, stops.length - 1)]);
    const glowHex = rgbToHex(stops[stops.length - 1]);
    const count = Math.round(14 * clamp(layer.coverage * 1.4, 0.4, 1.8));
    for (let i = 0; i < count; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const sc = (0.75 + rng() * 0.9) * scaleFactor;
      const rot = (rng() - 0.5) * 44;
      const g = glyphs[Math.floor(rng() * glyphs.length)];
      const sw = (2.6 / Math.max(0.5, sc)).toFixed(2);
      const tr = `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)}) scale(${sc.toFixed(2)})`;
      colorElems.push(`<path d="${g}" transform="${tr}" fill="none" stroke="${mainHex}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="0.94"/>`);
      heightElems.push(`<path d="${g}" transform="${tr}" fill="none" stroke="#ffffff" stroke-width="${sw}" stroke-linecap="round"/>`);
      if (layer.emissive > 0.05) {
        emissiveElems.push(
          `<path d="${g}" transform="${tr}" fill="none" stroke="${mainHex}" stroke-width="${(Number(sw) * 2.2).toFixed(2)}" stroke-linecap="round" opacity="0.45"/>` +
            `<path d="${g}" transform="${tr}" fill="none" stroke="${glowHex}" stroke-width="${sw}" stroke-linecap="round"/>`,
        );
      }
    }
  } else {
    // stars
    const count = Math.round(70 * clamp(layer.coverage * 1.5, 0.4, 2.0));
    for (let i = 0; i < count; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (1.2 + Math.pow(rng(), 2.2) * 5.0) * scaleFactor;
      const col = rgbToHex(stops[i % stops.length]);
      const shape =
        r > 3.0
          ? `<path d="M ${x.toFixed(1)} ${(y - r * 2.1).toFixed(1)} L ${(x + r * 0.45).toFixed(1)} ${(y - r * 0.45).toFixed(1)} L ${(x + r * 2.1).toFixed(1)} ${y.toFixed(1)} L ${(x + r * 0.45).toFixed(1)} ${(y + r * 0.45).toFixed(1)} L ${x.toFixed(1)} ${(y + r * 2.1).toFixed(1)} L ${(x - r * 0.45).toFixed(1)} ${(y + r * 0.45).toFixed(1)} L ${(x - r * 2.1).toFixed(1)} ${y.toFixed(1)} L ${(x - r * 0.45).toFixed(1)} ${(y - r * 0.45).toFixed(1)} Z" fill="${col}"/>`
          : `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${col}"/>`;
      colorElems.push(shape);
      if (layer.emissive > 0.05) emissiveElems.push(shape);
    }
  }

  const wrap = (elems: string[]) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${seamless ? wrap3x3(size, elems.join('')) : elems.join('')}</svg>`;

  const raster = async (elems: string[], ch: 4 | 1): Promise<Buffer> => {
    if (elems.length === 0) return Buffer.alloc(size * size * ch, 0);
    return ch === 4
      ? sharp(Buffer.from(wrap(elems))).ensureAlpha().raw().toBuffer()
      : sharp(Buffer.from(wrap(elems))).grayscale().raw().toBuffer();
  };

  const [colorRgba, heightMask, emissiveRgba] = await Promise.all([
    raster(colorElems, 4),
    raster(heightElems, 1),
    raster(emissiveElems, 4),
  ]);

  return {colorRgba, heightMask, emissiveRgba};
}

// ---------------------------------------------------------------------------
// Per-Layer Procedural Kernel Evaluator & Height-Based Multi-Layer Compositor
// ---------------------------------------------------------------------------

interface LayerEval {
  r: number;
  g: number;
  b: number;
  height: number; // 0..1
  roughness: number;
  metallic: number;
  emissiveR: number;
  emissiveG: number;
  emissiveB: number;
  /** Inherent structural mask (e.g. crack line, stripe, stamp alpha) 0..1 */
  alpha: number;
}

function evalLayerKernel(
  layer: TextureLayerSpec,
  stops: RGB[],
  u: number,
  v: number,
  noise: ToroidalNoise,
  globalScale: number,
  detail: number,
  seamless: boolean,
  prevHeight: number,
  stampBuf: StampBuffers | null,
  pixelIdx: number,
): LayerEval {
  const sc = Math.max(0.5, globalScale * layer.scale);
  const off = layer.seedOffset;
  const oct = detail > 0.65 ? 4 : 3;
  const c0 = stops[0] || [40, 40, 40];
  const cLast = stops[stops.length - 1] || [200, 200, 200];

  // 1. Stamp-assisted kernels (grass_tufts, pebbles_scatter, vector_stamps)
  if (layer.kernel === 'grass_tufts' && stampBuf) {
    const i4 = pixelIdx * 4;
    const bladeAlpha = stampBuf.colorRgba[i4 + 3] / 255;
    const bladeH = stampBuf.heightMask[pixelIdx] / 255;
    // Soft organic moss/turf base beneath grass tufts so clusters look full and natural
    const turfFine = noise.fbm(u, v, sc * 8.5, 3, seamless, off + 7);
    const turfPatch = noise.fbm(u, v, sc * 0.78, 3, seamless, off + 19);
    const turfBaseAlpha =
      layer.maskMode === 'full'
        ? 0.92
        : smoothstep(clamp(1 - layer.coverage, 0.08, 0.88), clamp(1 - layer.coverage + 0.16, 0.2, 0.98), turfPatch) * 0.82;
    const turfCol = sampleMultiStopPalette(stops, clamp(turfFine * 0.75 + 0.1, 0, 1));
    const r = lerp(turfCol[0], stampBuf.colorRgba[i4], bladeAlpha);
    const g = lerp(turfCol[1], stampBuf.colorRgba[i4 + 1], bladeAlpha);
    const b = lerp(turfCol[2], stampBuf.colorRgba[i4 + 2], bladeAlpha);
    const alpha = clamp(Math.max(turfBaseAlpha, bladeAlpha), 0, 1);
    const h = clamp(0.38 + turfFine * 0.22 + bladeH * 0.42, 0, 1);
    return {
      r,
      g,
      b,
      height: h,
      roughness: clamp(layer.roughness + (0.5 - bladeH) * 0.14, 0.35, 0.96),
      metallic: layer.metallic,
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha,
    };
  }

  if ((layer.kernel === 'pebbles_scatter' || layer.kernel === 'vector_stamps') && stampBuf) {
    const i4 = pixelIdx * 4;
    const a = stampBuf.colorRgba[i4 + 3] / 255;
    const hm = stampBuf.heightMask[pixelIdx] / 255;
    const ea = stampBuf.emissiveRgba[i4 + 3] / 255;
    return {
      r: stampBuf.colorRgba[i4],
      g: stampBuf.colorRgba[i4 + 1],
      b: stampBuf.colorRgba[i4 + 2],
      height: clamp(0.42 + hm * 0.55, 0, 1),
      roughness: layer.roughness,
      metallic: layer.metallic,
      emissiveR: ea > 0.01 ? stampBuf.emissiveRgba[i4] * ea * Math.max(0.5, layer.emissive) : 0,
      emissiveG: ea > 0.01 ? stampBuf.emissiveRgba[i4 + 1] * ea * Math.max(0.5, layer.emissive) : 0,
      emissiveB: ea > 0.01 ? stampBuf.emissiveRgba[i4 + 2] * ea * Math.max(0.5, layer.emissive) : 0,
      alpha: a,
    };
  }

  // 2. Puddles & Wetness kernel (height-basin pooling + realistic wet darkening)
  if (layer.kernel === 'puddles_wet') {
    const pNoise = noise.fbm(u, v, sc * 1.4, 3, seamless, off + 31);
    const basin = pNoise * 0.62 + (1 - prevHeight) * 0.48;
    const threshold = clamp(1 - layer.coverage, 0.12, 0.88);
    const puddle = smoothstep(threshold, threshold + Math.max(0.06, layer.maskSoftness * 0.35), basin);
    return {
      r: c0[0],
      g: c0[1],
      b: c0[2],
      height: 0.42,
      roughness: layer.roughness,
      metallic: layer.metallic,
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: puddle,
    };
  }

  // 3. Veins / Cracks / Kintsugi / Magma fissures
  if (layer.kernel === 'veins_cracks') {
    const wx = (noise.fbm(u, v, sc * 2.2, 3, seamless, off + 13) - 0.5) * 0.16 * (0.4 + layer.warp);
    const wy = (noise.fbm(u, v, sc * 2.2, 3, seamless, off + 47) - 0.5) * 0.16 * (0.4 + layer.warp);
    const vor = noise.voronoi(
      fract(u + wx + 1),
      fract(v + wy + 1),
      Math.max(2, Math.round(sc * 1.7)),
      Math.max(2, Math.round(sc * 1.7)),
      0.92,
      seamless,
      off + 71,
    );
    const width = 0.025 + layer.coverage * 0.095;
    const mask = 1 - smoothstep(0.006, width, vor.edge);
    const core = smoothstep(0.35, 0.95, mask);
    const col = sampleMultiStopPalette(stops, core);
    const em = layer.emissive > 0.05 ? layer.emissive * mask : 0;
    return {
      r: col[0],
      g: col[1],
      b: col[2],
      height: layer.variant === 'kintsugi' ? 0.55 + core * 0.15 : 0.06,
      roughness: layer.roughness,
      metallic: layer.metallic,
      emissiveR: col[0] * em,
      emissiveG: col[1] * em,
      emissiveB: col[2] * em,
      alpha: mask,
    };
  }

  // 4. Blocks / Bricks / Wood Planks / Metal Panels / Ceramic Tiles
  if (layer.kernel === 'blocks_grid') {
    if (layer.variant === 'planks') {
      const planksY = Math.max(3, Math.round(sc * 2.0));
      const gy = v * planksY;
      const row = Math.floor(gy);
      const fy = gy - row;
      const wRow = seamless ? ((row % planksY) + planksY) % planksY : row;
      const pOff = noise.cellHash(wRow, 3, off + 5);
      const cols = Math.max(1, Math.round(sc * 0.7));
      const gx = u * cols + pOff;
      const col = Math.floor(gx);
      const fx = gx - col;
      const wCol = seamless ? ((col % cols) + cols) % cols : col;
      const seam = smoothstep(0.015, 0.05, Math.min(fy, 1 - fy)) * smoothstep(0.006, 0.02, Math.min(fx, 1 - fx));
      const pShift = noise.cellHash(wCol, wRow, off + 29);
      const warp = noise.aniso2D(u, v, sc * 1.3, sc * 6.0, off + pShift * 9);
      const rings = 0.5 + 0.5 * Math.sin((v * planksY * 7.2 + warp * 6.0 + pShift * 5) * Math.PI);
      const fiber = noise.aniso2D(u, v, sc * 2.0, sc * 22.0, off + 53);
      const rgb = mixRgb(c0, sampleMultiStopPalette(stops, clamp(0.18 + rings * 0.45 + fiber * 0.25 + pShift * 0.18, 0, 1)), seam);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: lerp(0.1, 0.55 + rings * 0.22 + fiber * 0.16, seam),
        roughness: lerp(0.9, clamp(layer.roughness + (1 - rings) * 0.14, 0.15, 0.94), seam),
        metallic: lerp(0, layer.metallic, seam),
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    if (layer.variant === 'panels') {
      const cells = Math.max(2, Math.round(sc * 1.4));
      const gx = u * cells;
      const gy = v * cells;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;
      const wx = seamless ? ((ix % cells) + cells) % cells : ix;
      const wy = seamless ? ((iy % cells) + cells) % cells : iy;
      const ph = noise.cellHash(wx, wy, off + 11);
      const sub = ph > 0.5 ? Math.abs(fx - 0.5) : Math.abs(fy - 0.5);
      const dist = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy), sub * 1.35);
      const mask = smoothstep(0.018, 0.048, dist);
      const bevel = smoothstep(0.045, 0.068, dist) * (1 - smoothstep(0.068, 0.11, dist));
      const brushed = noise.aniso2D(u, v, sc * 20, sc * 2.0, off + 67);
      const plateCol = mixRgb(
        sampleMultiStopPalette(stops.slice(1), clamp(ph * 0.55 + brushed * 0.45, 0, 1)),
        cLast,
        bevel * 0.45,
      );
      const rgb = mixRgb(c0, plateCol, mask);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: lerp(0.14, 0.68 + bevel * 0.18 + (brushed - 0.5) * 0.06, mask),
        roughness: lerp(0.75, clamp(layer.roughness + (brushed - 0.5) * 0.12, 0.1, 0.85), mask),
        metallic: lerp(0.3, layer.metallic, mask),
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    if (layer.variant === 'tiles') {
      const tiles = Math.max(2, Math.round(sc * 2.2));
      const gx = u * tiles;
      const gy = v * tiles;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;
      const wx = seamless ? ((ix % tiles) + tiles) % tiles : ix;
      const wy = seamless ? ((iy % tiles) + tiles) % tiles : iy;
      const grout = smoothstep(0.022, 0.055, Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy)));
      const checker = ((wx + wy) & 1) === 0;
      const tr = noise.cellHash(wx, wy, off + 37);
      const glaze = noise.fbm(u, v, sc * 3, 3, seamless, off + 59);
      const tileCol = sampleMultiStopPalette(stops.slice(1), clamp((checker ? 0.65 : 0.25) + tr * 0.25, 0, 1));
      const rgb = mixRgb(c0, tileCol, grout);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: lerp(0.18, 0.72 + glaze * 0.08, grout),
        roughness: lerp(0.88, clamp(layer.roughness + (glaze - 0.5) * 0.08, 0.08, 0.7), grout),
        metallic: lerp(0, layer.metallic, grout),
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    // Bricks (default blocks_grid)
    const cols = Math.max(2, Math.round(sc * 1.9));
    const rows = cols * 2;
    const gy = v * rows;
    const row = Math.floor(gy);
    const fy = gy - row;
    const gx = u * cols + (row & 1) * 0.5;
    const col = Math.floor(gx);
    const fx = gx - col;
    const wCol = seamless ? ((col % cols) + cols) % cols : col;
    const wRow = seamless ? ((row % rows) + rows) % rows : row;
    const chip = (noise.fbm(u, v, sc * 6, 3, seamless, off + 17) - 0.5) * 0.045 * (0.5 + layer.warp);
    const bx = smoothstep(0.03, 0.095, Math.min(fx, 1 - fx) + chip * 0.5);
    const by = smoothstep(0.05, 0.14, Math.min(fy, 1 - fy) + chip);
    const mask = bx * by;
    const bRand = noise.cellHash(wCol, wRow, off + 23);
    const surf = noise.fbm(u, v, sc * 4.5, oct, seamless, off + 41);
    const brickCol = sampleMultiStopPalette(stops.slice(1), clamp(bRand * 0.55 + surf * 0.45, 0, 1));
    const rgb = mixRgb(c0, brickCol, mask);
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: lerp(0.14, 0.58 + bRand * 0.14 + surf * 0.24, mask),
      roughness: lerp(0.92, clamp(layer.roughness + (surf - 0.5) * 0.16, 0.3, 0.96), mask),
      metallic: lerp(0, layer.metallic, mask),
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: 1,
    };
  }

  // 5. Voronoi Cells (Cobble, Stained Glass, Crystal Ice, Scales)
  if (layer.kernel === 'voronoi_cells') {
    if (layer.variant === 'scales') {
      const cols = Math.max(3, Math.round(sc * 2.5));
      const rows = cols * 2;
      const gy = v * rows;
      const row = Math.floor(gy);
      const fy = gy - row;
      const gx = u * cols + (row & 1) * 0.5;
      const col = Math.floor(gx);
      const fx = gx - col;
      const wCol = seamless ? ((col % cols) + cols) % cols : col;
      const wRow = seamless ? ((row % rows) + rows) % rows : row;
      const d = Math.min(
        Math.hypot(fx - 0.5, (fy - 0.15) * 0.92),
        Math.min(Math.hypot(fx, (fy + 0.85) * 0.92), Math.hypot(fx - 1, (fy + 0.85) * 0.92)),
      );
      const rim = smoothstep(0.54, 0.44, d);
      const ridge = clamp(1 - d * 1.45, 0, 1);
      const sr = noise.cellHash(wCol, wRow, off + 61);
      const rgb = mixRgb(c0, sampleMultiStopPalette(stops.slice(1), clamp(ridge * 0.65 + sr * 0.35, 0, 1)), rim);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: lerp(0.14, 0.45 + ridge * 0.48, rim),
        roughness: lerp(0.84, clamp(layer.roughness + (1 - ridge) * 0.22, 0.12, 0.88), rim),
        metallic: lerp(0.05, layer.metallic, rim),
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    const cells = Math.max(3, Math.round(sc * 2.4));
    const wx = layer.warp > 0.05 ? (noise.fbm(u, v, sc * 2.2, 2, seamless, off + 3) - 0.5) * 0.08 * layer.warp : 0;
    const wy = layer.warp > 0.05 ? (noise.fbm(u, v, sc * 2.2, 2, seamless, off + 27) - 0.5) * 0.08 * layer.warp : 0;
    const vor = noise.voronoi(fract(u + wx + 1), fract(v + wy + 1), cells, cells, 0.88, seamless, off + 19);

    if (layer.variant === 'stained_glass') {
      const lead = smoothstep(0.03, 0.07, vor.edge);
      const glassPalette = stops.length > 2 ? stops.slice(1) : stops;
      const idx = Math.floor(vor.cellRand * glassPalette.length) % glassPalette.length;
      const swirl = noise.fbm(u, v, sc * 4, 3, seamless, off + idx * 7);
      const shard = mixRgb(glassPalette[idx], [255, 255, 255], clamp(1 - vor.f1 * 0.9, 0, 1) * 0.25 + swirl * 0.1);
      const rgb = mixRgb(c0, shard, lead);
      const em = layer.emissive > 0.05 ? lead * layer.emissive * 0.6 : 0;
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: lerp(0.84, 0.38 + swirl * 0.14, lead),
        roughness: lerp(0.42, layer.roughness, lead),
        metallic: lerp(0.82, 0.06, lead),
        emissiveR: shard[0] * em,
        emissiveG: shard[1] * em,
        emissiveB: shard[2] * em,
        alpha: 1,
      };
    }

    if (layer.variant === 'crystal') {
      const frost = 1 - smoothstep(0.015, 0.085, vor.edge);
      const facet = clamp(vor.cellRand * 0.45 + (1 - vor.f1) * 0.55, 0, 1);
      const rgb = mixRgb(sampleMultiStopPalette(stops, facet), [240, 250, 255], frost * 0.72);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: clamp(0.42 + (1 - vor.f1) * 0.45 - frost * 0.22, 0, 1),
        roughness: clamp(layer.roughness + frost * 0.45, 0.05, 0.8),
        metallic: layer.metallic,
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    // Cobble / Flagstone
    const mask = smoothstep(0.05, 0.16, vor.edge);
    const grain = noise.fbm(u, v, sc * 5, oct, seamless, off + 44);
    const dome = Math.sqrt(clamp(1 - vor.f1 * vor.f1 * 0.9, 0, 1));
    const rgb = mixRgb(c0, sampleMultiStopPalette(stops.slice(1), clamp(vor.cellRand * 0.5 + grain * 0.4 + dome * 0.1, 0, 1)), mask);
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: lerp(0.12, 0.46 + dome * 0.34 + grain * 0.16, mask),
      roughness: lerp(0.94, clamp(layer.roughness + (grain - 0.5) * 0.18, 0.25, 0.95), mask),
      metallic: lerp(0, layer.metallic, mask),
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: 1,
    };
  }

  // 6. Geometric Pattern (Circuit PCB, Hex Honeycomb, Stripes)
  if (layer.kernel === 'geometric_pattern') {
    if (layer.variant === 'stripes') {
      const diag = fract((u + v) * Math.max(2, Math.round(sc * 2.2)));
      const wear = noise.fbm(u, v, sc * 7, 3, seamless, off + 73);
      const band = smoothstep(0.42, 0.46, diag) * (1 - smoothstep(0.46 + layer.coverage * 0.48, 0.5 + layer.coverage * 0.48, diag));
      const mask = band * smoothstep(0.18, 0.42, wear);
      const col = diag > 0.65 ? cLast : stops[Math.min(1, stops.length - 1)];
      return {
        r: col[0],
        g: col[1],
        b: col[2],
        height: 0.58,
        roughness: layer.roughness,
        metallic: layer.metallic,
        emissiveR: col[0] * layer.emissive * mask,
        emissiveG: col[1] * layer.emissive * mask,
        emissiveB: col[2] * layer.emissive * mask,
        alpha: mask,
      };
    }

    if (layer.variant === 'circuit') {
      const grid = Math.max(4, Math.round(sc * 3.0));
      const gx = u * grid;
      const gy = v * grid;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      const fx = gx - ix;
      const fy = gy - iy;
      const wx = seamless ? ((ix % grid) + grid) % grid : ix;
      const wy = seamless ? ((iy % grid) + grid) % grid : iy;
      const h1 = noise.cellHash(wx, wy, off + 5);
      const h2 = noise.cellHash(wx, wy, off + 29);
      const h3 = noise.cellHash(wx, wy, off + 97);
      const traceA = Math.abs(fx - 0.5) < 0.085 ? 1 : 0;
      const traceB = Math.abs(fy - 0.5) < 0.085 ? 1 : 0;
      const diag = Math.abs(fx - fy) < 0.085 ? 1 : 0;
      const trace = (h1 < 0.34 ? traceA : h1 < 0.68 ? traceB : diag) || (h2 > 0.72 && (traceA || traceB) ? 1 : 0);
      const distC = Math.hypot(fx - 0.5, fy - 0.5);
      const isPad = h2 > 0.56 && distC < 0.21 && distC > 0.08;
      const isHole = h2 > 0.56 && distC <= 0.08;
      const isChip = h3 > 0.8 && fx > 0.14 && fx < 0.86 && fy > 0.14 && fy < 0.86;
      const boardCol = sampleMultiStopPalette(stops.slice(0, 3), 0.4 + noise.fbm(u, v, sc * 3, 2, seamless, off + 61) * 0.4);
      const neonA = stops[3] || [0, 240, 255];
      const neonB = stops[4] || neonA;
      const padGold: RGB = stops[5] || [234, 184, 48];

      if (isChip) {
        return {r: c0[0], g: c0[1], b: c0[2], height: 0.88, roughness: 0.42, metallic: 0.25, emissiveR: 0, emissiveG: 0, emissiveB: 0, alpha: 1};
      }
      if (isHole) {
        return {r: 8, g: 10, b: 14, height: 0.08, roughness: 0.8, metallic: 0.1, emissiveR: 0, emissiveG: 0, emissiveB: 0, alpha: 1};
      }
      if (isPad) {
        return {r: padGold[0], g: padGold[1], b: padGold[2], height: 0.74, roughness: 0.18, metallic: 0.96, emissiveR: 0, emissiveG: 0, emissiveB: 0, alpha: 1};
      }
      if (trace) {
        const neonCol = h3 > 0.45 ? neonA : neonB;
        const glow = h1 > 0.42 ? Math.max(0.5, layer.emissive) : 0;
        return {
          r: neonCol[0],
          g: neonCol[1],
          b: neonCol[2],
          height: 0.68,
          roughness: 0.22,
          metallic: glow > 0 ? 0.38 : 0.88,
          emissiveR: neonCol[0] * glow,
          emissiveG: neonCol[1] * glow,
          emissiveB: neonCol[2] * glow,
          alpha: 1,
        };
      }
      return {r: boardCol[0], g: boardCol[1], b: boardCol[2], height: 0.36, roughness: 0.4, metallic: 0.18, emissiveR: 0, emissiveG: 0, emissiveB: 0, alpha: 1};
    }

    // Hex Honeycomb
    const cols = Math.max(3, Math.round(sc * 2.4));
    const rows = Math.max(3, Math.round(cols * 1.1547));
    const sx = u * cols;
    const sy = v * rows;
    const g1x = Math.floor(sx);
    const g1y = Math.floor(sy);
    let d1 = 99;
    let d2 = 99;
    let bx = 0;
    let by = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const cy = g1y + oy;
        const cx = g1x + ox;
        const px = cx + 0.5 + (cy & 1) * 0.5 - sx;
        const py = (cy + 0.5 - sy) * 0.866;
        const d = Math.hypot(px, py);
        if (d < d1) {
          d2 = d1;
          d1 = d;
          bx = seamless ? ((cx % cols) + cols) % cols : cx;
          by = seamless ? ((cy % rows) + rows) % rows : cy;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    const edge = d2 - d1;
    const mask = smoothstep(0.035, 0.11, edge);
    const cRand = noise.cellHash(bx, by, off + 41);
    const rgb = mixRgb(c0, sampleMultiStopPalette(stops.slice(1), cRand), mask);
    const rimGlow = layer.emissive > 0.05 && edge < 0.08 ? (1 - edge / 0.08) * layer.emissive : 0;
    return {
      r: lerp(rgb[0], cLast[0], clamp(rimGlow, 0, 1)),
      g: lerp(rgb[1], cLast[1], clamp(rimGlow, 0, 1)),
      b: lerp(rgb[2], cLast[2], clamp(rimGlow, 0, 1)),
      height: lerp(0.18, 0.65 + (1 - d1) * 0.2, mask),
      roughness: lerp(0.6, layer.roughness, mask),
      metallic: lerp(0.25, layer.metallic, mask),
      emissiveR: cLast[0] * rimGlow,
      emissiveG: cLast[1] * rimGlow,
      emissiveB: cLast[2] * rimGlow,
      alpha: 1,
    };
  }

  // 7. Fibers / Grain / Bark / Weave / Sand Ripples / Scratches
  if (layer.kernel === 'fibers_grain') {
    if (layer.variant === 'scratches') {
      const s1 = noise.aniso2D(u, v, sc * 20, sc * 2.2, off + 19);
      const s2 = noise.aniso2D(fract(u * 0.7 + v * 0.7), fract(v * 0.7 - u * 0.7 + 1), sc * 18, sc * 2.0, off + 71);
      const line = Math.max(smoothstep(0.75, 0.92, s1), smoothstep(0.78, 0.93, s2));
      const col = sampleMultiStopPalette(stops, line);
      return {
        r: col[0],
        g: col[1],
        b: col[2],
        height: 0.35,
        roughness: layer.roughness,
        metallic: layer.metallic,
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: line * clamp(layer.coverage * 1.6, 0.2, 1),
      };
    }

    if (layer.variant === 'weave') {
      const threads = Math.max(12, Math.round(sc * 15));
      const tx = u * threads;
      const ty = v * threads;
      const ix = Math.floor(tx);
      const iy = Math.floor(ty);
      const warpOver = ((ix + iy) & 1) === 0;
      const wa = Math.sin((tx - ix) * Math.PI);
      const we = Math.sin((ty - iy) * Math.PI);
      const fh = warpOver ? Math.max(wa * 0.92, we * 0.45) : Math.max(we * 0.92, wa * 0.45);
      const macro = noise.fbm(u, v, sc * 2.5, 3, seamless, off + 15);
      const rgb = mixRgb(c0, sampleMultiStopPalette(stops.slice(1), clamp((warpOver ? 0.25 : 0.65) + macro * 0.3, 0, 1)), smoothstep(0.12, 0.72, fh));
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: clamp(0.18 + fh * 0.68, 0, 1),
        roughness: clamp(layer.roughness + (1 - fh) * 0.14, 0.35, 0.96),
        metallic: layer.metallic,
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    if (layer.variant === 'sand_ripples') {
      const warp = noise.fbm(u, v, sc * 1.6, 3, seamless, off + 21) * 0.32;
      const ripples = 0.5 + 0.5 * Math.sin((u * sc * 5 + v * sc * 2 + warp * 8) * Math.PI * 2);
      const grain = noise.fbm(u, v, sc * 16, 3, seamless, off + 93);
      const val = clamp(ripples * 0.62 + grain * 0.28 + warp * 0.3, 0, 1);
      const rgb = sampleMultiStopPalette(stops, val);
      return {
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        height: clamp(0.28 + ripples * 0.52 + grain * 0.14, 0, 1),
        roughness: clamp(layer.roughness + (1 - grain) * 0.12, 0.5, 0.96),
        metallic: layer.metallic,
        emissiveR: 0,
        emissiveG: 0,
        emissiveB: 0,
        alpha: 1,
      };
    }

    // Bark / directional fibers
    const fx = layer.anisotropy < 0 ? sc * 6.5 : sc * 2.0;
    const fy = layer.anisotropy < 0 ? sc * 1.4 : sc * 6.5;
    const f1 = noise.aniso2D(u, v, fx, fy, off + 7);
    const ridge = 1 - Math.abs(f1 * 2 - 1);
    const fissure = smoothstep(0.12, 0.55, ridge);
    const f2 = noise.fbm(u, v, sc * 5, oct, seamless, off + 29);
    const rgb = sampleMultiStopPalette(stops, clamp(fissure * 0.65 + f2 * 0.35, 0, 1));
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: clamp(fissure * 0.7 + f2 * 0.25, 0, 1),
      roughness: clamp(layer.roughness + (1 - fissure) * 0.12, 0.3, 0.98),
      metallic: layer.metallic,
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: 1,
    };
  }

  // 8. Default Universal Organic Kernel: soil_organic (Soil, Mud, Rock, Moss, Rust, Snow, Water, Marble, Asphalt, Plaster)
  const wAmt = layer.warp * 0.28;
  const wx = wAmt > 0.01 ? (noise.fbm(u, v, sc * 1.8, 3, seamless, off + 11) - 0.5) * wAmt : 0;
  const wy = wAmt > 0.01 ? (noise.fbm(u, v, sc * 1.8, 3, seamless, off + 43) - 0.5) * wAmt : 0;
  const wu = fract(u + wx + 1);
  const wv = fract(v + wy + 1);

  if (layer.variant === 'water') {
    const w1 = noise.fbm(wu, wv, sc * 2.8, oct, seamless, off + 17);
    const caustic = Math.pow(clamp(1 - Math.abs(noise.fbm(wu, wv, sc * 5.2, 3, seamless, off + 67) * 2 - 1), 0, 1), 3.4);
    const rgb = mixRgb(sampleMultiStopPalette(stops, w1), [232, 249, 255], caustic * 0.55);
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: clamp(0.35 + w1 * 0.45 + caustic * 0.15, 0, 1),
      roughness: clamp(layer.roughness + (1 - caustic) * 0.06, 0.04, 0.25),
      metallic: layer.metallic,
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: 1,
    };
  }

  if (layer.variant === 'marble') {
    const base = noise.fbm(wu, wv, sc * 2.6, oct, seamless, off + 19);
    const vein = Math.pow(clamp(1 - Math.abs(noise.fbm(wu, wv, sc * 4.5, 4, seamless, off + 83) * 2 - 1), 0, 1), 4.2);
    const rgb = mixRgb(sampleMultiStopPalette(stops.slice(0, -1), base), cLast, vein * 0.85);
    const em = layer.emissive > 0.05 ? vein * layer.emissive : 0;
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: clamp(0.48 + base * 0.24 - vein * 0.14, 0, 1),
      roughness: clamp(layer.roughness + vein * 0.12, 0.06, 0.92),
      metallic: layer.metallic,
      emissiveR: cLast[0] * em,
      emissiveG: cLast[1] * em,
      emissiveB: cLast[2] * em,
      alpha: 1,
    };
  }

  if (layer.variant === 'asphalt') {
    const coarse = noise.fbm(wu, wv, sc * 3.2, 3, seamless, off + 13);
    const fine = noise.fbm(u, v, sc * 15, 3, seamless, off + 57);
    const vor = noise.voronoi(u, v, Math.round(sc * 12), Math.round(sc * 12), 0.9, seamless, off + 9);
    const speck = smoothstep(0.32, 0.08, vor.f1) * (vor.cellRand > 0.62 ? 1 : 0);
    const val = clamp(coarse * 0.45 + fine * 0.38 + speck * 0.24, 0, 1);
    const rgb = sampleMultiStopPalette(stops, val);
    return {
      r: rgb[0],
      g: rgb[1],
      b: rgb[2],
      height: clamp(0.36 + fine * 0.34 + speck * 0.22, 0, 1),
      roughness: clamp(layer.roughness + (0.5 - coarse) * 0.16, 0.48, 0.97),
      metallic: layer.metallic,
      emissiveR: 0,
      emissiveG: 0,
      emissiveB: 0,
      alpha: 1,
    };
  }

  // Soil / Mud / Rock / Moss / Rust / Snow / Plaster
  const macro = noise.fbm(wu, wv, sc * 2.4, oct, seamless, off + 7);
  const clumps = noise.ridged(wu, wv, sc * 5.2, 3, seamless, off + 37);
  const micro = noise.fbm(u, v, sc * 14, 2, seamless, off + 89);

  let val = clamp(macro * 0.5 + clumps * 0.3 + micro * 0.2, 0, 1);
  if (layer.variant === 'soil') {
    // Rich soil clods + organic granular crumb texture
    val = clamp(macro * 0.44 + clumps * 0.28 + micro * 0.28, 0, 1);
  } else if (layer.variant === 'snow') {
    val = clamp(0.28 + macro * 0.48 + micro * 0.24, 0, 1);
  }

  const rgb = sampleMultiStopPalette(stops, val);
  const sparkle = layer.variant === 'snow' && micro > 0.72 ? -0.22 : 0;
  const em = layer.emissive > 0.05 ? clamp(clumps * layer.emissive, 0, 2) : 0;
  return {
    r: rgb[0],
    g: rgb[1],
    b: rgb[2],
    height: clamp(0.18 + macro * 0.42 + clumps * 0.24 + micro * 0.16, 0, 1),
    roughness: clamp(layer.roughness + (0.5 - clumps) * 0.14 + sparkle, 0.08, 0.98),
    metallic: layer.metallic,
    emissiveR: rgb[0] * em,
    emissiveG: rgb[1] * em,
    emissiveB: rgb[2] * em,
    alpha: 1,
  };
}

function computeLayerMask(
  layer: TextureLayerSpec,
  layerIdx: number,
  u: number,
  v: number,
  noise: ToroidalNoise,
  globalScale: number,
  seamless: boolean,
  prevHeight: number,
  sample: LayerEval,
): number {
  if (layerIdx === 0 || layer.maskMode === 'full') {
    return sample.alpha;
  }

  // Stamp/vein/puddle/stripe kernels already encode exact structural alpha
  if (
    layer.kernel === 'grass_tufts' ||
    layer.kernel === 'pebbles_scatter' ||
    layer.kernel === 'vector_stamps' ||
    layer.kernel === 'veins_cracks' ||
    layer.kernel === 'puddles_wet' ||
    layer.variant === 'stripes' ||
    layer.variant === 'scratches'
  ) {
    return sample.alpha;
  }

  const sc = Math.max(0.5, globalScale * layer.scale);
  const patchNoise = noise.fbm(u, v, sc * 1.35, 3, seamless, layer.seedOffset + 101);
  const detailEdge = (noise.fbm(u, v, sc * 6.5, 2, seamless, layer.seedOffset + 137) - 0.5) * 0.18;

  let signal = patchNoise + detailEdge;
  if (layer.maskMode === 'crevices') {
    signal = patchNoise * 0.52 + (1 - prevHeight) * 0.62 + detailEdge;
  } else if (layer.maskMode === 'peaks') {
    signal = patchNoise * 0.52 + prevHeight * 0.58 + detailEdge;
  } else if (layer.maskMode === 'veins') {
    signal = noise.ridged(u, v, sc * 2.5, 3, seamless, layer.seedOffset + 151);
  } else if (layer.maskMode === 'stripes') {
    signal = 0.5 + 0.5 * Math.sin((u + v) * sc * 4 * Math.PI);
  }

  const threshold = clamp(1 - layer.coverage, 0.06, 0.92);
  const soft = Math.max(0.03, layer.maskSoftness * 0.38);
  let mask = smoothstep(threshold - soft, threshold + soft, signal) * sample.alpha;

  // Substance / Unity Height-Based Splat Blending!
  if (layer.heightBlend > 0.05 && mask > 0.01 && mask < 0.99) {
    const hDiff = sample.height - prevHeight;
    mask = clamp(mask + hDiff * layer.heightBlend * 0.55, 0, 1);
    mask = smoothstep(0.18, 0.82, mask);
  }

  return clamp(mask, 0, 1);
}

// ---------------------------------------------------------------------------
// Style Pass, Tangent-Space Normal, Toroidal Horizon AO, Unity Packing
// ---------------------------------------------------------------------------

function applyStyleToAlbedo(
  albedo: Uint8Array,
  height: Float32Array,
  ao: Float32Array,
  size: number,
  style: TextureGenerateOptions['style'],
  styleBlend: number,
): void {
  const blend = clamp(styleBlend / 100, 0, 1);

  for (let i = 0; i < size * size; i++) {
    const aoMul = lerp(0.75, 1.0, ao[i]);
    const idx = i * 3;
    albedo[idx] = clamp(Math.round(albedo[idx] * aoMul), 0, 255);
    albedo[idx + 1] = clamp(Math.round(albedo[idx + 1] * aoMul), 0, 255);
    albedo[idx + 2] = clamp(Math.round(albedo[idx + 2] * aoMul), 0, 255);
  }

  if (style === 'realistic' && blend < 0.05) return;

  const effectiveCartoon =
    style === 'cartoon' ? 0.85 : style === 'anime' ? 0.65 : style === 'stylized' ? 0.42 : blend * 0.7;
  const levels = style === 'cartoon' ? 5 : style === 'anime' ? 7 : 10;
  const satBoost = style === 'anime' ? 1.24 : style === 'cartoon' ? 1.18 : 1.1;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const i = y * size + x;
      const idx = i * 3;

      const r = albedo[idx];
      const g = albedo[idx + 1];
      const b = albedo[idx + 2];
      const [h, s, l] = rgbToHsl([r, g, b]);
      const qL = Math.round(l * levels) / levels;
      let [sr, sg, sb] = hslToRgb(h, clamp(s * satBoost, 0, 1), lerp(l, qL, effectiveCartoon * 0.72));

      if (style === 'cartoon' || style === 'anime') {
        const gx = Math.abs(height[y * size + xp] - height[y * size + xm]);
        const gy = Math.abs(height[yp * size + x] - height[ym * size + x]);
        const edge = smoothstep(0.08, 0.24, Math.hypot(gx, gy));
        const inkStrength = style === 'cartoon' ? 0.62 : 0.36;
        sr = Math.round(lerp(sr, sr * 0.22, edge * inkStrength));
        sg = Math.round(lerp(sg, sg * 0.22, edge * inkStrength));
        sb = Math.round(lerp(sb, sb * 0.28, edge * inkStrength));
      }

      albedo[idx] = clamp(Math.round(lerp(r, sr, Math.max(effectiveCartoon, blend))), 0, 255);
      albedo[idx + 1] = clamp(Math.round(lerp(g, sg, Math.max(effectiveCartoon, blend))), 0, 255);
      albedo[idx + 2] = clamp(Math.round(lerp(b, sb, Math.max(effectiveCartoon, blend))), 0, 255);
    }
  }
}

function bakeNormalMap(
  height: Float32Array,
  size: number,
  strength: number,
  normalFormat: TextureNormalFormat,
  seamless: boolean,
): Uint8Array {
  const out = new Uint8Array(size * size * 3);
  const ySign = normalFormat === 'directx' ? -1 : 1;
  const sampleH = (x: number, y: number): number => {
    const sx = seamless ? ((x % size) + size) % size : clamp(x, 0, size - 1);
    const sy = seamless ? ((y % size) + size) % size : clamp(y, 0, size - 1);
    return height[sy * size + sx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sampleH(x - 1, y - 1);
      const tc = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const ml = sampleH(x - 1, y);
      const mr = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const bc = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dX = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dY = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength * ySign;

      let nx = -dX;
      let ny = -dY;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 3;
      out[idx] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
      out[idx + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
      out[idx + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
    }
  }
  return out;
}

function bakeAmbientOcclusion(height: Float32Array, size: number, seamless: boolean): Float32Array {
  const ao = new Float32Array(size * size);
  const dirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [0.707, 0.707],
    [-0.707, 0.707],
    [0.707, -0.707],
    [-0.707, -0.707],
  ];
  const rSmall = Math.max(2, Math.round(size * 0.006));
  const rLarge = Math.max(5, Math.round(size * 0.02));

  const sampleH = (x: number, y: number): number => {
    const sx = seamless ? ((x % size) + size) % size : clamp(x, 0, size - 1);
    const sy = seamless ? ((y % size) + size) % size : clamp(y, 0, size - 1);
    return height[sy * size + sx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h0 = height[y * size + x];
      let occ = 0;
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d][0];
        const dy = dirs[d][1];
        const h1 = sampleH(Math.round(x + dx * rSmall), Math.round(y + dy * rSmall));
        const h2 = sampleH(Math.round(x + dx * rLarge), Math.round(y + dy * rLarge));
        if (h1 > h0) occ += (h1 - h0) * 1.45;
        if (h2 > h0) occ += (h2 - h0) * 0.85;
      }
      ao[y * size + x] = clamp(1 - occ / 4.2, 0.14, 1.0);
    }
  }
  return ao;
}

function packUnityMaps(
  metallic: Uint8Array,
  roughness: Uint8Array,
  aoByte: Uint8Array,
  heightByte: Uint8Array,
  pixelCount: number,
): {metallicSmoothnessRgba: Uint8Array; hdrpMaskRgba: Uint8Array} {
  const ms = new Uint8Array(pixelCount * 4);
  const hdrp = new Uint8Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const m = metallic[i];
    const smooth = 255 - roughness[i];
    const a = aoByte[i];
    const h = heightByte[i];
    const idx = i * 4;
    ms[idx] = m;
    ms[idx + 1] = m;
    ms[idx + 2] = m;
    ms[idx + 3] = smooth;
    hdrp[idx] = m;
    hdrp[idx + 1] = a;
    hdrp[idx + 2] = h;
    hdrp[idx + 3] = smooth;
  }
  return {metallicSmoothnessRgba: ms, hdrpMaskRgba: hdrp};
}

// ---------------------------------------------------------------------------
// Main Composable Multi-Layer PBR Generator
// ---------------------------------------------------------------------------

export async function generateProceduralTexture(
  options: TextureGenerateOptions,
): Promise<GeneratedTextureBuffers> {
  const targetSize = options.resolution;
  const synthSize = targetSize >= 2048 ? 768 : Math.min(targetSize, 512);
  const pixelCount = synthSize * synthSize;

  const {layers, analysis} = compilePromptToLayerGraph(options);
  const activeLayers = layers.filter((l) => l.enabled);
  const renderStack = activeLayers.length > 0 ? activeLayers : layers.slice(0, 1);

  const normalFormat: TextureNormalFormat = options.normalFormat || 'opengl';
  const promptHash = hashString(options.prompt || '');
  const seed = ((options.seed || 42) + promptHash) % 999983;
  const noise = new ToroidalNoise(seed);

  const globalScale = clamp(options.scale || 3, 1, 12);
  const detail = clamp(options.detail ?? 0.72, 0, 1);

  // Pre-rasterize stamp-based layers (grass tufts, pebbles, leaves, petals, runes, rivets, stars) in parallel!
  const stampBuffers = await Promise.all(
    renderStack.map(async (layer): Promise<StampBuffers | null> => {
      if (layer.kernel === 'grass_tufts') {
        return rasterizeGrassTuftsLayer(synthSize, layer, noise, seed, globalScale, options.seamless);
      }
      if (layer.kernel === 'pebbles_scatter') {
        return rasterizePebblesLayer(synthSize, layer, seed, options.seamless);
      }
      if (layer.kernel === 'vector_stamps') {
        return rasterizeVectorStampsLayer(synthSize, layer, seed, options.seamless);
      }
      return null;
    }),
  );

  const layerColorStops = renderStack.map((l) =>
    l.colors.map((hex) => hexToRgb(hex, [110, 110, 110])),
  );

  // Accumulator buffers
  const albedoR = new Float32Array(pixelCount);
  const albedoG = new Float32Array(pixelCount);
  const albedoB = new Float32Array(pixelCount);
  const height = new Float32Array(pixelCount);
  const roughness = new Float32Array(pixelCount);
  const metallic = new Float32Array(pixelCount);
  const emissiveR = new Float32Array(pixelCount);
  const emissiveG = new Float32Array(pixelCount);
  const emissiveB = new Float32Array(pixelCount);

  // Initialize neutral base
  height.fill(0.45);
  roughness.fill(0.75);

  // Evaluate & height-composite each layer in order (like Substance Designer / Unity Terrain!)
  for (let li = 0; li < renderStack.length; li++) {
    const layer = renderStack[li];
    const stops = layerColorStops[li];
    const stamp = stampBuffers[li];

    for (let y = 0; y < synthSize; y++) {
      const v = y / synthSize;
      const rowOff = y * synthSize;
      for (let x = 0; x < synthSize; x++) {
        const u = x / synthSize;
        const i = rowOff + x;
        const prevH = height[i];

        const sample = evalLayerKernel(
          layer,
          stops,
          u,
          v,
          noise,
          globalScale,
          detail,
          options.seamless,
          prevH,
          stamp,
          i,
        );

        const mask = computeLayerMask(
          layer,
          li,
          u,
          v,
          noise,
          globalScale,
          options.seamless,
          prevH,
          sample,
        );
        if (mask <= 0.002 && li > 0) continue;

        if (li === 0) {
          albedoR[i] = sample.r;
          albedoG[i] = sample.g;
          albedoB[i] = sample.b;
          height[i] = clamp(0.5 + (sample.height - 0.5) * clamp(Math.abs(layer.heightStrength) * 1.4, 0.2, 1.5), 0.02, 0.98);
          roughness[i] = sample.roughness;
          metallic[i] = sample.metallic;
          emissiveR[i] = sample.emissiveR;
          emissiveG[i] = sample.emissiveG;
          emissiveB[i] = sample.emissiveB;
        } else if (layer.kernel === 'puddles_wet') {
          // Physical wet coating: darkens porous surface, drops roughness to mirror, flattens standing water
          const dampDark = lerp(1.0, 0.64, mask * (1 - metallic[i] * 0.7));
          albedoR[i] *= dampDark;
          albedoG[i] *= dampDark;
          albedoB[i] *= dampDark;
          roughness[i] = lerp(roughness[i] * 0.65, layer.roughness, mask);
          if (mask > 0.35) {
            height[i] = lerp(height[i], 0.42, (mask - 0.35) / 0.65);
          }
        } else {
          albedoR[i] = lerp(albedoR[i], sample.r, mask);
          albedoG[i] = lerp(albedoG[i], sample.g, mask);
          albedoB[i] = lerp(albedoB[i], sample.b, mask);
          const targetH =
            layer.heightStrength < 0
              ? clamp(prevH + layer.heightStrength * mask * 0.7, 0.02, 0.98)
              : clamp(lerp(prevH, clamp(prevH * 0.4 + sample.height * 0.75 + layer.heightStrength * 0.18, 0, 1), mask), 0.02, 0.98);
          height[i] = targetH;
          roughness[i] = lerp(roughness[i], sample.roughness, mask);
          metallic[i] = lerp(metallic[i], sample.metallic, mask);
          emissiveR[i] = Math.max(emissiveR[i], sample.emissiveR * mask);
          emissiveG[i] = Math.max(emissiveG[i], sample.emissiveG * mask);
          emissiveB[i] = Math.max(emissiveB[i], sample.emissiveB * mask);
        }
      }
    }
  }

  // Convert float accumulators to final byte buffers
  const albedo = new Uint8Array(pixelCount * 3);
  const roughnessByte = new Uint8Array(pixelCount);
  const metallicByte = new Uint8Array(pixelCount);
  const emissive = new Uint8Array(pixelCount * 3);
  let hasAnyEmissivePixel = false;

  for (let i = 0; i < pixelCount; i++) {
    const idx3 = i * 3;
    albedo[idx3] = clamp(Math.round(albedoR[i]), 0, 255);
    albedo[idx3 + 1] = clamp(Math.round(albedoG[i]), 0, 255);
    albedo[idx3 + 2] = clamp(Math.round(albedoB[i]), 0, 255);
    roughnessByte[i] = clamp(Math.round(roughness[i] * 255), 0, 255);
    metallicByte[i] = clamp(Math.round(metallic[i] * 255), 0, 255);
    const er = clamp(Math.round(emissiveR[i]), 0, 255);
    const eg = clamp(Math.round(emissiveG[i]), 0, 255);
    const eb = clamp(Math.round(emissiveB[i]), 0, 255);
    if (er > 6 || eg > 6 || eb > 6) hasAnyEmissivePixel = true;
    emissive[idx3] = er;
    emissive[idx3 + 1] = eg;
    emissive[idx3 + 2] = eb;
  }

  const aoFloat = bakeAmbientOcclusion(height, synthSize, options.seamless);
  applyStyleToAlbedo(albedo, height, aoFloat, synthSize, options.style, options.styleBlend);

  const bumpStrength = 2.6 * clamp(options.normalStrength ?? 1.25, 0.3, 3.0);
  const normalRgb = bakeNormalMap(height, synthSize, bumpStrength, normalFormat, options.seamless);

  const aoByte = new Uint8Array(pixelCount);
  const heightByte = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    aoByte[i] = clamp(Math.round(aoFloat[i] * 255), 0, 255);
    heightByte[i] = clamp(Math.round(height[i] * 255), 0, 255);
  }

  const {metallicSmoothnessRgba, hdrpMaskRgba} = packUnityMaps(
    metallicByte,
    roughnessByte,
    aoByte,
    heightByte,
    pixelCount,
  );

  const resize = (s: ReturnType<typeof sharp>) =>
    synthSize === targetSize
      ? s
      : s.resize(targetSize, targetSize, {kernel: sharp.kernel.lanczos3});

  const encodeRgbPng = (buf: Uint8Array) =>
    resize(sharp(Buffer.from(buf), {raw: {width: synthSize, height: synthSize, channels: 3}}))
      .png({compressionLevel: 7})
      .toBuffer();

  const encodeGrayPng = (buf: Uint8Array) =>
    resize(sharp(Buffer.from(buf), {raw: {width: synthSize, height: synthSize, channels: 1}}))
      .png({compressionLevel: 7})
      .toBuffer();

  const encodeRgbaPng = (buf: Uint8Array) =>
    resize(sharp(Buffer.from(buf), {raw: {width: synthSize, height: synthSize, channels: 4}}))
      .png({compressionLevel: 7})
      .toBuffer();

  const albedoSharp = resize(
    sharp(Buffer.from(albedo), {raw: {width: synthSize, height: synthSize, channels: 3}}),
  );
  const albedoPromise =
    options.exportFormat === 'webp'
      ? albedoSharp.webp({quality: options.webpQuality}).toBuffer()
      : albedoSharp.png({compressionLevel: 7}).toBuffer();

  const [
    albedoBuffer,
    normalPngBuffer,
    roughnessPngBuffer,
    metallicPngBuffer,
    aoPngBuffer,
    heightPngBuffer,
    emissivePngBuffer,
    unityMetallicSmoothnessPngBuffer,
    unityMaskMapPngBuffer,
  ] = await Promise.all([
    albedoPromise,
    encodeRgbPng(normalRgb),
    encodeGrayPng(roughnessByte),
    encodeGrayPng(metallicByte),
    encodeGrayPng(aoByte),
    encodeGrayPng(heightByte),
    encodeRgbPng(emissive),
    encodeRgbaPng(metallicSmoothnessRgba),
    encodeRgbaPng(hdrpMaskRgba),
  ]);

  // Collect up to 8 representative colors across all layers
  const combinedPalette: string[] = [];
  for (const l of renderStack) {
    for (const c of l.colors) {
      if (!combinedPalette.includes(c) && combinedPalette.length < 8) {
        combinedPalette.push(c);
      }
    }
  }

  return {
    albedoBuffer,
    albedoMime: options.exportFormat === 'webp' ? 'image/webp' : 'image/png',
    bumpPngBuffer: normalPngBuffer,
    normalPngBuffer,
    roughnessPngBuffer,
    metallicPngBuffer,
    aoPngBuffer,
    heightPngBuffer,
    emissivePngBuffer,
    hasEmissive: hasAnyEmissivePixel,
    unityMetallicSmoothnessPngBuffer,
    unityMaskMapPngBuffer,
    width: targetSize,
    height: targetSize,
    normalFormat,
    promptNotes: analysis.summary,
    promptAnalysis: {
      ...analysis,
      hasEmissive: hasAnyEmissivePixel,
    },
    layers,
    palette: combinedPalette,
    resolvedColors: {
      primary: combinedPalette[1] || combinedPalette[0] || '#555555',
      secondary: combinedPalette[2] || combinedPalette[1] || '#888888',
      accent: combinedPalette[combinedPalette.length - 1] || '#cccccc',
    },
  };
}

// ---------------------------------------------------------------------------
// Image-to-Seamless Full Unity PBR Processor
// ---------------------------------------------------------------------------

export async function processUploadedImageToTexture(
  inputBuffer: Buffer,
  options: TextureFromImageOptions,
): Promise<GeneratedTextureBuffers> {
  const targetSize = options.resolution;
  const workSize = targetSize >= 2048 ? 1024 : targetSize;
  const normalFormat: TextureNormalFormat = options.normalFormat || 'opengl';
  const normalStrength = clamp(options.normalStrength ?? 1.2, 0.3, 3.0);

  const rawRgb = await sharp(inputBuffer)
    .resize(workSize, workSize, {fit: 'cover', position: 'centre'})
    .removeAlpha()
    .raw()
    .toBuffer();

  const outRgb = new Uint8Array(workSize * workSize * 3);

  if (options.seamless) {
    const half = workSize >> 1;
    const band = Math.max(8, Math.round((workSize * clamp(options.blendWidthPct, 10, 45)) / 100));
    const seamBlend = (distFromCenter: number): number => {
      const t = clamp(distFromCenter / band, 0, 1);
      return 0.5 - 0.5 * Math.cos(t * Math.PI);
    };

    for (let y = 0; y < workSize; y++) {
      const sy = (y + half) % workSize;
      const wy = seamBlend(Math.abs(y - half));
      for (let x = 0; x < workSize; x++) {
        const sx = (x + half) % workSize;
        const wx = seamBlend(Math.abs(x - half));
        const mask = wx * wy;
        const iShifted = (sy * workSize + sx) * 3;
        const iOrig = (y * workSize + x) * 3;
        const idx = (y * workSize + x) * 3;
        outRgb[idx] = Math.round(lerp(rawRgb[iOrig], rawRgb[iShifted], mask));
        outRgb[idx + 1] = Math.round(lerp(rawRgb[iOrig + 1], rawRgb[iShifted + 1], mask));
        outRgb[idx + 2] = Math.round(lerp(rawRgb[iOrig + 2], rawRgb[iShifted + 2], mask));
      }
    }
  } else {
    outRgb.set(rawRgb);
  }

  const pixelCount = workSize * workSize;
  const height = new Float32Array(pixelCount);
  const roughnessByte = new Uint8Array(pixelCount);
  const metallicByte = new Uint8Array(pixelCount);
  const emissive = new Uint8Array(pixelCount * 3);
  let hasEmissive = false;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 3;
    const r = outRgb[idx];
    const g = outRgb[idx + 1];
    const b = outRgb[idx + 2];
    rSum += r;
    gSum += g;
    bSum += b;
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const maxC = Math.max(r, g, b) / 255;
    const minC = Math.min(r, g, b) / 255;
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

    height[i] = luma;
    roughnessByte[i] = clamp(Math.round((0.85 - luma * 0.45) * 255), 24, 245);
    const metalEst = sat < 0.18 && luma > 0.58 ? (luma - 0.58) * 1.4 : 0;
    metallicByte[i] = clamp(Math.round(metalEst * 255), 0, 220);

    if (luma > 0.72 && sat > 0.65) {
      hasEmissive = true;
      emissive[idx] = r;
      emissive[idx + 1] = g;
      emissive[idx + 2] = b;
    }
  }

  const aoFloat = bakeAmbientOcclusion(height, workSize, options.seamless);
  applyStyleToAlbedo(outRgb, height, aoFloat, workSize, options.style, options.styleBlend);
  const normalRgb = bakeNormalMap(height, workSize, 2.2 * normalStrength, normalFormat, options.seamless);

  const aoByte = new Uint8Array(pixelCount);
  const heightByte = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    aoByte[i] = clamp(Math.round(aoFloat[i] * 255), 0, 255);
    heightByte[i] = clamp(Math.round(height[i] * 255), 0, 255);
  }

  const {metallicSmoothnessRgba, hdrpMaskRgba} = packUnityMaps(
    metallicByte,
    roughnessByte,
    aoByte,
    heightByte,
    pixelCount,
  );

  const resize = (s: ReturnType<typeof sharp>) =>
    workSize === targetSize
      ? s
      : s.resize(targetSize, targetSize, {kernel: sharp.kernel.lanczos3});

  const albedoSharp = resize(
    sharp(Buffer.from(outRgb), {raw: {width: workSize, height: workSize, channels: 3}}),
  );
  const albedoPromise =
    options.exportFormat === 'webp'
      ? albedoSharp.webp({quality: options.webpQuality}).toBuffer()
      : albedoSharp.png({compressionLevel: 7}).toBuffer();

  const [
    albedoBuffer,
    normalPngBuffer,
    roughnessPngBuffer,
    metallicPngBuffer,
    aoPngBuffer,
    heightPngBuffer,
    emissivePngBuffer,
    unityMetallicSmoothnessPngBuffer,
    unityMaskMapPngBuffer,
  ] = await Promise.all([
    albedoPromise,
    resize(sharp(Buffer.from(normalRgb), {raw: {width: workSize, height: workSize, channels: 3}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(roughnessByte), {raw: {width: workSize, height: workSize, channels: 1}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(metallicByte), {raw: {width: workSize, height: workSize, channels: 1}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(aoByte), {raw: {width: workSize, height: workSize, channels: 1}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(heightByte), {raw: {width: workSize, height: workSize, channels: 1}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(emissive), {raw: {width: workSize, height: workSize, channels: 3}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(metallicSmoothnessRgba), {raw: {width: workSize, height: workSize, channels: 4}})).png({compressionLevel: 7}).toBuffer(),
    resize(sharp(Buffer.from(hdrpMaskRgba), {raw: {width: workSize, height: workSize, channels: 4}})).png({compressionLevel: 7}).toBuffer(),
  ]);

  const avgRgb: RGB = [Math.round(rSum / pixelCount), Math.round(gSum / pixelCount), Math.round(bSum / pixelCount)];
  const derivedPalette = buildRampFromBaseColor(avgRgb);

  return {
    albedoBuffer,
    albedoMime: options.exportFormat === 'webp' ? 'image/webp' : 'image/png',
    bumpPngBuffer: normalPngBuffer,
    normalPngBuffer,
    roughnessPngBuffer,
    metallicPngBuffer,
    aoPngBuffer,
    heightPngBuffer,
    emissivePngBuffer,
    hasEmissive,
    unityMetallicSmoothnessPngBuffer,
    unityMaskMapPngBuffer,
    width: targetSize,
    height: targetSize,
    normalFormat,
    promptNotes: `Foto-zu-PBR (${options.seamless ? '4-Wege Seamless' : 'Original'})`,
    promptAnalysis: {
      baseMaterial: 'custom_image',
      baseMaterialLabel: 'Eigenes Foto → Seamless PBR',
      clauses: ['Foto-Import'],
      detectedColors: [],
      activeLayers: [],
      layerSummaries: [],
      traits: [options.seamless ? 'Seamless Kachelbar' : 'Original', 'PBR-Extraktion'],
      hasEmissive,
      metallicHint: 0.1,
      roughnessHint: 0.55,
      summary: 'Foto-Import · Vollständiges Unity PBR-Set generiert',
    },
    layers: [],
    palette: derivedPalette,
    resolvedColors: {
      primary: derivedPalette[1],
      secondary: derivedPalette[2],
      accent: derivedPalette[3],
    },
  };
}

// ---------------------------------------------------------------------------
// Zero-Dependency ZIP Packager for Unity PBR Bundles
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(entries: {name: string; data: Buffer}[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const compressed = zlib.deflateRawSync(entry.data, {level: 6});
    const useDeflate = compressed.length < entry.data.length;
    const body = useDeflate ? compressed : entry.data;
    const method = useDeflate ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x5421, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(body.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, body);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x5421, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(body.length, 20);
    cdh.writeUInt32LE(entry.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + body.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function decodeDataUrlToBuffer(dataUrl: string | undefined): Buffer | null {
  if (!dataUrl) return null;
  const match = dataUrl.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
  if (!match) return null;
  return Buffer.from(match[1], 'base64');
}

export async function buildUnityPbrPackZip(params: {
  name: string;
  preset: UnityPbrPreset;
  format: TextureExportFormat;
  webpQuality: number;
  normalFormat: TextureNormalFormat;
  albedoDataUrl: string;
  normalDataUrl: string;
  roughnessDataUrl: string;
  metallicDataUrl: string;
  aoDataUrl: string;
  heightDataUrl: string;
  emissiveDataUrl?: string;
  hasEmissive?: boolean;
  unityMetallicSmoothnessDataUrl: string;
  unityMaskMapDataUrl: string;
}): Promise<Buffer> {
  const safeBase =
    (params.name || 'Material')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'Material';

  const ext = params.format === 'webp' ? 'webp' : 'png';
  const convertImage = async (raw: Buffer | null, forcePng = false): Promise<Buffer | null> => {
    if (!raw) return null;
    if (!forcePng && params.format === 'webp') {
      return sharp(raw).webp({quality: params.webpQuality}).toBuffer();
    }
    return sharp(raw).png({compressionLevel: 7}).toBuffer();
  };

  const entries: {name: string; data: Buffer}[] = [];
  const albedoBuf = await convertImage(decodeDataUrlToBuffer(params.albedoDataUrl));
  const normalBuf = await convertImage(decodeDataUrlToBuffer(params.normalDataUrl), true);
  const aoBuf = await convertImage(decodeDataUrlToBuffer(params.aoDataUrl), true);
  const heightBuf = await convertImage(decodeDataUrlToBuffer(params.heightDataUrl), true);
  const emissiveBuf = params.hasEmissive
    ? await convertImage(decodeDataUrlToBuffer(params.emissiveDataUrl))
    : null;

  if (albedoBuf) entries.push({name: `${safeBase}_Albedo.${ext}`, data: albedoBuf});
  if (normalBuf) entries.push({name: `${safeBase}_Normal.png`, data: normalBuf});

  if (params.preset === 'urp_standard' || params.preset === 'all_maps') {
    const msBuf = await convertImage(decodeDataUrlToBuffer(params.unityMetallicSmoothnessDataUrl), true);
    if (msBuf) entries.push({name: `${safeBase}_MetallicSmoothness.png`, data: msBuf});
  }
  if (params.preset === 'hdrp' || params.preset === 'all_maps') {
    const maskBuf = await convertImage(decodeDataUrlToBuffer(params.unityMaskMapDataUrl), true);
    if (maskBuf) entries.push({name: `${safeBase}_MaskMap.png`, data: maskBuf});
  }
  if (params.preset === 'all_maps') {
    const roughBuf = await convertImage(decodeDataUrlToBuffer(params.roughnessDataUrl), true);
    const metalBuf = await convertImage(decodeDataUrlToBuffer(params.metallicDataUrl), true);
    if (roughBuf) entries.push({name: `${safeBase}_Roughness.png`, data: roughBuf});
    if (metalBuf) entries.push({name: `${safeBase}_Metallic.png`, data: metalBuf});
  }
  if (aoBuf && params.preset !== 'hdrp') {
    entries.push({name: `${safeBase}_Occlusion.png`, data: aoBuf});
  } else if (aoBuf && params.preset === 'all_maps') {
    entries.push({name: `${safeBase}_Occlusion.png`, data: aoBuf});
  }
  if (heightBuf) entries.push({name: `${safeBase}_Height.png`, data: heightBuf});
  if (emissiveBuf) entries.push({name: `${safeBase}_Emission.${ext}`, data: emissiveBuf});

  const guide = [
    `=== Unity PBR Material Pack: ${safeBase} ===`,
    `Preset: ${params.preset.toUpperCase()}`,
    `Normal-Format: ${params.normalFormat === 'opengl' ? 'OpenGL (+Y, Standard für Unity)' : 'DirectX (-Y)'}`,
    ``,
    `Slot-Zuordnung in Unity:`,
    params.preset === 'hdrp'
      ? [
          `  - Base Map        -> ${safeBase}_Albedo.${ext} (sRGB aktiv)`,
          `  - Mask Map        -> ${safeBase}_MaskMap.png (sRGB AUS! R=Metallic, G=AO, B=Detail/Height, A=Smoothness)`,
          `  - Normal Map      -> ${safeBase}_Normal.png (Texture Type = Normal map)`,
          `  - Height Map      -> ${safeBase}_Height.png (sRGB AUS)`,
          emissiveBuf ? `  - Emissive Map    -> ${safeBase}_Emission.${ext} (sRGB aktiv, Emission aktivieren)` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : [
          `  - Base / Albedo   -> ${safeBase}_Albedo.${ext} (sRGB aktiv)`,
          `  - Metallic Map    -> ${safeBase}_MetallicSmoothness.png (sRGB AUS! R=Metallic, Alpha=Smoothness; Smoothness Source = Metallic Alpha)`,
          `  - Normal Map      -> ${safeBase}_Normal.png (Texture Type = Normal map)`,
          `  - Occlusion Map   -> ${safeBase}_Occlusion.png (sRGB AUS)`,
          `  - Height Map      -> ${safeBase}_Height.png (sRGB AUS)`,
          emissiveBuf ? `  - Emission Map    -> ${safeBase}_Emission.${ext} (sRGB aktiv, Emission aktivieren)` : '',
        ]
          .filter(Boolean)
          .join('\n'),
    ``,
    `Alle Texturen sind 100% nahtlos kachelbar (Wrap Mode = Repeat).`,
  ].join('\n');

  entries.push({name: `Unity_Import_Anleitung.txt`, data: Buffer.from(guide, 'utf8')});
  return buildZipBuffer(entries);
}
