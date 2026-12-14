import {execFile, spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import type {GpuAccelerationInfo, GpuPreference, RenderJobProgress} from '../src/shared/types';

const execFileAsync = promisify(execFile);

export const MAX_UPLOAD_FILE_BYTES = 16 * 1024 * 1024 * 1024; // 16 GiB per file
export const RECOMMENDED_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB per chunk (safe under 32 MiB proxy caps)
export const MAX_SINGLE_CHUNK_BYTES = 24 * 1024 * 1024; // 24 MiB hard cap per chunk
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(id: string): boolean {
  return UUID_V4_RE.test(id);
}

export function assertConfinedPath(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Ungültiger Dateipfad.');
  }
  return resolvedTarget;
}

async function listCompiledEncoders(ffmpegBin: string): Promise<Set<string>> {
  try {
    const {stdout} = await execFileAsync(ffmpegBin, ['-hide_banner', '-encoders'], {
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const set = new Set<string>();
    const names = [
      'h264_nvenc', 'hevc_nvenc',
      'h264_amf', 'hevc_amf',
      'h264_qsv', 'hevc_qsv',
      'h264_videotoolbox', 'hevc_videotoolbox',
      'h264_vaapi', 'hevc_vaapi',
    ];
    for (const enc of names) {
      if (stdout.includes(enc)) set.add(enc);
    }
    return set;
  } catch {
    return new Set();
  }
}

export async function binaryHasHardwareEncoders(ffmpegBin: string): Promise<boolean> {
  const encs = await listCompiledEncoders(ffmpegBin);
  return encs.size > 0;
}

async function testEncoderWorks(ffmpegBin: string, encoder: string): Promise<boolean> {
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (encoder.endsWith('_vaapi')) {
    if (!fs.existsSync('/dev/dri/renderD128')) return false;
    args.push('-vaapi_device', '/dev/dri/renderD128');
  }
  args.push(
    '-f', 'lavfi',
    '-i', 'color=c=black:s=256x256:d=0.05:r=24',
    '-frames:v', '1',
  );
  if (encoder.endsWith('_vaapi')) {
    args.push('-vf', 'format=nv12,hwupload');
  } else if (encoder.endsWith('_qsv')) {
    args.push('-pix_fmt', 'nv12');
  } else {
    args.push('-pix_fmt', 'yuv420p');
  }
  args.push('-c:v', encoder, '-f', 'null', '-');

  try {
    await execFileAsync(ffmpegBin, args, {timeout: 4500});
    return true;
  } catch {
    return false;
  }
}

async function testFilterPipeline(ffmpegBin: string, preInputArgs: string[], vf: string, encoder: string): Promise<boolean> {
  const args: string[] = [
    '-hide_banner',
    '-loglevel', 'error',
    ...preInputArgs,
    '-f', 'lavfi',
    '-i', 'color=c=black:s=256x256:d=0.05:r=24',
    '-frames:v', '1',
    '-vf', vf,
    '-c:v', encoder,
    '-f', 'null', '-',
  ];
  try {
    await execFileAsync(ffmpegBin, args, {timeout: 4500});
    return true;
  } catch {
    return false;
  }
}

export async function probeGpuAcceleration(ffmpegBin: string): Promise<GpuAccelerationInfo> {
  const compiled = await listCompiledEncoders(ffmpegBin);
  const ffmpegHasHwEncoders = compiled.size > 0;

  const probe = async (name: string) => (compiled.has(name) ? testEncoderWorks(ffmpegBin, name) : false);

  const [
    nvH264, nvH265,
    amdH264, amdH265,
    qsvH264, qsvH265,
    vtH264, vtH265,
    vaapiH264, vaapiH265,
  ] = await Promise.all([
    probe('h264_nvenc'), probe('hevc_nvenc'),
    probe('h264_amf'), probe('hevc_amf'),
    probe('h264_qsv'), probe('hevc_qsv'),
    probe('h264_videotoolbox'), probe('hevc_videotoolbox'),
    probe('h264_vaapi'), probe('hevc_vaapi'),
  ]);

  const nvidia = {available: nvH264 || nvH265, h264: nvH264, h265: nvH265};
  const amd = {available: amdH264 || amdH265, h264: amdH264, h265: amdH265};
  const intel = {available: qsvH264 || qsvH265, h264: qsvH264, h265: qsvH265};
  const apple = {available: vtH264 || vtH265, h264: vtH264, h265: vtH265};
  const vaapi = {available: vaapiH264 || vaapiH265, h264: vaapiH264, h265: vaapiH265};

  // Probe GPU & slice-threaded filter capabilities in parallel
  const [cudaScale, openclScale, openclUnsharp, qsvVpp, zscale] = await Promise.all([
    nvidia.available
      ? testFilterPipeline(
          ffmpegBin,
          [],
          'format=nv12,hwupload_cuda,scale_cuda=w=256:h=256:interp_algo=lanczos',
          nvH264 ? 'h264_nvenc' : 'hevc_nvenc',
        )
      : Promise.resolve(false),
    nvidia.available || amd.available || intel.available
      ? testFilterPipeline(
          ffmpegBin,
          ['-init_hw_device', 'opencl=ocl', '-filter_hw_device', 'ocl'],
          'format=nv12,hwupload,scale_opencl=w=256:h=256,hwdownload,format=nv12',
          'libx264',
        )
      : Promise.resolve(false),
    nvidia.available || amd.available || intel.available
      ? testFilterPipeline(
          ffmpegBin,
          ['-init_hw_device', 'opencl=ocl', '-filter_hw_device', 'ocl'],
          'format=nv12,hwupload,unsharp_opencl=lx=3:ly=3:la=0.6,hwdownload,format=nv12',
          'libx264',
        )
      : Promise.resolve(false),
    intel.available
      ? testFilterPipeline(
          ffmpegBin,
          ['-init_hw_device', 'qsv=hw', '-filter_hw_device', 'hw'],
          'format=nv12,hwupload=extra_hw_frames=16,vpp_qsv=w=256:h=256',
          qsvH264 ? 'h264_qsv' : 'hevc_qsv',
        )
      : Promise.resolve(false),
    testFilterPipeline(
      ffmpegBin,
      [],
      'zscale=w=256:h=256:filter=bicubic',
      'libx264',
    ),
  ]);

  let recommended: GpuPreference = 'cpu';
  let activeLabel = 'CPU (Software x264/x265)';

  if (nvidia.available) {
    recommended = 'nvenc';
    activeLabel = cudaScale
      ? 'NVIDIA NVENC + CUDA'
      : openclScale
        ? 'NVIDIA NVENC + OpenCL'
        : 'NVIDIA NVENC';
  } else if (amd.available) {
    recommended = 'amf';
    activeLabel = openclScale || openclUnsharp ? 'AMD AMF + OpenCL' : 'AMD AMF';
  } else if (intel.available) {
    recommended = 'qsv';
    activeLabel = qsvVpp ? 'Intel QuickSync + VPP' : 'Intel QuickSync';
  } else if (apple.available) {
    recommended = 'videotoolbox';
    activeLabel = 'Apple VideoToolbox';
  }

  return {
    available: nvidia.available || amd.available || intel.available || apple.available || vaapi.available,
    recommended,
    activeLabel,
    ffmpegHasHwEncoders,
    nvidia,
    amd,
    intel,
    apple,
    vaapi,
    gpuFilters: {
      cudaScale,
      openclScale,
      openclUnsharp,
      qsvVpp,
      zscale,
    },
  };
}

export interface VideoEncoderPlan {
  primaryArgs: string[];
  primaryLabel: string;
  isHardware: boolean;
  cpuFallbackArgs: string[];
  cpuFallbackLabel: string;
}

function buildCpuArgs(codec: 'h264' | 'h265', crf: number, preset: 'fast' | 'veryfast' = 'fast'): string[] {
  if (codec === 'h265') {
    return ['-c:v', 'libx265', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'];
  }
  return ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p'];
}

export function buildVideoEncoderPlan(
  codec: 'h264' | 'h265',
  crf: number,
  preference: GpuPreference | undefined,
  gpu: GpuAccelerationInfo,
  cpuPreset: 'fast' | 'veryfast' = 'fast',
  hwPreset: 'fast' | 'balanced' = 'balanced',
): VideoEncoderPlan {
  const clampedCrf = Math.max(14, Math.min(36, Math.round(crf)));
  const cpuFallbackArgs = buildCpuArgs(codec, clampedCrf, cpuPreset);
  const cpuFallbackLabel = codec === 'h265' ? 'CPU (libx265)' : 'CPU (libx264)';

  const pref: GpuPreference = preference || 'auto';
  if (pref === 'cpu') {
    return {
      primaryArgs: cpuFallbackArgs,
      primaryLabel: cpuFallbackLabel,
      isHardware: false,
      cpuFallbackArgs,
      cpuFallbackLabel,
    };
  }

  const supports = (vendor: 'nvenc' | 'amf' | 'qsv' | 'videotoolbox'): boolean => {
    if (vendor === 'nvenc') return codec === 'h265' ? gpu.nvidia.h265 : gpu.nvidia.h264;
    if (vendor === 'amf') return codec === 'h265' ? gpu.amd.h265 : gpu.amd.h264;
    if (vendor === 'qsv') return codec === 'h265' ? gpu.intel.h265 : gpu.intel.h264;
    if (vendor === 'videotoolbox') return codec === 'h265' ? gpu.apple.h265 : gpu.apple.h264;
    return false;
  };

  let chosen: 'nvenc' | 'amf' | 'qsv' | 'videotoolbox' | null = null;
  if (pref !== 'auto' && supports(pref)) {
    chosen = pref;
  } else {
    const order: Array<'nvenc' | 'amf' | 'qsv' | 'videotoolbox'> = ['nvenc', 'amf', 'qsv', 'videotoolbox'];
    for (const candidate of order) {
      if (supports(candidate)) {
        chosen = candidate;
        break;
      }
    }
  }

  if (!chosen) {
    return {
      primaryArgs: cpuFallbackArgs,
      primaryLabel: cpuFallbackLabel,
      isHardware: false,
      cpuFallbackArgs,
      cpuFallbackLabel,
    };
  }

  if (chosen === 'nvenc') {
    const enc = codec === 'h265' ? 'hevc_nvenc' : 'h264_nvenc';
    const args =
      hwPreset === 'fast'
        ? ['-c:v', enc, '-preset', 'p1', '-tune', 'll', '-rc', 'vbr', '-cq', String(clampedCrf), '-b:v', '0', '-pix_fmt', 'yuv420p']
        : ['-c:v', enc, '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', String(clampedCrf), '-b:v', '0', '-pix_fmt', 'yuv420p'];
    if (codec === 'h265') args.push('-tag:v', 'hvc1');
    return {
      primaryArgs: args,
      primaryLabel: codec === 'h265' ? 'NVIDIA NVENC (HEVC)' : 'NVIDIA NVENC (H.264)',
      isHardware: true,
      cpuFallbackArgs,
      cpuFallbackLabel,
    };
  }

  if (chosen === 'amf') {
    const enc = codec === 'h265' ? 'hevc_amf' : 'h264_amf';
    const args = [
      '-c:v', enc,
      '-quality', hwPreset === 'fast' ? 'speed' : 'balanced',
      '-rc', 'cqp',
      '-qp_i', String(clampedCrf),
      '-qp_p', String(clampedCrf),
      '-pix_fmt', 'yuv420p',
    ];
    if (codec === 'h265') args.push('-tag:v', 'hvc1');
    return {
      primaryArgs: args,
      primaryLabel: codec === 'h265' ? 'AMD AMF (HEVC)' : 'AMD AMF (H.264)',
      isHardware: true,
      cpuFallbackArgs,
      cpuFallbackLabel,
    };
  }

  if (chosen === 'qsv') {
    const enc = codec === 'h265' ? 'hevc_qsv' : 'h264_qsv';
    const args = [
      '-c:v', enc,
      '-preset', hwPreset === 'fast' ? 'veryfast' : 'medium',
      '-global_quality', String(clampedCrf),
      '-pix_fmt', 'nv12',
    ];
    if (codec === 'h265') args.push('-tag:v', 'hvc1');
    return {
      primaryArgs: args,
      primaryLabel: codec === 'h265' ? 'Intel QSV (HEVC)' : 'Intel QSV (H.264)',
      isHardware: true,
      cpuFallbackArgs,
      cpuFallbackLabel,
    };
  }

  // Apple VideoToolbox
  const enc = codec === 'h265' ? 'hevc_videotoolbox' : 'h264_videotoolbox';
  const vtQuality = Math.max(35, Math.min(88, Math.round(104 - clampedCrf * 1.9)));
  const args = ['-c:v', enc, '-q:v', String(vtQuality), '-pix_fmt', 'yuv420p'];
  if (codec === 'h265') args.push('-tag:v', 'hvc1');
  return {
    primaryArgs: args,
    primaryLabel: codec === 'h265' ? 'Apple VideoToolbox (HEVC)' : 'Apple VideoToolbox (H.264)',
    isHardware: true,
    cpuFallbackArgs,
    cpuFallbackLabel,
  };
}

export interface FfmpegRunProgress {
  progressPct: number;
  fps?: number;
  speed?: string;
  etaSec?: number;
  elapsedSec?: number;
  totalDurationSec?: number;
}

export function runFfmpegTracked(
  ffmpegBin: string,
  args: string[],
  durationSec: number,
  onProgress?: (p: FfmpegRunProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, {shell: false, stdio: ['ignore', 'pipe', 'pipe']});
    const startedAt = Date.now();
    let effectiveDuration = Number.isFinite(durationSec) && durationSec > 0.05 ? durationSec : 0;
    let stderr = '';
    let settled = false;

    const onAbort = () => {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        reject(new Error('Verarbeitung abgebrochen.'));
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, {once: true});
    }

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > 12_000) stderr = stderr.slice(-12_000);

      // Fallback duration detection directly from FFmpeg stream header
      if (effectiveDuration <= 0.05) {
        const durMatches = Array.from(text.matchAll(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g));
        if (durMatches.length > 0) {
          const m = durMatches[durMatches.length - 1];
          const parsedDur = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
          if (Number.isFinite(parsedDur) && parsedDur > 0.05) {
            effectiveDuration = parsedDur;
          }
        }
      }

      if (onProgress) {
        const timeMatches = Array.from(text.matchAll(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g));
        const frameMatches = Array.from(text.matchAll(/frame=\s*(\d+)/g));
        const fpsMatches = Array.from(text.matchAll(/fps=\s*(\d+(?:\.\d+)?)/g));
        const speedMatches = Array.from(text.matchAll(/speed=\s*([\d.]+)x/g));

        const lastTime = timeMatches.length > 0 ? timeMatches[timeMatches.length - 1] : null;
        const lastFrame = frameMatches.length > 0 ? Number(frameMatches[frameMatches.length - 1][1]) : 0;
        const lastFps = fpsMatches.length > 0 ? Math.round(Number(fpsMatches[fpsMatches.length - 1][1])) : undefined;
        const lastSpeedNum = speedMatches.length > 0 ? Number(speedMatches[speedMatches.length - 1][1]) : undefined;
        const speedLabel = lastSpeedNum && Number.isFinite(lastSpeedNum) ? `${lastSpeedNum.toFixed(2)}x` : undefined;
        const elapsedSec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));

        if (lastTime) {
          const secs =
            Number(lastTime[1]) * 3600 +
            Number(lastTime[2]) * 60 +
            Number(lastTime[3]);

          let pct: number;
          let etaSec: number | undefined;

          if (effectiveDuration > 0.05) {
            pct = Math.max(1, Math.min(99, Math.round((secs / effectiveDuration) * 100)));
            const remainMedia = Math.max(0, effectiveDuration - secs);
            if (lastSpeedNum && lastSpeedNum > 0.02) {
              etaSec = Math.max(0, Math.round(remainMedia / lastSpeedNum));
            } else if (secs > 0.5 && elapsedSec > 0) {
              etaSec = Math.max(0, Math.round((elapsedSec * remainMedia) / secs));
            }
          } else {
            // Smooth asymptotic progress when container omits total duration
            pct =
              lastFrame > 0
                ? Math.min(94, Math.max(4, Math.round(4 + 90 * (1 - Math.exp(-lastFrame / 1800)))))
                : Math.min(94, Math.max(4, Math.round(4 + 90 * (1 - Math.exp(-secs / 90)))));
          }

          onProgress({
            progressPct: pct,
            fps: lastFps,
            speed: speedLabel,
            etaSec,
            elapsedSec,
            totalDurationSec: effectiveDuration > 0 ? effectiveDuration : undefined,
          });
        } else if (lastFrame > 0) {
          const pct = Math.min(94, Math.max(2, Math.round(2 + 92 * (1 - Math.exp(-lastFrame / 1800)))));
          onProgress({
            progressPct: pct,
            fps: lastFps,
            speed: speedLabel,
            elapsedSec,
          });
        }
      }
    });

    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;
      if (code === 0) resolve();
      else {
        const tail = stderr.split('\n').filter((l) => l.trim().length > 0).slice(-4).join(' ').trim();
        reject(new Error(`FFmpeg Fehler (${code}): ${tail}`));
      }
    });
  });
}

