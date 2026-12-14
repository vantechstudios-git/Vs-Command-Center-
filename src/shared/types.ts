export type ToolTabId =
  | 'converter'
  | 'audio-editor'
  | 'video-editor'
  | 'image-converter'
  | 'youtube-downloader'
  | 'video-upscaler'
  | '3d-studio'
  | 'texture-generator';

export type RuntimeTarget = 'web-express' | 'tauri-rust' | 'electron-ipc';

export type GpuPreference = 'auto' | 'nvenc' | 'amf' | 'qsv' | 'videotoolbox' | 'cpu';

export interface GpuVendorSupport {
  available: boolean;
  h264: boolean;
  h265: boolean;
}

export interface GpuAccelerationInfo {
  available: boolean;
  recommended: GpuPreference;
  activeLabel: string;
  ffmpegHasHwEncoders: boolean;
  nvidia: GpuVendorSupport;
  amd: GpuVendorSupport;
  intel: GpuVendorSupport;
  apple: GpuVendorSupport;
  vaapi: GpuVendorSupport;
  gpuFilters?: {
    cudaScale: boolean;
    openclScale?: boolean;
    openclUnsharp: boolean;
    qsvVpp: boolean;
    zscale?: boolean;
  };
}

export interface RenderJobProgress {
  jobId: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  phaseLabel: string;
  progressPct: number;
  encoderUsed?: string;
  fps?: number;
  speed?: string;
  etaSec?: number;
  elapsedSec?: number;
  totalDurationSec?: number;
  outputSizeBytes?: number;
  filename?: string;
  downloadUrl?: string;
  error?: string;
}

export interface TransferProgress {
  phase: 'uploading' | 'processing' | 'downloading';
  pct: number;
  label: string;
  jobId?: string;
  encoderUsed?: string;
  fps?: number;
  speed?: string;
  etaSec?: number;
  elapsedSec?: number;
}

export interface EngineCapabilities {
  runtime: RuntimeTarget;
  ffmpeg: boolean;
  ffprobe: boolean;
  sharp: boolean;
  youtube: boolean;
  ytDlp?: boolean;
  gpu?: GpuAccelerationInfo;
  maxFileBytes?: number;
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
  gpuPreference?: GpuPreference;
}

export interface AudioProcessOptions {
  trimStart: number;
  trimEnd: number;
  cutMode: 'keep' | 'remove';
  gainDb: number;
  normalize: boolean;
  preventClipping: boolean;
  compressor: boolean;
  mono: boolean;
  playbackSpeed: number;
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
  needsMux?: boolean;
  approxSizeBytes?: number;
}

export interface YoutubeVideoInfo {
  videoId: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
  viewCount: string;
  ffmpegAvailable?: boolean;
  ytDlpAvailable?: boolean;
  formats: YoutubeFormatOption[];
}

export interface YoutubePlaylistVideo {
  videoId: string;
  url: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string;
  index: number;
}

export interface YoutubePlaylistInfo {
  playlistId: string;
  url: string;
  title: string;
  author: string;
  thumbnailUrl: string;
  videoCount: number;
  videos: YoutubePlaylistVideo[];
}

export type YoutubeJobStatus =
  | 'queued'
  | 'downloading'
  | 'muxing'
  | 'transcoding'
  | 'ready'
  | 'saving'
  | 'done'
  | 'error'
  | 'cancelled';

export interface YoutubeJobProgress {
  jobId: string;
  status: YoutubeJobStatus;
  phaseLabel: string;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBps?: number;
  engine?: string;
  filename?: string;
  error?: string;
}

export type UpscaleMode =
  | 'anime4k_a'
  | 'anime4k_b'
  | 'anime4k_c'
  | 'realesrgan_crisp'
  | 'pixel_hqx';

export type UpscaleScale = '2x' | '1080p' | '2160p';
export type UpscaleSpeedProfile = 'fast' | 'balanced' | 'quality';

export interface VideoUpscaleOptions {
  mode: UpscaleMode;
  scale: UpscaleScale;
  sharpness: number;
  denoise: number;
  lineWeight: number;
  codec: 'h264' | 'h265';
  crf: number;
  gpuPreference?: GpuPreference;
  speedProfile?: UpscaleSpeedProfile;
}

// --- Video Schnittstudio (Simple Video Editor) ---

export type VideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:5' | '21:9';
export type VideoFitMode = 'contain' | 'cover' | 'blur-bg';

