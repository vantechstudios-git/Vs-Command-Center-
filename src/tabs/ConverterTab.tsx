import React, {useState} from 'react';
import {Download, Film, Music, Play, Trash2, ArrowRight, Check, AlertCircle, Loader2} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {commandAdapter} from '../core/runtimeAdapter';
import type {MediaConvertOptions, MediaProbeInfo, MediaTargetFormat} from '../shared/types';
import {formatBytes, formatDuration, triggerBlobDownload} from '../utils/formatters';

interface ConverterQueueItem {
  id: string;
  file: File;
  probe?: MediaProbeInfo;
  probing: boolean;
  status: 'idle' | 'converting' | 'done' | 'error';
  error?: string;
  result?: {
    blob: Blob;
    filename: string;
    outputSizeBytes: number;
    previewUrl: string;
  };
}

const AUDIO_FORMATS: MediaTargetFormat[] = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'opus'];
const VIDEO_FORMATS: MediaTargetFormat[] = ['mp4', 'webm', 'mkv', 'mov'];

const QUICK_PRESETS: Array<{label: string; patch: Partial<MediaConvertOptions>}> = [
  {label: 'MP4 → MP3 (320k)', patch: {targetFormat: 'mp3', audioBitrate: '320k', stripAudio: false}},
  {label: 'MP4 (H.264 1080p)', patch: {targetFormat: 'mp4', resolution: '1080p', crf: 21, audioBitrate: '192k', stripAudio: false}},
  {label: 'WebM (VP9)', patch: {targetFormat: 'webm', resolution: 'original', crf: 24, audioBitrate: '192k', stripAudio: false}},
  {label: 'WAV Lossless', patch: {targetFormat: 'wav', stripAudio: false}},
  {label: 'FLAC Studio', patch: {targetFormat: 'flac', stripAudio: false}},
];

