import type {ToolTabId} from '../shared/types';

export interface CommandModuleDefinition {
  id: ToolTabId;
  label: string;
  shortLabel: string;
  description: string;
  engineHint: string;
  supportedTargets: ('web-express' | 'tauri-rust' | 'electron-ipc')[];
}

export const COMMAND_MODULES: CommandModuleDefinition[] = [
  {
    id: 'converter',
    label: 'Audio / Video Konverter',
    shortLabel: 'Konverter',
    description: 'MP4 zu MP3, Container-Wechsel, Codec- & Auflösungswandlung im Batch.',
    engineHint: 'FFmpeg Transcoder',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'audio-editor',
    label: 'Audio Studio',
    shortLabel: 'Audio Editor',
    description: 'Schnitt, Verstärkung, Hoch-/Tiefpassfilter, Normalisierung und 10-Band-EQ.',
    engineHint: 'Web Audio API + FFmpeg',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'video-editor',
    label: 'Video Schnittstudio',
    shortLabel: 'Schnittstudio',
    description: 'Simples Cutting, Transitions mit Dauer, Untertitel, Pop-up Animationen, Filter & Formate.',
    engineHint: 'Canvas Compositor + FFmpeg xfade/libass',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'image-converter',
    label: 'Bildkonverter',
    shortLabel: 'Bildkonverter',
    description: 'WebP, AVIF, PNG, JPEG, TIFF Konvertierung, Skalierung & Kompression.',
    engineHint: 'Sharp / libvips',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'youtube-downloader',
    label: 'YouTube Downloader',
    shortLabel: 'YouTube',
    description: 'Einzelvideos & komplette Playlists als MP4 (Video+Audio) oder MP3 mit Live-Fortschritt laden.',
    engineHint: 'Stream Extractor + FFmpeg',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'video-upscaler',
    label: 'Video Upscaler',
    shortLabel: 'Upscaler',
    description: 'Echtzeit WebGL2 Anime4K Vorschau mit Split-Screen & FFmpeg Export.',
    engineHint: 'WebGL2 GLSL + FFmpeg CAS',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: '3d-studio',
    label: '3D Animation Studio',
    shortLabel: '3D Studio',
    description: 'FBX/GLB/OBJ/DAE Rigs benennen, erklären, manuell/per VSCacode animieren, Shader, Materialien & Partikel.',
    engineHint: 'Three.js WebGL2 + VSCacode DSL',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
  {
    id: 'texture-generator',
    label: 'Texture Generator',
    shortLabel: 'Texturen',
    description: 'Realistic bis Anime Texturen mit True Seamless (Oben/Unten & Seite), PNG/WebP Export & Lager.',
    engineHint: '4D Torus Synthesis + Sharp Seamless',
    supportedTargets: ['web-express', 'tauri-rust', 'electron-ipc'],
  },
];
