import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {
  AlertCircle,
  Archive,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Grid2x2,
  Grid3x3,
  Layers,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCw,
  Send,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  TextureExportFormat,
  TextureGenerateResponse,
  TextureGeneratorKernel,
  TextureLagerEntry,
  TextureLayerMaskMode,
  TextureLayerSpec,
  TextureNormalFormat,
  TextureStyle,
  UnityPbrPreset,
} from '../shared/types';
import {triggerBlobDownload} from '../utils/formatters';
import {
  deleteTextureFromLager,
  isElectronLagerActive,
  listLagerTextures,
  openElectronLagerFolder,
  queueTextureFor3DStudio,
  saveTextureToLager,
} from '../utils/textureLager';

interface TextureGeneratorTabProps {
  onOpen3DStudio?: () => void;
}

type PreviewLayout = '1x1' | '2x2' | '3x3' | '3d';
type MapChannel =
  | 'albedo'
  | 'normal'
  | 'roughness'
  | 'metallic'
  | 'ao'
  | 'height'
  | 'emissive'
  | 'unity_mask';
type SourceMode = 'procedural' | 'image';
type PreviewShape = 'sphere' | 'box' | 'cylinder' | 'plane';

const STYLE_STOPS: Array<{id: TextureStyle; label: string; blend: number; hint: string}> = [
  {id: 'realistic', label: 'Realistic PBR', blend: 0, hint: 'Physische Mikro-Details & echte Lichtreaktion'},
  {id: 'stylized', label: 'Stylized', blend: 34, hint: 'Hand-Painted Kanten & ausdrucksstarke Tiefe'},
  {id: 'cartoon', label: 'Cartoon', blend: 68, hint: 'Klare Cel-Farbstufen & kräftige Konturen'},
  {id: 'anime', label: 'Anime', blend: 100, hint: 'Leuchtende Cel-Bänder & feine Lineart-Akzente'},
];

const KERNEL_LABELS: Record<TextureGeneratorKernel, string> = {
  soil_organic: 'Organisch (Erde / Stein / Moos / Schnee)',
  grass_tufts: 'Grasstücke & Halme (Büschel)',
  pebbles_scatter: 'Kiesel & Steinchen (Scatter)',
  voronoi_cells: 'Voronoi (Pflaster / Kristall / Glas / Schuppen)',
  blocks_grid: 'Blöcke (Ziegel / Holz / Metall / Fliesen)',
  fibers_grain: 'Fasern (Rinde / Stoff / Sand / Kratzer)',
  geometric_pattern: 'Geometrie (Platine / Hex / Streifen)',
  veins_cracks: 'Risse & Adern (Risse / Kintsugi / Magma)',
  puddles_wet: 'Regen & Pfützen (Nässe-Becken)',
  vector_stamps: 'Stempel (Blätter / Blüten / Runen / Nieten)',
};

const MASK_LABELS: Record<TextureLayerMaskMode, string> = {
  full: 'Vollfläche',
  patches: 'Flecken / Büschel',
  crevices: 'Fugen / Vertiefungen',
  peaks: 'Erhöhungen / Spitzen',
  veins: 'Risse / Adern',
  stripes: 'Streifen / Bänder',
};

const KERNEL_VARIANTS: Partial<Record<TextureGeneratorKernel, Array<{id: string; label: string}>>> = {
  soil_organic: [
    {id: 'soil', label: 'Erde / Boden'},
    {id: 'rock', label: 'Fels / Basalt'},
    {id: 'moss', label: 'Moos / Bewuchs'},
    {id: 'rust', label: 'Rost / Patina'},
    {id: 'snow', label: 'Schnee / Frost'},
    {id: 'plaster', label: 'Beton / Putz'},
    {id: 'asphalt', label: 'Asphalt / Teer'},
    {id: 'marble', label: 'Marmor / Energie'},
    {id: 'water', label: 'Wasser / Wellen'},
  ],
  voronoi_cells: [
    {id: 'cobble', label: 'Kopfstein / Naturstein'},
    {id: 'crystal', label: 'Kristall / Eis'},
    {id: 'stained_glass', label: 'Buntglas / Mosaik'},
    {id: 'scales', label: 'Schuppen / Chitin'},
  ],
  blocks_grid: [
    {id: 'bricks', label: 'Ziegel / Mauer'},
    {id: 'planks', label: 'Holzdielen'},
    {id: 'panels', label: 'Metall / Panzerung'},
    {id: 'tiles', label: 'Keramik / Fliesen'},
  ],
  fibers_grain: [
    {id: 'bark', label: 'Baumrinde'},
    {id: 'weave', label: 'Stoff / Gewebe'},
    {id: 'sand_ripples', label: 'Sanddünen'},
    {id: 'scratches', label: 'Kratzer / Abnutzung'},
  ],
  geometric_pattern: [
    {id: 'circuit', label: 'Platine / PCB'},
    {id: 'hex', label: 'Hexagon / Waben'},
    {id: 'stripes', label: 'Streifen / Hazard'},
  ],
  veins_cracks: [
    {id: 'cracks', label: 'Dunkle Risse'},
    {id: 'kintsugi', label: 'Gold-Kintsugi'},
    {id: 'glow_cracks', label: 'Glühende Magma / Neon-Risse'},
  ],
  vector_stamps: [
    {id: 'leaves', label: 'Blätter / Laub'},
    {id: 'petals', label: 'Blüten / Sakura'},
    {id: 'runes', label: 'Runen / Glyphen'},
    {id: 'rivets', label: 'Nieten / Bolzen'},
    {id: 'stars', label: 'Sterne / Glitzer'},
  ],
};

const QUICK_ADD_LAYERS: Array<{label: string; template: Omit<TextureLayerSpec, 'id' | 'seedOffset'>}> = [
  {
    label: '+ Grasstücke',
    template: {
      name: 'Grasstücke & Halme',
      enabled: true,
      kernel: 'grass_tufts',
      variant: 'tufts',
      maskMode: 'patches',
      coverage: 0.48,
      maskSoftness: 0.14,
      heightBlend: 0.78,
      scale: 1.0,
      warp: 0.35,
      anisotropy: 0,
      heightStrength: 0.68,
      colors: ['#1a3512', '#356820', '#5a942c', '#8eb83c'],
      roughness: 0.76,
      metallic: 0,
      emissive: 0,
    },
  },
  {
    label: '+ Kiesel',
    template: {
      name: 'Kiesel & Steinchen',
      enabled: true,
      kernel: 'pebbles_scatter',
      variant: 'pebbles',
      maskMode: 'patches',
      coverage: 0.36,
      maskSoftness: 0.12,
      heightBlend: 0.85,
      scale: 1.1,
      warp: 0.25,
      anisotropy: 0,
      heightStrength: 0.7,
      colors: ['#2e2c2a', '#63605b', '#8d8880', '#b5afa6'],
      roughness: 0.78,
      metallic: 0.04,
      emissive: 0,
    },
  },
  {
    label: '+ Moos',
    template: {
      name: 'Moos & Bewuchs',
      enabled: true,
      kernel: 'soil_organic',
      variant: 'moss',
      maskMode: 'crevices',
      coverage: 0.45,
      maskSoftness: 0.2,
      heightBlend: 0.72,
      scale: 1.35,
      warp: 0.45,
      anisotropy: 0,
      heightStrength: 0.42,
      colors: ['#193014', '#386327', '#5a8c38', '#83ab49'],
      roughness: 0.89,
      metallic: 0,
      emissive: 0,
    },
  },
  {
    label: '+ Regen-Pfützen',
    template: {
      name: 'Regen & Pfützen',
      enabled: true,
      kernel: 'puddles_wet',
      variant: 'puddles',
      maskMode: 'crevices',
      coverage: 0.45,
      maskSoftness: 0.16,
      heightBlend: 0.65,
      scale: 0.9,
      warp: 0.35,
      anisotropy: 0,
      heightStrength: -0.1,
      colors: ['#0f172a', '#1e293b', '#475569'],
      roughness: 0.04,
      metallic: 0.08,
      emissive: 0,
    },
  },
  {
    label: '+ Risse',
    template: {
      name: 'Risse & Brüche',
      enabled: true,
      kernel: 'veins_cracks',
      variant: 'cracks',
      maskMode: 'veins',
      coverage: 0.36,
      maskSoftness: 0.08,
      heightBlend: 0.85,
      scale: 1.0,
      warp: 0.38,
      anisotropy: 0,
      heightStrength: -0.5,
      colors: ['#0c0d10', '#1e2026', '#3a3e47'],
      roughness: 0.95,
      metallic: 0,
      emissive: 0,
    },
  },
  {
    label: '+ Kintsugi Gold',
    template: {
      name: 'Gold-Kintsugi',
      enabled: true,
      kernel: 'veins_cracks',
      variant: 'kintsugi',
      maskMode: 'veins',
      coverage: 0.36,
      maskSoftness: 0.08,
      heightBlend: 0.8,
      scale: 1.0,
      warp: 0.35,
      anisotropy: 0,
      heightStrength: 0.15,
      colors: ['#9e6d10', '#d9a421', '#f7cb4d', '#fff0a8'],
      roughness: 0.16,
      metallic: 0.96,
      emissive: 0,
    },
  },
  {
    label: '+ Rost',
    template: {
      name: 'Rost & Patina',
      enabled: true,
      kernel: 'soil_organic',
      variant: 'rust',
      maskMode: 'patches',
      coverage: 0.4,
      maskSoftness: 0.22,
      heightBlend: 0.62,
      scale: 1.15,
      warp: 0.4,
      anisotropy: 0,
      heightStrength: 0.25,
      colors: ['#4a1f0f', '#9c431c', '#c96624', '#e08d38'],
      roughness: 0.91,
      metallic: 0.04,
      emissive: 0,
    },
  },
  {
    label: '+ Schnee',
    template: {
      name: 'Schnee & Frost',
      enabled: true,
      kernel: 'soil_organic',
      variant: 'snow',
      maskMode: 'peaks',
      coverage: 0.42,
      maskSoftness: 0.25,
      heightBlend: 0.72,
      scale: 1.0,
      warp: 0.3,
      anisotropy: 0,
      heightStrength: 0.48,
      colors: ['#b6d2e8', '#dcebf7', '#f0f7fc', '#ffffff'],
      roughness: 0.48,
      metallic: 0.02,
      emissive: 0,
    },
  },
  {
    label: '+ Blätter',
    template: {
      name: 'Herbstblätter / Laub',
      enabled: true,
      kernel: 'vector_stamps',
      variant: 'leaves',
      maskMode: 'patches',
      coverage: 0.42,
      maskSoftness: 0.12,
      heightBlend: 0.8,
      scale: 1.0,
      warp: 0.2,
      anisotropy: 0,
      heightStrength: 0.35,
      colors: ['#3f2612', '#8f4719', '#c46c22', '#527a2c'],
      roughness: 0.68,
      metallic: 0,
      emissive: 0,
    },
  },
  {
    label: '+ Neon-Runen',
    template: {
      name: 'Leuchtende Runen',
      enabled: true,
      kernel: 'vector_stamps',
      variant: 'runes',
      maskMode: 'patches',
      coverage: 0.48,
      maskSoftness: 0.05,
      heightBlend: 0.85,
      scale: 1.0,
      warp: 0,
      anisotropy: 0,
      heightStrength: 0.35,
      colors: ['#0284c7', '#38bdf8', '#e0f2fe'],
      roughness: 0.22,
      metallic: 0.72,
      emissive: 1.25,
    },
  },
];

