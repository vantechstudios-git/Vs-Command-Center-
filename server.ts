import express from 'express';
import type {Request, Response, NextFunction} from 'express';
import multer from 'multer';
import sharp from 'sharp';
import {Ytdl, Client, chooseFormat, Quality, parsePlaylistId, parseVideoId} from '@distube/ytdl-core';
import type {VideoFormat} from '@distube/ytdl-core';
import {z} from 'zod';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pipeline as streamPipeline} from 'node:stream/promises';
import {createRequire} from 'node:module';
import 'dotenv/config';
import {
  buildUnityPbrPackZip,
  generateProceduralTexture,
  processUploadedImageToTexture,
} from './server/textureEngine';
import {
  MAX_UPLOAD_FILE_BYTES,
  MAX_SINGLE_CHUNK_BYTES,
  RECOMMENDED_CHUNK_BYTES,
  RenderJobManager,
  StagedUploadManager,
  buildVideoEncoderPlan,
  probeDurationQuick,
  probeGpuAcceleration,
  probeMediaMetadataQuick,
  runFfmpegTracked,
  runFfmpegWithGpuFallback,
  type FfmpegRunProgress,
  type ResolvedInputFile,
} from './server/mediaEngine';
import type {GpuAccelerationInfo} from './src/shared/types';

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(import.meta.url);
const ytdl = new Ytdl({timeoutMs: 15_000});
const ytdlVision = new Ytdl({clients: [Client.VisionOS], timeoutMs: 15_000});
const ytdlTv = new Ytdl({clients: [Client.Tv], timeoutMs: 15_000});
const ytdlEmbedded = new Ytdl({clients: [Client.WebEmbedded], timeoutMs: 15_000});

const CLIENT_USER_AGENTS: Record<string, string> = {
  visionos:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  web_embedded:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15,gzip(gfe)',
  tv: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1',
  mweb: 'Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1,gzip(gfe)',
  web_creator:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  web_music:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};

let resolvedFfmpegBin = 'ffmpeg';
let resolvedFfprobeBin = 'ffprobe';
let resolvedYtDlpBin: string | null = null;

function normalizeAsarUnpacked(binPath: string): string {
  return binPath.replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1');
}

function getBundledFfmpegPath(): string | null {
  try {
    const p = nodeRequire('ffmpeg-static') as unknown;
    return typeof p === 'string' && p.length > 0 ? p : null;
  } catch {
    return null;
  }
}

function getBundledFfprobePath(): string | null {
  try {
    const mod = nodeRequire('ffprobe-static') as {path?: unknown} | null;
    return mod && typeof mod.path === 'string' && mod.path.length > 0 ? mod.path : null;
  } catch {
    return null;
  }
}

async function resolveBinaryPath(
  envVarName: string,
  bundledGetter: () => string | null,
  systemFallback: string,
): Promise<{bin: string; available: boolean}> {
  const candidates: string[] = [];
  const fromEnv = process.env[envVarName]?.trim();
  if (fromEnv) candidates.push(fromEnv);

  const bundled = bundledGetter();
  if (bundled) {
    const unpacked = normalizeAsarUnpacked(bundled);
    if (fs.existsSync(unpacked)) candidates.push(unpacked);
    if (unpacked !== bundled && fs.existsSync(bundled)) candidates.push(bundled);
    if (candidates.length === 0) candidates.push(unpacked);
  }

  candidates.push(systemFallback);

  for (const candidate of candidates) {
    if (await checkBinary(candidate, ['-version'])) {
      return {bin: candidate, available: true};
    }
  }
  return {bin: systemFallback, available: false};
}

const WORK_DIR = path.join(os.tmpdir(), 'vs-command-center');
const UPLOAD_DIR = path.join(WORK_DIR, 'uploads');
const OUTPUT_DIR = path.join(WORK_DIR, 'outputs');

await fsp.mkdir(UPLOAD_DIR, {recursive: true});
await fsp.mkdir(OUTPUT_DIR, {recursive: true});

const MAX_FILE_BYTES = MAX_UPLOAD_FILE_BYTES; // 16 GiB
const uploadStage = new StagedUploadManager(UPLOAD_DIR);
const renderJobs = new RenderJobManager(OUTPUT_DIR);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: {
    fileSize: MAX_FILE_BYTES,
    fieldSize: 32 * 1024 * 1024,
  },
});

let cachedGpuInfo: GpuAccelerationInfo = {
  available: false,
  recommended: 'cpu',
  activeLabel: 'CPU (Software x264/x265)',
  ffmpegHasHwEncoders: false,
  nvidia: {available: false, h264: false, h265: false},
  amd: {available: false, h264: false, h265: false},
  intel: {available: false, h264: false, h265: false},
  apple: {available: false, h264: false, h265: false},
  vaapi: {available: false, h264: false, h265: false},
};

async function safeUnlink(filePath: string | undefined) {
  if (!filePath) return;
  try {
    await fsp.unlink(filePath);
  } catch {
    // ignore missing file
  }
}

