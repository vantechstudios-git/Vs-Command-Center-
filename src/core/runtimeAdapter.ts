import type {
  AiAnimateRigRequest,
  AiAnimateRigResponse,
  AudioProcessOptions,
  EngineCapabilities,
  ImageConvertOptions,
  MediaConvertOptions,
  MediaProbeInfo,
  RuntimeTarget,
  VideoEditProjectPayload,
  VideoUpscaleOptions,
  YoutubeVideoInfo,
} from '../shared/types';

export interface ProcessedFileResult {
  blob: Blob;
  filename: string;
  outputSizeBytes: number;
}

export interface CommandCenterAdapter {
  readonly runtime: RuntimeTarget;
  getCapabilities(): Promise<EngineCapabilities>;
  probeMedia(file: File): Promise<MediaProbeInfo>;
  convertMedia(file: File, options: MediaConvertOptions): Promise<ProcessedFileResult>;
  processAudio(
    file: File,
    options: AudioProcessOptions & {durationSec: number},
  ): Promise<ProcessedFileResult>;
  convertImage(file: File, options: ImageConvertOptions): Promise<ProcessedFileResult>;
  fetchYoutubeInfo(url: string): Promise<YoutubeVideoInfo>;
  getYoutubeDownloadUrl(url: string, mode: 'video' | 'mp3', itag?: number): string;
  upscaleVideo(file: File, options: VideoUpscaleOptions): Promise<ProcessedFileResult>;
  renderVideoProject(files: File[], project: VideoEditProjectPayload): Promise<ProcessedFileResult>;
  generateRigAnimationScript(req: AiAnimateRigRequest): Promise<AiAnimateRigResponse>;
}

function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = header.match(/filename="([^"]+)"/i);
  return match?.[1] || fallback;
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as {error?: string};
    return data.error || fallback;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

export class WebExpressAdapter implements CommandCenterAdapter {
  readonly runtime: RuntimeTarget = 'web-express';

  async getCapabilities(): Promise<EngineCapabilities> {
    const res = await fetch('/api/health');
    if (!res.ok) {
      throw new Error('Backend-Engine nicht erreichbar.');
    }
    return (await res.json()) as EngineCapabilities;
  }

  async probeMedia(file: File): Promise<MediaProbeInfo> {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/media/probe', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Medienanalyse fehlgeschlagen'));
    }
    return (await res.json()) as MediaProbeInfo;
  }

  async convertMedia(file: File, options: MediaConvertOptions): Promise<ProcessedFileResult> {
    const form = new FormData();
    form.append('file', file);
    form.append('targetFormat', options.targetFormat);
    form.append('audioBitrate', options.audioBitrate);
    form.append('resolution', options.resolution);
    form.append('crf', String(options.crf));
    form.append('stripAudio', String(options.stripAudio));

    const res = await fetch('/api/media/convert', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Konvertierung fehlgeschlagen'));
    }
    const blob = await res.blob();
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `converted.${options.targetFormat}`,
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename, outputSizeBytes: headerSize};
  }

  async processAudio(
    file: File,
    options: AudioProcessOptions & {durationSec: number},
  ): Promise<ProcessedFileResult> {
    const form = new FormData();
    form.append('file', file);
    form.append('options', JSON.stringify(options));

    const res = await fetch('/api/audio/process', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Audio-Export fehlgeschlagen'));
    }
    const blob = await res.blob();
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `mastered.${options.outputFormat}`,
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename, outputSizeBytes: headerSize};
  }

  async convertImage(file: File, options: ImageConvertOptions): Promise<ProcessedFileResult> {
    const form = new FormData();
    form.append('file', file);
    form.append('targetFormat', options.targetFormat);
    form.append('quality', String(options.quality));
    if (options.width) form.append('width', String(options.width));
    if (options.height) form.append('height', String(options.height));
    if (options.scalePercent) form.append('scalePercent', String(options.scalePercent));
    form.append('grayscale', String(options.grayscale));
    form.append('stripMetadata', String(options.stripMetadata));
    form.append('rotate', String(options.rotate));

    const res = await fetch('/api/image/convert', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Bildkonvertierung fehlgeschlagen'));
    }
    const blob = await res.blob();
    const ext = options.targetFormat === 'jpeg' ? 'jpg' : options.targetFormat;
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `converted.${ext}`,
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename, outputSizeBytes: headerSize};
  }

  async fetchYoutubeInfo(url: string): Promise<YoutubeVideoInfo> {
    const res = await fetch('/api/youtube/info', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({url}),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'YouTube-Abruf fehlgeschlagen'));
    }
    return (await res.json()) as YoutubeVideoInfo;
  }

  getYoutubeDownloadUrl(url: string, mode: 'video' | 'mp3', itag?: number): string {
    const params = new URLSearchParams({url, mode});
    if (itag !== undefined) params.set('itag', String(itag));
    return `/api/youtube/download?${params.toString()}`;
  }

  async upscaleVideo(file: File, options: VideoUpscaleOptions): Promise<ProcessedFileResult> {
    const form = new FormData();
    form.append('file', file);
    form.append('mode', options.mode);
    form.append('scale', options.scale);
    form.append('sharpness', String(options.sharpness));
    form.append('denoise', String(options.denoise));
    form.append('lineWeight', String(options.lineWeight));
    form.append('codec', options.codec);
    form.append('crf', String(options.crf));

    const res = await fetch('/api/video/upscale', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Video-Upscaling fehlgeschlagen'));
    }
    const blob = await res.blob();
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `upscaled_${options.scale}.mp4`,
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename, outputSizeBytes: headerSize};
  }

  async renderVideoProject(
    files: File[],
    project: VideoEditProjectPayload,
  ): Promise<ProcessedFileResult> {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    form.append('project', JSON.stringify(project));

    const res = await fetch('/api/video/edit', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Video-Export fehlgeschlagen'));
    }
    const blob = await res.blob();
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      'schnittstudio_export.mp4',
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename, outputSizeBytes: headerSize};
  }

  async generateRigAnimationScript(req: AiAnimateRigRequest): Promise<AiAnimateRigResponse> {
    const res = await fetch('/api/3d/animate-script', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'KI-Animationsscript konnte nicht erzeugt werden'));
    }
    return (await res.json()) as AiAnimateRigResponse;
  }
}

export function detectRuntimeTarget(): RuntimeTarget {
  if (typeof window !== 'undefined') {
    const win = window as unknown as Record<string, unknown>;
    if (win.__TAURI_INTERNALS__ || win.__TAURI__) return 'tauri-rust';
    if (win.electronAPI) return 'electron-ipc';
  }
  return 'web-express';
}

// Active singleton adapter; swap here when compiling for Tauri/Electron IPC
export const commandAdapter: CommandCenterAdapter = new WebExpressAdapter();
