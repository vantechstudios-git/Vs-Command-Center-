import React, {useEffect, useRef, useState} from 'react';
import {
  Play,
  Pause,
  Download,
  Maximize2,
  Loader2,
  AlertCircle,
  Check,
  Columns,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {GpuEncoderSelect} from '../components/GpuEncoderSelect';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  TransferProgress,
  UpscaleMode,
  UpscaleScale,
  UpscaleSpeedProfile,
  VideoUpscaleOptions,
} from '../shared/types';
import {createAnime4KRenderer, type Anime4KRenderer} from '../utils/anime4kShader';
import {formatBytes, triggerResultDownload} from '../utils/formatters';

const UPSCALE_MODES: Array<{id: UpscaleMode; title: string; desc: string}> = [
  {
    id: 'anime4k_a',
    title: 'Anime4K Mode A (Restore + Sharp)',
    desc: 'Kanten-Rekonstruktion, Line-Thinning & Contrast Adaptive Sharpen.',
  },
  {
    id: 'anime4k_b',
    title: 'Anime4K Mode B (Denoise + De-Ring)',
    desc: 'Rauschunterdrückung gegen Kompressionsartefakte + Spline-Upscale.',
  },
  {
    id: 'anime4k_c',
    title: 'Anime4K Mode C (Ultra Line-Art)',
    desc: 'Starke Konturen-Schärfung für 2D-Animation & gezeichnete Inhalte.',
  },
  {
    id: 'realesrgan_crisp',
    title: 'Real-ESRGAN Style (CAS + Lanczos)',
    desc: 'Detail-Verstärkung für Realfilm, CGI und Gaming-Aufnahmen.',
  },
  {
    id: 'pixel_hqx',
    title: 'Pixel Art (HQx / Nearest)',
    desc: 'Verlustfreie Vergrößerung ohne Unschärfe für Retro-Sprites.',
  },
];

