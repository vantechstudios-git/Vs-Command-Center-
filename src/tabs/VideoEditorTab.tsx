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
  Undo2,
  Unlink,
  ArrowLeftToLine,
  Sparkles,
  MousePointer2,
  Trash,
  ScissorsLineDashed,
  CheckSquare,
  Move,
  RotateCcw,
  Wand2,
} from 'lucide-react';
import {FileDropzone} from '../components/FileDropzone';
import {GpuEncoderSelect} from '../components/GpuEncoderSelect';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  ClipMotionAnimation,
  EditorAudioClipSpec,
  EditorClipSpec,
  EditorPopupSpec,
  EditorSubtitleSpec,
  EditorTrackSpec,
  GpuPreference,
  PopupAnimation,
  TransferProgress,
  TransitionType,
  VideoAspectRatio,
  VideoEditFilterSettings,
  VideoFilterPreset,
  VideoFitMode,
} from '../shared/types';
import {formatBytes, formatTimecode, triggerBlobDownload, triggerResultDownload} from '../utils/formatters';

interface MediaAsset {
  kind: 'video' | 'audio';
  file: File;
  url: string;
  durationSec: number;
  width: number;
  height: number;
}

type SelectedClipRef = {kind: 'video' | 'audio'; id: string};

interface GroupMoveMember {
  kind: 'video' | 'audio';
  id: string;
  originStart: number;
  originTrackId: string;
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
      groupMembers?: GroupMoveMember[];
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
      groupMembers?: GroupMoveMember[];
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

type ClipContextMenu =
  | {kind: 'video'; id: string; x: number; y: number; clickTimeSec: number}
  | {kind: 'audio'; id: string; x: number; y: number; clickTimeSec: number}
  | {kind: 'multi'; x: number; y: number; clickTimeSec: number}
  | {kind: 'popup'; id: string; x: number; y: number}
  | {kind: 'subtitle'; id: string; x: number; y: number};

interface EditorSnapshot {
  tracks: EditorTrackSpec[];
  clips: EditorClipSpec[];
  audioClips: EditorAudioClipSpec[];
  subtitles: EditorSubtitleSpec[];
  popups: EditorPopupSpec[];
}

const ASPECT_OPTIONS: Array<{id: VideoAspectRatio; label: string}> = [
  {id: '16:9', label: '16:9'},
  {id: '9:16', label: '9:16'},
  {id: '1:1', label: '1:1'},
  {id: '4:5', label: '4:5'},
  {id: '21:9', label: '21:9'},
];

type TransitionCategory = 'Basis' | 'Schieben' | 'Wischen & Form' | 'Effekte';

const TRANSITION_OPTIONS: Array<{id: TransitionType; label: string; category: TransitionCategory}> = [
  {id: 'none', label: 'Harter Schnitt (Kein)', category: 'Basis'},
  {id: 'fade', label: 'Überblenden (Fade)', category: 'Basis'},
  {id: 'fadeblack', label: 'Schwarzblende', category: 'Basis'},
  {id: 'fadewhite', label: 'Weißblende (Flash)', category: 'Basis'},
  {id: 'dissolve', label: 'Auflösen (Dissolve)', category: 'Basis'},
  {id: 'hblur', label: 'Weichzeichner-Blende', category: 'Basis'},
  {id: 'fadegrays', label: 'Graustufen-Blende', category: 'Basis'},
  {id: 'slideleft', label: 'Slide Links', category: 'Schieben'},
  {id: 'slideright', label: 'Slide Rechts', category: 'Schieben'},
  {id: 'slideup', label: 'Slide Hoch', category: 'Schieben'},
  {id: 'slidedown', label: 'Slide Runter', category: 'Schieben'},
  {id: 'smoothleft', label: 'Smooth Links', category: 'Schieben'},
  {id: 'smoothright', label: 'Smooth Rechts', category: 'Schieben'},
  {id: 'coverleft', label: 'Überdecken Links', category: 'Schieben'},
  {id: 'coverright', label: 'Überdecken Rechts', category: 'Schieben'},
  {id: 'revealleft', label: 'Aufdecken Links', category: 'Schieben'},
  {id: 'wipeleft', label: 'Wischen Links', category: 'Wischen & Form'},
  {id: 'wiperight', label: 'Wischen Rechts', category: 'Wischen & Form'},
  {id: 'wipeup', label: 'Wischen Hoch', category: 'Wischen & Form'},
  {id: 'wipedown', label: 'Wischen Runter', category: 'Wischen & Form'},
  {id: 'diagtl', label: 'Diagonal Oben-Links', category: 'Wischen & Form'},
  {id: 'diagbr', label: 'Diagonal Unten-Rechts', category: 'Wischen & Form'},
  {id: 'circleopen', label: 'Kreis Öffnen', category: 'Wischen & Form'},
  {id: 'circleclose', label: 'Kreis Schließen', category: 'Wischen & Form'},
  {id: 'horzopen', label: 'Vorhang Horizontal', category: 'Wischen & Form'},
  {id: 'vertopen', label: 'Vorhang Vertikal', category: 'Wischen & Form'},
  {id: 'radial', label: 'Radial (Uhrzeiger)', category: 'Wischen & Form'},
  {id: 'zoomin', label: 'Zoom-Übergang', category: 'Effekte'},
  {id: 'pixelize', label: 'Pixel-Übergang', category: 'Effekte'},
  {id: 'squeezeh', label: 'Quetschen Horizontal', category: 'Effekte'},
  {id: 'squeezev', label: 'Quetschen Vertikal', category: 'Effekte'},
  {id: 'hlwind', label: 'Wind Links', category: 'Effekte'},
  {id: 'hrwind', label: 'Wind Rechts', category: 'Effekte'},
];

const CLIP_ANIMATION_OPTIONS: Array<{id: ClipMotionAnimation; label: string; group: 'Keine' | 'Einfliegen' | 'Sanft' | 'Dynamik'}> = [
  {id: 'none', label: 'Keine Animation', group: 'Keine'},
  {id: 'fly-left', label: 'Fly-In Links', group: 'Einfliegen'},
  {id: 'fly-right', label: 'Fly-In Rechts', group: 'Einfliegen'},
  {id: 'fly-top', label: 'Fly-In Oben', group: 'Einfliegen'},
  {id: 'fly-bottom', label: 'Fly-In Unten', group: 'Einfliegen'},
  {id: 'slide-fade-left', label: 'Slide + Fade Links', group: 'Sanft'},
  {id: 'slide-fade-right', label: 'Slide + Fade Rechts', group: 'Sanft'},
  {id: 'slide-fade-up', label: 'Slide + Fade Hoch', group: 'Sanft'},
  {id: 'slide-fade-down', label: 'Slide + Fade Runter', group: 'Sanft'},
  {id: 'fade', label: 'Weich Ein-/Ausblenden', group: 'Sanft'},
  {id: 'pop-bounce', label: 'Pop-In (Bounce)', group: 'Dynamik'},
  {id: 'zoom-in', label: 'Zoom Rein', group: 'Dynamik'},
  {id: 'zoom-out', label: 'Zoom Raus', group: 'Dynamik'},
  {id: 'drop-in', label: 'Drop-In (Fallen)', group: 'Dynamik'},
  {id: 'spin-in', label: 'Drehen + Zoom', group: 'Dynamik'},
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

function getClipFrameGeometry(
  clip: EditorClipSpec,
  vw: number,
  vh: number,
  w: number,
  h: number,
  fitMode: VideoFitMode,
): {cx: number; cy: number; fw: number; fh: number; isStandardCentered: boolean} {
  const scalePct = clip.scalePct ?? 100;
  const xPct = clip.xPct ?? 50;
  const yPct = clip.yPct ?? 50;
  const rot = clip.rotationDeg ?? 0;
  const isStandardCentered =
    Math.abs(scalePct - 100) < 0.5 &&
    Math.abs(xPct - 50) < 0.5 &&
    Math.abs(yPct - 50) < 0.5 &&
    Math.abs(rot) < 0.5;

  const boxW = (w * scalePct) / 100;
  const boxH = (h * scalePct) / 100;
  const useCover = fitMode === 'cover' && scalePct >= 99;
  const sc = useCover ? Math.max(boxW / vw, boxH / vh) : Math.min(boxW / vw, boxH / vh);
  return {
    cx: (w * xPct) / 100,
    cy: (h * yPct) / 100,
    fw: vw * sc,
    fh: vh * sc,
    isStandardCentered,
  };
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
  const [qualityTier, setQualityTier] = useState<'720p' | '1080p' | '2160p'>('720p');
  const [fps, setFps] = useState<24 | 30 | 60>(30);
  const [codec, setCodec] = useState<'h264' | 'h265'>('h264');
  const [gpuPreference, setGpuPreference] = useState<GpuPreference>('auto');
  const [filter, setFilter] = useState<VideoEditFilterSettings>({
    preset: 'none',
    brightness: 0,
    contrast: 1,
    saturation: 1,
    sharpness: 0,
    vignette: 0,
  });

  const [inspectorTab, setInspectorTab] = useState<'clips' | 'effects' | 'subtitles' | 'popups' | 'format'>('clips');
  const [effectCategory, setEffectCategory] = useState<'all' | TransitionCategory>('all');
  const [selectedItems, setSelectedItems] = useState<SelectedClipRef[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [selectedPopupId, setSelectedPopupId] = useState<string | null>(null);
  const [toolMode, setToolMode] = useState<'select' | 'razor'>('select');
  const [razorHoverSec, setRazorHoverSec] = useState<number | null>(null);
  const [previewSnapGuides, setPreviewSnapGuides] = useState<{x: boolean; y: boolean}>({x: false, y: false});

  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(64);
  const [snapping, setSnapping] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TransferProgress | null>(null);
  const [importProgress, setImportProgress] = useState<TransferProgress | null>(null);
  const [exportStatus, setExportStatus] = useState<{ok: boolean; msg: string} | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | undefined>(undefined);
  const [contextMenu, setContextMenu] = useState<ClipContextMenu | null>(null);
  const [undoStack, setUndoStack] = useState<EditorSnapshot[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewStageRef = useRef<HTMLDivElement>(null);
  const previewDragRef = useRef<
    | {
        kind: 'clip-move';
        clipId: string;
        startClientX: number;
        startClientY: number;
        startXPct: number;
        startYPct: number;
      }
    | {
        kind: 'clip-scale';
        clipId: string;
        cxPx: number;
        cyPx: number;
        startDist: number;
        startScalePct: number;
      }
    | {
        kind: 'popup-move';
        popupId: string;
        startClientX: number;
        startClientY: number;
        startXPct: number;
        startYPct: number;
      }
    | null
  >(null);
  const mediaRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const audioClipRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const laneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const rulerRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const dragMovedRef = useRef(false);
  const pendingSingleSelectRef = useRef<SelectedClipRef | null>(null);
  const selectionAnchorRef = useRef<SelectedClipRef | null>(null);
  const dragUndoPushedRef = useRef(false);
  const scrubbingRulerRef = useRef(false);
  const assetsRef = useRef<MediaAsset[]>([]);
  const tracksRef = useRef<EditorTrackSpec[]>(tracks);
  const clipsRef = useRef<EditorClipSpec[]>([]);
  const audioClipsRef = useRef<EditorAudioClipSpec[]>([]);
  const subtitlesRef = useRef<EditorSubtitleSpec[]>([]);
  const popupsRef = useRef<EditorPopupSpec[]>([]);
  const selectedItemsRef = useRef<SelectedClipRef[]>([]);

  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const lastRafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const lastSeekTimeRef = useRef<Record<string, number>>({});
  const lastGoodFrameRef = useRef<
    Record<string, {canvas: HTMLCanvasElement; src: string; w: number; h: number; capturedAt: number}>
  >({});
  const videoRefCallbacksRef = useRef<Record<string, (el: HTMLVideoElement | null) => void>>({});
  const audioRefCallbacksRef = useRef<Record<string, (el: HTMLAudioElement | null) => void>>({});
  const playheadLineElRef = useRef<HTMLDivElement>(null);
  const playheadTimeElRef = useRef<HTMLDivElement>(null);
  const lastUiPlayheadSyncRef = useRef(0);
  const lastMasterClockRef = useRef<{key: string; mediaTime: number; lastAdvancePerf: number} | null>(null);
  const pxPerSecRef = useRef(pxPerSec);
  const totalDurationRef = useRef(0);

  assetsRef.current = assets;
  tracksRef.current = tracks;
  clipsRef.current = clips;
  audioClipsRef.current = audioClips;
  subtitlesRef.current = subtitles;
  popupsRef.current = popups;
  selectedItemsRef.current = selectedItems;
  pxPerSecRef.current = pxPerSec;
  if (!playingRef.current) {
    playheadRef.current = playhead;
  }
  playingRef.current = playing;

  const selectedKeySet = useMemo(() => {
    const s = new Set<string>();
    selectedItems.forEach((item) => s.add(`${item.kind}:${item.id}`));
    return s;
  }, [selectedItems]);

  const isClipSelected = useCallback(
    (kind: 'video' | 'audio', id: string) => selectedKeySet.has(`${kind}:${id}`),
    [selectedKeySet],
  );

  const pushUndo = useCallback(() => {
    const snap: EditorSnapshot = {
      tracks: tracksRef.current.map((t) => ({...t})),
      clips: clipsRef.current.map((c) => ({...c})),
      audioClips: audioClipsRef.current.map((a) => ({...a})),
      subtitles: subtitlesRef.current.map((s) => ({...s})),
      popups: popupsRef.current.map((p) => ({...p})),
    };
    setUndoStack((prev) => [...prev.slice(-29), snap]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setTracks(last.tracks);
      setClips(last.clips);
      setAudioClips(last.audioClips);
      setSubtitles(last.subtitles);
      setPopups(last.popups);
      setContextMenu(null);
      return prev.slice(0, -1);
    });
  }, []);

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

  totalDurationRef.current = totalDuration;

  const getVideoRefCallback = useCallback((clipId: string) => {
    let cb = videoRefCallbacksRef.current[clipId];
    if (!cb) {
      cb = (el: HTMLVideoElement | null) => {
        if (el) {
          mediaRefs.current[clipId] = el;
        } else {
          delete mediaRefs.current[clipId];
          delete lastGoodFrameRef.current[clipId];
          delete lastSeekTimeRef.current[`v:${clipId}`];
        }
      };
      videoRefCallbacksRef.current[clipId] = cb;
    }
    return cb;
  }, []);

  const getAudioRefCallback = useCallback((audioId: string) => {
    let cb = audioRefCallbacksRef.current[audioId];
    if (!cb) {
      cb = (el: HTMLAudioElement | null) => {
        if (el) {
          audioClipRefs.current[audioId] = el;
        } else {
          delete audioClipRefs.current[audioId];
          delete lastSeekTimeRef.current[`a:${audioId}`];
        }
      };
      audioRefCallbacksRef.current[audioId] = cb;
    }
    return cb;
  }, []);

  const timelineAxisSeconds = Math.max(10, Math.ceil(totalDuration + 2));

  useEffect(() => {
    return () => {
      assets.forEach((a) => URL.revokeObjectURL(a.url));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addVideoFiles = async (files: File[], targetTrackId?: string) => {
    const loadedAssets: MediaAsset[] = [];

    try {
      for (let idx = 0; idx < files.length; idx++) {
        const file = files[idx];
        setImportProgress({
          phase: 'processing',
          pct: Math.round(((idx + 0.5) / Math.max(1, files.length)) * 100),
          label: `Lade Videoclip ${idx + 1}/${files.length}: ${file.name}…`,
        });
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
    } finally {
      setImportProgress(null);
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
        rotationDeg: 0,
        transitionOut: 'fade',
        transitionDuration: 0.5,
        animIn: isOverlayTrack ? 'slide-fade-up' : 'none',
        animInDuration: 0.5,
        animOut: 'none',
        animOutDuration: 0.5,
      };
      cursor += asset.durationSec;
      return spec;
    });

    clipsRef.current = [...clipsRef.current, ...newClips];
    setClips(clipsRef.current);
    if (newClips[0]) {
      setSelectedItems([{kind: 'video', id: newClips[0].id}]);
      selectionAnchorRef.current = {kind: 'video', id: newClips[0].id};
      setInspectorTab('clips');
    }
  };

  const addAudioFiles = async (files: File[], targetTrackId?: string) => {
    const loadedAssets: MediaAsset[] = [];

    try {
      for (let idx = 0; idx < files.length; idx++) {
        const file = files[idx];
        setImportProgress({
          phase: 'processing',
          pct: Math.round(((idx + 0.5) / Math.max(1, files.length)) * 100),
          label: `Lade Audiospur ${idx + 1}/${files.length}: ${file.name}…`,
        });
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
    } finally {
      setImportProgress(null);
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
      setSelectedItems([{kind: 'audio', id: newAudio[0].id}]);
      selectionAnchorRef.current = {kind: 'audio', id: newAudio[0].id};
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

      const playingNow = playingRef.current;
      const nowPerf = performance.now();

      const syncElProps = (
        el: HTMLMediaElement,
        targetRate: number,
        audible: boolean,
        targetVolume: number,
      ) => {
        if (el.muted !== !audible) el.muted = !audible;
        const clampedVol = audible ? Math.max(0, Math.min(1, targetVolume)) : 0;
        if (Math.abs(el.volume - clampedVol) > 0.005) el.volume = clampedVol;
        if (Math.abs(el.playbackRate - targetRate) > 0.005) el.playbackRate = targetRate;
      };

      const safeSyncCurrentTime = (el: HTMLMediaElement, key: string, targetLocal: number) => {
        if (el.readyState < 1) return;
        const clampedLocal =
          el.duration && Number.isFinite(el.duration)
            ? Math.max(0, Math.min(el.duration, targetLocal))
            : Math.max(0, targetLocal);
        const drift = Math.abs(el.currentTime - clampedLocal);
        if (!playingNow) {
          if (drift > 0.04) {
            try {
              el.currentTime = clampedLocal;
              lastSeekTimeRef.current[key] = nowPerf;
            } catch {
              // ignore seek before metadata
            }
          }
          return;
        }
        // While actively playing, never force a seek during audio sink warmup/seek or on minor clock drift
        if (el.seeking) return;
        const lastSeek = lastSeekTimeRef.current[key] ?? 0;
        if (nowPerf - lastSeek < 900) return;
        if (drift > 0.48) {
          try {
            el.currentTime = clampedLocal;
            lastSeekTimeRef.current[key] = nowPerf;
          } catch {
            // ignore
          }
        }
      };

      const drawClipOnCanvas = (
        clip: EditorClipSpec,
        alphaOverride?: number,
        clipRect?: () => void,
        extraFilter?: string,
        localTimeOverride?: number,
        volumeMult?: number,
      ) => {
        const video = mediaRefs.current[clip.id];
        if (!(video instanceof HTMLVideoElement)) return;

        const computedLocal =
          localTimeOverride !== undefined
            ? localTimeOverride
            : clip.trimStart + Math.max(0, t - clip.startSec) * clip.speed;
        const targetLocal = Math.max(clip.trimStart, Math.min(clip.trimEnd, computedLocal));
        if (syncMedia) {
          const audible = isTrackAudible(clip.trackId) && !clip.muted;
          const vScale = volumeMult !== undefined ? Math.max(0, Math.min(1, volumeMult)) : 1;
          syncElProps(video, clip.speed, audible, clip.volume * vScale);
          safeSyncCurrentTime(video, `v:${clip.id}`, targetLocal);
        }

        const hasLiveFrame = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
        const cached = lastGoodFrameRef.current[clip.id];
        let drawSource: CanvasImageSource | null = null;
        let vw = 0;
        let vh = 0;

        if (hasLiveFrame && !video.seeking) {
          drawSource = video;
          vw = video.videoWidth;
          vh = video.videoHeight;
          if (!cached || cached.src !== video.currentSrc || nowPerf - cached.capturedAt > 80) {
            const scaleDown = Math.min(1, 960 / Math.max(vw, vh));
            const cw = Math.max(2, Math.round(vw * scaleDown));
            const ch = Math.max(2, Math.round(vh * scaleDown));
            const offCanvas =
              cached && cached.canvas.width === cw && cached.canvas.height === ch
                ? cached.canvas
                : document.createElement('canvas');
            if (offCanvas.width !== cw || offCanvas.height !== ch) {
              offCanvas.width = cw;
              offCanvas.height = ch;
            }
            const offCtx = offCanvas.getContext('2d');
            if (offCtx) {
              offCtx.drawImage(video, 0, 0, cw, ch);
              lastGoodFrameRef.current[clip.id] = {
                canvas: offCanvas,
                src: video.currentSrc,
                w: vw,
                h: vh,
                capturedAt: nowPerf,
              };
            }
          }
        } else if (cached && cached.src === video.currentSrc) {
          drawSource = cached.canvas;
          vw = cached.w;
          vh = cached.h;
        } else if (hasLiveFrame) {
          drawSource = video;
          vw = video.videoWidth;
          vh = video.videoHeight;
        }

        if (!drawSource || !vw || !vh) return;
        const clipDur = Math.max(0.1, (clip.trimEnd - clip.trimStart) / clip.speed);
        const localElapsed = Math.max(0, t - clip.startSec);
        const localRemain = Math.max(0, clipDur - localElapsed);

        // Compute Fly-In / Motion animation offsets
        let dx = 0;
        let dy = 0;
        let scaleMult = 1;
        let rotRad = ((clip.rotationDeg ?? 0) * Math.PI) / 180;
        let animAlpha = 1;

        const animIn = clip.animIn ?? 'none';
        if (animIn !== 'none') {
          const inD = Math.max(0.1, Math.min(clip.animInDuration ?? 0.5, clipDur * 0.48));
          if (localElapsed < inD) {
            const p = Math.max(0, Math.min(1, localElapsed / inD));
            const e = easeOutCubic(p);
            if (animIn === 'fly-left') dx -= (1 - e) * w;
            else if (animIn === 'fly-right') dx += (1 - e) * w;
            else if (animIn === 'fly-top') dy -= (1 - e) * h;
            else if (animIn === 'fly-bottom') dy += (1 - e) * h;
            else if (animIn === 'slide-fade-left') {
              dx -= (1 - e) * w * 0.25;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'slide-fade-right') {
              dx += (1 - e) * w * 0.25;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'slide-fade-up') {
              dy += (1 - e) * h * 0.25;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'slide-fade-down') {
              dy -= (1 - e) * h * 0.25;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'zoom-in') {
              scaleMult *= 0.25 + 0.75 * e;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'zoom-out') {
              scaleMult *= 1.55 - 0.55 * e;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'pop-bounce') {
              scaleMult *= Math.max(0.15, 0.25 + 0.75 * easeOutBack(p));
              animAlpha *= Math.min(1, p / 0.6);
            } else if (animIn === 'drop-in') {
              dy -= (1 - e) * h * 0.38;
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'spin-in') {
              scaleMult *= 0.25 + 0.75 * e;
              rotRad += -0.45 * (1 - p);
              animAlpha *= Math.min(1, p / 0.7);
            } else if (animIn === 'fade') {
              animAlpha *= p;
            }
          }
        }

        const animOut = clip.animOut ?? 'none';
        if (animOut !== 'none') {
          const outD = Math.max(0.1, Math.min(clip.animOutDuration ?? 0.5, clipDur * 0.48));
          if (localRemain < outD) {
            const q = Math.max(0, Math.min(1, 1 - localRemain / outD));
            const eOut = q * q;
            if (animOut === 'fly-left') dx -= eOut * w;
            else if (animOut === 'fly-right') dx += eOut * w;
            else if (animOut === 'fly-top') dy -= eOut * h;
            else if (animOut === 'fly-bottom') dy += eOut * h;
            else if (animOut === 'slide-fade-left') {
              dx -= eOut * w * 0.25;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'slide-fade-right') {
              dx += eOut * w * 0.25;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'slide-fade-up') {
              dy -= eOut * h * 0.25;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'slide-fade-down') {
              dy += eOut * h * 0.25;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'zoom-in') {
              scaleMult *= 1 + 0.55 * eOut;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'zoom-out' || animOut === 'pop-bounce') {
              scaleMult *= Math.max(0.1, 1 - 0.8 * eOut);
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'drop-in') {
              dy += eOut * h * 0.38;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'spin-in') {
              scaleMult *= Math.max(0.1, 1 - 0.8 * eOut);
              rotRad += 0.45 * q;
              animAlpha *= Math.max(0, 1 - q / 0.7);
            } else if (animOut === 'fade') {
              animAlpha *= 1 - q;
            }
          }
        }

        const effAlpha = (alphaOverride ?? 1) * clip.opacity * animAlpha;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, effAlpha));
        if (clipRect) clipRect();
        ctx.filter = extraFilter ? `${cssFilter} ${extraFilter}` : cssFilter;

        const geom = getClipFrameGeometry(clip, vw, vh, w, h, fitMode);
        if (geom.isStandardCentered && fitMode === 'blur-bg' && animIn === 'none' && animOut === 'none') {
          const scaleCover = Math.max(w / vw, h / vh);
          ctx.save();
          ctx.filter = `${cssFilter} blur(18px) brightness(0.85)`;
          const bw = vw * scaleCover;
          const bh = vh * scaleCover;
          ctx.drawImage(drawSource, (w - bw) / 2, (h - bh) / 2, bw, bh);
          ctx.restore();
          ctx.filter = extraFilter ? `${cssFilter} ${extraFilter}` : cssFilter;
        }

        ctx.translate(geom.cx + dx, geom.cy + dy);
        if (Math.abs(rotRad) > 0.001) ctx.rotate(rotRad);
        if (Math.abs(scaleMult - 1) > 0.001) ctx.scale(scaleMult, scaleMult);
        ctx.drawImage(drawSource, -geom.fw / 2, -geom.fh / 2, geom.fw, geom.fh);
        ctx.restore();
      };

      const renderTransitionPair = (
        outClip: EditorClipSpec,
        inClip: EditorClipSpec,
        progress: number,
        inLocalTimeOverride?: number,
      ) => {
        const tr = outClip.transitionOut;
        const p = Math.max(0, Math.min(1, progress));
        const ep = easeOutCubic(p);

        const drawOut = (alpha?: number, clipRect?: () => void, extraFilter?: string) =>
          drawClipOnCanvas(outClip, alpha, clipRect, extraFilter, undefined, 1 - p);
        const drawIn = (alpha?: number, clipRect?: () => void, extraFilter?: string) =>
          drawClipOnCanvas(inClip, alpha, clipRect, extraFilter, inLocalTimeOverride, p);

        if (tr === 'none') {
          drawIn(1);
        } else if (tr === 'fadeblack') {
          if (p < 0.5) drawOut(1 - p * 2);
          else drawIn((p - 0.5) * 2);
        } else if (tr === 'fadewhite') {
          if (p < 0.5) drawOut(1);
          else drawIn(1);
          const flashAlpha = 1 - Math.abs(p - 0.5) * 2;
          ctx.save();
          ctx.fillStyle = `rgba(255,255,255,${flashAlpha.toFixed(3)})`;
          ctx.fillRect(0, 0, w, h);
          ctx.restore();
        } else if (tr === 'hblur') {
          const blurPx = Math.round((1 - Math.abs(p - 0.5) * 2) * 14);
          const blurStr = blurPx > 0 ? `blur(${blurPx}px)` : undefined;
          drawOut(1 - p, undefined, blurStr);
          drawIn(p, undefined, blurStr);
        } else if (tr === 'fadegrays') {
          const grayPct = Math.round((1 - Math.abs(p - 0.5) * 2) * 100);
          const grayStr = grayPct > 0 ? `grayscale(${grayPct}%)` : undefined;
          drawOut(1 - p, undefined, grayStr);
          drawIn(p, undefined, grayStr);
        } else if (tr === 'wipeleft' || tr === 'hlwind') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(w * (1 - p), 0, w * p, h);
            ctx.clip();
          });
        } else if (tr === 'wiperight' || tr === 'hrwind') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(0, 0, w * p, h);
            ctx.clip();
          });
        } else if (tr === 'wipeup') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(0, h * (1 - p), w, h * p);
            ctx.clip();
          });
        } else if (tr === 'wipedown') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(0, 0, w, h * p);
            ctx.clip();
          });
        } else if (tr === 'diagtl') {
          drawOut(1);
          drawIn(1, () => {
            const k = p * 2;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(w * k, 0);
            ctx.lineTo(0, h * k);
            ctx.closePath();
            ctx.clip();
          });
        } else if (tr === 'diagbr') {
          drawOut(1);
          drawIn(1, () => {
            const k = p * 2;
            ctx.beginPath();
            ctx.moveTo(w, h);
            ctx.lineTo(w * (1 - k), h);
            ctx.lineTo(w, h * (1 - k));
            ctx.closePath();
            ctx.clip();
          });
        } else if (tr === 'slideleft' || tr === 'smoothleft') {
          const prog = tr === 'smoothleft' ? ep : p;
          ctx.save();
          ctx.translate(-w * prog, 0);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(w * (1 - prog), 0);
          drawIn(1);
          ctx.restore();
        } else if (tr === 'slideright' || tr === 'smoothright') {
          const prog = tr === 'smoothright' ? ep : p;
          ctx.save();
          ctx.translate(w * prog, 0);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(-w * (1 - prog), 0);
          drawIn(1);
          ctx.restore();
        } else if (tr === 'slideup') {
          ctx.save();
          ctx.translate(0, -h * p);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(0, h * (1 - p));
          drawIn(1);
          ctx.restore();
        } else if (tr === 'slidedown') {
          ctx.save();
          ctx.translate(0, h * p);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(0, -h * (1 - p));
          drawIn(1);
          ctx.restore();
        } else if (tr === 'coverleft') {
          drawOut(1);
          ctx.save();
          ctx.translate(w * (1 - ep), 0);
          drawIn(1);
          ctx.restore();
        } else if (tr === 'coverright') {
          drawOut(1);
          ctx.save();
          ctx.translate(-w * (1 - ep), 0);
          drawIn(1);
          ctx.restore();
        } else if (tr === 'revealleft') {
          drawIn(1);
          ctx.save();
          ctx.translate(-w * ep, 0);
          drawOut(1);
          ctx.restore();
        } else if (tr === 'circleopen') {
          drawOut(1);
          const maxR = Math.hypot(w / 2, h / 2);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.arc(w / 2, h / 2, maxR * p, 0, Math.PI * 2);
            ctx.clip();
          });
        } else if (tr === 'circleclose') {
          drawIn(1);
          const maxR = Math.hypot(w / 2, h / 2);
          drawOut(1, () => {
            ctx.beginPath();
            ctx.arc(w / 2, h / 2, maxR * (1 - p), 0, Math.PI * 2);
            ctx.clip();
          });
        } else if (tr === 'horzopen') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(w / 2 - (w * p) / 2, 0, w * p, h);
            ctx.clip();
          });
        } else if (tr === 'vertopen') {
          drawOut(1);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.rect(0, h / 2 - (h * p) / 2, w, h * p);
            ctx.clip();
          });
        } else if (tr === 'radial') {
          drawOut(1);
          const maxR = Math.hypot(w, h);
          drawIn(1, () => {
            ctx.beginPath();
            ctx.moveTo(w / 2, h / 2);
            ctx.arc(w / 2, h / 2, maxR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
            ctx.closePath();
            ctx.clip();
          });
        } else if (tr === 'zoomin') {
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.scale(1 + p * 0.45, 1 + p * 0.45);
          ctx.translate(-w / 2, -h / 2);
          drawOut(1 - p);
          ctx.restore();
          drawIn(p);
        } else if (tr === 'squeezeh') {
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.scale(Math.max(0.02, 1 - p), 1);
          ctx.translate(-w / 2, -h / 2);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.scale(Math.max(0.02, p), 1);
          ctx.translate(-w / 2, -h / 2);
          drawIn(1);
          ctx.restore();
        } else if (tr === 'squeezev') {
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.scale(1, Math.max(0.02, 1 - p));
          ctx.translate(-w / 2, -h / 2);
          drawOut(1);
          ctx.restore();
          ctx.save();
          ctx.translate(w / 2, h / 2);
          ctx.scale(1, Math.max(0.02, p));
          ctx.translate(-w / 2, -h / 2);
          drawIn(1);
          ctx.restore();
        } else {
          // fade, dissolve, pixelize fallback
          drawOut(1 - p);
          drawIn(p);
        }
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

        if (active.length >= 2) {
          const outClip = active[0];
          const inClip = active[1];
          const outEnd = outClip.startSec + (outClip.trimEnd - outClip.trimStart) / outClip.speed;
          const overlap = Math.max(0.08, outEnd - inClip.startSec);
          const progress = Math.max(0, Math.min(1, (t - inClip.startSec) / overlap));
          renderTransitionPair(outClip, inClip, progress);
        } else if (active.length === 1) {
          const cur = active[0];
          const curIdx = trackClips.findIndex((c) => c.id === cur.id);
          const nxt = curIdx !== -1 && curIdx + 1 < trackClips.length ? trackClips[curIdx + 1] : null;
          const curDur = (cur.trimEnd - cur.trimStart) / cur.speed;
          const curEnd = cur.startSec + curDur;
          const nxtDur = nxt ? (nxt.trimEnd - nxt.trimStart) / nxt.speed : 0;

          if (
            nxt &&
            cur.transitionOut !== 'none' &&
            nxt.startSec <= curEnd + 0.12 &&
            nxt.startSec >= curEnd - 0.02
          ) {
            const tDur = Math.max(0.1, Math.min(cur.transitionDuration, curDur - 0.06, nxtDur - 0.06));
            const trStart = curEnd - tDur;
            if (t >= trStart && t <= curEnd) {
              const progress = Math.max(0, Math.min(1, (t - trStart) / tDur));
              // Advance incoming clip continuously during transition window to match FFmpeg xfade!
              const inLocalT = nxt.trimStart + Math.max(0, t - trStart) * nxt.speed;
              renderTransitionPair(cur, nxt, progress, inLocalT);
            } else {
              drawClipOnCanvas(cur);
            }
          } else {
            drawClipOnCanvas(cur);
          }
        }
      }

      // Sync audio clips volume, mute & position (supports both standalone audio & detached video audio)
      if (syncMedia) {
        audioClips.forEach((ac) => {
          const el = audioClipRefs.current[ac.id];
          if (!el) return;
          const dur = (ac.trimEnd - ac.trimStart) / ac.speed;
          const active = t >= ac.startSec && t <= ac.startSec + dur;
          if (active) {
            const localT = ac.trimStart + (t - ac.startSec) * ac.speed;
            const audible = isTrackAudible(ac.trackId) && !ac.muted;
            let fadeMult = 1;
            const localElapsed = t - ac.startSec;
            if (ac.fadeInSec > 0.05 && localElapsed < ac.fadeInSec) {
              fadeMult *= Math.max(0, Math.min(1, localElapsed / ac.fadeInSec));
            }
            if (ac.fadeOutSec > 0.05 && dur - localElapsed < ac.fadeOutSec) {
              fadeMult *= Math.max(0, Math.min(1, (dur - localElapsed) / ac.fadeOutSec));
            }
            syncElProps(el, ac.speed, audible, ac.volume * fadeMult);
            safeSyncCurrentTime(el, `a:${ac.id}`, localT);
          } else if (!el.muted) {
            el.muted = true;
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
      drawFrameAt(playheadRef.current, true);
    }
  }, [playhead, playing, drawFrameAt]);

  useEffect(() => {
    if (!playing) {
      Object.values(mediaRefs.current).forEach((m) => m?.pause());
      Object.values(audioClipRefs.current).forEach((a) => a?.pause());
      lastMasterClockRef.current = null;
      if (lastRafRef.current !== null) cancelAnimationFrame(lastRafRef.current);
      setPlayhead(playheadRef.current);
      return;
    }

    const startNow = performance.now();
    const startT = playheadRef.current;
    lastMasterClockRef.current = null;
    lastUiPlayheadSyncRef.current = startNow;
    lastFrameTimeRef.current = startNow;

    // Pre-align active elements once before playback starts so OS audio sink spin-up never triggers seeks
    clips.forEach((c) => {
      const el = mediaRefs.current[c.id];
      if (!el) return;
      const dur = (c.trimEnd - c.trimStart) / c.speed;
      const isActive = startT >= c.startSec - 0.02 && startT <= c.startSec + dur + 0.02;
      if (!isActive) return;
      const audible = startT >= c.startSec && isTrackAudible(c.trackId) && !c.muted;
      if (el.muted !== !audible) el.muted = !audible;
      const targetVol = audible ? Math.max(0, Math.min(1, c.volume)) : 0;
      if (Math.abs(el.volume - targetVol) > 0.005) el.volume = targetVol;
      if (Math.abs(el.playbackRate - c.speed) > 0.005) el.playbackRate = c.speed;
      const localT = Math.max(c.trimStart, Math.min(c.trimEnd, c.trimStart + Math.max(0, startT - c.startSec) * c.speed));
      if (el.readyState >= 1 && Math.abs(el.currentTime - localT) > 0.04) {
        try {
          el.currentTime = el.duration && Number.isFinite(el.duration) ? Math.min(el.duration, localT) : localT;
        } catch {
          // ignore
        }
      }
      lastSeekTimeRef.current[`v:${c.id}`] = startNow;
      if (el.paused) el.play().catch(() => undefined);
    });

    audioClips.forEach((ac) => {
      const el = audioClipRefs.current[ac.id];
      if (!el) return;
      const dur = (ac.trimEnd - ac.trimStart) / ac.speed;
      const isActive = startT >= ac.startSec - 0.02 && startT <= ac.startSec + dur + 0.02;
      if (!isActive) return;
      const audible = startT >= ac.startSec && isTrackAudible(ac.trackId) && !ac.muted;
      if (el.muted !== !audible) el.muted = !audible;
      const targetVol = audible ? Math.max(0, Math.min(1, ac.volume)) : 0;
      if (Math.abs(el.volume - targetVol) > 0.005) el.volume = targetVol;
      if (Math.abs(el.playbackRate - ac.speed) > 0.005) el.playbackRate = ac.speed;
      const localT = Math.max(ac.trimStart, Math.min(ac.trimEnd, ac.trimStart + Math.max(0, startT - ac.startSec) * ac.speed));
      if (el.readyState >= 1 && Math.abs(el.currentTime - localT) > 0.04) {
        try {
          el.currentTime = el.duration && Number.isFinite(el.duration) ? Math.min(el.duration, localT) : localT;
        } catch {
          // ignore
        }
      }
      lastSeekTimeRef.current[`a:${ac.id}`] = startNow;
      if (el.paused) el.play().catch(() => undefined);
    });

    const step = (now: number) => {
      if (!playingRef.current) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastFrameTimeRef.current) / 1000));
      lastFrameTimeRef.current = now;

      const prevT = playheadRef.current;
      const wallT = prevT + dt;

      // Locate primary active audible stream to lock timeline to hardware audio clock (eliminates drift & re-seeks)
      let masterCandidate: {key: string; mediaTime: number; timelineTime: number} | null = null;
      for (const ac of audioClips) {
        const dur = (ac.trimEnd - ac.trimStart) / ac.speed;
        if (prevT >= ac.startSec + 0.03 && prevT <= ac.startSec + dur - 0.05 && isTrackAudible(ac.trackId) && !ac.muted) {
          const el = audioClipRefs.current[ac.id];
          if (el && !el.paused && !el.seeking && el.readyState >= 2) {
            masterCandidate = {
              key: `a:${ac.id}`,
              mediaTime: el.currentTime,
              timelineTime: ac.startSec + (el.currentTime - ac.trimStart) / ac.speed,
            };
            break;
          }
        }
      }
      if (!masterCandidate) {
        for (const c of clips) {
          const dur = (c.trimEnd - c.trimStart) / c.speed;
          if (prevT >= c.startSec + 0.03 && prevT <= c.startSec + dur - 0.05 && isTrackAudible(c.trackId) && !c.muted) {
            const el = mediaRefs.current[c.id];
            if (el && !el.paused && !el.seeking && el.readyState >= 2) {
              masterCandidate = {
                key: `v:${c.id}`,
                mediaTime: el.currentTime,
                timelineTime: c.startSec + (el.currentTime - c.trimStart) / c.speed,
              };
              break;
            }
          }
        }
      }

      let nextT = wallT;
      if (masterCandidate) {
        const prevMaster = lastMasterClockRef.current;
        if (!prevMaster || prevMaster.key !== masterCandidate.key) {
          lastMasterClockRef.current = {
            key: masterCandidate.key,
            mediaTime: masterCandidate.mediaTime,
            lastAdvancePerf: now,
          };
        } else if (masterCandidate.mediaTime > prevMaster.mediaTime + 0.0005) {
          prevMaster.mediaTime = masterCandidate.mediaTime;
          prevMaster.lastAdvancePerf = now;
          if (
            masterCandidate.timelineTime >= prevT - 0.06 &&
            Math.abs(masterCandidate.timelineTime - wallT) < 0.45
          ) {
            nextT = Math.max(prevT, masterCandidate.timelineTime);
          }
        } else if (
          now - prevMaster.lastAdvancePerf < 400 &&
          wallT - masterCandidate.timelineTime > 0.06
        ) {
          // Wait briefly for OS audio sink startup so video & audio launch locked together
          nextT = prevT;
        }
      } else {
        lastMasterClockRef.current = null;
      }

      if (nextT >= totalDuration && totalDuration > 0) {
        playheadRef.current = 0;
        if (playheadLineElRef.current) {
          playheadLineElRef.current.style.left = '160px';
        }
        if (playheadTimeElRef.current) {
          playheadTimeElRef.current.textContent = `${formatTimecode(0)} / ${formatTimecode(totalDurationRef.current)}`;
        }
        setPlaying(false);
        setPlayhead(0);
        return;
      }

      playheadRef.current = nextT;

      // Active per-clip video elements (including incoming clips inside an adjacent transition window)
      const activeVideoIds = new Set<string>();
      const prewarmVideoIds = new Set<string>();
      const clipById = new Map<string, EditorClipSpec>();
      for (const track of videoTracksRenderOrder) {
        const tClips = clips
          .filter((c) => c.trackId === track.id)
          .slice()
          .sort((a, b) => a.startSec - b.startSec);
        for (let ci = 0; ci < tClips.length; ci++) {
          const c = tClips[ci];
          clipById.set(c.id, c);
          const dur = (c.trimEnd - c.trimStart) / c.speed;
          const end = c.startSec + dur;
          if (nextT >= c.startSec - 0.02 && nextT <= end + 0.02) {
            activeVideoIds.add(c.id);
          } else if (nextT >= c.startSec - 0.4 && nextT < c.startSec - 0.02) {
            prewarmVideoIds.add(c.id);
          }
          // Pre-roll incoming clip during outgoing transition so both streams play live
          const nxt = ci + 1 < tClips.length ? tClips[ci + 1] : null;
          if (nxt && c.transitionOut !== 'none' && nxt.startSec <= end + 0.12) {
            const nxtDur = (nxt.trimEnd - nxt.trimStart) / nxt.speed;
            const tDur = Math.max(0.1, Math.min(c.transitionDuration, dur - 0.06, nxtDur - 0.06));
            if (nextT >= end - tDur - 0.15 && nextT <= end + 0.05) {
              activeVideoIds.add(nxt.id);
            }
          }
        }
      }

      Object.entries(mediaRefs.current).forEach(([clipId, el]) => {
        if (!el) return;
        if (activeVideoIds.has(clipId)) {
          const clipSpec = clipById.get(clipId);
          if (clipSpec && el.paused) {
            const expectedLocal = Math.max(
              clipSpec.trimStart,
              Math.min(clipSpec.trimEnd, clipSpec.trimStart + Math.max(0, nextT - clipSpec.startSec) * clipSpec.speed),
            );
            const audible = nextT >= clipSpec.startSec && isTrackAudible(clipSpec.trackId) && !clipSpec.muted;
            if (el.muted !== !audible) el.muted = !audible;
            if (el.readyState >= 1 && Math.abs(el.currentTime - expectedLocal) > 0.08) {
              try {
                el.currentTime = el.duration && Number.isFinite(el.duration) ? Math.min(el.duration, expectedLocal) : expectedLocal;
              } catch {
                // ignore
              }
            }
            lastSeekTimeRef.current[`v:${clipId}`] = now;
            el.play().catch(() => undefined);
          } else if (clipSpec && nextT < clipSpec.startSec && !el.muted) {
            // Keep pre-roll clip silent until its timeline start
            el.muted = true;
          }
        } else {
          if (!el.paused) {
            el.pause();
            if (!el.muted) el.muted = true;
          }
          if (prewarmVideoIds.has(clipId)) {
            const clipSpec = clipById.get(clipId);
            const lastSeek = lastSeekTimeRef.current[`v:${clipId}`] ?? 0;
            if (
              clipSpec &&
              el.readyState >= 1 &&
              !el.seeking &&
              now - lastSeek > 500 &&
              Math.abs(el.currentTime - clipSpec.trimStart) > 0.08
            ) {
              try {
                el.currentTime = clipSpec.trimStart;
                lastSeekTimeRef.current[`v:${clipId}`] = now;
              } catch {
                // ignore
              }
            }
          }
        }
      });

      // Active individual audio clips (including detached audio from videos)
      const activeAudioMap = new Map<string, EditorAudioClipSpec>();
      audioClips.forEach((a) => {
        const end = a.startSec + (a.trimEnd - a.trimStart) / a.speed;
        if (nextT >= a.startSec - 0.02 && nextT <= end + 0.02) activeAudioMap.set(a.id, a);
      });

      Object.entries(audioClipRefs.current).forEach(([id, el]) => {
        if (!el) return;
        const aSpec = activeAudioMap.get(id);
        if (aSpec) {
          if (el.paused) {
            const expectedLocal = Math.max(
              aSpec.trimStart,
              Math.min(aSpec.trimEnd, aSpec.trimStart + Math.max(0, nextT - aSpec.startSec) * aSpec.speed),
            );
            const audible = nextT >= aSpec.startSec && isTrackAudible(aSpec.trackId) && !aSpec.muted;
            if (el.muted !== !audible) el.muted = !audible;
            if (el.readyState >= 1 && Math.abs(el.currentTime - expectedLocal) > 0.08) {
              try {
                el.currentTime = el.duration && Number.isFinite(el.duration) ? Math.min(el.duration, expectedLocal) : expectedLocal;
              } catch {
                // ignore
              }
            }
            lastSeekTimeRef.current[`a:${id}`] = now;
            el.play().catch(() => undefined);
          }
        } else if (!el.paused) {
          el.pause();
          if (!el.muted) el.muted = true;
        }
      });

      // Update playhead indicators directly via DOM at 60fps; throttle full React state sync to 4Hz
      if (playheadLineElRef.current) {
        playheadLineElRef.current.style.left = `${160 + nextT * pxPerSecRef.current}px`;
      }
      if (playheadTimeElRef.current) {
        playheadTimeElRef.current.textContent = `${formatTimecode(nextT)} / ${formatTimecode(totalDurationRef.current)}`;
      }
      if (now - lastUiPlayheadSyncRef.current >= 250) {
        lastUiPlayheadSyncRef.current = now;
        setPlayhead(nextT);
      }

      drawFrameAt(nextT, true);
      lastRafRef.current = requestAnimationFrame(step);
    };

    lastRafRef.current = requestAnimationFrame(step);
    return () => {
      if (lastRafRef.current !== null) cancelAnimationFrame(lastRafRef.current);
    };
  }, [playing, totalDuration, clips, audioClips, videoTracksRenderOrder, drawFrameAt, isTrackAudible]);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0.1, totalDuration), t));
      playheadRef.current = clamped;
      lastMasterClockRef.current = null;
      if (playheadLineElRef.current) {
        playheadLineElRef.current.style.left = `${160 + clamped * pxPerSecRef.current}px`;
      }
      if (playheadTimeElRef.current) {
        playheadTimeElRef.current.textContent = `${formatTimecode(clamped)} / ${formatTimecode(totalDurationRef.current)}`;
      }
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
      const dxPx = Math.abs(e.clientX - d.originX);
      if (dxPx > 3) {
        dragMovedRef.current = true;
        pendingSingleSelectRef.current = null;
      }
      if (dxPx > 2 && !dragUndoPushedRef.current) {
        pushUndo();
        dragUndoPushedRef.current = true;
      }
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

          if (d.groupMembers && d.groupMembers.length > 1) {
            const minOriginStart = Math.min(...d.groupMembers.map((m) => m.originStart));
            const rawLeaderStart = d.originStart + dxSec;
            const snappedLeaderStart = snapping ? snapTime(rawLeaderStart, clip.id) : rawLeaderStart;
            const delta = Math.max(-minOriginStart, snappedLeaderStart - d.originStart);
            const allSameTrack = d.groupMembers.every((m) => m.originTrackId === d.originTrackId);
            const vMap = new Map(d.groupMembers.filter((m) => m.kind === 'video').map((m) => [m.id, m]));
            const aMap = new Map(d.groupMembers.filter((m) => m.kind === 'audio').map((m) => [m.id, m]));
            setClips((prev) =>
              prev.map((c) => {
                const mem = vMap.get(c.id);
                if (!mem) return c;
                return {
                  ...c,
                  startSec: Number(Math.max(0, mem.originStart + delta).toFixed(2)),
                  trackId: allSameTrack ? targetTrackId : c.trackId,
                };
              }),
            );
            if (aMap.size > 0) {
              setAudioClips((prev) =>
                prev.map((a) => {
                  const mem = aMap.get(a.id);
                  if (!mem) return a;
                  return {
                    ...a,
                    startSec: Number(Math.max(0, mem.originStart + delta).toFixed(2)),
                  };
                }),
              );
            }
          } else {
            const newStart = snapTime(d.originStart + dxSec, clip.id);
            setClips((prev) =>
              prev.map((c) =>
                c.id === clip.id ? {...c, startSec: Number(newStart.toFixed(2)), trackId: targetTrackId} : c,
              ),
            );
          }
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

          if (d.groupMembers && d.groupMembers.length > 1) {
            const minOriginStart = Math.min(...d.groupMembers.map((m) => m.originStart));
            const rawLeaderStart = d.originStart + dxSec;
            const snappedLeaderStart = snapping ? snapTime(rawLeaderStart, aClip.id) : rawLeaderStart;
            const delta = Math.max(-minOriginStart, snappedLeaderStart - d.originStart);
            const allSameTrack = d.groupMembers.every((m) => m.originTrackId === d.originTrackId);
            const vMap = new Map(d.groupMembers.filter((m) => m.kind === 'video').map((m) => [m.id, m]));
            const aMap = new Map(d.groupMembers.filter((m) => m.kind === 'audio').map((m) => [m.id, m]));
            if (vMap.size > 0) {
              setClips((prev) =>
                prev.map((c) => {
                  const mem = vMap.get(c.id);
                  if (!mem) return c;
                  return {
                    ...c,
                    startSec: Number(Math.max(0, mem.originStart + delta).toFixed(2)),
                  };
                }),
              );
            }
            setAudioClips((prev) =>
              prev.map((a) => {
                const mem = aMap.get(a.id);
                if (!mem) return a;
                return {
                  ...a,
                  startSec: Number(Math.max(0, mem.originStart + delta).toFixed(2)),
                  trackId: allSameTrack ? targetTrackId : a.trackId,
                };
              }),
            );
          } else {
            const newStart = snapTime(d.originStart + dxSec, aClip.id);
            setAudioClips((prev) =>
              prev.map((c) =>
                c.id === aClip.id ? {...c, startSec: Number(newStart.toFixed(2)), trackId: targetTrackId} : c,
              ),
            );
          }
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
      if (pendingSingleSelectRef.current && !dragMovedRef.current) {
        const single = pendingSingleSelectRef.current;
        setSelectedItems([single]);
        selectionAnchorRef.current = single;
      }
      pendingSingleSelectRef.current = null;
      dragMovedRef.current = false;
      dragRef.current = null;
      dragUndoPushedRef.current = false;
      scrubbingRulerRef.current = false;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [pxPerSec, clips, audioClips, assets, videoTracksTimelineOrder, audioTracks, snapTime, seekTo, pushUndo, snapping]);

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

  const splitClipAt = useCallback(
    (kind: 'video' | 'audio', clipId: string, splitSec: number) => {
      if (kind === 'audio') {
        const aClip = audioClipsRef.current.find((c) => c.id === clipId);
        if (!aClip) return false;
        const end = aClip.startSec + (aClip.trimEnd - aClip.trimStart) / aClip.speed;
        if (splitSec <= aClip.startSec + 0.15 || splitSec >= end - 0.15) return false;
        pushUndo();
        const splitLocal = aClip.trimStart + (splitSec - aClip.startSec) * aClip.speed;
        const left: EditorAudioClipSpec = {...aClip, trimEnd: Number(splitLocal.toFixed(2))};
        const right: EditorAudioClipSpec = {
          ...aClip,
          id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          startSec: Number(splitSec.toFixed(2)),
          trimStart: Number(splitLocal.toFixed(2)),
        };
        setAudioClips((prev) => prev.flatMap((c) => (c.id === aClip.id ? [left, right] : [c])));
        setSelectedItems([{kind: 'audio', id: right.id}]);
        selectionAnchorRef.current = {kind: 'audio', id: right.id};
        return true;
      }

      const candidate = clipsRef.current.find((c) => c.id === clipId);
      if (!candidate) return false;
      const end = candidate.startSec + (candidate.trimEnd - candidate.trimStart) / candidate.speed;
      if (splitSec <= candidate.startSec + 0.15 || splitSec >= end - 0.15) return false;
      pushUndo();
      const splitLocal = candidate.trimStart + (splitSec - candidate.startSec) * candidate.speed;
      const left: EditorClipSpec = {...candidate, trimEnd: Number(splitLocal.toFixed(2)), transitionOut: 'none', animOut: 'none'};
      const right: EditorClipSpec = {
        ...candidate,
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        startSec: Number(splitSec.toFixed(2)),
        trimStart: Number(splitLocal.toFixed(2)),
        animIn: 'none',
      };
      setClips((prev) => prev.flatMap((c) => (c.id === candidate.id ? [left, right] : [c])));
      setSelectedItems([{kind: 'video', id: right.id}]);
      selectionAnchorRef.current = {kind: 'video', id: right.id};
      return true;
    },
    [pushUndo],
  );

  // Batch split: splits all specified clips (or all selected clips, or all clips crossing t if none selected)
  const splitClipsBatchAt = useCallback(
    (splitSec: number, targets?: SelectedClipRef[]) => {
      const targetList =
        targets && targets.length > 0
          ? targets
          : selectedItemsRef.current.length > 0
            ? selectedItemsRef.current
            : [
                ...clipsRef.current.map((c) => ({kind: 'video' as const, id: c.id})),
                ...audioClipsRef.current.map((a) => ({kind: 'audio' as const, id: a.id})),
              ];

      const vIds = new Set(targetList.filter((t) => t.kind === 'video').map((t) => t.id));
      const aIds = new Set(targetList.filter((t) => t.kind === 'audio').map((t) => t.id));

      const lockedTrackIds = new Set(tracksRef.current.filter((tr) => tr.locked).map((tr) => tr.id));

      const vToSplit = clipsRef.current.filter((c) => {
        if (!vIds.has(c.id) || lockedTrackIds.has(c.trackId)) return false;
        const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
        return splitSec > c.startSec + 0.15 && splitSec < end - 0.15;
      });
      const aToSplit = audioClipsRef.current.filter((a) => {
        if (!aIds.has(a.id) || lockedTrackIds.has(a.trackId)) return false;
        const end = a.startSec + (a.trimEnd - a.trimStart) / a.speed;
        return splitSec > a.startSec + 0.15 && splitSec < end - 0.15;
      });

      if (vToSplit.length === 0 && aToSplit.length === 0) return false;
      pushUndo();

      const nextSelected: SelectedClipRef[] = [];
      const vSplitIds = new Set(vToSplit.map((c) => c.id));
      const aSplitIds = new Set(aToSplit.map((a) => a.id));

      if (vSplitIds.size > 0) {
        setClips((prev) =>
          prev.flatMap((c) => {
            if (!vSplitIds.has(c.id)) return [c];
            const splitLocal = c.trimStart + (splitSec - c.startSec) * c.speed;
            const left: EditorClipSpec = {...c, trimEnd: Number(splitLocal.toFixed(2)), transitionOut: 'none', animOut: 'none'};
            const right: EditorClipSpec = {
              ...c,
              id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              startSec: Number(splitSec.toFixed(2)),
              trimStart: Number(splitLocal.toFixed(2)),
              animIn: 'none',
            };
            nextSelected.push({kind: 'video', id: right.id});
            return [left, right];
          }),
        );
      }
      if (aSplitIds.size > 0) {
        setAudioClips((prev) =>
          prev.flatMap((a) => {
            if (!aSplitIds.has(a.id)) return [a];
            const splitLocal = a.trimStart + (splitSec - a.startSec) * a.speed;
            const left: EditorAudioClipSpec = {...a, trimEnd: Number(splitLocal.toFixed(2))};
            const right: EditorAudioClipSpec = {
              ...a,
              id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              startSec: Number(splitSec.toFixed(2)),
              trimStart: Number(splitLocal.toFixed(2)),
            };
            nextSelected.push({kind: 'audio', id: right.id});
            return [left, right];
          }),
        );
      }

      if (nextSelected.length > 0) {
        setSelectedItems(nextSelected);
        selectionAnchorRef.current = nextSelected[nextSelected.length - 1];
      }
      return true;
    },
    [pushUndo],
  );

  const splitAtPlayhead = useCallback(() => {
    splitClipsBatchAt(playheadRef.current);
  }, [splitClipsBatchAt]);

  const trimClipToPlayhead = useCallback(
    (kind: 'video' | 'audio', clipId: string, side: 'left' | 'right') => {
      const t = playheadRef.current;
      if (kind === 'video') {
        const clip = clipsRef.current.find((c) => c.id === clipId);
        if (!clip) return;
        const end = clip.startSec + (clip.trimEnd - clip.trimStart) / clip.speed;
        if (t <= clip.startSec + 0.15 || t >= end - 0.15) return;
        pushUndo();
        const localAtT = clip.trimStart + (t - clip.startSec) * clip.speed;
        setClips((prev) =>
          prev.map((c) =>
            c.id === clip.id
              ? side === 'left'
                ? {...c, startSec: Number(t.toFixed(2)), trimStart: Number(localAtT.toFixed(2))}
                : {...c, trimEnd: Number(localAtT.toFixed(2))}
              : c,
          ),
        );
      } else {
        const aClip = audioClipsRef.current.find((a) => a.id === clipId);
        if (!aClip) return;
        const end = aClip.startSec + (aClip.trimEnd - aClip.trimStart) / aClip.speed;
        if (t <= aClip.startSec + 0.15 || t >= end - 0.15) return;
        pushUndo();
        const localAtT = aClip.trimStart + (t - aClip.startSec) * aClip.speed;
        setAudioClips((prev) =>
          prev.map((a) =>
            a.id === aClip.id
              ? side === 'left'
                ? {...a, startSec: Number(t.toFixed(2)), trimStart: Number(localAtT.toFixed(2))}
                : {...a, trimEnd: Number(localAtT.toFixed(2))}
              : a,
          ),
        );
      }
    },
    [pushUndo],
  );

  const detachAudioFromClips = useCallback(
    (clipIds: string[]) => {
      const targetClips = clipsRef.current.filter((c) => clipIds.includes(c.id));
      if (targetClips.length === 0) return;
      const availableAudioTracks = tracksRef.current.filter((t) => t.kind === 'audio' && !t.locked);
      if (availableAudioTracks.length === 0) return;

      pushUndo();
      const createdAudio: EditorAudioClipSpec[] = [];
      const currentAudios = [...audioClipsRef.current];

      for (const clip of targetClips) {
        const clipDur = Math.max(0.2, (clip.trimEnd - clip.trimStart) / clip.speed);
        const clipEnd = clip.startSec + clipDur;
        const preferredTrack =
          availableAudioTracks.find((tr) => {
            const onTrack = currentAudios.filter((a) => a.trackId === tr.id);
            return !onTrack.some((a) => {
              const aEnd = a.startSec + (a.trimEnd - a.trimStart) / a.speed;
              return a.startSec < clipEnd - 0.05 && aEnd > clip.startSec + 0.05;
            });
          }) ||
          availableAudioTracks.find((tr) => tr.id === activeAudioTrackId) ||
          availableAudioTracks[0];

        const baseName = clip.label.replace(/\.[^/.]+$/, '');
        const spec: EditorAudioClipSpec = {
          id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          trackId: preferredTrack.id,
          fileIndex: clip.fileIndex,
          label: `${baseName} (Audio)`,
          startSec: clip.startSec,
          trimStart: clip.trimStart,
          trimEnd: clip.trimEnd,
          speed: clip.speed,
          volume: clip.volume > 0 ? clip.volume : 1,
          muted: false,
          fadeInSec: 0,
          fadeOutSec: 0,
        };
        createdAudio.push(spec);
        currentAudios.push(spec);
      }

      const idSet = new Set(clipIds);
      setClips((prev) => prev.map((c) => (idSet.has(c.id) ? {...c, muted: true} : c)));
      setAudioClips((prev) => [...prev, ...createdAudio]);
      if (createdAudio.length === 1) {
        setSelectedItems([{kind: 'audio', id: createdAudio[0].id}]);
        selectionAnchorRef.current = {kind: 'audio', id: createdAudio[0].id};
      } else if (createdAudio.length > 1) {
        const refs = createdAudio.map((a) => ({kind: 'audio' as const, id: a.id}));
        setSelectedItems(refs);
        selectionAnchorRef.current = refs[refs.length - 1];
      }
      setInspectorTab('clips');
    },
    [activeAudioTrackId, pushUndo],
  );

  const duplicateSelection = useCallback(
    (targets?: SelectedClipRef[]) => {
      const list = targets && targets.length > 0 ? targets : selectedItemsRef.current;
      if (list.length === 0) return;
      const vIds = new Set(list.filter((i) => i.kind === 'video').map((i) => i.id));
      const aIds = new Set(list.filter((i) => i.kind === 'audio').map((i) => i.id));
      const selV = clipsRef.current.filter((c) => vIds.has(c.id));
      const selA = audioClipsRef.current.filter((a) => aIds.has(a.id));
      if (selV.length === 0 && selA.length === 0) return;

      pushUndo();
      let minStart = Infinity;
      let maxEnd = 0;
      selV.forEach((c) => {
        minStart = Math.min(minStart, c.startSec);
        maxEnd = Math.max(maxEnd, c.startSec + (c.trimEnd - c.trimStart) / c.speed);
      });
      selA.forEach((a) => {
        minStart = Math.min(minStart, a.startSec);
        maxEnd = Math.max(maxEnd, a.startSec + (a.trimEnd - a.trimStart) / a.speed);
      });
      const shift = Math.max(0.2, maxEnd - minStart);

      const newV: EditorClipSpec[] = selV.map((c) => ({
        ...c,
        id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        startSec: Number((c.startSec + shift).toFixed(2)),
      }));
      const newA: EditorAudioClipSpec[] = selA.map((a) => ({
        ...a,
        id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        startSec: Number((a.startSec + shift).toFixed(2)),
      }));

      if (newV.length > 0) setClips((prev) => [...prev, ...newV]);
      if (newA.length > 0) setAudioClips((prev) => [...prev, ...newA]);

      const nextSel: SelectedClipRef[] = [
        ...newV.map((c) => ({kind: 'video' as const, id: c.id})),
        ...newA.map((a) => ({kind: 'audio' as const, id: a.id})),
      ];
      setSelectedItems(nextSel);
      if (nextSel.length > 0) selectionAnchorRef.current = nextSel[nextSel.length - 1];
    },
    [pushUndo],
  );

  const closeGapLeft = useCallback(
    (kind: 'video' | 'audio', id: string) => {
      pushUndo();
      if (kind === 'video') {
        const target = clipsRef.current.find((c) => c.id === id);
        if (!target) return;
        const prevClips = clipsRef.current
          .filter((c) => c.trackId === target.trackId && c.id !== target.id && c.startSec <= target.startSec)
          .sort((a, b) => a.startSec - b.startSec);
        const prev = prevClips[prevClips.length - 1];
        const newStart = prev ? prev.startSec + (prev.trimEnd - prev.trimStart) / prev.speed : 0;
        setClips((all) =>
          all.map((c) => (c.id === id ? {...c, startSec: Number(Math.max(0, newStart).toFixed(2))} : c)),
        );
      } else {
        const target = audioClipsRef.current.find((c) => c.id === id);
        if (!target) return;
        const prevClips = audioClipsRef.current
          .filter((c) => c.trackId === target.trackId && c.id !== target.id && c.startSec <= target.startSec)
          .sort((a, b) => a.startSec - b.startSec);
        const prev = prevClips[prevClips.length - 1];
        const newStart = prev ? prev.startSec + (prev.trimEnd - prev.trimStart) / prev.speed : 0;
        setAudioClips((all) =>
          all.map((c) => (c.id === id ? {...c, startSec: Number(Math.max(0, newStart).toFixed(2))} : c)),
        );
      }
    },
    [pushUndo],
  );

  const closeGapsInSelection = useCallback(() => {
    const list = selectedItemsRef.current;
    if (list.length < 2) return;
    pushUndo();
    const vIds = new Set(list.filter((i) => i.kind === 'video').map((i) => i.id));
    const aIds = new Set(list.filter((i) => i.kind === 'audio').map((i) => i.id));

    if (vIds.size > 0) {
      setClips((prev) => {
        const next = prev.map((c) => ({...c}));
        const trackIds = Array.from(new Set(next.filter((c) => vIds.has(c.id)).map((c) => c.trackId)));
        for (const tid of trackIds) {
          const selOnTrack = next
            .filter((c) => c.trackId === tid && vIds.has(c.id))
            .sort((a, b) => a.startSec - b.startSec);
          if (selOnTrack.length < 2) continue;
          let cursor = selOnTrack[0].startSec;
          for (const c of selOnTrack) {
            c.startSec = Number(cursor.toFixed(2));
            cursor += Math.max(0.2, (c.trimEnd - c.trimStart) / c.speed);
          }
        }
        return next;
      });
    }
    if (aIds.size > 0) {
      setAudioClips((prev) => {
        const next = prev.map((a) => ({...a}));
        const trackIds = Array.from(new Set(next.filter((a) => aIds.has(a.id)).map((a) => a.trackId)));
        for (const tid of trackIds) {
          const selOnTrack = next
            .filter((a) => a.trackId === tid && aIds.has(a.id))
            .sort((a, b) => a.startSec - b.startSec);
          if (selOnTrack.length < 2) continue;
          let cursor = selOnTrack[0].startSec;
          for (const a of selOnTrack) {
            a.startSec = Number(cursor.toFixed(2));
            cursor += Math.max(0.2, (a.trimEnd - a.trimStart) / a.speed);
          }
        }
        return next;
      });
    }
  }, [pushUndo]);

  const closeAllGapsOnActiveTrack = useCallback(() => {
    pushUndo();
    setClips((prev) => {
      const targetClips = prev
        .filter((c) => c.trackId === activeVideoTrackId)
        .slice()
        .sort((a, b) => a.startSec - b.startSec);
      let cursor = 0;
      const updatedMap = new Map<string, number>();
      for (const c of targetClips) {
        updatedMap.set(c.id, Number(cursor.toFixed(2)));
        cursor += Math.max(0.2, (c.trimEnd - c.trimStart) / c.speed);
      }
      return prev.map((c) => (updatedMap.has(c.id) ? {...c, startSec: updatedMap.get(c.id)!} : c));
    });
  }, [activeVideoTrackId, pushUndo]);

  const applySoftFadesAll = useCallback(() => {
    pushUndo();
    const selVIds = new Set(
      selectedItemsRef.current.filter((i) => i.kind === 'video').map((i) => i.id),
    );
    setClips((prev) =>
      prev.map((c) => {
        const match = selVIds.size > 0 ? selVIds.has(c.id) : c.trackId === activeVideoTrackId;
        return match ? {...c, transitionOut: 'fade', transitionDuration: 0.5} : c;
      }),
    );
  }, [activeVideoTrackId, pushUndo]);

  const rippleDeleteClips = useCallback(
    (targets?: SelectedClipRef[]) => {
      const list = targets && targets.length > 0 ? targets : selectedItemsRef.current;
      if (list.length === 0) return;
      const vIds = new Set(list.filter((i) => i.kind === 'video').map((i) => i.id));
      const aIds = new Set(list.filter((i) => i.kind === 'audio').map((i) => i.id));
      pushUndo();

      if (vIds.size > 0) {
        setClips((prev) => {
          const removedByTrack = new Map<string, Array<{start: number; dur: number}>>();
          prev.forEach((c) => {
            if (!vIds.has(c.id)) return;
            const dur = Math.max(0.2, (c.trimEnd - c.trimStart) / c.speed);
            const arr = removedByTrack.get(c.trackId) || [];
            arr.push({start: c.startSec, dur});
            removedByTrack.set(c.trackId, arr);
          });
          return prev
            .filter((c) => !vIds.has(c.id))
            .map((c) => {
              const removals = removedByTrack.get(c.trackId);
              if (!removals) return c;
              const shiftLeft = removals
                .filter((r) => r.start < c.startSec)
                .reduce((sum, r) => sum + r.dur, 0);
              return shiftLeft > 0
                ? {...c, startSec: Number(Math.max(0, c.startSec - shiftLeft).toFixed(2))}
                : c;
            });
        });
      }

      if (aIds.size > 0) {
        setAudioClips((prev) => {
          const removedByTrack = new Map<string, Array<{start: number; dur: number}>>();
          prev.forEach((a) => {
            if (!aIds.has(a.id)) return;
            const dur = Math.max(0.2, (a.trimEnd - a.trimStart) / a.speed);
            const arr = removedByTrack.get(a.trackId) || [];
            arr.push({start: a.startSec, dur});
            removedByTrack.set(a.trackId, arr);
          });
          return prev
            .filter((a) => !aIds.has(a.id))
            .map((a) => {
              const removals = removedByTrack.get(a.trackId);
              if (!removals) return a;
              const shiftLeft = removals
                .filter((r) => r.start < a.startSec)
                .reduce((sum, r) => sum + r.dur, 0);
              return shiftLeft > 0
                ? {...a, startSec: Number(Math.max(0, a.startSec - shiftLeft).toFixed(2))}
                : a;
            });
        });
      }

      setSelectedItems([]);
      selectionAnchorRef.current = null;
    },
    [pushUndo],
  );

  const selectAllOnTrack = useCallback((kind: 'video' | 'audio', trackId: string) => {
    if (kind === 'video') {
      const found = clipsRef.current
        .filter((c) => c.trackId === trackId)
        .sort((a, b) => a.startSec - b.startSec)
        .map((c) => ({kind: 'video' as const, id: c.id}));
      setSelectedItems(found);
      if (found.length > 0) selectionAnchorRef.current = found[0];
    } else {
      const found = audioClipsRef.current
        .filter((a) => a.trackId === trackId)
        .sort((a, b) => a.startSec - b.startSec)
        .map((a) => ({kind: 'audio' as const, id: a.id}));
      setSelectedItems(found);
      if (found.length > 0) selectionAnchorRef.current = found[0];
    }
    setInspectorTab('clips');
  }, []);

  const handleClipSelectionPointerDown = useCallback(
    (
      e: React.PointerEvent,
      kind: 'video' | 'audio',
      clipId: string,
      track: EditorTrackSpec,
      clickTimeSec: number,
    ) => {
      e.stopPropagation();
      setContextMenu(null);
      setInspectorTab('clips');

      // Razor mode: slice immediately on left-click
      if (toolMode === 'razor' && e.button === 0 && !track.locked) {
        splitClipAt(kind, clipId, clickTimeSec);
        return;
      }

      const key = `${kind}:${clipId}`;
      const currentlySelected = selectedItemsRef.current.some(
        (i) => `${i.kind}:${i.id}` === key,
      );

      if (e.shiftKey) {
        const anchor = selectionAnchorRef.current || selectedItemsRef.current[0];
        if (anchor && anchor.kind === kind) {
          const anchorClip =
            kind === 'video'
              ? clipsRef.current.find((c) => c.id === anchor.id)
              : audioClipsRef.current.find((a) => a.id === anchor.id);
          if (anchorClip && anchorClip.trackId === track.id) {
            const trackList = (
              kind === 'video'
                ? clipsRef.current.filter((c) => c.trackId === track.id)
                : audioClipsRef.current.filter((a) => a.trackId === track.id)
            )
              .slice()
              .sort((a, b) => a.startSec - b.startSec);
            const idxA = trackList.findIndex((c) => c.id === anchor.id);
            const idxB = trackList.findIndex((c) => c.id === clipId);
            if (idxA !== -1 && idxB !== -1) {
              const [lo, hi] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
              const rangeItems = trackList
                .slice(lo, hi + 1)
                .map((c) => ({kind, id: c.id}));
              // Preserve items selected on OTHER tracks (e.g., Video + Audio group!)
              const otherTracks = selectedItemsRef.current.filter((i) => {
                if (i.kind !== kind) return true;
                const found =
                  kind === 'video'
                    ? clipsRef.current.find((c) => c.id === i.id)
                    : audioClipsRef.current.find((a) => a.id === i.id);
                return found ? found.trackId !== track.id : false;
              });
              const merged = [...otherTracks];
              rangeItems.forEach((ri) => {
                if (!merged.some((m) => m.kind === ri.kind && m.id === ri.id)) merged.push(ri);
              });
              setSelectedItems(merged);
              return;
            }
          }
        }
        // Cross-track Shift+Click: toggle/add clicked clip to selection
        const next = currentlySelected
          ? selectedItemsRef.current.filter((i) => `${i.kind}:${i.id}` !== key)
          : [...selectedItemsRef.current, {kind, id: clipId}];
        setSelectedItems(next);
        selectionAnchorRef.current = {kind, id: clipId};
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        const next = currentlySelected
          ? selectedItemsRef.current.filter((i) => `${i.kind}:${i.id}` !== key)
          : [...selectedItemsRef.current, {kind, id: clipId}];
        setSelectedItems(next);
        selectionAnchorRef.current = {kind, id: clipId};
        return;
      }

      let activeSelection = selectedItemsRef.current;
      if (currentlySelected && activeSelection.length > 1) {
        // Keep group intact for dragging; if user didn't drag, pointerUp narrows to single clip
        pendingSingleSelectRef.current = {kind, id: clipId};
      } else {
        activeSelection = [{kind, id: clipId}];
        setSelectedItems(activeSelection);
        selectionAnchorRef.current = {kind, id: clipId};
        pendingSingleSelectRef.current = null;
      }

      if (e.button !== 0 || track.locked) return;

      const lockedSet = new Set(tracksRef.current.filter((t) => t.locked).map((t) => t.id));
      const groupMembers: GroupMoveMember[] = [];
      if (activeSelection.length > 1) {
        activeSelection.forEach((sel) => {
          if (sel.kind === 'video') {
            const vc = clipsRef.current.find((c) => c.id === sel.id);
            if (vc && !lockedSet.has(vc.trackId)) {
              groupMembers.push({kind: 'video', id: vc.id, originStart: vc.startSec, originTrackId: vc.trackId});
            }
          } else {
            const ac = audioClipsRef.current.find((a) => a.id === sel.id);
            if (ac && !lockedSet.has(ac.trackId)) {
              groupMembers.push({kind: 'audio', id: ac.id, originStart: ac.startSec, originTrackId: ac.trackId});
            }
          }
        });
      }

      dragMovedRef.current = false;
      if (kind === 'video') {
        const clip = clipsRef.current.find((c) => c.id === clipId);
        if (!clip) return;
        dragRef.current = {
          kind: 'video-clip',
          id: clip.id,
          mode: 'move',
          originX: e.clientX,
          originStart: clip.startSec,
          originTrimStart: clip.trimStart,
          originTrimEnd: clip.trimEnd,
          originTrackId: clip.trackId,
          groupMembers: groupMembers.length > 1 ? groupMembers : undefined,
        };
      } else {
        const aClip = audioClipsRef.current.find((a) => a.id === clipId);
        if (!aClip) return;
        dragRef.current = {
          kind: 'audio-clip',
          id: aClip.id,
          mode: 'move',
          originX: e.clientX,
          originStart: aClip.startSec,
          originTrimStart: aClip.trimStart,
          originTrimEnd: aClip.trimEnd,
          originTrackId: aClip.trackId,
          groupMembers: groupMembers.length > 1 ? groupMembers : undefined,
        };
      }
    },
    [toolMode, splitClipAt],
  );

  const deleteSelectedThing = useCallback(
    (ripple = false) => {
      if (selectedItemsRef.current.length > 0) {
        if (ripple) {
          rippleDeleteClips(selectedItemsRef.current);
          return;
        }
        const vIds = new Set(
          selectedItemsRef.current.filter((i) => i.kind === 'video').map((i) => i.id),
        );
        const aIds = new Set(
          selectedItemsRef.current.filter((i) => i.kind === 'audio').map((i) => i.id),
        );
        pushUndo();
        if (vIds.size > 0) setClips((prev) => prev.filter((c) => !vIds.has(c.id)));
        if (aIds.size > 0) setAudioClips((prev) => prev.filter((a) => !aIds.has(a.id)));
        setSelectedItems([]);
        selectionAnchorRef.current = null;
        return;
      }
      if (selectedSubId) {
        pushUndo();
        setSubtitles((prev) => prev.filter((s) => s.id !== selectedSubId));
        setSelectedSubId(null);
        return;
      }
      if (selectedPopupId) {
        pushUndo();
        setPopups((prev) => prev.filter((p) => p.id !== selectedPopupId));
        setSelectedPopupId(null);
      }
    },
    [selectedSubId, selectedPopupId, pushUndo, rippleDeleteClips],
  );

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  // Beginner-friendly & NLE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (clipsRef.current.length > 0 || audioClipsRef.current.length > 0) {
          e.preventDefault();
          const all: SelectedClipRef[] = [
            ...clipsRef.current.map((c) => ({kind: 'video' as const, id: c.id})),
            ...audioClipsRef.current.map((a) => ({kind: 'audio' as const, id: a.id})),
          ];
          setSelectedItems(all);
        }
        return;
      }
      if (e.key === 'Escape') {
        setContextMenu(null);
        setToolMode('select');
        return;
      }
      if (e.code === 'Space') {
        if (clipsRef.current.length > 0 || audioClipsRef.current.length > 0) {
          e.preventDefault();
          setPlaying((p) => !p);
        }
        return;
      }
      if (e.key.toLowerCase() === 'v' && !e.ctrlKey && !e.metaKey) {
        setToolMode('select');
        return;
      }
      if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey) {
        setToolMode((m) => (m === 'razor' ? 'select' : 'razor'));
        return;
      }
      if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) {
        if (clipsRef.current.length > 0 || audioClipsRef.current.length > 0) {
          e.preventDefault();
          splitAtPlayhead();
        }
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPlaying(false);
        seekTo(playheadRef.current - (e.shiftKey ? 1 : 0.1));
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        seekTo(playheadRef.current + (e.shiftKey ? 1 : 0.1));
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        setPlaying(false);
        seekTo(0);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedItemsRef.current.length > 0 || selectedSubId || selectedPopupId) {
          e.preventDefault();
          deleteSelectedThing(e.shiftKey);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, splitAtPlayhead, deleteSelectedThing, seekTo, selectedSubId, selectedPopupId]);

  const singleSelected = selectedItems.length === 1 ? selectedItems[0] : null;
  const selectedVideoClip =
    singleSelected?.kind === 'video' ? clips.find((c) => c.id === singleSelected.id) || null : null;
  const selectedAudioClip =
    singleSelected?.kind === 'audio' ? audioClips.find((c) => c.id === singleSelected.id) || null : null;
  const selectedMultiClips = useMemo(() => {
    if (selectedItems.length < 2) return null;
    const vIds = new Set(selectedItems.filter((i) => i.kind === 'video').map((i) => i.id));
    const aIds = new Set(selectedItems.filter((i) => i.kind === 'audio').map((i) => i.id));
    return {
      videos: clips.filter((c) => vIds.has(c.id)),
      audios: audioClips.filter((a) => aIds.has(a.id)),
    };
  }, [selectedItems, clips, audioClips]);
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

  // Compute active selected (or topmost) clip visible at playhead for interactive preview overlay
  const activePreviewClipBox = useMemo(() => {
    const {w, h} = getPreviewDimensions(aspectRatio);
    const visibleAtPlayhead: EditorClipSpec[] = [];
    // Bottom-to-top render order -> iterate reverse for topmost first
    for (let ti = videoTracksRenderOrder.length - 1; ti >= 0; ti--) {
      const track = videoTracksRenderOrder[ti];
      if (!track.visible) continue;
      const trackClips = clips
        .filter((c) => c.trackId === track.id)
        .filter((c) => {
          const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
          return playhead >= c.startSec - 0.01 && playhead <= end + 0.01;
        })
        .sort((a, b) => b.startSec - a.startSec);
      visibleAtPlayhead.push(...trackClips);
    }

    const targetClip =
      (selectedVideoClip && visibleAtPlayhead.find((c) => c.id === selectedVideoClip.id)) ||
      visibleAtPlayhead.find((c) => selectedKeySet.has(`video:${c.id}`)) ||
      null;

    if (!targetClip) return null;
    const video = mediaRefs.current[targetClip.id];
    const asset = assets[targetClip.fileIndex];
    const vw = (video instanceof HTMLVideoElement && video.videoWidth) || asset?.width || w;
    const vh = (video instanceof HTMLVideoElement && video.videoHeight) || asset?.height || h;
    const geom = getClipFrameGeometry(targetClip, vw, vh, w, h, fitMode);
    return {
      clip: targetClip,
      leftPct: ((geom.cx - geom.fw / 2) / w) * 100,
      topPct: ((geom.cy - geom.fh / 2) / h) * 100,
      widthPct: (geom.fw / w) * 100,
      heightPct: (geom.fh / h) * 100,
      cxPct: (geom.cx / w) * 100,
      cyPct: (geom.cy / h) * 100,
    };
  }, [aspectRatio, videoTracksRenderOrder, clips, playhead, selectedVideoClip, selectedKeySet, assets, fitMode]);

  // Preview pointer drag & scale listeners
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = previewDragRef.current;
      const stage = previewStageRef.current;
      if (!drag || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (drag.kind === 'clip-move') {
        const dxPct = ((e.clientX - drag.startClientX) / rect.width) * 100;
        const dyPct = ((e.clientY - drag.startClientY) / rect.height) * 100;
        let nextX = Math.max(-80, Math.min(180, drag.startXPct + dxPct));
        let nextY = Math.max(-80, Math.min(180, drag.startYPct + dyPct));
        let snapX = false;
        let snapY = false;
        if (!e.shiftKey) {
          if (Math.abs(nextX - 50) < 2.2) {
            nextX = 50;
            snapX = true;
          }
          if (Math.abs(nextY - 50) < 2.2) {
            nextY = 50;
            snapY = true;
          }
        }
        setPreviewSnapGuides({x: snapX, y: snapY});
        setClips((prev) =>
          prev.map((c) =>
            c.id === drag.clipId
              ? {...c, xPct: Number(nextX.toFixed(1)), yPct: Number(nextY.toFixed(1))}
              : c,
          ),
        );
      } else if (drag.kind === 'clip-scale') {
        const curDist = Math.hypot(e.clientX - drag.cxPx, e.clientY - drag.cyPx);
        const ratio = curDist / Math.max(12, drag.startDist);
        let nextScale = Math.round(Math.max(10, Math.min(300, drag.startScalePct * ratio)));
        if (!e.shiftKey && Math.abs(nextScale - 100) <= 3) {
          nextScale = 100;
        }
        setClips((prev) =>
          prev.map((c) => (c.id === drag.clipId ? {...c, scalePct: nextScale} : c)),
        );
      } else if (drag.kind === 'popup-move') {
        const dxPct = ((e.clientX - drag.startClientX) / rect.width) * 100;
        const dyPct = ((e.clientY - drag.startClientY) / rect.height) * 100;
        let nextX = Math.max(5, Math.min(95, drag.startXPct + dxPct));
        let nextY = Math.max(5, Math.min(95, drag.startYPct + dyPct));
        if (!e.shiftKey && Math.abs(nextX - 50) < 2) nextX = 50;
        if (!e.shiftKey && Math.abs(nextY - 50) < 2) nextY = 50;
        setPreviewSnapGuides({x: nextX === 50, y: nextY === 50});
        setPopups((prev) =>
          prev.map((p) =>
            p.id === drag.popupId
              ? {...p, xPct: Math.round(nextX), yPct: Math.round(nextY)}
              : p,
          ),
        );
      }
    };

    const onPointerUp = () => {
      if (previewDragRef.current) {
        previewDragRef.current = null;
        setPreviewSnapGuides({x: false, y: false});
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const handlePreviewStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !previewStageRef.current) return;
    const rect = previewStageRef.current.getBoundingClientRect();
    const clickXPct = ((e.clientX - rect.left) / rect.width) * 100;
    const clickYPct = ((e.clientY - rect.top) / rect.height) * 100;

    // 1. If in Popups tab with an active popup at playhead (or clicked near selectedPopup), allow dragging popup
    if (inspectorTab === 'popups' && selectedPopup) {
      setPlaying(false);
      pushUndo();
      setPopups((prev) =>
        prev.map((p) =>
          p.id === selectedPopup.id
            ? {...p, xPct: Math.round(Math.max(5, Math.min(95, clickXPct))), yPct: Math.round(Math.max(5, Math.min(95, clickYPct)))}
            : p,
        ),
      );
      previewDragRef.current = {
        kind: 'popup-move',
        popupId: selectedPopup.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startXPct: Math.round(Math.max(5, Math.min(95, clickXPct))),
        startYPct: Math.round(Math.max(5, Math.min(95, clickYPct))),
      };
      return;
    }

    // 2. Hit-test visible video clips at playhead (topmost track first)
    const {w, h} = getPreviewDimensions(aspectRatio);
    const px = (clickXPct / 100) * w;
    const py = (clickYPct / 100) * h;

    let hitClip: EditorClipSpec | null = null;
    for (let ti = videoTracksRenderOrder.length - 1; ti >= 0 && !hitClip; ti--) {
      const track = videoTracksRenderOrder[ti];
      if (!track.visible) continue;
      const active = clips
        .filter((c) => c.trackId === track.id)
        .filter((c) => {
          const end = c.startSec + (c.trimEnd - c.trimStart) / c.speed;
          return playhead >= c.startSec - 0.01 && playhead <= end + 0.01;
        })
        .sort((a, b) => b.startSec - a.startSec);

      for (const c of active) {
        const video = mediaRefs.current[c.id];
        const asset = assets[c.fileIndex];
        const vw = (video instanceof HTMLVideoElement && video.videoWidth) || asset?.width || w;
        const vh = (video instanceof HTMLVideoElement && video.videoHeight) || asset?.height || h;
        const geom = getClipFrameGeometry(c, vw, vh, w, h, fitMode);
        if (
          px >= geom.cx - geom.fw / 2 &&
          px <= geom.cx + geom.fw / 2 &&
          py >= geom.cy - geom.fh / 2 &&
          py <= geom.cy + geom.fh / 2
        ) {
          hitClip = c;
          break;
        }
      }
    }

    const target = hitClip || selectedVideoClip;
    if (!target) return;

    const targetTrack = tracks.find((tr) => tr.id === target.trackId);
    setPlaying(false);
    setSelectedItems([{kind: 'video', id: target.id}]);
    selectionAnchorRef.current = {kind: 'video', id: target.id};
    if (inspectorTab !== 'effects') setInspectorTab('clips');
    if (targetTrack?.locked) return;

    pushUndo();
    previewDragRef.current = {
      kind: 'clip-move',
      clipId: target.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startXPct: target.xPct,
      startYPct: target.yPct,
    };
  };

  const handleScaleHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>, clip: EditorClipSpec) => {
    e.stopPropagation();
    if (e.button !== 0 || !previewStageRef.current) return;
    const track = tracks.find((t) => t.id === clip.trackId);
    if (track?.locked) return;
    const rect = previewStageRef.current.getBoundingClientRect();
    const cxPx = rect.left + (clip.xPct / 100) * rect.width;
    const cyPx = rect.top + (clip.yPct / 100) * rect.height;
    const startDist = Math.hypot(e.clientX - cxPx, e.clientY - cyPx);
    setPlaying(false);
    pushUndo();
    previewDragRef.current = {
      kind: 'clip-scale',
      clipId: clip.id,
      cxPx,
      cyPx,
      startDist: Math.max(16, startDist),
      startScalePct: clip.scalePct,
    };
  };

  const resetClipTransform = (clipId: string) => {
    pushUndo();
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? {...c, scalePct: 100, xPct: 50, yPct: 50, rotationDeg: 0} : c,
      ),
    );
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
    if (activeJobIdRef.current) {
      void commandAdapter.cancelRenderJob(activeJobIdRef.current);
    }
  };

  const handleExportMp4 = async () => {
    if (assets.length === 0 || (clips.length === 0 && audioClips.length === 0)) return;
    const ac = new AbortController();
    exportAbortRef.current = ac;
    activeJobIdRef.current = undefined;
    setPlaying(false);
    setExporting(true);
    setExportProgress({phase: 'uploading', pct: 0, label: 'Starte MP4-Export…'});
    setExportStatus(null);
    try {
      const res = await commandAdapter.renderVideoProject(
        assets.map((a) => a.file),
        {
          aspectRatio,
          fitMode,
          qualityTier,
          fps,
          codec,
          gpuPreference,
          filter,
          tracks,
          clips,
          audioClips,
          subtitles,
          popups,
        },
        (p) => {
          if (p.jobId) activeJobIdRef.current = p.jobId;
          setExportProgress(p);
        },
        ac.signal,
      );
      triggerResultDownload(res);
      const encTag = res.encoderUsed ? ` · ${res.encoderUsed}` : '';
      setExportStatus({
        ok: true,
        msg: `Exportiert: ${res.filename} (${formatBytes(res.outputSizeBytes)}${encTag})`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setExportStatus({ok: false, msg: 'MP4-Export abgebrochen.'});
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

  const rulerTicks = useMemo(() => {
    const step = pxPerSec >= 90 ? 1 : pxPerSec >= 40 ? 2 : 5;
    const list: number[] = [];
    for (let s = 0; s <= timelineAxisSeconds; s += step) list.push(s);
    return list;
  }, [pxPerSec, timelineAxisSeconds]);

  return (
    <div className="space-y-4">
      {/* Hidden per-clip media elements powering Canvas transitions + independent Audio playback */}
      <div className="hidden">
        {clips.map((clip) => {
          const asset = assets[clip.fileIndex];
          if (!asset || asset.kind !== 'video') return null;
          return (
            <video
              key={`vc-${clip.id}`}
              ref={getVideoRefCallback(clip.id)}
              src={asset.url}
              playsInline
              preload="auto"
              onLoadedData={() => {
                if (!playingRef.current) drawFrameAt(playheadRef.current, true);
              }}
              onSeeked={() => {
                if (!playingRef.current) drawFrameAt(playheadRef.current, false);
              }}
            />
          );
        })}
        {audioClips.map((ac) => {
          const asset = assets[ac.fileIndex];
          if (!asset) return null;
          return (
            <audio
              key={`ac-${ac.id}`}
              ref={getAudioRefCallback(ac.id)}
              src={asset.url}
              preload="auto"
            />
          );
        })}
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
          {importProgress && <TaskProgressBar progress={importProgress} />}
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

              <div className="flex items-center rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700">
                <button
                  type="button"
                  title="Auswahl-Werkzeug (V) · Shift+Klick für Mehrfachauswahl"
                  onClick={() => setToolMode('select')}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    toolMode === 'select'
                      ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                      : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                  }`}
                >
                  <MousePointer2 className="h-3.5 w-3.5" />
                  Auswahl
                </button>
                <button
                  type="button"
                  title="Rasierklinge (C) · Direkt auf Clip klicken zum Schneiden"
                  onClick={() => setToolMode((m) => (m === 'razor' ? 'select' : 'razor'))}
                  className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    toolMode === 'razor'
                      ? 'bg-red-600 text-white'
                      : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                  }`}
                >
                  <ScissorsLineDashed className="h-3.5 w-3.5" />
                  Klinge (C)
                </button>
              </div>

              <button
                type="button"
                title="Am Playhead teilen (Taste S)"
                onClick={splitAtPlayhead}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Scissors className="h-3.5 w-3.5" />
                Teilen (S)
              </button>

              <button
                type="button"
                disabled={!selectedItems.some((i) => i.kind === 'video')}
                title="Tonspur von ausgewählten Videoclips auf eine eigene Audio-Leiste lösen"
                onClick={() => {
                  const vIds = selectedItems.filter((i) => i.kind === 'video').map((i) => i.id);
                  if (vIds.length > 0) detachAudioFromClips(vIds);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Unlink className="h-3.5 w-3.5" />
                Audio trennen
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

              <button
                type="button"
                disabled={undoStack.length === 0}
                title="Letzten Schritt rückgängig machen (Strg+Z)"
                onClick={handleUndo}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Zurück
              </button>

              <button
                type="button"
                disabled={selectedItems.length === 0}
                title="Ripple Löschen: Auswahl entfernen & Lücke automatisch schließen (Umschalt+Entf)"
                onClick={() => rippleDeleteClips()}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Trash className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Ripple</span>
              </button>

              <button
                type="button"
                disabled={selectedItems.length === 0 && !selectedSubId && !selectedPopupId}
                title="Auswahl löschen (Taste Entf)"
                onClick={() => deleteSelectedThing(false)}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>

              {selectedItems.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSelectedItems([])}
                  title="Mehrfachauswahl aufheben"
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-950 px-2.5 py-1 text-[11px] font-semibold text-white dark:bg-white dark:text-zinc-950"
                >
                  {selectedItems.length} Clips · ×
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden font-mono text-xs text-zinc-500 dark:text-zinc-400 sm:inline">
                {aspectRatio} · {qualityTier} · {fps} fps · {codec.toUpperCase()}
              </span>
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportMp4}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {exporting
                  ? exportProgress
                    ? `${exportProgress.phase === 'uploading' ? 'Upload' : 'Rendere'} ${exportProgress.pct}%…`
                    : 'Rendere MP4…'
                  : 'MP4 Exportieren'}
              </button>
            </div>
          </div>

          {importProgress && <TaskProgressBar progress={importProgress} compact />}

          {exporting && (
            <TaskProgressBar
              progress={exportProgress}
              label="Bereite MP4-Export vor…"
              onCancel={handleCancelExport}
            />
          )}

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
              <div className="relative flex items-center justify-center rounded-lg bg-black p-3 min-h-[280px] overflow-hidden">
                <div
                  ref={previewStageRef}
                  onPointerDown={handlePreviewStagePointerDown}
                  title={
                    inspectorTab === 'popups' && selectedPopup
                      ? 'Ziehen oder klicken, um Pop-up zu positionieren'
                      : 'Video direkt ziehen zum Verschieben · Ecken ziehen zum Skalieren'
                  }
                  className={`relative inline-flex items-center justify-center select-none touch-none ${
                    inspectorTab === 'popups' && selectedPopup ? 'cursor-crosshair' : 'cursor-move'
                  }`}
                >
                  <canvas
                    ref={canvasRef}
                    className="block max-h-[340px] max-w-full w-auto h-auto rounded border border-zinc-800"
                  />

                  {/* Center Snap Guides */}
                  {previewSnapGuides.x && (
                    <div className="pointer-events-none absolute top-0 bottom-0 left-1/2 w-px -translate-x-1/2 bg-cyan-400/90 shadow-[0_0_6px_rgba(34,211,238,0.8)]" />
                  )}
                  {previewSnapGuides.y && (
                    <div className="pointer-events-none absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 bg-cyan-400/90 shadow-[0_0_6px_rgba(34,211,238,0.8)]" />
                  )}

                  {/* Interactive Bounding Box + Corner Scale Handles */}
                  {!playing && activePreviewClipBox && inspectorTab !== 'popups' && (
                    <div
                      className="pointer-events-none absolute border-2 border-cyan-400/90 shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
                      style={{
                        left: `${activePreviewClipBox.leftPct}%`,
                        top: `${activePreviewClipBox.topPct}%`,
                        width: `${activePreviewClipBox.widthPct}%`,
                        height: `${activePreviewClipBox.heightPct}%`,
                      }}
                    >
                      {/* Center cross dot */}
                      <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-cyan-400" />
                      {/* 4 Corner Resize Handles */}
                      <div
                        onPointerDown={(e) => handleScaleHandlePointerDown(e, activePreviewClipBox.clip)}
                        title="Ziehen zum Skalieren"
                        className="pointer-events-auto absolute -left-1.5 -top-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border-2 border-zinc-950 bg-white shadow"
                      />
                      <div
                        onPointerDown={(e) => handleScaleHandlePointerDown(e, activePreviewClipBox.clip)}
                        title="Ziehen zum Skalieren"
                        className="pointer-events-auto absolute -right-1.5 -top-1.5 h-3.5 w-3.5 cursor-nesw-resize rounded-sm border-2 border-zinc-950 bg-white shadow"
                      />
                      <div
                        onPointerDown={(e) => handleScaleHandlePointerDown(e, activePreviewClipBox.clip)}
                        title="Ziehen zum Skalieren"
                        className="pointer-events-auto absolute -bottom-1.5 -left-1.5 h-3.5 w-3.5 cursor-nesw-resize rounded-sm border-2 border-zinc-950 bg-white shadow"
                      />
                      <div
                        onPointerDown={(e) => handleScaleHandlePointerDown(e, activePreviewClipBox.clip)}
                        title="Ziehen zum Skalieren"
                        className="pointer-events-auto absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border-2 border-zinc-950 bg-white shadow"
                      />
                    </div>
                  )}
                </div>

                {/* Live Transform HUD in Preview Corner */}
                {activePreviewClipBox && (
                  <div className="absolute top-2 right-2 flex items-center gap-1.5 rounded-md bg-zinc-950/85 px-2 py-1 text-[10px] font-mono text-zinc-200 backdrop-blur border border-zinc-800">
                    <span>
                      X {Math.round(activePreviewClipBox.clip.xPct)}% · Y {Math.round(activePreviewClipBox.clip.yPct)}% · {activePreviewClipBox.clip.scalePct}%
                    </span>
                    {(Math.abs(activePreviewClipBox.clip.xPct - 50) >= 0.5 ||
                      Math.abs(activePreviewClipBox.clip.yPct - 50) >= 0.5 ||
                      activePreviewClipBox.clip.scalePct !== 100 ||
                      (activePreviewClipBox.clip.rotationDeg ?? 0) !== 0) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          resetClipTransform(activePreviewClipBox.clip.id);
                        }}
                        title="Position & Größe zurücksetzen"
                        className="inline-flex items-center gap-0.5 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-zinc-700"
                      >
                        <RotateCcw className="h-2.5 w-2.5" />
                        Reset
                      </button>
                    )}
                  </div>
                )}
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

                <div
                  ref={playheadTimeElRef}
                  className="font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-300"
                >
                  {formatTimecode(playheadRef.current)} / {formatTimecode(totalDuration)}
                </div>

                <div className="flex items-center gap-1">
                  {([
                    {r: '16:9' as VideoAspectRatio, label: '16:9 YouTube'},
                    {r: '9:16' as VideoAspectRatio, label: '9:16 Shorts'},
                    {r: '1:1' as VideoAspectRatio, label: '1:1 Insta'},
                  ]).map((preset) => (
                    <button
                      key={preset.r}
                      type="button"
                      onClick={() => setAspectRatio(preset.r)}
                      className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors ${
                        aspectRatio === preset.r
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* Right Inspector */}
            <section className="xl:col-span-5 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 flex flex-col">
              <div className="grid grid-cols-5 gap-1 rounded-lg border border-zinc-200 p-1 dark:border-zinc-800">
                {[
                  {id: 'clips', label: 'Clip', icon: Film},
                  {id: 'effects', label: 'Effekte', icon: Wand2},
                  {id: 'subtitles', label: 'Text', icon: Captions},
                  {id: 'popups', label: 'Pop-ups', icon: Type},
                  {id: 'format', label: 'Format', icon: SlidersHorizontal},
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setInspectorTab(tab.id as typeof inspectorTab)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition-colors ${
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
                          title="Audio vom Video auf eigene Spur trennen"
                          onClick={() => detachAudioFromClips([selectedVideoClip.id])}
                          className="inline-flex items-center gap-1 rounded border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
                        >
                          <Unlink className="h-3 w-3" />
                          Audio trennen
                        </button>
                        <button
                          type="button"
                          title="Duplizieren"
                          onClick={() => duplicateSelection([{kind: 'video', id: selectedVideoClip.id}])}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Clip löschen"
                          onClick={() => {
                            pushUndo();
                            setClips((prev) => prev.filter((c) => c.id !== selectedVideoClip.id));
                            setSelectedItems([]);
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

                    {/* Position, Size, Rotation & Opacity */}
                    <div className="space-y-2.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                          <Move className="h-3 w-3" />
                          Position &amp; Größe (auch per Maus im Bild)
                        </span>
                        <button
                          type="button"
                          onClick={() => resetClipTransform(selectedVideoClip.id)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          Reset
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="text-[10px] text-zinc-500">X (%)</label>
                          <input
                            type="number"
                            min={-100}
                            max={200}
                            step={1}
                            value={Math.round(selectedVideoClip.xPct)}
                            onChange={(e) =>
                              setClips((prev) =>
                                prev.map((c) =>
                                  c.id === selectedVideoClip.id ? {...c, xPct: Number(e.target.value)} : c,
                                ),
                              )
                            }
                            className="mt-0.5 w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-zinc-500">Y (%)</label>
                          <input
                            type="number"
                            min={-100}
                            max={200}
                            step={1}
                            value={Math.round(selectedVideoClip.yPct)}
                            onChange={(e) =>
                              setClips((prev) =>
                                prev.map((c) =>
                                  c.id === selectedVideoClip.id ? {...c, yPct: Number(e.target.value)} : c,
                                ),
                              )
                            }
                            className="mt-0.5 w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-zinc-500">Drehung (°)</label>
                          <input
                            type="number"
                            min={-180}
                            max={180}
                            step={1}
                            value={Math.round(selectedVideoClip.rotationDeg ?? 0)}
                            onChange={(e) =>
                              setClips((prev) =>
                                prev.map((c) =>
                                  c.id === selectedVideoClip.id
                                    ? {...c, rotationDeg: Math.max(-180, Math.min(180, Number(e.target.value)))}
                                    : c,
                                ),
                              )
                            }
                            className="mt-0.5 w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="flex justify-between text-[11px]">
                            <span className="text-zinc-500">Größe (Zoom/PiP)</span>
                            <span className="font-mono">{selectedVideoClip.scalePct}%</span>
                          </div>
                          <input
                            type="range"
                            min={10}
                            max={250}
                            step={1}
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

                      <div className="flex flex-wrap gap-1">
                        {[
                          {label: 'Zentrieren', x: 50, y: 50, s: selectedVideoClip.scalePct},
                          {label: '100% Voll', x: 50, y: 50, s: 100},
                          {label: '130% Zoom', x: 50, y: 50, s: 130},
                          {label: 'PiP Oben-R', x: 78, y: 22, s: 34},
                          {label: 'PiP Unten-R', x: 78, y: 78, s: 34},
                          {label: 'PiP Oben-L', x: 22, y: 22, s: 34},
                        ].map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            onClick={() => {
                              pushUndo();
                              setClips((prev) =>
                                prev.map((c) =>
                                  c.id === selectedVideoClip.id
                                    ? {...c, xPct: p.x, yPct: p.y, scalePct: p.s}
                                    : c,
                                ),
                              );
                            }}
                            className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Speed & Volume */}
                    <div className="grid grid-cols-2 gap-3 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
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

                    {/* Quick Transition & Animation Link */}
                    <div className="border-t border-zinc-200 pt-2.5 space-y-2 dark:border-zinc-800">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium">Übergang &amp; Fly-In</span>
                        <button
                          type="button"
                          onClick={() => setInspectorTab('effects')}
                          className="inline-flex items-center gap-1 rounded bg-zinc-950 px-2 py-1 text-[11px] font-medium text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950"
                        >
                          <Wand2 className="h-3 w-3" />
                          Alle Effekte öffnen
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 text-[11px] text-zinc-500">
                        <span className="rounded border border-zinc-200 px-2 py-0.5 dark:border-zinc-800">
                          Übergang: {TRANSITION_OPTIONS.find((t) => t.id === selectedVideoClip.transitionOut)?.label || 'Kein'}
                        </span>
                        <span className="rounded border border-zinc-200 px-2 py-0.5 dark:border-zinc-800">
                          Einflug: {CLIP_ANIMATION_OPTIONS.find((a) => a.id === (selectedVideoClip.animIn ?? 'none'))?.label}
                        </span>
                      </div>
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
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title={selectedAudioClip.muted ? 'Ton an' : 'Stummschalten'}
                          onClick={() => {
                            pushUndo();
                            setAudioClips((prev) =>
                              prev.map((a) =>
                                a.id === selectedAudioClip.id ? {...a, muted: !a.muted} : a,
                              ),
                            );
                          }}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                        >
                          {selectedAudioClip.muted ? (
                            <VolumeX className="h-3.5 w-3.5 text-red-500" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          title="Duplizieren"
                          onClick={() => duplicateSelection([{kind: 'audio', id: selectedAudioClip.id}])}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Audio löschen"
                          onClick={() => {
                            pushUndo();
                            setAudioClips((prev) => prev.filter((a) => a.id !== selectedAudioClip.id));
                            setSelectedItems([]);
                          }}
                          className="rounded border border-zinc-200 p-1 text-zinc-600 hover:bg-red-50 hover:text-red-600 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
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

                {inspectorTab === 'clips' && selectedMultiClips && (
                  <div className="space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          Multi-Clip Bearbeitung ({selectedItems.length} Clips)
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {selectedMultiClips.videos.length} Video · {selectedMultiClips.audios.length} Audio — Ziehe einen Clip, um alle gemeinsam zu verschieben.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedItems([])}
                        className="shrink-0 rounded border border-zinc-200 px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                      >
                        Abwählen
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={closeGapsInSelection}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <ArrowLeftToLine className="h-3.5 w-3.5" />
                        Lücken schließen
                      </button>
                      <button
                        type="button"
                        onClick={() => duplicateSelection()}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Gruppe duplizieren
                      </button>
                      {selectedMultiClips.videos.length > 0 && (
                        <button
                          type="button"
                          onClick={() => detachAudioFromClips(selectedMultiClips.videos.map((v) => v.id))}
                          className="inline-flex items-center justify-center gap-1.5 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <Unlink className="h-3.5 w-3.5" />
                          Audio trennen
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => rippleDeleteClips()}
                        className="inline-flex items-center justify-center gap-1.5 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-zinc-700 dark:text-red-400 dark:hover:bg-red-950/30"
                      >
                        <Trash className="h-3.5 w-3.5" />
                        Ripple Löschen
                      </button>
                    </div>

                    {/* Batch Speed */}
                    <div>
                      <label className="block text-[11px] text-zinc-500">Tempo für alle ({selectedItems.length})</label>
                      <div className="mt-1 grid grid-cols-4 gap-1">
                        {[0.5, 1, 1.5, 2].map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => {
                              pushUndo();
                              const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                              const aIds = new Set(selectedMultiClips.audios.map((a) => a.id));
                              if (vIds.size > 0) {
                                setClips((prev) => prev.map((c) => (vIds.has(c.id) ? {...c, speed: sp} : c)));
                              }
                              if (aIds.size > 0) {
                                setAudioClips((prev) => prev.map((a) => (aIds.has(a.id) ? {...a, speed: sp} : a)));
                              }
                            }}
                            className="rounded border border-zinc-200 py-1 font-mono text-[11px] hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-900"
                          >
                            {sp}x
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Batch Volume & Mute */}
                    <div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-500">Lautstärke für alle setzen</span>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              pushUndo();
                              const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                              const aIds = new Set(selectedMultiClips.audios.map((a) => a.id));
                              if (vIds.size > 0) setClips((p) => p.map((c) => (vIds.has(c.id) ? {...c, muted: true} : c)));
                              if (aIds.size > 0) setAudioClips((p) => p.map((a) => (aIds.has(a.id) ? {...a, muted: true} : a)));
                            }}
                            className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-900"
                          >
                            Alle Stumm
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              pushUndo();
                              const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                              const aIds = new Set(selectedMultiClips.audios.map((a) => a.id));
                              if (vIds.size > 0) setClips((p) => p.map((c) => (vIds.has(c.id) ? {...c, muted: false} : c)));
                              if (aIds.size > 0) setAudioClips((p) => p.map((a) => (aIds.has(a.id) ? {...a, muted: false} : a)));
                            }}
                            className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-900"
                          >
                            Ton an
                          </button>
                        </div>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.05}
                        defaultValue={1}
                        onChange={(e) => {
                          const vol = Number(e.target.value);
                          const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                          const aIds = new Set(selectedMultiClips.audios.map((a) => a.id));
                          if (vIds.size > 0) setClips((p) => p.map((c) => (vIds.has(c.id) ? {...c, volume: vol} : c)));
                          if (aIds.size > 0) setAudioClips((p) => p.map((a) => (aIds.has(a.id) ? {...a, volume: vol} : a)));
                        }}
                        className="vs-range mt-1.5 w-full"
                      />
                    </div>

                    {/* Batch Transition & Animation */}
                    {selectedMultiClips.videos.length > 0 && (
                      <div className="border-t border-zinc-200 pt-2.5 space-y-2 dark:border-zinc-800">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">Übergänge &amp; Fly-In für Auswahl</span>
                          <button
                            type="button"
                            onClick={() => setInspectorTab('effects')}
                            className="inline-flex items-center gap-1 rounded bg-zinc-950 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-white dark:text-zinc-950"
                          >
                            <Wand2 className="h-2.5 w-2.5" />
                            Effekte-Galerie
                          </button>
                        </div>
                        <div className="flex gap-1.5">
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              const tr = e.target.value as TransitionType;
                              if (!tr) return;
                              pushUndo();
                              const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                              setClips((prev) =>
                                prev.map((c) => (vIds.has(c.id) ? {...c, transitionOut: tr, transitionDuration: 0.5} : c)),
                              );
                            }}
                            className="flex-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                          >
                            <option value="" disabled>
                              Übergang wählen…
                            </option>
                            {TRANSITION_OPTIONS.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={applySoftFadesAll}
                            className="shrink-0 rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                          >
                            Soft Fade 0.5s
                          </button>
                        </div>
                        <select
                          defaultValue=""
                          onChange={(e) => {
                            const anim = e.target.value as ClipMotionAnimation;
                            if (!anim) return;
                            pushUndo();
                            const vIds = new Set(selectedMultiClips.videos.map((v) => v.id));
                            setClips((prev) =>
                              prev.map((c) => (vIds.has(c.id) ? {...c, animIn: anim, animInDuration: 0.5} : c)),
                            );
                          }}
                          className="w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          <option value="" disabled>
                            Einflug-Animation (Fly-In) für alle setzen…
                          </option>
                          {CLIP_ANIMATION_OPTIONS.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {inspectorTab === 'clips' && selectedItems.length === 0 && (
                  <div className="space-y-2.5 rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
                    <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                      Schnell-Hilfe (Filmora / Vegas Stil)
                    </p>
                    <ul className="space-y-1.5 text-[11px]">
                      <li>1. Im Vorschau-Bild <b>Video direkt ziehen</b> oder an den <b>Ecken skalieren</b>.</li>
                      <li>2. <b>Shift + Klick</b> (oder <b>Strg + Klick</b>) wählt mehrere Clips gleichzeitig aus.</li>
                      <li>3. Im Tab <b>Effekte</b> findest du 33 Übergänge &amp; 15 Fly-In/Out Animationen.</li>
                      <li>4. <b>Klinge (C)</b> schneidet per Klick, <b>S</b> am Playhead, <b>Strg+Z</b> macht rückgängig.</li>
                    </ul>
                  </div>
                )}

                {inspectorTab === 'effects' && (() => {
                  const targetVideoIds = new Set(
                    selectedItems.filter((i) => i.kind === 'video').map((i) => i.id),
                  );
                  if (targetVideoIds.size === 0 && activePreviewClipBox) {
                    targetVideoIds.add(activePreviewClipBox.clip.id);
                  }
                  const primaryClip =
                    selectedVideoClip ||
                    (selectedMultiClips?.videos[0] ?? null) ||
                    activePreviewClipBox?.clip ||
                    clips[0] ||
                    null;

                  const applyToTargets = (updater: (c: EditorClipSpec) => EditorClipSpec) => {
                    if (targetVideoIds.size === 0 && primaryClip) {
                      targetVideoIds.add(primaryClip.id);
                    }
                    if (targetVideoIds.size === 0) return;
                    pushUndo();
                    setClips((prev) => prev.map((c) => (targetVideoIds.has(c.id) ? updater(c) : c)));
                  };

                  const filteredTransitions =
                    effectCategory === 'all'
                      ? TRANSITION_OPTIONS
                      : TRANSITION_OPTIONS.filter((t) => t.category === effectCategory);

                  return (
                    <div className="space-y-4">
                      {!primaryClip ? (
                        <p className="rounded-lg border border-zinc-200 p-4 text-xs text-zinc-500 dark:border-zinc-800">
                          Lade zuerst ein Video und wähle einen Clip aus, um Übergänge &amp; Fly-In-Animationen anzuwenden.
                        </p>
                      ) : (
                        <>
                          <div className="flex items-center justify-between rounded-md bg-zinc-100 px-2.5 py-1.5 text-[11px] dark:bg-zinc-900">
                            <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                              {targetVideoIds.size > 1
                                ? `${targetVideoIds.size} Video-Clips ausgewählt`
                                : `Ziel: ${primaryClip.label}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                pushUndo();
                                setClips((prev) =>
                                  prev.map((c) => ({
                                    ...c,
                                    transitionOut: primaryClip.transitionOut,
                                    transitionDuration: primaryClip.transitionDuration,
                                  })),
                                );
                              }}
                              className="shrink-0 rounded border border-zinc-300 px-1.5 py-0.5 text-[10px] hover:bg-white dark:border-zinc-700 dark:hover:bg-zinc-800"
                            >
                              Übergang auf alle
                            </button>
                          </div>

                          {/* Übergänge (33 Optionen mit Kategorien) */}
                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold">Übergang (zum nächsten Clip)</span>
                              <span className="font-mono text-[11px] text-zinc-500">
                                {primaryClip.transitionOut === 'none'
                                  ? 'Harter Schnitt'
                                  : `${primaryClip.transitionDuration.toFixed(1)}s`}
                              </span>
                            </div>

                            <div className="flex flex-wrap gap-1">
                              {(['all', 'Basis', 'Schieben', 'Wischen & Form', 'Effekte'] as const).map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => setEffectCategory(cat)}
                                  className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                                    effectCategory === cat
                                      ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                                      : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                                  }`}
                                >
                                  {cat === 'all' ? `Alle (${TRANSITION_OPTIONS.length})` : cat}
                                </button>
                              ))}
                            </div>

                            <div className="grid grid-cols-2 gap-1.5 max-h-[140px] overflow-y-auto pr-0.5">
                              {filteredTransitions.map((tr) => {
                                const active = primaryClip.transitionOut === tr.id;
                                return (
                                  <button
                                    key={tr.id}
                                    type="button"
                                    onClick={() =>
                                      applyToTargets((c) => ({
                                        ...c,
                                        transitionOut: tr.id,
                                        transitionDuration: c.transitionDuration || 0.5,
                                      }))
                                    }
                                    className={`truncate rounded border px-2 py-1.5 text-left text-[11px] transition-colors ${
                                      active
                                        ? 'border-zinc-950 bg-zinc-950 font-semibold text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                        : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900'
                                    }`}
                                  >
                                    {tr.label}
                                  </button>
                                );
                              })}
                            </div>

                            {primaryClip.transitionOut !== 'none' && (
                              <div className="flex items-center gap-2 pt-0.5">
                                <span className="text-[10px] text-zinc-500 shrink-0">Dauer</span>
                                <input
                                  type="range"
                                  min={0.15}
                                  max={2.5}
                                  step={0.05}
                                  value={primaryClip.transitionDuration}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    setClips((prev) =>
                                      prev.map((c) =>
                                        targetVideoIds.has(c.id) ? {...c, transitionDuration: val} : c,
                                      ),
                                    );
                                  }}
                                  className="vs-range flex-1"
                                />
                              </div>
                            )}
                          </div>

                          {/* Fly-In / Intro Animation */}
                          <div className="border-t border-zinc-200 pt-2.5 space-y-2 dark:border-zinc-800">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold">Einflug-Animation (Fly-In / Start)</span>
                              <span className="font-mono text-[11px] text-zinc-500">
                                {(primaryClip.animIn ?? 'none') === 'none'
                                  ? 'Aus'
                                  : `${(primaryClip.animInDuration ?? 0.5).toFixed(1)}s`}
                              </span>
                            </div>

                            <div className="grid grid-cols-3 gap-1">
                              {CLIP_ANIMATION_OPTIONS.map((anim) => {
                                const active = (primaryClip.animIn ?? 'none') === anim.id;
                                return (
                                  <button
                                    key={anim.id}
                                    type="button"
                                    onClick={() =>
                                      applyToTargets((c) => ({
                                        ...c,
                                        animIn: anim.id,
                                        animInDuration: c.animInDuration || 0.5,
                                      }))
                                    }
                                    className={`truncate rounded border px-1.5 py-1 text-left text-[10px] transition-colors ${
                                      active
                                        ? 'border-cyan-600 bg-cyan-600 font-semibold text-white'
                                        : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900'
                                    }`}
                                  >
                                    {anim.label}
                                  </button>
                                );
                              })}
                            </div>

                            {(primaryClip.animIn ?? 'none') !== 'none' && (
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-zinc-500 shrink-0">Ein-Dauer</span>
                                <input
                                  type="range"
                                  min={0.15}
                                  max={2.0}
                                  step={0.05}
                                  value={primaryClip.animInDuration ?? 0.5}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    setClips((prev) =>
                                      prev.map((c) =>
                                        targetVideoIds.has(c.id) ? {...c, animInDuration: val} : c,
                                      ),
                                    );
                                  }}
                                  className="vs-range flex-1"
                                />
                              </div>
                            )}
                          </div>

                          {/* Fly-Out / Outro Animation */}
                          <div className="border-t border-zinc-200 pt-2.5 space-y-2 dark:border-zinc-800">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold">Ausflug-Animation (Fly-Out / Ende)</span>
                              <span className="font-mono text-[11px] text-zinc-500">
                                {(primaryClip.animOut ?? 'none') === 'none'
                                  ? 'Aus'
                                  : `${(primaryClip.animOutDuration ?? 0.5).toFixed(1)}s`}
                              </span>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <select
                                value={primaryClip.animOut ?? 'none'}
                                onChange={(e) => {
                                  const anim = e.target.value as ClipMotionAnimation;
                                  applyToTargets((c) => ({
                                    ...c,
                                    animOut: anim,
                                    animOutDuration: c.animOutDuration || 0.5,
                                  }));
                                }}
                                className="rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                              >
                                {CLIP_ANIMATION_OPTIONS.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.label.replace('Fly-In', 'Fly-Out')}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="range"
                                min={0.15}
                                max={2.0}
                                step={0.05}
                                disabled={(primaryClip.animOut ?? 'none') === 'none'}
                                value={primaryClip.animOutDuration ?? 0.5}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setClips((prev) =>
                                    prev.map((c) =>
                                      targetVideoIds.has(c.id) ? {...c, animOutDuration: val} : c,
                                    ),
                                  );
                                }}
                                className="vs-range self-center"
                              />
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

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

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <select
                        value={qualityTier}
                        onChange={(e) => setQualityTier(e.target.value as '720p' | '1080p' | '2160p')}
                        className="rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        <option value="720p">720p HD</option>
                        <option value="1080p">1080p FHD</option>
                        <option value="2160p">4K UHD</option>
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
                      <select
                        value={codec}
                        onChange={(e) => setCodec(e.target.value as 'h264' | 'h265')}
                        className="rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        <option value="h264">H.264</option>
                        <option value="h265">H.265</option>
                      </select>
                    </div>

                    <div className="pt-1">
                      <GpuEncoderSelect
                        compact
                        value={gpuPreference}
                        onChange={setGpuPreference}
                      />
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
                <button
                  type="button"
                  title="Alle Lücken zwischen Clips auf der aktiven Video-Leiste schließen"
                  onClick={closeAllGapsOnActiveTrack}
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <ArrowLeftToLine className="h-3 w-3" />
                  Lücken schließen
                </button>
                <button
                  type="button"
                  title="Allen Clips auf der aktiven Spur weiche Überblendungen geben"
                  onClick={applySoftFadesAll}
                  className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Sparkles className="h-3 w-3" />
                  Soft-Fades
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="hidden text-[11px] text-zinc-500 md:inline">
                  Shift+Klick = Mehrfachauswahl · Rechtsklick = Menü · C = Klinge · S = Teilen
                </span>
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
            <div
              onMouseLeave={() => setRazorHoverSec(null)}
              className="overflow-x-auto select-none"
            >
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

                {/* Global Playhead Vertical Line + Top Scrubber Handle */}
                <div
                  ref={playheadLineElRef}
                  style={{left: `${160 + playheadRef.current * pxPerSec}px`}}
                  className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-red-500"
                >
                  <div className=" -ml-1.5 h-3 w-3.5 rounded-b-sm bg-red-500" />
                </div>

                {/* Razor Tool Guide Line */}
                {toolMode === 'razor' && razorHoverSec !== null && (
                  <div
                    style={{left: `${160 + razorHoverSec * pxPerSec}px`}}
                    className="pointer-events-none absolute top-7 bottom-0 z-30 w-px border-l border-dashed border-amber-400"
                  />
                )}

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
                          <div className="flex items-center gap-1">
                            {trackClips.length > 0 && (
                              <button
                                type="button"
                                title="Alle Clips dieser Spur auswählen"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectAllOnTrack('video', track.id);
                                }}
                                className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                              >
                                <CheckSquare className="h-3 w-3" />
                              </button>
                            )}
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

                      {/* Track Lane (click empty area to move Playhead) */}
                      <div
                        ref={(el) => {
                          laneRefs.current[track.id] = el;
                        }}
                        onMouseMove={(e) => {
                          if (toolMode !== 'razor') return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          setRazorHoverSec(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          setPlaying(false);
                          seekTo(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                        }}
                        className={`relative h-14 flex-1 bg-zinc-50/50 dark:bg-zinc-900/25 ${
                          toolMode === 'razor' ? 'cursor-crosshair' : 'cursor-pointer'
                        }`}
                      >
                        {trackClips.map((clip) => {
                          const dur = Math.max(0.2, (clip.trimEnd - clip.trimStart) / clip.speed);
                          const isSelected = isClipSelected('video', clip.id);

                          return (
                            <div
                              key={clip.id}
                              style={{
                                left: `${clip.startSec * pxPerSec}px`,
                                width: `${Math.max(26, dur * pxPerSec)}px`,
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const laneRect = laneRefs.current[track.id]?.getBoundingClientRect();
                                const clickTimeSec = laneRect
                                  ? Math.max(0, Number(((e.clientX - laneRect.left) / pxPerSec).toFixed(2)))
                                  : playhead;
                                const currentlySelected = isClipSelected('video', clip.id);
                                if (currentlySelected && selectedItemsRef.current.length > 1) {
                                  setContextMenu({kind: 'multi', x: e.clientX, y: e.clientY, clickTimeSec});
                                  return;
                                }
                                setSelectedItems([{kind: 'video', id: clip.id}]);
                                selectionAnchorRef.current = {kind: 'video', id: clip.id};
                                setInspectorTab('clips');
                                setContextMenu({
                                  kind: 'video',
                                  id: clip.id,
                                  x: e.clientX,
                                  y: e.clientY,
                                  clickTimeSec,
                                });
                              }}
                              onPointerDown={(e) => {
                                const laneRect = laneRefs.current[track.id]?.getBoundingClientRect();
                                const clickTimeSec = laneRect
                                  ? Math.max(0, Number(((e.clientX - laneRect.left) / pxPerSec).toFixed(2)))
                                  : playhead;
                                handleClipSelectionPointerDown(e, 'video', clip.id, track, clickTimeSec);
                              }}
                              className={`group absolute top-1.5 bottom-1.5 flex items-center overflow-hidden rounded-md border px-2 transition-colors ${
                                toolMode === 'razor'
                                  ? 'cursor-crosshair'
                                  : 'cursor-grab active:cursor-grabbing'
                              } ${
                                isSelected
                                  ? 'border-zinc-950 bg-zinc-950 text-white ring-2 ring-blue-500/80 dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-300 bg-white text-zinc-900 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {/* Left Trim Handle */}
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItems([{kind: 'video', id: clip.id}]);
                                  if (e.button !== 0 || track.locked || toolMode === 'razor') return;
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
                                  {dur.toFixed(1)}s
                                  {clip.scalePct !== 100 ? ` · ${clip.scalePct}%` : ''}
                                  {clip.muted ? ' · Stumm' : ''}
                                  {clip.transitionOut !== 'none' ? ` · ${clip.transitionOut}` : ''}
                                  {clip.animIn && clip.animIn !== 'none' ? ' · Anim' : ''}
                                </p>
                              </div>
                              {/* Right Trim Handle */}
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItems([{kind: 'video', id: clip.id}]);
                                  if (e.button !== 0 || track.locked || toolMode === 'razor') return;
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

                        {/* Clickable Transition Junction Handles between adjacent/overlapping clips */}
                        {trackClips.map((clip, idx) => {
                          const nxt = trackClips[idx + 1];
                          if (!nxt) return null;
                          const curDur = Math.max(0.2, (clip.trimEnd - clip.trimStart) / clip.speed);
                          const curEnd = clip.startSec + curDur;
                          if (nxt.startSec > curEnd + 0.12) return null;

                          const isOverlap = nxt.startSec < curEnd - 0.02;
                          const seamSec = isOverlap ? (nxt.startSec + curEnd) / 2 : curEnd;
                          const hasTr = clip.transitionOut !== 'none';
                          const trOpt = TRANSITION_OPTIONS.find((t) => t.id === clip.transitionOut);
                          const previewSeekSec = isOverlap
                            ? seamSec
                            : Math.max(clip.startSec, curEnd - Math.min(clip.transitionDuration, curDur * 0.5) / 2);

                          return (
                            <button
                              key={`tr-seam-${clip.id}`}
                              type="button"
                              title={
                                hasTr
                                  ? `Übergang: ${trOpt?.label || clip.transitionOut} (${clip.transitionDuration.toFixed(1)}s) · Klicken zum Bearbeiten`
                                  : 'Übergang zwischen Clips hinzufügen'
                              }
                              style={{left: `${seamSec * pxPerSec}px`}}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedItems([{kind: 'video', id: clip.id}]);
                                selectionAnchorRef.current = {kind: 'video', id: clip.id};
                                if (!hasTr) {
                                  pushUndo();
                                  setClips((prev) =>
                                    prev.map((c) =>
                                      c.id === clip.id
                                        ? {...c, transitionOut: 'fade', transitionDuration: 0.5}
                                        : c,
                                    ),
                                  );
                                }
                                setInspectorTab('effects');
                                seekTo(previewSeekSec);
                              }}
                              className={`absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold shadow-sm transition-transform hover:scale-105 ${
                                hasTr
                                  ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-400 bg-white/95 text-zinc-700 hover:border-zinc-900 dark:border-zinc-600 dark:bg-zinc-900/95 dark:text-zinc-300 dark:hover:border-white'
                              }`}
                            >
                              {hasTr ? `${clip.transitionDuration.toFixed(1)}s` : '+'}
                            </button>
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
                  <div
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      setPlaying(false);
                      seekTo(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                    }}
                    className="relative h-9 flex-1 bg-zinc-50/30 dark:bg-zinc-900/15 cursor-pointer"
                  >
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
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSelectedPopupId(pop.id);
                            setInspectorTab('popups');
                            setContextMenu({kind: 'popup', id: pop.id, x: e.clientX, y: e.clientY});
                          }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setContextMenu(null);
                            setSelectedPopupId(pop.id);
                            setInspectorTab('popups');
                            if (e.button !== 0) return;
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
                  <div
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      setPlaying(false);
                      seekTo(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                    }}
                    className="relative h-9 flex-1 bg-zinc-50/30 dark:bg-zinc-900/15 cursor-pointer"
                  >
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
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSelectedSubId(sub.id);
                            setInspectorTab('subtitles');
                            setContextMenu({kind: 'subtitle', id: sub.id, x: e.clientX, y: e.clientY});
                          }}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            setContextMenu(null);
                            setSelectedSubId(sub.id);
                            setInspectorTab('subtitles');
                            if (e.button !== 0) return;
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
                          <div className="flex items-center gap-1">
                            {trackAudios.length > 0 && (
                              <button
                                type="button"
                                title="Alle Clips dieser Spur auswählen"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectAllOnTrack('audio', track.id);
                                }}
                                className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                              >
                                <CheckSquare className="h-3 w-3" />
                              </button>
                            )}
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
                        onMouseMove={(e) => {
                          if (toolMode !== 'razor') return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          setRazorHoverSec(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          setPlaying(false);
                          seekTo(Math.max(0, (e.clientX - rect.left) / pxPerSec));
                        }}
                        className={`relative h-12 flex-1 bg-zinc-50/40 dark:bg-zinc-900/20 ${
                          toolMode === 'razor' ? 'cursor-crosshair' : 'cursor-pointer'
                        }`}
                      >
                        {trackAudios.map((aClip) => {
                          const dur = Math.max(0.2, (aClip.trimEnd - aClip.trimStart) / aClip.speed);
                          const isSel = isClipSelected('audio', aClip.id);
                          return (
                            <div
                              key={aClip.id}
                              style={{
                                left: `${aClip.startSec * pxPerSec}px`,
                                width: `${Math.max(26, dur * pxPerSec)}px`,
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const laneRect = laneRefs.current[track.id]?.getBoundingClientRect();
                                const clickTimeSec = laneRect
                                  ? Math.max(0, Number(((e.clientX - laneRect.left) / pxPerSec).toFixed(2)))
                                  : playhead;
                                const currentlySelected = isClipSelected('audio', aClip.id);
                                if (currentlySelected && selectedItemsRef.current.length > 1) {
                                  setContextMenu({kind: 'multi', x: e.clientX, y: e.clientY, clickTimeSec});
                                  return;
                                }
                                setSelectedItems([{kind: 'audio', id: aClip.id}]);
                                selectionAnchorRef.current = {kind: 'audio', id: aClip.id};
                                setInspectorTab('clips');
                                setContextMenu({
                                  kind: 'audio',
                                  id: aClip.id,
                                  x: e.clientX,
                                  y: e.clientY,
                                  clickTimeSec,
                                });
                              }}
                              onPointerDown={(e) => {
                                const laneRect = laneRefs.current[track.id]?.getBoundingClientRect();
                                const clickTimeSec = laneRect
                                  ? Math.max(0, Number(((e.clientX - laneRect.left) / pxPerSec).toFixed(2)))
                                  : playhead;
                                handleClipSelectionPointerDown(e, 'audio', aClip.id, track, clickTimeSec);
                              }}
                              className={`absolute top-1.5 bottom-1.5 flex items-center overflow-hidden rounded-md border px-2 ${
                                toolMode === 'razor'
                                  ? 'cursor-crosshair'
                                  : 'cursor-grab active:cursor-grabbing'
                              } ${
                                isSel
                                  ? 'border-zinc-950 bg-zinc-950 text-white ring-2 ring-blue-500/80 dark:border-white dark:bg-white dark:text-zinc-950'
                                  : 'border-zinc-300 bg-zinc-100 text-zinc-900 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100'
                              }`}
                            >
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItems([{kind: 'audio', id: aClip.id}]);
                                  if (e.button !== 0 || track.locked || toolMode === 'razor') return;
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
                                  {dur.toFixed(1)}s · {aClip.muted ? 'Stumm' : `${Math.round(aClip.volume * 100)}%`}
                                </p>
                              </div>
                              <div
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  setSelectedItems([{kind: 'audio', id: aClip.id}]);
                                  if (e.button !== 0 || track.locked || toolMode === 'razor') return;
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

          {/* Clip Right-Click Context Menu */}
          {contextMenu && (
            <div
              ref={contextMenuRef}
              style={{
                left: `${Math.min(typeof window !== 'undefined' ? window.innerWidth - 260 : contextMenu.x, Math.max(8, contextMenu.x))}px`,
                top: `${Math.min(typeof window !== 'undefined' ? window.innerHeight - 360 : contextMenu.y, Math.max(8, contextMenu.y))}px`,
              }}
              className="fixed z-50 w-64 rounded-lg border border-zinc-200 bg-white py-1.5 shadow-2xl dark:border-zinc-700 dark:bg-[#111115]"
            >
              {contextMenu.kind === 'multi' && (
                <>
                  <div className="border-b border-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    Multi-Auswahl ({selectedItems.length} Clips)
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      splitClipsBatchAt(contextMenu.clickTimeSec);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <span className="flex items-center gap-2">
                      <Scissors className="h-3.5 w-3.5" />
                      Alle hier schneiden
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {formatTimecode(contextMenu.clickTimeSec)}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      splitAtPlayhead();
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <span className="flex items-center gap-2">
                      <Scissors className="h-3.5 w-3.5" />
                      Alle am Playhead teilen
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">S</span>
                  </button>
                  {selectedItems.some((i) => i.kind === 'video') && (
                    <button
                      type="button"
                      onClick={() => {
                        const vIds = selectedItems.filter((i) => i.kind === 'video').map((i) => i.id);
                        detachAudioFromClips(vIds);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Audio bei allen Videos trennen
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      closeGapsInSelection();
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <ArrowLeftToLine className="h-3.5 w-3.5" />
                    Lücken zwischen Auswahl schließen
                  </button>
                  {selectedItems.some((i) => i.kind === 'video') && (
                    <button
                      type="button"
                      onClick={() => {
                        applySoftFadesAll();
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Soft Fade für alle setzen (0.5s)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      duplicateSelection();
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Auswahl duplizieren
                  </button>
                  <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
                  <button
                    type="button"
                    onClick={() => {
                      rippleDeleteClips();
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                  >
                    <span className="flex items-center gap-2">
                      <Trash className="h-3.5 w-3.5" />
                      Ripple Löschen (aufrücken)
                    </span>
                    <span className="font-mono text-[10px]">⇧+Entf</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      deleteSelectedThing(false);
                      setContextMenu(null);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                  >
                    <span className="flex items-center gap-2">
                      <Trash2 className="h-3.5 w-3.5" />
                      Alle löschen
                    </span>
                    <span className="font-mono text-[10px]">Entf</span>
                  </button>
                </>
              )}

              {contextMenu.kind === 'video' && (() => {
                const clip = clips.find((c) => c.id === contextMenu.id);
                if (!clip) return null;
                const end = clip.startSec + (clip.trimEnd - clip.trimStart) / clip.speed;
                const canSplitClick = contextMenu.clickTimeSec > clip.startSec + 0.15 && contextMenu.clickTimeSec < end - 0.15;
                const canSplitPlayhead = playhead > clip.startSec + 0.15 && playhead < end - 0.15;
                return (
                  <>
                    <div className="border-b border-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 truncate dark:border-zinc-800 dark:text-zinc-400">
                      {clip.label}
                    </div>
                    <button
                      type="button"
                      disabled={!canSplitClick}
                      onClick={() => {
                        splitClipAt('video', clip.id, contextMenu.clickTimeSec);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <span className="flex items-center gap-2">
                        <Scissors className="h-3.5 w-3.5" />
                        Hier schneiden
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400">
                        {formatTimecode(contextMenu.clickTimeSec)}
                      </span>
                    </button>
                    {canSplitPlayhead && (
                      <>
                        {Math.abs(playhead - contextMenu.clickTimeSec) > 0.12 && (
                          <button
                            type="button"
                            onClick={() => {
                              splitClipAt('video', clip.id, playhead);
                              setContextMenu(null);
                            }}
                            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          >
                            <span className="flex items-center gap-2">
                              <Scissors className="h-3.5 w-3.5" />
                              Am Playhead schneiden
                            </span>
                            <span className="font-mono text-[10px] text-zinc-400">S</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            trimClipToPlayhead('video', clip.id, 'left');
                            setContextMenu(null);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <ArrowLeftToLine className="h-3.5 w-3.5" />
                          Links bis Playhead abschneiden
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            trimClipToPlayhead('video', clip.id, 'right');
                            setContextMenu(null);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <ArrowLeftToLine className="h-3.5 w-3.5 rotate-180" />
                          Rechts ab Playhead abschneiden
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        detachAudioFromClips([clip.id]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Audio und Video trennen
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        closeGapLeft('video', clip.id);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <ArrowLeftToLine className="h-3.5 w-3.5" />
                      Lücke links schließen
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setClips((prev) =>
                          prev.map((c) =>
                            c.id === clip.id
                              ? {
                                  ...c,
                                  transitionOut: c.transitionOut === 'none' ? 'fade' : 'none',
                                  transitionDuration: 0.5,
                                }
                              : c,
                          ),
                        );
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {clip.transitionOut === 'none' ? 'Fade-Übergang aktivieren' : 'Harter Schnitt (ohne Fade)'}
                    </button>
                    {(clip.scalePct !== 100 ||
                      Math.abs(clip.xPct - 50) >= 0.5 ||
                      Math.abs(clip.yPct - 50) >= 0.5 ||
                      (clip.rotationDeg ?? 0) !== 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          resetClipTransform(clip.id);
                          setContextMenu(null);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Position &amp; Größe zurücksetzen
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setClips((prev) =>
                          prev.map((c) => (c.id === clip.id ? {...c, muted: !c.muted} : c)),
                        );
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      {clip.muted ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                      {clip.muted ? 'Clip-Ton einschalten' : 'Clip stummschalten'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        duplicateSelection([{kind: 'video', id: clip.id}]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Clip duplizieren
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        selectAllOnTrack('video', clip.trackId);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <CheckSquare className="h-3.5 w-3.5" />
                      Alle auf dieser Spur wählen
                    </button>
                    <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
                    <button
                      type="button"
                      onClick={() => {
                        rippleDeleteClips([{kind: 'video', id: clip.id}]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <span className="flex items-center gap-2">
                        <Trash className="h-3.5 w-3.5" />
                        Ripple Löschen (aufrücken)
                      </span>
                      <span className="font-mono text-[10px]">⇧+Entf</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setClips((prev) => prev.filter((c) => c.id !== clip.id));
                        setSelectedItems([]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <span className="flex items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5" />
                        Clip löschen
                      </span>
                      <span className="font-mono text-[10px]">Entf</span>
                    </button>
                  </>
                );
              })()}

              {contextMenu.kind === 'audio' && (() => {
                const aClip = audioClips.find((c) => c.id === contextMenu.id);
                if (!aClip) return null;
                const end = aClip.startSec + (aClip.trimEnd - aClip.trimStart) / aClip.speed;
                const canSplitClick = contextMenu.clickTimeSec > aClip.startSec + 0.15 && contextMenu.clickTimeSec < end - 0.15;
                const canSplitPlayhead = playhead > aClip.startSec + 0.15 && playhead < end - 0.15;
                return (
                  <>
                    <div className="border-b border-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 truncate dark:border-zinc-800 dark:text-zinc-400">
                      {aClip.label}
                    </div>
                    <button
                      type="button"
                      disabled={!canSplitClick}
                      onClick={() => {
                        splitClipAt('audio', aClip.id, contextMenu.clickTimeSec);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <span className="flex items-center gap-2">
                        <Scissors className="h-3.5 w-3.5" />
                        Hier schneiden
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400">
                        {formatTimecode(contextMenu.clickTimeSec)}
                      </span>
                    </button>
                    {canSplitPlayhead && (
                      <>
                        {Math.abs(playhead - contextMenu.clickTimeSec) > 0.12 && (
                          <button
                            type="button"
                            onClick={() => {
                              splitClipAt('audio', aClip.id, playhead);
                              setContextMenu(null);
                            }}
                            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          >
                            <span className="flex items-center gap-2">
                              <Scissors className="h-3.5 w-3.5" />
                              Am Playhead schneiden
                            </span>
                            <span className="font-mono text-[10px] text-zinc-400">S</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            trimClipToPlayhead('audio', aClip.id, 'left');
                            setContextMenu(null);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <ArrowLeftToLine className="h-3.5 w-3.5" />
                          Links bis Playhead abschneiden
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            trimClipToPlayhead('audio', aClip.id, 'right');
                            setContextMenu(null);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <ArrowLeftToLine className="h-3.5 w-3.5 rotate-180" />
                          Rechts ab Playhead abschneiden
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        closeGapLeft('audio', aClip.id);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <ArrowLeftToLine className="h-3.5 w-3.5" />
                      Lücke links schließen
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        const hasFade = aClip.fadeInSec > 0.05 || aClip.fadeOutSec > 0.05;
                        setAudioClips((prev) =>
                          prev.map((a) =>
                            a.id === aClip.id
                              ? {...a, fadeInSec: hasFade ? 0 : 0.5, fadeOutSec: hasFade ? 0 : 0.5}
                              : a,
                          ),
                        );
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {aClip.fadeInSec > 0.05 || aClip.fadeOutSec > 0.05
                        ? 'Audio-Fades entfernen'
                        : 'Soft Fade Ein/Aus (0.5s)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setAudioClips((prev) =>
                          prev.map((a) => (a.id === aClip.id ? {...a, muted: !a.muted} : a)),
                        );
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      {aClip.muted ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                      {aClip.muted ? 'Ton einschalten' : 'Stummschalten'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        duplicateSelection([{kind: 'audio', id: aClip.id}]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Audio duplizieren
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        selectAllOnTrack('audio', aClip.trackId);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <CheckSquare className="h-3.5 w-3.5" />
                      Alle auf dieser Spur wählen
                    </button>
                    <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
                    <button
                      type="button"
                      onClick={() => {
                        rippleDeleteClips([{kind: 'audio', id: aClip.id}]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <span className="flex items-center gap-2">
                        <Trash className="h-3.5 w-3.5" />
                        Ripple Löschen (aufrücken)
                      </span>
                      <span className="font-mono text-[10px]">⇧+Entf</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setAudioClips((prev) => prev.filter((a) => a.id !== aClip.id));
                        setSelectedItems([]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <span className="flex items-center gap-2">
                        <Trash2 className="h-3.5 w-3.5" />
                        Audio löschen
                      </span>
                      <span className="font-mono text-[10px]">Entf</span>
                    </button>
                  </>
                );
              })()}

              {contextMenu.kind === 'popup' && (() => {
                const pop = popups.find((p) => p.id === contextMenu.id);
                if (!pop) return null;
                return (
                  <>
                    <div className="border-b border-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 truncate dark:border-zinc-800 dark:text-zinc-400">
                      Pop-up: {pop.text}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        const dur = pop.endSec - pop.startSec;
                        setPopups((prev) => [
                          ...prev,
                          {...pop, id: `pop-${Date.now()}`, startSec: pop.endSec, endSec: Number((pop.endSec + dur).toFixed(2))},
                        ]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Duplizieren
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setPopups((prev) => prev.filter((p) => p.id !== pop.id));
                        setSelectedPopupId(null);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Pop-up löschen
                    </button>
                  </>
                );
              })()}

              {contextMenu.kind === 'subtitle' && (() => {
                const sub = subtitles.find((s) => s.id === contextMenu.id);
                if (!sub) return null;
                return (
                  <>
                    <div className="border-b border-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-500 truncate dark:border-zinc-800 dark:text-zinc-400">
                      Untertitel
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        const dur = sub.endSec - sub.startSec;
                        setSubtitles((prev) => [
                          ...prev,
                          {...sub, id: `sub-${Date.now()}`, startSec: sub.endSec, endSec: Number((sub.endSec + dur).toFixed(2))},
                        ]);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Duplizieren
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        pushUndo();
                        setSubtitles((prev) => prev.filter((s) => s.id !== sub.id));
                        setSelectedSubId(null);
                        setContextMenu(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Untertitel löschen
                    </button>
                  </>
                );
              })()}
            </div>
          )}
        </>
      )}
    </div>
  );
}