export type TransitionType =
  | 'none'
  | 'fade'
  | 'fadeblack'
  | 'fadewhite'
  | 'dissolve'
  | 'hblur'
  | 'fadegrays'
  | 'slideleft'
  | 'slideright'
  | 'slideup'
  | 'slidedown'
  | 'smoothleft'
  | 'smoothright'
  | 'coverleft'
  | 'coverright'
  | 'revealleft'
  | 'wipeleft'
  | 'wiperight'
  | 'wipeup'
  | 'wipedown'
  | 'diagtl'
  | 'diagbr'
  | 'circleopen'
  | 'circleclose'
  | 'horzopen'
  | 'vertopen'
  | 'radial'
  | 'zoomin'
  | 'pixelize'
  | 'squeezeh'
  | 'squeezev'
  | 'hlwind'
  | 'hrwind';

export type ClipMotionAnimation =
  | 'none'
  | 'fly-left'
  | 'fly-right'
  | 'fly-top'
  | 'fly-bottom'
  | 'slide-fade-left'
  | 'slide-fade-right'
  | 'slide-fade-up'
  | 'slide-fade-down'
  | 'zoom-in'
  | 'zoom-out'
  | 'pop-bounce'
  | 'drop-in'
  | 'spin-in'
  | 'fade';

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
  scalePct: number; // 10 to 300
  xPct: number; // -100 to 200 (center X)
  yPct: number; // -100 to 200 (center Y)
  rotationDeg?: number; // -180 to 180
  transitionOut: TransitionType;
  transitionDuration: number; // seconds, 0.15 to 2.5
  animIn?: ClipMotionAnimation;
  animInDuration?: number; // seconds, 0.15 to 2.0
  animOut?: ClipMotionAnimation;
  animOutDuration?: number; // seconds, 0.15 to 2.0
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
  qualityTier: '720p' | '1080p' | '2160p';
  fps: 24 | 30 | 60;
  codec?: 'h264' | 'h265';
  gpuPreference?: GpuPreference;
  filter: VideoEditFilterSettings;
  tracks: EditorTrackSpec[];
  clips: EditorClipSpec[];
  audioClips: EditorAudioClipSpec[];
  subtitles: EditorSubtitleSpec[];
  popups: EditorPopupSpec[];
}

// --- 3D Animation Studio (Rig Mapping, Shader, Particles & LLM Script DSL) ---

export type StudioShaderMode = 'pbr' | 'cel' | 'rim' | 'clay' | 'xray' | 'wireframe';

export type ScriptEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'bounce' | 'smooth';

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

export type TempObjectShape = 'sphere' | 'box' | 'cylinder' | 'cone' | 'torus' | 'icosahedron';

export type SwarmShape = 'sphere' | 'bullet' | 'box' | 'cone' | 'icosahedron';
export type SwarmHitBehavior = 'none' | 'ricochet' | 'shatter' | 'both';
export type SwarmCollideTarget = 'none' | 'ground' | 'A' | 'B' | 'AB';
export type SwarmPattern = 'stream' | 'burst' | 'rain' | 'ring';

export interface ScriptActorPlacement {
  pos: [number, number, number];
  rotYDeg?: number;
  face?: 'A' | 'B';
}

export interface ScriptSceneLayout {
  dist?: number; // base distance between Model A and Model B in meters
  actorA?: ScriptActorPlacement;
  actorB?: ScriptActorPlacement;
}

export interface ScriptTempObjectCue {
  id: string;
  shape: TempObjectShape;
  tStart: number;
  tEnd: number;
  anchor: string; // 'world' or 'A.rechte_hand', 'B.brustkorb', etc.
  offset?: [number, number, number];
  radius: number;
  scaleStart?: [number, number, number];
  scaleEnd?: [number, number, number];
  opacityStart?: number;
  opacityEnd?: number;
  color: string;
  colorEnd?: string;
  emissiveIntensity?: number;
  velocity?: [number, number, number];
  gravity?: number;
  rotDeg?: [number, number, number];
  spinDegPerSec?: [number, number, number];
  wireframe?: boolean;
  additive?: boolean;
  count?: number;
  speed?: number;
  spreadDeg?: number;
}

export interface ScriptSwarmCue {
  id: string;
  shape: SwarmShape;
  tStart: number;
  tEnd: number;
  from: string; // 'world', 'A.rechte_hand', '@x,y,z'
  fromOffset?: [number, number, number];
  to: string; // 'A', 'B', 'A.brustkorb', 'outward', '@x,y,z'
  toOffset?: [number, number, number];
  pattern: SwarmPattern;
  count: number;
  speed: number;
  radius: number;
  spreadDeg: number;
  gravity: number;
  hit: SwarmHitBehavior;
  collide: SwarmCollideTarget;
  color: string;
  emissiveIntensity?: number;
  lifetime: number;
  shardsPerHit: number;
  restitution: number;
}