export function VideoUpscalerTab() {
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [splitPos, setSplitPos] = useState(0.5);
  const [videoDims, setVideoDims] = useState<{w: number; h: number} | null>(null);

  const [options, setOptions] = useState<VideoUpscaleOptions>({
    mode: 'anime4k_a',
    scale: '2x',
    sharpness: 0.85,
    denoise: 0.25,
    lineWeight: 0.5,
    codec: 'h264',
    crf: 18,
    gpuPreference: 'auto',
    speedProfile: 'fast',
  });

  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TransferProgress | null>(null);
  const [demoProgress, setDemoProgress] = useState<TransferProgress | null>(null);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; msg: string} | null>(null);
  const [webglUnsupported, setWebglUnsupported] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Anime4KRenderer | null>(null);
  const rafRef = useRef<number | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const optionsRef = useRef(options);
  const splitRef = useRef(splitPos);

  optionsRef.current = options;
  splitRef.current = splitPos;

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !videoUrl) return;

    const renderer = createAnime4KRenderer(canvas);
    if (!renderer) {
      setWebglUnsupported(true);
      return;
    }
    rendererRef.current = renderer;

    const loop = () => {
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        renderer.renderFrame(video, {
          split: splitRef.current,
          sharpness: optionsRef.current.sharpness,
          denoise: optionsRef.current.denoise,
          lineWeight: optionsRef.current.lineWeight,
          mode: optionsRef.current.mode,
        });
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [videoUrl]);

  const handleLoadFile = (files: File[]) => {
    const picked = files[0];
    if (!picked) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setFile(picked);
    setVideoUrl(URL.createObjectURL(picked));
    setPlaying(false);
    setExportStatus(null);
    setVideoDims(null);
  };

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      await video.play();
      setPlaying(true);
    } else {
      video.pause();
      setPlaying(false);
    }
  };

  const handleExportUpscale = async () => {
    if (!file) return;
    exportAbortRef.current?.abort();
    const ac = new AbortController();
    exportAbortRef.current = ac;

    setExporting(true);
    setExportProgress({phase: 'uploading', pct: 0, label: `Starte Upload (${file.name})…`});
    setExportStatus(null);
    try {
      const res = await commandAdapter.upscaleVideo(
        file,
        options,
        (p) => setExportProgress(p),
        ac.signal,
      );
      triggerResultDownload(res);
      const encTag = res.encoderUsed ? ` · ${res.encoderUsed}` : '';
      setExportStatus({
        ok: true,
        msg: `Fertig: ${res.filename} (${formatBytes(res.outputSizeBytes)}${encTag})`,
      });
    } catch (err) {
      setExportStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Upscaling fehlgeschlagen',
      });
    } finally {
      exportAbortRef.current = null;
      setExporting(false);
      setExportProgress(null);
    }
  };

  const handleCancelUpscale = () => {
    exportAbortRef.current?.abort();
    if (exportProgress?.jobId) {
      void commandAdapter.cancelRenderJob(exportProgress.jobId);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left: Filter & Shader Controls */}
      <section className="xl:col-span-4 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
            Upscale & Anime4K Filter
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Echtzeit-Shader-Vorschau im Browser und hochauflösender FFmpeg-Export.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Filter-Pipeline
          </label>
          <div className="space-y-1.5">
            {UPSCALE_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, mode: m.id}))}
                className={`w-full rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                  options.mode === m.id
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                    : 'border-zinc-200 bg-zinc-50/70 text-zinc-800 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-200 dark:hover:border-zinc-600'
                }`}
              >
                <p className="text-xs font-semibold">{m.title}</p>
                <p
                  className={`mt-0.5 text-[11px] ${
                    options.mode === m.id
                      ? 'text-zinc-300 dark:text-zinc-700'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {m.desc}
                </p>
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Ziel-Skalierung (Export)
          </label>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {(['2x', '1080p', '2160p'] as UpscaleScale[]).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, scale: sc}))}
                className={`rounded-md border py-2 font-mono text-xs font-medium transition-colors ${
                  options.scale === sc
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                    : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900'
                }`}
              >
                {sc === '2160p' ? '4K (2160p)' : sc}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <div>
            <div className="flex justify-between text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Schärfe (CAS)</span>
              <span className="font-mono text-zinc-900 dark:text-zinc-100">
                {Math.round(options.sharpness * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={options.sharpness}
              onChange={(e) => setOptions((prev) => ({...prev, sharpness: Number(e.target.value)}))}
              className="vs-range mt-1.5 w-full"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Denoise / De-Block</span>
              <span className="font-mono text-zinc-900 dark:text-zinc-100">
                {Math.round(options.denoise * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={options.denoise}
              onChange={(e) => setOptions((prev) => ({...prev, denoise: Number(e.target.value)}))}
              className="vs-range mt-1.5 w-full"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">
                Linien-Dünnung (Anime4K)
              </span>
              <span className="font-mono text-zinc-900 dark:text-zinc-100">
                {Math.round(options.lineWeight * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={options.lineWeight}
              onChange={(e) =>
                setOptions((prev) => ({...prev, lineWeight: Number(e.target.value)}))
              }
              className="vs-range mt-1.5 w-full"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              Video-Codec
            </label>
            <select
              value={options.codec}
              onChange={(e) =>
                setOptions((prev) => ({...prev, codec: e.target.value as 'h264' | 'h265'}))
              }
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            >
              <option value="h264">H.264 (MP4)</option>
              <option value="h265">H.265 / HEVC</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              Qualität (CRF {options.crf})
            </label>
            <input
              type="range"
              min={14}
              max={26}
              step={1}
              value={options.crf}
              onChange={(e) => setOptions((prev) => ({...prev, crf: Number(e.target.value)}))}
              className="vs-range mt-3 w-full"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Filter-Geschwindigkeit
          </label>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {(
              [
                {id: 'fast' as UpscaleSpeedProfile, label: 'Schnell'},
                {id: 'balanced' as UpscaleSpeedProfile, label: 'Ausgewogen'},
                {id: 'quality' as UpscaleSpeedProfile, label: 'Ultra Detail'},
              ]
            ).map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => setOptions((prev) => ({...prev, speedProfile: sp.id}))}
                className={`rounded-md border py-1.5 text-[11px] font-medium transition-colors ${
                  (options.speedProfile || 'fast') === sp.id
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                    : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900'
                }`}
              >
                {sp.label}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            Schnell nutzt Pre-Scale-Filter & GPU-Scaling für maximale FPS; Ultra Detail nutzt zeitlichen CPU-Denoiser.
          </p>
        </div>

        <GpuEncoderSelect
          value={options.gpuPreference || 'auto'}
          onChange={(gpuPreference) => setOptions((prev) => ({...prev, gpuPreference}))}
        />
      </section>

      {/* Right: Split-Screen WebGL2 Viewport & Export */}
      <section className="xl:col-span-8 space-y-5">
        {!file || !videoUrl ? (
          <div className="space-y-3">
            <FileDropzone
              accept="video/*,.mp4,.mkv,.webm,.mov,.avi"
              title="Video für Anime4K Upscaling hier ablegen"
              subtitle="Live WebGL2-Vergleich + GPU-beschleunigter MP4-Export (Chunked-Upload bis 16 GB)"
              onFiles={handleLoadFile}
            />
            <div className="flex justify-center">
              <button
                type="button"
                onClick={async () => {
                  const c = document.createElement('canvas');
                  c.width = 480;
                  c.height = 270;
                  const ctx = c.getContext('2d');
                  if (!ctx) return;
                  const stream = c.captureStream(24);
                  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
                    ? 'video/webm;codecs=vp8'
                    : 'video/webm';
                  const rec = new MediaRecorder(stream, {mimeType: mime});
                  const chunks: BlobPart[] = [];
                  rec.ondataavailable = (ev) => {
                    if (ev.data.size > 0) chunks.push(ev.data);
                  };
                  rec.onstop = () => {
                    const blob = new Blob(chunks, {type: 'video/webm'});
                    const sampleFile = new File([blob], 'anime4k_test_360p.webm', {type: 'video/webm'});
                    setDemoProgress(null);
                    handleLoadFile([sampleFile]);
                  };
                  setDemoProgress({phase: 'processing', pct: 2, label: 'Erzeuge 270p Demo-Clip…'});
                  rec.start();
                  let frame = 0;
                  const timer = setInterval(() => {
                    frame++;
                    setDemoProgress({
                      phase: 'processing',
                      pct: Math.round((frame / 48) * 100),
                      label: `Erzeuge 270p Demo-Clip (${frame}/48 Frames)…`,
                    });
                    ctx.fillStyle = '#18181b';
                    ctx.fillRect(0, 0, c.width, c.height);
                    // Cel-shaded style outlines & geometric shapes for Anime4K edge testing
                    for (let i = 0; i < 6; i++) {
                      const angle = frame * 0.04 + i * 1.05;
                      const x = 240 + Math.cos(angle) * 90;
                      const y = 135 + Math.sin(angle * 1.3) * 55;
                      ctx.beginPath();
                      ctx.arc(x, y, 28 + (i % 3) * 8, 0, Math.PI * 2);
                      ctx.fillStyle = i % 2 === 0 ? '#e4e4e7' : '#52525b';
                      ctx.fill();
                      ctx.lineWidth = 3;
                      ctx.strokeStyle = '#09090b';
                      ctx.stroke();
                    }
                    ctx.strokeStyle = '#ffffff';
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(40, 220);
                    ctx.lineTo(440, 50 + Math.sin(frame * 0.08) * 30);
                    ctx.stroke();

                    if (frame >= 48) {
                      clearInterval(timer);
                      rec.stop();
                    }
                  }, 1000 / 24);
                }}
                disabled={Boolean(demoProgress)}
                className="rounded-md border border-zinc-300 px-3.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Demo-Clip (270p Testmuster) erzeugen
              </button>
            </div>
            {demoProgress && <TaskProgressBar progress={demoProgress} />}
          </div>
        ) : (
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-950 dark:text-white">
                  {file.name}
                </p>
                <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                  {formatBytes(file.size)}
                  {videoDims && ` · Quelle: ${videoDims.w}×${videoDims.h} px`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {playing ? 'Pause' : 'Abspielen'}
                </button>

                <label className="cursor-pointer rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
                  Video wechseln
                  <input
                    type="file"
                    accept="video/*,.mp4,.mkv,.webm,.mov"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) handleLoadFile(Array.from(e.target.files));
                    }}
                  />
                </label>

                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleExportUpscale}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {exporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {exporting
                    ? exportProgress
                      ? `${exportProgress.phase === 'uploading' ? 'Upload' : 'Rendere'} ${exportProgress.pct}%…`
                      : 'Rendere Upscale…'
                    : 'Video hochskalieren'}
                </button>
              </div>
            </div>

            {exporting && exportProgress && (
              <TaskProgressBar progress={exportProgress} onCancel={handleCancelUpscale} />
            )}

            {exportStatus && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-xs ${
                  exportStatus.ok
                    ? 'border-zinc-300 bg-zinc-50 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
                    : 'border-red-300 bg-red-50/50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
                }`}
              >
                {exportStatus.ok ? (
                  <Check className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{exportStatus.msg}</span>
              </div>
            )}

            {/* Hidden video source feeding WebGL2 */}
            <video
              ref={videoRef}
              src={videoUrl}
              loop
              muted
              playsInline
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                setVideoDims({w: v.videoWidth, h: v.videoHeight});
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              className="hidden"
            />

            {/* Interactive Split-Screen WebGL2 Canvas */}
            {webglUnsupported ? (
              <div className="flex h-72 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-100 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                WebGL2 wird in diesem Browser nicht unterstützt; Server-Export funktioniert dennoch.
              </div>
            ) : (
              <div className="relative overflow-hidden rounded-lg border border-zinc-200 bg-black dark:border-zinc-800">
                <canvas ref={canvasRef} className="block max-h-[460px] w-full object-contain" />

                {/* Curtain Divider Line */}
                <div
                  style={{left: `${splitPos * 100}%`}}
                  className="pointer-events-none absolute inset-y-0 w-px bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.8)]"
                />

                {/* Corner Labels */}
                <div className="pointer-events-none absolute left-3 top-3 rounded bg-black/70 px-2 py-0.5 font-mono text-[11px] text-white">
                  Original
                </div>
                <div className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded bg-white/90 px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-950">
                  <Maximize2 className="h-3 w-3" />
                  {UPSCALE_MODES.find((m) => m.id === options.mode)?.title.split(' (')[0]}
                </div>
              </div>
            )}

            {/* Split Slider */}
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400 shrink-0">
                <Columns className="h-3.5 w-3.5" />
                <span>Vergleichs-Regler</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={splitPos}
                onChange={(e) => setSplitPos(Number(e.target.value))}
                className="vs-range flex-1"
                aria-label="Vorher-Nachher-Vergleich"
              />
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400 w-12 text-right">
                {Math.round(splitPos * 100)}%
              </span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
