import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Play,
  Pause,
  Scissors,
  Plus,
  Trash2,
  Download,
  Type,
  Captions,
  SlidersHorizontal,
  Film,
  Music,
  Copy,
  Upload,
  Loader2,
  AlertCircle,
  Check,
  Volume2,
  VolumeX,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Magnet,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  EditorAudioClipSpec,
  EditorClipSpec,
  EditorPopupSpec,
  EditorSubtitleSpec,
  EditorTrackSpec,
  PopupAnimation,
  TransitionType,
  VideoAspectRatio,
  VideoEditFilterSettings,
  VideoFilterPreset,
  VideoFitMode,
} from '../shared/types';
import {formatBytes, formatTimecode, triggerBlobDownload} from '../utils/formatters';

interface MediaAsset {
  kind: 'video' | 'audio';
  file: File;
  url: string;
  durationSec: number;
  width: number;
  height: number;
}

type DragTarget =
  | {
      kind: 'video-clip';
      id: string;
      mode: 'move' | 'trim-left' | 'trim-right';
      originX: number;
      originStart: number;
      originTrimStart: number;
      originTrimEnd: number;
      originTrackId: string;
    }
  | {
      kind: 'audio-clip';
      id: string;
      mode: 'move' | 'trim-left' | 'trim-right';
      originX: number;
      originStart: number;
      originTrimStart: number;
      originTrimEnd: number;
      originTrackId: string;
    }
  | {
      kind: 'popup';
      id: string;
      mode: 'move' | 'trim-left' | 'trim-right';
      originX: number;
      originStart: number;
      originEnd: number;
    }
  | {
      kind: 'subtitle';
      id: string;
      mode: 'move' | 'trim-left' | 'trim-right';
      originX: number;
      originStart: number;
      originEnd: number;
    };

const ASPECT_OPTIONS: Array<{id: VideoAspectRatio; label: string}> = [
  {id: '16:9', label: '16:9'},
  {id: '9:16', label: '9:16'},
  {id: '1:1', label: '1:1'},
  {id: '4:5', label: '4:5'},
  {id: '21:9', label: '21:9'},
];

const TRANSITION_OPTIONS: Array<{id: TransitionType; label: string}> = [
  {id: 'none', label: 'Kein (Harter Schnitt)'},
  {id: 'fade', label: 'Fade (Überblenden)'},
  {id: 'fadeblack', label: 'Schwarzblende'},
  {id: 'wipeleft', label: 'Wipe Links'},
  {id: 'wiperight', label: 'Wipe Rechts'},
  {id: 'slideleft', label: 'Slide Links'},
  {id: 'slideup', label: 'Slide Hoch'},
  {id: 'smoothleft', label: 'Smooth Links'},
  {id: 'circleopen', label: 'Circle Open'},
];

const POPUP_ANIMATIONS: Array<{id: PopupAnimation; label: string}> = [
  {id: 'pop', label: 'Pop-In (Bounce)'},
  {id: 'slide-up', label: 'Slide Up'},
  {id: 'fade', label: 'Fade Smooth'},
  {id: 'zoom-pulse', label: 'Zoom Pulse'},
  {id: 'typewriter', label: 'Typewriter'},
];

const FILTER_PRESETS: Array<{id: VideoFilterPreset; label: string}> = [
  {id: 'none', label: 'Original'},
  {id: 'noir', label: 'Noir (S/W)'},
  {id: 'cinema-warm', label: 'Cinema Warm'},
  {id: 'crisp-cool', label: 'Crisp Cool'},
  {id: 'vintage', label: 'Vintage'},
  {id: 'high-contrast', label: 'High Contrast'},
];

const INITIAL_TRACKS: EditorTrackSpec[] = [
  {id: 'v1', kind: 'video', name: 'Video 1', muted: false, solo: false, locked: false, visible: true},
  {id: 'v2', kind: 'video', name: 'Video 2 (Overlay)', muted: false, solo: false, locked: false, visible: true},
  {id: 'a1', kind: 'audio', name: 'Audio 1', muted: false, solo: false, locked: false, visible: true},
  {id: 'a2', kind: 'audio', name: 'Audio 2 (Musik)', muted: false, solo: false, locked: false, visible: true},
];

function getPreviewDimensions(ratio: VideoAspectRatio): {w: number; h: number} {
  switch (ratio) {
    case '9:16':
      return {w: 450, h: 800};
    case '1:1':
      return {w: 640, h: 640};
    case '4:5':
      return {w: 560, h: 700};
    case '21:9':
      return {w: 960, h: 412};
    case '16:9':
    default:
      return {w: 960, h: 540};
  }
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function parseSrtToSubtitles(raw: string): EditorSubtitleSpec[] {
  const blocks = raw.trim().replace(/\r\n/g, '\n').split(/\n\s*\n/);
  const result: EditorSubtitleSpec[] = [];
  const toSec = (ts: string) => {
    const m = ts.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
  };
  for (const b of blocks) {
    const lines = b.split('\n');
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const [a, c] = lines[timeLineIdx].split('-->');
    const startSec = toSec(a || '');
    const endSec = toSec(c || '');
    const text = lines.slice(timeLineIdx + 1).join('\n').trim();
    if (text && endSec > startSec) {
      result.push({
        id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        startSec,
        endSec,
        text,
        style: 'box',
        fontSize: 44,
      });
    }
  }
  return result;
}

function exportSubtitlesToSrt(subs: EditorSubtitleSpec[]): string {
  const fmt = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec % 1) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  return subs
    .slice()
    .sort((a, b) => a.startSec - b.startSec)
    .map((sub, idx) => `${idx + 1}\n${fmt(sub.startSec)} --> ${fmt(sub.endSec)}\n${sub.text}`)
    .join('\n\n');
}

