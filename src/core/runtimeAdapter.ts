import type {
  AudioProcessOptions,
  EngineCapabilities,
  ImageConvertOptions,
  MediaConvertOptions,
  MediaProbeInfo,
  RuntimeTarget,
  TextureExportFormat,
  TextureFromImageOptions,
  TextureGenerateOptions,
  TextureGenerateResponse,
  VideoEditProjectPayload,
  VideoUpscaleOptions,
  YoutubeJobProgress,
  YoutubePlaylistInfo,
  YoutubeVideoInfo,
} from '../shared/types';

export interface ProcessedFileResult {
  blob: Blob;
  filename: string;
  outputSizeBytes: number;
}

export interface YoutubeJobStartRequest {
  url: string;
  mode: 'video' | 'mp3';
  itag?: number;
  mux?: boolean;
  maxHeight?: number;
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
  fetchYoutubePlaylist(url: string): Promise<YoutubePlaylistInfo>;
  startYoutubeJob(req: YoutubeJobStartRequest): Promise<YoutubeJobProgress>;
  getYoutubeJobStatus(jobId: string): Promise<YoutubeJobProgress>;
  cancelYoutubeJob(jobId: string): Promise<void>;
  downloadYoutubeJobFile(
    jobId: string,
    onProgress?: (loadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
  getYoutubeDownloadUrl(url: string, mode: 'video' | 'mp3', itag?: number, mux?: boolean): string;
  upscaleVideo(file: File, options: VideoUpscaleOptions): Promise<ProcessedFileResult>;
  renderVideoProject(files: File[], project: VideoEditProjectPayload): Promise<ProcessedFileResult>;
  generateTexture(options: TextureGenerateOptions): Promise<TextureGenerateResponse>;
  convertImageToSeamlessTexture(
    file: File,
    options: TextureFromImageOptions,
  ): Promise<TextureGenerateResponse>;
  exportTextureFile(
    dataUrl: string,
    format: TextureExportFormat,
    webpQuality: number,
    filename: string,
  ): Promise<ProcessedFileResult>;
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

  async fetchYoutubePlaylist(url: string): Promise<YoutubePlaylistInfo> {
    const res = await fetch('/api/youtube/playlist', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({url}),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Playlist-Abruf fehlgeschlagen'));
    }
    return (await res.json()) as YoutubePlaylistInfo;
  }

  async startYoutubeJob(req: YoutubeJobStartRequest): Promise<YoutubeJobProgress> {
    const res = await fetch('/api/youtube/jobs', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Download-Job konnte nicht gestartet werden'));
    }
    return (await res.json()) as YoutubeJobProgress;
  }

  async getYoutubeJobStatus(jobId: string): Promise<YoutubeJobProgress> {
    const res = await fetch(`/api/youtube/jobs/${encodeURIComponent(jobId)}`);
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Job-Status nicht verfügbar'));
    }
    return (await res.json()) as YoutubeJobProgress;
  }

  async cancelYoutubeJob(jobId: string): Promise<void> {
    await fetch(`/api/youtube/jobs/${encodeURIComponent(jobId)}`, {method: 'DELETE'}).catch(() => undefined);
  }

  async downloadYoutubeJobFile(
    jobId: string,
    onProgress?: (loadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    const res = await fetch(`/api/youtube/jobs/${encodeURIComponent(jobId)}/file`, {signal});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Dateidownload fehlgeschlagen'));
    }
    const total = Number(res.headers.get('Content-Length') || 0);
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      'youtube_download.mp4',
    );

    if (!res.body) {
      const blob = await res.blob();
      onProgress?.(blob.size, total || blob.size);
      return {blob, filename, outputSizeBytes: blob.size};
    }

    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let loaded = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total || loaded);
      }
    }
    const mime = res.headers.get('Content-Type') || 'application/octet-stream';
    const blob = new Blob(chunks, {type: mime});
    return {blob, filename, outputSizeBytes: blob.size};
  }

  getYoutubeDownloadUrl(url: string, mode: 'video' | 'mp3', itag?: number, mux?: boolean): string {
    const params = new URLSearchParams({url, mode});
    if (itag !== undefined) params.set('itag', String(itag));
    if (mux) params.set('mux', '1');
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

  async generateTexture(options: TextureGenerateOptions): Promise<TextureGenerateResponse> {
    const res = await fetch('/api/texture/generate', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(options),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Textur-Synthese fehlgeschlagen'));
    }
    return (await res.json()) as TextureGenerateResponse;
  }

  async convertImageToSeamlessTexture(
    file: File,
    options: TextureFromImageOptions,
  ): Promise<TextureGenerateResponse> {
    const form = new FormData();
    form.append('file', file);
    form.append('style', options.style);
    form.append('styleBlend', String(options.styleBlend));
    form.append('resolution', String(options.resolution));
    form.append('seamless', String(options.seamless));
    form.append('blendWidthPct', String(options.blendWidthPct));
    form.append('exportFormat', options.exportFormat);
    form.append('webpQuality', String(options.webpQuality));

    const res = await fetch('/api/texture/from-image', {method: 'POST', body: form});
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Bild-zu-Textur Verarbeitung fehlgeschlagen'));
    }
    return (await res.json()) as TextureGenerateResponse;
  }

  async exportTextureFile(
    dataUrl: string,
    format: TextureExportFormat,
    webpQuality: number,
    filename: string,
  ): Promise<ProcessedFileResult> {
    const res = await fetch('/api/texture/export', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({dataUrl, format, webpQuality, filename}),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Textur-Export fehlgeschlagen'));
    }
    const blob = await res.blob();
    const outName = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `texture.${format}`,
    );
    const headerSize = Number(res.headers.get('X-Output-Size') || blob.size);
    return {blob, filename: outName, outputSizeBytes: headerSize};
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
