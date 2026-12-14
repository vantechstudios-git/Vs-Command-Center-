import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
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
  ShieldCheck,
  Repeat,
  Activity,
  Gauge,
  Sparkles,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {AudioProcessOptions, TransferProgress} from '../shared/types';
import {formatBytes, formatTimecode, triggerResultDownload} from '../utils/formatters';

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

const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const LOG_MIN_FREQ = Math.log10(MIN_FREQ);
const LOG_MAX_FREQ = Math.log10(MAX_FREQ);
const LIMITER_CEILING_LINEAR = 0.94; // ~ -0.54 dBTP

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

function buildBiquadCoeffs(
  type: 'highpass' | 'lowpass' | 'peaking' | 'lowshelf' | 'highshelf',
  f0: number,
  sampleRate: number,
  gainDb: number,
  q = 1.0,
): BiquadCoeffs {
  const clampedFreq = Math.max(10, Math.min(sampleRate * 0.48, f0));
  const w0 = (2 * Math.PI * clampedFreq) / sampleRate;
  const cos0 = Math.cos(w0);
  const sin0 = Math.sin(w0);

  if (type === 'highpass') {
    const alpha = sin0 / (2 * Math.SQRT1_2);
    return {
      b0: (1 + cos0) / 2,
      b1: -(1 + cos0),
      b2: (1 + cos0) / 2,
      a0: 1 + alpha,
      a1: -2 * cos0,
      a2: 1 - alpha,
    };
  }
  if (type === 'lowpass') {
    const alpha = sin0 / (2 * Math.SQRT1_2);
    return {
      b0: (1 - cos0) / 2,
      b1: 1 - cos0,
      b2: (1 - cos0) / 2,
      a0: 1 + alpha,
      a1: -2 * cos0,
      a2: 1 - alpha,
    };
  }

  const A = Math.pow(10, gainDb / 40);
  if (type === 'peaking') {
    const alpha = sin0 / (2 * q);
    return {
      b0: 1 + alpha * A,
      b1: -2 * cos0,
      b2: 1 - alpha * A,
      a0: 1 + alpha / A,
      a1: -2 * cos0,
      a2: 1 - alpha / A,
    };
  }
  const alpha = sin0 * Math.SQRT1_2;
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  if (type === 'lowshelf') {
    return {
      b0: A * (A + 1 - (A - 1) * cos0 + twoSqrtAAlpha),
      b1: 2 * A * (A - 1 - (A + 1) * cos0),
      b2: A * (A + 1 - (A - 1) * cos0 - twoSqrtAAlpha),
      a0: A + 1 + (A - 1) * cos0 + twoSqrtAAlpha,
      a1: -2 * (A - 1 + (A + 1) * cos0),
      a2: A + 1 + (A - 1) * cos0 - twoSqrtAAlpha,
    };
  }
  return {
    b0: A * (A + 1 + (A - 1) * cos0 + twoSqrtAAlpha),
    b1: -2 * A * (A - 1 + (A + 1) * cos0),
    b2: A * (A + 1 + (A - 1) * cos0 - twoSqrtAAlpha),
    a0: A + 1 - (A - 1) * cos0 + twoSqrtAAlpha,
    a1: 2 * (A - 1 - (A + 1) * cos0),
    a2: A + 1 - (A - 1) * cos0 - twoSqrtAAlpha,
  };
}

function evalBiquadDb(c: BiquadCoeffs, freq: number, sampleRate: number): number {
  const w = (2 * Math.PI * freq) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);
  const numRe = c.b0 + c.b1 * cosW + c.b2 * cos2W;
  const numIm = -(c.b1 * sinW + c.b2 * sin2W);
  const denRe = c.a0 + c.a1 * cosW + c.a2 * cos2W;
  const denIm = -(c.a1 * sinW + c.a2 * sin2W);
  const mag2 = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-12, mag2));
}

function freqToNormX(freq: number): number {
  const clamped = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
  return (Math.log10(clamped) - LOG_MIN_FREQ) / (LOG_MAX_FREQ - LOG_MIN_FREQ);
}

function normXToFreq(normX: number): number {
  const clamped = Math.max(0, Math.min(1, normX));
  return Math.pow(10, LOG_MIN_FREQ + clamped * (LOG_MAX_FREQ - LOG_MIN_FREQ));
}

function linearToDbfs(amp: number): number {
  if (amp <= 0.00001) return -60;
  return Math.max(-60, Math.min(0, 20 * Math.log10(amp)));
}

