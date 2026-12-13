import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Play,
  Pause,
  Square,
  Scissors,
  Download,
  RotateCcw,
  Volume2,
  Sliders,
  Loader2,
  AlertCircle,
  Check,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {commandAdapter} from '../core/runtimeAdapter';
import type {AudioProcessOptions} from '../shared/types';
import {formatBytes, formatTimecode, triggerBlobDownload} from '../utils/formatters';

const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

const EQ_PRESETS: Array<{name: string; bands: number[]}> = [
  {name: 'Flat', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]},
  {name: 'Podcast Clarity', bands: [-4, -3, -1, 0, 1, 3, 4, 3, 1, 0]},
  {name: 'Vocal Boost', bands: [-3, -2, 0, 1, 3, 4, 3, 2, 1, 0]},
  {name: 'Bass Boost', bands: [7, 6, 4, 2, 0, 0, 0, 1, 2, 2]},
  {name: 'Studio Master', bands: [2, 1, 0, -1, 0, 1, 2, 2, 3, 2]},
  {name: 'Warm Vinyl', bands: [3, 4, 2, 1, 0, -1, -2, -3, -4, -5]},
  {name: 'Treble Crisp', bands: [-1, -1, 0, 0, 0, 1, 3, 5, 6, 5]},
  {name: 'Acoustic', bands: [2, 2, 1, 0, 1, 1, 2, 3, 2, 1]},
];

