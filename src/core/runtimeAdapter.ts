import type {
  AudioProcessOptions,
  EngineCapabilities,
  ImageConvertOptions,
  MediaConvertOptions,
  MediaProbeInfo,
  RenderJobProgress,
  RuntimeTarget,
  TextureExportFormat,
  TextureFromImageOptions,
  TextureGenerateOptions,
  TextureGenerateResponse,
  TexturePackExportRequest,
  TransferProgress,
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
  downloadUrl?: string;
  encoderUsed?: string;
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
  convertMedia(
    file: File,
    options: MediaConvertOptions,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
  processAudio(
    file: File,
    options: AudioProcessOptions & {durationSec: number},
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
  convertImage(file: File, options: ImageConvertOptions): Promise<ProcessedFileResult>;
  fetchYoutubeInfo(url: string): Promise<YoutubeVideoInfo>;
  fetchYoutubePlaylist(url: string): Promise<YoutubePlaylistInfo>;
  startYoutubeJob(req: YoutubeJobStartRequest): Promise<YoutubeJobProgress>;
  getYoutubeJobStatus(jobId: string): Promise<YoutubeJobProgress>;
  cancelYoutubeJob(jobId: string): Promise<void>;
  cancelRenderJob(jobId: string): Promise<void>;
  downloadYoutubeJobFile(
    jobId: string,
    onProgress?: (loadedBytes: number, totalBytes: number) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
  getYoutubeDownloadUrl(url: string, mode: 'video' | 'mp3', itag?: number, mux?: boolean): string;
  upscaleVideo(
    file: File,
    options: VideoUpscaleOptions,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
  renderVideoProject(
    files: File[],
    project: VideoEditProjectPayload,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult>;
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
  exportTexturePack(payload: TexturePackExportRequest): Promise<ProcessedFileResult>;
}

const DIRECT_MULTIPART_THRESHOLD_BYTES = 6 * 1024 * 1024; // 6 MiB — anything larger uses 8 MiB chunked upload
const INLINE_BLOB_PREVIEW_MAX_BYTES = 45 * 1024 * 1024; // 45 MiB — larger outputs stream straight via downloadUrl

function parseFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = header.match(/filename="([^"]+)"/i);
  return match?.[1] || fallback;
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  if (res.status === 413) {
    return 'Anfrage überschreitet das Server-Limit. Nutze den automatischen Chunked-Upload.';
  }
  try {
    const data = (await res.json()) as {error?: string};
    return data.error || fallback;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class WebExpressAdapter implements CommandCenterAdapter {
  readonly runtime: RuntimeTarget = 'web-express';

  private async uploadFileChunked(
    file: File,
    onBytes?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    if (signal?.aborted) {
      throw new Error('Vorgang abgebrochen.');
    }
    const initRes = await fetch('/api/uploads/init', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        filename: file.name,
        totalSize: file.size,
        mimeType: file.type || 'application/octet-stream',
      }),
      signal,
    });
    if (!initRes.ok) {
      throw new Error(await parseErrorResponse(initRes, 'Chunked-Upload konnte nicht gestartet werden'));
    }
    const {uploadId, chunkSize} = (await initRes.json()) as {
      uploadId: string;
      chunkSize: number;
    };

    const step = Math.max(1024 * 1024, Math.min(chunkSize || 8 * 1024 * 1024, 16 * 1024 * 1024));
    let offset = 0;

    try {
      while (offset < file.size) {
        if (signal?.aborted) {
          throw new Error('Vorgang abgebrochen.');
        }
        const end = Math.min(file.size, offset + step);
        const slice = file.slice(offset, end);

        let uploaded = false;
        let lastErr: Error | null = null;
        for (let attempt = 0; attempt < 3 && !uploaded; attempt++) {
          try {
            const putRes = await fetch(
              `/api/uploads/${encodeURIComponent(uploadId)}/chunk?offset=${offset}`,
              {
                method: 'PUT',
                headers: {'Content-Type': 'application/octet-stream'},
                body: slice,
                signal,
              },
            );
            if (!putRes.ok) {
              throw new Error(await parseErrorResponse(putRes, 'Upload-Chunk fehlgeschlagen'));
            }
            uploaded = true;
          } catch (err) {
            if (signal?.aborted) throw new Error('Vorgang abgebrochen.');
            lastErr = err instanceof Error ? err : new Error('Netzwerkfehler beim Upload');
            if (attempt < 2) await sleep(500 * (attempt + 1));
          }
        }
        if (!uploaded) {
          throw lastErr || new Error('Chunk-Upload fehlgeschlagen');
        }

        offset = end;
        onBytes?.(offset, file.size);
      }

      const compRes = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
        method: 'POST',
        signal,
      });
      if (!compRes.ok) {
        throw new Error(await parseErrorResponse(compRes, 'Upload-Abschluss fehlgeschlagen'));
      }
      return uploadId;
    } catch (err) {
      await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {method: 'DELETE'}).catch(() => undefined);
      throw err;
    }
  }

  async cancelRenderJob(jobId: string): Promise<void> {
    await fetch(`/api/render-jobs/${encodeURIComponent(jobId)}`, {method: 'DELETE'}).catch(() => undefined);
  }

  private async awaitRenderJob(
    initialJob: RenderJobProgress,
    fallbackFilename: string,
    onProgress?: (p: TransferProgress) => void,
    fetchSmallBlob = false,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    let job = initialJob;
    while (job.status === 'queued' || job.status === 'running') {
      if (signal?.aborted) {
        void this.cancelRenderJob(job.jobId);
        throw new Error('Vorgang abgebrochen.');
      }
      const encPart = job.encoderUsed ? ` [${job.encoderUsed}]` : '';
      onProgress?.({
        phase: 'processing',
        pct: Math.max(1, Math.min(99, job.progressPct || 1)),
        label: `${job.phaseLabel || 'Rendere…'}${encPart}`,
        jobId: job.jobId,
        encoderUsed: job.encoderUsed,
        fps: job.fps,
        speed: job.speed,
        etaSec: job.etaSec,
        elapsedSec: job.elapsedSec,
      });
      await sleep(450);
      if (signal?.aborted) {
        void this.cancelRenderJob(job.jobId);
        throw new Error('Vorgang abgebrochen.');
      }
      const pollRes = await fetch(`/api/render-jobs/${encodeURIComponent(job.jobId)}`, {signal});
      if (!pollRes.ok) {
        throw new Error(await parseErrorResponse(pollRes, 'Render-Status konnte nicht geladen werden'));
      }
      job = (await pollRes.json()) as RenderJobProgress;
    }

    if (job.status !== 'done' || !job.downloadUrl) {
      throw new Error(job.error || 'Render-Vorgang fehlgeschlagen.');
    }

    const filename = job.filename || fallbackFilename;
    const outputSizeBytes = job.outputSizeBytes || 0;
    const downloadUrl = job.downloadUrl;

    onProgress?.({
      phase: 'downloading',
      pct: 100,
      label: `Fertig (${job.encoderUsed || 'Encoder'})`,
      jobId: job.jobId,
      encoderUsed: job.encoderUsed,
    });

    if (fetchSmallBlob && outputSizeBytes > 0 && outputSizeBytes <= INLINE_BLOB_PREVIEW_MAX_BYTES) {
      const fileRes = await fetch(downloadUrl, {signal});
      if (fileRes.ok) {
        const blob = await fileRes.blob();
        return {
          blob,
          filename,
          outputSizeBytes: outputSizeBytes || blob.size,
          downloadUrl,
          encoderUsed: job.encoderUsed,
        };
      }
    }

    return {
      blob: new Blob([], {type: 'application/octet-stream'}),
      filename,
      outputSizeBytes,
      downloadUrl,
      encoderUsed: job.encoderUsed,
    };
  }

  async getCapabilities(): Promise<EngineCapabilities> {
    const res = await fetch('/api/health');
    if (!res.ok) {
      throw new Error('Backend-Engine nicht erreichbar.');
    }
    return (await res.json()) as EngineCapabilities;
  }

  async probeMedia(file: File): Promise<MediaProbeInfo> {
    if (file.size <= DIRECT_MULTIPART_THRESHOLD_BYTES) {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/media/probe', {method: 'POST', body: form});
      if (!res.ok) {
        throw new Error(await parseErrorResponse(res, 'Medienanalyse fehlgeschlagen'));
      }
      return (await res.json()) as MediaProbeInfo;
    }

    const uploadId = await this.uploadFileChunked(file);
    const res = await fetch('/api/media/probe', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({uploadId}),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Medienanalyse fehlgeschlagen'));
    }
    return (await res.json()) as MediaProbeInfo;
  }

  async convertMedia(
    file: File,
    options: MediaConvertOptions,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    onProgress?.({phase: 'uploading', pct: 0, label: `Lade ${file.name} hoch…`});
    const uploadId = await this.uploadFileChunked(
      file,
      (loaded, total) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        onProgress?.({phase: 'uploading', pct, label: `Upload ${pct}%…`});
      },
      signal,
    );

    const res = await fetch('/api/media/convert?async=1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        uploadId,
        targetFormat: options.targetFormat,
        audioBitrate: options.audioBitrate,
        resolution: options.resolution,
        crf: options.crf,
        stripAudio: options.stripAudio,
        gpuPreference: options.gpuPreference || 'auto',
      }),
      signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Konvertierung fehlgeschlagen'));
    }
    const initialJob = (await res.json()) as RenderJobProgress;
    return this.awaitRenderJob(initialJob, `converted.${options.targetFormat}`, onProgress, true, signal);
  }

  async processAudio(
    file: File,
    options: AudioProcessOptions & {durationSec: number},
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    onProgress?.({phase: 'uploading', pct: 0, label: `Lade ${file.name} hoch…`});
    const uploadId = await this.uploadFileChunked(
      file,
      (loaded, total) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        onProgress?.({phase: 'uploading', pct, label: `Upload ${pct}%…`});
      },
      signal,
    );

    const res = await fetch('/api/audio/process?async=1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({uploadId, options}),
      signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Audio-Export fehlgeschlagen'));
    }
    const initialJob = (await res.json()) as RenderJobProgress;
    return this.awaitRenderJob(initialJob, `mastered.${options.outputFormat}`, onProgress, false, signal);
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

  async upscaleVideo(
    file: File,
    options: VideoUpscaleOptions,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    onProgress?.({phase: 'uploading', pct: 0, label: `Lade ${file.name} hoch…`});
    const uploadId = await this.uploadFileChunked(
      file,
      (loaded, total) => {
        const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
        onProgress?.({phase: 'uploading', pct, label: `Upload ${pct}%…`});
      },
      signal,
    );

    const res = await fetch('/api/video/upscale?async=1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        uploadId,
        mode: options.mode,
        scale: options.scale,
        sharpness: options.sharpness,
        denoise: options.denoise,
        lineWeight: options.lineWeight,
        codec: options.codec,
        crf: options.crf,
        gpuPreference: options.gpuPreference || 'auto',
        speedProfile: options.speedProfile || 'fast',
      }),
      signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Video-Upscaling fehlgeschlagen'));
    }
    const initialJob = (await res.json()) as RenderJobProgress;
    return this.awaitRenderJob(initialJob, `upscaled_${options.scale}.mp4`, onProgress, false, signal);
  }

  async renderVideoProject(
    files: File[],
    project: VideoEditProjectPayload,
    onProgress?: (p: TransferProgress) => void,
    signal?: AbortSignal,
  ): Promise<ProcessedFileResult> {
    // Only upload files actually referenced by clips or audioClips, and remap fileIndex cleanly!
    const usedIndices = new Set<number>();
    project.clips.forEach((c) => usedIndices.add(c.fileIndex));
    project.audioClips.forEach((c) => usedIndices.add(c.fileIndex));
    const orderedOrigIndices = Array.from(usedIndices)
      .filter((idx) => idx >= 0 && idx < files.length)
      .sort((a, b) => a - b);

    const indexRemap = new Map<number, number>();
    const filesToUpload: File[] = [];
    orderedOrigIndices.forEach((origIdx, newIdx) => {
      indexRemap.set(origIdx, newIdx);
      filesToUpload.push(files[origIdx]);
    });

    const totalUploadBytes = filesToUpload.reduce((acc, f) => acc + f.size, 0);
    let completedBytes = 0;
    const uploadIds: string[] = [];

    for (let i = 0; i < filesToUpload.length; i++) {
      const f = filesToUpload[i];
      onProgress?.({
        phase: 'uploading',
        pct: totalUploadBytes > 0 ? Math.round((completedBytes / totalUploadBytes) * 100) : 0,
        label: `Lade Clip ${i + 1}/${filesToUpload.length} hoch…`,
      });
      const id = await this.uploadFileChunked(
        f,
        (loaded) => {
          const overall = completedBytes + loaded;
          const pct = totalUploadBytes > 0 ? Math.round((overall / totalUploadBytes) * 100) : 0;
          onProgress?.({
            phase: 'uploading',
            pct,
            label: `Lade Clip ${i + 1}/${filesToUpload.length} hoch (${pct}%)…`,
          });
        },
        signal,
      );
      completedBytes += f.size;
      uploadIds.push(id);
    }

    const remappedProject: VideoEditProjectPayload = {
      ...project,
      clips: project.clips.map((c) => ({...c, fileIndex: indexRemap.get(c.fileIndex) ?? 0})),
      audioClips: project.audioClips.map((c) => ({...c, fileIndex: indexRemap.get(c.fileIndex) ?? 0})),
    };

    const res = await fetch('/api/video/edit?async=1', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({uploadIds, project: remappedProject}),
      signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Video-Export fehlgeschlagen'));
    }
    const initialJob = (await res.json()) as RenderJobProgress;
    return this.awaitRenderJob(initialJob, 'schnittstudio_export.mp4', onProgress, false, signal);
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
    if (options.normalFormat) form.append('normalFormat', options.normalFormat);
    if (typeof options.normalStrength === 'number') {
      form.append('normalStrength', String(options.normalStrength));
    }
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

  async exportTexturePack(payload: TexturePackExportRequest): Promise<ProcessedFileResult> {
    const res = await fetch('/api/texture/export-pack', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, 'Unity PBR-Pack Export fehlgeschlagen'));
    }
    const blob = await res.blob();
    const outName = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      `${payload.name || 'material'}_unity_pbr.zip`,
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
