import express from 'express';
import type {Request, Response, NextFunction} from 'express';
import multer from 'multer';
import sharp from 'sharp';
import {Ytdl, chooseFormat, Quality, parseVideoId} from '@distube/ytdl-core';
import type {VideoFormat} from '@distube/ytdl-core';
import {z} from 'zod';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GoogleGenAI, Type, ThinkingLevel} from '@google/genai';
import 'dotenv/config';
import {generateProceduralTexture, processUploadedImageToTexture} from './server/textureEngine';

const execFileAsync = promisify(execFile);
const ytdl = new Ytdl();

const WORK_DIR = path.join(os.tmpdir(), 'vs-command-center');
const UPLOAD_DIR = path.join(WORK_DIR, 'uploads');
const OUTPUT_DIR = path.join(WORK_DIR, 'outputs');

await fsp.mkdir(UPLOAD_DIR, {recursive: true});
await fsp.mkdir(OUTPUT_DIR, {recursive: true});

const MAX_FILE_BYTES = 500 * 1024 * 1024; // 500 MB

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: {fileSize: MAX_FILE_BYTES},
});

async function safeUnlink(filePath: string | undefined) {
  if (!filePath) return;
  try {
    await fsp.unlink(filePath);
  } catch {
    // ignore missing file
  }
}

// Periodic temp cleanup (files older than 20 minutes)
setInterval(async () => {
  const cutoff = Date.now() - 20 * 60 * 1000;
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
    const proc = spawn('ffmpeg', args, {shell: false, stdio: ['ignore', 'pipe', 'pipe']});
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

function isAllowedYoutubeUrl(raw: string): boolean {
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
    ]);
    if (!allowedHosts.has(host)) return false;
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

const convertSchema = z.object({
  targetFormat: z.enum(['mp3', 'wav', 'flac', 'aac', 'ogg', 'opus', 'mp4', 'webm', 'mkv', 'mov']),
  audioBitrate: z.enum(['96k', '128k', '192k', '256k', '320k']).default('192k'),
  resolution: z.enum(['original', '2160p', '1080p', '720p', '480p']).default('original'),
  crf: z.coerce.number().int().min(14).max(36).default(22),
  stripAudio: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(false),
});

const audioProcessSchema = z.object({
  trimStart: z.coerce.number().min(0).default(0),
  trimEnd: z.coerce.number().min(0).default(0),
  cutMode: z.enum(['keep', 'remove']).default('keep'),
  gainDb: z.coerce.number().min(-24).max(24).default(0),
  normalize: z.boolean().default(false),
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
});

const videoEditSchema = z.object({
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:5', '21:9']).default('16:9'),
  fitMode: z.enum(['contain', 'cover', 'blur-bg']).default('cover'),
  qualityTier: z.enum(['720p', '1080p']).default('720p'),
  fps: z.coerce.number().refine((v) => v === 24 || v === 30 || v === 60).default(30),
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
    scalePct: z.coerce.number().min(20).max(100).default(100),
    xPct: z.coerce.number().min(0).max(100).default(50),
    yPct: z.coerce.number().min(0).max(100).default(50),
    transitionOut: z.enum(['none', 'fade', 'fadeblack', 'wipeleft', 'wiperight', 'slideleft', 'slideup', 'smoothleft', 'circleopen']).default('fade'),
    transitionDuration: z.coerce.number().min(0.1).max(2.5).default(0.5),
  })).max(40).default([]),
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

const aiAnimateRigSchema = z.object({
  prompt: z.string().trim().min(2).max(1500),
  durationSec: z.coerce.number().min(0.4).max(30).default(2.4),
  loop: z.boolean().default(true),
  modelLabel: z.string().trim().max(120).default('Standard Charakter'),
  rigMappings: z.array(z.object({
    semanticName: z.string().trim().min(1).max(80),
    rawName: z.string().trim().min(1).max(120),
    description: z.string().trim().max(320).default(''),
    parentRawName: z.string().nullable().default(null),
  })).min(1).max(200),
  currentScript: z.unknown().optional(),
});

const rigAnimationScriptResponseSchema = z.object({
  notes: z.string().default(''),
  script: z.object({
    name: z.string().min(1).max(100),
    durationSec: z.coerce.number().min(0.4).max(30),
    loop: z.boolean(),
    smoothing: z.coerce.number().min(0).max(1).optional(),
    layout: z.object({
      dist: z.coerce.number().min(0.25).max(16).optional(),
      actorA: z.object({
        pos: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]),
        rotYDeg: z.coerce.number().optional(),
        face: z.enum(['A', 'B']).optional(),
      }).optional(),
      actorB: z.object({
        pos: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]),
        rotYDeg: z.coerce.number().optional(),
        face: z.enum(['A', 'B']).optional(),
      }).optional(),
    }).optional(),
    tracks: z.array(z.object({
      target: z.string().min(1).max(120),
      easing: z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut', 'bounce', 'smooth']).default('smooth'),
      keyframes: z.array(z.object({
        t: z.coerce.number().min(0).max(30),
        rot: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
        pos: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
        scale: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      })).min(1).max(60),
    })).max(80),
    particles: z.array(z.object({
      t: z.coerce.number().min(0).max(30),
      target: z.string().min(1).max(120),
      preset: z.enum(['sparks', 'smoke', 'aura', 'ember', 'snow']).default('sparks'),
      count: z.coerce.number().int().min(4).max(300).default(30),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#ffffff'),
      size: z.coerce.number().min(0.02).max(1.5).optional(),
      speed: z.coerce.number().min(0.1).max(15).optional(),
      gravity: z.coerce.number().min(-15).max(15).optional(),
      lifetime: z.coerce.number().min(0.2).max(6).optional(),
    })).max(40).default([]),
    objects: z.array(z.object({
      id: z.string().min(1).max(64),
      shape: z.enum(['sphere', 'box', 'cylinder', 'cone', 'torus', 'icosahedron']).default('sphere'),
      tStart: z.coerce.number().min(0).max(30),
      tEnd: z.coerce.number().min(0.05).max(30),
      anchor: z.string().min(1).max(120).default('world'),
      offset: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      radius: z.coerce.number().min(0.01).max(8).default(0.25),
      scaleStart: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      scaleEnd: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      opacityStart: z.coerce.number().min(0).max(1).optional(),
      opacityEnd: z.coerce.number().min(0).max(1).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#ffffff'),
      colorEnd: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      emissiveIntensity: z.coerce.number().min(0).max(5).optional(),
      velocity: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      gravity: z.coerce.number().min(-30).max(30).optional(),
      rotDeg: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      spinDegPerSec: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      wireframe: z.boolean().optional(),
      additive: z.boolean().optional(),
      count: z.coerce.number().int().min(1).max(60).optional(),
      speed: z.coerce.number().min(0).max(40).optional(),
      spreadDeg: z.coerce.number().min(0).max(180).optional(),
    })).max(40).optional(),
    swarms: z.array(z.object({
      id: z.string().min(1).max(64),
      shape: z.enum(['sphere', 'bullet', 'box', 'cone', 'icosahedron']).default('bullet'),
      tStart: z.coerce.number().min(0).max(30),
      tEnd: z.coerce.number().min(0.05).max(30),
      from: z.string().min(1).max(120).default('@0,1.3,3.2'),
      fromOffset: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      to: z.string().min(1).max(120).default('A'),
      toOffset: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
      pattern: z.enum(['stream', 'burst', 'rain', 'ring']).default('stream'),
      count: z.coerce.number().int().min(1).max(600).default(100),
      speed: z.coerce.number().min(0.5).max(80).default(14),
      radius: z.coerce.number().min(0.01).max(1.0).default(0.045),
      spreadDeg: z.coerce.number().min(0).max(180).default(10),
      gravity: z.coerce.number().min(-30).max(30).default(0.8),
      hit: z.enum(['none', 'ricochet', 'shatter', 'both']).default('both'),
      collide: z.enum(['none', 'ground', 'A', 'B', 'AB']).default('A'),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#facc15'),
      emissiveIntensity: z.coerce.number().min(0).max(5).optional(),
      lifetime: z.coerce.number().min(0.2).max(12).default(2.2),
      shardsPerHit: z.coerce.number().int().min(1).max(16).default(5),
      restitution: z.coerce.number().min(0.1).max(0.95).default(0.62),
    })).max(20).optional(),
  }),
});