export interface RigAnimationScript {
  name: string;
  durationSec: number;
  loop: boolean;
  smoothing?: number; // 0..1 keyframe sequence spline smoothing (default 0.85)
  layout?: ScriptSceneLayout;
  tracks: ScriptBoneTrack[];
  particles: ScriptParticleCue[];
  objects?: ScriptTempObjectCue[];
  swarms?: ScriptSwarmCue[];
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

// --- 3D Studio Material Support ---

export type StudioTextureMapType = 'albedo' | 'bump' | 'roughness' | 'emissive';

export interface StudioMaterialSlotInfo {
  key: string; // '__all__' or material uuid / index key
  name: string;
  meshCount: number;
  color: string;
  roughness: number;
  metalness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
  doubleSided: boolean;
  repeatU: number;
  repeatV: number;
  offsetU: number;
  offsetV: number;
  hasAlbedoMap: boolean;
  hasBumpMap: boolean;
  hasRoughnessMap: boolean;
  hasEmissiveMap: boolean;
}

export interface StudioMaterialPatch {
  color?: string;
  roughness?: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  doubleSided?: boolean;
  repeatU?: number;
  repeatV?: number;
  offsetU?: number;
  offsetV?: number;
  albedoDataUrl?: string | null;
  bumpDataUrl?: string | null;
  roughnessDataUrl?: string | null;
  emissiveDataUrl?: string | null;
}

// --- Texture Generator & Lager ---

export type TextureStyle = 'realistic' | 'stylized' | 'cartoon' | 'anime';

export type TexturePattern =
  | 'auto'
  | 'stone_brick'
  | 'wood_planks'
  | 'metal_scifi'
  | 'cyber_circuit'
  | 'hex_honeycomb'
  | 'fabric_weave'
  | 'organic_scales'
  | 'terrain_rock'
  | 'energy_marble'
  | 'stained_glass'
  | 'asphalt_road'
  | 'ice_crystal'
  | 'ceramic_tile'
  | 'abstract_noise';

export type TextureOverlayLayer =
  | 'moss'
  | 'rust'
  | 'cracks'
  | 'gold_kintsugi'
  | 'wet'
  | 'snow'
  | 'scratches'
  | 'dirt'
  | 'rivets'
  | 'glow_veins'
  | 'runes'
  | 'petals'
  | 'stripes'
  | 'stars';

export type TextureNormalFormat = 'opengl' | 'directx';

export type UnityPbrPreset = 'urp_standard' | 'hdrp' | 'all_maps';

export type TextureExportFormat = 'png' | 'webp';

export type TextureGeneratorKernel =
  | 'soil_organic'
  | 'voronoi_cells'
  | 'blocks_grid'
  | 'fibers_grain'
  | 'geometric_pattern'
  | 'grass_tufts'
  | 'pebbles_scatter'
  | 'veins_cracks'
  | 'puddles_wet'
  | 'vector_stamps';

export type TextureLayerMaskMode =
  | 'full'
  | 'patches'
  | 'crevices'
  | 'peaks'
  | 'veins'
  | 'stripes';

export interface TextureLayerSpec {
  id: string;
  name: string;
  enabled: boolean;
  kernel: TextureGeneratorKernel;
  variant?: string;
  maskMode: TextureLayerMaskMode;
  coverage: number; // 0..1
  maskSoftness: number; // 0.02..0.9
  heightBlend: number; // 0..1
  scale: number; // 0.4..10
  warp: number; // 0..1
  anisotropy: number; // -1..1
  heightStrength: number; // -0.6..1.2
  colors: string[]; // 3..6 hex colors for this layer
  roughness: number; // 0.04..0.98
  metallic: number; // 0..1
  emissive: number; // 0..2
  seedOffset: number;
}

export interface TexturePromptAnalysis {
  baseMaterial: string;
  baseMaterialLabel: string;
  clauses: string[];
  detectedColors: {name: string; hex: string; role: string}[];
  activeLayers: TextureOverlayLayer[];
  layerSummaries: {name: string; kernel: TextureGeneratorKernel; maskMode: TextureLayerMaskMode; colors: string[]}[];
  traits: string[];
  hasEmissive: boolean;
  metallicHint: number;
  roughnessHint: number;
  summary: string;
}

export interface TextureGenerateOptions {
  prompt: string;
  style: TextureStyle;
  styleBlend: number; // 0..100
  /** Kept optional for backwards compatibility; 'auto' compiles fresh from prompt */
  pattern?: TexturePattern;
  /** Optional explicit composable layer graph. If provided, renders these exact layers instead of compiling from prompt. */
  layers?: TextureLayerSpec[];
  resolution: 512 | 1024 | 2048;
  seamless: boolean;
  seed: number;
  scale: number;
  detail: number;
  /** Optional global palette override (up to 8 hex colors) */
  palette?: string[];
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  overlays?: TextureOverlayLayer[];
  manualOverlaysOnly?: boolean;
  normalFormat?: TextureNormalFormat;
  normalStrength?: number; // 0.3..3.0
  metallicBoost?: number; // -1..1 offset
  roughnessOffset?: number; // -0.5..0.5 offset
  weathering?: number; // 0..1
  emissiveIntensity?: number; // 0..2
  exportFormat: TextureExportFormat;
  webpQuality: number;
}

export interface TextureFromImageOptions {
  style: TextureStyle;
  styleBlend: number;
  resolution: 512 | 1024 | 2048;
  seamless: boolean;
  blendWidthPct: number;
  normalFormat?: TextureNormalFormat;
  normalStrength?: number;
  exportFormat: TextureExportFormat;
  webpQuality: number;
}

export interface TextureGenerateResponse {
  albedoDataUrl: string;
  /** Backwards-compatible alias for normalDataUrl */
  bumpDataUrl: string;
  normalDataUrl: string;
  roughnessDataUrl: string;
  metallicDataUrl: string;
  aoDataUrl: string;
  heightDataUrl: string;
  emissiveDataUrl: string;
  hasEmissive: boolean;
  /** Unity Standard / URP packed RGBA (R=Metallic, A=Smoothness) */
  unityMetallicSmoothnessDataUrl: string;
  /** Unity HDRP packed RGBA (R=Metallic, G=AO, B=Detail/Height, A=Smoothness) */
  unityMaskMapDataUrl: string;
  width: number;
  height: number;
  format: TextureExportFormat;
  seamless: boolean;
  style: TextureStyle;
  normalFormat: TextureNormalFormat;
  promptNotes?: string;
  promptAnalysis: TexturePromptAnalysis;
  /** Compiled or rendered layer graph so the UI can inspect & tweak every layer live */
  layers: TextureLayerSpec[];
  palette: string[];
  resolvedColors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

export interface TexturePackExportRequest {
  name: string;
  preset: UnityPbrPreset;
  format: TextureExportFormat;
  webpQuality: number;
  normalFormat: TextureNormalFormat;
  albedoDataUrl: string;
  normalDataUrl: string;
  roughnessDataUrl: string;
  metallicDataUrl: string;
  aoDataUrl: string;
  heightDataUrl: string;
  emissiveDataUrl?: string;
  hasEmissive?: boolean;
  unityMetallicSmoothnessDataUrl: string;
  unityMaskMapDataUrl: string;
}

export interface TextureLagerEntry {
  id: string;
  name: string;
  prompt: string;
  style: TextureStyle;
  pattern: TexturePattern | 'custom-image';
  seamless: boolean;
  resolution: number;
  format: TextureExportFormat;
  albedoDataUrl: string;
  bumpDataUrl?: string;
  normalDataUrl?: string;
  roughnessDataUrl?: string;
  metallicDataUrl?: string;
  aoDataUrl?: string;
  heightDataUrl?: string;
  emissiveDataUrl?: string;
  hasEmissive?: boolean;
  unityMetallicSmoothnessDataUrl?: string;
  unityMaskMapDataUrl?: string;
  palette?: string[];
  createdAt: number;
}

// --- Electron Desktop Bridge (Frameless Window + Native Lager) ---

export interface ElectronAppInfo {
  version: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  lagerDir: string;
  serverPort: number;
}

export interface ElectronBridgeAPI {
  readonly isElectron: boolean;
  readonly platform: string;
  windowControls: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<boolean>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    onMaximizedChange: (cb: (maximized: boolean) => void) => () => void;
  };
  app: {
    getInfo: () => Promise<ElectronAppInfo>;
    openExternal: (url: string) => Promise<void>;
  };
  lager: {
    list: () => Promise<TextureLagerEntry[]>;
    save: (entry: TextureLagerEntry) => Promise<void>;
    remove: (id: string) => Promise<void>;
    openFolder: () => Promise<void>;
  };
}

