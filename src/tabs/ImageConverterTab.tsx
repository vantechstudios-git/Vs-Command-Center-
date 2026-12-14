import React, {useRef, useState} from 'react';
import {
  Download,
  Image as ImageIcon,
  Trash2,
  ArrowRight,
  Check,
  AlertCircle,
  Loader2,
  RotateCw,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {ImageConvertOptions, ImageTargetFormat, TransferProgress} from '../shared/types';
import {formatBytes, triggerBlobDownload} from '../utils/formatters';

interface ImageQueueItem {
  id: string;
  file: File;
  previewUrl: string;
  width?: number;
  height?: number;
  status: 'idle' | 'converting' | 'done' | 'error';
  error?: string;
  result?: {
    blob: Blob;
    filename: string;
    outputSizeBytes: number;
    outputUrl: string;
  };
}

const IMAGE_FORMATS: ImageTargetFormat[] = ['webp', 'avif', 'png', 'jpeg', 'tiff', 'gif'];

export function ImageConverterTab() {
  const [items, setItems] = useState<ImageQueueItem[]>([]);
  const [resizeMode, setResizeMode] = useState<'original' | 'percent' | 'dimensions'>('original');
  const [options, setOptions] = useState<ImageConvertOptions>({
    targetFormat: 'webp',
    quality: 88,
    scalePercent: 100,
    grayscale: false,
    stripMetadata: true,
    rotate: 0,
  });
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<TransferProgress | null>(null);
  const batchCancelRef = useRef(false);

  const handleAddFiles = (files: File[]) => {
    const newEntries: ImageQueueItem[] = files.map((file) => {
      const previewUrl = URL.createObjectURL(file);
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const img = new window.Image();
      img.onload = () => {
        setItems((prev) =>
          prev.map((it) =>
            it.id === id ? {...it, width: img.naturalWidth, height: img.naturalHeight} : it,
          ),
        );
      };
      img.src = previewUrl;

      return {
        id,
        file,
        previewUrl,
        status: 'idle',
      };
    });

    setItems((prev) => [...prev, ...newEntries]);
  };

  const buildPayloadOptions = (): ImageConvertOptions => {
    const base: ImageConvertOptions = {
      targetFormat: options.targetFormat,
      quality: options.quality,
      grayscale: options.grayscale,
      stripMetadata: options.stripMetadata,
      rotate: options.rotate,
    };
    if (resizeMode === 'percent' && options.scalePercent) {
      base.scalePercent = options.scalePercent;
    } else if (resizeMode === 'dimensions') {
      if (options.width) base.width = options.width;
      if (options.height) base.height = options.height;
    }
    return base;
  };

  const convertOne = async (id: string, showSoloProgress = true) => {
    const target = items.find((it) => it.id === id);
    if (!target) return;

    if (showSoloProgress) {
      setBatchProgress({
        phase: 'processing',
        pct: 35,
        label: `Konvertiere ${target.file.name}…`,
      });
    }

    setItems((prev) =>
      prev.map((it) => (it.id === id ? {...it, status: 'converting', error: undefined} : it)),
    );

    try {
      const res = await commandAdapter.convertImage(target.file, buildPayloadOptions());
      const outputUrl = URL.createObjectURL(res.blob);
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
                  outputUrl,
                },
              }
            : it,
        ),
      );
    } catch (err) {
      setItems((prev) =>
        prev.map((it) =>
          it.id === id
            ? {
                ...it,
                status: 'error',
                error: err instanceof Error ? err.message : 'Bildkonvertierung fehlgeschlagen',
              }
            : it,
        ),
      );
    } finally {
      if (showSoloProgress) {
        setBatchProgress(null);
      }
    }
  };

  const convertAll = async () => {
    if (batchRunning) return;
    batchCancelRef.current = false;
    setBatchRunning(true);
    for (let i = 0; i < items.length; i++) {
      if (batchCancelRef.current) break;
      const item = items[i];
      setBatchProgress({
        phase: 'processing',
        pct: Math.max(5, Math.round((i / Math.max(1, items.length)) * 100)),
        label: `Konvertiere Bild ${i + 1}/${items.length}: ${item.file.name}…`,
      });
      await convertOne(item.id, false);
    }
    setBatchProgress(null);
    setBatchRunning(false);
  };

  const downloadAllDone = () => {
    items.forEach((it) => {
      if (it.result) {
        triggerBlobDownload(it.result.blob, it.result.filename);
      }
    });
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
        if (target.result?.outputUrl) URL.revokeObjectURL(target.result.outputUrl);
      }
      return prev.filter((it) => it.id !== id);
    });
  };

  const clearAll = () => {
    items.forEach((it) => {
      URL.revokeObjectURL(it.previewUrl);
      if (it.result?.outputUrl) URL.revokeObjectURL(it.result.outputUrl);
    });
    setItems([]);
  };

  const doneCount = items.filter((it) => it.status === 'done').length;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left Settings */}
      <section className="xl:col-span-4 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">Bild-Ausgabe</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Format, Kompression, Größe & Farbmodus wählen.
          </p>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Zielformat
          </label>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {IMAGE_FORMATS.map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, targetFormat: fmt}))}
                className={`rounded-md border py-2 font-mono text-xs font-medium uppercase transition-colors ${
                  options.targetFormat === fmt
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-600'
                }`}
              >
                {fmt === 'jpeg' ? 'JPG' : fmt}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex justify-between text-xs">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">Qualität / Kompression</span>
            <span className="font-mono text-zinc-900 dark:text-zinc-100">{options.quality}%</span>
          </div>
          <input
            type="range"
            min={10}
            max={100}
            step={1}
            value={options.quality}
            onChange={(e) => setOptions((prev) => ({...prev, quality: Number(e.target.value)}))}
            className="vs-range mt-2 w-full"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Skalierung
          </label>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-md border border-zinc-200 p-0.5 dark:border-zinc-800">
            {[
              {id: 'original', label: 'Original'},
              {id: 'percent', label: 'Prozent'},
              {id: 'dimensions', label: 'Pixel'},
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setResizeMode(m.id as typeof resizeMode)}
                className={`rounded py-1.5 text-xs font-medium transition-colors ${
                  resizeMode === m.id
                    ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {resizeMode === 'percent' && (
            <div className="mt-3">
              <div className="flex justify-between text-xs">
                <span className="text-zinc-500">Faktor</span>
                <span className="font-mono">{options.scalePercent}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={200}
                step={5}
                value={options.scalePercent || 100}
                onChange={(e) =>
                  setOptions((prev) => ({...prev, scalePercent: Number(e.target.value)}))
                }
                className="vs-range mt-1.5 w-full"
              />
            </div>
          )}

          {resizeMode === 'dimensions' && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <input
                type="number"
                placeholder="Max Breite (px)"
                value={options.width || ''}
                onChange={(e) =>
                  setOptions((prev) => ({
                    ...prev,
                    width: e.target.value ? Number(e.target.value) : undefined,
                  }))
                }
                className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <input
                type="number"
                placeholder="Max Höhe (px)"
                value={options.height || ''}
                onChange={(e) =>
                  setOptions((prev) => ({
                    ...prev,
                    height: e.target.value ? Number(e.target.value) : undefined,
                  }))
                }
                className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Drehung</span>
          <div className="flex items-center gap-1">
            {([0, 90, 180, 270] as const).map((deg) => (
              <button
                key={deg}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, rotate: deg}))}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                  options.rotate === deg
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                    : 'border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'
                }`}
              >
                {deg === 90 && <RotateCw className="h-3 w-3" />}
                {deg}°
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Schwarz-Weiß (Graustufen)
            </span>
            <input
              type="checkbox"
              checked={options.grayscale}
              onChange={(e) => setOptions((prev) => ({...prev, grayscale: e.target.checked}))}
              className="h-4 w-4 accent-zinc-900 dark:accent-white"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              EXIF-Metadaten entfernen
            </span>
            <input
              type="checkbox"
              checked={options.stripMetadata}
              onChange={(e) => setOptions((prev) => ({...prev, stripMetadata: e.target.checked}))}
              className="h-4 w-4 accent-zinc-900 dark:accent-white"
            />
          </label>
        </div>
      </section>

      {/* Right Queue */}
      <section className="xl:col-span-8 space-y-5">
        <FileDropzone
          accept="image/*,.png,.jpg,.jpeg,.webp,.avif,.tiff,.gif,.svg"
          multiple
          compact={items.length > 0}
          title="Bilder für Stapel-Konvertierung hier ablegen"
          subtitle="PNG, JPG, WebP, AVIF, TIFF, GIF, SVG"
          onFiles={handleAddFiles}
        />

        {items.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Bilder ({items.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={clearAll}
                  className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Leeren
                </button>
                {doneCount > 1 && (
                  <button
                    type="button"
                    onClick={downloadAllDone}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Alle speichern ({doneCount})
                  </button>
                )}
                <button
                  type="button"
                  disabled={batchRunning}
                  onClick={convertAll}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {batchRunning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowRight className="h-3.5 w-3.5" />
                  )}
                  Alle konvertieren
                </button>
              </div>
            </div>

            {batchProgress && (
              <div className="border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
                <TaskProgressBar
                  compact
                  progress={batchProgress}
                  onCancel={
                    batchRunning
                      ? () => {
                          batchCancelRef.current = true;
                        }
                      : undefined
                  }
                />
              </div>
            )}

            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {items.map((item) => {
                const deltaPct =
                  item.result && item.file.size > 0
                    ? Math.round(((item.result.outputSizeBytes - item.file.size) / item.file.size) * 100)
                    : null;

                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 items-center gap-3.5">
                      <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900">
                        <img
                          src={item.result?.outputUrl || item.previewUrl}
                          alt={item.file.name}
                          className="h-full w-full object-cover"
                        />
                        {!item.previewUrl && (
                          <div className="flex h-full w-full items-center justify-center">
                            <ImageIcon className="h-4 w-4 text-zinc-400" />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {item.file.name}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                          {formatBytes(item.file.size)}
                          {item.width && item.height ? ` · ${item.width}×${item.height} px` : ''}
                          {item.result && (
                            <>
                              {' → '}
                              <span className="text-zinc-900 dark:text-zinc-100">
                                {formatBytes(item.result.outputSizeBytes)}
                              </span>
                              {deltaPct !== null && (
                                <span> ({deltaPct > 0 ? `+${deltaPct}%` : `${deltaPct}%`})</span>
                              )}
                            </>
                          )}
                        </p>
                        {item.status === 'error' && item.error && (
                          <p className="mt-1 flex items-center gap-1 text-xs text-red-600 dark:text-red-400">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                            {item.error}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.status === 'done' && item.result ? (
                        <button
                          type="button"
                          onClick={() =>
                            item.result && triggerBlobDownload(item.result.blob, item.result.filename)
                          }
                          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Speichern
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={item.status === 'converting'}
                          onClick={() => convertOne(item.id)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          {item.status === 'converting' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ArrowRight className="h-3.5 w-3.5" />
                          )}
                          Konvertieren
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Bild entfernen"
                        onClick={() => removeItem(item.id)}
                        className="rounded-md p-2 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