const textureGenerateSchema = z.object({
  prompt: z.string().trim().max(400).default(''),
  style: z.enum(['realistic', 'stylized', 'cartoon', 'anime']).default('realistic'),
  styleBlend: z.coerce.number().min(0).max(100).default(0),
  pattern: z.enum([
    'stone_brick',
    'wood_planks',
    'metal_scifi',
    'fabric_weave',
    'organic_scales',
    'terrain_rock',
    'energy_marble',
    'abstract_noise',
  ]).default('stone_brick'),
  resolution: z.coerce.number().refine((v) => v === 512 || v === 1024 || v === 2048).default(1024),
  seamless: z.boolean().default(true),
  seed: z.coerce.number().int().min(1).max(999999).default(42),
  scale: z.coerce.number().min(1).max(12).default(3),
  detail: z.coerce.number().min(0).max(1).default(0.7),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  exportFormat: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
});

const textureFromImageSchema = z.object({
  style: z.enum(['realistic', 'stylized', 'cartoon', 'anime']).default('realistic'),
  styleBlend: z.coerce.number().min(0).max(100).default(0),
  resolution: z.coerce.number().refine((v) => v === 512 || v === 1024 || v === 2048).default(1024),
  seamless: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true').default(true),
  blendWidthPct: z.coerce.number().min(10).max(45).default(24),
  exportFormat: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
});

