export type ToolTabId =
  | 'converter'
  | 'audio-editor'
  | 'video-editor'
  | 'image-converter'
  | 'youtube-downloader'
  | 'video-upscaler'
  | '3d-studio';

export type RuntimeTarget = 'web-express' | 'tauri-rust' | 'electron-ipc';

export interface EngineCapabilities {
  runtime: RuntimeTarget;
  ffmpeg: boolean;
  ffprobe: boolean;
  sharp: boolean;
  youtube: boolean;
}

export interface MediaProbeInfo {
  filename: string;
  sizeBytes: number;
  durationSec: number;
  bitrateBps: number;
  formatName: string;
  hasVideo: boolean;
  hasAudio: boolean;
  video?: {
    codec: string;
    width: number;
    height: number;
    fps: number;
  };
  audio?: {
    codec: string;
    sampleRate: number;
    channels: number;
  };
}

export type MediaTargetFormat =
  | 'mp3'
  | 'wav'
  | 'flac'
  | 'aac'
  | 'ogg'
  | 'opus'
  | 'mp4'
  | 'webm'
  | 'mkv'
  | 'mov';

export interface MediaConvertOptions {
  targetFormat: MediaTargetFormat;
  audioBitrate: string;
  resolution: 'original' | '2160p' | '1080p' | '720p' | '480p';
  crf: number;
  stripAudio: boolean;
}

export interface AudioProcessOptions {
  trimStart: number;
  trimEnd: number;
  cutMode: 'keep' | 'remove';
  gainDb: number;
  normalize: boolean;
  highpassHz: number;
  lowpassHz: number;
  fadeInSec: number;
  fadeOutSec: number;
  eqBands: number[];
  outputFormat: 'mp3' | 'wav' | 'flac' | 'ogg';
  bitrate: string;
}

export type ImageTargetFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'tiff' | 'gif';

export interface ImageConvertOptions {
  targetFormat: ImageTargetFormat;
  quality: number;
  width?: number;
  height?: number;
  scalePercent?: number;
  grayscale: boolean;
  stripMetadata: boolean;
  rotate: 0 | 90 | 180 | 270;
}

export interface YoutubeFormatOption {
  itag: number;
  label: string;
  container: string;
  qualityLabel: string;
  hasVideo: boolean;
  hasAudio: boolean;
  approxSizeBytes?: number;
}

export interface YoutubeVideoInfo {
  videoId: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
  viewCount: string;
  formats: YoutubeFormatOption[];
}

export type UpscaleMode =
  | 'anime4k_a'
  | 'anime4k_b'
  | 'anime4k_c'
  | 'realesrgan_crisp'
  | 'pixel_hqx';

export type UpscaleScale = '2x' | '1080p' | '2160p';

export interface VideoUpscaleOptions {
  mode: UpscaleMode;
  scale: UpscaleScale;
  sharpness: number;
  denoise: number;
  lineWeight: number;
  codec: 'h264' | 'h265';
  crf: number;
}

// --- Video Schnittstudio (Simple Video Editor) ---

export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:5' | '21:9';
export type VideoFitMode = 'contain' | 'cover' | 'blur-bg';

export type TransitionType =
  | 'none'
  | 'fade'
  | 'fadeblack'
  | 'wipeleft'
  | 'wiperight'
  | 'slideleft'
  | 'slideup'
  | 'smoothleft'
  | 'circleopen';

export type PopupAnimation = 'pop' | 'slide-up' | 'fade' | 'zoom-pulse' | 'typewriter';

export type VideoFilterPreset =
  | 'none'
  | 'noir'
  | 'cinema-warm'
  | 'crisp-cool'
  | 'vintage'
  | 'high-contrast';

export type EditorTrackKind = 'video' | 'audio';

export interface EditorTrackSpec {
  id: string;
  kind: EditorTrackKind;
  name: string;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  visible: boolean;
}