export function VideoEditorTab() {
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [tracks, setTracks] = useState<EditorTrackSpec[]>(INITIAL_TRACKS);
  const [activeVideoTrackId, setActiveVideoTrackId] = useState<string>('v1');
  const [activeAudioTrackId, setActiveAudioTrackId] = useState<string>('a1');

  const [clips, setClips] = useState<EditorClipSpec[]>([]);
  const [audioClips, setAudioClips] = useState<EditorAudioClipSpec[]>([]);
  const [subtitles, setSubtitles] = useState<EditorSubtitleSpec[]>([]);
  const [popups, setPopups] = useState<EditorPopupSpec[]>([]);

  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>('16:9');
  const [fitMode, setFitMode] = useState<VideoFitMode>('cover');
  const [qualityTier, setQualityTier] = useState<'720p' | '1080p'>('720p');
  const [fps, setFps] = useState<24 | 30 | 60>(30);
  const [filter, setFilter] = useState<VideoEditFilterSettings>({
    preset: 'none',
    brightness: 0,
    contrast: 1,
    saturation: 1,
    sharpness: 0,
    vignette: 0,
  });

  const [inspectorTab, setInspectorTab] = useState<'clips' | 'subtitles' | 'popups' | 'format'>('clips');
  const [selectedItem, setSelectedItem] = useState<{kind: 'video' | 'audio'; id: string} | null>(null);
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [selectedPopupId, setSelectedPopupId] = useState<string | null>(null);

  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(64);
  const [snapping, setSnapping] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; msg: string} | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRefs = useRef<Record<number, HTMLVideoElement | HTMLAudioElement | null>>({});
  const laneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const rulerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const scrubbingRulerRef = useRef(false);
  const assetsRef = useRef<MediaAsset[]>([]);
  const clipsRef = useRef<EditorClipSpec[]>([]);
  const audioClipsRef = useRef<EditorAudioClipSpec[]>([]);

  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const lastRafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);

  assetsRef.current = assets;
  clipsRef.current = clips;
  audioClipsRef.current = audioClips;
  playheadRef.current = playhead;
  playingRef.current = playing;

  // Video tracks rendered top-to-bottom in timeline as V2 -> V1 (top layers above bottom layers),
  // while FFmpeg/Canvas render V1 first and V2 on top.
  const videoTracksRenderOrder = useMemo(
    () => tracks.filter((t) => t.kind === 'video'),
    [tracks],
  );
  const videoTracksTimelineOrder = useMemo(
    () => [...videoTracksRenderOrder].reverse(),
    [videoTracksRenderOrder],
  );
  const audioTracks = useMemo(() => tracks.filter((t) => t.kind === 'audio'), [tracks]);

  const totalDuration = useMemo(() => {
    let maxEnd = 0;
    clips.forEach((c) => {
      const dur = Math.max(0.2, (c.trimEnd - c.trimStart) / c.speed);
      maxEnd = Math.max(maxEnd, c.startSec + dur);
    });
    audioClips.forEach((a) => {
      const dur = Math.max(0.2, (a.trimEnd - a.trimStart) / a.speed);
      maxEnd = Math.max(maxEnd, a.startSec + dur);
    });
    subtitles.forEach((s) => {
      maxEnd = Math.max(maxEnd, s.endSec);
    });
    popups.forEach((p) => {
      maxEnd = Math.max(maxEnd, p.endSec);
    });
    return maxEnd;
  }, [clips, audioClips, subtitles, popups]);

  const timelineAxisSeconds = Math.max(10, Math.ceil(totalDuration + 2));

  useEffect(() => {
    return () => {
      assets.forEach((a) => URL.revokeObjectURL(a.url));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addVideoFiles = async (files: File[], targetTrackId?: string) => {
    const loadedAssets: MediaAsset[] = [];

    for (const file of files) {
      const url = URL.createObjectURL(file);
      const meta = await new Promise<{dur: number; w: number; h: number}>((resolve) => {
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.onloadedmetadata = () => {
          resolve({
            dur: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 4,
            w: v.videoWidth || 1280,
            h: v.videoHeight || 720,
          });
        };
        v.onerror = () => resolve({dur: 4, w: 1280, h: 720});
        v.src = url;
      });
      loadedAssets.push({kind: 'video', file, url, durationSec: meta.dur, width: meta.w, height: meta.h});
    }

    const startIndex = assetsRef.current.length;
    assetsRef.current = [...assetsRef.current, ...loadedAssets];
    setAssets(assetsRef.current);

    const trackId = targetTrackId || activeVideoTrackId;
    const isOverlayTrack = trackId !== 'v1';

    let cursor = clipsRef.current
      .filter((c) => c.trackId === trackId)
      .reduce((max, c) => Math.max(max, c.startSec + (c.trimEnd - c.trimStart) / c.speed), 0);

    const newClips: EditorClipSpec[] = loadedAssets.map((asset, i) => {
      const spec: EditorClipSpec = {
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        trackId,
        fileIndex: startIndex + i,
        label: asset.file.name,
        startSec: Number(cursor.toFixed(2)),
        trimStart: 0,
        trimEnd: asset.durationSec,
        speed: 1,
        volume: 1,
        muted: false,
        opacity: 1,
        scalePct: isOverlayTrack ? 40 : 100,
        xPct: isOverlayTrack ? 76 : 50,
        yPct: isOverlayTrack ? 24 : 50,
        transitionOut: 'fade',
        transitionDuration: 0.5,
      };
      cursor += asset.durationSec;
      return spec;
    });

    clipsRef.current = [...clipsRef.current, ...newClips];
    setClips(clipsRef.current);
    if (newClips[0]) {
      setSelectedItem({kind: 'video', id: newClips[0].id});
      setInspectorTab('clips');
    }
  };

  const addAudioFiles = async (files: File[], targetTrackId?: string) => {
    const loadedAssets: MediaAsset[] = [];

    for (const file of files) {
      const url = URL.createObjectURL(file);
      const dur = await new Promise<number>((resolve) => {
        const a = document.createElement('audio');
        a.preload = 'metadata';
        a.onloadedmetadata = () => {
          resolve(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 5);
        };
        a.onerror = () => resolve(5);
        a.src = url;
      });
      loadedAssets.push({kind: 'audio', file, url, durationSec: dur, width: 0, height: 0});
    }

    const startIndex = assetsRef.current.length;
    assetsRef.current = [...assetsRef.current, ...loadedAssets];
    setAssets(assetsRef.current);

    const trackId = targetTrackId || activeAudioTrackId;
    let cursor = audioClipsRef.current
      .filter((c) => c.trackId === trackId)
      .reduce((max, c) => Math.max(max, c.startSec + (c.trimEnd - c.trimStart) / c.speed), 0);

    const newAudio: EditorAudioClipSpec[] = loadedAssets.map((asset, i) => {
      const spec: EditorAudioClipSpec = {
        id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        trackId,
        fileIndex: startIndex + i,
        label: asset.file.name,
        startSec: Number(cursor.toFixed(2)),
        trimStart: 0,
        trimEnd: asset.durationSec,
        speed: 1,
        volume: 0.85,
        muted: false,
        fadeInSec: 0.2,
        fadeOutSec: 0.4,
      };
      cursor += asset.durationSec;
      return spec;
    });

    audioClipsRef.current = [...audioClipsRef.current, ...newAudio];
    setAudioClips(audioClipsRef.current);
    if (newAudio[0]) {
      setSelectedItem({kind: 'audio', id: newAudio[0].id});
      setInspectorTab('clips');
    }
  };

  const generateDemoProject = async () => {
    const createDemoVideo = (filename: string, variant: 'a' | 'b' | 'overlay'): Promise<File> =>
      new Promise((resolve) => {
        const c = document.createElement('canvas');
        c.width = variant === 'overlay' ? 320 : 640;
        c.height = variant === 'overlay' ? 180 : 360;
        const ctx = c.getContext('2d')!;
        const stream = c.captureStream(24);
        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
          ? 'video/webm;codecs=vp8'
          : 'video/webm';
        const rec = new MediaRecorder(stream, {mimeType: mime});
        const chunks: BlobPart[] = [];
        rec.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        rec.onstop = () =>
          resolve(new File([new Blob(chunks, {type: 'video/webm'})], filename, {type: 'video/webm'}));
        rec.start();

        let frame = 0;
        const totalFrames = variant === 'overlay' ? 48 : 72;
        const timer = setInterval(() => {
          frame++;
          ctx.fillStyle = variant === 'a' ? '#18181b' : variant === 'b' ? '#27272a' : '#09090b';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.strokeStyle = variant === 'overlay' ? '#fafafa' : '#e4e4e7';
          ctx.lineWidth = 3;
          if (variant === 'overlay') {
            ctx.strokeRect(12, 12, c.width - 24, c.height - 24);
            ctx.beginPath();
            ctx.arc(160 + Math.sin(frame * 0.12) * 50, 90, 26, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 16px sans-serif';
            ctx.fillText('PiP CAM (V2)', 24, 38);
          } else {
            for (let k = 0; k < 4; k++) {
              const r = 32 + k * 24 + Math.sin(frame * 0.1 + k) * 8;
              ctx.beginPath();
              if (variant === 'a') {
                ctx.arc(320 + Math.cos(frame * 0.05 + k) * 85, 180, r, 0, Math.PI * 2);
              } else {
                ctx.rect(320 - r + Math.sin(frame * 0.06) * 70, 180 - r / 2, r * 2, r);
              }
              ctx.stroke();
            }
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 24px sans-serif';
            ctx.fillText(variant === 'a' ? 'SZENE 01' : 'SZENE 02', 32, 48);
          }
          if (frame >= totalFrames) {
            clearInterval(timer);
            rec.stop();
          }
        }, 1000 / 24);
      });

    // Generate short clean sine/chord WAV audio for A2 demo music
    const createDemoWav = (): File => {
      const sr = 22050;
      const secs = 4;
      const numSamples = sr * secs;
      const buf = new ArrayBuffer(44 + numSamples * 2);
      const view = new DataView(buf);
      const writeStr = (off: number, s: string) => {
        for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + numSamples * 2, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sr, true);
      view.setUint32(28, sr * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, numSamples * 2, true);
      for (let i = 0; i < numSamples; i++) {
        const t = i / sr;
        const beat = Math.sin(2 * Math.PI * 220 * t) * 0.15 + Math.sin(2 * Math.PI * 330 * t) * 0.1;
        const env = Math.min(1, t * 4) * Math.min(1, (secs - t) * 2);
        view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, beat * env)) * 32767, true);
      }
      return new File([buf], 'hintergrund_beat.wav', {type: 'audio/wav'});
    };

    const [f1, f2, fPip] = await Promise.all([
      createDemoVideo('szene_01.webm', 'a'),
      createDemoVideo('szene_02.webm', 'b'),
      createDemoVideo('pip_cam.webm', 'overlay'),
    ]);
    const wavFile = createDemoWav();

    await addVideoFiles([f1, f2], 'v1');
    await addVideoFiles([fPip], 'v2');
    await addAudioFiles([wavFile], 'a2');

    // Place V2 PiP slightly later so user sees overlapping multi-track editing
    setClips((prev) =>
      prev.map((c) => (c.trackId === 'v2' ? {...c, startSec: 1.0, scalePct: 36, xPct: 78, yPct: 24} : c)),
    );
    setSubtitles([
      {
        id: 'sub-demo-1',
        startSec: 0.3,
        endSec: 2.6,
        text: 'Multi-Track Schnittstudio · V1 + V2 + Audio',
        style: 'box',
        fontSize: 44,
      },
    ]);
    setPopups([
      {
        id: 'pop-demo-1',
        startSec: 1.5,
        endSec: 4.2,
        text: 'OVERLAY AKTIV',
        xPct: 26,
        yPct: 22,
        animation: 'pop',
        animDuration: 0.35,
        fontSize: 48,
        theme: 'inverted',
      },
    ]);
  };

  // Helper: Track audibility respecting Mute & Solo
  const anyTrackSolo = useMemo(() => tracks.some((t) => t.solo), [tracks]);
  const isTrackAudible = useCallback(
    (trackId: string) => {
      const tr = tracks.find((t) => t.id === trackId);
      if (!tr) return true;
      if (tr.muted) return false;
      if (anyTrackSolo && !tr.solo) return false;
      return true;
    },
    [tracks, anyTrackSolo],
  );

  // Draw composite frame at timeline time t
  const drawFrameAt = useCallback(
    (t: number, syncMedia: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const {w, h} = getPreviewDimensions(aspectRatio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, 0, w, h);

      let bri = 1 + filter.brightness;
      let con = filter.contrast;
      let sat = filter.saturation;
      if (filter.preset === 'noir') {
        sat = 0;
        con *= 1.22;
      } else if (filter.preset === 'cinema-warm') {
        con *= 1.08;
        sat *= 1.12;
      } else if (filter.preset === 'crisp-cool') {
        con *= 1.1;
        sat *= 0.92;
      } else if (filter.preset === 'vintage') {
        sat *= 0.72;
        bri += 0.04;
        con *= 0.9;
      } else if (filter.preset === 'high-contrast') {
        con *= 1.32;
      }
      const cssFilter = `brightness(${bri.toFixed(2)}) contrast(${con.toFixed(2)}) saturate(${sat.toFixed(2)})`;

      const drawClipOnCanvas = (clip: EditorClipSpec, alphaOverride?: number, clipRect?: () => void) => {
        const video = mediaRefs.current[clip.fileIndex];
        if (!(video instanceof HTMLVideoElement)) return;

        const targetLocal = clip.trimStart + Math.max(0, t - clip.startSec) * clip.speed;
        if (syncMedia) {
          if (Math.abs(video.currentTime - targetLocal) > 0.14) {
            video.currentTime = Math.min(video.duration || targetLocal, targetLocal);
          }
          video.playbackRate = clip.speed;
          const audible = isTrackAudible(clip.trackId) && !clip.muted;
          video.volume = audible ? Math.min(1, clip.volume) : 0;
        }

        if (video.readyState < 2 || !video.videoWidth) return;

        const effAlpha = (alphaOverride ?? 1) * clip.opacity;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, effAlpha));
        if (clipRect) clipRect();
        ctx.filter = cssFilter;

        const vw = video.videoWidth;
        const vh = video.videoHeight;

        if (clip.scalePct < 99) {
          const boxW = (w * clip.scalePct) / 100;
          const boxH = (h * clip.scalePct) / 100;
          const sc = Math.min(boxW / vw, boxH / vh);
          const fw = vw * sc;
          const fh = vh * sc;
          const px = (w * clip.xPct) / 100 - fw / 2;
          const py = (h * clip.yPct) / 100 - fh / 2;
          ctx.drawImage(video, px, py, fw, fh);
        } else {
          const scaleContain = Math.min(w / vw, h / vh);
          const scaleCover = Math.max(w / vw, h / vh);
          if (fitMode === 'blur-bg') {
            ctx.save();
            ctx.filter = `${cssFilter} blur(18px) brightness(0.85)`;
            const bw = vw * scaleCover;
            const bh = vh * scaleCover;
            ctx.drawImage(video, (w - bw) / 2, (h - bh) / 2, bw, bh);
            ctx.restore();
            ctx.filter = cssFilter;
            const fw = vw * scaleContain;
            const fh = vh * scaleContain;
            ctx.drawImage(video, (w - fw) / 2, (h - fh) / 2, fw, fh);
          } else if (fitMode === 'contain') {
            const fw = vw * scaleContain;
            const fh = vh * scaleContain;
            ctx.drawImage(video, (w - fw) / 2, (h - fh) / 2, fw, fh);
          } else {
            const fw = vw * scaleCover;
            const fh = vh * scaleCover;
            ctx.drawImage(video, (w - fw) / 2, (h - fh) / 2, fw, fh);
          }
        }
        ctx.restore();
      };

      // Render each visible video track bottom-to-top (V1, then V2, ...)
      for (const track of videoTracksRenderOrder) {
        if (!track.visible) continue;
        const trackClips = clips
          .filter((c) => c.trackId === track.id)
          .slice()
          .sort((a, b) => a.startSec - b.startSec);

        const active = trackClips.filter((c) => {
          const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
          return t >= c.startSec - 0.005 && t <= end + 0.005;
        });

        if (active.length === 1) {
          drawClipOnCanvas(active[0]);
        } else if (active.length >= 2) {
          const outClip = active[0];
          const inClip = active[1];
          const outEnd = outClip.startSec + (outClip.trimEnd - outClip.trimStart) / outClip.speed;
          const overlap = Math.max(0.08, outEnd - inClip.startSec);
          const progress = Math.max(0, Math.min(1, (t - inClip.startSec) / overlap));
          const tr = outClip.transitionOut;

          if (tr === 'none') {
            drawClipOnCanvas(inClip);
          } else if (tr === 'fadeblack') {
            if (progress < 0.5) drawClipOnCanvas(outClip, 1 - progress * 2);
            else drawClipOnCanvas(inClip, (progress - 0.5) * 2);
          } else if (tr === 'wipeleft' || tr === 'smoothleft') {
            drawClipOnCanvas(outClip, 1);
            drawClipOnCanvas(inClip, 1, () => {
              ctx.beginPath();
              ctx.rect(w * (1 - progress), 0, w * progress, h);
              ctx.clip();
            });
          } else if (tr === 'wiperight') {
            drawClipOnCanvas(outClip, 1);
            drawClipOnCanvas(inClip, 1, () => {
              ctx.beginPath();
              ctx.rect(0, 0, w * progress, h);
              ctx.clip();
            });
          } else if (tr === 'slideleft') {
            ctx.save();
            ctx.translate(-w * progress, 0);
            drawClipOnCanvas(outClip, 1);
            ctx.restore();
            ctx.save();
            ctx.translate(w * (1 - progress), 0);
            drawClipOnCanvas(inClip, 1);
            ctx.restore();
          } else if (tr === 'slideup') {
            ctx.save();
            ctx.translate(0, -h * progress);
            drawClipOnCanvas(outClip, 1);
            ctx.restore();
            ctx.save();
            ctx.translate(0, h * (1 - progress));
            drawClipOnCanvas(inClip, 1);
            ctx.restore();
          } else if (tr === 'circleopen') {
            drawClipOnCanvas(outClip, 1);
            const maxR = Math.hypot(w / 2, h / 2);
            drawClipOnCanvas(inClip, 1, () => {
              ctx.beginPath();
              ctx.arc(w / 2, h / 2, maxR * progress, 0, Math.PI * 2);
              ctx.clip();
            });
          } else {
            drawClipOnCanvas(outClip, 1 - progress);
            drawClipOnCanvas(inClip, progress);
          }
        }
      }

      // Sync audio clips volume & position
      if (syncMedia) {
        audioClips.forEach((ac) => {
          const el = mediaRefs.current[ac.fileIndex];
          if (!(el instanceof HTMLAudioElement)) return;
          const dur = (ac.trimEnd - ac.trimStart) / ac.speed;
          const active = t >= ac.startSec && t <= ac.startSec + dur;
          if (active) {
            const localT = ac.trimStart + (t - ac.startSec) * ac.speed;
            if (Math.abs(el.currentTime - localT) > 0.14) {
              el.currentTime = Math.min(el.duration || localT, localT);
            }
            el.playbackRate = ac.speed;
            const audible = isTrackAudible(ac.trackId) && !ac.muted;
            let fadeMult = 1;
            const localElapsed = t - ac.startSec;
            if (ac.fadeInSec > 0.05 && localElapsed < ac.fadeInSec) {
              fadeMult *= Math.max(0, Math.min(1, localElapsed / ac.fadeInSec));
            }
            if (ac.fadeOutSec > 0.05 && dur - localElapsed < ac.fadeOutSec) {
              fadeMult *= Math.max(0, Math.min(1, (dur - localElapsed) / ac.fadeOutSec));
            }
            el.volume = audible ? Math.min(1, ac.volume * fadeMult) : 0;
          }
        });
      }

      // Vignette overlay
      if (filter.vignette > 0.03) {
        const grad = ctx.createRadialGradient(
          w / 2,
          h / 2,
          Math.min(w, h) * 0.28,
          w / 2,
          h / 2,
          Math.hypot(w / 2, h / 2),
        );
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, `rgba(0,0,0,${(filter.vignette * 0.72).toFixed(2)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
      }

      // Subtitles
      const scaleRef = Math.min(w, h) / 1080;
      subtitles.forEach((sub) => {
        if (!sub.text.trim() || t < sub.startSec || t > sub.endSec) return;
        const fs = Math.max(16, Math.round(sub.fontSize * Math.max(0.55, scaleRef)));
        ctx.save();
        ctx.font = `700 ${fs}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const lines = sub.text.trim().split('\n');
        const lineH = fs * 1.25;
        const baseY = h - Math.round(h * 0.065);
        lines.forEach((line, idx) => {
          const y = baseY - (lines.length - 1 - idx) * lineH;
          const metrics = ctx.measureText(line);
          if (sub.style === 'box') {
            ctx.fillStyle = 'rgba(9, 9, 11, 0.78)';
            ctx.fillRect(w / 2 - metrics.width / 2 - 14, y - fs - 2, metrics.width + 28, fs + 12);
          } else if (sub.style === 'classic') {
            ctx.lineWidth = Math.max(3, fs * 0.12);
            ctx.strokeStyle = '#000000';
            ctx.strokeText(line, w / 2, y);
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillText(line, w / 2, y);
        });
        ctx.restore();
      });

      // Animated Popups
      popups.forEach((pop) => {
        if (!pop.text.trim() || t < pop.startSec || t > pop.endSec) return;
        const elapsed = t - pop.startSec;
        const remain = pop.endSec - t;
        const animP = Math.min(1, elapsed / Math.max(0.05, pop.animDuration));
        const fadeOut = Math.min(1, remain / 0.14);

        let scale = 1;
        let offsetY = 0;
        let alpha = fadeOut;
        let displayStr = pop.text.trim();

        if (pop.animation === 'pop') {
          scale = 0.55 + 0.45 * easeOutBack(animP);
          alpha *= Math.min(1, elapsed / 0.08);
        } else if (pop.animation === 'slide-up') {
          offsetY = (1 - easeOutCubic(animP)) * (h * 0.055);
          alpha *= animP;
        } else if (pop.animation === 'fade') {
          alpha *= animP;
        } else if (pop.animation === 'zoom-pulse') {
          scale = 0.85 + 0.21 * easeOutCubic(animP);
          alpha *= Math.min(1, elapsed / 0.1);
        } else if (pop.animation === 'typewriter') {
          const charCount = Math.max(1, Math.ceil(displayStr.length * animP));
          displayStr = displayStr.slice(0, charCount);
        }

        const fs = Math.max(16, Math.round(pop.fontSize * Math.max(0.55, scaleRef)));
        const px = (pop.xPct / 100) * w;
        const py = (pop.yPct / 100) * h + offsetY;

        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
        ctx.translate(px, py);
        ctx.scale(scale, scale);
        ctx.font = `700 ${fs}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const metrics = ctx.measureText(displayStr);
        const padX = Math.round(fs * 0.42);
        const padY = Math.round(fs * 0.24);
        const boxW = metrics.width + padX * 2;
        const boxH = fs + padY * 2;

        if (pop.theme === 'inverted') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
          ctx.fillStyle = '#09090b';
        } else if (pop.theme === 'dark-box') {
          ctx.fillStyle = 'rgba(9, 9, 11, 0.85)';
          ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
          ctx.fillStyle = '#ffffff';
        } else if (pop.theme === 'accent-red') {
          ctx.fillStyle = '#dc2626';
          ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
          ctx.fillStyle = '#ffffff';
        } else {
          ctx.lineWidth = Math.max(3, fs * 0.12);
          ctx.strokeStyle = '#09090b';
          ctx.strokeText(displayStr, 0, 0);
          ctx.fillStyle = '#ffffff';
        }

        ctx.fillText(displayStr, 0, 1);
        ctx.restore();
      });
    },
    [aspectRatio, fitMode, filter, videoTracksRenderOrder, clips, audioClips, subtitles, popups, isTrackAudible],
  );

  useEffect(() => {
    if (!playing) {
      drawFrameAt(playhead, true);
    }
  }, [playhead, playing, drawFrameAt]);

  useEffect(() => {
    if (!playing) {
      Object.values(mediaRefs.current).forEach((m) => m?.pause());
      if (lastRafRef.current !== null) cancelAnimationFrame(lastRafRef.current);
      return;
    }

    lastFrameTimeRef.current = performance.now();

    const step = (now: number) => {
      if (!playingRef.current) return;
      const dt = Math.min(0.1, (now - lastFrameTimeRef.current) / 1000);
      lastFrameTimeRef.current = now;

      const nextT = playheadRef.current + dt;
      if (nextT >= totalDuration && totalDuration > 0) {
        setPlaying(false);
        setPlayhead(0);
        return;
      }

      // Active file indices across video + audio clips
      const activeIndices = new Set<number>();
      clips.forEach((c) => {
        const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
        if (nextT >= c.startSec - 0.02 && nextT <= end + 0.02) activeIndices.add(c.fileIndex);
      });
      audioClips.forEach((a) => {
        const end = a.startSec + (a.trimEnd - a.trimStart) / a.speed;
        if (nextT >= a.startSec - 0.02 && nextT <= end + 0.02) activeIndices.add(a.fileIndex);
      });

      Object.entries(mediaRefs.current).forEach(([idxStr, el]) => {
        if (!el) return;
        const idx = Number(idxStr);
        if (activeIndices.has(idx)) {
          if (el.paused) el.play().catch(() => undefined);
        } else if (!el.paused) {
          el.pause();
        }
      });

      setPlayhead(nextT);
      drawFrameAt(nextT, true);
      lastRafRef.current = requestAnimationFrame(step);
    };

    lastRafRef.current = requestAnimationFrame(step);
    return () => {
      if (lastRafRef.current !== null) cancelAnimationFrame(lastRafRef.current);
    };
  }, [playing, totalDuration, clips, audioClips, drawFrameAt]);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0.1, totalDuration), t));
      setPlayhead(clamped);
      drawFrameAt(clamped, true);
    },
    [totalDuration, drawFrameAt],
  );

  // Snap helper
  const snapTime = useCallback(
    (rawSec: number, excludeId?: string): number => {
      if (!snapping) return Math.max(0, rawSec);
      const threshold = 10 / pxPerSec; // 10 pixels snap magnet
      const points: number[] = [0, playheadRef.current];
      clips.forEach((c) => {
        if (c.id === excludeId) return;
        points.push(c.startSec, c.startSec + (c.trimEnd - c.trimStart) / c.speed);
      });
      audioClips.forEach((a) => {
        if (a.id === excludeId) return;
        points.push(a.startSec, a.startSec + (a.trimEnd - a.trimStart) / a.speed);
      });
      for (const pt of points) {
        if (Math.abs(rawSec - pt) <= threshold) return pt;
      }
      return Math.max(0, rawSec);
    },
    [snapping, pxPerSec, clips, audioClips],
  );

  // Global Pointer Move / Up handlers for smooth Timeline Drag & Trim & Cross-Track Drop
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (scrubbingRulerRef.current && rulerRef.current) {
        const rect = rulerRef.current.getBoundingClientRect();
        const t = Math.max(0, (e.clientX - rect.left) / pxPerSec);
        seekTo(t);
        return;
      }

      const d = dragRef.current;
      if (!d) return;
      const dxSec = (e.clientX - d.originX) / pxPerSec;

      if (d.kind === 'video-clip') {
        const clip = clips.find((c) => c.id === d.id);
        if (!clip) return;
        const asset = assets[clip.fileIndex];
        const maxAssetDur = asset?.durationSec ?? clip.trimEnd;

        if (d.mode === 'move') {
          let targetTrackId = clip.trackId;
          for (const tr of videoTracksTimelineOrder) {
            if (tr.locked) continue;
            const el = laneRefs.current[tr.id];
            if (el) {
              const r = el.getBoundingClientRect();
              if (e.clientY >= r.top && e.clientY <= r.bottom) {
                targetTrackId = tr.id;
                break;
              }
            }
          }
          const newStart = snapTime(d.originStart + dxSec, clip.id);
          setClips((prev) =>
            prev.map((c) =>
              c.id === clip.id ? {...c, startSec: Number(newStart.toFixed(2)), trackId: targetTrackId} : c,
            ),
          );
        } else if (d.mode === 'trim-left') {
          const maxShift = d.originTrimEnd - d.originTrimStart - 0.2;
          const localDelta = Math.max(-d.originTrimStart, Math.min(maxShift, dxSec * clip.speed));
          const newTrimStart = d.originTrimStart + localDelta;
          const newStartSec = Math.max(0, d.originStart + localDelta / clip.speed);
          setClips((prev) =>
            prev.map((c) =>
              c.id === clip.id
                ? {
                    ...c,
                    trimStart: Number(newTrimStart.toFixed(2)),
                    startSec: Number(newStartSec.toFixed(2)),
                  }
                : c,
            ),
          );
        } else {
          const newTrimEnd = Math.max(
            d.originTrimStart + 0.2,
            Math.min(maxAssetDur, d.originTrimEnd + dxSec * clip.speed),
          );
          setClips((prev) =>
            prev.map((c) =>
              c.id === clip.id ? {...c, trimEnd: Number(newTrimEnd.toFixed(2))} : c,
            ),
          );
        }
      } else if (d.kind === 'audio-clip') {
        const aClip = audioClips.find((c) => c.id === d.id);
        if (!aClip) return;
        const asset = assets[aClip.fileIndex];
        const maxAssetDur = asset?.durationSec ?? aClip.trimEnd;

        if (d.mode === 'move') {
          let targetTrackId = aClip.trackId;
          for (const tr of audioTracks) {
            if (tr.locked) continue;
            const el = laneRefs.current[tr.id];
            if (el) {
              const r = el.getBoundingClientRect();
              if (e.clientY >= r.top && e.clientY <= r.bottom) {
                targetTrackId = tr.id;
                break;
              }
            }
          }
          const newStart = snapTime(d.originStart + dxSec, aClip.id);
          setAudioClips((prev) =>
            prev.map((c) =>
              c.id === aClip.id ? {...c, startSec: Number(newStart.toFixed(2)), trackId: targetTrackId} : c,
            ),
          );
        } else if (d.mode === 'trim-left') {
          const maxShift = d.originTrimEnd - d.originTrimStart - 0.2;
          const localDelta = Math.max(-d.originTrimStart, Math.min(maxShift, dxSec * aClip.speed));
          setAudioClips((prev) =>
            prev.map((c) =>
              c.id === aClip.id
                ? {
                    ...c,
                    trimStart: Number((d.originTrimStart + localDelta).toFixed(2)),
                    startSec: Number(Math.max(0, d.originStart + localDelta / aClip.speed).toFixed(2)),
                  }
                : c,
            ),
          );
        } else {
          const newTrimEnd = Math.max(
            d.originTrimStart + 0.2,
            Math.min(maxAssetDur, d.originTrimEnd + dxSec * aClip.speed),
          );
          setAudioClips((prev) =>
            prev.map((c) =>
              c.id === aClip.id ? {...c, trimEnd: Number(newTrimEnd.toFixed(2))} : c,
            ),
          );
        }
      } else if (d.kind === 'popup') {
        const dur = d.originEnd - d.originStart;
        if (d.mode === 'move') {
          const newStart = snapTime(d.originStart + dxSec);
          setPopups((prev) =>
            prev.map((p) =>
              p.id === d.id
                ? {...p, startSec: Number(newStart.toFixed(2)), endSec: Number((newStart + dur).toFixed(2))}
                : p,
            ),
          );
        } else if (d.mode === 'trim-left') {
          const newStart = Math.max(0, Math.min(d.originEnd - 0.2, d.originStart + dxSec));
          setPopups((prev) =>
            prev.map((p) => (p.id === d.id ? {...p, startSec: Number(newStart.toFixed(2))} : p)),
          );
        } else {
          const newEnd = Math.max(d.originStart + 0.2, d.originEnd + dxSec);
          setPopups((prev) =>
            prev.map((p) => (p.id === d.id ? {...p, endSec: Number(newEnd.toFixed(2))} : p)),
          );
        }
      } else if (d.kind === 'subtitle') {
        const dur = d.originEnd - d.originStart;
        if (d.mode === 'move') {
          const newStart = snapTime(d.originStart + dxSec);
          setSubtitles((prev) =>
            prev.map((s) =>
              s.id === d.id
                ? {...s, startSec: Number(newStart.toFixed(2)), endSec: Number((newStart + dur).toFixed(2))}
                : s,
            ),
          );
        } else if (d.mode === 'trim-left') {
          const newStart = Math.max(0, Math.min(d.originEnd - 0.2, d.originStart + dxSec));
          setSubtitles((prev) =>
            prev.map((s) => (s.id === d.id ? {...s, startSec: Number(newStart.toFixed(2))} : s)),
          );
        } else {
          const newEnd = Math.max(d.originStart + 0.2, d.originEnd + dxSec);
          setSubtitles((prev) =>
            prev.map((s) => (s.id === d.id ? {...s, endSec: Number(newEnd.toFixed(2))} : s)),
          );
        }
      }
    };

    const onUp = () => {
      dragRef.current = null;
      scrubbingRulerRef.current = false;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [pxPerSec, clips, audioClips, assets, videoTracksTimelineOrder, audioTracks, snapTime, seekTo]);

  const addTrack = (kind: 'video' | 'audio') => {
    const count = tracks.filter((t) => t.kind === kind).length + 1;
    const id = `${kind === 'video' ? 'v' : 'a'}${Date.now().toString(36).slice(-4)}`;
    const newTrack: EditorTrackSpec = {
      id,
      kind,
      name: kind === 'video' ? `Video ${count}` : `Audio ${count}`,
      muted: false,
      solo: false,
      locked: false,
      visible: true,
    };
    setTracks((prev) => [...prev, newTrack]);
    if (kind === 'video') setActiveVideoTrackId(id);
    else setActiveAudioTrackId(id);
  };

  const toggleTrackProp = (id: string, prop: 'muted' | 'solo' | 'locked' | 'visible') => {
    setTracks((prev) => prev.map((t) => (t.id === id ? {...t, [prop]: !t[prop]} : t)));
  };

  const removeTrack = (id: string) => {
    const tr = tracks.find((t) => t.id === id);
    if (!tr) return;
    const sameKindCount = tracks.filter((t) => t.kind === tr.kind).length;
    if (sameKindCount <= 1) return;
    setTracks((prev) => prev.filter((t) => t.id !== id));
    setClips((prev) => prev.filter((c) => c.trackId !== id));
    setAudioClips((prev) => prev.filter((a) => a.trackId !== id));
    if (activeVideoTrackId === id) {
      const nextV = tracks.find((t) => t.kind === 'video' && t.id !== id);
      if (nextV) setActiveVideoTrackId(nextV.id);
    }
    if (activeAudioTrackId === id) {
      const nextA = tracks.find((t) => t.kind === 'audio' && t.id !== id);
      if (nextA) setActiveAudioTrackId(nextA.id);
    }
  };

  const splitAtPlayhead = () => {
    if (selectedItem?.kind === 'audio') {
      const aClip = audioClips.find((c) => c.id === selectedItem.id);
      if (aClip) {
        const end = aClip.startSec + (aClip.trimEnd - aClip.trimStart) / aClip.speed;
        if (playhead > aClip.startSec + 0.15 && playhead < end - 0.15) {
          const splitLocal = aClip.trimStart + (playhead - aClip.startSec) * aClip.speed;
          const left: EditorAudioClipSpec = {...aClip, trimEnd: Number(splitLocal.toFixed(2))};
          const right: EditorAudioClipSpec = {
            ...aClip,
            id: `aud-${Date.now()}`,
            startSec: Number(playhead.toFixed(2)),
            trimStart: Number(splitLocal.toFixed(2)),
          };
          setAudioClips((prev) => prev.flatMap((c) => (c.id === aClip.id ? [left, right] : [c])));
          setSelectedItem({kind: 'audio', id: right.id});
          return;
        }
      }
    }

    const candidate =
      (selectedItem?.kind === 'video' && clips.find((c) => c.id === selectedItem.id)) ||
      clips.find((c) => {
        const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
        return playhead > c.startSec + 0.15 && playhead < end - 0.15;
      });
    if (!candidate) return;
    const end = candidate.startSec + (candidate.trimEnd - candidate.trimStart) / candidate.speed;
    if (playhead <= candidate.startSec + 0.15 || playhead >= end - 0.15) return;

    const splitLocal = candidate.trimStart + (playhead - candidate.startSec) * candidate.speed;
    const left: EditorClipSpec = {...candidate, trimEnd: Number(splitLocal.toFixed(2)), transitionOut: 'none'};
    const right: EditorClipSpec = {
      ...candidate,
      id: `clip-${Date.now()}`,
      startSec: Number(playhead.toFixed(2)),
      trimStart: Number(splitLocal.toFixed(2)),
    };
    setClips((prev) => prev.flatMap((c) => (c.id === candidate.id ? [left, right] : [c])));
    setSelectedItem({kind: 'video', id: right.id});
  };

  const selectedVideoClip =
    selectedItem?.kind === 'video' ? clips.find((c) => c.id === selectedItem.id) || null : null;
  const selectedAudioClip =
    selectedItem?.kind === 'audio' ? audioClips.find((c) => c.id === selectedItem.id) || null : null;
  const selectedSub = subtitles.find((s) => s.id === selectedSubId) || null;
  const selectedPopup = popups.find((p) => p.id === selectedPopupId) || null;

  const addSubtitleAtPlayhead = () => {
    const newSub: EditorSubtitleSpec = {
      id: `sub-${Date.now()}`,
      startSec: Number(playhead.toFixed(2)),
      endSec: Number((playhead + 2.5).toFixed(2)),
      text: 'Neuer Untertitel',
      style: 'box',
      fontSize: 44,
    };
    setSubtitles((prev) => [...prev, newSub]);
    setSelectedSubId(newSub.id);
    setInspectorTab('subtitles');
  };

  const addPopupAtPlayhead = () => {
    const newPop: EditorPopupSpec = {
      id: `pop-${Date.now()}`,
      startSec: Number(playhead.toFixed(2)),
      endSec: Number((playhead + 2.2).toFixed(2)),
      text: 'POP-UP TEXT',
      xPct: 50,
      yPct: 24,
      animation: 'pop',
      animDuration: 0.35,
      fontSize: 54,
      theme: 'inverted',
    };
    setPopups((prev) => [...prev, newPop]);
    setSelectedPopupId(newPop.id);
    setInspectorTab('popups');
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const xPct = Math.round(Math.max(5, Math.min(95, ((e.clientX - rect.left) / rect.width) * 100)));
    const yPct = Math.round(Math.max(5, Math.min(95, ((e.clientY - rect.top) / rect.height) * 100)));

    if (inspectorTab === 'popups' && selectedPopup) {
      setPopups((prev) =>
        prev.map((p) => (p.id === selectedPopup.id ? {...p, xPct, yPct} : p)),
      );
    } else if (inspectorTab === 'clips' && selectedVideoClip && selectedVideoClip.scalePct < 99) {
      setClips((prev) =>
        prev.map((c) => (c.id === selectedVideoClip.id ? {...c, xPct, yPct} : c)),
      );
    }
  };

  const handleExportMp4 = async () => {
    if (assets.length === 0 || (clips.length === 0 && audioClips.length === 0)) return;
    setPlaying(false);
    setExporting(true);
    setExportStatus(null);
    try {
      const res = await commandAdapter.renderVideoProject(
        assets.map((a) => a.file),
        {
          aspectRatio,
          fitMode,
          qualityTier,
          fps,
          filter,
          tracks,
          clips,
          audioClips,
          subtitles,
          popups,
        },
      );
      triggerBlobDownload(res.blob, res.filename);
      setExportStatus({
        ok: true,
        msg: `Exportiert: ${res.filename} (${formatBytes(res.outputSizeBytes)})`,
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

  const rulerTicks = useMemo(() => {
    const step = pxPerSec >= 90 ? 1 : pxPerSec >= 40 ? 2 : 5;
    const list: number[] = [];
    for (let s = 0; s <= timelineAxisSeconds; s += step) list.push(s);
    return list;
  }, [pxPerSec, timelineAxisSeconds]);

  return (
    <div className="space-y-4">
      {/* Hidden media elements powering Canvas + multi-track Audio */}
      <div className="hidden">
        {assets.map((asset, idx) =>
          asset.kind === 'video' ? (
            <video
              key={asset.url}
              ref={(el) => {
                mediaRefs.current[idx] = el;
              }}
              src={asset.url}
              playsInline
              preload="auto"
              onLoadedData={() => {
                if (!playingRef.current) drawFrameAt(playheadRef.current, true);
              }}
            />
          ) : (
            <audio
              key={asset.url}
              ref={(el) => {
                mediaRefs.current[idx] = el;
              }}
              src={asset.url}
              preload="auto"
            />
          ),
        )}
      </div>

      {clips.length === 0 && audioClips.length === 0 ? (
        <div className="space-y-4">
          <FileDropzone
            accept="video/*,.mp4,.mkv,.webm,.mov,.avi"
            multiple
            title="Videoclips für das Multi-Track Schnittstudio laden"
            subtitle="Mehrere Video- & Audio-Leisten mit Drag & Drop, Transitions, Pop-up Animationen, Untertiteln & Filtern"
            onFiles={(files) => void addVideoFiles(files)}
          />
          <div className="flex justify-center">
            <button
              type="button"
              onClick={generateDemoProject}
              className="rounded-md border border-zinc-300 px-4 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Demo-Multi-Track-Projekt (V1 + V2 PiP + Audio 2 + Pop-up) erzeugen
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Top Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                <Film className="h-3.5 w-3.5" />
                + Video
                <input
                  type="file"
                  accept="video/*,.mp4,.mkv,.webm,.mov"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void addVideoFiles(Array.from(e.target.files));
                    e.target.value = '';
                  }}
                />
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                <Music className="h-3.5 w-3.5" />
                + Audio
                <input
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void addAudioFiles(Array.from(e.target.files));
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                type="button"
                onClick={splitAtPlayhead}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Scissors className="h-3.5 w-3.5" />
                Schneiden
              </button>

              <button
                type="button"
                onClick={addSubtitleAtPlayhead}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Captions className="h-3.5 w-3.5" />
                + Untertitel
              </button>

              <button
                type="button"
                onClick={addPopupAtPlayhead}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Type className="h-3.5 w-3.5" />
                + Pop-up
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden font-mono text-xs text-zinc-500 dark:text-zinc-400 sm:inline">
                {aspectRatio} · {qualityTier} · {fps} fps
              </span>
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportMp4}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {exporting ? 'Rendere MP4…' : 'MP4 Exportieren'}
              </button>
            </div>
          </div>

          {exportStatus && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-xs ${
                exportStatus.ok
                  ? 'border-zinc-300 bg-zinc-50 text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
                  : 'border-red-300 bg-red-50/50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
              }`}
            >
              {exportStatus.ok ? <Check className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span>{exportStatus.msg}</span>
            </div>
          )}

          {/* Main Stage: Canvas Preview + Inspector */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* Preview Monitor */}
            <section className="xl:col-span-7 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 flex flex-col justify-between">
              <div className="flex items-center justify-center rounded-lg bg-black p-3 min-h-[280px]">
                <canvas
                  ref={canvasRef}
                  onClick={handleCanvasClick}
                  title={
                    (inspectorTab === 'popups' && selectedPopup) ||
                    (inspectorTab === 'clips' && selectedVideoClip && selectedVideoClip.scalePct < 99)
                      ? 'Ins Bild klicken, um Overlay / Pop-up zu positionieren'
                      : undefined
                  }
                  className={`max-h-[340px] max-w-full rounded border border-zinc-800 object-contain ${
                    (inspectorTab === 'popups' && selectedPopup) ||
                    (inspectorTab === 'clips' && selectedVideoClip && selectedVideoClip.scalePct < 99)
                      ? 'cursor-crosshair'
                      : ''
                  }`}
                />
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPlaying((p) => !p)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {playing ? 'Pause' : 'Abspielen'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      seekTo(0);
                    }}
                    className="rounded-md border border-zinc-300 px-2.5 py-1.5 font-mono text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    00:00
                  </button>
                </div>

                <div className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
                  {formatTimecode(playhead)} / {formatTimecode(totalDuration)}
                </div>

                <div className="flex items-center gap-1">
                  {(['16:9', '9:16', '1:1'] as VideoAspectRatio[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setAspectRatio(r)}
                      className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                        aspectRatio === r
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* Right Inspector */}
            <section className="xl:col-span-5 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 flex flex-col">
              <div className="grid grid-cols-4 gap-1 rounded-lg border border-zinc-200 p-1 dark:border-zinc-800">
                {[
                  {id: 'clips', label: 'Clip', icon: Film},
                  {id: 'subtitles', label: 'Untertitel', icon: Captions},
                  {id: 'popups', label: 'Pop-ups', icon: Type},
                  {id: 'format', label: 'Filter/Format', icon: SlidersHorizontal},
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setInspectorTab(tab.id as typeof inspectorTab)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                        inspectorTab === tab.id
                          ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                          : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-4 flex-1 space-y-3.5 overflow-y-auto max-h-[340px] pr-1">
                {inspectorTab === 'clips' && selectedVideoClip && (
                  <div className="space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {selectedVideoClip.label}
                      </p>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title="Duplizieren"
                          onClick={() => {
                            const dur = (selectedVideoClip.trimEnd - selectedVideoClip.trimStart) / selectedVideoClip.speed;
                            const clone: EditorClipSpec = {
                              ...selectedVideoClip,
                              id: `clip-${Date.now()}`,
                              startSec: Number((selectedVideoClip.startSec + dur).toFixed(2)),
                            };
                            setClips((prev) => [...prev, clone]);
                            setSelectedItem({kind: 'video', id: clone.id});
                          }}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Clip löschen"
                          onClick={() => {
                            setClips((prev) => prev.filter((c) => c.id !== selectedVideoClip.id));
                            setSelectedItem(null);
                          }}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-red-50 hover:text-red-600 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[11px] text-zinc-500">Video-Leiste</label>
                        <select
                          value={selectedVideoClip.trackId}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id ? {...c, trackId: e.target.value} : c,
                              ),
                            )
                          }
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          {videoTracksRenderOrder.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] text-zinc-500">Startzeit (Sek)</label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={selectedVideoClip.startSec}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id
                                  ? {...c, startSec: Math.max(0, Number(e.target.value))}
                                  : c,
                              ),
                            )
                          }
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </div>
                    </div>

                    {/* PiP Overlay / Size / Opacity */}
                    <div className="grid grid-cols-2 gap-3 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Größe (PiP)</span>
                          <span className="font-mono">{selectedVideoClip.scalePct}%</span>
                        </div>
                        <input
                          type="range"
                          min={20}
                          max={100}
                          step={2}
                          value={selectedVideoClip.scalePct}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id
                                  ? {...c, scalePct: Number(e.target.value)}
                                  : c,
                              ),
                            )
                          }
                          className="vs-range mt-1.5 w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Deckkraft</span>
                          <span className="font-mono">{Math.round(selectedVideoClip.opacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={selectedVideoClip.opacity}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id
                                  ? {...c, opacity: Number(e.target.value)}
                                  : c,
                              ),
                            )
                          }
                          className="vs-range mt-1.5 w-full"
                        />
                      </div>
                    </div>

                    {/* Speed & Volume */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-zinc-500">Tempo</label>
                        <div className="mt-1 grid grid-cols-4 gap-1">
                          {[0.5, 1, 1.5, 2].map((sp) => (
                            <button
                              key={sp}
                              type="button"
                              onClick={() =>
                                setClips((prev) =>
                                  prev.map((c) =>
                                    c.id === selectedVideoClip.id ? {...c, speed: sp} : c,
                                  ),
                                )
                              }
                              className={`rounded border py-1 font-mono text-[11px] ${
                                selectedVideoClip.speed === sp
                                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-200 dark:border-zinc-800'
                              }`}
                            >
                              {sp}x
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-500">
                            Ton ({Math.round(selectedVideoClip.volume * 100)}%)
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setClips((prev) =>
                                prev.map((c) =>
                                  c.id === selectedVideoClip.id ? {...c, muted: !c.muted} : c,
                                ),
                              )
                            }
                          >
                            {selectedVideoClip.muted ? (
                              <VolumeX className="h-3.5 w-3.5 text-zinc-400" />
                            ) : (
                              <Volume2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.05}
                          disabled={selectedVideoClip.muted}
                          value={selectedVideoClip.volume}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id
                                  ? {...c, volume: Number(e.target.value)}
                                  : c,
                              ),
                            )
                          }
                          className="vs-range mt-2 w-full"
                        />
                      </div>
                    </div>

                    {/* Transition */}
                    <div className="border-t border-zinc-200 pt-2.5 space-y-2 dark:border-zinc-800">
                      <div className="flex justify-between text-xs">
                        <span className="font-medium">Übergang (zu folgendem Clip)</span>
                        <span className="font-mono text-zinc-500">
                          {selectedVideoClip.transitionOut === 'none'
                            ? 'Harter Schnitt'
                            : `${selectedVideoClip.transitionDuration.toFixed(1)}s`}
                        </span>
                      </div>
                      <select
                        value={selectedVideoClip.transitionOut}
                        onChange={(e) =>
                          setClips((prev) =>
                            prev.map((c) =>
                              c.id === selectedVideoClip.id
                                ? {...c, transitionOut: e.target.value as TransitionType}
                                : c,
                            ),
                          )
                        }
                        className="w-full rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        {TRANSITION_OPTIONS.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      {selectedVideoClip.transitionOut !== 'none' && (
                        <input
                          type="range"
                          min={0.15}
                          max={2.5}
                          step={0.05}
                          value={selectedVideoClip.transitionDuration}
                          onChange={(e) =>
                            setClips((prev) =>
                              prev.map((c) =>
                                c.id === selectedVideoClip.id
                                  ? {...c, transitionDuration: Number(e.target.value)}
                                  : c,
                              ),
                            )
                          }
                          className="vs-range w-full"
                        />
                      )}
                    </div>
                  </div>
                )}

                {inspectorTab === 'clips' && selectedAudioClip && (
                  <div className="space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Music className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {selectedAudioClip.label}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAudioClips((prev) => prev.filter((a) => a.id !== selectedAudioClip.id));
                          setSelectedItem(null);
                        }}
                        className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-red-50 hover:text-red-600 dark:border-zinc-800 dark:text-zinc-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[11px] text-zinc-500">Audio-Leiste</label>
                        <select
                          value={selectedAudioClip.trackId}
                          onChange={(e) =>
                            setAudioClips((prev) =>
                              prev.map((a) =>
                                a.id === selectedAudioClip.id ? {...a, trackId: e.target.value} : a,
                              ),
                            )
                          }
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          {audioTracks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] text-zinc-500">Startzeit (Sek)</label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={selectedAudioClip.startSec}
                          onChange={(e) =>
                            setAudioClips((prev) =>
                              prev.map((a) =>
                                a.id === selectedAudioClip.id
                                  ? {...a, startSec: Math.max(0, Number(e.target.value))}
                                  : a,
                              ),
                            )
                          }
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px]">
                        <span className="text-zinc-500">Lautstärke</span>
                        <span className="font-mono">{Math.round(selectedAudioClip.volume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        value={selectedAudioClip.volume}
                        onChange={(e) =>
                          setAudioClips((prev) =>
                            prev.map((a) =>
                              a.id === selectedAudioClip.id
                                ? {...a, volume: Number(e.target.value)}
                                : a,
                            ),
                          )
                        }
                        className="vs-range mt-1.5 w-full"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Fade In</span>
                          <span className="font-mono">{selectedAudioClip.fadeInSec}s</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={5}
                          step={0.1}
                          value={selectedAudioClip.fadeInSec}
                          onChange={(e) =>
                            setAudioClips((prev) =>
                              prev.map((a) =>
                                a.id === selectedAudioClip.id
                                  ? {...a, fadeInSec: Number(e.target.value)}
                                  : a,
                              ),
                            )
                          }
                          className="vs-range mt-1 w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Fade Out</span>
                          <span className="font-mono">{selectedAudioClip.fadeOutSec}s</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={5}
                          step={0.1}
                          value={selectedAudioClip.fadeOutSec}
                          onChange={(e) =>
                            setAudioClips((prev) =>
                              prev.map((a) =>
                                a.id === selectedAudioClip.id
                                  ? {...a, fadeOutSec: Number(e.target.value)}
                                  : a,
                              ),
                            )
                          }
                          className="vs-range mt-1 w-full"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {inspectorTab === 'clips' && !selectedVideoClip && !selectedAudioClip && (
                  <p className="py-10 text-center text-xs text-zinc-500">
                    Klicke auf einen Video- oder Audio-Clip in den Leisten unten, um ihn zu bearbeiten.
                  </p>
                )}

                {inspectorTab === 'subtitles' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={addSubtitleAtPlayhead}
                        className="inline-flex items-center gap-1 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white dark:bg-white dark:text-zinc-950"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Untertitel
                      </button>
                      <div className="flex gap-1.5">
                        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium dark:border-zinc-700">
                          <Upload className="h-3 w-3" />
                          SRT Import
                          <input
                            type="file"
                            accept=".srt"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              const imported = parseSrtToSubtitles(await f.text());
                              if (imported.length > 0) {
                                setSubtitles((prev) => [...prev, ...imported]);
                                setSelectedSubId(imported[0].id);
                              }
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {subtitles.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              triggerBlobDownload(
                                new Blob([exportSubtitlesToSrt(subtitles)], {type: 'text/plain'}),
                                'untertitel.srt',
                              )
                            }
                            className="rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium dark:border-zinc-700"
                          >
                            SRT Export
                          </button>
                        )}
                      </div>
                    </div>

                    {selectedSub ? (
                      <div className="space-y-2.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                        <textarea
                          rows={2}
                          value={selectedSub.text}
                          onChange={(e) =>
                            setSubtitles((prev) =>
                              prev.map((s) =>
                                s.id === selectedSub.id ? {...s, text: e.target.value} : s,
                              ),
                            )
                          }
                          className="w-full rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex gap-1">
                            {(['box', 'classic', 'minimal'] as const).map((st) => (
                              <button
                                key={st}
                                type="button"
                                onClick={() =>
                                  setSubtitles((prev) =>
                                    prev.map((s) =>
                                      s.id === selectedSub.id ? {...s, style: st} : s,
                                    ),
                                  )
                                }
                                className={`rounded border px-2 py-1 text-[11px] capitalize ${
                                  selectedSub.style === st
                                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                    : 'border-zinc-200 dark:border-zinc-800'
                                }`}
                              >
                                {st}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSubtitles((prev) => prev.filter((s) => s.id !== selectedSub.id));
                              setSelectedSubId(null);
                            }}
                            className="text-xs text-red-500 hover:underline"
                          >
                            Löschen
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="py-6 text-center text-xs text-zinc-500">
                        Untertitel-Block unten anklicken oder neu erstellen.
                      </p>
                    )}
                  </div>
                )}

                {inspectorTab === 'popups' && (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={addPopupAtPlayhead}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white dark:bg-white dark:text-zinc-950"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Text-Popup bei {formatTimecode(playhead)}
                    </button>

                    {selectedPopup ? (
                      <div className="space-y-2.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={selectedPopup.text}
                            onChange={(e) =>
                              setPopups((prev) =>
                                prev.map((p) =>
                                  p.id === selectedPopup.id ? {...p, text: e.target.value} : p,
                                ),
                              )
                            }
                            className="flex-1 rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-semibold dark:border-zinc-700 dark:bg-zinc-900"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setPopups((prev) => prev.filter((p) => p.id !== selectedPopup.id));
                              setSelectedPopupId(null);
                            }}
                            className="rounded border border-zinc-200 px-2 text-zinc-500 hover:text-red-500 dark:border-zinc-800"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-1">
                          {POPUP_ANIMATIONS.map((anim) => (
                            <button
                              key={anim.id}
                              type="button"
                              onClick={() =>
                                setPopups((prev) =>
                                  prev.map((p) =>
                                    p.id === selectedPopup.id ? {...p, animation: anim.id} : p,
                                  ),
                                )
                              }
                              className={`rounded border px-2 py-1 text-[11px] font-medium ${
                                selectedPopup.animation === anim.id
                                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-200 dark:border-zinc-800'
                              }`}
                            >
                              {anim.label}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-4 gap-1">
                          {[
                            {id: 'inverted', label: 'Weiß-Box'},
                            {id: 'dark-box', label: 'Dunkel'},
                            {id: 'clean-white', label: 'Kontur'},
                            {id: 'accent-red', label: 'Rot'},
                          ].map((th) => (
                            <button
                              key={th.id}
                              type="button"
                              onClick={() =>
                                setPopups((prev) =>
                                  prev.map((p) =>
                                    p.id === selectedPopup.id
                                      ? {...p, theme: th.id as EditorPopupSpec['theme']}
                                      : p,
                                  ),
                                )
                              }
                              className={`rounded border py-1 text-[11px] ${
                                selectedPopup.theme === th.id
                                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-200 dark:border-zinc-800'
                              }`}
                            >
                              {th.label}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <div className="flex justify-between text-[11px]">
                              <span className="text-zinc-500">Anim-Dauer</span>
                              <span className="font-mono">{selectedPopup.animDuration}s</span>
                            </div>
                            <input
                              type="range"
                              min={0.15}
                              max={1.0}
                              step={0.05}
                              value={selectedPopup.animDuration}
                              onChange={(e) =>
                                setPopups((prev) =>
                                  prev.map((p) =>
                                    p.id === selectedPopup.id
                                      ? {...p, animDuration: Number(e.target.value)}
                                      : p,
                                  ),
                                )
                              }
                              className="vs-range mt-1 w-full"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[11px]">
                              <span className="text-zinc-500">Größe</span>
                              <span className="font-mono">{selectedPopup.fontSize}px</span>
                            </div>
                            <input
                              type="range"
                              min={28}
                              max={108}
                              step={2}
                              value={selectedPopup.fontSize}
                              onChange={(e) =>
                                setPopups((prev) =>
                                  prev.map((p) =>
                                    p.id === selectedPopup.id
                                      ? {...p, fontSize: Number(e.target.value)}
                                      : p,
                                  ),
                                )
                              }
                              className="vs-range mt-1 w-full"
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <p className="py-6 text-center text-xs text-zinc-500">
                        Pop-up in der Leiste auswählen oder neu einfügen.
                      </p>
                    )}
                  </div>
                )}

                {inspectorTab === 'format' && (
                  <div className="space-y-3.5">
                    <div className="grid grid-cols-5 gap-1">
                      {ASPECT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAspectRatio(opt.id)}
                          className={`rounded border py-1.5 font-mono text-[11px] font-semibold ${
                            aspectRatio === opt.id
                              ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-200 dark:border-zinc-800'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      {[
                        {id: 'cover', label: 'Ausfüllen'},
                        {id: 'contain', label: 'Einpassen'},
                        {id: 'blur-bg', label: 'Blur-Rand'},
                      ].map((fm) => (
                        <button
                          key={fm.id}
                          type="button"
                          onClick={() => setFitMode(fm.id as VideoFitMode)}
                          className={`rounded border py-1.5 text-xs font-medium ${
                            fitMode === fm.id
                              ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-200 dark:border-zinc-800'
                          }`}
                        >
                          {fm.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      {FILTER_PRESETS.map((fp) => (
                        <button
                          key={fp.id}
                          type="button"
                          onClick={() => setFilter((prev) => ({...prev, preset: fp.id}))}
                          className={`rounded border py-1.5 text-[11px] font-medium ${
                            filter.preset === fp.id
                              ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-200 dark:border-zinc-800'
                          }`}
                        >
                          {fp.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Kontrast</span>
                          <span className="font-mono">{filter.contrast.toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min={0.6}
                          max={1.6}
                          step={0.05}
                          value={filter.contrast}
                          onChange={(e) =>
                            setFilter((prev) => ({...prev, contrast: Number(e.target.value)}))
                          }
                          className="vs-range mt-1 w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Vignette</span>
                          <span className="font-mono">{Math.round(filter.vignette * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={filter.vignette}
                          onChange={(e) =>
                            setFilter((prev) => ({...prev, vignette: Number(e.target.value)}))
                          }
                          className="vs-range mt-1 w-full"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <select
                        value={qualityTier}
                        onChange={(e) => setQualityTier(e.target.value as '720p' | '1080p')}
                        className="rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        <option value="720p">720p HD</option>
                        <option value="1080p">1080p Full HD</option>
                      </select>
                      <select
                        value={fps}
                        onChange={(e) => setFps(Number(e.target.value) as 24 | 30 | 60)}
                        className="rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        <option value={24}>24 fps</option>
                        <option value={30}>30 fps</option>
                        <option value={60}>60 fps</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Interactive Multi-Track Timeline */}
          <section className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/70 overflow-hidden">
            {/* Timeline Controls Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => addTrack('video')}
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Plus className="h-3 w-3" />
                  Video-Leiste
                </button>
                <button
                  type="button"
                  onClick={() => addTrack('audio')}
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Plus className="h-3 w-3" />
                  Audio-Leiste
                </button>
                <button
                  type="button"
                  onClick={() => setSnapping((s) => !s)}
                  className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    snapping
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                      : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                  }`}
                >
                  <Magnet className="h-3 w-3" />
                  Einrasten
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-zinc-500">Clips per Drag verschieben & trimmen</span>
                <button
                  type="button"
                  aria-label="Herauszoomen"
                  onClick={() => setPxPerSec((z) => Math.max(24, z - 16))}
                  className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="w-12 text-center font-mono text-[11px] text-zinc-500">
                  {pxPerSec}px/s
                </span>
                <button
                  type="button"
                  aria-label="Hineinzoomen"
                  onClick={() => setPxPerSec((z) => Math.min(160, z + 16))}
                  className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Scrollable Multi-Track Grid */}
            <div className="overflow-x-auto select-none">
              <div
                className="relative"
                style={{minWidth: `${160 + timelineAxisSeconds * pxPerSec}px`}}
              >
                {/* Ruler Row */}
                <div className="flex border-b border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="sticky left-0 z-20 flex w-40 shrink-0 items-center border-r border-zinc-200 bg-zinc-50 px-3 py-1.5 font-mono text-[11px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-[#0c0c0f]">
                    ZEITACHSE
                  </div>
                  <div
                    ref={rulerRef}
                    onPointerDown={(e) => {
                      scrubbingRulerRef.current = true;
                      setPlaying(false);
                      const rect = e.currentTarget.getBoundingClientRect();
                      seekTo(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                    }}
                    className="relative h-7 flex-1 cursor-ew-resize"
                  >
                    {rulerTicks.map((s) => (
                      <div
                        key={s}
                        style={{left: `${s * pxPerSec}px`}}
                        className="absolute top-0 bottom-0 border-l border-zinc-300 pl-1 font-mono text-[10px] leading-7 text-zinc-500 dark:border-zinc-700"
                      >
                        {s}s
                      </div>
                    ))}
                  </div>
                </div>

                {/* Global Playhead Vertical Line across all lanes */}
                <div
                  style={{left: `${160 + playhead * pxPerSec}px`}}
                  className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-red-500"
                />

                {/* Video Tracks (V2 above V1) */}
                {videoTracksTimelineOrder.map((track) => {
                  const trackClips = clips
                    .filter((c) => c.trackId === track.id)
                    .slice()
                    .sort((a, b) => a.startSec - b.startSec);
                  const isActiveTarget = activeVideoTrackId === track.id;

                  return (
                    <div
                      key={track.id}
                      className="flex border-b border-zinc-200 dark:border-zinc-800"
                    >
                      {/* Track Header */}
                      <div
                        onClick={() => setActiveVideoTrackId(track.id)}
                        className={`sticky left-0 z-20 flex w-40 shrink-0 cursor-pointer flex-col justify-between border-r border-zinc-200 px-3 py-2 dark:border-zinc-800 ${
                          isActiveTarget
                            ? 'border-l-2 border-l-zinc-950 bg-zinc-100 dark:border-l-white dark:bg-zinc-900'
                            : 'bg-white dark:bg-[#0c0c0f]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                            {track.name}
                          </span>
                          {videoTracksRenderOrder.length > 1 && (
                            <button
                              type="button"
                              title="Leiste entfernen"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeTrack(track.id);
                              }}
                              className="text-zinc-400 hover:text-red-500"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1">
                          <button
                            type="button"
                            title="Sichtbarkeit"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'visible');
                            }}
                            className={`rounded p-1 ${track.visible ? 'text-zinc-700 dark:text-zinc-200' : 'text-zinc-400 line-through'}`}
                          >
                            {track.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                          </button>
                          <button
                            type="button"
                            title="Stumm"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'muted');
                            }}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              track.muted
                                ? 'bg-red-600 text-white'
                                : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                            }`}
                          >
                            M
                          </button>
                          <button
                            type="button"
                            title="Solo"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'solo');
                            }}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              track.solo
                                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                                : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                            }`}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            title="Sperren"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'locked');
                            }}
                            className={`rounded p-1 ${track.locked ? 'text-zinc-900 dark:text-white' : 'text-zinc-400'}`}
                          >
                            {track.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>

                      {/* Track Lane */}
                      <div
                        ref={(el) => {
                          laneRefs.current[track.id] = el;
                        }}
                        className="relative h-14 flex-1 bg-zinc-50/50 dark:bg-zinc-900/25"
                      >
                        {trackClips.map((clip) => {
                          const dur = Math.max(0.2, (clip.trimEnd - clip.trimStart) / clip.speed);
                          const isSelected =
                            selectedItem?.kind === 'video' && selectedItem.id === clip.id;

                          return (
                            <div
                              key={clip.id}
                              style={{
                                left: `${clip.startSec * pxPerSec}px`,
                                width: `${Math.max(26, dur * pxPerSec)}px`,
                              }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelectedItem({kind: 'video', id: clip.id});
                                setInspectorTab('clips');
                                if (track.locked) return;
                                dragRef.current = {
                                  kind: 'video-clip',
                                  id: clip.id,
                                  mode: 'move',
                                  originX: e.clientX,
                                  originStart: clip.startSec,
                                  originTrimStart: clip.trimStart,
                                  originTrimEnd: clip.trimEnd,
                                  originTrackId: clip.trackId,
                                };
                              }}
                              className={`group absolute top-1.5 bottom-1.5 flex cursor-grab active:cursor-grabbing items-center overflow-hidden rounded-md border px-2 transition-colors ${
                                isSelected
                                  ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-300 bg-white text-zinc-900 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {/* Left Trim Handle */}
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItem({kind: 'video', id: clip.id});
                                  if (track.locked) return;
                                  dragRef.current = {
                                    kind: 'video-clip',
                                    id: clip.id,
                                    mode: 'trim-left',
                                    originX: e.clientX,
                                    originStart: clip.startSec,
                                    originTrimStart: clip.trimStart,
                                    originTrimEnd: clip.trimEnd,
                                    originTrackId: clip.trackId,
                                  };
                                }}
                                className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-zinc-400/30 hover:bg-zinc-400/70"
                              />
                              <div className="min-w-0 px-1">
                                <p className="truncate text-[11px] font-semibold">{clip.label}</p>
                                <p className="truncate font-mono text-[10px] opacity-75">
                                  {dur.toFixed(1)}s{clip.scalePct < 99 ? ` · PiP ${clip.scalePct}%` : ''}
                                </p>
                              </div>
                              {/* Right Trim Handle */}
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItem({kind: 'video', id: clip.id});
                                  if (track.locked) return;
                                  dragRef.current = {
                                    kind: 'video-clip',
                                    id: clip.id,
                                    mode: 'trim-right',
                                    originX: e.clientX,
                                    originStart: clip.startSec,
                                    originTrimStart: clip.trimStart,
                                    originTrimEnd: clip.trimEnd,
                                    originTrackId: clip.trackId,
                                  };
                                }}
                                className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-zinc-400/30 hover:bg-zinc-400/70"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                {/* Pop-ups Track */}
                <div className="flex border-b border-zinc-200 dark:border-zinc-800">
                  <div className="sticky left-0 z-20 flex w-40 shrink-0 items-center gap-1.5 border-r border-zinc-200 bg-white px-3 py-2 text-[11px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-[#0c0c0f] dark:text-zinc-400">
                    <Type className="h-3.5 w-3.5" />
                    Pop-ups
                  </div>
                  <div className="relative h-9 flex-1 bg-zinc-50/30 dark:bg-zinc-900/15">
                    {popups.map((pop) => {
                      const dur = Math.max(0.2, pop.endSec - pop.startSec);
                      const isSel = selectedPopup?.id === pop.id;
                      return (
                        <div
                          key={pop.id}
                          style={{
                            left: `${pop.startSec * pxPerSec}px`,
                            width: `${Math.max(24, dur * pxPerSec)}px`,
                          }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setSelectedPopupId(pop.id);
                            setInspectorTab('popups');
                            dragRef.current = {
                              kind: 'popup',
                              id: pop.id,
                              mode: 'move',
                              originX: e.clientX,
                              originStart: pop.startSec,
                              originEnd: pop.endSec,
                            };
                          }}
                          className={`absolute top-1 bottom-1 flex cursor-grab items-center overflow-hidden rounded border px-2 text-[10px] font-semibold ${
                            isSel
                              ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-400 bg-zinc-200 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100'
                          }`}
                        >
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              dragRef.current = {
                                kind: 'popup',
                                id: pop.id,
                                mode: 'trim-left',
                                originX: e.clientX,
                                originStart: pop.startSec,
                                originEnd: pop.endSec,
                              };
                            }}
                            className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-zinc-500/30"
                          />
                          <span className="truncate">{pop.text}</span>
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              dragRef.current = {
                                kind: 'popup',
                                id: pop.id,
                                mode: 'trim-right',
                                originX: e.clientX,
                                originStart: pop.startSec,
                                originEnd: pop.endSec,
                              };
                            }}
                            className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-zinc-500/30"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Subtitles Track */}
                <div className="flex border-b border-zinc-200 dark:border-zinc-800">
                  <div className="sticky left-0 z-20 flex w-40 shrink-0 items-center gap-1.5 border-r border-zinc-200 bg-white px-3 py-2 text-[11px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-[#0c0c0f] dark:text-zinc-400">
                    <Captions className="h-3.5 w-3.5" />
                    Untertitel
                  </div>
                  <div className="relative h-9 flex-1 bg-zinc-50/30 dark:bg-zinc-900/15">
                    {subtitles.map((sub) => {
                      const dur = Math.max(0.2, sub.endSec - sub.startSec);
                      const isSel = selectedSub?.id === sub.id;
                      return (
                        <div
                          key={sub.id}
                          style={{
                            left: `${sub.startSec * pxPerSec}px`,
                            width: `${Math.max(24, dur * pxPerSec)}px`,
                          }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setSelectedSubId(sub.id);
                            setInspectorTab('subtitles');
                            dragRef.current = {
                              kind: 'subtitle',
                              id: sub.id,
                              mode: 'move',
                              originX: e.clientX,
                              originStart: sub.startSec,
                              originEnd: sub.endSec,
                            };
                          }}
                          className={`absolute top-1 bottom-1 flex cursor-grab items-center overflow-hidden rounded border px-2 text-[10px] font-medium ${
                            isSel
                              ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-300 bg-white text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                          }`}
                        >
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              dragRef.current = {
                                kind: 'subtitle',
                                id: sub.id,
                                mode: 'trim-left',
                                originX: e.clientX,
                                originStart: sub.startSec,
                                originEnd: sub.endSec,
                              };
                            }}
                            className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-zinc-500/30"
                          />
                          <span className="truncate">{sub.text}</span>
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              dragRef.current = {
                                kind: 'subtitle',
                                id: sub.id,
                                mode: 'trim-right',
                                originX: e.clientX,
                                originStart: sub.startSec,
                                originEnd: sub.endSec,
                              };
                            }}
                            className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize bg-zinc-500/30"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Audio Tracks (A1, A2, ...) */}
                {audioTracks.map((track) => {
                  const trackAudios = audioClips
                    .filter((a) => a.trackId === track.id)
                    .slice()
                    .sort((a, b) => a.startSec - b.startSec);
                  const isActiveTarget = activeAudioTrackId === track.id;

                  return (
                    <div
                      key={track.id}
                      className="flex border-b border-zinc-200 last:border-b-0 dark:border-zinc-800"
                    >
                      <div
                        onClick={() => setActiveAudioTrackId(track.id)}
                        className={`sticky left-0 z-20 flex w-40 shrink-0 cursor-pointer flex-col justify-between border-r border-zinc-200 px-3 py-2 dark:border-zinc-800 ${
                          isActiveTarget
                            ? 'border-l-2 border-l-zinc-950 bg-zinc-100 dark:border-l-white dark:bg-zinc-900'
                            : 'bg-white dark:bg-[#0c0c0f]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                            {track.name}
                          </span>
                          {audioTracks.length > 1 && (
                            <button
                              type="button"
                              title="Leiste entfernen"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeTrack(track.id);
                              }}
                              className="text-zinc-400 hover:text-red-500"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1">
                          <button
                            type="button"
                            title="Stumm"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'muted');
                            }}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              track.muted
                                ? 'bg-red-600 text-white'
                                : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                            }`}
                          >
                            M
                          </button>
                          <button
                            type="button"
                            title="Solo"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'solo');
                            }}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              track.solo
                                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950'
                                : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                            }`}
                          >
                            S
                          </button>
                          <button
                            type="button"
                            title="Sperren"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrackProp(track.id, 'locked');
                            }}
                            className={`rounded p-1 ${track.locked ? 'text-zinc-900 dark:text-white' : 'text-zinc-400'}`}
                          >
                            {track.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                          </button>
                        </div>
                      </div>

                      <div
                        ref={(el) => {
                          laneRefs.current[track.id] = el;
                        }}
                        className="relative h-12 flex-1 bg-zinc-50/40 dark:bg-zinc-900/20"
                      >
                        {trackAudios.map((aClip) => {
                          const dur = Math.max(0.2, (aClip.trimEnd - aClip.trimStart) / aClip.speed);
                          const isSel =
                            selectedItem?.kind === 'audio' && selectedItem.id === aClip.id;
                          return (
                            <div
                              key={aClip.id}
                              style={{
                                left: `${aClip.startSec * pxPerSec}px`,
                                width: `${Math.max(26, dur * pxPerSec)}px`,
                              }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                setSelectedItem({kind: 'audio', id: aClip.id});
                                setInspectorTab('clips');
                                if (track.locked) return;
                                dragRef.current = {
                                  kind: 'audio-clip',
                                  id: aClip.id,
                                  mode: 'move',
                                  originX: e.clientX,
                                  originStart: aClip.startSec,
                                  originTrimStart: aClip.trimStart,
                                  originTrimEnd: aClip.trimEnd,
                                  originTrackId: aClip.trackId,
                                };
                              }}
                              className={`absolute top-1.5 bottom-1.5 flex cursor-grab active:cursor-grabbing items-center overflow-hidden rounded-md border px-2 ${
                                isSel
                                  ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-300 bg-zinc-100 text-zinc-900 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100'
                              }`}
                            >
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItem({kind: 'audio', id: aClip.id});
                                  if (track.locked) return;
                                  dragRef.current = {
                                    kind: 'audio-clip',
                                    id: aClip.id,
                                    mode: 'trim-left',
                                    originX: e.clientX,
                                    originStart: aClip.startSec,
                                    originTrimStart: aClip.trimStart,
                                    originTrimEnd: aClip.trimEnd,
                                    originTrackId: aClip.trackId,
                                  };
                                }}
                                className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-zinc-400/30 hover:bg-zinc-400/70"
                              />
                              <div className="min-w-0 px-1">
                                <p className="truncate text-[11px] font-medium">{aClip.label}</p>
                                <p className="font-mono text-[10px] opacity-75">
                                  {dur.toFixed(1)}s · {Math.round(aClip.volume * 100)}%
                                </p>
                              </div>
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItem({kind: 'audio', id: aClip.id});
                                  if (track.locked) return;
                                  dragRef.current = {
                                    kind: 'audio-clip',
                                    id: aClip.id,
                                    mode: 'trim-right',
                                    originX: e.clientX,
                                    originStart: aClip.startSec,
                                    originTrimStart: aClip.trimStart,
                                    originTrimEnd: aClip.trimEnd,
                                    originTrackId: aClip.trackId,
                                  };
                                }}
                                className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-zinc-400/30 hover:bg-zinc-400/70"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