const textureExportSchema = z.object({
  dataUrl: z.string().min(20).max(20_000_000),
  format: z.enum(['png', 'webp']).default('png'),
  webpQuality: z.coerce.number().int().min(40).max(100).default(90),
  filename: z.string().trim().max(100).default('texture'),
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
  tier: '720p' | '1080p',
): {width: number; height: number} {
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
  app.use(express.json({limit: '18mb'}));

  const runtimeTarget = options.runtimeTarget || 'web-express';

  const [hasFfmpeg, hasFfprobe] = await Promise.all([
    checkBinary('ffmpeg', ['-version']),
    checkBinary('ffprobe', ['-version']),
  ]);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      runtime: runtimeTarget,
      ffmpeg: hasFfmpeg,
      ffprobe: hasFfprobe,
      sharp: true,
      youtube: true,
    });
  });

  // 1. Media Probe
  app.post('/api/media/probe', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Keine Datei hochgeladen.'});
      return;
    }
    try {
      const {stdout} = await execFileAsync('ffprobe', [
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
      await safeUnlink(file.path);
    }
  });

  // 2. Audio / Video Converter
  app.post('/api/media/convert', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Keine Mediendatei ausgewählt.'});
      return;
    }
    const parsed = convertSchema.safeParse(req.body);
    if (!parsed.success) {
      await safeUnlink(file.path);
      res.status(400).json({error: 'Ungültige Konvertierungsoptionen.'});
      return;
    }

    const opts = parsed.data;
    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.${opts.targetFormat}`);
    const isAudioOnly = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'opus'].includes(opts.targetFormat);

    const args: string[] = ['-y', '-i', file.path];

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
        args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', String(opts.crf), '-pix_fmt', 'yuv420p');
        if (opts.stripAudio) args.push('-an');
        else args.push('-c:a', 'aac', '-b:a', opts.audioBitrate);
        if (opts.targetFormat === 'mp4' || opts.targetFormat === 'mov') {
          args.push('-movflags', '+faststart');
        }
      }
    }

    args.push(outputPath);

    try {
      await runFfmpeg(args);
      const outName = sanitizeDownloadFilename(file.originalname, opts.targetFormat);
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await safeUnlink(file.path);
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await safeUnlink(file.path);
      await safeUnlink(outputPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Konvertierung fehlgeschlagen.'});
    }
  });

  // 3. Audio Studio Processor (Cut/Trim, Gain, Filters, 10-Band EQ, Normalize, Export)
  app.post('/api/audio/process', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Keine Audiodatei hochgeladen.'});
      return;
    }

    let rawOptions: unknown;
    try {
      rawOptions = typeof req.body.options === 'string' ? JSON.parse(req.body.options) : req.body;
    } catch {
      await safeUnlink(file.path);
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

    if (Math.abs(opts.gainDb) > 0.05) {
      filters.push(`volume=${opts.gainDb.toFixed(2)}dB`);
    }

    if (opts.normalize) {
      filters.push('loudnorm=I=-14:TP=-1.0:LRA=11');
    }

    const hasValidRange = opts.trimEnd > opts.trimStart && opts.trimEnd > 0;
    const args: string[] = ['-y', '-i', file.path];

    if (opts.cutMode === 'remove' && hasValidRange && opts.durationSec > opts.trimEnd) {
      // Remove middle section: concat [0..trimStart] and [trimEnd..end]
      const chain = filters.length > 0 ? `,${filters.join(',')}` : '';
      const filterComplex = `[0:a]atrim=0:${opts.trimStart.toFixed(3)},asetpts=PTS-STARTPTS[a0];[0:a]atrim=${opts.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS[a1];[a0][a1]concat=n=2:v=0:a=1${chain}[outa]`;
      args.push('-filter_complex', filterComplex, '-map', '[outa]');
    } else {
      const trimFilters: string[] = [];
      if (hasValidRange) {
        trimFilters.push(`atrim=start=${opts.trimStart.toFixed(3)}:end=${opts.trimEnd.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
      }
      const segDuration = hasValidRange
        ? Math.max(0.1, opts.trimEnd - opts.trimStart)
        : opts.durationSec;

      if (opts.fadeInSec > 0) {
        trimFilters.push(`afade=t=in:st=0:d=${opts.fadeInSec.toFixed(2)}`);
      }
      if (opts.fadeOutSec > 0 && segDuration > opts.fadeOutSec) {
        const fadeStart = Math.max(0, segDuration - opts.fadeOutSec);
        trimFilters.push(`afade=t=out:st=${fadeStart.toFixed(2)}:d=${opts.fadeOutSec.toFixed(2)}`);
      }

      const allAudioFilters = [...trimFilters, ...filters];
      if (allAudioFilters.length > 0) {
        args.push('-af', allAudioFilters.join(','));
      }
    }

    args.push('-vn');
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

    try {
      await runFfmpeg(args);
      const outName = sanitizeDownloadFilename(file.originalname, opts.outputFormat);
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await safeUnlink(file.path);
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await safeUnlink(file.path);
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
      const seenLabels = new Set<string>();

      const formats = info.formats
        .filter((f: VideoFormat) => !f.isDrm && ((f.hasVideo && f.hasAudio) || (!f.hasVideo && f.hasAudio) || (f.hasVideo && f.container === 'mp4')))
        .sort((a: VideoFormat, b: VideoFormat) => (b.height || 0) - (a.height || 0) || (b.audioBitrate || 0) - (a.audioBitrate || 0))
        .reduce<Array<{
          itag: number;
          label: string;
          container: string;
          qualityLabel: string;
          hasVideo: boolean;
          hasAudio: boolean;
          approxSizeBytes?: number;
        }>>((acc, f: VideoFormat) => {
          const qualityLabel = f.qualityLabel || (f.audioBitrate ? `${f.audioBitrate} kbps` : 'Standard');
          const key = `${f.hasVideo}-${f.hasAudio}-${qualityLabel}-${f.container}`;
          if (seenLabels.has(key)) return acc;
          seenLabels.add(key);

          const typeLabel = f.hasVideo && f.hasAudio
            ? `Video + Audio (${f.container.toUpperCase()})`
            : f.hasVideo
              ? `Video (${f.container.toUpperCase()}, ohne Ton)`
              : `Nur Audio (${f.container.toUpperCase()})`;

          acc.push({
            itag: f.itag,
            label: `${qualityLabel} · ${typeLabel}`,
            container: f.container || 'mp4',
            qualityLabel,
            hasVideo: f.hasVideo,
            hasAudio: f.hasAudio,
            approxSizeBytes: f.contentLength ? Number(f.contentLength) : undefined,
          });
          return acc;
        }, [])
        .slice(0, 12);

      const bestThumb = details.thumbnails?.[details.thumbnails.length - 1]?.url || '';

      res.json({
        videoId: details.id,
        title: details.title,
        author: details.author?.name || 'Unbekannt',
        durationSeconds: Number(details.lengthSeconds || 0),
        thumbnailUrl: bestThumb,
        viewCount: String(details.viewCount || '0'),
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
          const ff = spawn('ffmpeg', [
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

      const chosenFormat = itagParam
        ? info.formats.find((f: VideoFormat) => f.itag === itagParam && !f.isDrm)
        : chooseFormat(info.formats, {
            quality: Quality.Highest,
            filter: {hasAudio: true, hasVideo: true},
          });

      if (!chosenFormat) {
        res.status(404).json({error: 'Gewähltes Format nicht verfügbar.'});
        return;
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

  // 6. Video Upscaler (Anime4K-inspired multi-stage filter pipeline + HQx + CAS)
  app.post('/api/video/upscale', upload.single('file'), async (req: Request, res: Response) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({error: 'Kein Video hochgeladen.'});
      return;
    }

    const parsed = upscaleSchema.safeParse(req.body);
    if (!parsed.success) {
      await safeUnlink(file.path);
      res.status(400).json({error: 'Ungültige Upscale-Einstellungen.'});
      return;
    }

    const opts = parsed.data;
    const outputPath = path.join(OUTPUT_DIR, `${crypto.randomUUID()}.mp4`);
    const filters: string[] = [];

    // Stage 1: Denoise / Artifact cleanup
    if (opts.denoise > 0.05) {
      if (opts.mode === 'anime4k_b') {
        const thresh = (0.02 + opts.denoise * 0.06).toFixed(3);
        filters.push(`atadenoise=0a=${thresh}:0b=${thresh}`);
      } else {
        const thresh = (0.015 + opts.denoise * 0.04).toFixed(3);
        filters.push(`atadenoise=0a=${thresh}:0b=${thresh}`);
      }
    }

    // Stage 2: Spatial Upscale
    const scaleExpr =
      opts.scale === '2x'
        ? 'iw*2:ih*2'
        : opts.scale === '1080p'
          ? '-2:1080'
          : '-2:2160';

    if (opts.mode === 'pixel_hqx') {
      filters.push('hqx=2');
      if (opts.scale !== '2x') {
        filters.push(`scale=${scaleExpr}:flags=neighbor`);
      }
    } else if (opts.mode === 'anime4k_b') {
      filters.push(`scale=${scaleExpr}:flags=spline+accurate_rnd`);
    } else {
      filters.push(`scale=${scaleExpr}:flags=lanczos+accurate_rnd`);
    }

    // Stage 3: Edge Enhancement, Line Thinning / Contrast Adaptive Sharpening
    const casStrength = Math.min(1, Math.max(0.05, opts.sharpness * 0.68)).toFixed(2);
    if (opts.mode === 'anime4k_a') {
      filters.push(`cas=strength=${casStrength}`);
      if (opts.lineWeight > 0.05) {
        const lumaAmount = (0.3 + opts.lineWeight * 1.1).toFixed(2);
        filters.push(`unsharp=5:5:${lumaAmount}:3:3:0.2`);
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

    const vCodec = opts.codec === 'h265' ? 'libx265' : 'libx264';
    const args: string[] = [
      '-y',
      '-i', file.path,
      '-vf', filters.join(','),
      '-c:v', vCodec,
      '-preset', 'fast',
      '-crf', String(opts.crf),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'copy',
      '-movflags', '+faststart',
      outputPath,
    ];

    try {
      await runFfmpeg(args);
      const outName = sanitizeDownloadFilename(`${path.basename(file.originalname, path.extname(file.originalname))}_${opts.mode}_${opts.scale}`, 'mp4');
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
      res.setHeader('Content-Disposition', `attachment; filename="${outName}"`);
      res.sendFile(outputPath, async () => {
        await safeUnlink(file.path);
        await safeUnlink(outputPath);
      });
    } catch (err) {
      await safeUnlink(file.path);
      await safeUnlink(outputPath);
      res.status(500).json({error: err instanceof Error ? err.message : 'Video-Upscaling fehlgeschlagen.'});
    }
  });

  // 7. Video Schnittstudio Renderer (Multi-clip cutting, transitions, aspect ratio, filter, ASS subtitles & popups)
  app.post('/api/video/edit', upload.array('files', 20), async (req: Request, res: Response) => {
    const uploadedFiles = (req.files as Express.Multer.File[] | undefined) || [];
    const cleanupAll = async () => {
      await Promise.all(uploadedFiles.map((f) => safeUnlink(f.path)));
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
            const {stdout} = await execFileAsync('ffprobe', [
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

      // Compute total timeline duration
      let totalDuration = 0.5;
      project.clips.forEach((c) => {
        const dur = Math.max(0.1, (c.trimEnd - c.trimStart) / Math.max(0.5, c.speed));
        totalDuration = Math.max(totalDuration, c.startSec + dur);
      });
      project.audioClips.forEach((c) => {
        const dur = Math.max(0.1, (c.trimEnd - c.trimStart) / Math.max(0.5, c.speed));
        totalDuration = Math.max(totalDuration, c.startSec + dur);
      });

      // Base black video canvas for full timeline
      filterParts.push(`color=c=black:s=${width}x${height}:r=${project.fps}:d=${totalDuration.toFixed(3)}[vbase0]`);
      let currentV = 'vbase0';
      let vStageIdx = 0;

      // Render visible video tracks bottom-to-top (track order in payload: V1 first, V2 on top, etc.)
      const videoTracks = project.tracks.filter((t) => t.kind === 'video' && t.visible);
      let clipTagSeq = 0;

      for (const track of videoTracks) {
        const trackClips = project.clips
          .filter((c) => c.trackId === track.id)
          .slice()
          .sort((a, b) => a.startSec - b.startSec);

        if (trackClips.length === 0) continue;

        // Build individual scaled clip nodes first
        const prepared = trackClips.map((clip) => {
          const id = clipTagSeq++;
          const rawDur = Math.max(0.1, clip.trimEnd - clip.trimStart);
          const speed = Math.min(2, Math.max(0.5, clip.speed));
          const dur = rawDur / speed;
          const inIdx = clip.fileIndex;
          const vTrim = `[${inIdx}:v]trim=start=${clip.trimStart.toFixed(3)}:end=${clip.trimEnd.toFixed(3)},setpts=(PTS-STARTPTS)/${speed.toFixed(4)},fps=${project.fps},setsar=1`;
          const tag = `vc_${id}`;

          if (clip.scalePct < 99) {
            const boxW = Math.max(16, Math.round((width * clip.scalePct) / 100 / 2) * 2);
            const boxH = Math.max(16, Math.round((height * clip.scalePct) / 100 / 2) * 2);
            filterParts.push(
              `${vTrim},scale=${boxW}:${boxH}:force_original_aspect_ratio=decrease${
                clip.opacity < 0.99
                  ? `,format=yuva420p,colorchannelmixer=aa=${clip.opacity.toFixed(2)}`
                  : ''
              }[${tag}]`,
            );
          } else {
            const alphaTail =
              clip.opacity < 0.99
                ? `,format=yuva420p,colorchannelmixer=aa=${clip.opacity.toFixed(2)}`
                : '';

            if (project.fitMode === 'contain') {
              filterParts.push(
                `${vTrim},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black${alphaTail}[${tag}]`,
              );
            } else if (project.fitMode === 'blur-bg') {
              filterParts.push(`${vTrim},split=2[vbg_${id}][vfg_${id}]`);
              filterParts.push(
                `[vbg_${id}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=18,eq=brightness=-0.12[vbgb_${id}]`,
              );
              filterParts.push(
                `[vfg_${id}]scale=${width}:${height}:force_original_aspect_ratio=decrease[vfgb_${id}]`,
              );
              filterParts.push(`[vbgb_${id}][vfgb_${id}]overlay=(W-w)/2:(H-h)/2${alphaTail}[${tag}]`);
            } else {
              filterParts.push(
                `${vTrim},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}${alphaTail}[${tag}]`,
              );
            }
          }

          return {clip, dur, tag, endSec: clip.startSec + dur};
        });

        // Group full-frame contiguous/overlapping clips on the same track with xfade transitions
        let i = 0;
        while (i < prepared.length) {
          let chainTag = prepared[i].tag;
          const chainStart = prepared[i].clip.startSec;
          let chainDur = prepared[i].dur;
          const isFullFrame = prepared[i].clip.scalePct >= 99;
          const xPct = prepared[i].clip.xPct;
          const yPct = prepared[i].clip.yPct;

          while (
            isFullFrame &&
            i + 1 < prepared.length &&
            prepared[i + 1].clip.scalePct >= 99 &&
            prepared[i].clip.transitionOut !== 'none' &&
            prepared[i + 1].clip.startSec <= chainStart + chainDur + 0.08
          ) {
            const cur = prepared[i];
            const nxt = prepared[i + 1];
            const overlap = Math.max(0, chainStart + chainDur - nxt.clip.startSec);
            const tDur = Math.max(
              0.1,
              Math.min(
                overlap > 0.08 ? overlap : cur.clip.transitionDuration,
                chainDur - 0.05,
                nxt.dur - 0.05,
              ),
            );
            const offset = Math.max(0, chainDur - tDur);
            const mergedTag = `xchain_${clipTagSeq++}`;
            filterParts.push(
              `[${chainTag}][${nxt.tag}]xfade=transition=${cur.clip.transitionOut}:duration=${tDur.toFixed(3)}:offset=${offset.toFixed(3)}[${mergedTag}]`,
            );
            chainTag = mergedTag;
            chainDur = chainDur + nxt.dur - tDur;
            i++;
          }

          const chainEnd = chainStart + chainDur;
          const shiftedTag = `vshift_${vStageIdx}`;
          const nextBase = `vbase_${++vStageIdx}`;

          filterParts.push(
            `[${chainTag}]setpts=PTS-STARTPTS+${chainStart.toFixed(3)}/TB[${shiftedTag}]`,
          );

          const ox = isFullFrame ? '0' : `(${width}*${(xPct / 100).toFixed(3)}-w/2)`;
          const oy = isFullFrame ? '0' : `(${height}*${(yPct / 100).toFixed(3)}-h/2)`;

          filterParts.push(
            `[${currentV}][${shiftedTag}]overlay=x=${ox}:y=${oy}:enable='between(t,${chainStart.toFixed(3)},${chainEnd.toFixed(3)})':eof_action=pass[${nextBase}]`,
          );
          currentV = nextBase;
          i++;
        }
      }

      // Build Multi-Track Audio Mix (base silence + all audible video clips + all audible audio clips)
      filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${totalDuration.toFixed(3)}[abase]`);
      const audioTags: string[] = ['[abase]'];
      let audSeq = 0;

      for (const clip of project.clips) {
        if (!isTrackAudible(clip.trackId) || clip.muted || clip.volume <= 0.01) continue;
        if (!fileHasAudio[clip.fileIndex]) continue;
        const speed = Math.min(2, Math.max(0.5, clip.speed));
        const delayMs = Math.max(0, Math.round(clip.startSec * 1000));
        const tag = `audv_${audSeq++}`;
        filterParts.push(
          `[${clip.fileIndex}:a]atrim=start=${clip.trimStart.toFixed(3)}:end=${clip.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${speed.toFixed(4)},volume=${clip.volume.toFixed(2)},aformat=sample_rates=44100:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[${tag}]`,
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

      const args: string[] = ['-y'];
      uploadedFiles.forEach((file) => {
        args.push('-i', file.path);
      });
      args.push(
        '-filter_complex', filterParts.join(';'),
        '-map', '[vout]',
        '-map', '[aout]',
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        outputPath,
      );

      await runFfmpeg(args);
      const stat = await fsp.stat(outputPath);
      res.setHeader('X-Output-Size', String(stat.size));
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

  // 8. 3D Animation Studio — LLM Rig Animation Script Generator (Gemini)
  app.post('/api/3d/animate-script', async (req: Request, res: Response) => {
    const parsed = aiAnimateRigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Ungültige Rig- oder Prompt-Daten für die KI-Animation.'});
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY ist nicht konfiguriert. Bitte API-Key in Settings > Secrets hinterlegen.',
      });
      return;
    }

    const {prompt, durationSec, loop, modelLabel, rigMappings, currentScript} = parsed.data;
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const rigGlossary = rigMappings
      .map(
        (b) =>
          `- semanticName: "${b.semanticName}" (rawBone: "${b.rawName}", parent: ${b.parentRawName || 'root'}) — Erklärung: ${b.description || 'Keine Beschreibung hinterlegt'}`,
      )
      .join('\n');

    const systemInstruction = `Du bist ein erfahrener 3D-Character-Animator und VFX Technical Director.
Deine Aufgabe ist es, ein sauberes, direkt ausführbares VSA-Animationsscript (JSON) für ein 3D-Rig zu erzeugen.

WICHTIGE REGELN FÜR SZENE, KONTAKT-DISTANZEN & SCRIPT-FORMAT:
1. FIGUREN-DIMENSIONEN & EXAKTE KONTAKT-ABSTÄNDE (DAMIT SCHLÄGE WIRKLICH TREFFEN!):
   - Körpermaße: Höhe 1.80m | Schulter-Höhe 1.45m | Brustkorb-Front z=+0.11m (y≈1.38m) | Kopf-Zentrum y≈1.70m | Schultern bei x=±0.23m | Armlänge 0.61m | Beinlänge 0.92m.
   - Bei zwei Figuren (Modell A links nach +X, Modell B rechts nach -X) bestimmt "layout.dist" bzw. Track "DIST" den exakten Zentrum-zu-Zentrum-Abstand:
     * NICHT < 0.68m (sonst clippen die Körper ineinander)!
     * Direkter Faust-Treffer (Brust/Kopf): 0.72 - 0.80m | Unterarm-Block: 0.96 - 1.04m | Faust-gegen-Faust Clash (gestreckt, Treffpunkt x=0): 1.38 - 1.44m | Tritt-Treffer: 0.78 - 0.90m | Kampf-Guard: 1.25 - 1.40m | Knockback: 1.55 - 2.20m | Kugelhagel: 2.60 - 3.80m.
   - PRÄZISES ZIELEN AUF DIE MITTE (z=0) & TREFFERHÖHE:
     * Vorbeuge-Summe (huefte+wirbelsaeule+brustkorb rot X) moderat halten (~+10..+18°, NICHT +45°); Brust-Treffer: oberarm rot X=-94..-102° | Kopf-Treffer: oberarm rot X=-116..-124°, unterarm rot X=-6°.
     * Seitliche Zentrierung (Summe brustkorb rot Y + oberarm rot Z ≈ 20..26°): Rechter Schlag -> brustkorb rot Y=+14..+18° + rechter_oberarm rot Z=+8..+12° | Linker Schlag -> brustkorb rot Y=-14..-18° + linker_oberarm rot Z=-8..-12°.
     * Rückstoß-Timing: Verteidiger steht beim Treffer-Keyframe noch aufrecht und schnellt erst ~0.16s danach zurück.
   - Nutze für Kampf-Annäherung bevorzugt Track target="DIST" (mit keyframes [{t, pos:[meter,0,0]}]) und "A.root"/"B.root", sowie "huefte.pos" nur für Höhe (dy) statt großer Z-Verschiebung.
2. BONE-TRACKS & SMOOTHING:
   - Verwende in "tracks[].target" und "particles[].target" (sofern nicht "world", "DIST", "A.root", "B.root") ausschließlich die exakten "semanticName"-Werte aus dem Rig-Wörterbuch!
   - "rot": [rx, ry, rz] sind RELATIVE Euler-Winkel in GRAD bezogen auf die Ruhepose.
   - "pos": [dx, dy, dz] ist optional für Wurzel-/Hüft-Verschiebung in Metern.
   - Wenn eine Figur beim Kugelhagel unerschütterlich stehen bleiben soll ("nicht mal zucken"), lasse ihre Bone-Tracks weg oder halte sie konstant (0,0,0).
   - Nutze "smoothing": 0.85 (0..1) und "easing": "smooth" für flüssige C1-Catmull-Rom-Sequenzen statt abgehackter Einzel-Keyframes.
3. TEMPORÄRE 3D-OBJEKTE ("objects"):
   - Für Explosionen aus Sphären, Schockwellen-Ringe (shape="torus"), Energiekugeln oder Cluster (count=12..30, speed=2..5, scaleStart/scaleEnd, opacityStart=1, opacityEnd=0, additive=true, emissiveIntensity=1.5..3).
4. MASSEN-OBJEKTE & KOLLISION ("swarms"):
   - Für Kugelhagel, Geschosssalven oder Splitterregen bis 600 Objekte gleichzeitig!
   - Beispiel Kugelhagel auf Modell A: shape="bullet" oder "sphere", from="@0,1.3,3.5", to="A", pattern="stream", count=180..300, speed=14..20, radius=0.04..0.07, spreadDeg=10..14, hit="both" (prallt mit Funken ab UND zerschellt in 3D-Splitter!), collide="A", shardsPerHit=5..8.
5. Wenn "loop": true ist, sollten Start- und End-Keyframe möglichst nahtlos ineinander übergehen.
6. Antworte ausschließlich mit dem strukturierten JSON gemäß Schema.`;

    const userPrompt = [
      `Modell: ${modelLabel}`,
      `Gewünschte Dauer: ${durationSec} Sekunden, Loop: ${loop ? 'ja' : 'nein'}`,
      `Anweisung des Nutzers: ${prompt}`,
      '',
      'Rig-Wörterbuch (Zugewiesene Namen & Erklärungen):',
      rigGlossary,
      currentScript
        ? `\nOptionaler aktueller Script-Kontext (zum Erweitern/Anpassen falls gewünscht):\n${JSON.stringify(currentScript).slice(0, 2500)}`
        : '',
    ].join('\n');

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userPrompt,
        config: {
          systemInstruction,
          thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              notes: {
                type: Type.STRING,
                description: 'Kurze deutsche Erklärung der erzeugten Animation, Positionierung und Effekte.',
              },
              script: {
                type: Type.OBJECT,
                properties: {
                  name: {type: Type.STRING},
                  durationSec: {type: Type.NUMBER},
                  loop: {type: Type.BOOLEAN},
                  smoothing: {type: Type.NUMBER},
                  layout: {
                    type: Type.OBJECT,
                    properties: {
                      dist: {type: Type.NUMBER},
                      actorA: {
                        type: Type.OBJECT,
                        properties: {
                          pos: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                          rotYDeg: {type: Type.NUMBER},
                          face: {type: Type.STRING},
                        },
                        required: ['pos'],
                      },
                      actorB: {
                        type: Type.OBJECT,
                        properties: {
                          pos: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                          rotYDeg: {type: Type.NUMBER},
                          face: {type: Type.STRING},
                        },
                        required: ['pos'],
                      },
                    },
                  },
                  tracks: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        target: {type: Type.STRING},
                        easing: {type: Type.STRING},
                        keyframes: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              t: {type: Type.NUMBER},
                              rot: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                              pos: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                              scale: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                            },
                            required: ['t'],
                          },
                        },
                      },
                      required: ['target', 'keyframes'],
                    },
                  },
                  particles: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        t: {type: Type.NUMBER},
                        target: {type: Type.STRING},
                        preset: {type: Type.STRING},
                        count: {type: Type.INTEGER},
                        color: {type: Type.STRING},
                      },
                      required: ['t', 'target', 'preset', 'count', 'color'],
                    },
                  },
                  objects: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: {type: Type.STRING},
                        shape: {type: Type.STRING},
                        tStart: {type: Type.NUMBER},
                        tEnd: {type: Type.NUMBER},
                        anchor: {type: Type.STRING},
                        offset: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                        radius: {type: Type.NUMBER},
                        scaleStart: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                        scaleEnd: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                        opacityStart: {type: Type.NUMBER},
                        opacityEnd: {type: Type.NUMBER},
                        color: {type: Type.STRING},
                        colorEnd: {type: Type.STRING},
                        emissiveIntensity: {type: Type.NUMBER},
                        gravity: {type: Type.NUMBER},
                        rotDeg: {type: Type.ARRAY, items: {type: Type.NUMBER}},
                        additive: {type: Type.BOOLEAN},
                        count: {type: Type.INTEGER},
                        speed: {type: Type.NUMBER},
                        spreadDeg: {type: Type.NUMBER},
                      },
                      required: ['id', 'shape', 'tStart', 'tEnd', 'anchor', 'radius', 'color'],
                    },
                  },
                  swarms: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: {type: Type.STRING},
                        shape: {type: Type.STRING},
                        tStart: {type: Type.NUMBER},
                        tEnd: {type: Type.NUMBER},
                        from: {type: Type.STRING},
                        to: {type: Type.STRING},
                        pattern: {type: Type.STRING},
                        count: {type: Type.INTEGER},
                        speed: {type: Type.NUMBER},
                        radius: {type: Type.NUMBER},
                        spreadDeg: {type: Type.NUMBER},
                        gravity: {type: Type.NUMBER},
                        hit: {type: Type.STRING},
                        collide: {type: Type.STRING},
                        color: {type: Type.STRING},
                        emissiveIntensity: {type: Type.NUMBER},
                        lifetime: {type: Type.NUMBER},
                        shardsPerHit: {type: Type.INTEGER},
                      },
                      required: ['id', 'shape', 'tStart', 'tEnd', 'from', 'to', 'pattern', 'count', 'speed', 'radius', 'hit', 'collide', 'color'],
                    },
                  },
                },
                required: ['name', 'durationSec', 'loop', 'tracks', 'particles'],
              },
            },
            required: ['notes', 'script'],
          },
        },
      });

      const rawJson = (response.text ?? '{}').trim();
      const decoded = JSON.parse(rawJson) as Record<string, unknown>;
      // Sanitize partial arrays/enums returned by model before strict Zod parse
      const rawScript = (decoded.script as Record<string, unknown>) || {};
      const rawTracks = Array.isArray(rawScript.tracks) ? rawScript.tracks : [];
      const sanitizedTracks = rawTracks
        .filter((tr): tr is Record<string, unknown> => Boolean(tr && typeof tr === 'object'))
        .map((tr) => ({
          target: String(tr.target || ''),
          easing: ['linear', 'easeIn', 'easeOut', 'easeInOut', 'bounce', 'smooth'].includes(String(tr.easing))
            ? String(tr.easing)
            : 'smooth',
          keyframes: (Array.isArray(tr.keyframes) ? tr.keyframes : [])
            .filter((kf): kf is Record<string, unknown> => Boolean(kf && typeof kf === 'object'))
            .map((kf) => ({
              t: Math.max(0, Math.min(30, Number(kf.t ?? 0))),
              ...(Array.isArray(kf.rot) && kf.rot.length >= 3
                ? {rot: [Number(kf.rot[0]), Number(kf.rot[1]), Number(kf.rot[2])] as [number, number, number]}
                : {}),
              ...(Array.isArray(kf.pos) && kf.pos.length >= 3
                ? {pos: [Number(kf.pos[0]), Number(kf.pos[1]), Number(kf.pos[2])] as [number, number, number]}
                : {}),
              ...(Array.isArray(kf.scale) && kf.scale.length >= 3
                ? {scale: [Number(kf.scale[0]), Number(kf.scale[1]), Number(kf.scale[2])] as [number, number, number]}
                : {}),
            }))
            .sort((a, b) => a.t - b.t),
        }))
        .filter((tr) => tr.target.length > 0 && tr.keyframes.length > 0);

      const rawParticles = Array.isArray(rawScript.particles) ? rawScript.particles : [];
      const sanitizedParticles = rawParticles
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p) => ({
          t: Math.max(0, Math.min(30, Number(p.t ?? 0))),
          target: String(p.target || 'world'),
          preset: ['sparks', 'smoke', 'aura', 'ember', 'snow'].includes(String(p.preset))
            ? String(p.preset)
            : 'sparks',
          count: Math.max(4, Math.min(300, Math.round(Number(p.count ?? 28)))),
          color: /^#[0-9a-fA-F]{6}$/.test(String(p.color || '')) ? String(p.color) : '#ffffff',
        }));

      const rawLayout = rawScript.layout && typeof rawScript.layout === 'object'
        ? (rawScript.layout as Record<string, unknown>)
        : null;
      const sanitizeActorPlacement = (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return undefined;
        const r = raw as Record<string, unknown>;
        if (!Array.isArray(r.pos) || r.pos.length < 3) return undefined;
        const faceRaw = String(r.face || '').toUpperCase();
        return {
          pos: [Number(r.pos[0]) || 0, Number(r.pos[1]) || 0, Number(r.pos[2]) || 0] as [number, number, number],
          ...(r.rotYDeg !== undefined && Number.isFinite(Number(r.rotYDeg)) ? {rotYDeg: Number(r.rotYDeg)} : {}),
          ...(faceRaw === 'A' || faceRaw === 'B' ? {face: faceRaw as 'A' | 'B'} : {}),
        };
      };
      const sanitizedLayout = rawLayout
        ? {
            ...(rawLayout.dist !== undefined && Number.isFinite(Number(rawLayout.dist))
              ? {dist: Math.max(0.25, Math.min(16, Number(rawLayout.dist)))}
              : {}),
            ...(sanitizeActorPlacement(rawLayout.actorA) ? {actorA: sanitizeActorPlacement(rawLayout.actorA)} : {}),
            ...(sanitizeActorPlacement(rawLayout.actorB) ? {actorB: sanitizeActorPlacement(rawLayout.actorB)} : {}),
          }
        : undefined;

      const rawObjects = Array.isArray(rawScript.objects) ? rawScript.objects : [];
      const sanitizedObjects = rawObjects
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
        .map((o, idx) => {
          const t0 = Math.max(0, Math.min(29.8, Number(o.tStart ?? 0)));
          const t1 = Math.max(t0 + 0.05, Math.min(30, Number(o.tEnd ?? t0 + 1)));
          const toNum3 = (val: unknown): [number, number, number] | undefined =>
            Array.isArray(val) && val.length >= 3
              ? [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0]
              : undefined;
          const shapeStr = String(o.shape || 'sphere').toLowerCase();
          return {
            id: String(o.id || `obj_${idx + 1}`).slice(0, 64),
            shape: ['sphere', 'box', 'cylinder', 'cone', 'torus', 'icosahedron'].includes(shapeStr)
              ? shapeStr
              : 'sphere',
            tStart: t0,
            tEnd: t1,
            anchor: String(o.anchor || 'world').slice(0, 120),
            ...(toNum3(o.offset) ? {offset: toNum3(o.offset)} : {}),
            radius: Math.max(0.01, Math.min(8, Number(o.radius ?? 0.25))),
            ...(toNum3(o.scaleStart) ? {scaleStart: toNum3(o.scaleStart)} : {}),
            ...(toNum3(o.scaleEnd) ? {scaleEnd: toNum3(o.scaleEnd)} : {}),
            ...(o.opacityStart !== undefined ? {opacityStart: Math.max(0, Math.min(1, Number(o.opacityStart)))} : {}),
            ...(o.opacityEnd !== undefined ? {opacityEnd: Math.max(0, Math.min(1, Number(o.opacityEnd)))} : {}),
            color: /^#[0-9a-fA-F]{6}$/.test(String(o.color || '')) ? String(o.color) : '#ffffff',
            ...( /^#[0-9a-fA-F]{6}$/.test(String(o.colorEnd || '')) ? {colorEnd: String(o.colorEnd)} : {}),
            ...(o.emissiveIntensity !== undefined
              ? {emissiveIntensity: Math.max(0, Math.min(5, Number(o.emissiveIntensity)))}
              : {}),
            ...(o.gravity !== undefined ? {gravity: Math.max(-30, Math.min(30, Number(o.gravity)))} : {}),
            ...(toNum3(o.rotDeg) ? {rotDeg: toNum3(o.rotDeg)} : {}),
            ...(typeof o.additive === 'boolean' ? {additive: o.additive} : {}),
            ...(o.count !== undefined ? {count: Math.max(1, Math.min(60, Math.round(Number(o.count) || 1)))} : {}),
            ...(o.speed !== undefined ? {speed: Math.max(0, Math.min(40, Number(o.speed)))} : {}),
            ...(o.spreadDeg !== undefined ? {spreadDeg: Math.max(0, Math.min(180, Number(o.spreadDeg)))} : {}),
          };
        });

      const rawSwarms = Array.isArray(rawScript.swarms) ? rawScript.swarms : [];
      const sanitizedSwarms = rawSwarms
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => {
          const t0 = Math.max(0, Math.min(29.8, Number(s.tStart ?? 0)));
          const t1 = Math.max(t0 + 0.05, Math.min(30, Number(s.tEnd ?? t0 + 2)));
          const shapeStr = String(s.shape || 'bullet').toLowerCase();
          const patStr = String(s.pattern || 'stream').toLowerCase();
          const hitStr = String(s.hit || 'both').toLowerCase();
          const colTarget = String(s.collide || 'A').toUpperCase();
          return {
            id: String(s.id || `swarm_${idx + 1}`).slice(0, 64),
            shape: ['sphere', 'bullet', 'box', 'cone', 'icosahedron'].includes(shapeStr) ? shapeStr : 'bullet',
            tStart: t0,
            tEnd: t1,
            from: String(s.from || '@0,1.3,3.2').slice(0, 120),
            to: String(s.to || 'A').slice(0, 120),
            pattern: ['stream', 'burst', 'rain', 'ring'].includes(patStr) ? patStr : 'stream',
            count: Math.max(1, Math.min(600, Math.round(Number(s.count ?? 120)))),
            speed: Math.max(0.5, Math.min(80, Number(s.speed ?? 14))),
            radius: Math.max(0.01, Math.min(1, Number(s.radius ?? 0.045))),
            spreadDeg: Math.max(0, Math.min(180, Number(s.spreadDeg ?? 10))),
            gravity: Math.max(-30, Math.min(30, Number(s.gravity ?? 0.8))),
            hit: ['none', 'ricochet', 'shatter', 'both'].includes(hitStr) ? hitStr : 'both',
            collide: ['NONE', 'GROUND', 'A', 'B', 'AB'].includes(colTarget)
              ? colTarget === 'GROUND'
                ? 'ground'
                : colTarget === 'NONE'
                  ? 'none'
                  : colTarget
              : 'A',
            color: /^#[0-9a-fA-F]{6}$/.test(String(s.color || '')) ? String(s.color) : '#facc15',
            ...(s.emissiveIntensity !== undefined
              ? {emissiveIntensity: Math.max(0, Math.min(5, Number(s.emissiveIntensity)))}
              : {}),
            lifetime: Math.max(0.2, Math.min(12, Number(s.lifetime ?? 2.2))),
            shardsPerHit: Math.max(1, Math.min(16, Math.round(Number(s.shardsPerHit ?? 5)))),
            restitution: Math.max(0.1, Math.min(0.95, Number(s.restitution ?? 0.62))),
          };
        });

      const validated = rigAnimationScriptResponseSchema.parse({
        notes: typeof decoded.notes === 'string' ? decoded.notes : 'KI-Animationsscript generiert.',
        script: {
          name: String(rawScript.name || prompt.slice(0, 48) || 'KI Animation'),
          durationSec: Math.max(0.4, Math.min(30, Number(rawScript.durationSec || durationSec))),
          loop: typeof rawScript.loop === 'boolean' ? rawScript.loop : loop,
          ...(rawScript.smoothing !== undefined && Number.isFinite(Number(rawScript.smoothing))
            ? {smoothing: Math.max(0, Math.min(1, Number(rawScript.smoothing)))}
            : {smoothing: 0.85}),
          ...(sanitizedLayout && Object.keys(sanitizedLayout).length > 0 ? {layout: sanitizedLayout} : {}),
          tracks: sanitizedTracks,
          particles: sanitizedParticles,
          ...(sanitizedObjects.length > 0 ? {objects: sanitizedObjects} : {}),
          ...(sanitizedSwarms.length > 0 ? {swarms: sanitizedSwarms} : {}),
        },
      });

      res.json(validated);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'KI-Animationsscript fehlgeschlagen.';
      res.status(502).json({error: message});
    }
  });

  // 9. Texture Generator (Procedural PBR / Stylized / Cartoon / Anime + True H+V Seamless + PNG/WebP)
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
      res.json({
        albedoDataUrl: `data:${result.albedoMime};base64,${result.albedoBuffer.toString('base64')}`,
        bumpDataUrl: `data:image/png;base64,${result.bumpPngBuffer.toString('base64')}`,
        roughnessDataUrl: `data:image/png;base64,${result.roughnessPngBuffer.toString('base64')}`,
        width: result.width,
        height: result.height,
        format: opts.exportFormat,
        seamless: opts.seamless,
        style: opts.style,
        resolvedColors: result.resolvedColors,
      });
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Textur-Synthese fehlgeschlagen.'});
    }
  });

  // 10. Image-to-Seamless Texture Processor (4-Quadrant Toroidal Blending + Style Quantization)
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
      res.json({
        albedoDataUrl: `data:${result.albedoMime};base64,${result.albedoBuffer.toString('base64')}`,
        bumpDataUrl: `data:image/png;base64,${result.bumpPngBuffer.toString('base64')}`,
        roughnessDataUrl: `data:image/png;base64,${result.roughnessPngBuffer.toString('base64')}`,
        width: result.width,
        height: result.height,
        format: opts.exportFormat,
        seamless: opts.seamless,
        style: opts.style,
        resolvedColors: result.resolvedColors,
      });
    } catch (err) {
      res.status(500).json({error: err instanceof Error ? err.message : 'Bildverarbeitung fehlgeschlagen.'});
    } finally {
      await safeUnlink(file.path);
    }
  });

  // 11. Texture Format Export (PNG / WebP Download via Sharp)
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

  // Error handler for multer & unexpected errors
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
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

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  console.log(`VS Command Center listening on http://${host}:${boundPort}`);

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