export async function runFfmpegWithGpuFallback(options: {
  ffmpegBin: string;
  buildArgs: (encoderArgs: string[], isHardwarePass: boolean) => string[];
  plan: VideoEncoderPlan;
  outputPath: string;
  durationSec: number;
  onProgress?: (p: FfmpegRunProgress) => void;
  onFallbackToCpu?: (cpuLabel: string) => void;
  signal?: AbortSignal;
}): Promise<{encoderUsed: string}> {
  const {ffmpegBin, buildArgs, plan, outputPath, durationSec, onProgress, onFallbackToCpu, signal} = options;
  const primaryArgs = buildArgs(plan.primaryArgs, plan.isHardware);

  try {
    await runFfmpegTracked(ffmpegBin, primaryArgs, durationSec, onProgress, signal);
    return {encoderUsed: plan.primaryLabel};
  } catch (err) {
    if (!plan.isHardware || signal?.aborted) {
      throw err;
    }
    // Hardware encoder or GPU filter failed: cleanly retry with CPU encoder & CPU filters
    await fsp.unlink(outputPath).catch(() => undefined);
    onFallbackToCpu?.(plan.cpuFallbackLabel);
    const fallbackArgs = buildArgs(plan.cpuFallbackArgs, false);
    await runFfmpegTracked(ffmpegBin, fallbackArgs, durationSec, onProgress, signal);
    return {encoderUsed: `${plan.cpuFallbackLabel} (Fallback)`};
  }
}