// Prompt inspiration pills — NEVER lock any preset dropdown! They only write a prompt and compile fresh.
const EXAMPLE_PROMPTS: Array<{label: string; prompt: string; style?: TextureStyle}> = [
  {
    label: 'Erde + Grasstücke',
    prompt: 'Braune Erde mit Grasstücken und kleinen grauen Kieseln',
    style: 'realistic',
  },
  {
    label: 'Waldboden + Laub + Pfützen',
    prompt: 'Feuchter dunkler Waldboden mit Herbstblättern, grünem Moos und Regen-Pfützen',
    style: 'realistic',
  },
  {
    label: 'Ziegel + Putz + Moos',
    prompt: 'Alte rote Ziegelmauer mit abblätterndem weißem Putz und grünem Moos in den Fugen',
    style: 'realistic',
  },
  {
    label: 'Schnee + Steine + trockenes Gras',
    prompt: 'Weißer Schnee mit dunklen Steinen, vereisten Pfützen und trockenen Grashalmen',
    style: 'realistic',
  },
  {
    label: 'Cyber-Platine + Regen',
    prompt: 'Cyberpunk-Platine in dunkelblau mit leuchtend cyan und magenta Datenbahnen, goldenen Kontakten und Regen-Pfützen',
    style: 'realistic',
  },
  {
    label: 'Kintsugi Marmor',
    prompt: 'Polierter tiefschwarzer Marmor mit metallisch goldenen Kintsugi-Rissen',
    style: 'realistic',
  },
  {
    label: 'Basalt + Magma-Risse',
    prompt: 'Schwarzer Vulkan-Basalt mit glühend orangenen Magma-Rissen',
    style: 'realistic',
  },
  {
    label: 'Buntglas (6 Farben)',
    prompt: 'Leuchtendes Kathedralen-Buntglas in blau, rubinrot, gold, smaragdgrün, violett und cyan',
    style: 'stylized',
  },
  {
    label: 'Teich + Kirschblüten',
    prompt: 'Smaragdgrünes türkises Wasser mit rosa und weißen Kirschblüten',
    style: 'anime',
  },
  {
    label: 'Sci-Fi Panzer + Rost + Streifen',
    prompt: 'Dunkelgraue Sci-Fi Panzerung mit Nieten, Rost, Kratzern und gelben Warnstreifen',
    style: 'realistic',
  },
];

const CHANNEL_BUTTONS: Array<{id: MapChannel; label: string; hint: string}> = [
  {id: 'albedo', label: 'Albedo', hint: 'BaseColor (sRGB)'},
  {id: 'normal', label: 'Normal', hint: 'Tangent-Space Relief'},
  {id: 'roughness', label: 'Roughness', hint: 'Rauheit (Schwarz=Glanz)'},
  {id: 'metallic', label: 'Metallic', hint: 'Metall-Maske (Weiß=Metall)'},
  {id: 'ao', label: 'AO', hint: 'Ambient Occlusion'},
  {id: 'height', label: 'Height', hint: 'Displacement / Tiefe'},
  {id: 'emissive', label: 'Emissive', hint: 'Selbstleuchtend / Glow'},
  {id: 'unity_mask', label: 'Unity Mask', hint: 'HDRP RGBA (M/AO/H/S)'},
];

function createShapeGeometry(shape: PreviewShape): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  switch (shape) {
    case 'box':
      geo = new THREE.BoxGeometry(1.75, 1.75, 1.75, 32, 32, 32);
      break;
    case 'cylinder':
      geo = new THREE.CylinderGeometry(1.0, 1.0, 1.9, 64, 32);
      break;
    case 'plane':
      geo = new THREE.PlaneGeometry(2.3, 2.3, 64, 64);
      break;
    case 'sphere':
    default:
      geo = new THREE.SphereGeometry(1.22, 72, 72);
      break;
  }
  const uv = geo.attributes.uv;
  if (uv) {
    geo.setAttribute('uv2', new THREE.BufferAttribute(uv.array, 2));
  }
  return geo;
}