export interface EditorClipSpec {
  id: string;
  trackId: string;
  fileIndex: number;
  label: string;
  startSec: number;
  trimStart: number;
  trimEnd: number;
  speed: number; // 0.5 to 2.0
  volume: number; // 0 to 2.0
  muted: boolean;
  opacity: number; // 0.1 to 1.0
  scalePct: number; // 20 to 100
  xPct: number; // 0 to 100 (center X)
  yPct: number; // 0 to 100 (center Y)
  transitionOut: TransitionType;
  transitionDuration: number; // seconds, 0.15 to 2.5
}

export interface EditorAudioClipSpec {
  id: string;
  trackId: string;
  fileIndex: number;
  label: string;
  startSec: number;
  trimStart: number;
  trimEnd: number;
  speed: number;
  volume: number; // 0 to 2.0
  muted: boolean;
  fadeInSec: number;
  fadeOutSec: number;
}

export interface EditorSubtitleSpec {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  style: 'classic' | 'box' | 'minimal';
  fontSize: number;
}

export interface EditorPopupSpec {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  xPct: number;
  yPct: number;
  animation: PopupAnimation;
  animDuration: number;
  fontSize: number;
  theme: 'inverted' | 'dark-box' | 'clean-white' | 'accent-red';
}

export interface VideoEditFilterSettings {
  preset: VideoFilterPreset;
  brightness: number;
  contrast: number;
  saturation: number;
  sharpness: number;
  vignette: number;
}

export interface VideoEditProjectPayload {
  aspectRatio: VideoAspectRatio;
  fitMode: VideoFitMode;
  qualityTier: '720p' | '1080p';
  fps: 24 | 30 | 60;
  filter: VideoEditFilterSettings;
  tracks: EditorTrackSpec[];
  clips: EditorClipSpec[];
  audioClips: EditorAudioClipSpec[];
  subtitles: EditorSubtitleSpec[];
  popups: EditorPopupSpec[];
}

// --- 3D Animation Studio (Rig Mapping, Shader, Particles & LLM Script DSL) ---

export type StudioShaderMode = 'pbr' | 'cel' | 'rim' | 'clay' | 'xray' | 'wireframe';

export type ScriptEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'bounce';

export type ParticlePreset = 'sparks' | 'smoke' | 'aura' | 'ember' | 'snow';

export interface RigBoneMapping {
  id: string;
  rawName: string;
  semanticName: string;
  description: string;
  parentRawName: string | null;
  depth: number;
  axisHint?: string;
}

export interface ScriptKeyframe {
  t: number; // seconds from 0 to durationSec
  rot?: [number, number, number]; // relative Euler degrees [rx, ry, rz] from rest pose
  pos?: [number, number, number]; // relative position offset [dx, dy, dz]
  scale?: [number, number, number]; // multiplier [sx, sy, sz]
}

export interface ScriptBoneTrack {
  target: string; // semanticName or rawName
  easing?: ScriptEasing;
  keyframes: ScriptKeyframe[];
}

export interface ScriptParticleCue {
  id?: string;
  t: number;
  target: string; // 'world' or semanticName/rawName
  preset: ParticlePreset;
  count: number;
  color: string;
  size?: number;
  speed?: number;
  gravity?: number;
  lifetime?: number;
}

export interface RigAnimationScript {
  name: string;
  durationSec: number;
  loop: boolean;
  tracks: ScriptBoneTrack[];
  particles: ScriptParticleCue[];
}

export interface ParticleEmitterConfig {
  id: string;
  name: string;
  target: string;
  preset: ParticlePreset;
  active: boolean;
  rate: number; // particles per second when continuous
  burstCount: number;
  color: string;
  size: number;
  speed: number;
  gravity: number;
  lifetime: number;
}

export interface AiAnimateRigRequest {
  prompt: string;
  durationSec: number;
  loop: boolean;
  modelLabel: string;
  rigMappings: Array<{
    semanticName: string;
    rawName: string;
    description: string;
    parentRawName: string | null;
  }>;
  currentScript?: RigAnimationScript;
}

export interface AiAnimateRigResponse {
  script: RigAnimationScript;
  notes: string;
}