export interface QuickMediaMetadata {
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
}

export async function probeMediaMetadataQuick(ffprobeBin: string, filePath: string): Promise<QuickMediaMetadata> {
  const result: QuickMediaMetadata = {
    durationSec: 0,
    width: 0,
    height: 0,
    videoCodec: '',
    audioCodec: '',
  };
  try {
    const {stdout} = await execFileAsync(
      ffprobeBin,
      [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,duration,nb_frames,r_frame_rate',
        '-of', 'json',
        filePath,
      ],
      {timeout: 10_000, maxBuffer: 2 * 1024 * 1024},
    );
    const parsed = JSON.parse(stdout) as {
      format?: {duration?: string | number};
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        duration?: string | number;
        nb_frames?: string | number;
        r_frame_rate?: string;
      }>;
    };

    const fmtDur = Number(parsed.format?.duration);
    if (Number.isFinite(fmtDur) && fmtDur > 0.05) {
      result.durationSec = fmtDur;
    }

    for (const st of parsed.streams || []) {
      if (st.codec_type === 'video' && !result.videoCodec) {
        result.videoCodec = String(st.codec_name || '').toLowerCase();
        result.width = Number(st.width) || 0;
        result.height = Number(st.height) || 0;
        if (result.durationSec <= 0) {
          const sd = Number(st.duration);
          if (Number.isFinite(sd) && sd > 0.05) {
            result.durationSec = sd;
          } else if (st.nb_frames && st.r_frame_rate) {
            const m = String(st.r_frame_rate).match(/(\d+)\/(\d+)/);
            if (m && Number(m[2]) > 0) {
              const fps = Number(m[1]) / Number(m[2]);
              const est = Number(st.nb_frames) / fps;
              if (Number.isFinite(est) && est > 0.05) result.durationSec = est;
            }
          }
        }
      } else if (st.codec_type === 'audio' && !result.audioCodec) {
        result.audioCodec = String(st.codec_name || '').toLowerCase();
      }
    }
  } catch {
    // ignore
  }
  return result;
}