export function AudioEditorTab() {
  const [file, setFile] = useState<File | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [decodeError, setDecodeError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [zoom, setZoom] = useState(1);

  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [cutMode, setCutMode] = useState<'keep' | 'remove'>('keep');

  const [gainDb, setGainDb] = useState(0);
  const [normalize, setNormalize] = useState(false);
  const [highpassHz, setHighpassHz] = useState(0);
  const [lowpassHz, setLowpassHz] = useState(20000);
  const [fadeInSec, setFadeInSec] = useState(0);
  const [fadeOutSec, setFadeOutSec] = useState(0);
  const [eqBands, setEqBands] = useState<number[]>([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const [activePreset, setActivePreset] = useState('Flat');

  const [outputFormat, setOutputFormat] = useState<AudioProcessOptions['outputFormat']>('mp3');
  const [bitrate, setBitrate] = useState<AudioProcessOptions['bitrate']>('320k');
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; msg: string} | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const hpNodeRef = useRef<BiquadFilterNode | null>(null);
  const lpNodeRef = useRef<BiquadFilterNode | null>(null);
  const eqNodesRef = useRef<BiquadFilterNode[]>([]);
  const playStartCtxTimeRef = useRef(0);
  const playOffsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const draggingHandleRef = useRef<'start' | 'end' | 'seek' | null>(null);

  const stopPlayback = useCallback((resetToStart = false) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
        sourceRef.current.disconnect();
      } catch {
        // already stopped
      }
      sourceRef.current = null;
    }
    setIsPlaying(false);
    if (resetToStart) {
      playOffsetRef.current = trimStart;
      setPlayheadSec(trimStart);
    }
  }, [trimStart]);

  useEffect(() => {
    return () => {
      stopPlayback();
      audioCtxRef.current?.close().catch(() => undefined);
    };
  }, [stopPlayback]);

  // Live update DSP nodes while audio is playing
  useEffect(() => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(Math.pow(10, gainDb / 20), ctx.currentTime, 0.02);
    }
    if (hpNodeRef.current) {
      hpNodeRef.current.frequency.setTargetAtTime(Math.max(20, highpassHz), ctx.currentTime, 0.02);
    }
    if (lpNodeRef.current) {
      lpNodeRef.current.frequency.setTargetAtTime(Math.min(20000, Math.max(200, lowpassHz)), ctx.currentTime, 0.02);
    }
    eqNodesRef.current.forEach((node, idx) => {
      node.gain.setTargetAtTime(eqBands[idx] || 0, ctx.currentTime, 0.02);
    });
  }, [gainDb, highpassHz, lowpassHz, eqBands]);

  const handleLoadFile = async (files: File[]) => {
    const picked = files[0];
    if (!picked) return;
    stopPlayback();
    setFile(picked);
    setDecoding(true);
    setDecodeError(null);
    setExportStatus(null);

    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext();
      }
      const arrayBuf = await picked.arrayBuffer();
      const decoded = await audioCtxRef.current.decodeAudioData(arrayBuf);
      setAudioBuffer(decoded);
      setTrimStart(0);
      setTrimEnd(decoded.duration);
      setPlayheadSec(0);
      playOffsetRef.current = 0;
    } catch {
      setAudioBuffer(null);
      setDecodeError('Audiospur konnte im Browser nicht dekodiert werden. Prüfe das Dateiformat.');
    } finally {
      setDecoding(false);
    }
  };

  const startPlayback = async (fromSec?: number) => {
    if (!audioBuffer) return;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioContext();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    stopPlayback(false);

    const startPos = Math.max(0, Math.min(fromSec ?? playheadSec, audioBuffer.duration - 0.05));
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = Math.max(20, highpassHz);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(20000, Math.max(200, lowpassHz));

    const eqNodes = EQ_FREQUENCIES.map((freq, idx) => {
      const filter = ctx.createBiquadFilter();
      filter.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.0;
      filter.gain.value = eqBands[idx] || 0;
      return filter;
    });

    const gain = ctx.createGain();
    gain.gain.value = Math.pow(10, gainDb / 20);

    // Connect chain: source -> hp -> lp -> eq[0..9] -> gain -> destination
    source.connect(hp);
    hp.connect(lp);
    let tail: AudioNode = lp;
    eqNodes.forEach((node) => {
      tail.connect(node);
      tail = node;
    });
    tail.connect(gain);
    gain.connect(ctx.destination);

    sourceRef.current = source;
    hpNodeRef.current = hp;
    lpNodeRef.current = lp;
    eqNodesRef.current = eqNodes;
    gainNodeRef.current = gain;

    playStartCtxTimeRef.current = ctx.currentTime;
    playOffsetRef.current = startPos;

    source.onended = () => {
      setIsPlaying(false);
    };

    source.start(0, startPos);
    setIsPlaying(true);

    const tick = () => {
      if (!audioCtxRef.current || !sourceRef.current) return;
      const elapsed = audioCtxRef.current.currentTime - playStartCtxTimeRef.current;
      const current = playOffsetRef.current + elapsed;

      if (cutMode === 'keep' && trimEnd > trimStart && current >= trimEnd) {
        stopPlayback(false);
        setPlayheadSec(trimStart);
        playOffsetRef.current = trimStart;
        return;
      }

      if (current >= audioBuffer.duration) {
        stopPlayback(true);
        return;
      }

      setPlayheadSec(current);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  // Draw Waveform Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !audioBuffer) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0) return;

    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    const width = rect.width;
    const height = rect.height;
    const isDark = document.documentElement.classList.contains('dark');

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = isDark ? '#09090b' : '#fafafa';
    ctx.fillRect(0, 0, width, height);

    // Center axis
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    const duration = audioBuffer.duration;
    const channelData = audioBuffer.getChannelData(0);
    const visibleDuration = duration / zoom;
    const centerTime = Math.min(
      Math.max(visibleDuration / 2, playheadSec),
      Math.max(visibleDuration / 2, duration - visibleDuration / 2),
    );
    const viewStart = zoom === 1 ? 0 : Math.max(0, centerTime - visibleDuration / 2);
    const viewEnd = zoom === 1 ? duration : Math.min(duration, viewStart + visibleDuration);

    const startSample = Math.floor((viewStart / duration) * channelData.length);
    const endSample = Math.floor((viewEnd / duration) * channelData.length);
    const samplesPerPx = Math.max(1, Math.floor((endSample - startSample) / width));

    const gainScale = Math.min(2.5, Math.pow(10, gainDb / 20));

    // Selection overlay
    const timeToX = (t: number) => ((t - viewStart) / (viewEnd - viewStart)) * width;
    const selX1 = Math.max(0, Math.min(width, timeToX(trimStart)));
    const selX2 = Math.max(0, Math.min(width, timeToX(trimEnd)));

    if (selX2 > selX1) {
      ctx.fillStyle =
        cutMode === 'keep'
          ? isDark
            ? 'rgba(255,255,255,0.07)'
            : 'rgba(0,0,0,0.06)'
          : 'rgba(220,38,38,0.16)';
      ctx.fillRect(selX1, 0, selX2 - selX1, height);
    }

    // Draw waveform bars
    ctx.fillStyle = isDark ? '#e4e4e7' : '#18181b';
    const midY = height / 2;
    const maxAmp = height * 0.43;

    for (let x = 0; x < width; x++) {
      const idxStart = startSample + x * samplesPerPx;
      let min = 0;
      let max = 0;
      for (let i = 0; i < samplesPerPx; i++) {
        const sample = channelData[idxStart + i];
        if (sample === undefined) break;
        if (sample < min) min = sample;
        if (sample > max) max = sample;
      }
      const ampTop = Math.min(maxAmp, Math.abs(max) * gainScale * maxAmp);
      const ampBot = Math.min(maxAmp, Math.abs(min) * gainScale * maxAmp);
      const barH = Math.max(1, ampTop + ampBot);
      ctx.fillRect(x, midY - ampTop, 1, barH);
    }

    // In / Out markers
    ctx.strokeStyle = isDark ? '#ffffff' : '#09090b';
    ctx.lineWidth = 1.5;
    [selX1, selX2].forEach((markerX) => {
      if (markerX >= 0 && markerX <= width) {
        ctx.beginPath();
        ctx.moveTo(markerX, 0);
        ctx.lineTo(markerX, height);
        ctx.stroke();
      }
    });

    // Playhead
    const playX = timeToX(playheadSec);
    if (playX >= 0 && playX <= width) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();
    }
  }, [audioBuffer, playheadSec, trimStart, trimEnd, cutMode, zoom, gainDb]);

  const pointerTimeFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    if (!canvasRef.current || !audioBuffer) return 0;
    const rect = canvasRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const duration = audioBuffer.duration;
    const visibleDuration = duration / zoom;
    const centerTime = Math.min(
      Math.max(visibleDuration / 2, playheadSec),
      Math.max(visibleDuration / 2, duration - visibleDuration / 2),
    );
    const viewStart = zoom === 1 ? 0 : Math.max(0, centerTime - visibleDuration / 2);
    return Math.max(0, Math.min(duration, viewStart + ratio * visibleDuration));
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!audioBuffer || !canvasRef.current) return;
    const t = pointerTimeFromEvent(e);
    const tol = (audioBuffer.duration / zoom) * 0.02;
    if (Math.abs(t - trimStart) < tol) {
      draggingHandleRef.current = 'start';
    } else if (Math.abs(t - trimEnd) < tol) {
      draggingHandleRef.current = 'end';
    } else {
      draggingHandleRef.current = 'seek';
      setPlayheadSec(t);
      playOffsetRef.current = t;
      if (isPlaying) void startPlayback(t);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingHandleRef.current || !audioBuffer) return;
    const t = pointerTimeFromEvent(e);
    if (draggingHandleRef.current === 'start') {
      setTrimStart(Math.min(t, trimEnd - 0.1));
    } else if (draggingHandleRef.current === 'end') {
      setTrimEnd(Math.max(t, trimStart + 0.1));
    } else if (draggingHandleRef.current === 'seek') {
      setPlayheadSec(t);
      playOffsetRef.current = t;
    }
  };

  const handleCanvasPointerUp = () => {
    draggingHandleRef.current = null;
  };

  const applyPreset = (presetName: string, bands: number[]) => {
    setActivePreset(presetName);
    setEqBands([...bands]);
  };

  const resetAllSettings = () => {
    setGainDb(0);
    setNormalize(false);
    setHighpassHz(0);
    setLowpassHz(20000);
    setFadeInSec(0);
    setFadeOutSec(0);
    setEqBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    setActivePreset('Flat');
    if (audioBuffer) {
      setTrimStart(0);
      setTrimEnd(audioBuffer.duration);
    }
  };

  const handleExport = async () => {
    if (!file || !audioBuffer) return;
    setExporting(true);
    setExportStatus(null);
    try {
      const result = await commandAdapter.processAudio(file, {
        trimStart,
        trimEnd,
        cutMode,
        gainDb,
        normalize,
        highpassHz,
        lowpassHz,
        fadeInSec,
        fadeOutSec,
        eqBands,
        outputFormat,
        bitrate,
        durationSec: audioBuffer.duration,
      });
      triggerBlobDownload(result.blob, result.filename);
      setExportStatus({
        ok: true,
        msg: `Exportiert: ${result.filename} (${formatBytes(result.outputSizeBytes)})`,
      });
    } catch (err) {
      setExportStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Export fehlgeschlagen',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {!file ? (
        <FileDropzone
          accept="audio/*,video/*,.wav,.mp3,.flac,.ogg,.m4a,.opus"
          title="Audio- oder Videodatei für den Editor laden"
          subtitle="Wellenform-Schnitt, Verstärkung, Hoch-/Tiefpass-Filter & 10-Band-EQ in Echtzeit"
          onFiles={handleLoadFile}
        />
      ) : (
        <>
          {/* Transport & Waveform Header */}
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-950 dark:text-white">
                  {file.name}
                </p>
                <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                  {formatBytes(file.size)}
                  {audioBuffer && (
                    <>
                      {' · '}
                      {formatTimecode(audioBuffer.duration)}
                      {' · '}
                      {audioBuffer.sampleRate} Hz
                      {' · '}
                      {audioBuffer.numberOfChannels} Ch
                    </>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => (isPlaying ? stopPlayback(false) : void startPlayback())}
                  disabled={!audioBuffer || decoding}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {isPlaying ? 'Pause' : 'Abspielen'}
                </button>
                <button
                  type="button"
                  onClick={() => stopPlayback(true)}
                  disabled={!audioBuffer}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Square className="h-3 w-3" />
                  Stopp
                </button>
                <button
                  type="button"
                  onClick={resetAllSettings}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </button>
                <label className="cursor-pointer rounded-md border border-zinc-300 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
                  Neue Datei
                  <input
                    type="file"
                    accept="audio/*,video/*"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void handleLoadFile(Array.from(e.target.files));
                    }}
                  />
                </label>
              </div>
            </div>

            {/* Waveform Display */}
            <div className="mt-4">
              {decoding ? (
                <div className="flex h-44 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Dekodiere Audiospur…
                </div>
              ) : decodeError ? (
                <div className="flex h-44 items-center justify-center gap-2 rounded-lg border border-red-300 bg-red-50/40 px-4 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  {decodeError}
                </div>
              ) : (
                <canvas
                  ref={canvasRef}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  className="h-44 w-full cursor-crosshair rounded-lg border border-zinc-200 dark:border-zinc-800"
                />
              )}

              {/* Selection & Zoom Toolbar */}
              {audioBuffer && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-3 font-mono text-zinc-600 dark:text-zinc-400">
                    <span>Playhead: {formatTimecode(playheadSec)}</span>
                    <span aria-hidden="true">·</span>
                    <span>In: {formatTimecode(trimStart)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Out: {formatTimecode(trimEnd)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Auswahl: {formatTimecode(Math.max(0, trimEnd - trimStart))}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setTrimStart(Math.min(playheadSec, trimEnd - 0.1))}
                      className="rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      In = Playhead
                    </button>
                    <button
                      type="button"
                      onClick={() => setTrimEnd(Math.max(playheadSec, trimStart + 0.1))}
                      className="rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      Out = Playhead
                    </button>

                    <div className="ml-2 flex items-center rounded-md border border-zinc-200 p-0.5 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() => setCutMode('keep')}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                          cutMode === 'keep'
                            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                            : 'text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        <Scissors className="h-3 w-3" />
                        Bereich behalten
                      </button>
                      <button
                        type="button"
                        onClick={() => setCutMode('remove')}
                        className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                          cutMode === 'remove'
                            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                            : 'text-zinc-600 dark:text-zinc-400'
                        }`}
                      >
                        Bereich herausschneiden
                      </button>
                    </div>

                    <div className="ml-2 flex items-center rounded-md border border-zinc-200 p-0.5 dark:border-zinc-800">
                      {[1, 2, 4, 8].map((z) => (
                        <button
                          key={z}
                          type="button"
                          onClick={() => setZoom(z)}
                          className={`rounded px-2 py-1 font-mono text-[11px] transition-colors ${
                            zoom === z
                              ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                              : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                          }`}
                        >
                          {z}x
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Controls Grid: Gain & Filter | 10-Band EQ | Export */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Gain, Filter & Fades */}
            <section className="lg:col-span-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-5">
              <div className="flex items-center gap-2">
                <Volume2 className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Verstärkung & Filter
                </h3>
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Verstärkung (Gain)</span>
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {gainDb > 0 ? `+${gainDb}` : gainDb} dB
                  </span>
                </div>
                <input
                  type="range"
                  min={-24}
                  max={24}
                  step={0.5}
                  value={gainDb}
                  onChange={(e) => setGainDb(Number(e.target.value))}
                  className="vs-range mt-2 w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Hochpass-Filter (Trittschall)</span>
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {highpassHz === 0 ? 'Aus' : `${highpassHz} Hz`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={600}
                  step={10}
                  value={highpassHz}
                  onChange={(e) => setHighpassHz(Number(e.target.value))}
                  className="vs-range mt-2 w-full"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Tiefpass-Filter (Höhen-Cut)</span>
                  <span className="font-mono text-zinc-900 dark:text-zinc-100">
                    {lowpassHz >= 20000 ? 'Aus' : `${(lowpassHz / 1000).toFixed(1)} kHz`}
                  </span>
                </div>
                <input
                  type="range"
                  min={1000}
                  max={20000}
                  step={250}
                  value={lowpassHz}
                  onChange={(e) => setLowpassHz(Number(e.target.value))}
                  className="vs-range mt-2 w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">Fade In</span>
                    <span className="font-mono text-zinc-900 dark:text-zinc-100">{fadeInSec}s</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.2}
                    value={fadeInSec}
                    onChange={(e) => setFadeInSec(Number(e.target.value))}
                    className="vs-range mt-1.5 w-full"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">Fade Out</span>
                    <span className="font-mono text-zinc-900 dark:text-zinc-100">{fadeOutSec}s</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.2}
                    value={fadeOutSec}
                    onChange={(e) => setFadeOutSec(Number(e.target.value))}
                    className="vs-range mt-1.5 w-full"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
                <div>
                  <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                    Loudness Normalisierung
                  </span>
                  <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                    EBU R128 (-14 LUFS Zielpegel)
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={normalize}
                  onChange={(e) => setNormalize(e.target.checked)}
                  className="h-4 w-4 accent-zinc-900 dark:accent-white"
                />
              </label>
            </section>

            {/* 10-Band EQ + Presets */}
            <section className="lg:col-span-8 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70 flex flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Sliders className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                      10-Band Equalizer
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {EQ_PRESETS.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() => applyPreset(preset.name, preset.bands)}
                        className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                          activePreset === preset.name
                            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                            : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Vertical Sliders Grid */}
                <div className="mt-6 grid grid-cols-10 gap-2 rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
                  {EQ_LABELS.map((label, idx) => {
                    const val = eqBands[idx];
                    return (
                      <div key={label} className="flex flex-col items-center gap-2">
                        <span className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                          {val > 0 ? `+${val}` : val}
                        </span>
                        <div className="flex h-36 items-center justify-center">
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={0.5}
                            value={val}
                            onChange={(e) => {
                              const next = [...eqBands];
                              next[idx] = Number(e.target.value);
                              setEqBands(next);
                              setActivePreset('Benutzerdefiniert');
                            }}
                            style={{writingMode: 'vertical-lr', direction: 'rtl'}}
                            className="h-32 w-4 cursor-pointer accent-zinc-900 dark:accent-white"
                            aria-label={`${label} Hz`}
                          />
                        </div>
                        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          {label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Export Footer */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1 rounded-md border border-zinc-200 p-0.5 dark:border-zinc-800">
                    {(['mp3', 'wav', 'flac', 'ogg'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setOutputFormat(fmt)}
                        className={`rounded px-2.5 py-1 font-mono text-xs uppercase transition-colors ${
                          outputFormat === fmt
                            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                            : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white'
                        }`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>

                  {(outputFormat === 'mp3' || outputFormat === 'ogg') && (
                    <select
                      value={bitrate}
                      onChange={(e) => setBitrate(e.target.value as AudioProcessOptions['bitrate'])}
                      className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      <option value="128k">128 kbps</option>
                      <option value="192k">192 kbps</option>
                      <option value="256k">256 kbps</option>
                      <option value="320k">320 kbps</option>
                    </select>
                  )}

                  {exportStatus && (
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs ${
                        exportStatus.ok ? 'text-zinc-900 dark:text-zinc-100' : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {exportStatus.ok ? <Check className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                      {exportStatus.msg}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!audioBuffer || exporting}
                  onClick={handleExport}
                  className="inline-flex items-center gap-2 rounded-md bg-zinc-950 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  {exporting ? 'Rendere Audio…' : 'Master exportieren'}
                </button>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