// Periodic temp cleanup (files older than 30 minutes)
setInterval(async () => {
  await uploadStage.sweepExpired(30 * 60 * 1000);
  await renderJobs.sweepExpired(20 * 60 * 1000);
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const dir of [UPLOAD_DIR, OUTPUT_DIR]) {
    try {
      const entries = await fsp.readdir(dir);
      for (const name of entries) {
        const full = path.join(dir, name);
        const stat = await fsp.stat(full).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await safeUnlink(full);
        }
      }
    } catch {
      // ignore cleanup error
    }
  }
}, 5 * 60 * 1000).unref();

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(resolvedFfmpegBin, args, {shell: false, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg Fehler (${code}): ${stderr.split('\n').slice(-4).join(' ').trim()}`));
    });
  });
}

function sanitizeDownloadFilename(rawName: string, ext: string): string {
  const base = path.basename(rawName, path.extname(rawName))
    .replace(/[^a-zA-Z0-9._-\s]/g, '_')
    .trim()
    .slice(0, 80) || 'output';
  return `${base}.${ext}`;
}

function isAllowedYoutubeUrl(raw: string, allowPlaylist = false): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    const allowedHosts = new Set([
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'music.youtube.com',
      'youtu.be',
      'www.youtu.be',
    ]);
    if (!allowedHosts.has(host)) return false;
    if (allowPlaylist && parsePlaylistId(raw)) return true;
    return Boolean(parseVideoId(raw));
  } catch {
    return false;
  }
}

async function checkBinary(cmd: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync(cmd, args, {timeout: 3000});
    return true;
  } catch {
    return false;
  }
}

const gpuPreferenceSchema = z.enum(['auto', 'nvenc', 'amf', 'qsv', 'videotoolbox', 'cpu']).default('auto');

const convertSchema = z.object({
  targetFormat: z.enum(['mp3', 'wav', 'flac', 'aac', 'ogg', 'opus', 'mp4', 'webm', 'mkv', 'mov']),
  audioBitrate: z.enum(['96k', '128k', '192k', '256k', '320k']).default('192k'),
  resolution: z.enum(['original', '2160p', '1080p', '720p', '480p']).default('original'),
  crf: z.coerce.number().int().min(14).max(36).default(22),
  stripAudio: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(false),
  gpuPreference: gpuPreferenceSchema,
});

const audioProcessSchema = z.object({
  trimStart: z.coerce.number().min(0).default(0),
  trimEnd: z.coerce.number().min(0).default(0),
  cutMode: z.enum(['keep', 'remove']).default('keep'),
  gainDb: z.coerce.number().min(-24).max(24).default(0),
  normalize: z.boolean().default(false),
  preventClipping: z.boolean().default(true),
  compressor: z.boolean().default(false),
  mono: z.boolean().default(false),
  playbackSpeed: z.coerce.number().min(0.5).max(2.0).default(1),
  highpassHz: z.coerce.number().min(0).max(2000).default(0),
  lowpassHz: z.coerce.number().min(0).max(22000).default(0),
  fadeInSec: z.coerce.number().min(0).max(30).default(0),
  fadeOutSec: z.coerce.number().min(0).max(30).default(0),
  eqBands: z.array(z.coerce.number().min(-15).max(15)).length(10).default([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  outputFormat: z.enum(['mp3', 'wav', 'flac', 'ogg']).default('mp3'),
  bitrate: z.enum(['128k', '192k', '256k', '320k']).default('320k'),
  durationSec: z.coerce.number().min(0).default(0),
});

const imageConvertSchema = z.object({
  targetFormat: z.enum(['png', 'jpeg', 'webp', 'avif', 'tiff', 'gif']),
  quality: z.coerce.number().int().min(1).max(100).default(88),
  width: z.preprocess((v) => (v === '' || v === undefined ? undefined : Number(v)), z.number().int().min(1).max(12000).optional()),
  height: z.preprocess((v) => (v === '' || v === undefined ? undefined : Number(v)), z.number().int().min(1).max(12000).optional()),
  scalePercent: z.preprocess((v) => (v === '' || v === undefined ? undefined : Number(v)), z.number().min(5).max(400).optional()),
  grayscale: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(false),
  stripMetadata: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(true),
  rotate: z.coerce.number().refine((v) => [0, 90, 180, 270].includes(v)).default(0),
});

const upscaleSchema = z.object({
  mode: z.enum(['anime4k_a', 'anime4k_b', 'anime4k_c', 'realesrgan_crisp', 'pixel_hqx']).default('anime4k_a'),
  scale: z.enum(['2x', '1080p', '2160p']).default('2x'),
  sharpness: z.coerce.number().min(0).max(1.5).default(0.75),
  denoise: z.coerce.number().min(0).max(1).default(0.25),
  lineWeight: z.coerce.number().min(0).max(1).default(0.45),
  codec: z.enum(['h264', 'h265']).default('h264'),
  crf: z.coerce.number().int().min(14).max(28).default(18),
  gpuPreference: gpuPreferenceSchema,
  speedProfile: z.enum(['fast', 'balanced', 'quality']).default('fast'),
});

const videoEditSchema = z.object({
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:5', '21:9']).default('16:9'),
  fitMode: z.enum(['contain', 'cover', 'blur-bg']).default('cover'),
  qualityTier: z.enum(['720p', '1080p', '2160p']).default('720p'),
  fps: z.coerce.number().refine((v) => v === 24 || v === 30 || v === 60).default(30),
  codec: z.enum(['h264', 'h265']).default('h264'),
  gpuPreference: gpuPreferenceSchema,
  filter: z.object({
    preset: z.enum(['none', 'noir', 'cinema-warm', 'crisp-cool', 'vintage', 'high-contrast']).default('none'),
    brightness: z.coerce.number().min(-0.3).max(0.3).default(0),
    contrast: z.coerce.number().min(0.5).max(1.8).default(1),
    saturation: z.coerce.number().min(0).max(2).default(1),
    sharpness: z.coerce.number().min(0).max(1).default(0),
    vignette: z.coerce.number().min(0).max(1).default(0),
  }),
  tracks: z.array(z.object({
    id: z.string(),
    kind: z.enum(['video', 'audio']),
    name: z.string(),
    muted: z.boolean().default(false),
    solo: z.boolean().default(false),
    locked: z.boolean().default(false),
    visible: z.boolean().default(true),
  })).min(1).max(20),
  clips: z.array(z.object({
    id: z.string(),
    trackId: z.string(),
    fileIndex: z.coerce.number().int().min(0),
    label: z.string(),
    startSec: z.coerce.number().min(0).default(0),
    trimStart: z.coerce.number().min(0),
    trimEnd: z.coerce.number().min(0.1),
    speed: z.coerce.number().min(0.5).max(2).default(1),
    volume: z.coerce.number().min(0).max(2).default(1),
    muted: z.boolean().default(false),
    opacity: z.coerce.number().min(0.1).max(1).default(1),
    scalePct: z.coerce.number().min(10).max(300).default(100),
    xPct: z.coerce.number().min(-100).max(200).default(50),
    yPct: z.coerce.number().min(-100).max(200).default(50),
    rotationDeg: z.coerce.number().min(-180).max(180).default(0),
    transitionOut: z.enum([
      'none', 'fade', 'fadeblack', 'fadewhite', 'dissolve', 'hblur', 'fadegrays',
      'slideleft', 'slideright', 'slideup', 'slidedown', 'smoothleft', 'smoothright',
      'coverleft', 'coverright', 'revealleft',
      'wipeleft', 'wiperight', 'wipeup', 'wipedown', 'diagtl', 'diagbr',
      'circleopen', 'circleclose', 'horzopen', 'vertopen', 'radial',
      'zoomin', 'pixelize', 'squeezeh', 'squeezev', 'hlwind', 'hrwind',
    ]).default('fade'),
    transitionDuration: z.coerce.number().min(0.1).max(2.5).default(0.5),
    animIn: z.enum([
      'none', 'fly-left', 'fly-right', 'fly-top', 'fly-bottom',
      'slide-fade-left', 'slide-fade-right', 'slide-fade-up', 'slide-fade-down',
      'zoom-in', 'zoom-out', 'pop-bounce', 'drop-in', 'spin-in', 'fade',
    ]).default('none'),
    animInDuration: z.coerce.number().min(0.1).max(2.5).default(0.5),
    animOut: z.enum([
      'none', 'fly-left', 'fly-right', 'fly-top', 'fly-bottom',
      'slide-fade-left', 'slide-fade-right', 'slide-fade-up', 'slide-fade-down',
      'zoom-in', 'zoom-out', 'pop-bounce', 'drop-in', 'spin-in', 'fade',
    ]).default('none'),
    animOutDuration: z.coerce.number().min(0.1).max(2.5).default(0.5),
  })).max(80).default([]),
  audioClips: z.array(z.object({
    id: z.string(),
    trackId: z.string(),
    fileIndex: z.coerce.number().int().min(0),
    label: z.string(),
    startSec: z.coerce.number().min(0).default(0),
    trimStart: z.coerce.number().min(0),
    trimEnd: z.coerce.number().min(0.1),
    speed: z.coerce.number().min(0.5).max(2).default(1),
    volume: z.coerce.number().min(0).max(2).default(1),
    muted: z.boolean().default(false),
    fadeInSec: z.coerce.number().min(0).max(10).default(0),
    fadeOutSec: z.coerce.number().min(0).max(10).default(0),
  })).max(40).default([]),
  subtitles: z.array(z.object({
    id: z.string(),
    startSec: z.coerce.number().min(0),
    endSec: z.coerce.number().min(0.1),
    text: z.string().max(400),
    style: z.enum(['classic', 'box', 'minimal']).default('box'),
    fontSize: z.coerce.number().min(20).max(120).default(44),
  })).max(200).default([]),
  popups: z.array(z.object({
    id: z.string(),
    startSec: z.coerce.number().min(0),
    endSec: z.coerce.number().min(0.1),
    text: z.string().max(240),
    xPct: z.coerce.number().min(5).max(95).default(50),
    yPct: z.coerce.number().min(5).max(95).default(25),
    animation: z.enum(['pop', 'slide-up', 'fade', 'zoom-pulse', 'typewriter']).default('pop'),
    animDuration: z.coerce.number().min(0.1).max(1.5).default(0.35),
    fontSize: z.coerce.number().min(20).max(140).default(54),
    theme: z.enum(['inverted', 'dark-box', 'clean-white', 'accent-red']).default('inverted'),
  })).max(100).default([]),
});

const textureOverlayLayerEnum = z.enum([
  'moss',
  'rust',
  'cracks',
  'gold_kintsugi',
  'wet',
  'snow',
  'scratches',
  'dirt',
  'rivets',
  'glow_veins',
  'runes',
  'petals',
  'stripes',
  'stars',
]);

const textureLayerSpecSchema = z.object({
  id: z.string().max(64),
  name: z.string().max(80),
  enabled: z.boolean().default(true),
  kernel: z.enum([
    'soil_organic',
    'voronoi_cells',
    'blocks_grid',
    'fibers_grain',
    'geometric_pattern',
    'grass_tufts',
    'pebbles_scatter',
    'veins_cracks',
    'puddles_wet',
    'vector_stamps',
  ]),
  variant: z.string().max(40).optional(),
  maskMode: z.enum(['full', 'patches', 'crevices', 'peaks', 'veins', 'stripes']).default('patches'),
  coverage: z.coerce.number().min(0.05).max(1).default(0.5),
  maskSoftness: z.coerce.number().min(0.02).max(0.95).default(0.2),
  heightBlend: z.coerce.number().min(0).max(1).default(0.65),
  scale: z.coerce.number().min(0.3).max(10).default(1),
  warp: z.coerce.number().min(0).max(1).default(0.3),
  anisotropy: z.coerce.number().min(-1).max(1).default(0),
  heightStrength: z.coerce.number().min(-0.8).max(1.4).default(0.55),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(2).max(6),
  roughness: z.coerce.number().min(0.04).max(0.98).default(0.65),
  metallic: z.coerce.number().min(0).max(1).default(0),
  emissive: z.coerce.number().min(0).max(2).default(0),
  seedOffset: z.coerce.number().int().min(0).max(99999).default(11),
});

const textureGenerateSchema = z.object({
  prompt: z.string().trim().max(600).default(''),
  style: z.enum(['realistic', 'stylized', 'cartoon', 'anime']).default('realistic'),
  styleBlend: z.coerce.number().min(0).max(100).default(0),
  pattern: z.enum([
    'auto',
    'stone_brick',
    'wood_planks',
    'metal_scifi',
    'cyber_circuit',
    'hex_honeycomb',
    'fabric_weave',
    'organic_scales',
    'terrain_rock',
    'energy_marble',
    'stained_glass',
    'asphalt_road',
    'ice_crystal',
    'ceramic_tile',
    'abstract_noise',
  ]).optional().default('auto'),
  layers: z.array(textureLayerSpecSchema).max(10).optional(),
  resolution: z.coerce.number().refine((v) => v === 512 || v === 1024 || v === 2048).default(1024),
  seamless: z.boolean().default(true),
  seed: z.coerce.number().int().min(1).max(999999).default(42),
  scale: z.coerce.number().min(1).max(12).default(3),
  detail: z.coerce.number().min(0).max(1).default(0.7),
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(8).optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  overlays: z.array(textureOverlayLayerEnum).max(14).optional(),
  manualOverlaysOnly: z.boolean().optional(),
  normalFormat: z.enum(['opengl', 'directx']).default('opengl'),
  normalStrength: z.coerce.number().min(0.3).max(3.0).optional(),
  metallicBoost: z.coerce.number().min(-1).max(1).optional(),
  roughnessOffset: z.coerce.number().min(-0.5).max(0.5).optional(),
  weathering: z.coerce.number().min(0).max(1).optional(),
  emissiveIntensity: z.coerce.number().min(0).max(2).optional(),
  exportFormat: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
});

const textureFromImageSchema = z.object({
  style: z.enum(['realistic', 'stylized', 'cartoon', 'anime']).default('realistic'),
  styleBlend: z.coerce.number().min(0).max(100).default(0),
  resolution: z.coerce.number().refine((v) => v === 512 || v === 1024 || v === 2048).default(1024),
  seamless: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(true),
  blendWidthPct: z.coerce.number().min(10).max(45).default(24),
  normalFormat: z.enum(['opengl', 'directx']).default('opengl'),
  normalStrength: z.coerce.number().min(0.3).max(3.0).default(1.2),
  exportFormat: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
});

const textureExportSchema = z.object({
  dataUrl: z.string().min(20).max(25_000_000),
  format: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
  filename: z.string().trim().max(100).default('texture'),
});

const texturePackExportSchema = z.object({
  name: z.string().trim().max(80).default('Material'),
  preset: z.enum(['urp_standard', 'hdrp', 'all_maps']).default('urp_standard'),
  format: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(92),
  normalFormat: z.enum(['opengl', 'directx']).default('opengl'),
  albedoDataUrl: z.string().min(20).max(25_000_000),
  normalDataUrl: z.string().min(20).max(25_000_000),
  roughnessDataUrl: z.string().min(20).max(25_000_000),
  metallicDataUrl: z.string().min(20).max(25_000_000),
  aoDataUrl: z.string().min(20).max(25_000_000),
  heightDataUrl: z.string().min(20).max(25_000_000),
  emissiveDataUrl: z.string().max(25_000_000).optional(),
  hasEmissive: z.boolean().optional(),
  unityMetallicSmoothnessDataUrl: z.string().min(20).max(25_000_000),
  unityMaskMapDataUrl: z.string().min(20).max(25_000_000),
});

function formatAssTimestamp(sec: number): string {
  const clamped = Math.max(0, sec);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const cs = Math.floor((clamped % 1) * 100);
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

function buildAssDocument(
  width: number,
  height: number,
  subtitles: z.infer<typeof videoEditSchema>['subtitles'],
  popups: z.infer<typeof videoEditSchema>['popups'],
): string {
  const marginV = Math.round(height * 0.065);
  const scaleFactor = Math.min(width, height) / 1080;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: SubClassic,Noto Sans,46,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1.5,2,40,40,${marginV},1
Style: SubBox,Noto Sans,46,&H00FFFFFF,&H000000FF,&H18000000,&HB0000000,-1,0,0,0,100,100,0,0,3,12,0,2,40,40,${marginV},1
Style: SubMinimal,Noto Sans,44,&H00F4F4F5,&H000000FF,&H40000000,&H00000000,0,0,0,0,100,100,0,0,1,1.5,0,2,40,40,${marginV},1
Style: PopInverted,Noto Sans,54,&H0009090B,&H000000FF,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,3,16,0,5,24,24,24,1
Style: PopDark,Noto Sans,54,&H00FFFFFF,&H000000FF,&H1009090B,&HD009090B,-1,0,0,0,100,100,0,0,3,16,0,5,24,24,24,1
Style: PopClean,Noto Sans,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3.5,2,5,24,24,24,1
Style: PopRed,Noto Sans,54,&H00FFFFFF,&H000000FF,&H002626DC,&H002626DC,-1,0,0,0,100,100,0,0,3,16,0,5,24,24,24,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const lines: string[] = [header];

  for (const sub of subtitles) {
    if (!sub.text.trim() || sub.endSec <= sub.startSec) continue;
    const styleName =
      sub.style === 'classic' ? 'SubClassic' : sub.style === 'minimal' ? 'SubMinimal' : 'SubBox';
    const fsPx = Math.max(20, Math.round(sub.fontSize * Math.max(0.65, scaleFactor)));
    const text = `{\\fs${fsPx}\\fad(100,100)}${escapeAssText(sub.text.trim())}`;
    lines.push(
      `Dialogue: 0,${formatAssTimestamp(sub.startSec)},${formatAssTimestamp(sub.endSec)},${styleName},,0,0,0,,${text}`,
    );
  }

  for (const pop of popups) {
    if (!pop.text.trim() || pop.endSec <= pop.startSec) continue;
    const styleName =
      pop.theme === 'dark-box'
        ? 'PopDark'
        : pop.theme === 'clean-white'
          ? 'PopClean'
          : pop.theme === 'accent-red'
            ? 'PopRed'
            : 'PopInverted';

    const px = Math.round((pop.xPct / 100) * width);
    const py = Math.round((pop.yPct / 100) * height);
    const fsPx = Math.max(20, Math.round(pop.fontSize * Math.max(0.65, scaleFactor)));
    const msTotal = Math.round(pop.animDuration * 1000);
    const msHalf = Math.round(msTotal * 0.65);

    let animTags = `\\an5\\pos(${px},${py})\\fad(90,140)`;
    if (pop.animation === 'pop') {
      animTags = `\\an5\\pos(${px},${py})\\fscx55\\fscy55\\t(0,${msHalf},\\fscx108\\fscy108)\\t(${msHalf},${msTotal},\\fscx100\\fscy100)\\fad(70,140)`;
    } else if (pop.animation === 'slide-up') {
      const startY = Math.min(height - 20, py + Math.round(height * 0.05));
      animTags = `\\an5\\move(${px},${startY},${px},${py},0,${msTotal})\\fad(${msHalf},140)`;
    } else if (pop.animation === 'fade') {
      animTags = `\\an5\\pos(${px},${py})\\fad(${msTotal},${msTotal})`;
    } else if (pop.animation === 'zoom-pulse') {
      animTags = `\\an5\\pos(${px},${py})\\fscx85\\fscy85\\t(0,${msTotal},\\fscx106\\fscy106)\\fad(100,140)`;
    } else if (pop.animation === 'typewriter') {
      animTags = `\\an5\\pos(${px},${py})\\fad(60,120)`;
    }

    const text = `{${animTags}\\fs${fsPx}}${escapeAssText(pop.text.trim())}`;
    lines.push(
      `Dialogue: 1,${formatAssTimestamp(pop.startSec)},${formatAssTimestamp(pop.endSec)},${styleName},,0,0,0,,${text}`,
    );
  }

  return lines.join('\n');
}

function getEditDimensions(
  aspectRatio: z.infer<typeof videoEditSchema>['aspectRatio'],
  tier: '720p' | '1080p' | '2160p',
): {width: number; height: number} {
  if (tier === '2160p') {
    switch (aspectRatio) {
      case '9:16':
        return {width: 2160, height: 3840};
      case '1:1':
        return {width: 2160, height: 2160};
      case '4:5':
        return {width: 2160, height: 2700};
      case '21:9':
        return {width: 3840, height: 1644};
      case '16:9':
      default:
        return {width: 3840, height: 2160};
    }
  }
  const high = tier === '1080p';
  switch (aspectRatio) {
    case '9:16':
      return high ? {width: 1080, height: 1920} : {width: 720, height: 1280};
    case '1:1':
      return high ? {width: 1080, height: 1080} : {width: 720, height: 720};
    case '4:5':
      return high ? {width: 1080, height: 1350} : {width: 720, height: 900};
    case '21:9':
      return high ? {width: 1920, height: 822} : {width: 1280, height: 548};
    case '16:9':
    default:
      return high ? {width: 1920, height: 1080} : {width: 1280, height: 720};
  }
}

export interface StartServerOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  forceStatic?: boolean;
  runtimeTarget?: 'web-express' | 'electron-ipc';
}

export async function startServer(options: StartServerOptions = {}): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json({limit: '85mb'}));

  const runtimeTarget = options.runtimeTarget || 'web-express';

  const ytDlpCandidates: string[] = [];
  if (process.env.YT_DLP_PATH?.trim()) ytDlpCandidates.push(process.env.YT_DLP_PATH.trim());
  const binExt = process.platform === 'win32' ? '.exe' : '';
  const localBinYtDlp = path.resolve('bin', `yt-dlp${binExt}`);
  if (fs.existsSync(localBinYtDlp)) ytDlpCandidates.push(localBinYtDlp);
  ytDlpCandidates.push(process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

  const resolveYtDlp = async (): Promise<string | null> => {
    for (const candidate of ytDlpCandidates) {
      if (await checkBinary(candidate, ['--version'])) return candidate;
    }
    return null;
  };

  const [ffmpegInfo, ffprobeInfo, ytDlpPath] = await Promise.all([
    resolveBinaryPath('FFMPEG_PATH', getBundledFfmpegPath, 'ffmpeg'),
    resolveBinaryPath('FFPROBE_PATH', getBundledFfprobePath, 'ffprobe'),
    resolveYtDlp(),
  ]);
  resolvedFfmpegBin = ffmpegInfo.bin;
  resolvedFfprobeBin = ffprobeInfo.bin;
  resolvedYtDlpBin = ytDlpPath;

  const hasFfmpeg = ffmpegInfo.available;
  const hasFfprobe = ffprobeInfo.available;
  const hasYtDlp = Boolean(resolvedYtDlpBin);

  // Prefer hardware-encoder + GPU-filter capable system FFmpeg over bundled static FFmpeg
  if (!process.env.FFMPEG_PATH?.trim() && hasFfmpeg && resolvedFfmpegBin !== 'ffmpeg') {
    const bundledGpu = await probeGpuAcceleration(resolvedFfmpegBin);
    cachedGpuInfo = bundledGpu;
    const bundledHasScaleFilter = Boolean(bundledGpu.gpuFilters?.cudaScale || bundledGpu.gpuFilters?.openclScale);
    if ((!bundledGpu.available || !bundledHasScaleFilter) && (await checkBinary('ffmpeg', ['-version']))) {
      const sysGpu = await probeGpuAcceleration('ffmpeg');
      const sysHasScaleFilter = Boolean(sysGpu.gpuFilters?.cudaScale || sysGpu.gpuFilters?.openclScale);
      if ((sysGpu.available && !bundledGpu.available) || (sysGpu.available && sysHasScaleFilter && !bundledHasScaleFilter)) {
        resolvedFfmpegBin = 'ffmpeg';
        cachedGpuInfo = sysGpu;
      }
    }
  } else if (hasFfmpeg) {
    cachedGpuInfo = await probeGpuAcceleration(resolvedFfmpegBin);
  }

  const optionalUploadSingle = (fieldName: string) => (req: Request, res: Response, next: NextFunction) => {
    if (req.is('multipart/form-data')) {
      upload.single(fieldName)(req, res, next);
      return;
    }
    next();
  };

  const optionalUploadArray = (fieldName: string, maxCount: number) => (req: Request, res: Response, next: NextFunction) => {
    if (req.is('multipart/form-data')) {
      upload.array(fieldName, maxCount)(req, res, next);
      return;
    }
    next();
  };

  const resolveSingleInput = (req: Request): ResolvedInputFile | null => {
    if (req.file) {
      const f = req.file;
      return {
        path: f.path,
        originalname: f.originalname,
        size: f.size,
        cleanup: () => safeUnlink(f.path),
      };
    }
    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    if (uploadId) {
      return uploadStage.consumeUpload(uploadId);
    }
    return null;
  };

  const resolveMultipleInputs = (req: Request): ResolvedInputFile[] => {
    const uploadedFiles = (req.files as Express.Multer.File[] | undefined) || [];
    if (uploadedFiles.length > 0) {
      return uploadedFiles.map((f) => ({
        path: f.path,
        originalname: f.originalname,
        size: f.size,
        cleanup: () => safeUnlink(f.path),
      }));
    }
    const rawIds = req.body?.uploadIds;
    const uploadIds: string[] = Array.isArray(rawIds)
      ? rawIds.filter((v): v is string => typeof v === 'string')
      : [];
    const resolved: ResolvedInputFile[] = [];
    try {
      for (const id of uploadIds) {
        resolved.push(uploadStage.consumeUpload(id.trim()));
      }
    } catch (err) {
      void Promise.all(resolved.map((f) => f.cleanup()));
      throw err;
    }
    return resolved;
  };

  const wantsAsyncJob = (req: Request): boolean =>
    req.query.async === '1' || req.body?.async === true || req.body?.async === 'true';

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      runtime: runtimeTarget,
      ffmpeg: hasFfmpeg,
      ffprobe: hasFfprobe,
      sharp: true,
      youtube: true,
      ytDlp: hasYtDlp,
      gpu: cachedGpuInfo,
      maxFileBytes: MAX_FILE_BYTES,
    });
  });

  // 0a. Chunked Upload Staging (eliminates HTTP 413 "File too large" on any file size up to 16 GiB)
  app.post('/api/uploads/init', async (req: Request, res: Response) => {
    try {
      const filename = typeof req.body?.filename === 'string' ? req.body.filename : 'upload.bin';
      const totalSize = Number(req.body?.totalSize || 0);
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'application/octet-stream';
      const rec = await uploadStage.initUpload(filename, totalSize, mimeType);
      res.json({
        uploadId: rec.uploadId,
        chunkSize: RECOMMENDED_CHUNK_BYTES,
        maxFileBytes: MAX_FILE_BYTES,
      });
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Upload konnte nicht gestartet werden.'});
    }
  });

  app.put(
    '/api/uploads/:uploadId/chunk',
    express.raw({type: 'application/octet-stream', limit: MAX_SINGLE_CHUNK_BYTES}),
    async (req: Request, res: Response) => {
      try {
        const uploadId = String(req.params.uploadId || '');
        const offset = Number(req.query.offset ?? 0);
        const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const progress = await uploadStage.writeChunk(uploadId, offset, bodyBuf);
        res.json(progress);
      } catch (err) {
        res.status(400).json({error: err instanceof Error ? err.message : 'Chunk-Upload fehlgeschlagen.'});
      }
    },
  );

  app.post('/api/uploads/:uploadId/complete', async (req: Request, res: Response) => {
    try {
      const uploadId = String(req.params.uploadId || '');
      const rec = await uploadStage.completeUpload(uploadId);
      res.json({uploadId: rec.uploadId, size: rec.bytesReceived});
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Upload-Abschluss fehlgeschlagen.'});
    }
  });

  app.delete('/api/uploads/:uploadId', async (req: Request, res: Response) => {
    await uploadStage.abortUpload(String(req.params.uploadId || ''));
    res.json({ok: true});
  });

  // 0b. Async Render Job Polling & Range-Capable Streaming Download
  app.get('/api/render-jobs/:jobId', (req: Request, res: Response) => {
    const job = renderJobs.getJob(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({error: 'Render-Job nicht gefunden oder abgelaufen.'});
      return;
    }
    res.json(renderJobs.toPublicProgress(job));
  });

  app.get('/api/render-jobs/:jobId/file', (req: Request, res: Response) => {
    const job = renderJobs.getJob(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({error: 'Render-Job nicht gefunden oder abgelaufen.'});
      return;
    }
    const safePath = renderJobs.getSafeOutputPath(job);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(409).json({error: 'Ausgabedatei noch nicht bereit.'});
      return;
    }
    if (job.contentType) res.setHeader('Content-Type', job.contentType);
    if (job.outputSizeBytes) res.setHeader('X-Output-Size', String(job.outputSizeBytes));
    if (job.encoderUsed) res.setHeader('X-Video-Encoder', job.encoderUsed);
    const dispMode = req.query.inline === '1' ? 'inline' : 'attachment';
    res.setHeader('Content-Disposition', `${dispMode}; filename="${job.filename || 'output.mp4'}"`);
    res.sendFile(safePath);
  });

  app.delete('/api/render-jobs/:jobId', async (req: Request, res: Response) => {
    await renderJobs.cancelOrDelete(String(req.params.jobId || ''));
    res.json({ok: true});
  });

  // 1. Media Probe
  app.post('/api/media/probe', optionalUploadSingle('file'), async (req: Request, res: Response) => {
    let file: ResolvedInputFile | null = null;
    try {
      file = resolveSingleInput(req);
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Ungültige Datei.'});
      return;
    }
    if (!file) {
      res.status(400).json({error: 'Keine Datei hochgeladen.'});
      return;
    }
    try {
      const {stdout} = await execFileAsync(resolvedFfprobeBin, [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        file.path,
      ], {timeout: 15000});

      const parsed = JSON.parse(stdout) as {
        format?: {duration?: string; bit_rate?: string; format_name?: string; size?: string};
        streams?: Array<{
          codec_type?: string;
          codec_name?: string;
          width?: number;
          height?: number;
          r_frame_rate?: string;
          sample_rate?: string;
          channels?: number;
        }>;
      };

      const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
      const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');

      let fps = 0;
      if (vStream?.r_frame_rate && vStream.r_frame_rate.includes('/')) {
        const [num, den] = vStream.r_frame_rate.split('/').map(Number);
        if (den > 0) fps = Math.round((num / den) * 100) / 100;
      }

      res.json({
        filename: file.originalname,
        sizeBytes: file.size,
        durationSec: Number(parsed.format?.duration || 0),
        bitrateBps: Number(parsed.format?.bit_rate || 0),
        formatName: parsed.format?.format_name || 'unknown',
        hasVideo: Boolean(vStream),
        hasAudio: Boolean(aStream),
        video: vStream
          ? {
              codec: vStream.codec_name || 'unknown',
              width: vStream.width || 0,
              height: vStream.height || 0,
              fps,
            }
          : undefined,
        audio: aStream
          ? {
              codec: aStream.codec_name || 'unknown',
              sampleRate: Number(aStream.sample_rate || 0),
              channels: aStream.channels || 0,
            }
          : undefined,
      });
    } catch (err) {
      res.status(422).json({error: err instanceof Error ? err.message : 'Medienanalyse fehlgeschlagen.'});
    } finally {
      await file.cleanup();
    }
  });

  // 2. Audio / Video Converter (GPU-accelerated for MP4/MKV/MOV + chunked uploads + async render jobs)
  app.post('/api/media/convert', optionalUploadSingle('file'), async (req: Request, res: Response) => {
    let file: ResolvedInputFile | null = null;
    try {
      file = resolveSingleInput(req);
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Ungültige Datei.'});
      return;
    }
    if (!file) {
      res.status(400).json({error: 'Keine Mediendatei ausgewählt.'});
      return;
    }
    const parsed = convertSchema.safeParse(req.body);
    if (!parsed.success) {
      await file.cleanup();
      res.status(400).json({error: 'Ungültige Konvertierungsoptionen.'});
      return;
    }

    const opts = parsed.data;
    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.${opts.targetFormat}`);
    const outName = sanitizeDownloadFilename(file.originalname, opts.targetFormat);
    const isAudioOnly = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'opus'].includes(opts.targetFormat);
    const useHwVideo = !isAudioOnly && opts.targetFormat !== 'webm';
    const encoderPlan = useHwVideo
      ? buildVideoEncoderPlan('h264', opts.crf, opts.gpuPreference, cachedGpuInfo, 'fast')
      : null;

    const buildConvertArgs = (videoEncArgs?: string[]): string[] => {
      const args: string[] = ['-y', '-i', file!.path];
      if (isAudioOnly) {
        args.push('-vn');
        if (opts.targetFormat === 'mp3') {
          args.push('-c:a', 'libmp3lame', '-b:a', opts.audioBitrate);
        } else if (opts.targetFormat === 'wav') {
          args.push('-c:a', 'pcm_s16le');
        } else if (opts.targetFormat === 'flac') {
          args.push('-c:a', 'flac');
        } else if (opts.targetFormat === 'aac') {
          args.push('-c:a', 'aac', '-b:a', opts.audioBitrate);
        } else if (opts.targetFormat === 'ogg') {
          args.push('-c:a', 'libvorbis', '-b:a', opts.audioBitrate);
        } else if (opts.targetFormat === 'opus') {
          args.push('-c:a', 'libopus', '-b:a', opts.audioBitrate);
        }
      } else {
        if (opts.resolution !== 'original') {
          const heightMap: Record<string, number> = {
            '2160p': 2160,
            '1080p': 1080,
            '720p': 720,
            '480p': 480,
          };
          const h = heightMap[opts.resolution];
          args.push('-vf', `scale=-2:${h}:flags=lanczos`);
        }

        if (opts.targetFormat === 'webm') {
          args.push('-c:v', 'libvpx-vp9', '-crf', String(opts.crf), '-b:v', '0', '-deadline', 'realtime');
          if (opts.stripAudio) args.push('-an');
          else args.push('-c:a', 'libopus', '-b:a', opts.audioBitrate);
        } else {
          args.push(...(videoEncArgs || ['-c:v', 'libx264', '-preset', 'fast', '-crf', String(opts.crf), '-pix_fmt', 'yuv420p']));
          if (opts.stripAudio) args.push('-an');
          else args.push('-c:a', 'aac', '-b:a', opts.audioBitrate);
          if (opts.targetFormat === 'mp4' || opts.targetFormat === 'mov') {
            args.push('-movflags', '+faststart');
          }
        }
      }
      args.push(outputPath);
      return args;
    };

    const runConversion = async (
      onProgress?: (p: FfmpegRunProgress) => void,
      onFallback?: (cpuLabel: string) => void,
      signal?: AbortSignal,
    ): Promise<string> => {
      const durationSec = await probeDurationQuick(resolvedFfprobeBin, file!.path);
      if (encoderPlan) {
        const resEnc = await runFfmpegWithGpuFallback({
          ffmpegBin: resolvedFfmpegBin,
          buildArgs: (encArgs) => buildConvertArgs(encArgs),
          plan: encoderPlan,
          outputPath,
          durationSec,
          onProgress,
          onFallbackToCpu: onFallback,
          signal,
        });
        return resEnc.encoderUsed;
      }
      await runFfmpegTracked(resolvedFfmpegBin, buildConvertArgs(), durationSec, onProgress, signal);
      return isAudioOnly ? 'Audio Encoder' : 'CPU (VP9)';
    };

    if (wantsAsyncJob(req)) {
      const job = renderJobs.createJob(
        encoderPlan ? `Konvertiere (${encoderPlan.primaryLabel})…` : `Konvertiere zu ${opts.targetFormat.toUpperCase()}…`,
      );
      job.status = 'running';
      job.encoderUsed = encoderPlan ? encoderPlan.primaryLabel : isAudioOnly ? 'Audio' : 'CPU (VP9)';
      res.status(202).json(renderJobs.toPublicProgress(job));

      void (async () => {
        try {
          const encoderUsed = await runConversion(
            (p) => {
              job.progressPct = p.progressPct;
              job.fps = p.fps;
              job.speed = p.speed;
              job.etaSec = p.etaSec;
              job.elapsedSec = p.elapsedSec;
              job.totalDurationSec = p.totalDurationSec;
            },
            (cpuLabel) => {
              job.encoderUsed = `${cpuLabel} (Fallback)`;
              job.phaseLabel = `GPU-Fallback aktiv (${cpuLabel})…`;
            },
            job.abortController.signal,
          );
          const stat = await fsp.stat(outputPath);
          job.outputPath = outputPath;
          job.filename = outName;
          job.outputSizeBytes = stat.size;
          job.encoderUsed = encoderUsed;
          job.progressPct = 100;
          job.phaseLabel = 'Fertig';
          job.status = 'done';
          job.finishedAt = Date.now();
        } catch (err) {
          await safeUnlink(outputPath);
          if (job.status !== 'cancelled') {
            job.status = 'error';
            job.error = err instanceof Error ? err.message : 'Konvertierung fehlgeschlagen.';
            job.finishedAt = Date.now();
          }
        } finally {
          await file!.cleanup();
        }
      })();
      return;
    }

    try {
      const encoderUsed = await runConversion();
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('X-Video-Encoder', encoderUsed);
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await file!.cleanup();
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await file.cleanup();
      await safeUnlink(outputPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Konvertierung fehlgeschlagen.'});
    }
  });

  // 3. Audio Studio Processor (Cut/Trim, Gain, Filters, 10-Band EQ, Normalize, Export)
  app.post('/api/audio/process', optionalUploadSingle('file'), async (req: Request, res: Response) => {
    let file: ResolvedInputFile | null = null;
    try {
      file = resolveSingleInput(req);
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Ungültige Audiodatei.'});
      return;
    }
    if (!file) {
      res.status(400).json({error: 'Keine Audiodatei hochgeladen.'});
      return;
    }

    let rawOptions: unknown;
    try {
      rawOptions = typeof req.body.options === 'string' ? JSON.parse(req.body.options) : (req.body.options || req.body);
    } catch {
      await file.cleanup();
      res.status(400).json({error: 'Ungültige Audio-Parameter.'});
      return;
    }

    const parsed = audioProcessSchema.safeParse(rawOptions);
    if (!parsed.success) {
      await safeUnlink(file.path);
      res.status(400).json({error: 'Audio-Einstellungen außerhalb des gültigen Bereichs.'});
      return;
    }

    const opts = parsed.data;
    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.${opts.outputFormat}`);

    const eqFreqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    const filters: string[] = [];

    if (Math.abs(opts.playbackSpeed - 1) > 0.01) {
      filters.push(`atempo=${opts.playbackSpeed.toFixed(3)}`);
    }

    if (opts.highpassHz > 10) {
      filters.push(`highpass=f=${opts.highpassHz}`);
    }
    if (opts.lowpassHz > 100 && opts.lowpassHz < 21000) {
      filters.push(`lowpass=f=${opts.lowpassHz}`);
    }

    opts.eqBands.forEach((gain, idx) => {
      if (Math.abs(gain) > 0.05) {
        filters.push(`equalizer=f=${eqFreqs[idx]}:width_type=o:width=1.0:g=${gain.toFixed(2)}`);
      }
    });

    if (opts.compressor) {
      filters.push('acompressor=threshold=-16dB:ratio=3.5:attack=12:release=140:makeup=2');
    }

    if (Math.abs(opts.gainDb) > 0.05) {
      filters.push(`volume=${opts.gainDb.toFixed(2)}dB`);
    }

    if (opts.normalize) {
      filters.push('loudnorm=I=-14:TP=-1.0:LRA=11');
    }

    const postLimitFilters: string[] = [];
    if (opts.preventClipping) {
      // Strict -0.5 dBTP brickwall lookahead limiter with auto-level disabled (never boosts quiet sections)
      postLimitFilters.push('alimiter=level_in=1:level_out=1:limit=0.94:attack=3:release=50:level=disabled');
    }

    const hasValidRange = opts.trimEnd > opts.trimStart && opts.trimEnd > 0;
    const args: string[] = ['-y', '-i', file.path];

    if (opts.cutMode === 'remove' && hasValidRange && opts.durationSec > opts.trimEnd) {
      // Remove middle section: concat [0..trimStart] and [trimEnd..end]
      const tailFilters = [...filters];
      const remainingDur = Math.max(0.1, (opts.durationSec - (opts.trimEnd - opts.trimStart)) / opts.playbackSpeed);
      if (opts.fadeInSec > 0) {
        tailFilters.push(`afade=t=in:st=0:d=${Math.min(opts.fadeInSec, remainingDur * 0.5).toFixed(2)}`);
      }
      if (opts.fadeOutSec > 0 && remainingDur > opts.fadeOutSec) {
        tailFilters.push(`afade=t=out:st=${Math.max(0, remainingDur - opts.fadeOutSec).toFixed(2)}:d=${opts.fadeOutSec.toFixed(2)}`);
      }
      tailFilters.push(...postLimitFilters);
      const chain = tailFilters.length > 0 ? `,${tailFilters.join(',')}` : '';
      const filterComplex = `[0:a]atrim=0:${opts.trimStart.toFixed(3)},asetpts=PTS-STARTPTS[a0];[0:a]atrim=${opts.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS[a1];[a0][a1]concat=n=2:v=0:a=1${chain}[outa]`;
      args.push('-filter_complex', filterComplex, '-map', '[outa]');
    } else {
      const trimFilters: string[] = [];
      if (hasValidRange) {
        trimFilters.push(`atrim=start=${opts.trimStart.toFixed(3)}:end=${opts.trimEnd.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
      }
      const rawSegDuration = hasValidRange
        ? Math.max(0.1, opts.trimEnd - opts.trimStart)
        : opts.durationSec;
      const segDuration = rawSegDuration / opts.playbackSpeed;

      const fadeFilters: string[] = [];
      if (opts.fadeInSec > 0) {
        fadeFilters.push(`afade=t=in:st=0:d=${Math.min(opts.fadeInSec, Math.max(0.05, segDuration * 0.5)).toFixed(2)}`);
      }
      if (opts.fadeOutSec > 0 && segDuration > opts.fadeOutSec) {
        const fadeStart = Math.max(0, segDuration - opts.fadeOutSec);
        fadeFilters.push(`afade=t=out:st=${fadeStart.toFixed(2)}:d=${opts.fadeOutSec.toFixed(2)}`);
      }

      const allAudioFilters = [...trimFilters, ...filters, ...fadeFilters, ...postLimitFilters];
      if (allAudioFilters.length > 0) {
        args.push('-af', allAudioFilters.join(','));
      }
    }

    args.push('-vn');
    if (opts.mono) {
      args.push('-ac', '1');
    }
    if (opts.outputFormat === 'mp3') {
      args.push('-c:a', 'libmp3lame', '-b:a', opts.bitrate);
    } else if (opts.outputFormat === 'wav') {
      args.push('-c:a', 'pcm_s16le');
    } else if (opts.outputFormat === 'flac') {
      args.push('-c:a', 'flac');
    } else if (opts.outputFormat === 'ogg') {
      args.push('-c:a', 'libvorbis', '-b:a', opts.bitrate);
    }
    args.push(outputPath);

    const outName = sanitizeDownloadFilename(file.originalname, opts.outputFormat);

    if (wantsAsyncJob(req)) {
      const job = renderJobs.createJob('Rendere Audio-Master…');
      job.status = 'running';
      job.encoderUsed = 'Audio DSP';
      res.status(202).json(renderJobs.toPublicProgress(job));

      void (async () => {
        try {
          const estDur = opts.durationSec > 0 ? opts.durationSec : await probeDurationQuick(resolvedFfprobeBin, file!.path);
          await runFfmpegTracked(
            resolvedFfmpegBin,
            args,
            estDur,
            (p) => {
              job.progressPct = p.progressPct;
              job.speed = p.speed;
              job.etaSec = p.etaSec;
              job.elapsedSec = p.elapsedSec;
              job.totalDurationSec = p.totalDurationSec;
            },
            job.abortController.signal,
          );
          const stat = await fsp.stat(outputPath);
          job.outputPath = outputPath;
          job.filename = outName;
          job.outputSizeBytes = stat.size;
          job.progressPct = 100;
          job.phaseLabel = 'Fertig';
          job.status = 'done';
          job.finishedAt = Date.now();
        } catch (err) {
          await safeUnlink(outputPath);
          if (job.status !== 'cancelled') {
            job.status = 'error';
            job.error = err instanceof Error ? err.message : 'Audio-Bearbeitung fehlgeschlagen.';
            job.finishedAt = Date.now();
          }
        } finally {
          await file!.cleanup();
        }
      })();
      return;
    }

    try {
      await runFfmpeg(args);
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await file!.cleanup();
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await file.cleanup();
      await safeUnlink(outputPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Audio-Bearbeitung fehlgeschlagen.'});
    }
  });

  // 4. Image Converter (Sharp)
  app.post('/api/image/convert', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Kein Bild hochgeladen.'});
      return;
    }

    const parsed = imageConvertSchema.safeParse(req.body);
    if (!parsed.success) {
      await safeUnlink(file.path);
      res.status(400).json({error: 'Ungültige Bild-Optionen.'});
      return;
    }

    const opts = parsed.data;
    try {
      let pipeline = sharp(file.path, {animated: opts.targetFormat === 'gif' || opts.targetFormat === 'webp'});

      if (!opts.stripMetadata) {
        pipeline = pipeline.keepMetadata();
      }
      if (opts.rotate !== 0) {
        pipeline = pipeline.rotate(opts.rotate);
      }

      const meta = await sharp(file.path).metadata();
      if (opts.scalePercent && opts.scalePercent !== 100 && meta.width) {
        const targetW = Math.max(1, Math.round((meta.width * opts.scalePercent) / 100));
        pipeline = pipeline.resize({width: targetW, withoutEnlargement: false});
      } else if (opts.width || opts.height) {
        pipeline = pipeline.resize({
          width: opts.width,
          height: opts.height,
          fit: 'inside',
          withoutEnlargement: false,
        });
      }

      if (opts.grayscale) {
        pipeline = pipeline.grayscale();
      }

      if (opts.targetFormat === 'png') {
        pipeline = pipeline.png({compressionLevel: 9, palette: opts.quality < 90});
      } else if (opts.targetFormat === 'jpeg') {
        pipeline = pipeline.jpeg({quality: opts.quality, mozjpeg: true});
      } else if (opts.targetFormat === 'webp') {
        pipeline = pipeline.webp({quality: opts.quality});
      } else if (opts.targetFormat === 'avif') {
        pipeline = pipeline.avif({quality: opts.quality});
      } else if (opts.targetFormat === 'tiff') {
        pipeline = pipeline.tiff({quality: opts.quality});
      } else if (opts.targetFormat === 'gif') {
        pipeline = pipeline.gif();
      }

      const outBuffer = await pipeline.toBuffer();
      const outName = sanitizeDownloadFilename(file.originalname, opts.targetFormat === 'jpeg' ? 'jpg' : opts.targetFormat);
      res.setHeader('Content-Type', `image/${opts.targetFormat}`);
      res.setHeader('X-Output-Size', String(outBuffer.length));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.send(outBuffer);
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Bildkonvertierung fehlgeschlagen.'});
    } finally {
      await safeUnlink(file.path);
    }
  });

  // 5. YouTube Video Info & Downloader
  app.post('/api/youtube/info', async (req: Request, res: Response) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!isAllowedYoutubeUrl(url)) {
      res.status(400).json({error: 'Bitte eine gültige YouTube-URL eingeben (youtube.com oder youtu.be).'});
      return;
    }

    try {
      const info = await ytdl.getInfo(url);
      const details = info.videoDetails;
      const usable = info.formats.filter(
        (f: VideoFormat) => !f.isDrm && !f.isOtf && !f.isHLS,
      );

      const rawAudioPool = usable.filter((f: VideoFormat) => !f.hasVideo && f.hasAudio);
      const fallbackAudioPool =
        rawAudioPool.length > 0
          ? rawAudioPool
          : info.formats.filter((f: VideoFormat) => !f.hasVideo && f.hasAudio && !f.isDrm && Boolean(f.url));

      const audioCandidates = fallbackAudioPool.sort((a: VideoFormat, b: VideoFormat) => {
        const aMp4 = a.container === 'mp4' ? 1 : 0;
        const bMp4 = b.container === 'mp4' ? 1 : 0;
        if (aMp4 !== bMp4 && Math.abs((b.audioBitrate || 0) - (a.audioBitrate || 0)) < 32) {
          return bMp4 - aMp4;
        }
        return (b.audioBitrate || 0) - (a.audioBitrate || 0);
      });
      const bestAudio = audioCandidates[0];

      type OutFmt = {
        itag: number;
        label: string;
        container: string;
        qualityLabel: string;
        hasVideo: boolean;
        hasAudio: boolean;
        needsMux?: boolean;
        approxSizeBytes?: number;
      };

      const videoResults: OutFmt[] = [];
      const seenVideoQualities = new Set<string>();

      // 1. Native progressive Video + Audio streams
      const nativeMuxed = usable
        .filter((f: VideoFormat) => f.hasVideo && f.hasAudio)
        .sort((a: VideoFormat, b: VideoFormat) => (b.height || 0) - (a.height || 0) || (b.fps || 0) - (a.fps || 0));

      for (const f of nativeMuxed) {
        const qLabel = f.qualityLabel || (f.height ? `${f.height}p` : 'Standard');
        const key = `${qLabel}-${f.container}`;
        if (seenVideoQualities.has(key)) continue;
        seenVideoQualities.add(key);
        videoResults.push({
          itag: f.itag,
          label: `${qLabel} · Video + Audio (${(f.container || 'mp4').toUpperCase()})`,
          container: f.container || 'mp4',
          qualityLabel: qLabel,
          hasVideo: true,
          hasAudio: true,
          needsMux: false,
          approxSizeBytes: f.contentLength ? Number(f.contentLength) : undefined,
        });
      }

      // 2. Adaptive high-res video streams paired with best audio via FFmpeg muxing
      const adaptiveVideos = usable
        .filter((f: VideoFormat) => f.hasVideo && !f.hasAudio)
        .sort((a: VideoFormat, b: VideoFormat) => {
          const hDiff = (b.height || 0) - (a.height || 0);
          if (hDiff !== 0) return hDiff;
          const fpsDiff = (b.fps || 0) - (a.fps || 0);
          if (fpsDiff !== 0) return fpsDiff;
          return (b.container === 'mp4' ? 1 : 0) - (a.container === 'mp4' ? 1 : 0);
        });

      const seenAdaptiveQuality = new Set<string>();
      for (const f of adaptiveVideos) {
        const qLabel = f.qualityLabel || (f.height ? `${f.height}p` : 'Video');
        if (seenAdaptiveQuality.has(qLabel)) continue;
        seenAdaptiveQuality.add(qLabel);

        if (hasFfmpeg && bestAudio) {
          // Skip duplicating exact same resolution if native progressive MP4 already exists
          if (seenVideoQualities.has(`${qLabel}-mp4`)) continue;
          const vBytes = f.contentLength ? Number(f.contentLength) : 0;
          const aBytes = bestAudio.contentLength ? Number(bestAudio.contentLength) : 0;
          videoResults.push({
            itag: f.itag,
            label: `${qLabel} · Video + Audio (MP4)`,
            container: 'mp4',
            qualityLabel: qLabel,
            hasVideo: true,
            hasAudio: true,
            needsMux: true,
            approxSizeBytes: vBytes > 0 ? vBytes + aBytes : undefined,
          });
        } else if (f.container === 'mp4') {
          videoResults.push({
            itag: f.itag,
            label: `${qLabel} · Video (${(f.container || 'mp4').toUpperCase()}, ohne Ton)`,
            container: f.container || 'mp4',
            qualityLabel: qLabel,
            hasVideo: true,
            hasAudio: false,
            needsMux: false,
            approxSizeBytes: f.contentLength ? Number(f.contentLength) : undefined,
          });
        }
      }

      // Sort all Video + Audio options highest resolution first
      const parseResRank = (q: string) => {
        const m = q.match(/(\d+)/);
        const h = m ? Number(m[1]) : 0;
        const fps60 = q.includes('60') ? 1 : 0;
        return h * 10 + fps60;
      };
      videoResults.sort((a, b) => parseResRank(b.qualityLabel) - parseResRank(a.qualityLabel));

      // 3. Audio-only streams
      const audioResults: OutFmt[] = [];
      const seenAudioKeys = new Set<string>();
      for (const f of audioCandidates) {
        const qLabel = f.audioBitrate ? `${f.audioBitrate} kbps` : 'Standard';
        const key = `${qLabel}-${f.container}`;
        if (seenAudioKeys.has(key)) continue;
        seenAudioKeys.add(key);
        audioResults.push({
          itag: f.itag,
          label: `${qLabel} · Nur Audio (${(f.container || 'mp4').toUpperCase()})`,
          container: f.container || 'mp4',
          qualityLabel: qLabel,
          hasVideo: false,
          hasAudio: true,
          approxSizeBytes: f.contentLength ? Number(f.contentLength) : undefined,
        });
      }

      const formats = [...videoResults.slice(0, 10), ...audioResults.slice(0, 6)];

      const bestThumb = details.thumbnails?.[details.thumbnails.length - 1]?.url || '';

      res.json({
        videoId: details.id,
        title: details.title,
        author: details.author?.name || 'Unbekannt',
        durationSeconds: Number(details.lengthSeconds || 0),
        thumbnailUrl: bestThumb,
        viewCount: String(details.viewCount || '0'),
        ffmpegAvailable: hasFfmpeg,
        ytDlpAvailable: hasYtDlp,
        formats,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'YouTube-Metadaten konnten nicht geladen werden.';
      res.status(502).json({
        error: `Abruf fehlgeschlagen (${msg}). Hinweis: Manche Videos sind durch YouTube-Rate-Limits oder Altersbeschränkungen in Cloud-IPs blockiert.`,
      });
    }
  });

  app.get('/api/youtube/download', async (req: Request, res: Response) => {
    const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const mode = typeof req.query.mode === 'string' ? req.query.mode : 'video';
    const itagParam = typeof req.query.itag === 'string' ? Number(req.query.itag) : undefined;
    const wantsMux = req.query.mux === '1';

    if (!isAllowedYoutubeUrl(url)) {
      res.status(400).json({error: 'Ungültige YouTube-URL.'});
      return;
    }

    try {
      const info = await ytdl.getInfo(url);
      const safeTitle = sanitizeDownloadFilename(info.videoDetails.title || 'youtube_video', mode === 'mp3' ? 'mp3' : 'mp4');

      if (mode === 'mp3') {
        const audioStream = ytdl.download(info, {
          quality: Quality.HighestAudio,
          filter: {hasAudio: true, hasVideo: false},
        });
        const tempOut = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.mp3`);

        await new Promise<void>((resolve, reject) => {
          const ff = spawn(resolvedFfmpegBin, [
            '-y',
            '-i', 'pipe:0',
            '-vn',
            '-c:a', 'libmp3lame',
            '-b:a', '320k',
            tempOut,
          ], {shell: false, stdio: ['pipe', 'ignore', 'pipe']});

          audioStream.on('error', reject);
          ff.on('error', reject);
          ff.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`MP3 Transkodierung fehlgeschlagen (${code})`));
          });
          audioStream.pipe(ff.stdin);
        });

        res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}"`);
        res.sendFile(tempOut, async () => {
          await safeUnlink(tempOut);
        });
        return;
      }

      let chosenFormat = itagParam
        ? info.formats.find((f: VideoFormat) => f.itag === itagParam && !f.isDrm && !f.isOtf)
        : info.formats.find((f: VideoFormat) => f.hasAudio && f.hasVideo && !f.isDrm && !f.isOtf && (f.height || 0) >= 720);

      if (!chosenFormat && !itagParam) {
        // Prefer best adaptive MP4 <= 1080p for instant Video+Audio muxing, or fallback to native stream
        const adaptiveCandidates = info.formats
          .filter((f: VideoFormat) => f.hasVideo && !f.hasAudio && !f.isDrm && !f.isOtf && !f.isHLS)
          .sort((a: VideoFormat, b: VideoFormat) => {
            const aCap = (a.height || 0) <= 1080 ? 1 : 0;
            const bCap = (b.height || 0) <= 1080 ? 1 : 0;
            if (aCap !== bCap) return bCap - aCap;
            const hDiff = (b.height || 0) - (a.height || 0);
            if (hDiff !== 0) return hDiff;
            return (b.container === 'mp4' ? 1 : 0) - (a.container === 'mp4' ? 1 : 0);
          });
        chosenFormat =
          adaptiveCandidates[0] ||
          chooseFormat(info.formats, {
            quality: Quality.Highest,
            filter: {hasAudio: true, hasVideo: true},
          });
      }

      if (!chosenFormat) {
        res.status(404).json({error: 'Gewähltes Format nicht verfügbar.'});
        return;
      }

      const shouldMuxAudio =
        chosenFormat.hasVideo && !chosenFormat.hasAudio && (wantsMux || !itagParam);

      if (shouldMuxAudio) {
        if (!hasFfmpeg) {
          res.status(500).json({error: 'FFmpeg wird benötigt, um Video und Audio zusammenzuführen.'});
          return;
        }
        const audioCandidates = info.formats
          .filter((f: VideoFormat) => !f.hasVideo && f.hasAudio && !f.isDrm && !f.isOtf && !f.isHLS)
          .sort((a: VideoFormat, b: VideoFormat) => {
            const aMp4 = a.container === 'mp4' ? 1 : 0;
            const bMp4 = b.container === 'mp4' ? 1 : 0;
            if (aMp4 !== bMp4 && Math.abs((b.audioBitrate || 0) - (a.audioBitrate || 0)) < 32) {
              return bMp4 - aMp4;
            }
            return (b.audioBitrate || 0) - (a.audioBitrate || 0);
          });
        const audioFormat = audioCandidates[0];
        if (!audioFormat) {
          res.status(404).json({error: 'Kein passender Audio-Stream zum Muxen gefunden.'});
          return;
        }

        const jobId = crypto.randomUUID();
        const tempVideo = path.join(OUTPUT_DIR, `${jobId}_v.${chosenFormat.container || 'mp4'}`);
        const tempAudio = path.join(OUTPUT_DIR, `${jobId}_a.${audioFormat.container || 'm4a'}`);
        const tempOut = path.join(OUTPUT_DIR, `${jobId}_muxed.mp4`);

        try {
          await Promise.all([
            streamPipeline(
              ytdl.download(info, {format: chosenFormat}),
              fs.createWriteStream(tempVideo),
            ),
            streamPipeline(
              ytdl.download(info, {format: audioFormat}),
              fs.createWriteStream(tempAudio),
            ),
          ]);

          const aArgs =
            audioFormat.container === 'mp4'
              ? ['-c:a', 'copy']
              : ['-c:a', 'aac', '-b:a', '192k'];

          if (chosenFormat.container === 'mp4') {
            await runFfmpeg([
              '-y', '-i', tempVideo, '-i', tempAudio,
              '-map', '0:v:0', '-map', '1:a:0',
              '-c:v', 'copy', ...aArgs, '-movflags', '+faststart', tempOut,
            ]);
          } else {
            const ytPlan = buildVideoEncoderPlan('h264', 20, 'auto', cachedGpuInfo, 'veryfast');
            await runFfmpegWithGpuFallback({
              ffmpegBin: resolvedFfmpegBin,
              buildArgs: (encArgs) => [
                '-y', '-i', tempVideo, '-i', tempAudio,
                '-map', '0:v:0', '-map', '1:a:0',
                ...encArgs, ...aArgs, '-movflags', '+faststart', tempOut,
              ],
              plan: ytPlan,
              outputPath: tempOut,
              durationSec: Number(info.videoDetails.lengthSeconds || 1),
            });
          }

          const stat = await fsp.stat(tempOut);
          const downloadName = sanitizeDownloadFilename(info.videoDetails.title || 'youtube_video', 'mp4');
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('X-Output-Size', String(stat.size));
          res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
          res.sendFile(tempOut, async () => {
            await Promise.all([safeUnlink(tempVideo), safeUnlink(tempAudio), safeUnlink(tempOut)]);
          });
          return;
        } catch (muxErr) {
          await Promise.all([safeUnlink(tempVideo), safeUnlink(tempAudio), safeUnlink(tempOut)]);
          throw muxErr;
        }
      }

      const ext = chosenFormat.container || 'mp4';
      const downloadName = sanitizeDownloadFilename(info.videoDetails.title || 'youtube_video', ext);
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      if (chosenFormat.contentLength) {
        res.setHeader('Content-Length', String(chosenFormat.contentLength));
      }

      const stream = ytdl.download(info, {format: chosenFormat});
      stream.on('error', () => {
        if (!res.headersSent) res.status(502).json({error: 'Stream-Download fehlgeschlagen.'});
        else res.end();
      });
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({error: err instanceof Error ? err.message : 'Download fehlgeschlagen.'});
      }
    }
  });

  // 5b. YouTube Playlist Extractor
  app.post('/api/youtube/playlist', async (req: Request, res: Response) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!isAllowedYoutubeUrl(url, true)) {
      res.status(400).json({error: 'Bitte eine gültige YouTube-Playlist-URL eingeben (z. B. ?list=PL...).'});
      return;
    }

    const playlistId = parsePlaylistId(url);
    if (!playlistId) {
      res.status(400).json({
        error: 'Keine gültige Playlist-ID gefunden. Hinweis: Private Listen wie „Später ansehen“ (WL) oder automatische Mixes (RD...) werden von YouTube nicht öffentlich bereitgestellt.',
      });
      return;
    }

    try {
      const pl = await ytdl.getPlaylist(url, {limit: 100});
      const videos = (pl.videos || []).map((v, idx) => ({
        videoId: v.id,
        url: v.url || `https://www.youtube.com/watch?v=${v.id}`,
        title: v.title || `Video ${idx + 1}`,
        author: v.author?.name || pl.author?.name || 'Unbekannt',
        durationSeconds: Number(v.lengthSeconds || 0),
        thumbnailUrl: v.thumbnails?.[v.thumbnails.length - 1]?.url || '',
        index: idx + 1,
      }));

      res.json({
        playlistId: pl.id || playlistId,
        url: pl.url || url,
        title: pl.title || 'YouTube Playlist',
        author: pl.author?.name || 'Unbekannt',
        thumbnailUrl:
          pl.thumbnails?.[pl.thumbnails.length - 1]?.url ||
          videos[0]?.thumbnailUrl ||
          '',
        videoCount: pl.videoCount ?? videos.length,
        videos,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Playlist konnte nicht geladen werden.';
      res.status(502).json({
        error: `Playlist-Abruf fehlgeschlagen (${msg}).`,
      });
    }
  });

  // 5c. Tracked YouTube Download & Muxing Jobs (Live Progress Bars + Speed + Anti-Throttle Engine)
  interface ServerYoutubeJob {
    jobId: string;
    status: 'queued' | 'downloading' | 'muxing' | 'transcoding' | 'ready' | 'done' | 'error' | 'cancelled';
    phaseLabel: string;
    progressPct: number;
    downloadedBytes: number;
    totalBytes: number;
    speedBps?: number;
    engine?: string;
    filename?: string;
    filePath?: string;
    mimeType?: string;
    error?: string;
    tempFiles: string[];
    abortController: AbortController;
    activeProc?: ReturnType<typeof spawn>;
    createdAt: number;
  }

  const youtubeJobs = new Map<string, ServerYoutubeJob>();

  const cleanupYoutubeJobFiles = async (job: ServerYoutubeJob) => {
    await Promise.all(job.tempFiles.map((p) => safeUnlink(p)));
    job.tempFiles = [];
    if (job.filePath) {
      await safeUnlink(job.filePath);
      job.filePath = undefined;
    }
  };

  const runFfmpegWithProgress = (
    job: ServerYoutubeJob,
    args: string[],
    durationSec: number,
    pctStart: number,
    pctEnd: number,
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      if (job.abortController.signal.aborted) {
        reject(new Error('Abgebrochen'));
        return;
      }
      const ff = spawn(resolvedFfmpegBin, ['-progress', 'pipe:1', '-nostats', ...args], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.activeProc = ff;
      let errTail = '';
      let stdoutBuf = '';
      const totalUs = Math.max(1_000_000, durationSec * 1_000_000);

      ff.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString();
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          const [k, v] = line.split('=');
          if (k === 'out_time_us' || k === 'out_time_ms') {
            const us = Number(v);
            if (Number.isFinite(us) && us >= 0) {
              const frac = Math.max(0, Math.min(1, us / totalUs));
              job.progressPct = Math.round(pctStart + (pctEnd - pctStart) * frac);
            }
          } else if (k === 'progress' && v?.trim() === 'end') {
            job.progressPct = pctEnd;
          }
        }
      });

      ff.stderr.on('data', (chunk: Buffer) => {
        errTail = (errTail + chunk.toString()).slice(-1800);
      });

      ff.on('error', reject);
      ff.on('close', (code) => {
        job.activeProc = undefined;
        if (job.abortController.signal.aborted) {
          reject(new Error('Download abgebrochen.'));
          return;
        }
        if (code === 0) resolve();
        else reject(new Error(errTail.trim() || `FFmpeg beendet mit Code ${code}`));
      });
    });

  const createSpeedTracker = (job: ServerYoutubeJob) => {
    let lastAt = Date.now();
    let lastBytes = 0;
    return (currentBytes: number) => {
      const now = Date.now();
      const dt = (now - lastAt) / 1000;
      if (dt >= 0.65) {
        const delta = Math.max(0, currentBytes - lastBytes);
        job.speedBps = Math.round(delta / dt);
        lastAt = now;
        lastBytes = currentBytes;
      }
    };
  };

  const downloadTrackedStream = async (
    job: ServerYoutubeJob,
    stream: NodeJS.ReadableStream,
    destPath: string,
    onTotalBytes: (totalBytes: number) => void,
  ): Promise<void> => {
    const ws = fs.createWriteStream(destPath, {highWaterMark: 2 * 1024 * 1024});
    const trackSpeed = createSpeedTracker(job);
    let total = 0;
    stream.on('data', (chunk: Buffer | string) => {
      total += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      trackSpeed(total);
      onTotalBytes(total);
    });
    const onAbort = () => {
      const destroyable = stream as unknown as {destroy?: (err?: Error) => void};
      destroyable.destroy?.(new Error('Aborted'));
      ws.destroy();
    };
    job.abortController.signal.addEventListener('abort', onAbort, {once: true});
    try {
      await streamPipeline(stream, ws);
    } finally {
      job.abortController.signal.removeEventListener('abort', onAbort);
    }
  };

  // Native yt-dlp runner (used automatically whenever yt-dlp is available on desktop/server)
  const parseSizeUnitToBytes = (valueStr: string, unitStr: string): number => {
    const val = Number(valueStr);
    if (!Number.isFinite(val) || val < 0) return 0;
    const u = unitStr.toLowerCase();
    if (u.startsWith('g')) return Math.round(val * 1024 * 1024 * 1024);
    if (u.startsWith('m')) return Math.round(val * 1024 * 1024);
    if (u.startsWith('k')) return Math.round(val * 1024);
    return Math.round(val);
  };

  const runYtDlpDownload = async (
    job: ServerYoutubeJob,
    params: {url: string; mode: 'video' | 'mp3'; itag?: number; mux?: boolean; maxHeight?: number},
  ): Promise<{filePath: string; filename: string; mimeType: string}> => {
    if (!resolvedYtDlpBin) throw new Error('yt-dlp nicht verfügbar');
    job.engine = 'yt-dlp';
    job.phaseLabel = 'Starte yt-dlp High-Speed Engine…';

    // Quick title fetch (strictly -- before URL, shell: false)
    let rawTitle = 'youtube_video';
    try {
      const {stdout} = await execFileAsync(
        resolvedYtDlpBin,
        ['--no-playlist', '--print', 'title', '--', params.url],
        {timeout: 12_000},
      );
      const firstLine = stdout.trim().split('\n')[0]?.trim();
      if (firstLine) rawTitle = firstLine;
    } catch {
      // keep default title if fast title fetch times out
    }

    const outExt = params.mode === 'mp3' ? 'mp3' : 'mp4';
    const baseOut = path.join(OUTPUT_DIR, `${job.jobId}_ytdlp`);
    const targetPath = `${baseOut}.${outExt}`;
    job.tempFiles.push(targetPath);

    const args: string[] = [
      '--newline',
      '--progress',
      '--no-playlist',
      '--no-part',
      '--force-overwrites',
      '--concurrent-fragments',
      '4',
    ];
    if (hasFfmpeg && resolvedFfmpegBin) {
      args.push('--ffmpeg-location', resolvedFfmpegBin);
    }

    if (params.mode === 'mp3') {
      args.push(
        '-x',
        '--audio-format',
        'mp3',
        '--audio-quality',
        '320K',
        '-o',
        `${baseOut}.%(ext)s`,
      );
    } else {
      const capH = params.maxHeight || 1080;
      let fmtSelector = `bestvideo[height<=${capH}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${capH}]+bestaudio/best[height<=${capH}]/best`;
      if (params.itag && Number.isInteger(params.itag)) {
        fmtSelector =
          params.mux !== false
            ? `${params.itag}+bestaudio[ext=m4a]/${params.itag}+bestaudio/${params.itag}/${fmtSelector}`
            : `${params.itag}/${fmtSelector}`;
      }
      args.push('-f', fmtSelector, '--merge-output-format', 'mp4', '-o', `${baseOut}.%(ext)s`);
    }

    args.push('--', params.url);

    await new Promise<void>((resolve, reject) => {
      if (job.abortController.signal.aborted) {
        reject(new Error('Abgebrochen'));
        return;
      }
      const proc = spawn(resolvedYtDlpBin!, args, {shell: false, stdio: ['ignore', 'pipe', 'pipe']});
      job.activeProc = proc;
      let errTail = '';
      let outBuf = '';

      const onAbort = () => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      };
      job.abortController.signal.addEventListener('abort', onAbort, {once: true});

      const parseLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        // Example: [download]  42.3% of ~  52.10MiB at    8.42MiB/s ETA 00:03
        const dlMatch = trimmed.match(
          /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*(\d+(?:\.\d+)?)([KMG]?i?B)(?:\s+at\s+(\d+(?:\.\d+)?)([KMG]?i?B)\/s)?/i,
        );
        if (dlMatch) {
          const pct = Math.min(96, Math.max(2, Math.round(Number(dlMatch[1]) * 0.92)));
          const totalB = parseSizeUnitToBytes(dlMatch[2], dlMatch[3]);
          job.progressPct = Math.max(job.progressPct, pct);
          if (totalB > 0) {
            job.totalBytes = totalB;
            job.downloadedBytes = Math.round((totalB * Number(dlMatch[1])) / 100);
          }
          if (dlMatch[4] && dlMatch[5]) {
            job.speedBps = parseSizeUnitToBytes(dlMatch[4], dlMatch[5]);
          }
          job.status = 'downloading';
          job.phaseLabel = 'Lade Stream via yt-dlp…';
          return;
        }
        if (/\[Merger\]|\[ExtractAudio\]/i.test(trimmed)) {
          job.status = params.mode === 'mp3' ? 'transcoding' : 'muxing';
          job.phaseLabel = params.mode === 'mp3' ? 'Konvertiere zu MP3 (320 kbps)…' : 'FFmpeg Muxing (MP4)…';
          job.progressPct = Math.max(job.progressPct, 94);
        }
      };

      proc.stdout.on('data', (chunk: Buffer) => {
        outBuf += chunk.toString();
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop() || '';
        lines.forEach(parseLine);
      });
      proc.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        errTail = (errTail + text).slice(-2000);
        text.split(/\r?\n/).forEach(parseLine);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        job.activeProc = undefined;
        job.abortController.signal.removeEventListener('abort', onAbort);
        if (job.abortController.signal.aborted) {
          reject(new Error('Download abgebrochen.'));
          return;
        }
        if (code === 0) resolve();
        else reject(new Error(errTail.trim() || `yt-dlp beendet mit Code ${code}`));
      });
    });

    // Locate output file (yt-dlp may write .mp4/.webm/.mkv/.mp3 depending on container)
    let resolvedFile = targetPath;
    if (!fs.existsSync(resolvedFile)) {
      const files = await fsp.readdir(OUTPUT_DIR);
      const found = files.find((f) => f.startsWith(`${job.jobId}_ytdlp.`));
      if (found) {
        resolvedFile = path.join(OUTPUT_DIR, found);
        job.tempFiles.push(resolvedFile);
      }
    }
    if (!fs.existsSync(resolvedFile)) {
      throw new Error('yt-dlp hat keine Ausgabedatei erzeugt.');
    }

    const actualExt = path.extname(resolvedFile).replace('.', '') || outExt;
    return {
      filePath: resolvedFile,
      filename: sanitizeDownloadFilename(rawTitle, actualExt),
      mimeType: actualExt === 'mp3' ? 'audio/mpeg' : actualExt === 'webm' ? 'video/webm' : 'video/mp4',
    };
  };

  // Append YouTube range query directly without re-encoding signed URL query parameters!
  const appendYoutubeRangeParam = (rawUrl: string, start: number, end: number): string => {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}range=${start}-${end}`;
  };

  // Anti-throttle multi-client ranged downloader:
  // - Never mangles signed URLs via URL.searchParams.set()
  // - Uses 3 concurrent 4 MiB chunks (avoids triggering 8-16 connection IP rate limits)
  // - Rotates InnerTube clients (VisionOS / TV / WebEmbedded) when throttling is detected
  // - Never loops infinitely: falls back cleanly to ytdl.download (10 MiB native ranged/SABR) and finishes
  const downloadFormatFast = async (
    job: ServerYoutubeJob,
    info: Awaited<ReturnType<typeof ytdl.getInfo>>,
    format: VideoFormat,
    destPath: string,
    onTotalBytes: (totalBytes: number) => void,
  ): Promise<void> => {
    const totalLength = Number(format.contentLength || 0);
    job.engine = format.url ? `Stream (${format.client || 'auto'})` : 'SABR (native)';

    // SABR or unknown content length: delegate directly to ytdl-core's native 10 MiB ranged/SABR reader
    if (!format.url || !Number.isFinite(totalLength) || totalLength <= 0) {
      await downloadTrackedStream(
        job,
        ytdl.download(info, {
          format,
          signal: job.abortController.signal,
          chunkSize: 10 * 1024 * 1024,
          highWaterMark: 4 * 1024 * 1024,
        }),
        destPath,
        onTotalBytes,
      );
      return;
    }

    // Small files (< 6 MiB, e.g. audio tracks) download fastest in 1-2 clean 4 MiB ranges
    const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB ranges stay well inside YouTube's unthrottled burst window
    const chunks: Array<{start: number; end: number}> = [];
    for (let pos = 0; pos < totalLength; pos += CHUNK_SIZE) {
      chunks.push({start: pos, end: Math.min(pos + CHUNK_SIZE - 1, totalLength - 1)});
    }

    const concurrency = Math.min(3, chunks.length);
    let nextIdx = 0;
    let totalWritten = 0;
    let activeUrl = format.url;
    let activeClient = format.client;
    let activeInfo = info;
    let activeFormat = format;
    let clientRotationIdx = 0;
    let throttleStrikes = 0;
    let refreshLock: Promise<boolean> | null = null;
    let fallbackNeeded = false;

    const trackSpeed = createSpeedTracker(job);
    const alternateClients: Array<{label: string; instance: Ytdl}> = [
      {label: 'visionos', instance: ytdlVision},
      {label: 'tv', instance: ytdlTv},
      {label: 'web_embedded', instance: ytdlEmbedded},
    ].filter((c) => c.label !== activeClient);

    const rotateClientUrl = async (): Promise<boolean> => {
      if (refreshLock) return refreshLock;
      refreshLock = (async () => {
        while (clientRotationIdx < alternateClients.length) {
          const candidate = alternateClients[clientRotationIdx++];
          try {
            job.phaseLabel = `Wechsle Stream-Client (${candidate.label})…`;
            const freshInfo = await candidate.instance.getInfo(info.videoDetails.url, {
              signal: job.abortController.signal,
            });
            const match = freshInfo.formats.find(
              (f: VideoFormat) => f.itag === format.itag && Boolean(f.url),
            );
            if (match?.url) {
              activeInfo = freshInfo;
              activeFormat = match;
              activeUrl = match.url;
              activeClient = match.client;
              job.engine = `Stream (${activeClient || candidate.label})`;
              return true;
            }
          } catch {
            // try next client
          }
        }
        return false;
      })();
      try {
        return await refreshLock;
      } finally {
        refreshLock = null;
      }
    };

    const fastAc = new AbortController();
    const fh = await fsp.open(destPath, 'w');
    let workers: Array<Promise<void>> = [];
    try {
      const downloadSingleRange = async (chunkStart: number, chunkEnd: number) => {
        let curPos = chunkStart;
        let attempts = 0;
        let chunkThrottleResets = 0;

        while (curPos <= chunkEnd) {
          if (job.abortController.signal.aborted) throw new Error('Abgebrochen');
          if (fallbackNeeded || fastAc.signal.aborted) throw new Error('FALLBACK_STREAM');

          const chunkAc = new AbortController();
          const combinedSignal = AbortSignal.any([
            job.abortController.signal,
            fastAc.signal,
            chunkAc.signal,
          ]);

          const rangedUrl = appendYoutubeRangeParam(activeUrl, curPos, chunkEnd);
          let lastByteAt = Date.now();
          let reqBytes = 0;
          const reqStartedAt = Date.now();
          let abortedReason = '';

          // Watchdog: detect hard stall (>10s zero bytes) or severe CDN throttle (<100 KB/s after 5s),
          // but ONLY abort for throttle up to 2 times per chunk so downloads NEVER loop infinitely!
          const watchdog = setInterval(() => {
            const now = Date.now();
            if (now - lastByteAt > 10_000) {
              abortedReason = 'STALL_TIMEOUT';
              chunkAc.abort(new Error('STALL_TIMEOUT'));
              return;
            }
            const elapsedSec = (now - reqStartedAt) / 1000;
            if (chunkThrottleResets < 2 && elapsedSec > 5.0 && reqBytes / elapsedSec < 100_000) {
              abortedReason = 'THROTTLE_DETECTED';
              chunkAc.abort(new Error('THROTTLE_DETECTED'));
            }
          }, 1000);

          try {
            const ua = CLIENT_USER_AGENTS[activeClient] || CLIENT_USER_AGENTS.visionos;
            const resp = await fetch(rangedUrl, {
              headers: {
                'User-Agent': ua,
                Accept: '*/*',
              },
              signal: combinedSignal,
            });

            if (resp.status === 403 || resp.status === 410 || resp.status === 429) {
              await resp.body?.cancel().catch(() => undefined);
              const rotated = await rotateClientUrl();
              attempts += 1;
              if (!rotated && attempts >= 3) {
                fallbackNeeded = true;
                throw new Error('FALLBACK_STREAM');
              }
              await new Promise((r) => setTimeout(r, 350 * attempts));
              continue;
            }

            if (!resp.ok || !resp.body) {
              await resp.body?.cancel().catch(() => undefined);
              throw new Error(`HTTP ${resp.status}`);
            }

            const reader = resp.body.getReader();
            try {
              while (curPos <= chunkEnd) {
                const {done, value} = await reader.read();
                if (done) break;
                if (!value || value.length === 0) continue;

                lastByteAt = Date.now();
                const remaining = chunkEnd - curPos + 1;
                const slice = value.length > remaining ? value.subarray(0, remaining) : value;
                if (slice.length > 0) {
                  await fh.write(
                    Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength),
                    0,
                    slice.length,
                    curPos,
                  );
                  curPos += slice.length;
                  reqBytes += slice.length;
                  totalWritten += slice.length;
                  trackSpeed(totalWritten);
                  onTotalBytes(totalWritten);
                }
              }
            } finally {
              await reader.cancel().catch(() => undefined);
            }

            if (reqBytes > 0) attempts = 0;
          } catch (err) {
            if (job.abortController.signal.aborted) throw err;
            if (err instanceof Error && err.message === 'FALLBACK_STREAM') throw err;

            if (abortedReason === 'THROTTLE_DETECTED') {
              chunkThrottleResets += 1;
              throttleStrikes += 1;
              if (throttleStrikes === 1 || throttleStrikes === 3) {
                await rotateClientUrl();
              }
              // After switching clients, continue seamlessly from curPos without resetting budget endlessly
              continue;
            }

            attempts += 1;
            if (attempts >= 4) {
              fallbackNeeded = true;
              throw new Error('FALLBACK_STREAM');
            }
            await new Promise((r) => setTimeout(r, 250 * attempts));
          } finally {
            clearInterval(watchdog);
          }
        }
      };

      workers = Array.from({length: concurrency}, async () => {
        while (!fallbackNeeded && !job.abortController.signal.aborted) {
          const idx = nextIdx++;
          if (idx >= chunks.length) break;
          const c = chunks[idx];
          await downloadSingleRange(c.start, c.end);
        }
      });
      await Promise.all(workers);
    } catch (err) {
      fastAc.abort();
      await Promise.allSettled(workers);
      await fh.close().catch(() => undefined);
      if (job.abortController.signal.aborted) throw err;
      // Clean fallback to ytdl.download with 10 MiB native ranged/SABR stream
      job.engine = 'Fallback (10 MiB)';
      await safeUnlink(destPath);
      onTotalBytes(0);
      await downloadTrackedStream(
        job,
        ytdl.download(activeInfo, {
          format: activeFormat,
          signal: job.abortController.signal,
          chunkSize: 10 * 1024 * 1024,
          highWaterMark: 4 * 1024 * 1024,
        }),
        destPath,
        onTotalBytes,
      );
      return;
    }

    await fh.close();
  };

  async function executeYoutubeJob(
    job: ServerYoutubeJob,
    params: {url: string; mode: 'video' | 'mp3'; itag?: number; mux?: boolean; maxHeight?: number},
  ) {
    try {
      job.status = 'downloading';
      job.progressPct = 2;

      // Priority 1: Use yt-dlp automatically if installed on host/desktop (bypasses CDN throttling reliably)
      if (resolvedYtDlpBin) {
        try {
          const res = await runYtDlpDownload(job, params);
          if (job.abortController.signal.aborted) return;
          const stat = await fsp.stat(res.filePath);
          job.filename = res.filename;
          job.filePath = res.filePath;
          job.mimeType = res.mimeType;
          job.totalBytes = stat.size;
          job.downloadedBytes = stat.size;
          job.progressPct = 100;
          job.speedBps = undefined;
          job.phaseLabel = 'Bereit zum Speichern';
          job.status = 'ready';
          return;
        } catch (ytDlpErr) {
          if (job.abortController.signal.aborted) return;
          console.warn('[youtube] yt-dlp failed, falling back to built-in engine:', ytDlpErr);
          job.phaseLabel = 'Wechsle auf integrierte Engine…';
          job.progressPct = 3;
        }
      }

      job.phaseLabel = 'Lese Video-Metadaten…';

      const info = await ytdl.getInfo(params.url, {signal: job.abortController.signal});
      if (job.abortController.signal.aborted) return;

      const durationSec = Number(info.videoDetails.lengthSeconds || 0);
      const baseTitle = info.videoDetails.title || 'youtube_video';

      if (params.mode === 'mp3') {
        const audioCandidates = info.formats
          .filter((f: VideoFormat) => !f.hasVideo && f.hasAudio && !f.isDrm && !f.isOtf && !f.isHLS)
          .sort((a: VideoFormat, b: VideoFormat) => (b.audioBitrate || 0) - (a.audioBitrate || 0));
        const bestAudio = audioCandidates[0];
        if (!bestAudio) throw new Error('Kein Audio-Stream gefunden.');

        const tempAudio = path.join(OUTPUT_DIR, `${job.jobId}_src.${bestAudio.container || 'm4a'}`);
        const tempOut = path.join(OUTPUT_DIR, `${job.jobId}.mp3`);
        job.tempFiles.push(tempAudio, tempOut);

        const totalA = Number(bestAudio.contentLength || 0);
        job.totalBytes = totalA;
        job.phaseLabel = 'Lade Audio-Stream…';

        await downloadFormatFast(job, info, bestAudio, tempAudio, (loadedA) => {
          job.downloadedBytes = loadedA;
          if (totalA > 0) {
            job.progressPct = Math.min(65, Math.max(4, Math.round((loadedA / totalA) * 65)));
          } else {
            job.progressPct = Math.min(60, Math.round(4 + (loadedA / (1024 * 1024)) * 6));
          }
        });

        if (job.abortController.signal.aborted) return;
        job.status = 'transcoding';
        job.speedBps = undefined;
        job.phaseLabel = 'Konvertiere zu MP3 (320 kbps)…';
        job.progressPct = 66;

        await runFfmpegWithProgress(
          job,
          ['-y', '-i', tempAudio, '-vn', '-c:a', 'libmp3lame', '-b:a', '320k', tempOut],
          durationSec,
          66,
          99,
        );

        await safeUnlink(tempAudio);
        const stat = await fsp.stat(tempOut);
        job.filename = sanitizeDownloadFilename(baseTitle, 'mp3');
        job.filePath = tempOut;
        job.mimeType = 'audio/mpeg';
        job.totalBytes = stat.size;
        job.downloadedBytes = stat.size;
        job.progressPct = 100;
        job.phaseLabel = 'Bereit zum Speichern';
        job.status = 'ready';
        return;
      }

      // Video mode (single itag OR maxHeight preset for playlists/quick download)
      const usable = info.formats.filter((f: VideoFormat) => !f.isDrm && !f.isOtf && !f.isHLS);
      let chosenFormat = params.itag
        ? usable.find((f: VideoFormat) => f.itag === params.itag)
        : undefined;

      if (!chosenFormat) {
        const capH = params.maxHeight || 1080;
        const nativeMatch = usable
          .filter((f: VideoFormat) => f.hasVideo && f.hasAudio && (f.height || 0) <= capH)
          .sort((a: VideoFormat, b: VideoFormat) => (b.height || 0) - (a.height || 0) || (b.fps || 0) - (a.fps || 0))[0];

        const adaptiveMatch = usable
          .filter((f: VideoFormat) => f.hasVideo && !f.hasAudio && (f.height || 0) <= capH)
          .sort((a: VideoFormat, b: VideoFormat) => {
            const hDiff = (b.height || 0) - (a.height || 0);
            if (hDiff !== 0) return hDiff;
            const fpsDiff = (b.fps || 0) - (a.fps || 0);
            if (fpsDiff !== 0) return fpsDiff;
            return (b.container === 'mp4' ? 1 : 0) - (a.container === 'mp4' ? 1 : 0);
          })[0];

        if (hasFfmpeg && adaptiveMatch && (!nativeMatch || (adaptiveMatch.height || 0) > (nativeMatch.height || 0))) {
          chosenFormat = adaptiveMatch;
        } else {
          chosenFormat =
            nativeMatch ||
            adaptiveMatch ||
            chooseFormat(usable, {quality: Quality.Highest, filter: {hasAudio: true, hasVideo: true}});
        }
      }

      if (!chosenFormat) throw new Error('Kein passendes Video-Format verfügbar.');

      const shouldMuxAudio =
        chosenFormat.hasVideo && !chosenFormat.hasAudio && (params.mux !== false || !params.itag);

      if (shouldMuxAudio && !hasFfmpeg) {
        throw new Error('FFmpeg wird benötigt, um Video und Audio beim Download zusammenzuführen.');
      }

      if (shouldMuxAudio && hasFfmpeg) {
        const rawAudioPool = usable.filter((f: VideoFormat) => !f.hasVideo && f.hasAudio);
        const fallbackAudioPool =
          rawAudioPool.length > 0
            ? rawAudioPool
            : info.formats.filter((f: VideoFormat) => !f.hasVideo && f.hasAudio && !f.isDrm && Boolean(f.url));
        const audioCandidates = fallbackAudioPool.sort((a: VideoFormat, b: VideoFormat) => {
          const aMp4 = a.container === 'mp4' ? 1 : 0;
          const bMp4 = b.container === 'mp4' ? 1 : 0;
          if (aMp4 !== bMp4 && Math.abs((b.audioBitrate || 0) - (a.audioBitrate || 0)) < 32) {
            return bMp4 - aMp4;
          }
          return (b.audioBitrate || 0) - (a.audioBitrate || 0);
        });
        const audioFormat = audioCandidates[0];
        if (!audioFormat) throw new Error('Kein passender Audio-Stream zum Muxen gefunden.');

        const tempVideo = path.join(OUTPUT_DIR, `${job.jobId}_v.${chosenFormat.container || 'mp4'}`);
        const tempAudio = path.join(OUTPUT_DIR, `${job.jobId}_a.${audioFormat.container || 'm4a'}`);
        const tempOut = path.join(OUTPUT_DIR, `${job.jobId}_muxed.mp4`);
        job.tempFiles.push(tempVideo, tempAudio, tempOut);

        const vTotal = Number(chosenFormat.contentLength || 0);
        const aTotal = Number(audioFormat.contentLength || 0);
        job.totalBytes = vTotal > 0 ? vTotal + aTotal : 0;

        let vLoaded = 0;
        let aLoaded = 0;
        const updateDlPct = () => {
          const sum = vLoaded + aLoaded;
          job.downloadedBytes = sum;
          if (job.totalBytes > 0) {
            job.progressPct = Math.min(75, Math.max(4, Math.round((sum / job.totalBytes) * 75)));
          } else {
            job.progressPct = Math.min(70, Math.round(4 + (sum / (1024 * 1024)) * 3));
          }
        };

        // Sequential Audio then Video prevents doubling concurrent CDN connections per IP
        job.phaseLabel = 'Lade Audio-Spur…';
        await downloadFormatFast(job, info, audioFormat, tempAudio, (totalA) => {
          aLoaded = totalA;
          updateDlPct();
        });

        if (job.abortController.signal.aborted) return;

        job.phaseLabel = `Lade ${chosenFormat.qualityLabel || `${chosenFormat.height || ''}p`} Video…`;
        await downloadFormatFast(job, info, chosenFormat, tempVideo, (totalV) => {
          vLoaded = totalV;
          updateDlPct();
        });

        if (job.abortController.signal.aborted) return;

        job.status = 'muxing';
        job.speedBps = undefined;
        job.phaseLabel = 'FFmpeg Audio-Muxing (MP4)…';
        job.progressPct = 76;

        const aArgs =
          audioFormat.container === 'mp4'
            ? ['-c:a', 'copy']
            : ['-c:a', 'aac', '-b:a', '192k'];

        if (chosenFormat.container === 'mp4') {
          await runFfmpegWithProgress(
            job,
            ['-y', '-i', tempVideo, '-i', tempAudio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', ...aArgs, '-movflags', '+faststart', tempOut],
            Math.max(1, durationSec),
            76,
            99,
          );
        } else {
          const ytPlan = buildVideoEncoderPlan('h264', 20, 'auto', cachedGpuInfo, 'veryfast');
          job.phaseLabel = `FFmpeg Transcode (${ytPlan.primaryLabel})…`;
          await runFfmpegWithGpuFallback({
            ffmpegBin: resolvedFfmpegBin,
            buildArgs: (encArgs) => [
              '-y', '-i', tempVideo, '-i', tempAudio,
              '-map', '0:v:0', '-map', '1:a:0',
              ...encArgs, ...aArgs, '-movflags', '+faststart', tempOut,
            ],
            plan: ytPlan,
            outputPath: tempOut,
            durationSec: Math.max(1, durationSec),
            onProgress: (p) => {
              job.progressPct = Math.min(99, 76 + Math.round((p.progressPct / 100) * 23));
            },
            onFallbackToCpu: (cpuLabel) => {
              job.phaseLabel = `FFmpeg Transcode (${cpuLabel})…`;
            },
            signal: job.abortController.signal,
          });
        }

        await Promise.all([safeUnlink(tempVideo), safeUnlink(tempAudio)]);
        const stat = await fsp.stat(tempOut);
        job.filename = sanitizeDownloadFilename(baseTitle, 'mp4');
        job.filePath = tempOut;
        job.mimeType = 'video/mp4';
        job.totalBytes = stat.size;
        job.downloadedBytes = stat.size;
        job.progressPct = 100;
        job.phaseLabel = 'Bereit zum Speichern';
        job.status = 'ready';
        return;
      }

      // Single stream fallback (progressive or audio-only)
      const ext = chosenFormat.container || 'mp4';
      const tempOut = path.join(OUTPUT_DIR, `${job.jobId}_single.${ext}`);
      job.tempFiles.push(tempOut);
      const total = Number(chosenFormat.contentLength || 0);
      job.totalBytes = total;
      job.phaseLabel = `Lade Stream (${chosenFormat.qualityLabel || ext.toUpperCase()})…`;

      await downloadFormatFast(job, info, chosenFormat, tempOut, (loaded) => {
        job.downloadedBytes = loaded;
        if (total > 0) {
          job.progressPct = Math.min(99, Math.max(4, Math.round((loaded / total) * 99)));
        } else {
          job.progressPct = Math.min(95, Math.round(4 + (loaded / (1024 * 1024)) * 3));
        }
      });

      if (job.abortController.signal.aborted) return;
      const stat = await fsp.stat(tempOut);
      job.filename = sanitizeDownloadFilename(baseTitle, ext);
      job.filePath = tempOut;
      job.mimeType = ext === 'webm' ? 'video/webm' : ext === 'mp4' ? 'video/mp4' : 'application/octet-stream';
      job.totalBytes = stat.size;
      job.downloadedBytes = stat.size;
      job.progressPct = 100;
      job.speedBps = undefined;
      job.phaseLabel = 'Bereit zum Speichern';
      job.status = 'ready';
    } catch (err) {
      await cleanupYoutubeJobFiles(job);
      if (job.abortController.signal.aborted || job.status === 'cancelled') {
        job.status = 'cancelled';
        job.phaseLabel = 'Abgebrochen';
        return;
      }
      job.status = 'error';
      job.error = err instanceof Error ? err.message : 'Download fehlgeschlagen.';
      job.phaseLabel = 'Fehler';
    }
  }

  // Periodic cleanup for uncollected YouTube jobs (> 15 min)
  setInterval(async () => {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [id, job] of youtubeJobs.entries()) {
      if (job.createdAt < cutoff && job.status !== 'downloading' && job.status !== 'muxing' && job.status !== 'transcoding') {
        await cleanupYoutubeJobFiles(job);
        youtubeJobs.delete(id);
      }
    }
  }, 60 * 1000).unref();

  app.post('/api/youtube/jobs', async (req: Request, res: Response) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const mode = req.body?.mode === 'mp3' ? 'mp3' : 'video';
    const itag = typeof req.body?.itag === 'number' ? req.body.itag : undefined;
    const mux = typeof req.body?.mux === 'boolean' ? req.body.mux : undefined;
    const maxHeight = typeof req.body?.maxHeight === 'number' ? req.body.maxHeight : undefined;

    if (!isAllowedYoutubeUrl(url)) {
      res.status(400).json({error: 'Ungültige YouTube-Video-URL.'});
      return;
    }

    const jobId = crypto.randomUUID();
    const job: ServerYoutubeJob = {
      jobId,
      status: 'downloading',
      phaseLabel: 'Starte Download…',
      progressPct: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      tempFiles: [],
      abortController: new AbortController(),
      createdAt: Date.now(),
    };
    youtubeJobs.set(jobId, job);

    void executeYoutubeJob(job, {url, mode, itag, mux, maxHeight});

    res.status(202).json({
      jobId: job.jobId,
      status: job.status,
      phaseLabel: job.phaseLabel,
      progressPct: job.progressPct,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBps: job.speedBps,
      engine: job.engine,
    });
  });

  app.get('/api/youtube/jobs/:jobId', (req: Request, res: Response) => {
    const job = youtubeJobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({error: 'Download-Job nicht gefunden.'});
      return;
    }
    res.json({
      jobId: job.jobId,
      status: job.status,
      phaseLabel: job.phaseLabel,
      progressPct: job.progressPct,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBps: job.speedBps,
      engine: job.engine,
      filename: job.filename,
      error: job.error,
    });
  });

  app.get('/api/youtube/jobs/:jobId/file', async (req: Request, res: Response) => {
    const job = youtubeJobs.get(req.params.jobId);
    if (!job || job.status !== 'ready' || !job.filePath) {
      res.status(404).json({error: 'Datei noch nicht bereit oder bereits entfernt.'});
      return;
    }

    const filePath = job.filePath;
    const filename = job.filename || 'youtube_video.mp4';
    const stat = await fsp.stat(filePath).catch(() => null);
    if (!stat) {
      res.status(404).json({error: 'Temporäre Datei nicht mehr vorhanden.'});
      return;
    }

    res.setHeader('Content-Type', job.mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.sendFile(filePath, async () => {
      job.status = 'done';
      await cleanupYoutubeJobFiles(job);
      youtubeJobs.delete(job.jobId);
    });
  });

  app.delete('/api/youtube/jobs/:jobId', async (req: Request, res: Response) => {
    const job = youtubeJobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({error: 'Job nicht gefunden.'});
      return;
    }
    job.status = 'cancelled';
    job.phaseLabel = 'Abgebrochen';
    job.abortController.abort();
    if (job.activeProc) {
      try {
        job.activeProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    await cleanupYoutubeJobFiles(job);
    youtubeJobs.delete(job.jobId);
    res.json({ok: true});
  });

  // 6. Video Upscaler (Anime4K-inspired multi-stage filter pipeline + HQx + CAS + GPU Acceleration)
  app.post('/api/video/upscale', optionalUploadSingle('file'), async (req: Request, res: Response) => {
    let file: ResolvedInputFile | null = null;
    try {
      file = resolveSingleInput(req);
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Ungültige Videodatei.'});
      return;
    }
    if (!file) {
      res.status(400).json({error: 'Kein Video hochgeladen.'});
      return;
    }

    const parsed = upscaleSchema.safeParse(req.body);
    if (!parsed.success) {
      await file.cleanup();
      res.status(400).json({error: 'Ungültige Upscale-Einstellungen.'});
      return;
    }

    const opts = parsed.data;
    const speedProfile = opts.speedProfile || 'fast';
    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.mp4`);
    const outName = sanitizeDownloadFilename(
      `${path.basename(file.originalname, path.extname(file.originalname))}_${opts.mode}_${opts.scale}`,
      'mp4',
    );

    const meta = await probeMediaMetadataQuick(resolvedFfprobeBin, file.path);
    const inW = meta.width;
    const inH = meta.height;
    const inPixels = inW > 0 && inH > 0 ? inW * inH : 1_000_000;

    let targetW = 0;
    let targetH = 0;
    if (inW > 0 && inH > 0) {
      if (opts.scale === '2x') {
        targetW = Math.max(2, Math.round((inW * 2) / 2) * 2);
        targetH = Math.max(2, Math.round((inH * 2) / 2) * 2);
      } else if (opts.scale === '1080p') {
        targetH = 1080;
        targetW = Math.max(2, Math.round(((inW * 1080) / inH) / 2) * 2);
      } else {
        targetH = 2160;
        targetW = Math.max(2, Math.round(((inW * 2160) / inH) / 2) * 2);
      }
    }

    const scaleExpr =
      targetW > 0 && targetH > 0
        ? `${targetW}:${targetH}`
        : opts.scale === '2x'
          ? 'trunc(iw*2/2)*2:trunc(ih*2/2)*2'
          : opts.scale === '1080p'
            ? '-2:1080'
            : '-2:2160';

    const exactGpuDims =
      targetW > 0 && targetH > 0
        ? `w=${targetW}:h=${targetH}`
        : opts.scale === '2x'
          ? "w='trunc(iw*2/2)*2':h='trunc(ih*2/2)*2'"
          : opts.scale === '1080p'
            ? 'w=-2:h=1080'
            : 'w=-2:h=2160';

    const casStrength = Math.min(1, Math.max(0.05, opts.sharpness * 0.68)).toFixed(2);
    const filterThreads = String(Math.max(2, Math.min(8, os.cpus().length || 4)));
    const hasZscale = Boolean(cachedGpuInfo.gpuFilters?.zscale);
    const audioArgs =
      meta.audioCodec === 'aac' || meta.audioCodec === 'mp3'
        ? ['-c:a', 'copy']
        : ['-c:a', 'aac', '-b:a', '192k'];

    const buildUpscaleFilterChain = (
      gpuScaleMode: 'cuda' | 'opencl' | 'cpu',
    ): {preInputArgs: string[]; filters: string[]; usesHwFrames: boolean} => {
      const filters: string[] = [];

      if (speedProfile === 'quality') {
        if (opts.denoise > 0.05) {
          const thresh = (
            opts.mode === 'anime4k_b' ? 0.02 + opts.denoise * 0.06 : 0.015 + opts.denoise * 0.04
          ).toFixed(3);
          filters.push(`atadenoise=0a=${thresh}:0b=${thresh}`);
        }
        if (opts.mode === 'pixel_hqx') {
          filters.push('hqx=2');
          if (opts.scale !== '2x') filters.push(`scale=${scaleExpr}:flags=neighbor`);
        } else if (opts.mode === 'anime4k_b') {
          filters.push(`scale=${scaleExpr}:flags=spline+accurate_rnd`);
        } else {
          filters.push(`scale=${scaleExpr}:flags=lanczos+accurate_rnd`);
        }
        if (opts.mode === 'anime4k_a') {
          filters.push(`cas=strength=${casStrength}`);
          if (opts.lineWeight > 0.05) {
            filters.push(`unsharp=5:5:${(0.3 + opts.lineWeight * 1.1).toFixed(2)}:3:3:0.2`);
          }
          filters.push('eq=contrast=1.03:saturation=1.04');
        } else if (opts.mode === 'anime4k_b') {
          filters.push(`cas=strength=${casStrength}`);
          filters.push(`unsharp=3:3:${(0.25 + opts.sharpness * 0.5).toFixed(2)}:3:3:0.15`);
        } else if (opts.mode === 'anime4k_c') {
          filters.push(`cas=strength=${Math.min(1, Number(casStrength) + 0.15).toFixed(2)}`);
          filters.push(`unsharp=3:3:${(0.6 + opts.lineWeight * 1.3).toFixed(2)}:3:3:0.4`);
          filters.push('eq=contrast=1.05:saturation=1.06');
        } else if (opts.mode === 'realesrgan_crisp') {
          filters.push(`cas=strength=${casStrength}`);
          filters.push(`unsharp=5:5:${(0.35 + opts.sharpness * 0.6).toFixed(2)}:5:5:0.1`);
        }
        return {preInputArgs: [], filters, usesHwFrames: false};
      }

      if (speedProfile === 'fast') {
        if (opts.mode === 'pixel_hqx') {
          filters.push('hqx=2');
          if (opts.scale !== '2x') filters.push(`scale=${scaleExpr}:flags=neighbor`);
          return {preInputArgs: [], filters, usesHwFrames: false};
        }

        // Spatial-only light denoise ONLY when explicitly dialed high (>= 0.55)
        if (opts.denoise >= 0.55) {
          const lumaS = (opts.denoise * 1.8).toFixed(2);
          const chromaS = (opts.denoise * 1.2).toFixed(2);
          filters.push(`hqdn3d=${lumaS}:${chromaS}:0:0`);
        }

        // GPU CUDA VRAM path: zero CPU scaling or post-scale CPU filters
        if (gpuScaleMode === 'cuda') {
          filters.push(`format=nv12,hwupload_cuda,scale_cuda=${exactGpuDims}:interp_algo=lanczos`);
          return {preInputArgs: [], filters, usesHwFrames: true};
        }

        // GPU OpenCL path (AMD / Intel / non-CUDA NVENC builds)
        if (gpuScaleMode === 'opencl' && targetW > 0 && targetH > 0) {
          const openclParts = [`format=nv12,hwupload,scale_opencl=${exactGpuDims}`];
          if (opts.sharpness >= 0.35 && cachedGpuInfo.gpuFilters?.openclUnsharp) {
            const amt = Math.min(1.2, 0.25 + opts.sharpness * 0.55).toFixed(2);
            openclParts.push(`unsharp_opencl=lx=3:ly=3:la=${amt}`);
          }
          openclParts.push('hwdownload,format=nv12');
          return {
            preInputArgs: ['-init_hw_device', 'opencl=ocl', '-filter_hw_device', 'ocl'],
            filters: openclParts,
            usesHwFrames: false,
          };
        }

        // Fast multi-threaded CPU scaling feeding GPU NVENC/AMF/QSV
        if (inPixels <= 1_000_000 && opts.sharpness >= 0.25) {
          filters.push(`cas=strength=${casStrength}`);
        }
        if (hasZscale) {
          filters.push(`zscale=${scaleExpr}:filter=${inPixels <= 1_000_000 ? 'bicubic' : 'lanczos'}`);
        } else {
          filters.push(`scale=${scaleExpr}:flags=fast_bilinear`);
        }
        return {preInputArgs: [], filters, usesHwFrames: false};
      }

      // Balanced profile: pre-scale denoise + crispness + Lanczos / CUDA
      if (opts.denoise > 0.1) {
        const lumaS = (opts.denoise * (opts.mode === 'anime4k_b' ? 3.2 : 2.1)).toFixed(2);
        const chromaS = (opts.denoise * (opts.mode === 'anime4k_b' ? 2.4 : 1.5)).toFixed(2);
        const tempS = (opts.denoise * (opts.mode === 'anime4k_b' ? 4.0 : 2.6)).toFixed(2);
        filters.push(`hqdn3d=${lumaS}:${chromaS}:${tempS}:${chromaS}`);
      }
      if (opts.mode === 'anime4k_a') {
        filters.push('eq=contrast=1.03:saturation=1.04');
        if (opts.lineWeight > 0.08) {
          filters.push(`unsharp=3:3:${(0.25 + opts.lineWeight * 0.85).toFixed(2)}:3:3:0.15`);
        }
      } else if (opts.mode === 'anime4k_c') {
        filters.push('eq=contrast=1.05:saturation=1.06');
        filters.push(`unsharp=3:3:${(0.45 + opts.lineWeight * 1.05).toFixed(2)}:3:3:0.25`);
      } else if (opts.mode === 'realesrgan_crisp' && opts.sharpness > 0.15) {
        filters.push(`unsharp=3:3:${(0.25 + opts.sharpness * 0.45).toFixed(2)}:3:3:0.1`);
      }

      if (gpuScaleMode === 'cuda') {
        const cudaCas = Math.min(1, Number(casStrength) + (opts.mode === 'anime4k_c' ? 0.12 : 0)).toFixed(2);
        if (opts.sharpness > 0.05) filters.push(`cas=strength=${cudaCas}`);
        filters.push(`format=nv12,hwupload_cuda,scale_cuda=${exactGpuDims}:interp_algo=lanczos`);
        return {preInputArgs: [], filters, usesHwFrames: true};
      }

      if (opts.mode === 'pixel_hqx') {
        filters.push('hqx=2');
        if (opts.scale !== '2x') filters.push(`scale=${scaleExpr}:flags=neighbor`);
      } else if (hasZscale) {
        filters.push(`zscale=${scaleExpr}:filter=${opts.mode === 'anime4k_b' ? 'spline36' : 'lanczos'}`);
      } else if (opts.mode === 'anime4k_b') {
        filters.push(`scale=${scaleExpr}:flags=spline`);
      } else {
        filters.push(`scale=${scaleExpr}:flags=lanczos`);
      }

      if (opts.mode !== 'pixel_hqx') {
        const postCas =
          opts.mode === 'anime4k_c'
            ? Math.min(1, Number(casStrength) + 0.15).toFixed(2)
            : casStrength;
        filters.push(`cas=strength=${postCas}`);
      }

      return {preInputArgs: [], filters, usesHwFrames: false};
    };

    const encoderPlan = buildVideoEncoderPlan(
      opts.codec,
      opts.crf,
      opts.gpuPreference,
      cachedGpuInfo,
      speedProfile === 'fast' ? 'veryfast' : 'fast',
      speedProfile === 'fast' ? 'fast' : 'balanced',
    );
    const canUseCudaScale =
      Boolean(cachedGpuInfo.gpuFilters?.cudaScale) &&
      encoderPlan.isHardware &&
      encoderPlan.primaryLabel.includes('NVENC') &&
      speedProfile !== 'quality' &&
      opts.mode !== 'pixel_hqx';
    const canUseOpenclScale =
      !canUseCudaScale &&
      Boolean(cachedGpuInfo.gpuFilters?.openclScale) &&
      encoderPlan.isHardware &&
      speedProfile === 'fast' &&
      opts.mode !== 'pixel_hqx' &&
      targetW > 0 &&
      targetH > 0;

    const buildUpscaleArgs = (encArgs: string[], isHardwarePass: boolean): string[] => {
      const gpuMode: 'cuda' | 'opencl' | 'cpu' =
        isHardwarePass && canUseCudaScale
          ? 'cuda'
          : isHardwarePass && canUseOpenclScale
            ? 'opencl'
            : 'cpu';

      const {preInputArgs, filters, usesHwFrames} = buildUpscaleFilterChain(gpuMode);
      const effectiveEncArgs = usesHwFrames
        ? encArgs.filter((arg, idx, arr) => arg !== '-pix_fmt' && arr[idx - 1] !== '-pix_fmt')
        : encArgs;

      return [
        '-y',
        ...preInputArgs,
        '-threads', '0',
        '-filter_threads', filterThreads,
        '-i', file!.path,
        '-vf', filters.join(','),
        ...effectiveEncArgs,
        ...audioArgs,
        '-movflags', '+faststart',
        outputPath,
      ];
    };

    if (wantsAsyncJob(req)) {
      const job = renderJobs.createJob(`Rendere Upscale (${encoderPlan.primaryLabel})…`);
      job.status = 'running';
      job.encoderUsed = encoderPlan.primaryLabel;
      res.status(202).json(renderJobs.toPublicProgress(job));

      void (async () => {
        try {
          const {encoderUsed} = await runFfmpegWithGpuFallback({
            ffmpegBin: resolvedFfmpegBin,
            buildArgs: buildUpscaleArgs,
            plan: encoderPlan,
            outputPath,
            durationSec: meta.durationSec,
            onProgress: (p) => {
              job.progressPct = p.progressPct;
              job.fps = p.fps;
              job.speed = p.speed;
              job.etaSec = p.etaSec;
              job.elapsedSec = p.elapsedSec;
              job.totalDurationSec = p.totalDurationSec;
            },
            onFallbackToCpu: (cpuLabel) => {
              job.encoderUsed = `${cpuLabel} (Fallback)`;
              job.phaseLabel = `GPU-Fallback aktiv (${cpuLabel})…`;
            },
            signal: job.abortController.signal,
          });
          const stat = await fsp.stat(outputPath);
          job.outputPath = outputPath;
          job.filename = outName;
          job.outputSizeBytes = stat.size;
          job.contentType = 'video/mp4';
          job.encoderUsed = encoderUsed;
          job.progressPct = 100;
          job.phaseLabel = 'Fertig';
          job.status = 'done';
          job.finishedAt = Date.now();
        } catch (err) {
          await safeUnlink(outputPath);
          if (job.status !== 'cancelled') {
            job.status = 'error';
            job.error = err instanceof Error ? err.message : 'Video-Upscaling fehlgeschlagen.';
            job.finishedAt = Date.now();
          }
        } finally {
          await file!.cleanup();
        }
      })();
      return;
    }

    try {
      const {encoderUsed} = await runFfmpegWithGpuFallback({
        ffmpegBin: resolvedFfmpegBin,
        buildArgs: buildUpscaleArgs,
        plan: encoderPlan,
        outputPath,
        durationSec: meta.durationSec,
      });
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('X-Video-Encoder', encoderUsed);
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await file!.cleanup();
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await file.cleanup();
      await safeUnlink(outputPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Video-Upscaling fehlgeschlagen.'});
    }
  });

  // 7. Video Schnittstudio Renderer (Multi-clip cutting, transitions, aspect ratio, filter, ASS subtitles, GPU encoding)
  app.post('/api/video/edit', optionalUploadArray('files', 40), async (req: Request, res: Response) => {
    let uploadedFiles: ResolvedInputFile[] = [];
    try {
      uploadedFiles = resolveMultipleInputs(req);
    } catch (err) {
      res.status(400).json({error: err instanceof Error ? err.message : 'Hochgeladene Dateien ungültig.'});
      return;
    }
    const cleanupAll = async () => {
      await Promise.all(uploadedFiles.map((f) => f.cleanup()));
    };

    if (uploadedFiles.length === 0) {
      res.status(400).json({error: 'Keine Videoclips für den Export hochgeladen.'});
      return;
    }

    let rawProject: unknown;
    try {
      rawProject = typeof req.body.project === 'string' ? JSON.parse(req.body.project) : req.body.project;
    } catch {
      await cleanupAll();
      res.status(400).json({error: 'Ungültige Projekt-Daten.'});
      return;
    }

    const parsed = videoEditSchema.safeParse(rawProject);
    if (!parsed.success) {
      await cleanupAll();
      res.status(400).json({error: 'Projekt-Einstellungen ungültig.'});
      return;
    }

    const project = parsed.data;
    if (project.clips.length === 0 && project.audioClips.length === 0) {
      await cleanupAll();
      res.status(400).json({error: 'Mindestens ein Video- oder Audio-Clip erforderlich.'});
      return;
    }

    const invalidRef =
      project.clips.some((c) => c.fileIndex < 0 || c.fileIndex >= uploadedFiles.length) ||
      project.audioClips.some((c) => c.fileIndex < 0 || c.fileIndex >= uploadedFiles.length);

    if (invalidRef) {
      await cleanupAll();
      res.status(400).json({error: 'Clip verweist auf fehlende Datei.'});
      return;
    }

    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.mp4`);
    const assPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.ass`);

    try {
      const fileHasAudio = await Promise.all(
        uploadedFiles.map(async (f) => {
          try {
            const {stdout} = await execFileAsync(resolvedFfprobeBin, [
              '-v', 'quiet',
              '-select_streams', 'a',
              '-show_entries', 'stream=codec_type',
              '-of', 'csv=p=0',
              f.path,
            ], {timeout: 8000});
            return stdout.trim().length > 0;
          } catch {
            return false;
          }
        }),
      );

      const {width, height} = getEditDimensions(project.aspectRatio, project.qualityTier);
      const filterParts: string[] = [];

      const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
      const anySolo = project.tracks.some((t) => t.solo);
      const isTrackAudible = (trackId: string) => {
        const t = trackMap.get(trackId);
        if (!t) return true;
        if (t.muted) return false;
        if (anySolo && !t.solo) return false;
        return true;
      };

      // Compute initial timeline duration (will be refined to exact post-xfade duration)
      let totalDuration = 0.5;
      let effectiveDuration = 0.5;
      project.clips.forEach((c) => {
        const dur = Math.max(0.1, (c.trimEnd - c.trimStart) / Math.max(0.5, c.speed));
        totalDuration = Math.max(totalDuration, c.startSec + dur);
      });
      project.audioClips.forEach((c) => {
        const dur = Math.max(0.1, (c.trimEnd - c.trimStart) / Math.max(0.5, c.speed));
        totalDuration = Math.max(totalDuration, c.startSec + dur);
        effectiveDuration = Math.max(effectiveDuration, c.startSec + dur);
      });

      // Base black video canvas for full timeline (duration updated after xfade chains)
      const vBaseFilterIdx = filterParts.length;
      filterParts.push(`color=c=black:s=${width}x${height}:r=${project.fps}:d=${totalDuration.toFixed(3)}[vbase0]`);
      let currentV = 'vbase0';
      let vStageIdx = 0;

      // Render visible video tracks bottom-to-top (track order in payload: V1 first, V2 on top, etc.)
      const videoTracks = project.tracks.filter((t) => t.kind === 'video' && t.visible);
      let clipTagSeq = 0;

      // Track adjusted audio start times & crossfade ramps for clips chained via xfade
      const clipAudioSync = new Map<string, {startSec: number; fadeInSec: number; fadeOutSec: number}>();

      for (const track of videoTracks) {
        const trackClips = project.clips
          .filter((c) => c.trackId === track.id)
          .slice()
          .sort((a, b) => a.startSec - b.startSec);

        if (trackClips.length === 0) continue;

        // Determine which clips participate in a transition with a neighbor on this track
        const clipParticipatesInXfade = new Set<string>();
        for (let idx = 0; idx < trackClips.length - 1; idx++) {
          const curC = trackClips[idx];
          const nxtC = trackClips[idx + 1];
          const curDur = Math.max(0.1, (curC.trimEnd - curC.trimStart) / Math.min(2, Math.max(0.5, curC.speed)));
          const curEnd = curC.startSec + curDur;
          if (curC.transitionOut !== 'none' && nxtC.startSec <= curEnd + 0.12) {
            clipParticipatesInXfade.add(curC.id);
            clipParticipatesInXfade.add(nxtC.id);
          }
        }

        // Build individual scaled/animated clip nodes first
        const prepared = trackClips.map((clip) => {
          const id = clipTagSeq++;
          const rawDur = Math.max(0.1, clip.trimEnd - clip.trimStart);
          const speed = Math.min(2, Math.max(0.5, clip.speed));
          const dur = rawDur / speed;
          const inIdx = clip.fileIndex;
          const vTrim = `[${inIdx}:v]trim=start=${clip.trimStart.toFixed(3)}:end=${clip.trimEnd.toFixed(3)},setpts=(PTS-STARTPTS)/${speed.toFixed(4)},fps=${project.fps},setsar=1`;
          const tag = `vc_${id}`;

          const isCenteredDefault =
            Math.abs(clip.scalePct - 100) < 0.5 &&
            Math.abs(clip.xPct - 50) < 0.5 &&
            Math.abs(clip.yPct - 50) < 0.5 &&
            Math.abs(clip.rotationDeg) < 0.5;
          const hasAnim = clip.animIn !== 'none' || clip.animOut !== 'none';
          const inXfade = clipParticipatesInXfade.has(clip.id);
          const needsAlpha = clip.opacity < 0.99 || Math.abs(clip.rotationDeg) >= 0.5 || hasAnim;

          const extraTail: string[] = [];
          if (needsAlpha) {
            extraTail.push('format=yuva420p');
          }
          if (clip.opacity < 0.99) {
            extraTail.push(`colorchannelmixer=aa=${clip.opacity.toFixed(2)}`);
          }

          // Local-time animations (scale, rotate, alpha fade)
          const inD = clip.animIn !== 'none' ? Math.max(0.1, Math.min(clip.animInDuration, dur * 0.48)) : 0;
          const outD = clip.animOut !== 'none' ? Math.max(0.1, Math.min(clip.animOutDuration, dur * 0.48)) : 0;

          const scaleInTerms: string[] = [];
          if (clip.animIn === 'zoom-in' || clip.animIn === 'spin-in') {
            scaleInTerms.push(`(0.25+0.75*(1-pow(1-min(1,t/${inD.toFixed(3)}),3)))`);
          } else if (clip.animIn === 'zoom-out') {
            scaleInTerms.push(`(1.55-0.55*(1-pow(1-min(1,t/${inD.toFixed(3)}),3)))`);
          } else if (clip.animIn === 'pop-bounce') {
            const p = `min(1,t/${inD.toFixed(3)})`;
            scaleInTerms.push(`max(0.15,0.25+0.75*(1+2.70158*pow(${p}-1,3)+1.70158*pow(${p}-1,2)))`);
          }
          if (clip.animOut === 'zoom-in') {
            scaleInTerms.push(`(1+0.55*pow(max(0,1-(${dur.toFixed(3)}-t)/${outD.toFixed(3)}),2))`);
          } else if (clip.animOut === 'zoom-out' || clip.animOut === 'pop-bounce' || clip.animOut === 'spin-in') {
            scaleInTerms.push(`max(0.1,1-0.8*pow(max(0,1-(${dur.toFixed(3)}-t)/${outD.toFixed(3)}),2))`);
          }
          if (scaleInTerms.length > 0) {
            const sExpr = scaleInTerms.join('*');
            extraTail.push(
              `scale=w='max(4,trunc(iw*(${sExpr})/2)*2)':h='max(4,trunc(ih*(${sExpr})/2)*2)':eval=frame`,
            );
          }

          const rotParts: string[] = [];
          if (Math.abs(clip.rotationDeg) >= 0.5) {
            rotParts.push(`${((clip.rotationDeg * Math.PI) / 180).toFixed(4)}`);
          }
          if (clip.animIn === 'spin-in') {
            rotParts.push(`(-0.45*(1-min(1,t/${inD.toFixed(3)})))`);
          }
          if (clip.animOut === 'spin-in') {
            rotParts.push(`(0.45*max(0,1-(${dur.toFixed(3)}-t)/${outD.toFixed(3)}))`);
          }
          if (rotParts.length > 0) {
            const rExpr = rotParts.join('+');
            extraTail.push(
              `rotate=a='${rExpr}':ow='ceil(hypot(iw,ih)/2)*2':oh='ceil(hypot(iw,ih)/2)*2':fillcolor=none`,
            );
          }

          const alphaFadeInTypes = new Set([
            'fade', 'slide-fade-left', 'slide-fade-right', 'slide-fade-up', 'slide-fade-down',
            'zoom-in', 'zoom-out', 'pop-bounce', 'drop-in', 'spin-in',
          ]);
          if (inD > 0 && alphaFadeInTypes.has(clip.animIn)) {
            extraTail.push(`fade=t=in:st=0:d=${Math.min(inD, 0.35).toFixed(3)}:alpha=1`);
          }
          if (outD > 0 && alphaFadeInTypes.has(clip.animOut)) {
            extraTail.push(`fade=t=out:st=${Math.max(0, dur - Math.min(outD, 0.35)).toFixed(3)}:d=${Math.min(outD, 0.35).toFixed(3)}:alpha=1`);
          }

          const tailStr = extraTail.length > 0 ? `,${extraTail.join(',')}` : '';

          if (!isCenteredDefault || hasAnim) {
            // Transformed or animated clip: scale proportionally inside target box
            const boxW = Math.max(16, Math.round((width * clip.scalePct) / 100 / 2) * 2);
            const boxH = Math.max(16, Math.round((height * clip.scalePct) / 100 / 2) * 2);
            const fitDir = project.fitMode === 'cover' && clip.scalePct >= 99 ? 'increase' : 'decrease';
            if (inXfade && !hasAnim) {
              // Composite onto uniform full-frame canvas so xfade works seamlessly even for scaled/repositioned clips!
              const rawTag = `vc_raw_${id}`;
              const bgTag = `vc_bg_${id}`;
              const px = `${width}*${(clip.xPct / 100).toFixed(4)}-w/2`;
              const py = `${height}*${(clip.yPct / 100).toFixed(4)}-h/2`;
              filterParts.push(
                `${vTrim},scale=${boxW}:${boxH}:force_original_aspect_ratio=${fitDir}${tailStr}[${rawTag}]`,
              );
              filterParts.push(
                `color=c=black:s=${width}x${height}:r=${project.fps}:d=${dur.toFixed(3)}[${bgTag}]`,
              );
              filterParts.push(
                `[${bgTag}][${rawTag}]overlay=x=(${px}):y=(${py}):shortest=1,format=yuv420p,fps=${project.fps},setsar=1,settb=1/1000[${tag}]`,
              );
            } else {
              filterParts.push(
                `${vTrim},scale=${boxW}:${boxH}:force_original_aspect_ratio=${fitDir}${tailStr}[${tag}]`,
              );
            }
          } else {
            // Standard full-frame clip: always normalize pixel format & timebase for bulletproof xfade
            const xfadeNorm = inXfade
              ? `,format=yuv420p,fps=${project.fps},setsar=1,settb=1/1000`
              : needsAlpha
                ? `,fps=${project.fps},setsar=1`
                : `,format=yuv420p,fps=${project.fps},setsar=1`;

            if (project.fitMode === 'contain') {
              filterParts.push(
                `${vTrim},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black${tailStr}${xfadeNorm}[${tag}]`,
              );
            } else if (project.fitMode === 'blur-bg') {
              filterParts.push(`${vTrim},split=2[vbg_${id}][vfg_${id}]`);
              filterParts.push(
                `[vbg_${id}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=18,eq=brightness=-0.12[vbgb_${id}]`,
              );
              filterParts.push(
                `[vfg_${id}]scale=${width}:${height}:force_original_aspect_ratio=decrease[vfgb_${id}]`,
              );
              filterParts.push(`[vbgb_${id}][vfgb_${id}]overlay=(W-w)/2:(H-h)/2${tailStr}${xfadeNorm}[${tag}]`);
            } else {
              filterParts.push(
                `${vTrim},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}${tailStr}${xfadeNorm}[${tag}]`,
              );
            }
          }

          return {
            clip,
            dur,
            tag,
            endSec: clip.startSec + dur,
            canXfade: !hasAnim && (isCenteredDefault || inXfade),
          };
        });

        // Group contiguous/overlapping clips on the same track with xfade transitions
        // Uses original clip timeline end (prevOrigEnd) so 3+ clip chains never drop transitions!
        let i = 0;
        while (i < prepared.length) {
          let chainTag = prepared[i].tag;
          const chainStart = prepared[i].clip.startSec;
          let chainDur = prepared[i].dur;
          let prevOrigEnd = prepared[i].endSec;
          const leadClip = prepared[i].clip;
          const canXfadeChain = prepared[i].canXfade;

          clipAudioSync.set(leadClip.id, {startSec: chainStart, fadeInSec: 0, fadeOutSec: 0});

          while (
            canXfadeChain &&
            i + 1 < prepared.length &&
            prepared[i + 1].canXfade &&
            prepared[i].clip.transitionOut !== 'none' &&
            prepared[i + 1].clip.startSec <= prevOrigEnd + 0.12
          ) {
            const cur = prepared[i];
            const nxt = prepared[i + 1];
            const origOverlap = Math.max(0, prevOrigEnd - nxt.clip.startSec);
            const rawTDur = origOverlap > 0.08 ? origOverlap : cur.clip.transitionDuration;
            const tDur = Math.max(
              0.1,
              Math.min(rawTDur, chainDur - 0.06, nxt.dur - 0.06),
            );
            const offset = Math.max(0.02, chainDur - tDur);
            const mergedTag = `xchain_${clipTagSeq++}`;
            filterParts.push(
              `[${chainTag}][${nxt.tag}]xfade=transition=${cur.clip.transitionOut}:duration=${tDur.toFixed(3)}:offset=${offset.toFixed(3)},format=yuv420p,settb=1/1000[${mergedTag}]`,
            );

            // Sync audio for both sides of the crossfade
            const prevAud = clipAudioSync.get(cur.clip.id);
            if (prevAud) {
              prevAud.fadeOutSec = Math.max(prevAud.fadeOutSec, tDur);
            }
            const nxtEffectiveStart = chainStart + offset;
            clipAudioSync.set(nxt.clip.id, {
              startSec: nxtEffectiveStart,
              fadeInSec: tDur,
              fadeOutSec: 0,
            });

            chainTag = mergedTag;
            chainDur = offset + nxt.dur;
            prevOrigEnd = nxt.endSec;
            i++;
          }

          const chainEnd = chainStart + chainDur;
          effectiveDuration = Math.max(effectiveDuration, chainEnd);
          const shiftedTag = `vshift_${vStageIdx}`;
          const nextBase = `vbase_${++vStageIdx}`;

          filterParts.push(
            `[${chainTag}]setpts=PTS-STARTPTS+${chainStart.toFixed(3)}/TB[${shiftedTag}]`,
          );

          if (canXfadeChain) {
            // Pure full-frame centered clip/chain
            filterParts.push(
              `[${currentV}][${shiftedTag}]overlay=x=0:y=0:enable='between(t,${chainStart.toFixed(3)},${chainEnd.toFixed(3)})':eof_action=pass[${nextBase}]`,
            );
          } else {
            const baseX = `${width}*${(leadClip.xPct / 100).toFixed(4)}-w/2`;
            const baseY = `${height}*${(leadClip.yPct / 100).toFixed(4)}-h/2`;
            const dxTerms: string[] = [];
            const dyTerms: string[] = [];

            if (leadClip.animIn !== 'none') {
              const inD = Math.max(0.1, Math.min(leadClip.animInDuration, chainDur * 0.48));
              const eIn = `(1-pow(1-min(1,max(0,(t-${chainStart.toFixed(3)})/${inD.toFixed(3)})),3))`;
              if (leadClip.animIn === 'fly-left' || leadClip.animIn === 'slide-fade-left') {
                const dist = leadClip.animIn === 'fly-left' ? width : Math.round(width * 0.25);
                dxTerms.push(`-(1-${eIn})*${dist}`);
              } else if (leadClip.animIn === 'fly-right' || leadClip.animIn === 'slide-fade-right') {
                const dist = leadClip.animIn === 'fly-right' ? width : Math.round(width * 0.25);
                dxTerms.push(`(1-${eIn})*${dist}`);
              } else if (leadClip.animIn === 'fly-top' || leadClip.animIn === 'slide-fade-down') {
                const dist = leadClip.animIn === 'fly-top' ? height : Math.round(height * 0.25);
                dyTerms.push(`-(1-${eIn})*${dist}`);
              } else if (leadClip.animIn === 'fly-bottom' || leadClip.animIn === 'slide-fade-up') {
                const dist = leadClip.animIn === 'fly-bottom' ? height : Math.round(height * 0.25);
                dyTerms.push(`(1-${eIn})*${dist}`);
              } else if (leadClip.animIn === 'drop-in') {
                dyTerms.push(`-(1-${eIn})*${Math.round(height * 0.38)}`);
              }
            }

            if (leadClip.animOut !== 'none') {
              const outD = Math.max(0.1, Math.min(leadClip.animOutDuration, chainDur * 0.48));
              const eOut = `pow(max(0,1-(${chainEnd.toFixed(3)}-t)/${outD.toFixed(3)}),2)`;
              if (leadClip.animOut === 'fly-left' || leadClip.animOut === 'slide-fade-left') {
                const dist = leadClip.animOut === 'fly-left' ? width : Math.round(width * 0.25);
                dxTerms.push(`-${eOut}*${dist}`);
              } else if (leadClip.animOut === 'fly-right' || leadClip.animOut === 'slide-fade-right') {
                const dist = leadClip.animOut === 'fly-right' ? width : Math.round(width * 0.25);
                dxTerms.push(`${eOut}*${dist}`);
              } else if (leadClip.animOut === 'fly-top' || leadClip.animOut === 'slide-fade-up') {
                const dist = leadClip.animOut === 'fly-top' ? height : Math.round(height * 0.25);
                dyTerms.push(`-${eOut}*${dist}`);
              } else if (leadClip.animOut === 'fly-bottom' || leadClip.animOut === 'slide-fade-down') {
                const dist = leadClip.animOut === 'fly-bottom' ? height : Math.round(height * 0.25);
                dyTerms.push(`${eOut}*${dist}`);
              } else if (leadClip.animOut === 'drop-in') {
                dyTerms.push(`${eOut}*${Math.round(height * 0.38)}`);
              }
            }

            const ox = dxTerms.length > 0 ? `'${baseX}${dxTerms.map((d) => (d.startsWith('-') ? d : `+${d}`)).join('')}'` : `(${baseX})`;
            const oy = dyTerms.length > 0 ? `'${baseY}${dyTerms.map((d) => (d.startsWith('-') ? d : `+${d}`)).join('')}'` : `(${baseY})`;

            filterParts.push(
              `[${currentV}][${shiftedTag}]overlay=x=${ox}:y=${oy}:enable='between(t,${chainStart.toFixed(3)},${chainEnd.toFixed(3)})':eof_action=pass[${nextBase}]`,
            );
          }
          currentV = nextBase;
          i++;
        }
      }

      // Update base video canvas & audio silence to exact post-xfade duration (no trailing black frames)
      totalDuration = Math.max(0.5, effectiveDuration);
      filterParts[vBaseFilterIdx] = `color=c=black:s=${width}x${height}:r=${project.fps}:d=${totalDuration.toFixed(3)}[vbase0]`;

      // Build Multi-Track Audio Mix (base silence + all audible video clips + all audible audio clips)
      filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${totalDuration.toFixed(3)}[abase]`);
      const audioTags: string[] = ['[abase]'];
      let audSeq = 0;

      for (const clip of project.clips) {
        if (!isTrackAudible(clip.trackId) || clip.muted || clip.volume <= 0.01) continue;
        if (!fileHasAudio[clip.fileIndex]) continue;
        const speed = Math.min(2, Math.max(0.5, clip.speed));
        const clipDur = Math.max(0.1, (clip.trimEnd - clip.trimStart) / speed);
        const synced = clipAudioSync.get(clip.id);
        const effectiveStart = synced ? synced.startSec : clip.startSec;
        const delayMs = Math.max(0, Math.round(effectiveStart * 1000));
        const tag = `audv_${audSeq++}`;
        const vFades: string[] = [];
        if (synced && synced.fadeInSec > 0.05) {
          vFades.push(`afade=t=in:st=0:d=${Math.min(clipDur * 0.45, synced.fadeInSec).toFixed(3)}`);
        }
        if (synced && synced.fadeOutSec > 0.05 && clipDur > synced.fadeOutSec) {
          const outD = Math.min(clipDur * 0.45, synced.fadeOutSec);
          vFades.push(`afade=t=out:st=${Math.max(0, clipDur - outD).toFixed(3)}:d=${outD.toFixed(3)}`);
        }
        const vFadeExpr = vFades.length > 0 ? `,${vFades.join(',')}` : '';
        filterParts.push(
          `[${clip.fileIndex}:a]atrim=start=${clip.trimStart.toFixed(3)}:end=${clip.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${speed.toFixed(4)}${vFadeExpr},volume=${clip.volume.toFixed(2)},aformat=sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[${tag}]`,
        );
        audioTags.push(`[${tag}]`);
      }

      for (const aClip of project.audioClips) {
        if (!isTrackAudible(aClip.trackId) || aClip.muted || aClip.volume <= 0.01) continue;
        if (!fileHasAudio[aClip.fileIndex]) continue;
        const speed = Math.min(2, Math.max(0.5, aClip.speed));
        const rawDur = Math.max(0.1, aClip.trimEnd - aClip.trimStart);
        const dur = rawDur / speed;
        const delayMs = Math.max(0, Math.round(aClip.startSec * 1000));
        const tag = `auda_${audSeq++}`;
        const fades: string[] = [];
        if (aClip.fadeInSec > 0.05) {
          fades.push(`afade=t=in:st=0:d=${Math.min(dur * 0.5, aClip.fadeInSec).toFixed(2)}`);
        }
        if (aClip.fadeOutSec > 0.05 && dur > aClip.fadeOutSec) {
          fades.push(`afade=t=out:st=${Math.max(0, dur - aClip.fadeOutSec).toFixed(2)}:d=${aClip.fadeOutSec.toFixed(2)}`);
        }
        const fadeExpr = fades.length > 0 ? `,${fades.join(',')}` : '';
        filterParts.push(
          `[${aClip.fileIndex}:a]atrim=start=${aClip.trimStart.toFixed(3)}:end=${aClip.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${speed.toFixed(4)}${fadeExpr},volume=${aClip.volume.toFixed(2)},aformat=sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[${tag}]`,
        );
        audioTags.push(`[${tag}]`);
      }

      if (audioTags.length === 1) {
        filterParts.push(`[abase]acopy[aout]`);
      } else {
        filterParts.push(
          `${audioTags.join('')}amix=inputs=${audioTags.length}:duration=first:dropout_transition=0:normalize=0[aout]`,
        );
      }

      // Global Color Filter & Vignette
      const f = project.filter;
      let brightness = f.brightness;
      let contrast = f.contrast;
      let saturation = f.saturation;
      let vignette = f.vignette;

      if (f.preset === 'noir') {
        saturation = 0;
        contrast = Math.min(1.8, contrast * 1.22);
      } else if (f.preset === 'cinema-warm') {
        contrast = Math.min(1.8, contrast * 1.08);
        saturation = Math.min(2, saturation * 1.12);
      } else if (f.preset === 'crisp-cool') {
        contrast = Math.min(1.8, contrast * 1.1);
        saturation = Math.min(2, saturation * 0.92);
      } else if (f.preset === 'vintage') {
        saturation = Math.max(0, saturation * 0.72);
        brightness = Math.min(0.3, brightness + 0.04);
        contrast = Math.max(0.5, contrast * 0.9);
      } else if (f.preset === 'high-contrast') {
        contrast = Math.min(1.8, contrast * 1.32);
      }

      const postFilters: string[] = [
        `eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`,
      ];

      if (f.preset === 'cinema-warm') {
        postFilters.push('colorbalance=rs=0.06:gs=0.01:bs=-0.05');
      } else if (f.preset === 'crisp-cool') {
        postFilters.push('colorbalance=rs=-0.04:gs=0.0:bs=0.07');
      }

      if (f.sharpness > 0.05) {
        postFilters.push(`unsharp=5:5:${(f.sharpness * 1.2).toFixed(2)}:3:3:0.2`);
      }
      if (vignette > 0.05) {
        postFilters.push(`vignette=angle=${(0.25 + vignette * 0.55).toFixed(2)}`);
      }

      const hasTextLayers =
        project.subtitles.some((s) => s.text.trim().length > 0) ||
        project.popups.some((p) => p.text.trim().length > 0);

      if (hasTextLayers) {
        const assContent = buildAssDocument(width, height, project.subtitles, project.popups);
        await fsp.writeFile(assPath, assContent, 'utf8');
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
        postFilters.push(`ass='${escapedAss}'`);
      }

      filterParts.push(`[${currentV}]${postFilters.join(',')}[vout]`);

      const encoderPlan = buildVideoEncoderPlan(
        project.codec,
        20,
        project.gpuPreference,
        cachedGpuInfo,
        'fast',
      );

      const buildEditArgs = (encArgs: string[]): string[] => {
        const args: string[] = ['-y'];
        uploadedFiles.forEach((file) => {
          args.push('-i', file.path);
        });
        args.push(
          '-filter_complex', filterParts.join(';'),
          '-map', '[vout]',
          '-map', '[aout]',
          ...encArgs,
          '-c:a', 'aac',
          '-b:a', '192k',
          '-movflags', '+faststart',
          outputPath,
        );
        return args;
      };

      if (wantsAsyncJob(req)) {
        const job = renderJobs.createJob(`Rendere MP4 (${encoderPlan.primaryLabel})…`);
        job.status = 'running';
        job.encoderUsed = encoderPlan.primaryLabel;
        res.status(202).json(renderJobs.toPublicProgress(job));

        void (async () => {
          try {
            const {encoderUsed} = await runFfmpegWithGpuFallback({
              ffmpegBin: resolvedFfmpegBin,
              buildArgs: buildEditArgs,
              plan: encoderPlan,
              outputPath,
              durationSec: totalDuration,
              onProgress: (p) => {
                job.progressPct = p.progressPct;
                job.fps = p.fps;
                job.speed = p.speed;
                job.etaSec = p.etaSec;
                job.elapsedSec = p.elapsedSec;
                job.totalDurationSec = p.totalDurationSec;
              },
              onFallbackToCpu: (cpuLabel) => {
                job.encoderUsed = `${cpuLabel} (Fallback)`;
                job.phaseLabel = `GPU-Fallback aktiv (${cpuLabel})…`;
              },
              signal: job.abortController.signal,
            });
            const stat = await fsp.stat(outputPath);
            job.outputPath = outputPath;
            job.filename = 'schnittstudio_export.mp4';
            job.outputSizeBytes = stat.size;
            job.contentType = 'video/mp4';
            job.encoderUsed = encoderUsed;
            job.progressPct = 100;
            job.phaseLabel = 'Fertig';
            job.status = 'done';
            job.finishedAt = Date.now();
          } catch (err) {
            await safeUnlink(outputPath);
            if (job.status !== 'cancelled') {
              job.status = 'error';
              job.error = err instanceof Error ? err.message : 'Video-Export fehlgeschlagen.';
              job.finishedAt = Date.now();
            }
          } finally {
            await cleanupAll();
            await safeUnlink(assPath);
          }
        })();
        return;
      }

      const {encoderUsed} = await runFfmpegWithGpuFallback({
        ffmpegBin: resolvedFfmpegBin,
        buildArgs: buildEditArgs,
        plan: encoderPlan,
        outputPath,
        durationSec: totalDuration,
      });
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('X-Video-Encoder', encoderUsed);
      res.setHeader('Content-Disposition', 'attachment; filename="schnittstudio_export.mp4"');
      res.sendFile(outputPath, async () => {
        await cleanupAll();
        await safeUnlink(outputPath);
        await safeUnlink(assPath);
      });
    } catch (err) {
      await cleanupAll();
      await safeUnlink(outputPath);
      await safeUnlink(assPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Video-Export fehlgeschlagen.'});
    }
  });

  // 8. Texture Generator (Offline Multi-Layer PBR + 6-8 Color Palette + Unity Maps)
  app.post('/api/texture/generate', async (req: Request, res: Response) => {
    const parsed = textureGenerateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Ungültige Textur-Parameter.'});
      return;
    }

    const opts = parsed.data;
    try {
      const result = await generateProceduralTexture({
        ...opts,
        resolution: opts.resolution as 512 | 1024 | 2048,
      });
      const normalDataUrl = `data:image/png;base64,${result.normalPngBuffer.toString('base64')}`;
      res.json({
        albedoDataUrl: `data:${result.albedoMime};base64,${result.albedoBuffer.toString('base64')}`,
        bumpDataUrl: normalDataUrl,
        normalDataUrl,
        roughnessDataUrl: `data:image/png;base64,${result.roughnessPngBuffer.toString('base64')}`,
        metallicDataUrl: `data:image/png;base64,${result.metallicPngBuffer.toString('base64')}`,
        aoDataUrl: `data:image/png;base64,${result.aoPngBuffer.toString('base64')}`,
        heightDataUrl: `data:image/png;base64,${result.heightPngBuffer.toString('base64')}`,
        emissiveDataUrl: `data:image/png;base64,${result.emissivePngBuffer.toString('base64')}`,
        hasEmissive: result.hasEmissive,
        unityMetallicSmoothnessDataUrl: `data:image/png;base64,${result.unityMetallicSmoothnessPngBuffer.toString('base64')}`,
        unityMaskMapDataUrl: `data:image/png;base64,${result.unityMaskMapPngBuffer.toString('base64')}`,
        width: result.width,
        height: result.height,
        format: opts.exportFormat,
        seamless: opts.seamless,
        style: opts.style,
        normalFormat: result.normalFormat,
        promptNotes: result.promptNotes,
        promptAnalysis: result.promptAnalysis,
        layers: result.layers,
        palette: result.palette,
        resolvedColors: result.resolvedColors,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Textur-Synthese fehlgeschlagen.';
      res.status(500).json({error: msg});
    }
  });

  // 10. Image-to-Seamless Texture Processor (4-Quadrant Toroidal Blending + Full Unity PBR Maps)
  app.post('/api/texture/from-image', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Bitte ein Ausgangsbild hochladen.'});
      return;
    }

    const parsed = textureFromImageSchema.safeParse(req.body);
    if (!parsed.success) {
      await safeUnlink(file.path);
      res.status(400).json({error: 'Ungültige Seamless-Optionen.'});
      return;
    }

    const opts = parsed.data;
    try {
      const inputBuffer = await fsp.readFile(file.path);
      const result = await processUploadedImageToTexture(inputBuffer, {
        ...opts,
        resolution: opts.resolution as 512 | 1024 | 2048,
      });
      const normalDataUrl = `data:image/png;base64,${result.normalPngBuffer.toString('base64')}`;
      res.json({
        albedoDataUrl: `data:${result.albedoMime};base64,${result.albedoBuffer.toString('base64')}`,
        bumpDataUrl: normalDataUrl,
        normalDataUrl,
        roughnessDataUrl: `data:image/png;base64,${result.roughnessPngBuffer.toString('base64')}`,
        metallicDataUrl: `data:image/png;base64,${result.metallicPngBuffer.toString('base64')}`,
        aoDataUrl: `data:image/png;base64,${result.aoPngBuffer.toString('base64')}`,
        heightDataUrl: `data:image/png;base64,${result.heightPngBuffer.toString('base64')}`,
        emissiveDataUrl: `data:image/png;base64,${result.emissivePngBuffer.toString('base64')}`,
        hasEmissive: result.hasEmissive,
        unityMetallicSmoothnessDataUrl: `data:image/png;base64,${result.unityMetallicSmoothnessPngBuffer.toString('base64')}`,
        unityMaskMapDataUrl: `data:image/png;base64,${result.unityMaskMapPngBuffer.toString('base64')}`,
        width: result.width,
        height: result.height,
        format: opts.exportFormat,
        seamless: opts.seamless,
        style: opts.style,
        normalFormat: result.normalFormat,
        promptNotes: result.promptNotes,
        promptAnalysis: result.promptAnalysis,
        layers: result.layers,
        palette: result.palette,
        resolvedColors: result.resolvedColors,
      });
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Bildverarbeitung fehlgeschlagen.'});
    } finally {
      await safeUnlink(file.path);
    }
  });

  // 11. Texture Format Export (Single Channel PNG / WebP Download via Sharp)
  app.post('/api/texture/export', async (req: Request, res: Response) => {
    const parsed = textureExportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Ungültige Export-Daten.'});
      return;
    }

    const {dataUrl, format, webpQuality, filename} = parsed.data;
    const match = dataUrl.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/);
    if (!match) {
      res.status(400).json({error: 'Ungültiges Bildformat für Export.'});
      return;
    }

    try {
      const srcBuf = Buffer.from(match[1], 'base64');
      const pipeline = sharp(srcBuf);
      const outBuf =
        format === 'webp'
          ? await pipeline.webp({quality: webpQuality}).toBuffer()
          : await pipeline.png({compressionLevel: 9}).toBuffer();

      const outName = sanitizeDownloadFilename(filename, format);
      res.setHeader('Content-Type', format === 'webp' ? 'image/webp' : 'image/png');
      res.setHeader('X-Output-Size', String(outBuf.length));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.send(outBuf);
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Textur-Export fehlgeschlagen.'});
    }
  });

  // 12. Unity PBR Pack Export (.zip with Albedo, Normal, MetallicSmoothness / HDRP MaskMap, AO, Height, Emission + Setup Guide)
  app.post('/api/texture/export-pack', async (req: Request, res: Response) => {
    const parsed = texturePackExportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Ungültige Unity-Pack-Exportdaten.'});
      return;
    }
    try {
      const zipBuf = await buildUnityPbrPackZip(parsed.data);
      const outName = sanitizeDownloadFilename(`${parsed.data.name}_${parsed.data.preset}`, 'zip');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('X-Output-Size', String(zipBuf.length));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Unity-Pack-Export fehlgeschlagen.'});
    }
  });

  // Error handler for multer & unexpected errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const anyErr = err as {code?: string; status?: number; message?: string} | null;
    if (anyErr?.code === 'LIMIT_FILE_SIZE' || anyErr?.status === 413) {
      res.status(413).json({
        error: 'Datei zu groß für Einzel-Upload. Chunked-Upload wird automatisch verwendet (bis 16 GB).',
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Interner Serverfehler.';
    res.status(500).json({error: message});
  });

  const staticDir = options.staticDir || path.resolve('dist');
  const isProd = process.env.NODE_ENV === 'production';
  const useStatic = Boolean(options.forceStatic) || (isProd && fs.existsSync(staticDir));

  if (useStatic && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  } else {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const requestedPort = options.port ?? Number(process.env.PORT || 3000);
  const host = options.host || '0.0.0.0';

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const srv = app.listen(requestedPort, host, () => resolve(srv));
  });

  // Disable request/header timeouts so large multi-GB chunked uploads and 4K renders never time out
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 120_000;

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  console.log(`VS Command Center listening on http://${host}:${boundPort} [GPU: ${cachedGpuInfo.activeLabel}]`);

  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

if (process.env.VS_EMBEDDED_SERVER !== '1') {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