export async function probeDurationQuick(ffprobeBin: string, filePath: string): Promise<number> {
  const meta = await probeMediaMetadataQuick(ffprobeBin, filePath);
  return meta.durationSec;
}

// --- Chunked Upload Staging Manager (Supports up to 16 GiB per file in 8 MiB chunks) ---

export interface StagedUploadRecord {
  uploadId: string;
  originalName: string;
  mimeType: string;
  filePath: string;
  totalSize: number;
  bytesReceived: number;
  completed: boolean;
  createdAt: number;
  lastActivityAt: number;
}

export interface ResolvedInputFile {
  path: string;
  originalname: string;
  size: number;
  cleanup: () => Promise<void>;
}

export class StagedUploadManager {
  private readonly uploads = new Map<string, StagedUploadRecord>();
  private readonly uploadDir: string;

  constructor(uploadDir: string) {
    this.uploadDir = path.resolve(uploadDir);
  }

  async initUpload(originalName: string, totalSize: number, mimeType = 'application/octet-stream'): Promise<StagedUploadRecord> {
    if (!Number.isFinite(totalSize) || totalSize <= 0) {
      throw new Error('Ungültige Dateigröße.');
    }
    if (totalSize > MAX_UPLOAD_FILE_BYTES) {
      throw new Error('Datei überschreitet das Maximum von 16 GB.');
    }
    if (this.uploads.size > 240) {
      await this.sweepExpired(10 * 60 * 1000);
    }

    const uploadId = crypto.randomUUID();
    const safeExt = path.extname(originalName || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
    const filePath = assertConfinedPath(this.uploadDir, path.join(this.uploadDir, `staged_${uploadId}${safeExt}`));

    // Create empty target file immediately
    await fsp.writeFile(filePath, Buffer.alloc(0));

    const now = Date.now();
    const record: StagedUploadRecord = {
      uploadId,
      originalName: path.basename(originalName || 'upload.bin').slice(0, 180),
      mimeType: mimeType.slice(0, 100),
      filePath,
      totalSize,
      bytesReceived: 0,
      completed: false,
      createdAt: now,
      lastActivityAt: now,
    };
    this.uploads.set(uploadId, record);
    return record;
  }

  async writeChunk(uploadId: string, offset: number, chunk: Buffer): Promise<{bytesReceived: number; totalSize: number}> {
    if (!isValidUuid(uploadId)) throw new Error('Ungültige Upload-ID.');
    const rec = this.uploads.get(uploadId);
    if (!rec) throw new Error('Upload-Sitzung nicht gefunden oder abgelaufen.');
    if (rec.completed) throw new Error('Upload wurde bereits abgeschlossen.');
    if (!Number.isInteger(offset) || offset < 0) throw new Error('Ungültiger Chunk-Offset.');
    if (chunk.length === 0 || chunk.length > MAX_SINGLE_CHUNK_BYTES) {
      throw new Error('Chunk-Größe außerhalb des zulässigen Bereichs.');
    }
    if (offset + chunk.length > rec.totalSize + 4096 || offset + chunk.length > MAX_UPLOAD_FILE_BYTES) {
      throw new Error('Chunk überschreitet angekündigte Dateigröße.');
    }

    assertConfinedPath(this.uploadDir, rec.filePath);
    const fh = await fsp.open(rec.filePath, 'r+');
    try {
      await fh.write(chunk, 0, chunk.length, offset);
    } finally {
      await fh.close();
    }

    rec.bytesReceived = Math.max(rec.bytesReceived, offset + chunk.length);
    rec.lastActivityAt = Date.now();
    return {bytesReceived: rec.bytesReceived, totalSize: rec.totalSize};
  }

  async completeUpload(uploadId: string): Promise<StagedUploadRecord> {
    if (!isValidUuid(uploadId)) throw new Error('Ungültige Upload-ID.');
    const rec = this.uploads.get(uploadId);
    if (!rec) throw new Error('Upload-Sitzung nicht gefunden.');
    const stat = await fsp.stat(rec.filePath);
    if (stat.size <= 0) {
      throw new Error('Hochgeladene Datei ist leer.');
    }
    rec.bytesReceived = stat.size;
    rec.completed = true;
    rec.lastActivityAt = Date.now();
    return rec;
  }

  async abortUpload(uploadId: string): Promise<void> {
    if (!isValidUuid(uploadId)) return;
    const rec = this.uploads.get(uploadId);
    if (!rec) return;
    this.uploads.delete(uploadId);
    await fsp.unlink(rec.filePath).catch(() => undefined);
  }

  consumeUpload(uploadId: string): ResolvedInputFile {
    if (!isValidUuid(uploadId)) {
      throw new Error('Ungültige Upload-ID.');
    }
    const rec = this.uploads.get(uploadId);
    if (!rec || !rec.completed) {
      throw new Error('Hochgeladene Datei nicht bereit oder abgelaufen.');
    }
    assertConfinedPath(this.uploadDir, rec.filePath);
    this.uploads.delete(uploadId);
    return {
      path: rec.filePath,
      originalname: rec.originalName,
      size: rec.bytesReceived,
      cleanup: async () => {
        await fsp.unlink(rec.filePath).catch(() => undefined);
      },
    };
  }

  async sweepExpired(maxIdleMs = 30 * 60 * 1000): Promise<void> {
    const cutoff = Date.now() - maxIdleMs;
    for (const [id, rec] of this.uploads.entries()) {
      if (rec.lastActivityAt < cutoff) {
        this.uploads.delete(id);
        await fsp.unlink(rec.filePath).catch(() => undefined);
      }
    }
  }
}

// --- Async Media Render Job Store (Streaming Output Downloads + Live Progress) ---

export interface InternalRenderJob {
  jobId: string;
  status: RenderJobProgress['status'];
  phaseLabel: string;
  progressPct: number;
  encoderUsed?: string;
  fps?: number;
  speed?: string;
  etaSec?: number;
  elapsedSec?: number;
  totalDurationSec?: number;
  outputPath?: string;
  filename?: string;
  outputSizeBytes?: number;
  contentType?: string;
  error?: string;
  createdAt: number;
  finishedAt?: number;
  abortController: AbortController;
}

export class RenderJobManager {
  private readonly jobs = new Map<string, InternalRenderJob>();
  private readonly outputDir: string;