export function ConverterTab() {
  const [items, setItems] = useState<ConverterQueueItem[]>([]);
  const [options, setOptions] = useState<MediaConvertOptions>({
    targetFormat: 'mp3',
    audioBitrate: '320k',
    resolution: 'original',
    crf: 22,
    stripAudio: false,
  });
  const [activePreviewId, setActivePreviewId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);

  const isAudioTarget = AUDIO_FORMATS.includes(options.targetFormat);

  const handleAddFiles = (files: File[]) => {
    const added: ConverterQueueItem[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      probing: true,
      status: 'idle',
    }));

    setItems((prev) => [...prev, ...added]);

    added.forEach(async (entry) => {
      try {
        const probe = await commandAdapter.probeMedia(entry.file);
        setItems((prev) =>
          prev.map((it) => (it.id === entry.id ? {...it, probe, probing: false} : it)),
        );
      } catch {
        setItems((prev) =>
          prev.map((it) => (it.id === entry.id ? {...it, probing: false} : it)),
        );
      }
    });
  };

  const convertSingle = async (id: string) => {
    const target = items.find((it) => it.id === id);
    if (!target) return;

    setItems((prev) =>
      prev.map((it) => (it.id === id ? {...it, status: 'converting', error: undefined} : it)),
    );

    try {
      const res = await commandAdapter.convertMedia(target.file, options);
      const previewUrl = URL.createObjectURL(res.blob);
      setItems((prev) =>
        prev.map((it) =>
          it.id === id
            ? {
                ...it,
                status: 'done',
                result: {
                  blob: res.blob,
                  filename: res.filename,
                  outputSizeBytes: res.outputSizeBytes,
                  previewUrl,
                },
              }
            : it,
        ),
      );
      setActivePreviewId(id);
    } catch (err) {
      setItems((prev) =>
        prev.map((it) =>
          it.id === id
            ? {
                ...it,
                status: 'error',
                error: err instanceof Error ? err.message : 'Konvertierung fehlgeschlagen',
              }
            : it,
        ),
      );
    }
  };

  const convertAll = async () => {
    if (batchRunning) return;
    setBatchRunning(true);
    for (const item of items) {
      if (item.status !== 'converting') {
        await convertSingle(item.id);
      }
    }
    setBatchRunning(false);
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target?.result?.previewUrl) URL.revokeObjectURL(target.result.previewUrl);
      return prev.filter((it) => it.id !== id);
    });
    if (activePreviewId === id) setActivePreviewId(null);
  };

  const clearAll = () => {
    items.forEach((it) => {
      if (it.result?.previewUrl) URL.revokeObjectURL(it.result.previewUrl);
    });
    setItems([]);
    setActivePreviewId(null);
  };

  const previewItem = items.find((it) => it.id === activePreviewId && it.result);

  return (
    <div className="space-y-6">
      {/* Quick presets strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">Schnellvorlagen</span>
          {QUICK_PRESETS.map((preset) => {
            const isActive = preset.patch.targetFormat === options.targetFormat;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, ...preset.patch}))}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {items.length > 0 && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={clearAll}
              className="whitespace-nowrap shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Liste leeren
            </button>
            <button
              type="button"
              disabled={batchRunning || items.length === 0}
              onClick={convertAll}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              {batchRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
              Alle konvertieren ({items.length})
            </button>
          </div>
        )}
      </div>

      {/* Main 2-column layout: Settings & Dropzone/Queue */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Target Parameters */}
        <section className="xl:col-span-4 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950/70">
          <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">Ausgabe-Konfiguration</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Zielformat und Encoder-Parameter festlegen.
          </p>

          <div className="mt-5 space-y-5">
            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Audio-Formate
              </label>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {AUDIO_FORMATS.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setOptions((prev) => ({...prev, targetFormat: fmt}))}
                    className={`rounded-md border px-2.5 py-2 font-mono text-xs font-medium uppercase transition-colors ${
                      options.targetFormat === fmt
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-600'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Video-Formate
              </label>
              <div className="mt-2 grid grid-cols-4 gap-1.5">
                {VIDEO_FORMATS.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setOptions((prev) => ({...prev, targetFormat: fmt}))}
                    className={`rounded-md border px-2 py-2 font-mono text-xs font-medium uppercase transition-colors ${
                      options.targetFormat === fmt
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-600'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            {options.targetFormat !== 'wav' && options.targetFormat !== 'flac' && (
              <div>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Audio-Bitrate</span>
                  <span className="font-mono text-zinc-500 dark:text-zinc-400">{options.audioBitrate}</span>
                </div>
                <div className="mt-2 grid grid-cols-5 gap-1">
                  {(['96k', '128k', '192k', '256k', '320k'] as const).map((br) => (
                    <button
                      key={br}
                      type="button"
                      onClick={() => setOptions((prev) => ({...prev, audioBitrate: br}))}
                      className={`rounded border py-1.5 font-mono text-[11px] transition-colors ${
                        options.audioBitrate === br
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                      }`}
                    >
                      {br}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!isAudioTarget && (
              <>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Zielauflösung
                  </label>
                  <select
                    value={options.resolution}
                    onChange={(e) =>
                      setOptions((prev) => ({
                        ...prev,
                        resolution: e.target.value as MediaConvertOptions['resolution'],
                      }))
                    }
                    className="mt-2 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-900 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-white"
                  >
                    <option value="original">Original behalten</option>
                    <option value="2160p">4K UHD (2160p)</option>
                    <option value="1080p">Full HD (1080p)</option>
                    <option value="720p">HD (720p)</option>
                    <option value="480p">SD (480p)</option>
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      Video-Qualität (CRF)
                    </span>
                    <span className="font-mono text-zinc-500 dark:text-zinc-400">
                      CRF {options.crf} {options.crf <= 18 ? '· Hoch' : options.crf <= 24 ? '· Ausgewogen' : '· Kompakt'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={14}
                    max={34}
                    step={1}
                    value={options.crf}
                    onChange={(e) => setOptions((prev) => ({...prev, crf: Number(e.target.value)}))}
                    className="vs-range mt-2 w-full"
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Tonspur entfernen (Mute)
                  </span>
                  <input
                    type="checkbox"
                    checked={options.stripAudio}
                    onChange={(e) => setOptions((prev) => ({...prev, stripAudio: e.target.checked}))}
                    className="h-4 w-4 accent-zinc-900 dark:accent-white"
                  />
                </label>
              </>
            )}
          </div>
        </section>

        {/* Right: Upload & Queue */}
        <section className="xl:col-span-8 space-y-6">
          <FileDropzone
            accept="video/*,audio/*,.mkv,.avi,.mov,.flv,.wmv,.m4a,.opus,.flac,.ogg"
            multiple
            compact={items.length > 0}
            title="Video- oder Audiodateien hier ablegen"
            subtitle="MP4, MKV, MOV, WebM, AVI, MP3, WAV, FLAC, M4A, OGG, OPUS · bis 500 MB"
            onFiles={handleAddFiles}
          />

          {items.length > 0 ? (
            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/70">
              <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Warteschlange ({items.length})
                </h3>
              </div>

              <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {items.map((item) => {
                  const isVideoFile = item.probe?.hasVideo ?? item.file.type.startsWith('video/');
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                          {isVideoFile ? <Film className="h-4 w-4" /> : <Music className="h-4 w-4" />}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                            {item.file.name}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                            <span>{formatBytes(item.file.size)}</span>
                            {item.probing && <span>· Analysiere…</span>}
                            {item.probe && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{formatDuration(item.probe.durationSec)}</span>
                                {item.probe.video && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {item.probe.video.width}×{item.probe.video.height} ({item.probe.video.codec})
                                    </span>
                                  </>
                                )}
                                {item.probe.audio && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{item.probe.audio.codec.toUpperCase()}</span>
                                  </>
                                )}
                              </>
                            )}
                          </div>
                          {item.status === 'done' && item.result && (
                            <p className="mt-1 flex items-center gap-1.5 font-mono text-xs text-zinc-900 dark:text-zinc-100">
                              <Check className="h-3.5 w-3.5" />
                              Fertig: {item.result.filename} · {formatBytes(item.result.outputSizeBytes)}
                            </p>
                          )}
                          {item.status === 'error' && item.error && (
                            <p className="mt-1 flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              {item.error}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.status === 'done' && item.result ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setActivePreviewId(item.id)}
                              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              <Play className="h-3.5 w-3.5" />
                              Vorschau
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                item.result && triggerBlobDownload(item.result.blob, item.result.filename)
                              }
                              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                            >
                              <Download className="h-3.5 w-3.5" />
                              Speichern
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={item.status === 'converting'}
                            onClick={() => convertSingle(item.id)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                          >
                            {item.status === 'converting' ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Konvertiere…
                              </>
                            ) : (
                              <>
                                <ArrowRight className="h-3.5 w-3.5" />
                                Zu {options.targetFormat.toUpperCase()}
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Aus Liste entfernen"
                          onClick={() => removeItem(item.id)}
                          className="rounded-md p-2 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-zinc-200 bg-white px-6 py-8 text-center dark:border-zinc-800 dark:bg-zinc-950/70">
              <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                Bereit für Audio- & Video-Konvertierung
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Wähle links ein Zielformat (z.B. MP4 zu MP3) und ziehe eine oder mehrere Dateien in das Upload-Feld.
              </p>
            </div>
          )}

          {previewItem && previewItem.result && (
            <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Vorschau · {previewItem.result.filename}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    previewItem.result &&
                    triggerBlobDownload(previewItem.result.blob, previewItem.result.filename)
                  }
                  className="text-xs font-medium text-zinc-600 underline-offset-4 hover:underline dark:text-zinc-300"
                >
                  Datei herunterladen
                </button>
              </div>
              {AUDIO_FORMATS.some((ext) => previewItem.result?.filename.endsWith(`.${ext}`)) ? (
                <audio controls src={previewItem.result.previewUrl} className="w-full" />
              ) : (
                <video
                  controls
                  src={previewItem.result.previewUrl}
                  className="max-h-80 w-full rounded-lg bg-black"
                />
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
