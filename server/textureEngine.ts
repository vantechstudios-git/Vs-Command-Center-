import sharp from 'sharp';
import type {TextureExportFormat, TexturePattern, TextureStyle} from '../src/shared/types';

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
  resolvedColors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

interface RGB {
  r: number;
  g: number;
  b: number;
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
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    clamp(c.r).toString(16).padStart(2, '0') +
    clamp(c.g).toString(16).padStart(2, '0') +
    clamp(c.b).toString(16).padStart(2, '0')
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

export function inferPaletteAndPatternFromPrompt(
  prompt: string,
  requestedPattern: TexturePattern,
): {pattern: TexturePattern; primary: RGB; secondary: RGB; accent: RGB} {
  const q = prompt.toLowerCase();
  let pattern = requestedPattern;

  if (/ziegel|brick|mauer|stein|stone|cobble|pflaster|wall|fliese|tile/.test(q) && requestedPattern === 'stone_brick') {
    pattern = 'stone_brick';
  } else if (/holz|wood|planke|brett|eiche|oak|pine|rinde|bark/.test(q)) {
    pattern = 'wood_planks';
  } else if (/metall|metal|scifi|sci-fi|steel|stahl|panzer|armor|cyber|tech|blech|mech/.test(q)) {
    pattern = 'metal_scifi';
  } else if (/stoff|fabric|textil|leder|leather|carbon|kevlar|cloth|wolle/.test(q)) {
    pattern = 'fabric_weave';
  } else if (/schuppen|scale|drache|dragon|reptil|haut|skin|zelle|hex/.test(q)) {
    pattern = 'organic_scales';
  } else if (/fels|rock|moos|moss|gras|grass|erde|sand|boden|terrain|eis|snow|schnee/.test(q)) {
    pattern = 'terrain_rock';
  } else if (/marmor|marble|lava|magma|energie|energy|kristall|plasma|ader/.test(q)) {
    pattern = 'energy_marble';
  } else if (/wolke|cloud|wasser|water|rauch|smoke|himmel|sky|welle|wave/.test(q)) {
    pattern = 'abstract_noise';
  }

  // Palette inference
  if (/lava|magma|feuer|fire|glut|ember/.test(q)) {
    return {
      pattern,
      primary: {r: 42, g: 30, b: 32},
      secondary: {r: 18, g: 14, b: 16},
      accent: {r: 255, g: 118, b: 28},
    };
  }
  if (/moos|moss|wald|forest|gras|grass|wiese|jade|dschungel/.test(q)) {
    return {
      pattern,
      primary: {r: 108, g: 116, b: 102},
      secondary: {r: 58, g: 82, b: 44},
      accent: {r: 144, g: 184, b: 82},
    };
  }
  if (/ziegel|brick|terracotta|rot|red|rost|rust/.test(q)) {
    return {
      pattern,
      primary: {r: 168, g: 76, b: 58},
      secondary: {r: 92, g: 52, b: 46},
      accent: {r: 212, g: 196, b: 174},
    };
  }
  if (/cyber|neon|plasma|cyan|blau|blue|eis|ice|wasser|water|magie/.test(q)) {
    return {
      pattern,
      primary: {r: 44, g: 64, b: 92},
      secondary: {r: 18, g: 24, b: 38},
      accent: {r: 56, g: 214, b: 245},
    };
  }
  if (/gold|sand|wüste|desert|messing|brass|bronze/.test(q)) {
    return {
      pattern,
      primary: {r: 196, g: 158, b: 94},
      secondary: {r: 108, g: 82, b: 46},
      accent: {r: 246, g: 222, b: 142},
    };
  }
  if (/holz|wood|eiche|oak|walnuss|braun|leder|leather/.test(q)) {
    return {
      pattern,
      primary: {r: 148, g: 102, b: 64},
      secondary: {r: 76, g: 48, b: 28},
      accent: {r: 192, g: 144, b: 96},
    };
  }
  if (/schnee|snow|marmor|marble|weiß|white|silber|silver|titan/.test(q)) {
    return {
      pattern,
      primary: {r: 222, g: 226, b: 234},
      secondary: {r: 132, g: 142, b: 158},
      accent: {r: 255, g: 255, b: 255},
    };
  }

  // Pattern defaults
  const defaults: Record<TexturePattern, {primary: RGB; secondary: RGB; accent: RGB}> = {
    stone_brick: {primary: {r: 142, g: 138, b: 132}, secondary: {r: 74, g: 72, b: 70}, accent: {r: 194, g: 188, b: 176}},
    wood_planks: {primary: {r: 146, g: 98, b: 62}, secondary: {r: 74, g: 46, b: 28}, accent: {r: 188, g: 138, b: 92}},
    metal_scifi: {primary: {r: 96, g: 106, b: 120}, secondary: {r: 42, g: 48, b: 58}, accent: {r: 120, g: 205, b: 235}},
    fabric_weave: {primary: {r: 104, g: 112, b: 126}, secondary: {r: 52, g: 58, b: 68}, accent: {r: 168, g: 176, b: 192}},
    organic_scales: {primary: {r: 92, g: 124, b: 96}, secondary: {r: 38, g: 58, b: 44}, accent: {r: 158, g: 202, b: 132}},
    terrain_rock: {primary: {r: 126, g: 118, b: 104}, secondary: {r: 68, g: 64, b: 54}, accent: {r: 168, g: 162, b: 144}},
    energy_marble: {primary: {r: 212, g: 216, b: 224}, secondary: {r: 72, g: 82, b: 98}, accent: {r: 245, g: 198, b: 112}},
    abstract_noise: {primary: {r: 112, g: 136, b: 176}, secondary: {r: 42, g: 58, b: 86}, accent: {r: 216, g: 232, b: 252}},
  };
  return {pattern, ...defaults[pattern]};
}

// Fast deterministic 4D hash noise (for 4D torus seamless FBM)
function hash4(ix: number, iy: number, iz: number, iw: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + iw * 1274126177 + seed * 1597334677) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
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

// Fast 2D periodic cellular (Worley) distance in [0, 1) with exact wraparound across period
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
  // styleBlend: 0 = realistic, 33 = stylized, 66 = cartoon, 100 = anime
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

export async function generateProceduralTexture(
  params: ProceduralTextureParams,
): Promise<GeneratedTextureResult> {
  const targetSize = params.resolution;
  // Synthesize up to 768x768 natively (~180ms) and upscale smoothly to 1024/2048 if needed
  const synthSize = targetSize > 768 ? 768 : targetSize;
  const inferred = inferPaletteAndPatternFromPrompt(params.prompt, params.pattern);

  const primary = hexToRgb(params.primaryColor, inferred.primary);
  const secondary = hexToRgb(params.secondaryColor, inferred.secondary);
  const accent = hexToRgb(params.accentColor, inferred.accent);
  const pattern = params.pattern || inferred.pattern;

  const heightBuf = new Float32Array(synthSize * synthSize);
  const maskBuf = new Float32Array(synthSize * synthSize); // accent / secondary mask
  const tileScale = Math.max(1, Math.min(12, Math.round(params.scale)));
  const octaves = Math.max(2, Math.min(5, Math.round(2 + params.detail * 3)));
  const sw = computeStyleWeights(params.style, params.styleBlend);

  const twoPi = Math.PI * 2;
  const seed = Math.abs(Math.round(params.seed)) || 42;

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

      // 4D torus noise (seamless if params.seamless, otherwise open planar coordinates)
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

      if (pattern === 'stone_brick') {
        const rows = Math.max(2, tileScale * 2);
        const cols = Math.max(2, tileScale);
        const warpU = u + (nMacro - 0.5) * 0.014;
        const warpV = v + (nMicro - 0.5) * 0.014;
        const rowFloat = (((warpV * rows) % rows) + rows) % rows;
        const rowIdx = Math.floor(rowFloat);
        const stagger = rowIdx % 2 === 1 ? 0.5 : 0;
        const colFloat = ((((warpU * cols + stagger) % cols) + cols) % cols);
        const fx = colFloat - Math.floor(colFloat);
        const fy = rowFloat - rowIdx;
        const edgeX = Math.min(fx, 1 - fx);
        const edgeY = Math.min(fy, 1 - fy);
        const mortar = Math.min(edgeX * 1.0, edgeY * 1.8);
        const bevel = Math.max(0, Math.min(1, (mortar - 0.045) / 0.09));
        const colIdx = Math.floor(colFloat);
        const brickTone = hash4(colIdx, rowIdx, 7, 13, seed);
        h = bevel * (0.55 + brickTone * 0.25 + nMacro * 0.22) + (1 - bevel) * 0.08;
        mask = bevel < 0.25 ? -1 : brickTone > 0.78 ? (nMicro - 0.35) * 1.1 : 0;
      } else if (pattern === 'wood_planks') {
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
        mask = seamMask < 0.3 ? -1 : ring * 0.6;
      } else if (pattern === 'metal_scifi') {
        const grid = Math.max(2, tileScale);
        const gu = (((u * grid) % grid) + grid) % grid;
        const gv = (((v * grid) % grid) + grid) % grid;
        const cellX = Math.floor(gu);
        const cellY = Math.floor(gv);
        const fx = gu - cellX;
        const fy = gv - cellY;
        const groove = Math.min(Math.min(fx, 1 - fx), Math.min(fy, 1 - fy));
        const plateBevel = Math.max(0, Math.min(1, (groove - 0.03) / 0.045));
        // Diagonal inner chamfer & corner rivets
        const cornerDist = Math.min(
          Math.hypot(fx - 0.12, fy - 0.12),
          Math.hypot(fx - 0.88, fy - 0.12),
          Math.hypot(fx - 0.12, fy - 0.88),
          Math.hypot(fx - 0.88, fy - 0.88),
        );
        const rivet = cornerDist < 0.04 ? (0.04 - cornerDist) / 0.04 : 0;
        const plateTone = hash4(cellX, cellY, 41, 17, seed);
        const techStrip = Math.abs(fx - 0.5) < 0.03 && fy > 0.22 && fy < 0.78 ? 1 : 0;
        h =
          plateBevel * (0.48 + plateTone * 0.22 + nMicro * 0.12) +
          rivet * 0.28 +
          (1 - plateBevel) * 0.12;
        mask = plateBevel < 0.3 ? -1 : techStrip > 0 ? 1.0 : rivet * 0.4;
      } else if (pattern === 'fabric_weave') {
        const threads = Math.max(6, tileScale * 6);
        const tu = u * threads;
        const tv = v * threads;
        const ix = Math.floor(tu);
        const iy = Math.floor(tv);
        const fx = tu - ix;
        const fy = tv - iy;
        const warp = Math.sin(fx * Math.PI);
        const weft = Math.sin(fy * Math.PI);
        const overUnder = (ix + iy) % 2 === 0;
        const weave = overUnder ? Math.max(warp * 0.9, weft * 0.45) : Math.max(weft * 0.9, warp * 0.45);
        h = weave * 0.72 + nMacro * 0.22 + nMicro * 0.1;
        mask = overUnder ? 0.25 * weave : -0.25;
      } else if (pattern === 'organic_scales') {
        const cols = Math.max(3, tileScale * 2);
        const rows = Math.max(3, tileScale * 2);
        const w = periodicWorley(
          u + (nMacro - 0.5) * 0.025,
          v + (nMicro - 0.5) * 0.025,
          cols,
          rows,
          seed,
          0.72,
        );
        const edge = Math.max(0, Math.min(1, (w.f2 - w.f1) * 2.2));
        h = edge * (0.55 + w.cellId * 0.25 + nMicro * 0.2);
        mask = edge < 0.18 ? -1 : w.cellId > 0.7 ? 0.55 : 0;
      } else if (pattern === 'terrain_rock') {
        const w = periodicWorley(u, v, tileScale * 2, tileScale * 2, seed, 0.95);
        const crack = Math.max(0, Math.min(1, (w.f2 - w.f1) * 3.4));
        const ridge = 1 - Math.abs(nMacro * 2 - 1);
        h = crack * 0.42 + ridge * 0.38 + nMicro * 0.2;
        mask = crack < 0.22 ? -0.9 : nMacro > 0.62 ? (nMacro - 0.62) * 2.0 : 0;
      } else if (pattern === 'energy_marble') {
        const turb = nMacro * 2.2 + nMicro * 0.8;
        const vein = Math.pow(1 - Math.abs(Math.sin((u * tileScale + turb) * Math.PI)), 4.5);
        h = 0.45 + nMacro * 0.32 + vein * 0.35;
        mask = vein > 0.35 ? Math.min(1, (vein - 0.35) * 1.6) : (nMacro - 0.5) * 0.4;
      } else {
        // abstract_noise
        const swirl = 0.5 + 0.5 * Math.sin((nMacro * 2.5 + nMicro * 0.8) * Math.PI);
        h = nMacro * 0.6 + swirl * 0.3 + nMicro * 0.15;
        mask = swirl > 0.65 ? (swirl - 0.65) * 2.1 : (nMacro - 0.5) * 0.4;
      }

      const idx = y * synthSize + x;
      heightBuf[idx] = Math.max(0, Math.min(1, h));
      maskBuf[idx] = mask;
    }
  }

  const albedoRaw = Buffer.alloc(synthSize * synthSize * 3);
  const bumpRaw = Buffer.alloc(synthSize * synthSize * 3);
  const roughRaw = Buffer.alloc(synthSize * synthSize);

  const normalStrength = 4.2;

  for (let y = 0; y < synthSize; y++) {
    const ym = (y - 1 + synthSize) % synthSize;
    const yp = (y + 1) % synthSize;

    for (let x = 0; x < synthSize; x++) {
      const xm = (x - 1 + synthSize) % synthSize;
      const xp = (x + 1) % synthSize;
      const idx = y * synthSize + x;

      const hC = heightBuf[idx];
      const hL = heightBuf[y * synthSize + xm];
      const hR = heightBuf[y * synthSize + xp];
      const hU = heightBuf[ym * synthSize + x];
      const hD = heightBuf[yp * synthSize + x];

      // Tangent-space normal map (periodic across boundaries)
      const dx = (hL - hR) * normalStrength;
      const dy = (hU - hD) * normalStrength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const nx = dx * invLen;
      const ny = dy * invLen;
      const nz = invLen;

      const bOff = idx * 3;
      bumpRaw[bOff] = Math.round((nx * 0.5 + 0.5) * 255);
      bumpRaw[bOff + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      bumpRaw[bOff + 2] = Math.round((nz * 0.5 + 0.5) * 255);

      // Roughness map (crevices rougher, raised surfaces smoother)
      const roughVal = Math.max(0.12, Math.min(0.98, 0.85 - hC * 0.45));
      roughRaw[idx] = Math.round(roughVal * 255);

      // Stylize luminance
      let lum = hC;
      if (sw.quantizeLevels >= 3) {
        lum = quantizeSmooth(hC, sw.quantizeLevels, 0.72 + sw.celShift * 0.2);
      }

      // Apply micro-grain for realistic/stylized modes
      if (sw.grain > 0.005) {
        const g = (hash4(x, y, 17, 31, seed) - 0.5) * sw.grain;
        lum = Math.max(0, Math.min(1, lum + g));
      }

      // Base color interpolation: secondary (crevice/shadow) -> primary (midtone) -> accent/highlight
      const mVal = maskBuf[idx];
      let col: RGB;
      if (mVal < -0.2) {
        col = mixRgb(secondary, primary, Math.max(0, 1 + mVal) * lum);
      } else {
        col = mixRgb(secondary, primary, 0.25 + lum * 0.75);
        if (mVal > 0.1) {
          col = mixRgb(col, accent, Math.min(0.92, mVal));
        } else if (lum > 0.74) {
          col = mixRgb(col, accent, (lum - 0.74) * (1.2 + sw.celShift * 0.8));
        }
      }

      // Anime cool-shadow / warm-highlight temperature shift
      if (sw.celShift > 0.2) {
        if (lum < 0.38) {
          col = mixRgb(col, {r: col.r * 0.78, g: col.g * 0.84, b: Math.min(255, col.b * 1.15 + 14)}, sw.celShift * 0.45);
        } else if (lum > 0.78) {
          col = mixRgb(col, {r: Math.min(255, col.r * 1.1 + 12), g: Math.min(255, col.g * 1.08 + 8), b: col.b * 0.94}, sw.celShift * 0.35);
        }
      }

      col = adjustSaturation(col, sw.satBoost);

      // Cartoon / Anime edge ink outline from gradient magnitude
      if (sw.inkStrength > 0.05) {
        const grad = Math.hypot(hR - hL, hD - hU);
        const inkThreshold = 0.09;
        if (grad > inkThreshold) {
          const lineAlpha = Math.min(0.92, ((grad - inkThreshold) / 0.14) * sw.inkStrength);
          const inkRgb: RGB = {r: 18, g: 16, b: 24};
          col = mixRgb(col, inkRgb, lineAlpha);
        }
      }

      albedoRaw[bOff] = Math.max(0, Math.min(255, Math.round(col.r)));
      albedoRaw[bOff + 1] = Math.max(0, Math.min(255, Math.round(col.g)));
      albedoRaw[bOff + 2] = Math.max(0, Math.min(255, Math.round(col.b)));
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
    resolvedColors: {
      primary: rgbToHex(primary),
      secondary: rgbToHex(secondary),
      accent: rgbToHex(accent),
    },
  };
}

// 4-Quadrant Toroidal Periodic Seamless Weighting (Zero seam on all 4 borders!)
function makeSeamlessRGB(src: Buffer | Uint8Array, size: number, blendWidthPct: number): Buffer {
  const out = Buffer.allocUnsafe(size * size * 3);
  const half = size >> 1;

  // Sharpen sin^2/cos^2 weights according to blendWidthPct so center stays crisp & unghosted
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

  // Global channel mean to preserve local contrast when weights mix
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

      // Variance-preserving normalization avoids blurry contrast dip in cross-fade bands
      const invNorm = 1 / Math.sqrt(Math.max(0.25, w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11));

      const rMix = w00 * src[i00] + w10 * src[i10] + w01 * src[i01] + w11 * src[i11];
      const gMix = w00 * src[i00 + 1] + w10 * src[i10 + 1] + w01 * src[i01 + 1] + w11 * src[i11 + 1];
      const bMix = w00 * src[i00 + 2] + w10 * src[i10 + 2] + w01 * src[i01 + 2] + w11 * src[i11 + 2];

      const dst = (y * size + x) * 3;
      out[dst] = Math.max(0, Math.min(255, Math.round(meanR + (rMix - meanR) * invNorm)));
      out[dst + 1] = Math.max(0, Math.min(255, Math.round(meanG + (gMix - meanG) * invNorm)));
      out[dst + 2] = Math.max(0, Math.min(255, Math.round(meanB + (bMix - meanB) * invNorm)));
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

  let basePipe = sharp(inputBuffer)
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
      bumpRaw[o] = Math.round((dx * invLen * 0.5 + 0.5) * 255);
      bumpRaw[o + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      bumpRaw[o + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      roughRaw[idx] = Math.round(Math.max(0.15, Math.min(0.95, 0.85 - lC * 0.45)) * 255);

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

      styledRgb[o] = Math.max(0, Math.min(255, Math.round(col.r)));
      styledRgb[o + 1] = Math.max(0, Math.min(255, Math.round(col.g)));
      styledRgb[o + 2] = Math.max(0, Math.min(255, Math.round(col.b)));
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