  constructor(outputDir: string) {
    this.outputDir = path.resolve(outputDir);
  }

  createJob(initialPhase: string): InternalRenderJob {
    const jobId = crypto.randomUUID();
    const job: InternalRenderJob = {
      jobId,
      status: 'queued',
      phaseLabel: initialPhase,
      progressPct: 1,
      createdAt: Date.now(),
      abortController: new AbortController(),
    };
    this.jobs.set(jobId, job);
    return job;
  }

  getJob(jobId: string): InternalRenderJob | null {
    if (!isValidUuid(jobId)) return null;
    return this.jobs.get(jobId) || null;
  }

  toPublicProgress(job: InternalRenderJob): RenderJobProgress {
    return {
      jobId: job.jobId,
      status: job.status,
      phaseLabel: job.phaseLabel,
      progressPct: job.progressPct,
      encoderUsed: job.encoderUsed,
      fps: job.fps,
      speed: job.speed,
      etaSec: job.etaSec,
      elapsedSec: job.elapsedSec,
      totalDurationSec: job.totalDurationSec,
      outputSizeBytes: job.outputSizeBytes,
      filename: job.filename,
      downloadUrl: job.status === 'done' ? `/api/render-jobs/${job.jobId}/file` : undefined,
      error: job.error,
    };
  }

  getSafeOutputPath(job: InternalRenderJob): string | null {
    if (!job.outputPath || job.status !== 'done') return null;
    try {
      return assertConfinedPath(this.outputDir, job.outputPath);
    } catch {
      return null;
    }
  }

  async cancelOrDelete(jobId: string): Promise<void> {
    const job = this.getJob(jobId);
    if (!job) return;
    if (job.status === 'queued' || job.status === 'running') {
      job.status = 'cancelled';
      job.phaseLabel = 'Abgebrochen';
      job.abortController.abort();
    }
    this.jobs.delete(jobId);
    if (job.outputPath) {
      await fsp.unlink(job.outputPath).catch(() => undefined);
    }
  }

  async sweepExpired(maxAgeMs = 20 * 60 * 1000): Promise<void> {
    const cutoff = Date.now() - maxAgeMs;
    for (const [id, job] of this.jobs.entries()) {
      const refTime = job.finishedAt || job.createdAt;
      if ((job.status === 'done' || job.status === 'error' || job.status === 'cancelled') && refTime < cutoff) {
        this.jobs.delete(id);
        if (job.outputPath) {
          await fsp.unlink(job.outputPath).catch(() => undefined);
        }
      }
    }
  }
}