export function AudioEditorTab() {
  const [file, setFile] = useState<File | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [sourcePeakLinear, setSourcePeakLinear] = useState<number>(0);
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
  const [preventClipping, setPreventClipping] = useState(true);
  const [compressor, setCompressor] = useState(false);
  const [mono, setMono] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [highpassHz, setHighpassHz] = useState(0);
  const [lowpassHz, setLowpassHz] = useState(20000);
  const [fadeInSec, setFadeInSec] = useState(0);
  const [fadeOutSec, setFadeOutSec] = useState(0);
  const [eqBands, setEqBands] = useState<number[]>([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const [activePreset, setActivePreset] = useState('Flat');

  const [bypassFx, setBypassFx] = useState(false);
  const [loopSelection, setLoopSelection] = useState(false);
  const [clipLatched, setClipLatched] = useState(false);
  const [liveMeterText, setLiveMeterText] = useState<{peakL: number; peakR: number}>({
    peakL: -60,
    peakR: -60,
  });

  const [outputFormat, setOutputFormat] = useState<AudioProcessOptions['outputFormat']>('mp3');
  const [bitrate, setBitrate] = useState<AudioProcessOptions['bitrate']>('320k');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TransferProgress | null>(null);
  const [fileLoadProgress, setFileLoadProgress] = useState<TransferProgress | null>(null);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; msg: string} | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | undefined>(undefined);

  // Canvas & DSP refs
  const waveformCanvasRef = useRef<HTMLCanvasElement>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement>(null);
  const meterCanvasRef = useRef<HTMLCanvasElement>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const dryGainRef = useRef<GainNode | null>(null);
  const wetGainRef = useRef<GainNode | null>(null);
  const hpNodeRef = useRef<BiquadFilterNode | null>(null);
  const lpNodeRef = useRef<BiquadFilterNode | null>(null);
  const eqNodesRef = useRef<BiquadFilterNode[]>([]);
  const compDryRef = useRef<GainNode | null>(null);
  const compWetRef = useRef<GainNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const limDryRef = useRef<GainNode | null>(null);
  const limWetRef = useRef<GainNode | null>(null);
  const masterBusRef = useRef<GainNode | null>(null);
  const analyserMainRef = useRef<AnalyserNode | null>(null);
  const analyserLRef = useRef<AnalyserNode | null>(null);
  const analyserRRef = useRef<AnalyserNode | null>(null);

  const playStartCtxTimeRef = useRef(0);
  const playOffsetRef = useRef(0);
  const playbackSpeedRef = useRef(playbackSpeed);
  const loopSelectionRef = useRef(loopSelection);
  const trimStartRef = useRef(trimStart);
  const trimEndRef = useRef(trimEnd);
  const cutModeRef = useRef(cutMode);
  const isPlayingRef = useRef(isPlaying);

  const playheadRafRef = useRef<number | null>(null);
  const visualRafRef = useRef<number | null>(null);
  const draggingHandleRef = useRef<'start' | 'end' | 'seek' | null>(null);
  const draggingEqBandRef = useRef<number | null>(null);

  // Smoothed meter / FFT states
  const fftSmoothedRef = useRef<Float32Array | null>(null);
  const meterHoldRef = useRef<{
    rmsL: number;
    rmsR: number;
    peakL: number;
    peakR: number;
    holdL: number;
    holdR: number;
    holdTimeL: number;
    holdTimeR: number;
    lastUiUpdate: number;
  }>({
    rmsL: -60,
    rmsR: -60,
    peakL: -60,
    peakR: -60,
    holdL: -60,
    holdR: -60,
    holdTimeL: 0,
    holdTimeR: 0,
    lastUiUpdate: 0,
  });

  // Keep refs synced for RAF loops
  useEffect(() => {
    loopSelectionRef.current = loopSelection;
  }, [loopSelection]);
  useEffect(() => {
    trimStartRef.current = trimStart;
  }, [trimStart]);
  useEffect(() => {
    trimEndRef.current = trimEnd;
  }, [trimEnd]);
  useEffect(() => {
    cutModeRef.current = cutMode;
  }, [cutMode]);
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Derived source & estimated output peaks
  const sourcePeakDb = useMemo(() => linearToDbfs(sourcePeakLinear), [sourcePeakLinear]);
  const maxEqBoostDb = useMemo(() => Math.max(0, ...eqBands), [eqBands]);
  const estimatedPeakDb = useMemo(() => {
    if (sourcePeakLinear <= 0) return -60;
    const rawPeak = sourcePeakDb + gainDb + maxEqBoostDb * 0.65 + (compressor ? 1.2 : 0);
    return preventClipping ? Math.min(-0.5, rawPeak) : rawPeak;
  }, [sourcePeakLinear, sourcePeakDb, gainDb, maxEqBoostDb, compressor, preventClipping]);
  const willClipUnprotected = !preventClipping && sourcePeakLinear > 0 && estimatedPeakDb > -0.1;

  const stopPlayback = useCallback((resetToStart = false) => {
    if (playheadRafRef.current !== null) {
      cancelAnimationFrame(playheadRafRef.current);
      playheadRafRef.current = null;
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
    isPlayingRef.current = false;
    if (resetToStart) {
      playOffsetRef.current = trimStartRef.current;
      setPlayheadSec(trimStartRef.current);
    }
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback();
      if (visualRafRef.current !== null) {
        cancelAnimationFrame(visualRafRef.current);
      }
      audioCtxRef.current?.close().catch(() => undefined);
    };
  }, [stopPlayback]);

  // Live update all DSP parameters without stopping playback
  useEffect(() => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;

    if (dryGainRef.current && wetGainRef.current) {
      dryGainRef.current.gain.setTargetAtTime(bypassFx ? 1 : 0, now, 0.012);
      wetGainRef.current.gain.setTargetAtTime(bypassFx ? 0 : 1, now, 0.012);
    }
    if (hpNodeRef.current) {
      hpNodeRef.current.frequency.setTargetAtTime(highpassHz > 0 ? Math.max(20, highpassHz) : 10, now, 0.015);
    }
    if (lpNodeRef.current) {
      lpNodeRef.current.frequency.setTargetAtTime(
        lowpassHz < 20000 ? Math.max(200, lowpassHz) : Math.min(22000, ctx.sampleRate * 0.48),
        now,
        0.015,
      );
    }
    eqNodesRef.current.forEach((node, idx) => {
      node.gain.setTargetAtTime(eqBands[idx] || 0, now, 0.015);
    });
    if (compDryRef.current && compWetRef.current) {
      compDryRef.current.gain.setTargetAtTime(compressor ? 0 : 1, now, 0.015);
      compWetRef.current.gain.setTargetAtTime(compressor ? 1 : 0, now, 0.015);
    }
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(Math.pow(10, gainDb / 20), now, 0.015);
    }
    if (limDryRef.current && limWetRef.current) {
      limDryRef.current.gain.setTargetAtTime(preventClipping ? 0 : 1, now, 0.012);
      limWetRef.current.gain.setTargetAtTime(preventClipping ? 1 : 0, now, 0.012);
    }
    if (masterBusRef.current) {
      masterBusRef.current.channelCountMode = mono ? 'explicit' : 'max';
      masterBusRef.current.channelCount = mono ? 1 : 2;
    }
    if (sourceRef.current && isPlayingRef.current) {
      const elapsed = ctx.currentTime - playStartCtxTimeRef.current;
      playOffsetRef.current = playOffsetRef.current + elapsed * playbackSpeedRef.current;
      playStartCtxTimeRef.current = ctx.currentTime;
      sourceRef.current.playbackRate.setTargetAtTime(playbackSpeed, now, 0.02);
    }
    playbackSpeedRef.current = playbackSpeed;
  }, [
    gainDb,
    highpassHz,
    lowpassHz,
    eqBands,
    bypassFx,
    compressor,
    preventClipping,
    mono,
    playbackSpeed,
  ]);

  const handleLoadFile = async (files: File[]) => {
    const picked = files[0];
    if (!picked) return;
    stopPlayback();
    setFile(picked);
    setDecoding(true);
    setFileLoadProgress({
      phase: 'processing',
      pct: 15,
      label: `Lese ${picked.name} (${formatBytes(picked.size)})…`,
    });
    setDecodeError(null);
    setExportStatus(null);
    setClipLatched(false);

    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext();
      }
      const arrayBuf = await picked.arrayBuffer();
      setFileLoadProgress({
        phase: 'processing',
        pct: 55,
        label: 'Dekodiere Audiospur & Wellenform…',
      });
      const decoded = await audioCtxRef.current.decodeAudioData(arrayBuf);
      setFileLoadProgress({
        phase: 'processing',
        pct: 88,
        label: 'Analysiere Peak-Pegel & Kanäle…',
      });

      // Compute true sample peak across all channels
      let maxAbs = 0;
      for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
        const data = decoded.getChannelData(ch);
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i]);
          if (v > maxAbs) maxAbs = v;
        }
      }

      setAudioBuffer(decoded);
      setSourcePeakLinear(maxAbs);
      setTrimStart(0);
      setTrimEnd(decoded.duration);
      setPlayheadSec(0);
      playOffsetRef.current = 0;
    } catch {
      setAudioBuffer(null);
      setSourcePeakLinear(0);
      setDecodeError('Audiospur konnte im Browser nicht dekodiert werden. Prüfe das Dateiformat.');
    } finally {
      setDecoding(false);
      setFileLoadProgress(null);
    }
  };

  const startPlayback = useCallback(
    async (fromSec?: number) => {
      if (!audioBuffer) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      stopPlayback(false);

      const requested = fromSec ?? playheadSec;
      let startPos = Math.max(0, Math.min(requested, Math.max(0, audioBuffer.duration - 0.03)));
      if (cutModeRef.current === 'keep' && trimEndRef.current > trimStartRef.current) {
        if (startPos >= trimEndRef.current - 0.02 || startPos < trimStartRef.current) {
          startPos = trimStartRef.current;
        }
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.playbackRate.value = playbackSpeedRef.current;

      // Parallel Dry (A) and Wet (B) paths for instant glitch-free A/B bypass
      const dryGain = ctx.createGain();
      dryGain.gain.value = bypassFx ? 1 : 0;

      const wetGain = ctx.createGain();
      wetGain.gain.value = bypassFx ? 0 : 1;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.Q.value = Math.SQRT1_2;
      hp.frequency.value = highpassHz > 0 ? Math.max(20, highpassHz) : 10;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = Math.SQRT1_2;
      lp.frequency.value = lowpassHz < 20000 ? Math.max(200, lowpassHz) : Math.min(22000, ctx.sampleRate * 0.48);

      const eqNodes = EQ_FREQUENCIES.map((freq, idx) => {
        const filter = ctx.createBiquadFilter();
        filter.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
        filter.frequency.value = freq;
        filter.Q.value = 1.0;
        filter.gain.value = eqBands[idx] || 0;
        return filter;
      });

      // Switchable Dynamics Compressor
      const compDry = ctx.createGain();
      compDry.gain.value = compressor ? 0 : 1;
      const compWet = ctx.createGain();
      compWet.gain.value = compressor ? 1 : 0;

      const compNode = ctx.createDynamicsCompressor();
      compNode.threshold.value = -16;
      compNode.knee.value = 6;
      compNode.ratio.value = 3.5;
      compNode.attack.value = 0.012;
      compNode.release.value = 0.14;
      const compMakeup = ctx.createGain();
      compMakeup.gain.value = Math.pow(10, 2 / 20);

      const postCompBus = ctx.createGain();

      // Master Gain
      const gain = ctx.createGain();
      gain.gain.value = Math.pow(10, gainDb / 20);

      // Switchable Brickwall Limiter ("Keine Übersteuerung erlaubt")
      const limDry = ctx.createGain();
      limDry.gain.value = preventClipping ? 0 : 1;
      const limWet = ctx.createGain();
      limWet.gain.value = preventClipping ? 1 : 0;

      const limiterNode = ctx.createDynamicsCompressor();
      limiterNode.threshold.value = -1.0;
      limiterNode.knee.value = 0;
      limiterNode.ratio.value = 20;
      limiterNode.attack.value = 0.001;
      limiterNode.release.value = 0.05;

      // Hard safety ceiling via WaveShaper + 0.94 ceiling so live playback NEVER clips above -0.5 dBTP
      const safetyShaper = ctx.createWaveShaper();
      const curve = new Float32Array(2048);
      for (let i = 0; i < curve.length; i++) {
        const x = (i * 2) / (curve.length - 1) - 1;
        curve[i] = Math.max(-LIMITER_CEILING_LINEAR, Math.min(LIMITER_CEILING_LINEAR, x));
      }
      safetyShaper.curve = curve;
      safetyShaper.oversample = '2x';

      const masterBus = ctx.createGain();
      masterBus.channelCountMode = mono ? 'explicit' : 'max';
      masterBus.channelCount = mono ? 1 : 2;

      // Analysers (FFT + Stereo L/R metering)
      const analyserMain = ctx.createAnalyser();
      analyserMain.fftSize = 2048;
      analyserMain.smoothingTimeConstant = 0.78;

      const splitter = ctx.createChannelSplitter(2);
      const analyserL = ctx.createAnalyser();
      analyserL.fftSize = 1024;
      const analyserR = ctx.createAnalyser();
      analyserR.fftSize = 1024;

      // Connect Dry branch
      source.connect(dryGain);
      dryGain.connect(masterBus);

      // Connect Wet branch: source -> hp -> lp -> eq[0..9] -> (comp or bypass) -> gain -> (limiter or bypass) -> wetGain -> masterBus
      source.connect(hp);
      hp.connect(lp);
      let tail: AudioNode = lp;
      eqNodes.forEach((node) => {
        tail.connect(node);
        tail = node;
      });

      tail.connect(compDry);
      compDry.connect(postCompBus);
      tail.connect(compNode);
      compNode.connect(compMakeup);
      compMakeup.connect(compWet);
      compWet.connect(postCompBus);

      postCompBus.connect(gain);

      gain.connect(limDry);
      limDry.connect(wetGain);
      gain.connect(limiterNode);
      limiterNode.connect(safetyShaper);
      safetyShaper.connect(limWet);
      limWet.connect(wetGain);

      wetGain.connect(masterBus);

      // Output + Analysers
      masterBus.connect(analyserMain);
      masterBus.connect(splitter);
      splitter.connect(analyserL, 0);
      splitter.connect(analyserR, audioBuffer.numberOfChannels > 1 && !mono ? 1 : 0);
      masterBus.connect(ctx.destination);

      sourceRef.current = source;
      dryGainRef.current = dryGain;
      wetGainRef.current = wetGain;
      hpNodeRef.current = hp;
      lpNodeRef.current = lp;
      eqNodesRef.current = eqNodes;
      compDryRef.current = compDry;
      compWetRef.current = compWet;
      gainNodeRef.current = gain;
      limDryRef.current = limDry;
      limWetRef.current = limWet;
      masterBusRef.current = masterBus;
      analyserMainRef.current = analyserMain;
      analyserLRef.current = analyserL;
      analyserRRef.current = analyserR;

      playStartCtxTimeRef.current = ctx.currentTime;
      playOffsetRef.current = startPos;

      source.onended = () => {
        if (sourceRef.current === source) {
          setIsPlaying(false);
          isPlayingRef.current = false;
        }
      };

      source.start(0, startPos);
      setIsPlaying(true);
      isPlayingRef.current = true;

      const tick = () => {
        if (!audioCtxRef.current || sourceRef.current !== source) return;
        const elapsed = audioCtxRef.current.currentTime - playStartCtxTimeRef.current;
        const current = playOffsetRef.current + elapsed * playbackSpeedRef.current;

        if (cutModeRef.current === 'keep' && trimEndRef.current > trimStartRef.current && current >= trimEndRef.current) {
          if (loopSelectionRef.current) {
            void startPlayback(trimStartRef.current);
            return;
          }
          stopPlayback(false);
          setPlayheadSec(trimStartRef.current);
          playOffsetRef.current = trimStartRef.current;
          return;
        }

        if (current >= audioBuffer.duration) {
          if (loopSelectionRef.current) {
            void startPlayback(cutModeRef.current === 'keep' ? trimStartRef.current : 0);
            return;
          }
          stopPlayback(true);
          return;
        }

        setPlayheadSec(current);
        playheadRafRef.current = requestAnimationFrame(tick);
      };
      playheadRafRef.current = requestAnimationFrame(tick);
    },
    [
      audioBuffer,
      playheadSec,
      stopPlayback,
      bypassFx,
      highpassHz,
      lowpassHz,
      eqBands,
      compressor,
      gainDb,
      preventClipping,
      mono,
    ],
  );

  // Spacebar shortcut for Play/Pause when not typing in an input
  useEffect(() => {
    if (!audioBuffer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      e.preventDefault();
      if (isPlayingRef.current) {
        stopPlayback(false);
      } else {
        void startPlayback();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [audioBuffer, startPlayback, stopPlayback]);

  // Precompute combined biquad filter coefficients whenever EQ / HP / LP changes
  const activeFilterChain = useMemo(() => {
    const sr = audioBuffer?.sampleRate || 48000;
    const list: BiquadCoeffs[] = [];
    if (highpassHz > 0) {
      list.push(buildBiquadCoeffs('highpass', highpassHz, sr, 0));
    }
    if (lowpassHz < 20000) {
      list.push(buildBiquadCoeffs('lowpass', lowpassHz, sr, 0));
    }
    EQ_FREQUENCIES.forEach((freq, idx) => {
      const db = eqBands[idx] || 0;
      if (Math.abs(db) >= 0.05) {
        const type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
        list.push(buildBiquadCoeffs(type, freq, sr, db, 1.0));
      }
    });
    return {sr, list};
  }, [audioBuffer, highpassHz, lowpassHz, eqBands]);

  // Live 60fps Canvas loop for FFT Spectrum + EQ Curve + Stereo dBFS VU Meter
  useEffect(() => {
    if (!audioBuffer) return;
    let mounted = true;
    const fftRaw = new Uint8Array(1024);
    const timeL = new Float32Array(1024);
    const timeR = new Float32Array(1024);

    const drawVisualizers = (nowMs: number) => {
      if (!mounted) return;
      const isDark = document.documentElement.classList.contains('dark');

      // 1) Draw Spectrum + Real-Time EQ/Filter Curve
      const specCanvas = spectrumCanvasRef.current;
      if (specCanvas) {
        const rect = specCanvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const dpr = window.devicePixelRatio || 1;
          const targetW = Math.floor(rect.width * dpr);
          const targetH = Math.floor(rect.height * dpr);
          if (specCanvas.width !== targetW || specCanvas.height !== targetH) {
            specCanvas.width = targetW;
            specCanvas.height = targetH;
          }
          const ctx = specCanvas.getContext('2d');
          if (ctx) {
            ctx.save();
            ctx.scale(dpr, dpr);
            const w = rect.width;
            const h = rect.height;
            const padL = 34;
            const padR = 12;
            const padT = 14;
            const padB = 22;
            const plotW = Math.max(10, w - padL - padR);
            const plotH = Math.max(10, h - padT - padB);

            ctx.fillStyle = isDark ? '#09090b' : '#fafafa';
            ctx.fillRect(0, 0, w, h);

            // Grid dB horizontal lines (-15 to +15 dB)
            const dbMin = -18;
            const dbMax = 18;
            const dbToY = (db: number) => {
              const clamped = Math.max(dbMin, Math.min(dbMax, db));
              return padT + ((dbMax - clamped) / (dbMax - dbMin)) * plotH;
            };

            ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';

            [-12, -6, 0, 6, 12].forEach((db) => {
              const y = dbToY(db);
              ctx.strokeStyle =
                db === 0
                  ? isDark
                    ? 'rgba(255,255,255,0.22)'
                    : 'rgba(0,0,0,0.2)'
                  : isDark
                    ? 'rgba(255,255,255,0.07)'
                    : 'rgba(0,0,0,0.07)';
              ctx.lineWidth = db === 0 ? 1 : 0.75;
              ctx.beginPath();
              ctx.moveTo(padL, y);
              ctx.lineTo(padL + plotW, y);
              ctx.stroke();

              ctx.fillStyle = isDark ? 'rgba(161,161,170,0.8)' : 'rgba(113,113,122,0.9)';
              ctx.fillText(db > 0 ? `+${db}` : `${db}`, padL - 5, y);
            });

            // Vertical log-frequency grid lines
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            EQ_FREQUENCIES.forEach((freq, idx) => {
              const x = padL + freqToNormX(freq) * plotW;
              ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
              ctx.lineWidth = 0.75;
              ctx.beginPath();
              ctx.moveTo(x, padT);
              ctx.lineTo(x, padT + plotH);
              ctx.stroke();
              ctx.fillStyle = isDark ? 'rgba(161,161,170,0.85)' : 'rgba(113,113,122,0.9)';
              ctx.fillText(EQ_LABELS[idx], x, padT + plotH + 5);
            });

            // Live FFT Spectrum Bars
            const barCount = 64;
            if (!fftSmoothedRef.current || fftSmoothedRef.current.length !== barCount) {
              fftSmoothedRef.current = new Float32Array(barCount);
            }
            const smoothed = fftSmoothedRef.current;

            const analyser = analyserMainRef.current;
            const activeCtx = audioCtxRef.current;
            if (isPlayingRef.current && analyser && activeCtx) {
              analyser.getByteFrequencyData(fftRaw);
              const binHz = activeCtx.sampleRate / analyser.fftSize;
              for (let b = 0; b < barCount; b++) {
                const f0 = normXToFreq(b / barCount);
                const f1 = normXToFreq((b + 1) / barCount);
                const i0 = Math.max(1, Math.floor(f0 / binHz));
                const i1 = Math.min(fftRaw.length - 1, Math.max(i0, Math.ceil(f1 / binHz)));
                let peak = 0;
                for (let k = i0; k <= i1; k++) {
                  if (fftRaw[k] > peak) peak = fftRaw[k];
                }
                const target = peak / 255;
                smoothed[b] = target > smoothed[b] ? target : smoothed[b] * 0.86 + target * 0.14;
              }
            } else {
              for (let b = 0; b < barCount; b++) {
                smoothed[b] *= 0.88;
                if (smoothed[b] < 0.004) smoothed[b] = 0;
              }
            }

            const barGap = 1.5;
            const barW = Math.max(1.5, plotW / barCount - barGap);
            ctx.fillStyle = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(24,24,27,0.13)';
            for (let b = 0; b < barCount; b++) {
              const norm = smoothed[b];
              if (norm <= 0.005) continue;
              const bh = norm * plotH;
              const bx = padL + (b / barCount) * plotW;
              ctx.fillRect(bx, padT + plotH - bh, barW, bh);
            }

            // Real-Time EQ + HP + LP Frequency Response Curve
            const curveSteps = 160;
            const zeroY = dbToY(0);

            ctx.save();
            ctx.beginPath();
            ctx.rect(padL, padT, plotW, plotH);
            ctx.clip();

            ctx.beginPath();
            for (let i = 0; i <= curveSteps; i++) {
              const t = i / curveSteps;
              const freq = normXToFreq(t);
              let totalDb = 0;
              for (let f = 0; f < activeFilterChain.list.length; f++) {
                totalDb += evalBiquadDb(activeFilterChain.list[f], freq, activeFilterChain.sr);
              }
              const x = padL + t * plotW;
              const y = dbToY(totalDb);
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }

            // Shaded fill towards 0 dB line
            ctx.save();
            ctx.lineTo(padL + plotW, zeroY);
            ctx.lineTo(padL, zeroY);
            ctx.closePath();
            ctx.fillStyle = bypassFx
              ? isDark
                ? 'rgba(255,255,255,0.03)'
                : 'rgba(0,0,0,0.03)'
              : isDark
                ? 'rgba(255,255,255,0.11)'
                : 'rgba(9,9,11,0.09)';
            ctx.fill();
            ctx.restore();

            // Stroke response line
            ctx.strokeStyle = bypassFx
              ? isDark
                ? 'rgba(255,255,255,0.35)'
                : 'rgba(9,9,11,0.35)'
              : isDark
                ? '#ffffff'
                : '#09090b';
            ctx.lineWidth = 2;
            ctx.setLineDash(bypassFx ? [5, 4] : []);
            ctx.stroke();
            ctx.setLineDash([]);

            // Draggable EQ Band Handle Dots
            EQ_FREQUENCIES.forEach((freq, idx) => {
              const x = padL + freqToNormX(freq) * plotW;
              const y = dbToY(eqBands[idx] || 0);
              const isDragged = draggingEqBandRef.current === idx;
              ctx.beginPath();
              ctx.arc(x, y, isDragged ? 5.5 : 3.5, 0, Math.PI * 2);
              ctx.fillStyle = isDark ? '#ffffff' : '#09090b';
              ctx.fill();
              if (isDragged) {
                ctx.strokeStyle = isDark ? '#09090b' : '#ffffff';
                ctx.lineWidth = 1.5;
                ctx.stroke();
              }
            });

            ctx.restore();

            // Subtle corner legend
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillStyle = isDark ? 'rgba(212,212,216,0.75)' : 'rgba(63,63,70,0.85)';
            const hpLabel = highpassHz > 0 ? `HP ${highpassHz}Hz` : 'HP Aus';
            const lpLabel = lowpassHz < 20000 ? `LP ${(lowpassHz / 1000).toFixed(1)}kHz` : 'LP Aus';
            const modeTag = bypassFx ? 'A/B: ORIGINAL (BYPASS)' : `LIVE EQ · ${hpLabel} · ${lpLabel}`;
            ctx.fillText(modeTag, padL + 6, padT + 2);

            ctx.restore();
          }
        }
      }

      // 2) Draw Live Stereo dBFS VU / Peak Meter
      const meterCanvas = meterCanvasRef.current;
      if (meterCanvas) {
        const rect = meterCanvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const dpr = window.devicePixelRatio || 1;
          const targetW = Math.floor(rect.width * dpr);
          const targetH = Math.floor(rect.height * dpr);
          if (meterCanvas.width !== targetW || meterCanvas.height !== targetH) {
            meterCanvas.width = targetW;
            meterCanvas.height = targetH;
          }

          const state = meterHoldRef.current;
          const aL = analyserLRef.current;
          const aR = analyserRRef.current;

          if (isPlayingRef.current && aL && aR) {
            aL.getFloatTimeDomainData(timeL);
            aR.getFloatTimeDomainData(timeR);
            let sumL = 0;
            let maxL = 0;
            let sumR = 0;
            let maxR = 0;
            for (let i = 0; i < timeL.length; i++) {
              const vl = Math.abs(timeL[i]);
              const vr = Math.abs(timeR[i]);
              sumL += vl * vl;
              sumR += vr * vr;
              if (vl > maxL) maxL = vl;
              if (vr > maxR) maxR = vr;
            }
            const rmsLDb = linearToDbfs(Math.sqrt(sumL / timeL.length));
            const rmsRDb = linearToDbfs(Math.sqrt(sumR / timeR.length));
            const peakLDb = linearToDbfs(maxL);
            const peakRDb = linearToDbfs(maxR);

            state.rmsL = rmsLDb > state.rmsL ? rmsLDb : state.rmsL * 0.85 + rmsLDb * 0.15;
            state.rmsR = rmsRDb > state.rmsR ? rmsRDb : state.rmsR * 0.85 + rmsRDb * 0.15;
            state.peakL = peakLDb > state.peakL ? peakLDb : state.peakL * 0.82 + peakLDb * 0.18;
            state.peakR = peakRDb > state.peakR ? peakRDb : state.peakR * 0.82 + peakRDb * 0.18;

            if (peakLDb >= state.holdL || nowMs - state.holdTimeL > 1400) {
              state.holdL = peakLDb;
              state.holdTimeL = nowMs;
            }
            if (peakRDb >= state.holdR || nowMs - state.holdTimeR > 1400) {
              state.holdR = peakRDb;
              state.holdTimeR = nowMs;
            }

            if (maxL >= 0.995 || maxR >= 0.995) {
              setClipLatched(true);
            }
          } else {
            state.rmsL = Math.max(-60, state.rmsL - 1.8);
            state.rmsR = Math.max(-60, state.rmsR - 1.8);
            state.peakL = Math.max(-60, state.peakL - 2.0);
            state.peakR = Math.max(-60, state.peakR - 2.0);
            if (nowMs - state.holdTimeL > 1200) state.holdL = Math.max(-60, state.holdL - 1.5);
            if (nowMs - state.holdTimeR > 1200) state.holdR = Math.max(-60, state.holdR - 1.5);
          }

          if (nowMs - state.lastUiUpdate > 110) {
            state.lastUiUpdate = nowMs;
            setLiveMeterText({peakL: state.peakL, peakR: state.peakR});
          }

          const ctx = meterCanvas.getContext('2d');
          if (ctx) {
            ctx.save();
            ctx.scale(dpr, dpr);
            const w = rect.width;
            const h = rect.height;
            const padT = 10;
            const padB = 20;
            const scaleW = 28;
            const barAreaW = Math.max(20, w - scaleW - 12);
            const barW = Math.floor((barAreaW - 8) / 2);
            const meterH = Math.max(10, h - padT - padB);

            ctx.fillStyle = isDark ? '#09090b' : '#fafafa';
            ctx.fillRect(0, 0, w, h);

            const dbToMeterY = (db: number) => {
              const clamped = Math.max(-60, Math.min(0, db));
              return padT + ((0 - clamped) / 60) * meterH;
            };

            // Scale labels
            ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            [0, -6, -12, -24, -48].forEach((db) => {
              const y = dbToMeterY(db);
              ctx.fillStyle = db === 0 ? '#ef4444' : isDark ? '#71717a' : '#71717a';
              ctx.fillText(`${db}`, scaleW - 4, y);
              ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
              ctx.lineWidth = 0.75;
              ctx.beginPath();
              ctx.moveTo(scaleW, y);
              ctx.lineTo(w - 6, y);
              ctx.stroke();
            });

            // Draw L and R channel meters
            const channels = [
              {label: 'L', rms: state.rmsL, peak: state.peakL, hold: state.holdL, x: scaleW + 4},
              {label: 'R', rms: state.rmsR, peak: state.peakR, hold: state.holdR, x: scaleW + 4 + barW + 6},
            ];

            channels.forEach((ch) => {
              // Background track
              ctx.fillStyle = isDark ? '#18181b' : '#e4e4e7';
              ctx.fillRect(ch.x, padT, barW, meterH);

              // Peak body
              const peakY = dbToMeterY(ch.peak);
              const peakH = Math.max(0, padT + meterH - peakY);
              if (peakH > 0) {
                ctx.fillStyle =
                  ch.peak >= -0.4
                    ? '#ef4444'
                    : isDark
                      ? 'rgba(255,255,255,0.4)'
                      : 'rgba(24,24,27,0.35)';
                ctx.fillRect(ch.x, peakY, barW, peakH);
              }

              // RMS solid core
              const rmsY = dbToMeterY(ch.rms);
              const rmsH = Math.max(0, padT + meterH - rmsY);
              if (rmsH > 0) {
                ctx.fillStyle = isDark ? '#ffffff' : '#09090b';
                ctx.fillRect(ch.x, rmsY, barW, rmsH);
              }

              // Peak hold tick
              if (ch.hold > -59) {
                const holdY = dbToMeterY(ch.hold);
                ctx.fillStyle = ch.hold >= -0.4 ? '#ef4444' : isDark ? '#ffffff' : '#09090b';
                ctx.fillRect(ch.x, holdY - 1, barW, 2);
              }

              // Channel Label
              ctx.fillStyle = isDark ? '#a1a1aa' : '#52525b';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'top';
              ctx.fillText(ch.label, ch.x + barW / 2, padT + meterH + 5);
            });

            // Limiter ceiling marker line at -0.5 dB when preventClipping is active
            if (preventClipping && !bypassFx) {
              const limY = dbToMeterY(-0.5);
              ctx.strokeStyle = isDark ? '#e4e4e7' : '#18181b';
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(scaleW + 2, limY);
              ctx.lineTo(w - 4, limY);
              ctx.stroke();
              ctx.setLineDash([]);
            }

            ctx.restore();
          }
        }
      }

      visualRafRef.current = requestAnimationFrame(drawVisualizers);
    };

    visualRafRef.current = requestAnimationFrame(drawVisualizers);
    return () => {
      mounted = false;
      if (visualRafRef.current !== null) {
        cancelAnimationFrame(visualRafRef.current);
      }
    };
  }, [audioBuffer, activeFilterChain, eqBands, highpassHz, lowpassHz, bypassFx, preventClipping]);

  // Draw Enhanced Waveform Canvas (Gain, Fade Envelopes, Limiter Ceiling & Red Clipping Peaks)
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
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
    const midY = height / 2;
    const maxAmp = height * 0.44;
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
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

    const effectiveGainScale = bypassFx ? 1 : Math.pow(10, gainDb / 20);
    const timeToX = (t: number) => ((t - viewStart) / (viewEnd - viewStart)) * width;
    const selX1 = Math.max(0, Math.min(width, timeToX(trimStart)));
    const selX2 = Math.max(0, Math.min(width, timeToX(trimEnd)));

    // Selection overlay
    if (selX2 > selX1) {
      ctx.fillStyle =
        cutMode === 'keep'
          ? isDark
            ? 'rgba(255,255,255,0.07)'
            : 'rgba(0,0,0,0.06)'
          : 'rgba(220,38,38,0.16)';
      ctx.fillRect(selX1, 0, selX2 - selX1, height);
    }

    // Draw waveform bars with fade envelopes + clipping highlight
    const activeStart = cutMode === 'keep' ? trimStart : 0;
    const activeEnd = cutMode === 'keep' ? trimEnd : duration;
    const normalBarColor = isDark ? '#e4e4e7' : '#18181b';
    const clipBarColor = '#ef4444';

    for (let x = 0; x < width; x++) {
      const tAtX = viewStart + (x / width) * (viewEnd - viewStart);
      let fadeEnv = 1;
      if (!bypassFx) {
        if (fadeInSec > 0 && tAtX >= activeStart && tAtX < activeStart + fadeInSec) {
          fadeEnv = Math.min(fadeEnv, Math.max(0, (tAtX - activeStart) / fadeInSec));
        }
        if (fadeOutSec > 0 && tAtX <= activeEnd && tAtX > activeEnd - fadeOutSec) {
          fadeEnv = Math.min(fadeEnv, Math.max(0, (activeEnd - tAtX) / fadeOutSec));
        }
      }

      const idxStart = startSample + x * samplesPerPx;
      let min = 0;
      let max = 0;
      for (let i = 0; i < samplesPerPx; i++) {
        const sample = channelData[idxStart + i];
        if (sample === undefined) break;
        if (sample < min) min = sample;
        if (sample > max) max = sample;
      }

      const scaledMax = Math.abs(max) * effectiveGainScale * fadeEnv;
      const scaledMin = Math.abs(min) * effectiveGainScale * fadeEnv;
      const isClipping = !bypassFx && !preventClipping && (scaledMax > 1.0 || scaledMin > 1.0);

      const clampedMax =
        !bypassFx && preventClipping ? Math.min(LIMITER_CEILING_LINEAR, scaledMax) : Math.min(1.0, scaledMax);
      const clampedMin =
        !bypassFx && preventClipping ? Math.min(LIMITER_CEILING_LINEAR, scaledMin) : Math.min(1.0, scaledMin);

      const ampTop = clampedMax * maxAmp;
      const ampBot = clampedMin * maxAmp;
      const barH = Math.max(1, ampTop + ampBot);

      ctx.fillStyle = isClipping ? clipBarColor : normalBarColor;
      ctx.fillRect(x, midY - ampTop, 1, barH);
    }

    // Limiter ceiling guide lines when preventClipping is active
    if (preventClipping && !bypassFx) {
      const ceilOffset = LIMITER_CEILING_LINEAR * maxAmp;
      ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(9,9,11,0.22)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      [midY - ceilOffset, midY + ceilOffset].forEach((y) => {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      });
      ctx.setLineDash([]);
    }

    // Fade In / Fade Out visual ramps
    if (!bypassFx && (fadeInSec > 0 || fadeOutSec > 0)) {
      ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.55)' : 'rgba(9,9,11,0.55)';
      ctx.lineWidth = 1.25;
      if (fadeInSec > 0) {
        const x0 = timeToX(activeStart);
        const x1 = timeToX(activeStart + fadeInSec);
        ctx.beginPath();
        ctx.moveTo(x0, midY);
        ctx.lineTo(x1, midY - maxAmp * 0.9);
        ctx.stroke();
      }
      if (fadeOutSec > 0) {
        const x0 = timeToX(activeEnd - fadeOutSec);
        const x1 = timeToX(activeEnd);
        ctx.beginPath();
        ctx.moveTo(x0, midY - maxAmp * 0.9);
        ctx.lineTo(x1, midY);
        ctx.stroke();
      }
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
  }, [
    audioBuffer,
    playheadSec,
    trimStart,
    trimEnd,
    cutMode,
    zoom,
    gainDb,
    preventClipping,
    bypassFx,
    fadeInSec,
    fadeOutSec,
  ]);

  // Waveform pointer interaction
  const pointerTimeFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    if (!waveformCanvasRef.current || !audioBuffer) return 0;
    const rect = waveformCanvasRef.current.getBoundingClientRect();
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

  const handleWaveformPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!audioBuffer || !waveformCanvasRef.current) return;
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

  const handleWaveformPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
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

  const handleWaveformPointerUp = () => {
    draggingHandleRef.current = null;
  };

  // Interactive EQ Curve dragging directly on the spectrum canvas
  const updateEqBandFromSpectrumPointer = (e: React.PointerEvent<HTMLCanvasElement>, bandIdx: number) => {
    const canvas = spectrumCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const padT = 14;
    const padB = 22;
    const plotH = Math.max(10, rect.height - padT - padB);
    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top - padT) / plotH));
    const rawDb = 18 - relY * 36;
    const snapped = Math.round(Math.max(-12, Math.min(12, rawDb)) * 2) / 2;
    setEqBands((prev) => {
      if (prev[bandIdx] === snapped) return prev;
      const next = [...prev];
      next[bandIdx] = snapped;
      return next;
    });
    setActivePreset('Benutzerdefiniert');
  };

  const handleSpectrumPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = spectrumCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const padL = 34;
    const padR = 12;
    const plotW = Math.max(10, rect.width - padL - padR);
    const localX = e.clientX - rect.left;
    let closestIdx = 0;
    let minDist = Infinity;
    EQ_FREQUENCIES.forEach((freq, idx) => {
      const bandX = padL + freqToNormX(freq) * plotW;
      const d = Math.abs(localX - bandX);
      if (d < minDist) {
        minDist = d;
        closestIdx = idx;
      }
    });
    draggingEqBandRef.current = closestIdx;
    updateEqBandFromSpectrumPointer(e, closestIdx);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSpectrumPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingEqBandRef.current === null) return;
    updateEqBandFromSpectrumPointer(e, draggingEqBandRef.current);
  };

  const handleSpectrumPointerUp = () => {
    draggingEqBandRef.current = null;
  };

  const applyPreset = (presetName: string, bands: number[]) => {
    setActivePreset(presetName);
    setEqBands([...bands]);
  };

  const handleAutoGain = () => {
    if (sourcePeakLinear <= 0.0001) return;
    // Target -1.0 dBFS cleanly
    const idealGain = -1.0 - sourcePeakDb;
    const clamped = Math.round(Math.max(-24, Math.min(24, idealGain)) * 2) / 2;
    setGainDb(clamped);
    setClipLatched(false);
  };

  const resetAllSettings = () => {
    setGainDb(0);
    setNormalize(false);
    setPreventClipping(true);
    setCompressor(false);
    setMono(false);
    setPlaybackSpeed(1.0);
    setHighpassHz(0);
    setLowpassHz(20000);
    setFadeInSec(0);
    setFadeOutSec(0);
    setEqBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    setActivePreset('Flat');
    setBypassFx(false);
    setClipLatched(false);
    if (audioBuffer) {
      setTrimStart(0);
      setTrimEnd(audioBuffer.duration);
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
    if (activeJobIdRef.current) {
      void commandAdapter.cancelRenderJob(activeJobIdRef.current);
    }
  };

  const handleExport = async () => {
    if (!file || !audioBuffer) return;
    const ac = new AbortController();
    exportAbortRef.current = ac;
    activeJobIdRef.current = undefined;
    setExporting(true);
    setExportProgress({phase: 'uploading', pct: 0, label: 'Starte Audio-Master-Export…'});
    setExportStatus(null);
    try {
      const result = await commandAdapter.processAudio(
        file,
        {
          trimStart,
          trimEnd,
          cutMode,
          gainDb,
          normalize,
          preventClipping,
          compressor,
          mono,
          playbackSpeed,
          highpassHz,
          lowpassHz,
          fadeInSec,
          fadeOutSec,
          eqBands,
          outputFormat,
          bitrate,
          durationSec: audioBuffer.duration,
        },
        (p) => {
          if (p.jobId) activeJobIdRef.current = p.jobId;
          setExportProgress(p);
        },
        ac.signal,
      );
      triggerResultDownload(result);
      setExportStatus({
        ok: true,
        msg: `Exportiert: ${result.filename} (${formatBytes(result.outputSizeBytes)})`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setExportStatus({ok: false, msg: 'Audio-Export abgebrochen.'});
      } else {
        setExportStatus({
          ok: false,
          msg: err instanceof Error ? err.message : 'Export fehlgeschlagen',
        });
      }
    } finally {
      setExporting(false);
      setExportProgress(null);
      exportAbortRef.current = null;
      activeJobIdRef.current = undefined;
    }
  };

  return (
    <div className="space-y-5">
      {!file ? (
        <FileDropzone
          accept="audio/*,video/*,.wav,.mp3,.flac,.ogg,.m4a,.opus"
          title="Audio- oder Videodatei für den Editor laden"
          subtitle="Wellenform-Schnitt, Live-Spektrum & EQ-Kurve, Stereo-Pegelmeter, Limiter & 10-Band-EQ"
          onFiles={handleLoadFile}
        />
      ) : (
        <>
          {/* Transport & Waveform Card */}
          <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-950 dark:text-white">
                  {file.name}
                </p>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  {formatBytes(file.size)}
                  {audioBuffer && (
                    <>
                      {' · '}
                      {formatTimecode(audioBuffer.duration)}
                      {' · '}
                      {audioBuffer.sampleRate} Hz
                      {' · '}
                      {audioBuffer.numberOfChannels} Ch
                      {' · '}
                      Peak: {sourcePeakDb.toFixed(1)} dBFS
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
                  onClick={() => setLoopSelection((v) => !v)}
                  disabled={!audioBuffer}
                  title="Auswahl in Schleife abspielen"
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                    loopSelection
                      ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                      : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Repeat className="h-3.5 w-3.5" />
                  Loop
                </button>
                <button
                  type="button"
                  onClick={() => setBypassFx((v) => !v)}
                  disabled={!audioBuffer}
                  title="Sofortiger A/B-Vergleich zwischen Original und bearbeitetem Signal"
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 font-mono text-xs font-medium transition-colors disabled:opacity-50 ${
                    bypassFx
                      ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                      : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {bypassFx ? 'A/B: Original' : 'A/B: Effekte an'}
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
                <div className="flex h-40 flex-col items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 px-6 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <TaskProgressBar
                    progress={fileLoadProgress}
                    label="Dekodiere Audiospur…"
                    className="w-full max-w-md"
                  />
                </div>
              ) : decodeError ? (
                <div className="flex h-40 items-center justify-center gap-2 rounded-lg border border-red-300 bg-red-50/40 px-4 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  {decodeError}
                </div>
              ) : (
                <canvas
                  ref={waveformCanvasRef}
                  onPointerDown={handleWaveformPointerDown}
                  onPointerMove={handleWaveformPointerMove}
                  onPointerUp={handleWaveformPointerUp}
                  className="h-40 w-full cursor-crosshair rounded-lg border border-zinc-200 dark:border-zinc-800"
                />
              )}

              {/* Selection & Zoom Toolbar */}
              {audioBuffer && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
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

          {/* Live Spectrum + EQ Curve + Stereo Peak Meter Row */}
          {audioBuffer && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="lg:col-span-9 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-900 dark:text-zinc-100">
                      Live-Spektrum &amp; Echtzeit EQ-Kurve (20 Hz – 20 kHz)
                    </h3>
                  </div>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Punkte direkt ziehen oder Fader nutzen · Änderungen sofort sichtbar
                  </span>
                </div>
                <canvas
                  ref={spectrumCanvasRef}
                  onPointerDown={handleSpectrumPointerDown}
                  onPointerMove={handleSpectrumPointerMove}
                  onPointerUp={handleSpectrumPointerUp}
                  className="h-44 w-full cursor-ns-resize rounded-lg border border-zinc-200 dark:border-zinc-800"
                />
              </div>

              <div className="lg:col-span-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 flex flex-col justify-between">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Gauge className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-900 dark:text-zinc-100">
                      Stereo Pegel
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setClipLatched(false)}
                    title="Clip-Anzeige zurücksetzen"
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase transition-colors ${
                      clipLatched
                        ? 'border-red-600 bg-red-600 text-white'
                        : 'border-zinc-300 text-zinc-500 dark:border-zinc-700 dark:text-zinc-400'
                    }`}
                  >
                    {clipLatched ? 'CLIP!' : 'OK'}
                  </button>
                </div>

                <canvas
                  ref={meterCanvasRef}
                  className="h-36 w-full rounded-lg border border-zinc-200 dark:border-zinc-800"
                />

                <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                  <span>L {liveMeterText.peakL <= -59.5 ? '-∞' : `${liveMeterText.peakL.toFixed(1)}`}</span>
                  <span>R {liveMeterText.peakR <= -59.5 ? '-∞' : `${liveMeterText.peakR.toFixed(1)}`}</span>
                  <span
                    className={
                      willClipUnprotected
                        ? 'font-semibold text-red-600 dark:text-red-400'
                        : 'text-zinc-900 dark:text-zinc-200'
                    }
                  >
                    Est {estimatedPeakDb > 0 ? `+${estimatedPeakDb.toFixed(1)}` : estimatedPeakDb.toFixed(1)} dB
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Controls Grid: Gain, Limiter & Filter | 10-Band EQ & Export */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Gain, Protection, Dynamics & Filter */}
            <section className="lg:col-span-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                    Pegel, Schutz &amp; Filter
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={handleAutoGain}
                  disabled={!audioBuffer}
                  title="Passt den Gain automatisch auf -1.0 dBFS Spitzenpegel an"
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Sparkles className="h-3 w-3" />
                  Auto-Gain (-1 dB)
                </button>
              </div>

              {/* Prominent Clipping Protection Checkbox */}
              <label
                className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2.5 transition-colors ${
                  preventClipping
                    ? 'border-zinc-900 bg-zinc-50 dark:border-zinc-200 dark:bg-zinc-900/70'
                    : willClipUnprotected
                      ? 'border-red-400 bg-red-50/40 dark:border-red-800 dark:bg-red-950/20'
                      : 'border-zinc-200 dark:border-zinc-800'
                }`}
              >
                <div className="pr-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-white">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    Keine Übersteuerung erlaubt
                  </span>
                  <span className="mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400">
                    {preventClipping
                      ? 'Brickwall-Limiter aktiv (-0.5 dBTP live & im Export)'
                      : willClipUnprotected
                        ? 'Warnung: Pegel überschreitet 0 dBFS (rot markiert)!'
                        : 'Limiter deaktiviert – unbegrenzter Spitzenpegel'}
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={preventClipping}
                  onChange={(e) => {
                    setPreventClipping(e.target.checked);
                    if (e.target.checked) setClipLatched(false);
                  }}
                  className="h-4 w-4 shrink-0 accent-zinc-900 dark:accent-white"
                />
              </label>

              <div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Verstärkung (Gain)</span>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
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
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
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
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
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

              <div>
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">Geschwindigkeit (Tempo)</span>
                  <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                    {playbackSpeed.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={playbackSpeed}
                  onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                  className="vs-range mt-2 w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <div className="flex justify-between text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">Fade In</span>
                    <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">{fadeInSec}s</span>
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
                    <span className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">{fadeOutSec}s</span>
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

              <div className="space-y-2 pt-1">
                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
                  <div>
                    <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      Dynamik-Kompressor
                    </span>
                    <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                      Gleichmäßigere Lautstärke (3.5:1 · -16 dB)
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={compressor}
                    onChange={(e) => setCompressor(e.target.checked)}
                    className="h-4 w-4 accent-zinc-900 dark:accent-white"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
                  <div>
                    <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      Loudness Normalisierung
                    </span>
                    <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                      EBU R128 (-14 LUFS Zielpegel im Export)
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={normalize}
                    onChange={(e) => setNormalize(e.target.checked)}
                    className="h-4 w-4 accent-zinc-900 dark:accent-white"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
                  <div>
                    <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      Mono-Downmix
                    </span>
                    <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                      Stereo-Kanäle auf 1 Kanal summieren
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={mono}
                    onChange={(e) => setMono(e.target.checked)}
                    className="h-4 w-4 accent-zinc-900 dark:accent-white"
                  />
                </label>
              </div>
            </section>

            {/* 10-Band EQ + Presets + Export */}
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
                <div className="mt-5 grid grid-cols-10 gap-2 rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/40">
                  {EQ_LABELS.map((label, idx) => {
                    const val = eqBands[idx];
                    return (
                      <div key={label} className="flex flex-col items-center gap-2">
                        <span className="font-mono text-[11px] tabular-nums text-zinc-700 dark:text-zinc-200">
                          {val > 0 ? `+${val}` : val}
                        </span>
                        <div className="flex h-44 items-center justify-center">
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
                            onDoubleClick={() => {
                              const next = [...eqBands];
                              next[idx] = 0;
                              setEqBands(next);
                              setActivePreset('Benutzerdefiniert');
                            }}
                            style={{writingMode: 'vertical-lr', direction: 'rtl'}}
                            className="h-40 w-4 cursor-pointer accent-zinc-900 dark:accent-white"
                            aria-label={`${label} Hz`}
                            title="Doppelklick setzt Band auf 0 dB zurück"
                          />
                        </div>
                        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          {label}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  Tipp: Doppelklick auf einen Fader setzt das Band auf 0 dB. Leertaste startet/pausiert die Wiedergabe.
                </p>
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
                  {exporting
                    ? exportProgress
                      ? `${exportProgress.phase === 'uploading' ? 'Upload' : 'Rendere'} ${exportProgress.pct}%…`
                      : 'Rendere Audio…'
                    : 'Master exportieren'}
                </button>
              </div>

              {exporting && (
                <TaskProgressBar
                  progress={exportProgress}
                  label="Bereite Audio-Export vor…"
                  onCancel={handleCancelExport}
                  className="mt-4"
                />
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