export function TextureGeneratorTab({onOpen3DStudio}: TextureGeneratorTabProps) {
  const [sourceMode, setSourceMode] = useState<SourceMode>('procedural');
  const [prompt, setPrompt] = useState(EXAMPLE_PROMPTS[0].prompt);
  const [style, setStyle] = useState<TextureStyle>('realistic');
  const [styleBlend, setStyleBlend] = useState<number>(0);
  const [resolution, setResolution] = useState<512 | 1024 | 2048>(1024);
  const [seamless, setSeamless] = useState<boolean>(true);
  const [seed, setSeed] = useState<number>(42);
  const [scale, setScale] = useState<number>(3);
  const [detail, setDetail] = useState<number>(0.72);
  const [exportFormat, setExportFormat] = useState<TextureExportFormat>('png');
  const [webpQuality, setWebpQuality] = useState<number>(92);

  // Live Composable Layer Graph!
  const [layers, setLayers] = useState<TextureLayerSpec[]>([]);
  const [layersDirty, setLayersDirty] = useState<boolean>(false);
  const [expandedLayerId, setExpandedLayerId] = useState<string | null>(null);
  const [showAddLayerMenu, setShowAddLayerMenu] = useState<boolean>(false);

  // Global PBR Physics
  const [showPbrTuning, setShowPbrTuning] = useState<boolean>(false);
  const [normalFormat, setNormalFormat] = useState<TextureNormalFormat>('opengl');
  const [normalStrength, setNormalStrength] = useState<number>(1.3);
  const [metallicBoost, setMetallicBoost] = useState<number>(0);
  const [roughnessOffset, setRoughnessOffset] = useState<number>(0);
  const [emissiveIntensity, setEmissiveIntensity] = useState<number>(1.0);

  // Image-to-Seamless state
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedPreviewUrl, setUploadedPreviewUrl] = useState<string | null>(null);
  const [blendWidthPct, setBlendWidthPct] = useState<number>(24);

  // Result & Viewport state
  const [result, setResult] = useState<TextureGenerateResponse | null>(null);
  const [previewLayout, setPreviewLayout] = useState<PreviewLayout>('3d');
  const [mapChannel, setMapChannel] = useState<MapChannel>('albedo');
  const [previewShape, setPreviewShape] = useState<PreviewShape>('plane');
  const [uvRepeat, setUvRepeat] = useState<number>(2);
  const [enableDisplacement, setEnableDisplacement] = useState<boolean>(true);
  const [autoRotate3D, setAutoRotate3D] = useState<boolean>(true);

  const [generating, setGenerating] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lagerItems, setLagerItems] = useState<TextureLagerEntry[]>([]);
  const [savedFlag, setSavedFlag] = useState<boolean>(false);

  // 3D Preview Refs
  const threeHostRef = useRef<HTMLDivElement | null>(null);
  const threeStateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    mesh: THREE.Mesh;
    material: THREE.MeshStandardMaterial;
    pmrem: THREE.PMREMGenerator;
    envRT: THREE.WebGLRenderTarget;
    roomEnv: RoomEnvironment;
    loadedTextures: THREE.Texture[];
    rafId: number;
    autoRotate: boolean;
  } | null>(null);

  const refreshLager = useCallback(async () => {
    const items = await listLagerTextures();
    setLagerItems(items);
  }, []);

  useEffect(() => {
    void refreshLager();
    const handler = () => void refreshLager();
    window.addEventListener('vs-lager-updated', handler);
    return () => window.removeEventListener('vs-lager-updated', handler);
  }, [refreshLager]);

  useEffect(() => {
    return () => {
      if (uploadedPreviewUrl) URL.revokeObjectURL(uploadedPreviewUrl);
    };
  }, [uploadedPreviewUrl]);

  const handleStyleSelect = (next: TextureStyle) => {
    setStyle(next);
    const stop = STYLE_STOPS.find((s) => s.id === next);
    if (stop) setStyleBlend(stop.blend);
  };

  const handleStyleBlendChange = (val: number) => {
    setStyleBlend(val);
    if (val < 18) setStyle('realistic');
    else if (val < 52) setStyle('stylized');
    else if (val < 84) setStyle('cartoon');
    else setStyle('anime');
  };

  /**
   * Compile fresh from prompt (useCustomLayers=false) OR render the edited Layer-Stack directly (useCustomLayers=true)
   */
  const runSynthesis = useCallback(
    async (opts?: {
      useLayerStack?: boolean;
      customLayers?: TextureLayerSpec[];
      promptOverride?: string;
      styleOverride?: TextureStyle;
      seedOverride?: number;
    }) => {
      setGenerating(true);
      setError(null);
      setNotice(null);
      setSavedFlag(false);
      try {
        const effStyle = opts?.styleOverride ?? style;
        const effBlend =
          opts?.styleOverride !== undefined
            ? (STYLE_STOPS.find((s) => s.id === opts.styleOverride)?.blend ?? 0)
            : styleBlend;
        const useGraph = Boolean(opts?.useLayerStack);
        const graphLayers = opts?.customLayers ?? layers;

        const resp = await commandAdapter.generateTexture({
          prompt: opts?.promptOverride ?? prompt,
          style: effStyle,
          styleBlend: effBlend,
          pattern: 'auto',
          ...(useGraph && graphLayers.length > 0 ? {layers: graphLayers} : {}),
          resolution,
          seamless,
          seed: opts?.seedOverride ?? seed,
          scale,
          detail,
          normalFormat,
          normalStrength,
          metallicBoost,
          roughnessOffset,
          emissiveIntensity,
          exportFormat,
          webpQuality,
        });
        setResult(resp);
        if (resp.layers && resp.layers.length > 0) {
          setLayers(resp.layers);
          setLayersDirty(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Textur-Synthese fehlgeschlagen.');
      } finally {
        setGenerating(false);
      }
    },
    [
      detail,
      emissiveIntensity,
      exportFormat,
      layers,
      metallicBoost,
      normalFormat,
      normalStrength,
      prompt,
      resolution,
      roughnessOffset,
      scale,
      seamless,
      seed,
      style,
      styleBlend,
      webpQuality,
    ],
  );

  // Initial showcase synthesis on first mount
  const didInitRef = useRef(false);
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    void runSynthesis({useLayerStack: false});
  }, [runSynthesis]);

  // Layer Stack Mutations
  const updateLayer = (id: string, patch: Partial<TextureLayerSpec>) => {
    setLayers((prev) => prev.map((l) => (l.id === id ? {...l, ...patch} : l)));
    setLayersDirty(true);
  };

  const updateLayerColor = (id: string, colorIdx: number, hex: string) => {
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id ? {...l, colors: l.colors.map((c, i) => (i === colorIdx ? hex : c))} : l,
      ),
    );
    setLayersDirty(true);
  };

  const addLayerColor = (id: string) => {
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id && l.colors.length < 6 ? {...l, colors: [...l.colors, '#d4d4d8']} : l,
      ),
    );
    setLayersDirty(true);
  };

  const removeLayerColor = (id: string, colorIdx: number) => {
    setLayers((prev) =>
      prev.map((l) =>
        l.id === id && l.colors.length > 2
          ? {...l, colors: l.colors.filter((_, i) => i !== colorIdx)}
          : l,
      ),
    );
    setLayersDirty(true);
  };

  const moveLayer = (idx: number, dir: -1 | 1) => {
    setLayers((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setLayersDirty(true);
  };

  const removeLayer = (id: string) => {
    setLayers((prev) => (prev.length > 1 ? prev.filter((l) => l.id !== id) : prev));
    setLayersDirty(true);
  };

  const appendQuickLayer = (tpl: Omit<TextureLayerSpec, 'id' | 'seedOffset'>) => {
    const newId = `layer_custom_${Date.now().toString(36)}`;
    const nextLayer: TextureLayerSpec = {
      ...tpl,
      id: newId,
      seedOffset: Math.floor(Math.random() * 500) + 17,
    };
    const nextList = [...layers, nextLayer];
    setLayers(nextList);
    setExpandedLayerId(newId);
    setShowAddLayerMenu(false);
    setLayersDirty(false);
    void runSynthesis({useLayerStack: true, customLayers: nextList});
  };

  const handleGenerateFromImage = async () => {
    if (!uploadedFile) {
      setError('Bitte zuerst ein Ausgangsbild auswählen.');
      return;
    }
    setGenerating(true);
    setError(null);
    setNotice(null);
    setSavedFlag(false);
    try {
      const resp = await commandAdapter.convertImageToSeamlessTexture(uploadedFile, {
        style,
        styleBlend,
        resolution,
        seamless,
        blendWidthPct,
        normalFormat,
        normalStrength,
        exportFormat,
        webpQuality,
      });
      setResult(resp);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bildverarbeitung fehlgeschlagen.');
    } finally {
      setGenerating(false);
    }
  };

  // Three.js PBR 3D Preview Viewport
  useEffect(() => {
    if (previewLayout !== '3d' || !threeHostRef.current) return;
    const host = threeHostRef.current;
    const width = Math.max(320, host.clientWidth);
    const height = Math.max(300, host.clientHeight);

    const renderer = new THREE.WebGLRenderer({antialias: true, alpha: false, powerPreference: 'high-performance'});
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoftwareGl = /SwiftShader|llvmpipe|Software/i.test(rendererStr);

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0b0e);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.85;

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 50);
    camera.position.set(0, 1.15, 3.15);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.8;
    controls.maxDistance = 6.5;

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.25);
    keyLight.position.set(3.5, 4.5, 3.0);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.85);
    rimLight.position.set(-3.5, -1.5, -2.5);
    scene.add(rimLight);

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      normalScale: new THREE.Vector2(1.0, 1.0),
      aoMapIntensity: 0.9,
      displacementScale: 0.07,
      displacementBias: -0.035,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0,
      side: previewShape === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
    });

    const mesh = new THREE.Mesh(createShapeGeometry(previewShape), material);
    if (previewShape === 'plane') mesh.rotation.x = -Math.PI * 0.28;
    scene.add(mesh);

    const state = {
      renderer,
      scene,
      camera,
      controls,
      mesh,
      material,
      pmrem,
      envRT,
      roomEnv,
      loadedTextures: [] as THREE.Texture[],
      rafId: 0,
      autoRotate: autoRotate3D,
    };
    threeStateRef.current = state;

    const ro = new ResizeObserver(() => {
      const w = Math.max(240, host.clientWidth);
      const h = Math.max(240, host.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(host);

    const animate = () => {
      state.rafId = requestAnimationFrame(animate);
      if (state.autoRotate) {
        mesh.rotation.y += 0.004;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(state.rafId);
      ro.disconnect();
      controls.dispose();
      for (const tex of state.loadedTextures) tex.dispose();
      mesh.geometry.dispose();
      material.dispose();
      envRT.dispose();
      roomEnv.dispose();
      pmrem.dispose();
      renderer.dispose();
      host.innerHTML = '';
      threeStateRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewLayout]);

  useEffect(() => {
    if (threeStateRef.current) {
      threeStateRef.current.autoRotate = autoRotate3D;
    }
  }, [autoRotate3D]);

  useEffect(() => {
    const st = threeStateRef.current;
    if (!st) return;
    const oldGeo = st.mesh.geometry;
    st.mesh.geometry = createShapeGeometry(previewShape);
    st.mesh.rotation.x = previewShape === 'plane' ? -Math.PI * 0.28 : 0;
    st.material.side = previewShape === 'plane' ? THREE.DoubleSide : THREE.FrontSide;
    st.material.needsUpdate = true;
    oldGeo.dispose();
  }, [previewShape]);

  useEffect(() => {
    const st = threeStateRef.current;
    if (!st || !result) return;

    let cancelled = false;
    const loader = new THREE.TextureLoader();
    const maxAniso = Math.min(8, st.renderer.capabilities.getMaxAnisotropy());
    const nextTextures: THREE.Texture[] = [];

    const loadTex = (url: string | undefined, isColor: boolean): Promise<THREE.Texture | null> => {
      if (!url) return Promise.resolve(null);
      return new Promise((resolve) => {
        loader.load(
          url,
          (tex) => {
            tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            tex.wrapS = result.seamless ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
            tex.wrapT = result.seamless ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
            tex.repeat.set(uvRepeat, uvRepeat);
            tex.anisotropy = maxAniso;
            tex.needsUpdate = true;
            resolve(tex);
          },
          undefined,
          () => resolve(null),
        );
      });
    };

    void Promise.all([
      loadTex(result.albedoDataUrl, true),
      loadTex(result.normalDataUrl || result.bumpDataUrl, false),
      loadTex(result.roughnessDataUrl, false),
      loadTex(result.metallicDataUrl, false),
      loadTex(result.aoDataUrl, false),
      loadTex(result.heightDataUrl, false),
      result.hasEmissive ? loadTex(result.emissiveDataUrl, true) : Promise.resolve(null),
    ]).then(([albedoT, normalT, roughT, metalT, aoT, heightT, emissiveT]) => {
      if (cancelled || !threeStateRef.current) {
        [albedoT, normalT, roughT, metalT, aoT, heightT, emissiveT].forEach((t) => t?.dispose());
        return;
      }

      const oldTex = st.loadedTextures;
      const mat = st.material;

      [albedoT, normalT, roughT, metalT, aoT, heightT, emissiveT].forEach((t) => {
        if (t) nextTextures.push(t);
      });

      mat.map = albedoT;
      mat.normalMap = normalT;
      mat.normalScale.set(1.0, result.normalFormat === 'directx' ? -1.0 : 1.0);
      mat.roughnessMap = roughT;
      mat.roughness = roughT ? 1.0 : 0.65;
      mat.metalnessMap = metalT;
      mat.metalness = metalT ? 1.0 : 0.1;
      mat.aoMap = aoT;
      mat.aoMapIntensity = aoT ? 0.9 : 0;
      mat.displacementMap = enableDisplacement ? heightT : null;
      mat.displacementScale = enableDisplacement ? (previewShape === 'plane' ? 0.12 : 0.055) : 0;
      mat.displacementBias = enableDisplacement ? -0.03 : 0;
      mat.emissiveMap = emissiveT;
      mat.emissiveIntensity = emissiveT ? Math.max(0.85, emissiveIntensity) : 0;
      mat.needsUpdate = true;

      st.loadedTextures = nextTextures;
      oldTex.forEach((t) => t.dispose());
    });

    return () => {
      cancelled = true;
    };
  }, [result, uvRepeat, enableDisplacement, previewShape, emissiveIntensity]);

  const activeMapDataUrl = useMemo(() => {
    if (!result) return null;
    switch (mapChannel) {
      case 'normal':
        return result.normalDataUrl || result.bumpDataUrl;
      case 'roughness':
        return result.roughnessDataUrl;
      case 'metallic':
        return result.metallicDataUrl;
      case 'ao':
        return result.aoDataUrl;
      case 'height':
        return result.heightDataUrl;
      case 'emissive':
        return result.emissiveDataUrl;
      case 'unity_mask':
        return result.unityMaskMapDataUrl;
      case 'albedo':
      default:
        return result.albedoDataUrl;
    }
  }, [mapChannel, result]);

  const baseMaterialSlug = useMemo(() => {
    const raw =
      sourceMode === 'image' && uploadedFile
        ? uploadedFile.name.replace(/\.[^.]+$/, '')
        : prompt.slice(0, 32) || 'material';
    return (
      raw
        .toLowerCase()
        .replace(/[^a-z0-9äöüß]+/gi, '_')
        .replace(/^_+|_+$/g, '') || 'material'
    );
  }, [prompt, sourceMode, uploadedFile]);

  const totalLayerColors = useMemo(
    () => layers.reduce((sum, l) => sum + (l.enabled ? l.colors.length : 0), 0),
    [layers],
  );

  const handleDownloadSingleMap = async () => {
    if (!activeMapDataUrl) return;
    setExporting(true);
    setError(null);
    try {
      const res = await commandAdapter.exportTextureFile(
        activeMapDataUrl,
        mapChannel === 'albedo' || mapChannel === 'emissive' ? exportFormat : 'png',
        webpQuality,
        `${baseMaterialSlug}_${mapChannel}`,
      );
      triggerBlobDownload(res.blob, res.filename);
      setNotice(`Map „${res.filename}“ exportiert.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download fehlgeschlagen.');
    } finally {
      setExporting(false);
    }
  };

  const handleExportUnityPack = async (preset: UnityPbrPreset) => {
    if (!result) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const pack = await commandAdapter.exportTexturePack({
        name: baseMaterialSlug,
        preset,
        format: exportFormat,
        webpQuality,
        normalFormat: result.normalFormat || normalFormat,
        albedoDataUrl: result.albedoDataUrl,
        normalDataUrl: result.normalDataUrl || result.bumpDataUrl,
        roughnessDataUrl: result.roughnessDataUrl,
        metallicDataUrl: result.metallicDataUrl,
        aoDataUrl: result.aoDataUrl,
        heightDataUrl: result.heightDataUrl,
        emissiveDataUrl: result.emissiveDataUrl,
        hasEmissive: result.hasEmissive,
        unityMetallicSmoothnessDataUrl: result.unityMetallicSmoothnessDataUrl,
        unityMaskMapDataUrl: result.unityMaskMapDataUrl,
      });
      triggerBlobDownload(pack.blob, pack.filename);
      setNotice(`Unity PBR-Paket („${pack.filename}“) heruntergeladen.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unity-Pack-Export fehlgeschlagen.');
    } finally {
      setExporting(false);
    }
  };

  const handleSaveToLager = async () => {
    if (!result) return;
    const entry: TextureLagerEntry = {
      id: `tex_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name:
        sourceMode === 'image' && uploadedFile
          ? uploadedFile.name.replace(/\.[^.]+$/, '')
          : (prompt.trim() || 'PBR Material').slice(0, 46),
      prompt: sourceMode === 'image' ? 'Foto-zu-PBR' : prompt,
      style,
      pattern: sourceMode === 'image' ? 'custom-image' : 'auto',
      seamless,
      resolution: result.width,
      format: result.format,
      albedoDataUrl: result.albedoDataUrl,
      bumpDataUrl: result.normalDataUrl || result.bumpDataUrl,
      normalDataUrl: result.normalDataUrl || result.bumpDataUrl,
      roughnessDataUrl: result.roughnessDataUrl,
      metallicDataUrl: result.metallicDataUrl,
      aoDataUrl: result.aoDataUrl,
      heightDataUrl: result.heightDataUrl,
      emissiveDataUrl: result.emissiveDataUrl,
      hasEmissive: result.hasEmissive,
      unityMetallicSmoothnessDataUrl: result.unityMetallicSmoothnessDataUrl,
      unityMaskMapDataUrl: result.unityMaskMapDataUrl,
      palette: result.palette,
      createdAt: Date.now(),
    };
    await saveTextureToLager(entry);
    setSavedFlag(true);
    setNotice('Vollständiges PBR-Material im Lager gespeichert.');
    setTimeout(() => setSavedFlag(false), 2400);
  };

  const handleSendTo3D = (targetModel: 'A' | 'B') => {
    if (!result) return;
    queueTextureFor3DStudio({
      targetModel,
      name: prompt.trim().slice(0, 32) || 'PBR Textur',
      albedoDataUrl: result.albedoDataUrl,
      bumpDataUrl: result.normalDataUrl || result.bumpDataUrl,
      roughnessDataUrl: result.roughnessDataUrl,
      ...(result.hasEmissive ? {emissiveDataUrl: result.emissiveDataUrl} : {}),
      seamless: result.seamless,
    });
    setNotice(`An 3D Studio (Modell ${targetModel}) gesendet.`);
    if (onOpen3DStudio) onOpen3DStudio();
  };

  const loadLagerEntry = (item: TextureLagerEntry) => {
    const fallbackNormal = item.normalDataUrl || item.bumpDataUrl || item.albedoDataUrl;
    const fallbackGray = item.roughnessDataUrl || item.albedoDataUrl;
    setResult({
      albedoDataUrl: item.albedoDataUrl,
      bumpDataUrl: fallbackNormal,
      normalDataUrl: fallbackNormal,
      roughnessDataUrl: fallbackGray,
      metallicDataUrl: item.metallicDataUrl || fallbackGray,
      aoDataUrl: item.aoDataUrl || fallbackGray,
      heightDataUrl: item.heightDataUrl || fallbackGray,
      emissiveDataUrl: item.emissiveDataUrl || item.albedoDataUrl,
      hasEmissive: Boolean(item.hasEmissive),
      unityMetallicSmoothnessDataUrl: item.unityMetallicSmoothnessDataUrl || fallbackGray,
      unityMaskMapDataUrl: item.unityMaskMapDataUrl || fallbackGray,
      width: item.resolution,
      height: item.resolution,
      format: item.format,
      seamless: item.seamless,
      style: item.style,
      normalFormat: 'opengl',
      promptNotes: `Aus Lager geladen: ${item.name}`,
      promptAnalysis: {
        baseMaterial: 'lager',
        baseMaterialLabel: item.name,
        clauses: [item.name],
        detectedColors: [],
        activeLayers: [],
        layerSummaries: [],
        traits: [item.seamless ? 'Seamless' : 'Einzelbild', item.style],
        hasEmissive: Boolean(item.hasEmissive),
        metallicHint: 0.2,
        roughnessHint: 0.5,
        summary: `Aus Lager: ${item.name}`,
      },
      layers: [],
      palette: item.palette || [],
      resolvedColors: {
        primary: item.palette?.[1] || '#444444',
        secondary: item.palette?.[2] || '#888888',
        accent: item.palette?.[5] || '#ffffff',
      },
    });
    setNotice(`„${item.name}“ aus dem Lager geladen.`);
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-2xl font-bold tracking-tight text-white">
              Offline PBR Layer-Studio
            </h2>
            <span className="border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wider text-zinc-300">
              Prozeduraler Layer-Graph · Zero API
            </span>
          </div>
          <p className="mt-1 text-sm text-zinc-400">
            Keine starren Basis-Vorlagen: Jeder Prompt wird dynamisch in kombinierbare Height-Blend PBR-Ebenen zerlegt — vollständig editierbar wie in Substance &amp; Unity.
          </p>
        </div>

        <div className="inline-flex border border-zinc-800 bg-zinc-950 p-1">
          <button
            type="button"
            onClick={() => setSourceMode('procedural')}
            className={`flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium transition-colors ${
              sourceMode === 'procedural'
                ? 'bg-white text-black'
                : 'text-zinc-400 hover:text-white'
            }`}>
            <Wand2 className="h-3.5 w-3.5" />
            Prompt → Layer-Graph
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('image')}
            className={`flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium transition-colors ${
              sourceMode === 'image'
                ? 'bg-white text-black'
                : 'text-zinc-400 hover:text-white'
            }`}>
            <Upload className="h-3.5 w-3.5" />
            Foto → Seamless PBR
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* LEFT COLUMN: Free Prompt Compiler + Live Editable Material Layer-Stack */}
        <div className="space-y-4 lg:col-span-5">
          {sourceMode === 'procedural' ? (
            <>
              {/* Free Prompt Composer */}
              <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                    Freier Material-Prompt (DE / EN)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const nextSeed = Math.floor(Math.random() * 899999) + 100000;
                      setSeed(nextSeed);
                      void runSynthesis({useLayerStack: layersDirty, seedOverride: nextSeed});
                    }}
                    disabled={generating}
                    className="flex items-center gap-1.5 border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                    <RefreshCw className={`h-3 w-3 ${generating ? 'animate-spin' : ''}`} />
                    Neue Variante
                  </button>
                </div>

                <textarea
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void runSynthesis({useLayerStack: false});
                    }
                  }}
                  rows={3}
                  placeholder="Beschreibe frei Ebenen & Materialien, z.B. Braune Erde mit Grasstücken und kleinen grauen Steinen..."
                  className="w-full resize-none border border-zinc-800 bg-black px-3 py-2 text-sm text-white placeholder-zinc-600 focus:border-zinc-500 focus:outline-none"
                />

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void runSynthesis({useLayerStack: false})}
                    disabled={generating}
                    className="flex flex-1 items-center justify-center gap-2 bg-white py-2.5 text-xs font-semibold text-black transition-colors hover:bg-zinc-200 disabled:opacity-50">
                    {generating ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    {generating ? 'Komponiere Ebenen...' : 'Aus Prompt komponieren (Ctrl+Enter)'}
                  </button>
                </div>

                {/* Inspiration Prompt Chips (purely text examples, never lock state) */}
                <div className="space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                    Beispiel-Prompts (frei kombinierbar)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {EXAMPLE_PROMPTS.map((ex) => (
                      <button
                        key={ex.label}
                        type="button"
                        onClick={() => {
                          setPrompt(ex.prompt);
                          if (ex.style) {
                            setStyle(ex.style);
                            setStyleBlend(
                              STYLE_STOPS.find((s) => s.id === ex.style)?.blend ?? 0,
                            );
                          }
                          void runSynthesis({
                            useLayerStack: false,
                            promptOverride: ex.prompt,
                            styleOverride: ex.style,
                          });
                        }}
                        className="border border-zinc-800 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-white">
                        {ex.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* LIVE COMPOSABLE MATERIAL LAYER-STACK */}
              <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-zinc-300" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                      Material-Ebenen ({layers.length} Layer · {totalLayerColors} Farben)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddLayerMenu((v) => !v)}
                    className="flex items-center gap-1 border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:border-white">
                    <Plus className="h-3 w-3" />
                    Ebene hinzufügen
                  </button>
                </div>

                {showAddLayerMenu && (
                  <div className="border border-zinc-700 bg-black p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-400">
                      <span>Neue PBR-Ebene auf den Stack legen</span>
                      <button
                        type="button"
                        onClick={() => setShowAddLayerMenu(false)}
                        className="text-zinc-500 hover:text-white">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_ADD_LAYERS.map((q) => (
                        <button
                          key={q.label}
                          type="button"
                          onClick={() => appendQuickLayer(q.template)}
                          className="border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 hover:text-white">
                          {q.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Layer Cards */}
                <div className="space-y-2">
                  {layers.map((layer, idx) => {
                    const isExpanded = expandedLayerId === layer.id;
                    const variants = KERNEL_VARIANTS[layer.kernel];
                    return (
                      <div
                        key={layer.id}
                        className={`border transition-colors ${
                          layer.enabled
                            ? 'border-zinc-800 bg-black'
                            : 'border-zinc-900 bg-black/40 opacity-55'
                        }`}>
                        {/* Compact Layer Header Row */}
                        <div className="flex items-center gap-2 px-2.5 py-2">
                          <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateLayer(layer.id, {enabled: !layer.enabled})}
                            title={layer.enabled ? 'Ebene ausblenden' : 'Ebene einblenden'}
                            className="text-zinc-400 hover:text-white">
                            {layer.enabled ? (
                              <Eye className="h-3.5 w-3.5" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedLayerId(isExpanded ? null : layer.id)
                            }
                            className="min-w-0 flex-1 text-left">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-xs font-medium text-white">
                                {layer.name}
                              </span>
                              <span className="shrink-0 border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[9px] text-zinc-400">
                                {idx === 0 ? 'Basis' : MASK_LABELS[layer.maskMode]}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center gap-1.5">
                              <span className="flex gap-0.5">
                                {layer.colors.map((c, ci) => (
                                  <span
                                    key={ci}
                                    className="inline-block h-2.5 w-2.5 border border-white/20"
                                    style={{backgroundColor: c}}
                                  />
                                ))}
                              </span>
                              <span className="font-mono text-[10px] text-zinc-500">
                                {idx === 0
                                  ? `Rau ${Math.round(layer.roughness * 100)}%`
                                  : `Deckung ${Math.round(layer.coverage * 100)}%`}
                                {layer.metallic > 0.25 ? ` · Met ${Math.round(layer.metallic * 100)}%` : ''}
                                {layer.emissive > 0.1 ? ' · Glow' : ''}
                              </span>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveLayer(idx, -1)}
                              className="p-1 text-zinc-500 hover:text-white disabled:opacity-25"
                              title="Nach unten (früher mischen)">
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === layers.length - 1}
                              onClick={() => moveLayer(idx, 1)}
                              className="p-1 text-zinc-500 hover:text-white disabled:opacity-25"
                              title="Nach oben (darüber legen)">
                              <ArrowDown className="h-3 w-3" />
                            </button>
                            {layers.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeLayer(layer.id)}
                                className="p-1 text-zinc-600 hover:text-red-400"
                                title="Ebene entfernen">
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setExpandedLayerId(isExpanded ? null : layer.id)}
                              className="p-1 text-zinc-400 hover:text-white">
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Expanded Layer Controls */}
                        {isExpanded && (
                          <div className="space-y-3 border-t border-zinc-800/80 bg-zinc-950/60 p-3">
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="mb-1 block text-[10px] text-zinc-400">
                                  Generator-Kernel
                                </label>
                                <select
                                  value={layer.kernel}
                                  onChange={(e) => {
                                    const nextK = e.target.value as TextureGeneratorKernel;
                                    const firstVar = KERNEL_VARIANTS[nextK]?.[0]?.id;
                                    updateLayer(layer.id, {kernel: nextK, variant: firstVar});
                                  }}
                                  className="w-full border border-zinc-800 bg-black px-2 py-1 text-[11px] text-white">
                                  {(Object.keys(KERNEL_LABELS) as TextureGeneratorKernel[]).map((k) => (
                                    <option key={k} value={k}>
                                      {KERNEL_LABELS[k]}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {variants ? (
                                <div>
                                  <label className="mb-1 block text-[10px] text-zinc-400">
                                    Struktur-Variante
                                  </label>
                                  <select
                                    value={layer.variant || variants[0].id}
                                    onChange={(e) => updateLayer(layer.id, {variant: e.target.value})}
                                    className="w-full border border-zinc-800 bg-black px-2 py-1 text-[11px] text-white">
                                    {variants.map((v) => (
                                      <option key={v.id} value={v.id}>
                                        {v.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <div>
                                  <label className="mb-1 block text-[10px] text-zinc-400">
                                    Maskierungs-Modus
                                  </label>
                                  <select
                                    value={layer.maskMode}
                                    onChange={(e) =>
                                      updateLayer(layer.id, {
                                        maskMode: e.target.value as TextureLayerMaskMode,
                                      })
                                    }
                                    className="w-full border border-zinc-800 bg-black px-2 py-1 text-[11px] text-white">
                                    {(Object.keys(MASK_LABELS) as TextureLayerMaskMode[]).map((m) => (
                                      <option key={m} value={m}>
                                        {MASK_LABELS[m]}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </div>

                            {variants && idx > 0 && (
                              <div>
                                <label className="mb-1 block text-[10px] text-zinc-400">
                                  Verteilung / Maske über unteren Ebenen
                                </label>
                                <div className="grid grid-cols-3 gap-1">
                                  {(Object.keys(MASK_LABELS) as TextureLayerMaskMode[]).map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => updateLayer(layer.id, {maskMode: m})}
                                      className={`border py-1 text-[10px] ${
                                        layer.maskMode === m
                                          ? 'border-white bg-white font-semibold text-black'
                                          : 'border-zinc-800 bg-black text-zinc-400 hover:text-white'
                                      }`}>
                                      {MASK_LABELS[m]}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Per-Layer Multi-Color Ramp (2..6 colors per layer!) */}
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-[10px] text-zinc-400">
                                <span>Farbverlauf dieser Ebene ({layer.colors.length} Stops)</span>
                                {layer.colors.length < 6 && (
                                  <button
                                    type="button"
                                    onClick={() => addLayerColor(layer.id)}
                                    className="text-zinc-300 hover:text-white">
                                    + Farbe
                                  </button>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {layer.colors.map((hex, cIdx) => (
                                  <div
                                    key={cIdx}
                                    className="flex items-center gap-1 border border-zinc-800 bg-black px-1.5 py-1">
                                    <input
                                      type="color"
                                      value={hex}
                                      onChange={(e) => updateLayerColor(layer.id, cIdx, e.target.value)}
                                      className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                                    />
                                    <span className="font-mono text-[10px] text-zinc-300 uppercase">
                                      {hex}
                                    </span>
                                    {layer.colors.length > 2 && (
                                      <button
                                        type="button"
                                        onClick={() => removeLayerColor(layer.id, cIdx)}
                                        className="text-zinc-600 hover:text-zinc-200">
                                        <X className="h-2.5 w-2.5" />
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>

                            {/* Layer Sliders */}
                            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                              {idx > 0 && (
                                <div>
                                  <div className="flex justify-between text-[10px] text-zinc-400">
                                    <span>Deckung / Fläche</span>
                                    <span className="font-mono text-zinc-200">
                                      {Math.round(layer.coverage * 100)}%
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    min={0.08}
                                    max={0.95}
                                    step={0.02}
                                    value={layer.coverage}
                                    onChange={(e) =>
                                      updateLayer(layer.id, {coverage: Number(e.target.value)})
                                    }
                                    className="w-full accent-white"
                                  />
                                </div>
                              )}
                              <div>
                                <div className="flex justify-between text-[10px] text-zinc-400">
                                  <span>Ebenen-Skalierung</span>
                                  <span className="font-mono text-zinc-200">{layer.scale.toFixed(1)}×</span>
                                </div>
                                <input
                                  type="range"
                                  min={0.4}
                                  max={4.0}
                                  step={0.1}
                                  value={layer.scale}
                                  onChange={(e) =>
                                    updateLayer(layer.id, {scale: Number(e.target.value)})
                                  }
                                  className="w-full accent-white"
                                />
                              </div>
                              <div>
                                <div className="flex justify-between text-[10px] text-zinc-400">
                                  <span>Rauheit</span>
                                  <span className="font-mono text-zinc-200">
                                    {Math.round(layer.roughness * 100)}%
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={0.04}
                                  max={0.98}
                                  step={0.02}
                                  value={layer.roughness}
                                  onChange={(e) =>
                                    updateLayer(layer.id, {roughness: Number(e.target.value)})
                                  }
                                  className="w-full accent-white"
                                />
                              </div>
                              <div>
                                <div className="flex justify-between text-[10px] text-zinc-400">
                                  <span>Metallisch</span>
                                  <span className="font-mono text-zinc-200">
                                    {Math.round(layer.metallic * 100)}%
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={0}
                                  max={1}
                                  step={0.05}
                                  value={layer.metallic}
                                  onChange={(e) =>
                                    updateLayer(layer.id, {metallic: Number(e.target.value)})
                                  }
                                  className="w-full accent-white"
                                />
                              </div>
                              <div>
                                <div className="flex justify-between text-[10px] text-zinc-400">
                                  <span>Relief / Höhe</span>
                                  <span className="font-mono text-zinc-200">
                                    {layer.heightStrength.toFixed(2)}
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={-0.6}
                                  max={1.1}
                                  step={0.05}
                                  value={layer.heightStrength}
                                  onChange={(e) =>
                                    updateLayer(layer.id, {heightStrength: Number(e.target.value)})
                                  }
                                  className="w-full accent-white"
                                />
                              </div>
                              <div>
                                <div className="flex justify-between text-[10px] text-zinc-400">
                                  <span>Emissive / Glow</span>
                                  <span className="font-mono text-zinc-200">
                                    {layer.emissive.toFixed(1)}
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={0}
                                  max={2}
                                  step={0.1}
                                  value={layer.emissive}
                                  onChange={(e) =>
                                    updateLayer(layer.id, {emissive: Number(e.target.value)})
                                  }
                                  className="w-full accent-white"
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {layers.length > 0 && (
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => void runSynthesis({useLayerStack: true})}
                    className={`flex w-full items-center justify-center gap-2 border py-2 text-xs font-semibold transition-colors disabled:opacity-50 ${
                      layersDirty
                        ? 'border-white bg-white text-black hover:bg-zinc-200'
                        : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:text-white'
                    }`}>
                    {generating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Layers className="h-3.5 w-3.5" />
                    )}
                    {layersDirty
                      ? 'Geänderten Layer-Stack jetzt rendern'
                      : 'Aktuellen Layer-Stack neu rendern'}
                  </button>
                )}
              </div>
            </>
          ) : (
            /* Image-to-Seamless Upload Panel */
            <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                Ausgangsbild für Seamless PBR-Extraktion
              </div>

              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 border border-dashed border-zinc-700 bg-black p-6 text-center transition-colors hover:border-zinc-500">
                <Upload className="h-6 w-6 text-zinc-400" />
                <span className="text-sm font-medium text-white">
                  {uploadedFile ? uploadedFile.name : 'Foto / Textur auswählen (PNG, JPG, WebP)'}
                </span>
                <span className="text-xs text-zinc-500">
                  Erstellt 4-Wege-kachelbare Albedo, Normal, Roughness, Metallic, AO, Height &amp; Unity MaskMaps
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setUploadedFile(f);
                    if (uploadedPreviewUrl) URL.revokeObjectURL(uploadedPreviewUrl);
                    setUploadedPreviewUrl(f ? URL.createObjectURL(f) : null);
                  }}
                />
              </label>

              {uploadedPreviewUrl && (
                <div className="overflow-hidden border border-zinc-800 bg-black">
                  <img
                    src={uploadedPreviewUrl}
                    alt="Ausgangsbild"
                    className="max-h-48 w-full object-contain"
                  />
                </div>
              )}

              <div>
                <div className="mb-1 flex justify-between text-xs text-zinc-400">
                  <span>Naht-Überblendung (Toroidal Blend)</span>
                  <span className="font-mono text-zinc-200">{blendWidthPct}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={45}
                  value={blendWidthPct}
                  onChange={(e) => setBlendWidthPct(Number(e.target.value))}
                  className="w-full accent-white"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleGenerateFromImage()}
                disabled={generating || !uploadedFile}
                className="flex w-full items-center justify-center gap-2 bg-white py-2.5 text-sm font-semibold text-black hover:bg-zinc-200 disabled:opacity-50">
                {generating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {generating ? 'Berechne Seamless PBR-Set...' : 'Zu Unity PBR-Set verarbeiten'}
              </button>
            </div>
          )}

          {/* Render Style, Resolution & Global PBR Physics */}
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold uppercase tracking-wider text-zinc-300">
                  Render-Stil
                </span>
                <span className="text-[11px] text-zinc-500">
                  {STYLE_STOPS.find((s) => s.id === style)?.hint}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {STYLE_STOPS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => handleStyleSelect(st.id)}
                    className={`border py-1.5 text-xs font-medium transition-colors ${
                      style === st.id
                        ? 'border-white bg-white text-black'
                        : 'border-zinc-800 bg-black text-zinc-400 hover:border-zinc-600 hover:text-white'
                    }`}>
                    {st.label}
                  </button>
                ))}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={styleBlend}
                onChange={(e) => handleStyleBlendChange(Number(e.target.value))}
                className="w-full accent-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Auflösung
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {([512, 1024, 2048] as const).map((resVal) => (
                    <button
                      key={resVal}
                      type="button"
                      onClick={() => setResolution(resVal)}
                      className={`border py-1.5 text-xs font-mono ${
                        resolution === resVal
                          ? 'border-white bg-white font-semibold text-black'
                          : 'border-zinc-800 bg-black text-zinc-400 hover:text-white'
                      }`}>
                      {resVal}
                    </button>
                  ))}
                </div>
              </div>
              {sourceMode === 'procedural' && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-zinc-400">Seed</label>
                  <input
                    type="number"
                    min={1}
                    max={999999}
                    value={seed}
                    onChange={(e) => setSeed(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full border border-zinc-800 bg-black px-2 py-1.5 font-mono text-xs text-white focus:border-zinc-500 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {sourceMode === 'procedural' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                    <span>Globale Skalierung</span>
                    <span className="font-mono text-zinc-200">{scale}×</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={0.5}
                    value={scale}
                    onChange={(e) => setScale(Number(e.target.value))}
                    className="w-full accent-white"
                  />
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                    <span>Mikro-Detail</span>
                    <span className="font-mono text-zinc-200">{Math.round(detail * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={detail}
                    onChange={(e) => setDetail(Number(e.target.value))}
                    className="w-full accent-white"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={seamless}
                  onChange={(e) => setSeamless(e.target.checked)}
                  className="accent-white"
                />
                100% Nahtlos kachelbar (H+V Seamless)
              </label>

              <button
                type="button"
                onClick={() => setShowPbrTuning((v) => !v)}
                className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white">
                <Sliders className="h-3.5 w-3.5" />
                Unity PBR-Tuning
                {showPbrTuning ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {showPbrTuning && (
              <div className="space-y-3 border-t border-zinc-800/80 pt-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                      <span>Normal-Tiefe</span>
                      <span className="font-mono text-zinc-200">{normalStrength.toFixed(1)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.3}
                      max={3.0}
                      step={0.1}
                      value={normalStrength}
                      onChange={(e) => setNormalStrength(Number(e.target.value))}
                      className="w-full accent-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      Normal-Format
                    </label>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => setNormalFormat('opengl')}
                        className={`border py-1 text-[11px] ${
                          normalFormat === 'opengl'
                            ? 'border-white bg-white font-semibold text-black'
                            : 'border-zinc-800 bg-black text-zinc-400'
                        }`}>
                        OpenGL (Unity)
                      </button>
                      <button
                        type="button"
                        onClick={() => setNormalFormat('directx')}
                        className={`border py-1 text-[11px] ${
                          normalFormat === 'directx'
                            ? 'border-white bg-white font-semibold text-black'
                            : 'border-zinc-800 bg-black text-zinc-400'
                        }`}>
                        DirectX (UE)
                      </button>
                    </div>
                  </div>
                </div>

                {sourceMode === 'procedural' && (
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <div className="mb-1 flex justify-between text-[10px] text-zinc-400">
                        <span>Metallisch</span>
                        <span className="font-mono text-zinc-200">{metallicBoost.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={-0.6}
                        max={0.6}
                        step={0.05}
                        value={metallicBoost}
                        onChange={(e) => setMetallicBoost(Number(e.target.value))}
                        className="w-full accent-white"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex justify-between text-[10px] text-zinc-400">
                        <span>Rauheit</span>
                        <span className="font-mono text-zinc-200">{roughnessOffset.toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={-0.4}
                        max={0.4}
                        step={0.05}
                        value={roughnessOffset}
                        onChange={(e) => setRoughnessOffset(Number(e.target.value))}
                        className="w-full accent-white"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex justify-between text-[10px] text-zinc-400">
                        <span>Glow</span>
                        <span className="font-mono text-zinc-200">{emissiveIntensity.toFixed(1)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2.0}
                        step={0.1}
                        value={emissiveIntensity}
                        onChange={(e) => setEmissiveIntensity(Number(e.target.value))}
                        className="w-full accent-white"
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 border-t border-zinc-800/80 pt-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">Albedo-Format</label>
                    <div className="grid grid-cols-2 gap-1">
                      {(['png', 'webp'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setExportFormat(fmt)}
                          className={`border py-1 text-[11px] uppercase ${
                            exportFormat === fmt
                              ? 'border-white bg-white font-semibold text-black'
                              : 'border-zinc-800 bg-black text-zinc-400'
                          }`}>
                          {fmt}
                        </button>
                      ))}
                    </div>
                  </div>
                  {exportFormat === 'webp' && (
                    <div>
                      <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                        <span>WebP Qualität</span>
                        <span className="font-mono text-zinc-200">{webpQuality}%</span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={100}
                        value={webpQuality}
                        onChange={(e) => setWebpQuality(Number(e.target.value))}
                        className="w-full accent-white"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: 3D PBR / 2D Tile Viewport, 8 Channel Inspector, Unity Export & Lager */}
        <div className="space-y-4 lg:col-span-7">
          {generating && (
            <TaskProgressBar
              label="Prozeduraler Layer-Graph rendert PBR-Kanäle (Albedo, Normal, Roughness, Metallic, AO, Height, Unity MaskMaps)..."
              pct={62}
              indeterminate
            />
          )}

          {error && (
            <div className="flex items-center gap-2 border border-red-900/70 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {notice && !error && (
            <div className="flex items-center gap-2 border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs text-zinc-200">
              <Check className="h-4 w-4 shrink-0 text-white" />
              <span>{notice}</span>
            </div>
          )}

          {/* Main Preview Stage */}
          <div className="border border-zinc-800 bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3.5 py-2.5">
              <div className="flex items-center gap-1">
                {(
                  [
                    {id: '3d', label: '3D PBR', icon: Box},
                    {id: '1x1', label: '1×1', icon: Square},
                    {id: '2x2', label: '2×2 Kachel', icon: Grid2x2},
                    {id: '3x3', label: '3×3 Kachel', icon: Grid3x3},
                  ] as const
                ).map((mode) => {
                  const Icon = mode.icon;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setPreviewLayout(mode.id)}
                      className={`flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium transition-colors ${
                        previewLayout === mode.id
                          ? 'border-white bg-white text-black'
                          : 'border-zinc-800 bg-black text-zinc-400 hover:text-white'
                      }`}>
                      <Icon className="h-3.5 w-3.5" />
                      {mode.label}
                    </button>
                  );
                })}
              </div>

              {previewLayout === '3d' ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      {id: 'plane', label: 'Boden'},
                      {id: 'sphere', label: 'Kugel'},
                      {id: 'box', label: 'Würfel'},
                      {id: 'cylinder', label: 'Zylinder'},
                    ] as const
                  ).map((sh) => (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() => setPreviewShape(sh.id)}
                      className={`border px-2 py-1 text-[11px] ${
                        previewShape === sh.id
                          ? 'border-zinc-400 bg-zinc-800 text-white'
                          : 'border-zinc-800 bg-black text-zinc-500 hover:text-zinc-200'
                      }`}>
                      {sh.label}
                    </button>
                  ))}
                  <div className="mx-1 h-4 w-px bg-zinc-800" />
                  {([1, 2, 3] as const).map((rep) => (
                    <button
                      key={rep}
                      type="button"
                      onClick={() => setUvRepeat(rep)}
                      className={`border px-1.5 py-1 font-mono text-[11px] ${
                        uvRepeat === rep
                          ? 'border-zinc-400 bg-zinc-800 text-white'
                          : 'border-zinc-800 bg-black text-zinc-500 hover:text-zinc-200'
                      }`}>
                      {rep}×
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEnableDisplacement((v) => !v)}
                    className={`border px-2 py-1 text-[11px] ${
                      enableDisplacement
                        ? 'border-zinc-400 bg-zinc-800 text-white'
                        : 'border-zinc-800 bg-black text-zinc-500'
                    }`}>
                    Relief
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoRotate3D((v) => !v)}
                    className={`border p-1 ${
                      autoRotate3D
                        ? 'border-zinc-400 bg-zinc-800 text-white'
                        : 'border-zinc-800 bg-black text-zinc-500'
                    }`}
                    title="Auto-Rotation an/aus">
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <div className="font-mono text-[11px] text-zinc-400">
                  {result ? `${result.width}×${result.height}px · ${result.seamless ? 'Seamless' : 'Einzelbild'}` : 'Bereit'}
                </div>
              )}
            </div>

            <div className="relative h-[440px] w-full overflow-hidden bg-black">
              {previewLayout === '3d' ? (
                <div ref={threeHostRef} className="h-full w-full" />
              ) : activeMapDataUrl ? (
                previewLayout === '1x1' ? (
                  <img
                    src={activeMapDataUrl}
                    alt={mapChannel}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div
                    className="h-full w-full"
                    style={{
                      backgroundImage: `url(${activeMapDataUrl})`,
                      backgroundRepeat: 'repeat',
                      backgroundSize: previewLayout === '2x2' ? '50% 50%' : '33.333% 33.333%',
                    }}
                  />
                )
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-zinc-600">
                  Noch keine Textur generiert.
                </div>
              )}

              {result && (
                <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2 text-[11px] text-zinc-300">
                  <span className="truncate border border-zinc-800 bg-black/80 px-2 py-0.5 backdrop-blur-sm">
                    {result.promptAnalysis?.summary || 'PBR Material'}
                  </span>
                  {result.palette && result.palette.length > 0 && (
                    <span className="flex shrink-0 items-center gap-1 border border-zinc-800 bg-black/80 px-2 py-1 backdrop-blur-sm">
                      {result.palette.map((c, idx) => (
                        <span
                          key={idx}
                          className="h-3 w-3 border border-white/25"
                          style={{backgroundColor: c}}
                        />
                      ))}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* 8-Channel PBR Map Inspector */}
            <div className="border-t border-zinc-800 p-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-400">
                <span className="font-semibold uppercase tracking-wider text-zinc-300">
                  PBR-Kanäle inspizieren
                </span>
                <span className="font-mono text-[10px] text-zinc-500">
                  Normal: {normalFormat === 'opengl' ? 'OpenGL +Y' : 'DirectX -Y'}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
                {CHANNEL_BUTTONS.map((ch) => {
                  const thumbUrl = result
                    ? ch.id === 'albedo'
                      ? result.albedoDataUrl
                      : ch.id === 'normal'
                        ? result.normalDataUrl
                        : ch.id === 'roughness'
                          ? result.roughnessDataUrl
                          : ch.id === 'metallic'
                            ? result.metallicDataUrl
                            : ch.id === 'ao'
                              ? result.aoDataUrl
                              : ch.id === 'height'
                                ? result.heightDataUrl
                                : ch.id === 'emissive'
                                  ? result.emissiveDataUrl
                                  : result.unityMaskMapDataUrl
                    : null;
                  const isSelected = previewLayout !== '3d' && mapChannel === ch.id;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setMapChannel(ch.id);
                        if (previewLayout === '3d') setPreviewLayout('1x1');
                      }}
                      title={ch.hint}
                      className={`group flex flex-col overflow-hidden border text-left transition-colors ${
                        isSelected
                          ? 'border-white bg-zinc-900'
                          : 'border-zinc-800 bg-black hover:border-zinc-600'
                      }`}>
                      <div className="relative h-12 w-full bg-zinc-950">
                        {thumbUrl && (
                          <img
                            src={thumbUrl}
                            alt={ch.label}
                            className="h-full w-full object-cover"
                          />
                        )}
                        {ch.id === 'emissive' && result?.hasEmissive && (
                          <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-white shadow" />
                        )}
                      </div>
                      <span
                        className={`truncate px-1.5 py-1 text-[10px] font-medium ${
                          isSelected ? 'text-white' : 'text-zinc-400 group-hover:text-zinc-200'
                        }`}>
                        {ch.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Unity PBR Pack Export + Lager + 3D Studio */}
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4 text-zinc-300" />
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  Unity PBR-Pack Export (.zip) &amp; Übergabe
                </span>
              </div>
              <span className="text-[11px] text-zinc-500">
                Fertig gepackte Unity-Kanäle inkl. Import-Anleitung
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                disabled={!result || exporting}
                onClick={() => void handleExportUnityPack('urp_standard')}
                className="flex items-center justify-center gap-2 bg-white px-3 py-2 text-xs font-semibold text-black hover:bg-zinc-200 disabled:opacity-50">
                <Download className="h-3.5 w-3.5" />
                Unity URP / Standard (.zip)
              </button>
              <button
                type="button"
                disabled={!result || exporting}
                onClick={() => void handleExportUnityPack('hdrp')}
                className="flex items-center justify-center gap-2 border border-zinc-600 bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:border-white hover:bg-zinc-800 disabled:opacity-50">
                <Download className="h-3.5 w-3.5" />
                Unity HDRP MaskMap (.zip)
              </button>
              <button
                type="button"
                disabled={!result || exporting}
                onClick={() => void handleExportUnityPack('all_maps')}
                className="flex items-center justify-center gap-2 border border-zinc-800 bg-black px-3 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                <Download className="h-3.5 w-3.5" />
                Alle 9 Maps (.zip)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-3">
              <button
                type="button"
                disabled={!activeMapDataUrl || exporting}
                onClick={() => void handleDownloadSingleMap()}
                className="flex items-center gap-1.5 border border-zinc-800 bg-black px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                <Download className="h-3.5 w-3.5" />
                Einzel-Map ({CHANNEL_BUTTONS.find((c) => c.id === mapChannel)?.label})
              </button>

              <button
                type="button"
                disabled={!result}
                onClick={() => void handleSaveToLager()}
                className="flex items-center gap-1.5 border border-zinc-800 bg-black px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                {savedFlag ? <Check className="h-3.5 w-3.5 text-white" /> : <Archive className="h-3.5 w-3.5" />}
                {savedFlag ? 'Gespeichert' : 'Im Lager speichern'}
              </button>

              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!result}
                  onClick={() => handleSendTo3D('A')}
                  className="flex items-center gap-1.5 border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                  <Send className="h-3 w-3" />
                  3D Modell A
                </button>
                <button
                  type="button"
                  disabled={!result}
                  onClick={() => handleSendTo3D('B')}
                  className="flex items-center gap-1.5 border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-600 hover:text-white disabled:opacity-50">
                  <Send className="h-3 w-3" />
                  3D Modell B
                </button>
              </div>
            </div>
          </div>

          {/* Saved PBR Texture Lager */}
          <div className="border border-zinc-800 bg-zinc-950 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Archive className="h-4 w-4 text-zinc-400" />
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  Textur-Lager ({lagerItems.length})
                </span>
              </div>
              {isElectronLagerActive() && (
                <button
                  type="button"
                  onClick={() => void openElectronLagerFolder()}
                  className="flex items-center gap-1.5 border border-zinc-800 bg-black px-2.5 py-1 text-[11px] text-zinc-400 hover:border-zinc-600 hover:text-white">
                  <FolderOpen className="h-3 w-3" />
                  Ordner öffnen
                </button>
              )}
            </div>

            {lagerItems.length === 0 ? (
              <div className="border border-zinc-800/80 bg-black/50 py-6 text-center text-xs text-zinc-500">
                Noch keine Materialien im Lager gespeichert.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
                {lagerItems.map((item) => (
                  <div
                    key={item.id}
                    className="group border border-zinc-800 bg-black transition-colors hover:border-zinc-600">
                    <button
                      type="button"
                      onClick={() => loadLagerEntry(item)}
                      className="block w-full text-left">
                      <div className="relative h-24 w-full overflow-hidden bg-zinc-950">
                        <img
                          src={item.albedoDataUrl}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                        {item.palette && item.palette.length > 0 && (
                          <div className="absolute bottom-1 left-1 flex gap-0.5 bg-black/70 p-0.5">
                            {item.palette.slice(0, 6).map((c, idx) => (
                              <span
                                key={idx}
                                className="h-2 w-2"
                                style={{backgroundColor: c}}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="px-2 py-1.5">
                        <div className="truncate text-[11px] font-medium text-zinc-200">
                          {item.name}
                        </div>
                        <div className="text-[10px] text-zinc-500">
                          {item.resolution}px · {item.style}
                        </div>
                      </div>
                    </button>
                    <div className="flex items-center justify-between border-t border-zinc-800/80 px-2 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          queueTextureFor3DStudio({
                            targetModel: 'A',
                            name: item.name,
                            albedoDataUrl: item.albedoDataUrl,
                            bumpDataUrl: item.normalDataUrl || item.bumpDataUrl,
                            roughnessDataUrl: item.roughnessDataUrl,
                            ...(item.hasEmissive && item.emissiveDataUrl
                              ? {emissiveDataUrl: item.emissiveDataUrl}
                              : {}),
                            seamless: item.seamless,
                          });
                          if (onOpen3DStudio) onOpen3DStudio();
                        }}
                        className="text-[10px] text-zinc-400 hover:text-white">
                        → 3D Studio
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteTextureFromLager(item.id)}
                        className="text-zinc-600 hover:text-red-400"
                        title="Aus Lager löschen">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
