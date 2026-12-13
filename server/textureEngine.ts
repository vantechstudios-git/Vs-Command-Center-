import sharp from 'sharp';
import type {
  TextureExportFormat,
  TexturePattern,
  TextureStyle,
} from '../src/shared/types';

export interface ProceduralTextureParams {
  prompt: string;
  style: TextureStyle;
  styleBlend: number; // 0 (realistic) .. 100 (anime)
  pattern: TexturePattern;
  resolution: 512 | 1024 | 2048;
  seamless: boolean;
  seed: number;
  scale: number; // 1..12 tiling density inside one tile
  detail: number; // 0..1
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  exportFormat: TextureExportFormat;
  webpQuality: number;
}

export interface ImageSeamlessParams {
  style: TextureStyle;
  styleBlend: number;
  resolution: 512 | 1024 | 2048;
  seamless: boolean;
  blendWidthPct: number; // 10..45
  exportFormat: TextureExportFormat;
  webpQuality: number;
}

export interface GeneratedTextureResult {
  albedoBuffer: Buffer;
  albedoMime: string;
  bumpPngBuffer: Buffer;
  roughnessPngBuffer: Buffer;
  width: number;
  height: number;
  promptNotes?: string;
  resolvedColors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

type BaseSurfaceType =
  | 'fbm_organic'
  | 'stone_masonry'
  | 'wood_grain'
  | 'brushed_metal'
  | 'woven_cloth'
  | 'voronoi_cells'
  | 'water_ripples'
  | 'marble_veins'
  | 'hex_grid'
  | 'radial_burst'
  | 'circuit_board'
  | 'checkered_tile';

interface TextureBlueprint {
  baseSurface: BaseSurfaceType;
  colors: {
    shadow: string;
    base: string;
    mid: string;
    highlight: string;
    accent: string;
  };
  surfaceParams: {
    warp: number; // 0..1.5
    veinContrast: number; // 0..1
    grainStrength: number; // 0..1
    roughnessBase: number; // 0.1..0.95
    bumpDepth: number; // 1.5..7.5
  };
  svgDefs: string;
  svgMotifs: string;
  motifRelief: number; // -1..+1
  notes: string;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hexToRgb(hex: string | undefined, fallback: RGB): RGB {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return fallback;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function rgbToHex(c: RGB): string {
  return (
    '#' +
    clampByte(c.r).toString(16).padStart(2, '0') +
    clampByte(c.g).toString(16).padStart(2, '0') +
    clampByte(c.b).toString(16).padStart(2, '0')
  );
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function normalizeHex(raw: string | undefined, fallback: string): string {
  if (raw && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) return raw.trim().toLowerCase();
  if (raw && /^#[0-9a-fA-F]{3}$/.test(raw.trim())) {
    const h = raw.trim().slice(1);
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toLowerCase();
  }
  return fallback;
}

// Fast deterministic 4D hash noise (for 4D torus seamless FBM)
function hash4(ix: number, iy: number, iz: number, iw: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + iw * 1274126177 + seed * 1597334677) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function seededRand(seed: number, step: number): number {
  return hash4(step * 17 + 3, step * 31 + 7, step * 13 + 11, 5, seed);
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function valueNoise4D(x: number, y: number, z: number, w: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const iw = Math.floor(w);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);
  const fw = fade(w - iw);

  let sum = 0;
  for (let dw = 0; dw <= 1; dw++) {
    const ww = dw === 0 ? 1 - fw : fw;
    for (let dz = 0; dz <= 1; dz++) {
      const wz = (dz === 0 ? 1 - fz : fz) * ww;
      for (let dy = 0; dy <= 1; dy++) {
        const wy = (dy === 0 ? 1 - fy : fy) * wz;
        const h0 = hash4(ix, iy + dy, iz + dz, iw + dw, seed);
        const h1 = hash4(ix + 1, iy + dy, iz + dz, iw + dw, seed);
        sum += lerp(h0, h1, fx) * wy;
      }
    }
  }
  return sum;
}

function fbm4D(
  x: number,
  y: number,
  z: number,
  w: number,
  octaves: number,
  seed: number,
): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    val += amp * valueNoise4D(x * freq, y * freq, z * freq, w * freq, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return val / Math.max(1e-6, norm);
}

function periodicWorley(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number,
  jitter = 0.85,
): {f1: number; f2: number; cellId: number} {
  const px = u * periodX;
  const py = v * periodY;
  const cx = Math.floor(px);
  const cy = Math.floor(py);
  let f1 = 999;
  let f2 = 999;
  let cellId = 0;

  for (let dy = -1; dy <= 1; dy++) {
    const ny = (((cy + dy) % periodY) + periodY) % periodY;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = (((cx + dx) % periodX) + periodX) % periodX;
      const rx = hash4(nx, ny, 11, 3, seed);
      const ry = hash4(nx, ny, 29, 7, seed);
      const fx = cx + dx + 0.5 + (rx - 0.5) * jitter;
      const fy = cy + dy + 0.5 + (ry - 0.5) * jitter;
      const d = Math.hypot(px - fx, py - fy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        cellId = hash4(nx, ny, 53, 19, seed);
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return {f1, f2, cellId};
}

function quantizeSmooth(v: number, levels: number, crispness: number): number {
  const scaled = Math.max(0, Math.min(0.9999, v)) * levels;
  const base = Math.floor(scaled);
  const frac = scaled - base;
  const edge = Math.max(0.03, 0.5 * (1 - crispness));
  const smoothed = Math.max(0, Math.min(1, (frac - (0.5 - edge)) / (2 * edge)));
  return (base + smoothed) / Math.max(1, levels - 1);
}

function computeStyleWeights(style: TextureStyle, styleBlend: number) {
  const b = Math.max(0, Math.min(100, styleBlend)) / 100;
  if (style === 'realistic' && b <= 0.05) {
    return {quantizeLevels: 0, inkStrength: 0, grain: 0.14, satBoost: 1.0, celShift: 0};
  }
  if (b < 0.34) {
    const k = b / 0.34;
    return {
      quantizeLevels: 0,
      inkStrength: 0.08 * k,
      grain: lerp(0.14, 0.06, k),
      satBoost: lerp(1.0, 1.15, k),
      celShift: 0.1 * k,
    };
  }
  if (b < 0.68) {
    const k = (b - 0.34) / 0.34;
    return {
      quantizeLevels: Math.round(lerp(8, 5, k)),
      inkStrength: lerp(0.18, 0.72, k),
      grain: lerp(0.05, 0.015, k),
      satBoost: lerp(1.15, 1.32, k),
      celShift: lerp(0.15, 0.45, k),
    };
  }
  const k = (b - 0.68) / 0.32;
  return {
    quantizeLevels: Math.round(lerp(5, 4, k)),
    inkStrength: lerp(0.55, 0.85, k),
    grain: 0.01,
    satBoost: lerp(1.28, 1.36, k),
    celShift: lerp(0.5, 0.85, k),
  };
}

function adjustSaturation(c: RGB, satBoost: number): RGB {
  const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  return {
    r: lum + (c.r - lum) * satBoost,
    g: lum + (c.g - lum) * satBoost,
    b: lum + (c.b - lum) * satBoost,
  };
}

// Strictly sanitize SVG markup before passing to Sharp librsvg rasterizer
function sanitizeSvgFragment(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[^>]*\/?>/gi, '')
    .replace(/<image[^>]*\/?>/gi, '')
    .replace(/<animate[^>]*\/?>/gi, '')
    .replace(/<set[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(['"])[\s\S]*?\1/gi, '')
    .replace(/(href|xlink:href)\s*=\s*(['"])(?!#)[\s\S]*?\2/gi, '')
    .replace(/url\((?!#)/gi, 'none(')
    .replace(/javascript:/gi, '');

  // Strip outer <svg> wrapper if model accidentally included it
  cleaned = cleaned
    .replace(/^[\s\S]*?<svg[^>]*>/i, '')
    .replace(/<\/svg>\s*$/i, '');

  return cleaned.trim();
}

function extractColorThemeFromPrompt(q: string): {
  shadow: RGB;
  base: RGB;
  mid: RGB;
  highlight: RGB;
  accent: RGB;
} {
  // Check explicit color mentions in German & English
  let base: RGB = {r: 118, g: 122, b: 130};
  let shadow: RGB = {r: 42, g: 45, b: 52};
  let mid: RGB = {r: 148, g: 152, b: 162};
  let highlight: RGB = {r: 208, g: 212, b: 222};
  let accent: RGB = {r: 226, g: 184, b: 96};

  if (/kirsch|sakura|blüte|blossom|pink|rosa|magenta/.test(q)) {
    shadow = {r: 22, g: 46, b: 64};
    base = {r: 42, g: 82, b: 108};
    mid = {r: 244, g: 172, b: 196};
    highlight = {r: 255, g: 226, b: 236};
    accent = {r: 255, g: 124, b: 168};
  } else if (/lava|magma|feuer|fire|glut|vulkan|ember/.test(q)) {
    shadow = {r: 16, g: 12, b: 14};
    base = {r: 38, g: 28, b: 30};
    mid = {r: 82, g: 36, b: 28};
    highlight = {r: 245, g: 122, b: 32};
    accent = {r: 255, g: 218, b: 84};
  } else if (/galax|weltraum|space|kosmos|nebula|nebel|stern|star|universum/.test(q)) {
    shadow = {r: 8, g: 10, b: 22};
    base = {r: 24, g: 22, b: 58};
    mid = {r: 92, g: 46, b: 146};
    highlight = {r: 162, g: 212, b: 255};
    accent = {r: 245, g: 128, b: 218};
  } else if (/cyber|neon|platine|circuit|chip|matrix|synth|hologram/.test(q)) {
    shadow = {r: 10, g: 18, b: 26};
    base = {r: 22, g: 38, b: 54};
    mid = {r: 38, g: 72, b: 96};
    highlight = {r: 142, g: 242, b: 255};
    accent = {r: 34, g: 232, b: 212};
  } else if (/honig|honey|wabe|biene|bernstein|amber/.test(q)) {
    shadow = {r: 92, g: 48, b: 12};
    base = {r: 182, g: 112, b: 22};
    mid = {r: 232, g: 164, b: 38};
    highlight = {r: 255, g: 222, b: 112};
    accent = {r: 255, g: 244, b: 188};
  } else if (/eis|ice|schnee|snow|frost|gletscher|kristall/.test(q)) {
    shadow = {r: 42, g: 76, b: 112};
    base = {r: 128, g: 182, b: 224};
    mid = {r: 196, g: 230, b: 248};
    highlight = {r: 244, g: 252, b: 255};
    accent = {r: 112, g: 222, b: 255};
  } else if (/moos|moss|wald|forest|dschungel|gras|grass|blatt|farn|smaragd|emerald|jade/.test(q)) {
    shadow = {r: 28, g: 46, b: 26};
    base = {r: 68, g: 102, b: 54};
    mid = {r: 106, g: 142, b: 74};
    highlight = {r: 172, g: 206, b: 112};
    accent = {r: 196, g: 228, b: 104};
  } else if (/rost|rust|wellblech|kupfer|copper|schrott|steampunk|messing|bronze/.test(q)) {
    shadow = {r: 44, g: 28, b: 22};
    base = {r: 108, g: 76, b: 68};
    mid = {r: 164, g: 82, b: 44};
    highlight = {r: 204, g: 142, b: 98};
    accent = {r: 214, g: 102, b: 42};
  } else if (/wasser|water|teich|pond|ozean|ocean|meer|regen|pfütze/.test(q)) {
    shadow = {r: 16, g: 48, b: 74};
    base = {r: 34, g: 94, b: 132};
    mid = {r: 68, g: 148, b: 186};
    highlight = {r: 194, g: 238, b: 255};
    accent = {r: 118, g: 216, b: 242};
  } else if (/ziegel|brick|terracotta|backstein/.test(q)) {
    shadow = {r: 68, g: 36, b: 32};
    base = {r: 148, g: 64, b: 48};
    mid = {r: 178, g: 88, b: 66};
    highlight = {r: 214, g: 168, b: 142};
    accent = {r: 212, g: 198, b: 178};
  } else if (/holz|wood|eiche|oak|walnuss|bambus|bamboo|tatami|rinde/.test(q)) {
    shadow = {r: 58, g: 36, b: 20};
    base = {r: 126, g: 84, b: 50};
    mid = {r: 164, g: 116, b: 72};
    highlight = {r: 206, g: 164, b: 114};
    accent = {r: 222, g: 186, b: 132};
  } else if (/carbon|obsidian|schwarz|black|dunkel|dark|nacht|night/.test(q)) {
    shadow = {r: 12, g: 13, b: 16};
    base = {r: 28, g: 30, b: 36};
    mid = {r: 54, g: 58, b: 68};
    highlight = {r: 118, g: 124, b: 138};
    accent = {r: 220, g: 48, b: 56};
  } else if (/gold|kintsugi|könig|royal|sand|wüste/.test(q)) {
    shadow = {r: 54, g: 42, b: 26};
    base = {r: 138, g: 114, b: 76};
    mid = {r: 198, g: 162, b: 86};
    highlight = {r: 252, g: 224, b: 126};
    accent = {r: 255, g: 242, b: 168};
  } else if (/marmor|marble|weiß|white|silber|silver|titan|porzellan/.test(q)) {
    shadow = {r: 96, g: 104, b: 118};
    base = {r: 196, g: 202, b: 212};
    mid = {r: 228, g: 232, b: 238};
    highlight = {r: 252, g: 253, b: 255};
    accent = {r: 212, g: 178, b: 106};
  }

  // Secondary explicit color modifier (e.g. "schwarz mit roten Streifen" or "goldene Adern")
  if (/rot|red|crimson|blut|rubin/.test(q)) accent = {r: 226, g: 46, b: 56};
  if (/blau|blue|azur|saphir/.test(q)) accent = {r: 62, g: 148, b: 248};
  if (/grün|green|gift|lime/.test(q)) accent = {r: 84, g: 214, b: 96};
  if (/gold|gelb|yellow/.test(q)) accent = {r: 246, g: 204, b: 72};
  if (/lila|violett|purple/.test(q)) accent = {r: 176, g: 92, b: 246};
  if (/türkis|cyan|aqua/.test(q)) accent = {r: 46, g: 226, b: 236};
  if (/orange|amber/.test(q)) accent = {r: 252, g: 132, b: 36};

  return {shadow, base, mid, highlight, accent};
}

// Local multi-motif procedural + SVG generator (works offline & deterministic without API key)
function buildLocalBlueprintFromPrompt(params: ProceduralTextureParams): TextureBlueprint {
  const q = params.prompt.toLowerCase();
  const seed = Math.abs(Math.round(params.seed)) || 42;
  const theme = extractColorThemeFromPrompt(q);

  if (params.primaryColor) theme.base = hexToRgb(params.primaryColor, theme.base);
  if (params.secondaryColor) theme.shadow = hexToRgb(params.secondaryColor, theme.shadow);
  if (params.accentColor) theme.accent = hexToRgb(params.accentColor, theme.accent);

  const shadowHex = rgbToHex(theme.shadow);
  const baseHex = rgbToHex(theme.base);
  const midHex = rgbToHex(theme.mid);
  const highlightHex = rgbToHex(theme.highlight);
  const accentHex = rgbToHex(theme.accent);

  let baseSurface: BaseSurfaceType = 'fbm_organic';
  let svgDefs = '';
  const motifs: string[] = [];
  let motifRelief = 0.45;
  let warp = 0.4;
  let veinContrast = 0.5;
  let roughnessBase = 0.65;
  let bumpDepth = 4.2;

  // Map explicit non-auto patterns if chosen manually
  if (params.pattern === 'stone_brick') baseSurface = 'stone_masonry';
  else if (params.pattern === 'wood_planks') baseSurface = 'wood_grain';
  else if (params.pattern === 'metal_scifi') baseSurface = 'circuit_board';
  else if (params.pattern === 'fabric_weave') baseSurface = 'woven_cloth';
  else if (params.pattern === 'organic_scales') baseSurface = 'voronoi_cells';
  else if (params.pattern === 'terrain_rock') baseSurface = 'fbm_organic';
  else if (params.pattern === 'energy_marble') baseSurface = 'marble_veins';
  else if (params.pattern === 'abstract_noise') baseSurface = 'water_ripples';

  // Rich prompt-driven motif synthesis (works on 'auto' AND enriches manual patterns)
  if (/kirsch|sakura|blüte|blossom|blume|flower|rose/.test(q)) {
    baseSurface = /holz|wood|tisch|plank/.test(q) ? 'wood_grain' : 'water_ripples';
    roughnessBase = 0.25;
    motifRelief = 0.55;
    const count = 9 + Math.round(params.scale * 1.4);
    for (let i = 0; i < count; i++) {
      const cx = seededRand(seed, i * 5 + 1) * 512;
      const cy = seededRand(seed, i * 5 + 2) * 512;
      const r = 14 + seededRand(seed, i * 5 + 3) * 20;
      const rot = Math.round(seededRand(seed, i * 5 + 4) * 360);
      const isFull = i % 2 === 0;
      if (isFull) {
        let petals = '';
        for (let p = 0; p < 5; p++) {
          const ang = p * 72;
          petals += `<ellipse cx="0" cy="${(-r * 0.62).toFixed(1)}" rx="${(r * 0.34).toFixed(1)}" ry="${(r * 0.52).toFixed(1)}" fill="${highlightHex}" stroke="${accentHex}" stroke-width="1.5" transform="rotate(${ang})"/>`;
        }
        motifs.push(
          `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(${rot})">${petals}<circle cx="0" cy="0" r="${(r * 0.22).toFixed(1)}" fill="${accentHex}"/></g>`,
        );
      } else {
        motifs.push(
          `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(r * 0.55).toFixed(1)}" ry="${(r * 0.28).toFixed(1)}" fill="${midHex}" fill-opacity="0.9" transform="rotate(${rot} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`,
        );
      }
    }
  } else if (/platine|circuit|chip|cyber|tech|matrix|schaltkreis/.test(q)) {
    baseSurface = 'circuit_board';
    roughnessBase = 0.32;
    bumpDepth = 5.0;
    motifRelief = 0.65;
    const traces = 14 + params.scale * 2;
    for (let i = 0; i < traces; i++) {
      const x1 = Math.round(seededRand(seed, i * 6 + 1) * 16) * 32;
      const y1 = Math.round(seededRand(seed, i * 6 + 2) * 16) * 32;
      const dx = (Math.round(seededRand(seed, i * 6 + 3) * 6) - 3) * 32;
      const dy = (Math.round(seededRand(seed, i * 6 + 4) * 6) - 3) * 32;
      const mx = x1 + dx * 0.5;
      motifs.push(
        `<polyline points="${x1},${y1} ${mx},${y1} ${mx + (dy > 0 ? 18 : -18)},${y1 + dy} ${x1 + dx},${y1 + dy}" fill="none" stroke="${accentHex}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.88"/>`,
      );
      motifs.push(`<circle cx="${x1}" cy="${y1}" r="5.5" fill="${highlightHex}" stroke="${shadowHex}" stroke-width="1.8"/>`);
      if (i % 4 === 0) {
        motifs.push(
          `<rect x="${x1 - 16}" y="${y1 - 16}" width="32" height="32" rx="4" fill="${shadowHex}" stroke="${midHex}" stroke-width="2.5"/>`,
        );
      }
    }
  } else if (/honig|honey|wabe|biene|hex/.test(q)) {
    baseSurface = 'hex_grid';
    roughnessBase = 0.22;
    bumpDepth = 5.4;
    motifRelief = 0.7;
    const cols = 6;
    const dx = 512 / cols;
    const dy = dx * 0.866;
    const r = dx * 0.52;
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = (col + (row % 2 === 1 ? 0.5 : 0)) * dx;
        const cy = row * dy;
        const pts: string[] = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k + Math.PI / 6;
          pts.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
        }
        const tone = seededRand(seed, row * 19 + col) > 0.4 ? midHex : highlightHex;
        motifs.push(
          `<polygon points="${pts.join(' ')}" fill="${tone}" fill-opacity="0.52" stroke="${shadowHex}" stroke-width="4"/>`,
        );
      }
    }
  } else if (/galax|weltraum|space|nebula|kosmos|stern|star|nachthimmel/.test(q)) {
    baseSurface = 'fbm_organic';
    warp = 1.25;
    roughnessBase = 0.85;
    motifRelief = 0.15;
    svgDefs = `<radialGradient id="neb" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="${accentHex}" stop-opacity="0.55"/><stop offset="60%" stop-color="${midHex}" stop-opacity="0.22"/><stop offset="100%" stop-color="${shadowHex}" stop-opacity="0"/></radialGradient>`;
    for (let i = 0; i < 6; i++) {
      const cx = seededRand(seed, i * 4 + 1) * 512;
      const cy = seededRand(seed, i * 4 + 2) * 512;
      const r = 70 + seededRand(seed, i * 4 + 3) * 120;
      motifs.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="url(#neb)"/>`);
    }
    const stars = 45 + params.scale * 6;
    for (let i = 0; i < stars; i++) {
      const cx = seededRand(seed + 9, i * 3 + 1) * 512;
      const cy = seededRand(seed + 9, i * 3 + 2) * 512;
      const sr = 1.2 + seededRand(seed + 9, i * 3 + 3) * 3.4;
      motifs.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${sr.toFixed(1)}" fill="${highlightHex}" fill-opacity="0.92"/>`);
      if (i % 7 === 0) {
        const sp = sr * 3.8;
        motifs.push(
          `<path d="M ${cx} ${cy - sp} L ${cx} ${cy + sp} M ${cx - sp} ${cy} L ${cx + sp} ${cy}" stroke="${highlightHex}" stroke-width="1.4" stroke-opacity="0.85"/>`,
        );
      }
    }
  } else if (/schnee|snow|kristall|crystal|eis|ice|frost|flocke/.test(q)) {
    baseSurface = 'voronoi_cells';
    roughnessBase = 0.18;
    bumpDepth = 4.8;
    motifRelief = 0.55;
    const flakes = 10 + params.scale;
    for (let i = 0; i < flakes; i++) {
      const cx = seededRand(seed, i * 4 + 1) * 512;
      const cy = seededRand(seed, i * 4 + 2) * 512;
      const r = 12 + seededRand(seed, i * 4 + 3) * 24;
      const rot = Math.round(seededRand(seed, i * 4 + 4) * 60);
      let arms = '';
      for (let k = 0; k < 6; k++) {
        const a = (k * 60 + rot) * (Math.PI / 180);
        const ex = cx + Math.cos(a) * r;
        const ey = cy + Math.sin(a) * r;
        arms += `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${highlightHex}" stroke-width="2.2" stroke-linecap="round"/>`;
      }
      motifs.push(arms);
    }
  } else if (/buntglas|stained|mosaik|mosaic|kirchenfenster|prisma/.test(q)) {
    baseSurface = 'voronoi_cells';
    roughnessBase = 0.2;
    bumpDepth = 5.5;
    motifRelief = -0.4;
    const palette = [accentHex, midHex, highlightHex, baseHex, '#e11d48', '#2563eb', '#eab308', '#10b981'];
    const grid = 6;
    const step = 512 / grid;
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const x = gx * step;
        const y = gy * step;
        const col1 = palette[Math.floor(seededRand(seed, gy * 31 + gx * 7) * palette.length)];
        const col2 = palette[Math.floor(seededRand(seed, gy * 17 + gx * 13 + 5) * palette.length)];
        const mx = x + step * (0.35 + seededRand(seed, gx * 11 + gy) * 0.3);
        const my = y + step * (0.35 + seededRand(seed, gy * 19 + gx) * 0.3);
        motifs.push(
          `<polygon points="${x},${y} ${x + step},${y} ${mx},${my}" fill="${col1}" fill-opacity="0.72" stroke="#18181b" stroke-width="3.5"/>`,
          `<polygon points="${x},${y} ${mx},${my} ${x},${y + step}" fill="${col2}" fill-opacity="0.72" stroke="#18181b" stroke-width="3.5"/>`,
          `<polygon points="${x + step},${y} ${x + step},${y + step} ${mx},${my}" fill="${col2}" fill-opacity="0.68" stroke="#18181b" stroke-width="3.5"/>`,
          `<polygon points="${x},${y + step} ${mx},${my} ${x + step},${y + step}" fill="${col1}" fill-opacity="0.68" stroke="#18181b" stroke-width="3.5"/>`,
        );
      }
    }
  } else if (/wellblech|corrugated|rost|rust|einschuss|bullet|niete|rivet/.test(q)) {
    baseSurface = 'brushed_metal';
    roughnessBase = 0.45;
    bumpDepth = 5.8;
    motifRelief = -0.75;
    const stripes = 12;
    const w = 512 / stripes;
    for (let i = 0; i < stripes; i++) {
      motifs.push(
        `<rect x="${(i * w).toFixed(1)}" y="0" width="${(w * 0.45).toFixed(1)}" height="512" fill="${shadowHex}" fill-opacity="0.32"/>`,
      );
    }
    if (/einschuss|bullet|loch|hole|schaden/.test(q)) {
      for (let i = 0; i < 6; i++) {
        const cx = seededRand(seed, i * 3 + 1) * 512;
        const cy = seededRand(seed, i * 3 + 2) * 512;
        const r = 8 + seededRand(seed, i * 3 + 3) * 10;
        motifs.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 1.45).toFixed(1)}" fill="${accentHex}" fill-opacity="0.45"/>`,
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#09090b" stroke="${highlightHex}" stroke-width="2"/>`,
        );
      }
    }
  } else if (/streifen|stripe|rallye|carbon|kevlar/.test(q)) {
    baseSurface = /carbon|kevlar/.test(q) ? 'woven_cloth' : 'brushed_metal';
    roughnessBase = 0.28;
    motifRelief = 0.2;
    if (/streifen|stripe|rallye/.test(q)) {
      motifs.push(
        `<rect x="196" y="-32" width="44" height="576" fill="${accentHex}" fill-opacity="0.9"/>`,
        `<rect x="256" y="-32" width="18" height="576" fill="${accentHex}" fill-opacity="0.85"/>`,
      );
    }
  } else if (/kintsugi|riss|crack|blitz|lightning/.test(q)) {
    baseSurface = 'marble_veins';
    roughnessBase = 0.25;
    bumpDepth = 5.2;
    motifRelief = 0.55;
    for (let i = 0; i < 10; i++) {
      let x = seededRand(seed, i * 7 + 1) * 512;
      let y = seededRand(seed, i * 7 + 2) * 512;
      let d = `M ${x.toFixed(1)} ${y.toFixed(1)}`;
      for (let s = 0; s < 5; s++) {
        x += (seededRand(seed, i * 19 + s * 2) - 0.5) * 90;
        y += (seededRand(seed, i * 19 + s * 2 + 1) - 0.5) * 90;
        d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      motifs.push(`<path d="${d}" fill="none" stroke="${accentHex}" stroke-width="3.2" stroke-linecap="round"/>`);
    }
  } else if (/graffiti|bunt|street|spray/.test(q)) {
    baseSurface = 'stone_masonry';
    roughnessBase = 0.78;
    motifRelief = 0.1;
    const cols = ['#ef4444', '#facc15', '#22d3ee', '#a855f7', '#4ade80', accentHex];
    for (let i = 0; i < 14; i++) {
      const cx = seededRand(seed, i * 4 + 1) * 512;
      const cy = seededRand(seed, i * 4 + 2) * 512;
      const r = 24 + seededRand(seed, i * 4 + 3) * 48;
      const c = cols[i % cols.length];
      motifs.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${c}" fill-opacity="0.52"/>`,
      );
    }
  } else if (/schach|checker|fliese|tile|tatami/.test(q)) {
    baseSurface = 'checkered_tile';
    roughnessBase = 0.3;
    bumpDepth = 4.6;
  } else if (/schuppen|scale|drache|dragon|reptil|schlange/.test(q)) {
    baseSurface = 'voronoi_cells';
    roughnessBase = 0.35;
    bumpDepth = 5.5;
    const cols = 8;
    const dx = 512 / cols;
    const r = dx * 0.62;
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = (col + (row % 2 === 1 ? 0.5 : 0)) * dx;
        const cy = row * (dx * 0.72);
        motifs.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${midHex}" fill-opacity="0.35" stroke="${shadowHex}" stroke-width="3"/>`,
        );
      }
    }
  } else if (/ziegel|brick|mauer|kopfstein|cobble|pflaster/.test(q)) {
    baseSurface = 'stone_masonry';
    roughnessBase = 0.78;
    bumpDepth = 5.5;
  } else if (/holz|wood|planke|brett|rinde/.test(q)) {
    baseSurface = 'wood_grain';
    roughnessBase = 0.65;
    bumpDepth = 4.5;
  } else if (/wasser|water|teich|ozean|welle/.test(q)) {
    baseSurface = 'water_ripples';
    roughnessBase = 0.14;
    bumpDepth = 3.2;
  } else if (/stoff|fabric|textil|leder|gewebe/.test(q)) {
    baseSurface = 'woven_cloth';
    roughnessBase = 0.82;
  } else if (/marmor|marble|lava|magma|energie/.test(q)) {
    baseSurface = 'marble_veins';
    roughnessBase = 0.25;
  } else if (/metall|metal|stahl|steel|panzer|armor/.test(q)) {
    baseSurface = 'brushed_metal';
    roughnessBase = 0.32;
  }

  return {
    baseSurface,
    colors: {
      shadow: shadowHex,
      base: baseHex,
      mid: midHex,
      highlight: highlightHex,
      accent: accentHex,
    },
    surfaceParams: {
      warp,
      veinContrast,
      grainStrength: 0.45,
      roughnessBase,
      bumpDepth,
    },
    svgDefs,
    svgMotifs: motifs.join('\n'),
    motifRelief,
    notes: `Prozedural & Vektor-Motive aus Prompt (${baseSurface})`,
  };
}

async function rasterizeWrappedSvg(
  svgDefs: string,
  svgMotifs: string,
  size: number,
  seamless: boolean,
): Promise<Buffer | null> {
  if (!svgMotifs.trim()) return null;

  const offsets = seamless
    ? [
        [-512, -512],
        [0, -512],
        [512, -512],
        [-512, 0],
        [0, 0],
        [512, 0],
        [-512, 512],
        [0, 512],
        [512, 512],
      ]
    : [[0, 0]];

  const instances = offsets
    .map(([dx, dy]) =>
      dx === 0 && dy === 0
        ? `<use href="#vs-motif-tile" />`
        : `<use href="#vs-motif-tile" transform="translate(${dx},${dy})" />`,
    )
    .join('\n');

  const svgDoc = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">
  <defs>
    ${svgDefs}
    <g id="vs-motif-tile">
      ${svgMotifs}
    </g>
  </defs>
  ${instances}
</svg>`;

  try {
    const {data} = await sharp(Buffer.from(svgDoc))
      .resize(size, size)
      .ensureAlpha()
      .raw()
      .toBuffer({resolveWithObject: true});
    return data;
  } catch {
    return null;
  }
}

export async function generateProceduralTexture(
  params: ProceduralTextureParams,
): Promise<GeneratedTextureResult> {
  const targetSize = params.resolution;
  const synthSize = targetSize > 768 ? 768 : targetSize;
  const blueprint = buildLocalBlueprintFromPrompt(params);

  const shadowRgb = hexToRgb(blueprint.colors.shadow, {r: 40, g: 40, b: 48});
  const baseRgb = hexToRgb(blueprint.colors.base, {r: 120, g: 122, b: 130});
  const midRgb = hexToRgb(blueprint.colors.mid, {r: 158, g: 162, b: 170});
  const highlightRgb = hexToRgb(blueprint.colors.highlight, {r: 224, g: 228, b: 234});
  const accentRgb = hexToRgb(blueprint.colors.accent, {r: 245, g: 185, b: 84});

  const heightBuf = new Float32Array(synthSize * synthSize);
  const maskBuf = new Float32Array(synthSize * synthSize);
  const tileScale = Math.max(1, Math.min(12, Math.round(params.scale)));
  const octaves = Math.max(2, Math.min(5, Math.round(2 + params.detail * 3)));
  const sw = computeStyleWeights(params.style, params.styleBlend);

  const twoPi = Math.PI * 2;
  const seed = Math.abs(Math.round(params.seed)) || 42;
  const surface = blueprint.baseSurface;
  const warpAmt = blueprint.surfaceParams.warp;

  for (let y = 0; y < synthSize; y++) {
    const v = y / synthSize;
    const angV = v * twoPi;
    const nz = Math.cos(angV);
    const nw = Math.sin(angV);

    for (let x = 0; x < synthSize; x++) {
      const u = x / synthSize;
      const angU = u * twoPi;
      const nx = Math.cos(angU);
      const ny = Math.sin(angU);

      const baseFreq = tileScale * 0.55;
      const nMacro = params.seamless
        ? fbm4D(nx * baseFreq, ny * baseFreq, nz * baseFreq, nw * baseFreq, octaves, seed)
        : fbm4D(u * tileScale * 2.2, v * tileScale * 2.2, 0.3, 0.7, octaves, seed);

      const nMicro = params.seamless
        ? fbm4D(
            nx * baseFreq * 2.8 + 4.1,
            ny * baseFreq * 2.8 - 1.7,
            nz * baseFreq * 2.8 + 2.3,
            nw * baseFreq * 2.8,
            Math.max(2, octaves - 1),
            seed + 313,
          )
        : fbm4D(u * tileScale * 6.0 + 4.1, v * tileScale * 6.0 - 1.7, 1.1, 2.2, 2, seed + 313);

      let h = nMacro;
      let mask = 0;

      if (surface === 'stone_masonry') {
        const rows = Math.max(2, tileScale * 2);
        const cols = Math.max(2, tileScale);
        const warpU = u + (nMacro - 0.5) * 0.014 * warpAmt;
        const warpV = v + (nMicro - 0.5) * 0.014 * warpAmt;
        const rowFloat = (((warpV * rows) % rows) + rows) % rows;
        const rowIdx = Math.floor(rowFloat);
        const stagger = rowIdx % 2 === 1 ? 0.5 : 0;
        const colFloat = (((warpU * cols + stagger) % cols) + cols) % cols;
        const fx = colFloat - Math.floor(colFloat);
        const fy = rowFloat - rowIdx;
        const edgeX = Math.min(fx, 1 - fx);
        const edgeY = Math.min(fy, 1 - fy);
        const mortar = Math.min(edgeX * 1.0, edgeY * 1.8);
        const bevel = Math.max(0, Math.min(1, (mortar - 0.045) / 0.09));
        const colIdx = Math.floor(colFloat);
        const brickTone = hash4(colIdx, rowIdx, 7, 13, seed);
        h = bevel * (0.52 + brickTone * 0.25 + nMacro * 0.23) + (1 - bevel) * 0.08;
        mask = bevel < 0.25 ? -1 : brickTone > 0.78 ? (nMicro - 0.35) * 0.9 : 0;
      } else if (surface === 'wood_grain') {
        const planks = Math.max(2, tileScale * 2);
        const pf = (((u * planks) % planks) + planks) % planks;
        const pIdx = Math.floor(pf);
        const px = pf - pIdx;
        const seamX = Math.min(px, 1 - px);
        const plankTone = hash4(pIdx, 3, 9, 1, seed);
        const vOffset = plankTone * 3.7;
        const grainCoord =
          (px * 4.5 + nMacro * 1.45 + Math.sin((v + vOffset) * twoPi * 2) * 0.15) * 3.5;
        const ring = 0.5 + 0.5 * Math.sin(grainCoord * Math.PI + nMicro * 4.0);
        const seamMask = Math.max(0, Math.min(1, (seamX - 0.02) / 0.05));
        h = seamMask * (0.35 + ring * 0.45 + plankTone * 0.18 + nMicro * 0.1);
        mask = seamMask < 0.3 ? -1 : ring * 0.55;
      } else if (surface === 'brushed_metal') {
        const streak = params.seamless
          ? fbm4D(nx * 0.45, ny * 0.45, nz * tileScale * 7.5, nw * tileScale * 7.5, 3, seed + 51)
          : fbm4D(u * 1.2, v * tileScale * 18, 0.2, 0.5, 3, seed + 51);
        h = 0.45 + streak * 0.35 + nMicro * 0.16;
        mask = (streak - 0.5) * 0.6;
      } else if (surface === 'circuit_board') {
        const grid = Math.max(2, tileScale);
        const gu = (((u * grid) % grid) + grid) % grid;
        const gv = (((v * grid) % grid) + grid) % grid;
        const fx = gu - Math.floor(gu);
        const fy = gv - Math.floor(gv);
        const groove = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy));
        const plateBevel = Math.max(0, Math.min(1, (groove - 0.03) / 0.045));
        const plateTone = hash4(Math.floor(gu), Math.floor(gv), 41, 17, seed);
        h = plateBevel * (0.48 + plateTone * 0.22 + nMicro * 0.14) + (1 - plateBevel) * 0.12;
        mask = plateBevel < 0.3 ? -1 : (plateTone - 0.5) * 0.4;
      } else if (surface === 'woven_cloth') {
        const threads = Math.max(6, tileScale * 6);
        const tu = u * threads;
        const tv = v * threads;
        const ix = Math.floor(tu);
        const iy = Math.floor(tv);
        const warp = Math.sin((tu - ix) * Math.PI);
        const weft = Math.sin((tv - iy) * Math.PI);
        const overUnder = (ix + iy) % 2 === 0;
        const weave = overUnder ? Math.max(warp * 0.9, weft * 0.45) : Math.max(weft * 0.9, warp * 0.45);
        h = weave * 0.72 + nMacro * 0.22 + nMicro * 0.1;
        mask = overUnder ? 0.25 * weave : -0.25;
      } else if (surface === 'voronoi_cells') {
        const cols = Math.max(3, tileScale * 2);
        const w = periodicWorley(
          u + (nMacro - 0.5) * 0.025 * warpAmt,
          v + (nMicro - 0.5) * 0.025 * warpAmt,
          cols,
          cols,
          seed,
          0.78,
        );
        const edge = Math.max(0, Math.min(1, (w.f2 - w.f1) * 2.4));
        h = edge * (0.52 + w.cellId * 0.28 + nMicro * 0.2);
        mask = edge < 0.18 ? -1 : w.cellId > 0.65 ? 0.5 : 0;
      } else if (surface === 'water_ripples') {
        const w = periodicWorley(u, v, tileScale * 2, tileScale * 2, seed, 0.9);
        const ripple = 0.5 + 0.5 * Math.sin(w.f1 * 18 - nMacro * 4.0);
        h = 0.38 + ripple * 0.34 + nMicro * 0.22;
        mask = ripple > 0.76 ? (ripple - 0.76) * 2.2 : (nMacro - 0.5) * 0.4;
      } else if (surface === 'marble_veins') {
        const turb = nMacro * (2.0 + warpAmt) + nMicro * 0.85;
        const vein = Math.pow(1 - Math.abs(Math.sin((u * tileScale + turb) * Math.PI)), 4.2);
        h = 0.42 + nMacro * 0.32 + vein * 0.34;
        mask = vein > 0.35 ? Math.min(1, (vein - 0.35) * 1.5) : (nMacro - 0.5) * 0.35;
      } else if (surface === 'hex_grid') {
        const gx = u * tileScale * 3;
        const gy = v * tileScale * 3;
        const hx = Math.abs((gx % 1) - 0.5);
        const hy = Math.abs((gy % 1) - 0.5);
        const dHex = Math.max(hx, hy * 0.866 + hx * 0.5);
        const wall = Math.max(0, Math.min(1, (0.48 - dHex) / 0.08));
        h = wall * (0.55 + nMacro * 0.3) + (1 - wall) * 0.15;
        mask = wall < 0.25 ? -0.9 : (nMacro - 0.45) * 0.6;
      } else if (surface === 'checkered_tile') {
        const cells = Math.max(2, tileScale * 2);
        const cx = Math.floor(u * cells);
        const cy = Math.floor(v * cells);
        const fx = u * cells - cx;
        const fy = v * cells - cy;
        const edge = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy));
        const bevel = Math.max(0, Math.min(1, (edge - 0.025) / 0.04));
        const even = (cx + cy) % 2 === 0;
        h = bevel * ((even ? 0.72 : 0.38) + nMicro * 0.16) + (1 - bevel) * 0.08;
        mask = bevel < 0.3 ? -1 : even ? 0.35 : -0.35;
      } else if (surface === 'radial_burst') {
        const dx = u - 0.5;
        const dy = v - 0.5;
        const r = Math.hypot(dx, dy);
        const burst = 0.5 + 0.5 * Math.cos(Math.atan2(dy, dx) * tileScale * 4 + nMacro * 2.5);
        h = Math.max(0, Math.min(1, (1 - r * 1.2) * 0.55 + burst * 0.3 + nMicro * 0.15));
        mask = burst > 0.6 ? (burst - 0.6) * 1.5 : 0;
      } else {
        // fbm_organic
        const swirl = 0.5 + 0.5 * Math.sin((nMacro * (2.2 + warpAmt) + nMicro * 0.8) * Math.PI);
        h = nMacro * 0.58 + swirl * 0.27 + nMicro * 0.15;
        mask = swirl > 0.65 ? (swirl - 0.65) * 1.8 : (nMacro - 0.5) * 0.4;
      }

      const idx = y * synthSize + x;
      heightBuf[idx] = Math.max(0, Math.min(1, h));
      maskBuf[idx] = mask;
    }
  }

  // Rasterize wrapped 3x3 SVG motif layer (when present)
  const svgRgba = await rasterizeWrappedSvg(
    blueprint.svgDefs,
    blueprint.svgMotifs,
    synthSize,
    params.seamless,
  );

  // Inject SVG motif relief into heightfield before Normal & Roughness computation
  if (svgRgba) {
    for (let i = 0; i < synthSize * synthSize; i++) {
      const alpha = svgRgba[i * 4 + 3] / 255;
      if (alpha > 0.02) {
        heightBuf[i] = Math.max(
          0,
          Math.min(1, heightBuf[i] + alpha * blueprint.motifRelief * 0.42),
        );
      }
    }
  }

  const albedoRaw = Buffer.alloc(synthSize * synthSize * 3);
  const bumpRaw = Buffer.alloc(synthSize * synthSize * 3);
  const roughRaw = Buffer.alloc(synthSize * synthSize);
  const normalStrength = blueprint.surfaceParams.bumpDepth;

  for (let y = 0; y < synthSize; y++) {
    const ym = (y - 1 + synthSize) % synthSize;
    const yp = (y + 1) % synthSize;

    for (let x = 0; x < synthSize; x++) {
      const xm = (x - 1 + synthSize) % synthSize;
      const xp = (x + 1) % synthSize;
      const idx = y * synthSize + x;
      const bOff = idx * 3;

      const hC = heightBuf[idx];
      const hL = heightBuf[y * synthSize + xm];
      const hR = heightBuf[y * synthSize + xp];
      const hU = heightBuf[ym * synthSize + x];
      const hD = heightBuf[yp * synthSize + x];

      const dx = (hL - hR) * normalStrength;
      const dy = (hU - hD) * normalStrength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      bumpRaw[bOff] = clampByte((dx * invLen * 0.5 + 0.5) * 255);
      bumpRaw[bOff + 1] = clampByte((dy * invLen * 0.5 + 0.5) * 255);
      bumpRaw[bOff + 2] = clampByte((invLen * 0.5 + 0.5) * 255);

      const roughBase = blueprint.surfaceParams.roughnessBase;
      const roughVal = Math.max(0.08, Math.min(0.98, roughBase + (0.5 - hC) * 0.42));
      roughRaw[idx] = clampByte(roughVal * 255);

      // Base surface color before motif blend
      const mVal = maskBuf[idx];
      let lum = hC;
      if (sw.grain > 0.005) {
        const g = (hash4(x, y, 17, 31, seed) - 0.5) * sw.grain * blueprint.surfaceParams.grainStrength;
        lum = Math.max(0, Math.min(1, lum + g));
      }

      let col: RGB;
      if (mVal < -0.2) {
        col = mixRgb(shadowRgb, baseRgb, Math.max(0, 1 + mVal) * lum);
      } else {
        col = mixRgb(baseRgb, midRgb, 0.25 + lum * 0.75);
        if (mVal > 0.1) {
          col = mixRgb(col, accentRgb, Math.min(0.9, mVal));
        } else if (lum > 0.74) {
          col = mixRgb(col, highlightRgb, (lum - 0.74) * (1.2 + sw.celShift * 0.8));
        }
      }

      // Composite prompt-generated SVG artwork on top
      if (svgRgba) {
        const sOff = idx * 4;
        const alpha = svgRgba[sOff + 3] / 255;
        if (alpha > 0.005) {
          col = mixRgb(
            col,
            {r: svgRgba[sOff], g: svgRgba[sOff + 1], b: svgRgba[sOff + 2]},
            alpha,
          );
        }
      }

      // Style pipeline: Realistic -> Stylized -> Cartoon -> Anime
      const finalLum = (0.299 * col.r + 0.587 * col.g + 0.114 * col.b) / 255;
      if (sw.quantizeLevels >= 3 && finalLum > 0.005) {
        const qLum = quantizeSmooth(finalLum, sw.quantizeLevels, 0.72 + sw.celShift * 0.2);
        const ratio = qLum / finalLum;
        col = {
          r: Math.min(255, col.r * ratio),
          g: Math.min(255, col.g * ratio),
          b: Math.min(255, col.b * ratio),
        };
      }

      if (sw.celShift > 0.2) {
        if (finalLum < 0.38) {
          col = mixRgb(
            col,
            {r: col.r * 0.78, g: col.g * 0.84, b: Math.min(255, col.b * 1.15 + 14)},
            sw.celShift * 0.42,
          );
        } else if (finalLum > 0.78) {
          col = mixRgb(
            col,
            {r: Math.min(255, col.r * 1.1 + 12), g: Math.min(255, col.g * 1.08 + 8), b: col.b * 0.94},
            sw.celShift * 0.35,
          );
        }
      }

      col = adjustSaturation(col, sw.satBoost);

      if (sw.inkStrength > 0.05) {
        const grad = Math.hypot(hR - hL, hD - hU);
        const inkThreshold = 0.095;
        if (grad > inkThreshold) {
          const lineAlpha = Math.min(0.92, ((grad - inkThreshold) / 0.14) * sw.inkStrength);
          col = mixRgb(col, {r: 18, g: 16, b: 24}, lineAlpha);
        }
      }

      albedoRaw[bOff] = clampByte(col.r);
      albedoRaw[bOff + 1] = clampByte(col.g);
      albedoRaw[bOff + 2] = clampByte(col.b);
    }
  }

  let albedoPipe = sharp(albedoRaw, {raw: {width: synthSize, height: synthSize, channels: 3}});
  let bumpPipe = sharp(bumpRaw, {raw: {width: synthSize, height: synthSize, channels: 3}});
  let roughPipe = sharp(roughRaw, {raw: {width: synthSize, height: synthSize, channels: 1}});

  if (targetSize !== synthSize) {
    albedoPipe = albedoPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
    bumpPipe = bumpPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
    roughPipe = roughPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
  }

  const albedoBuffer =
    params.exportFormat === 'webp'
      ? await albedoPipe.webp({quality: params.webpQuality}).toBuffer()
      : await albedoPipe.png({compressionLevel: 8}).toBuffer();

  const [bumpPngBuffer, roughnessPngBuffer] = await Promise.all([
    bumpPipe.png({compressionLevel: 7}).toBuffer(),
    roughPipe.png({compressionLevel: 7}).toBuffer(),
  ]);

  return {
    albedoBuffer,
    albedoMime: params.exportFormat === 'webp' ? 'image/webp' : 'image/png',
    bumpPngBuffer,
    roughnessPngBuffer,
    width: targetSize,
    height: targetSize,
    promptNotes: blueprint.notes,
    resolvedColors: {
      primary: blueprint.colors.base,
      secondary: blueprint.colors.shadow,
      accent: blueprint.colors.accent,
    },
  };
}

// 4-Quadrant Toroidal Periodic Seamless Weighting (Zero seam on all 4 borders!)
function makeSeamlessRGB(src: Buffer | Uint8Array, size: number, blendWidthPct: number): Buffer {
  const out = Buffer.allocUnsafe(size * size * 3);
  const half = size >> 1;

  const power = Math.max(1.0, Math.min(6.0, 45 / Math.max(8, blendWidthPct)));

  const shapedSinSq = (t: number) => {
    const s = Math.sin(Math.PI * t);
    const s2 = s * s;
    const c2 = 1 - s2;
    const sp = Math.pow(s2, power);
    const cp = Math.pow(c2, power);
    return sp / (sp + cp);
  };

  const wxArr = new Float32Array(size);
  const wyArr = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    wxArr[i] = shapedSinSq(i / size);
    wyArr[i] = shapedSinSq(i / size);
  }

  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  const pxCount = size * size;
  for (let i = 0; i < pxCount; i++) {
    const o = i * 3;
    meanR += src[o];
    meanG += src[o + 1];
    meanB += src[o + 2];
  }
  meanR /= pxCount;
  meanG /= pxCount;
  meanB /= pxCount;

  for (let y = 0; y < size; y++) {
    const wy0 = wyArr[y];
    const wy1 = 1 - wy0;
    const yHalf = (y + half) % size;

    for (let x = 0; x < size; x++) {
      const wx0 = wxArr[x];
      const wx1 = 1 - wx0;
      const xHalf = (x + half) % size;

      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      const i00 = (y * size + x) * 3;
      const i10 = (y * size + xHalf) * 3;
      const i01 = (yHalf * size + x) * 3;
      const i11 = (yHalf * size + xHalf) * 3;

      const invNorm = 1 / Math.sqrt(Math.max(0.25, w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11));

      const rMix = w00 * src[i00] + w10 * src[i10] + w01 * src[i01] + w11 * src[i11];
      const gMix = w00 * src[i00 + 1] + w10 * src[i10 + 1] + w01 * src[i01 + 1] + w11 * src[i11 + 1];
      const bMix = w00 * src[i00 + 2] + w10 * src[i10 + 2] + w01 * src[i01 + 2] + w11 * src[i11 + 2];

      const dst = (y * size + x) * 3;
      out[dst] = clampByte(meanR + (rMix - meanR) * invNorm);
      out[dst + 1] = clampByte(meanG + (gMix - meanG) * invNorm);
      out[dst + 2] = clampByte(meanB + (bMix - meanB) * invNorm);
    }
  }

  return out;
}

export async function processUploadedImageToTexture(
  inputBuffer: Buffer,
  params: ImageSeamlessParams,
): Promise<GeneratedTextureResult> {
  const targetSize = params.resolution;
  const workSize = targetSize > 1024 ? 1024 : targetSize;
  const sw = computeStyleWeights(params.style, params.styleBlend);

  const basePipe = sharp(inputBuffer)
    .rotate()
    .resize(workSize, workSize, {fit: 'cover', position: 'centre'})
    .removeAlpha()
    .raw();

  const {data} = await basePipe.toBuffer({resolveWithObject: true});
  let rgb: Buffer = data;

  if (params.seamless) {
    rgb = makeSeamlessRGB(rgb, workSize, params.blendWidthPct);
  }

  const pxCount = workSize * workSize;
  const lumArr = new Float32Array(pxCount);
  for (let i = 0; i < pxCount; i++) {
    const o = i * 3;
    lumArr[i] = (0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2]) / 255;
  }

  const styledRgb = Buffer.alloc(pxCount * 3);
  const bumpRaw = Buffer.alloc(pxCount * 3);
  const roughRaw = Buffer.alloc(pxCount);

  for (let y = 0; y < workSize; y++) {
    const ym = (y - 1 + workSize) % workSize;
    const yp = (y + 1) % workSize;
    for (let x = 0; x < workSize; x++) {
      const xm = (x - 1 + workSize) % workSize;
      const xp = (x + 1) % workSize;
      const idx = y * workSize + x;
      const o = idx * 3;

      const lC = lumArr[idx];
      const lL = lumArr[y * workSize + xm];
      const lR = lumArr[y * workSize + xp];
      const lU = lumArr[ym * workSize + x];
      const lD = lumArr[yp * workSize + x];

      const dx = (lL - lR) * 3.8;
      const dy = (lU - lD) * 3.8;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      bumpRaw[o] = clampByte((dx * invLen * 0.5 + 0.5) * 255);
      bumpRaw[o + 1] = clampByte((dy * invLen * 0.5 + 0.5) * 255);
      bumpRaw[o + 2] = clampByte((invLen * 0.5 + 0.5) * 255);
      roughRaw[idx] = clampByte(Math.max(0.15, Math.min(0.95, 0.85 - lC * 0.45)) * 255);

      let col: RGB = {r: rgb[o], g: rgb[o + 1], b: rgb[o + 2]};
      if (sw.quantizeLevels >= 3 && lC > 0.005) {
        const qLum = quantizeSmooth(lC, sw.quantizeLevels, 0.72 + sw.celShift * 0.18);
        const ratio = qLum / lC;
        col = {
          r: Math.min(255, col.r * ratio),
          g: Math.min(255, col.g * ratio),
          b: Math.min(255, col.b * ratio),
        };
      }
      col = adjustSaturation(col, sw.satBoost);

      if (sw.inkStrength > 0.05) {
        const grad = Math.hypot(lR - lL, lD - lU);
        if (grad > 0.12) {
          const lineAlpha = Math.min(0.9, ((grad - 0.12) / 0.18) * sw.inkStrength);
          col = mixRgb(col, {r: 18, g: 16, b: 24}, lineAlpha);
        }
      }

      styledRgb[o] = clampByte(col.r);
      styledRgb[o + 1] = clampByte(col.g);
      styledRgb[o + 2] = clampByte(col.b);
    }
  }

  let albedoPipe = sharp(styledRgb, {raw: {width: workSize, height: workSize, channels: 3}});
  let bumpPipe = sharp(bumpRaw, {raw: {width: workSize, height: workSize, channels: 3}});
  let roughPipe = sharp(roughRaw, {raw: {width: workSize, height: workSize, channels: 1}});

  if (targetSize !== workSize) {
    albedoPipe = albedoPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
    bumpPipe = bumpPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
    roughPipe = roughPipe.resize(targetSize, targetSize, {kernel: 'lanczos3'});
  }

  const albedoBuffer =
    params.exportFormat === 'webp'
      ? await albedoPipe.webp({quality: params.webpQuality}).toBuffer()
      : await albedoPipe.png({compressionLevel: 8}).toBuffer();

  const [bumpPngBuffer, roughnessPngBuffer] = await Promise.all([
    bumpPipe.png({compressionLevel: 7}).toBuffer(),
    roughPipe.png({compressionLevel: 7}).toBuffer(),
  ]);

  return {
    albedoBuffer,
    albedoMime: params.exportFormat === 'webp' ? 'image/webp' : 'image/png',
    bumpPngBuffer,
    roughnessPngBuffer,
    width: targetSize,
    height: targetSize,
    resolvedColors: {
      primary: '#a1a1aa',
      secondary: '#3f3f46',
      accent: '#ffffff',
    },
  };
}
