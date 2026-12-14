import React, {useCallback, useEffect, useRef, useState} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {
  Sparkles,
  Download,
  Upload,
  Grid2x2,
  Grid3x3,
  Square,
  Box,
  Archive,
  Trash2,
  Send,
  RefreshCw,
  Loader2,
  AlertCircle,
  Check,
  Sliders,
  FolderOpen,
} from 'lucide-react';
import {TaskProgressBar} from '../components/TaskProgressBar';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  TextureExportFormat,
  TextureGenerateResponse,
  TextureLagerEntry,
  TexturePattern,
  TextureStyle,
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
type MapChannel = 'albedo' | 'bump' | 'roughness';
type SourceMode = 'procedural' | 'image';

const STYLE_STOPS: Array<{id: TextureStyle; label: string; blend: number; hint: string}> = [
  {id: 'realistic', label: 'Realistic', blend: 0, hint: 'PBR Mikro-Detail & natürliche Übergänge'},
  {id: 'stylized', label: 'Stylized', blend: 34, hint: 'Handpainted Kanten & warme/kühle Tiefe'},
  {id: 'cartoon', label: 'Cartoon', blend: 68, hint: 'Klare Farbstufen & kräftige Ink-Linien'},
  {id: 'anime', label: 'Anime', blend: 100, hint: 'Cel-Shading Bänder & feine Lineart-Akzente'},
];

const PATTERN_OPTIONS: Array<{id: TexturePattern; label: string}> = [
  {id: 'auto', label: 'Auto (Direkt aus Prompt)'},
  {id: 'stone_brick', label: 'Stein & Ziegel'},
  {id: 'wood_planks', label: 'Holz & Maserung'},
  {id: 'metal_scifi', label: 'Sci-Fi & Metall'},
  {id: 'fabric_weave', label: 'Stoff & Gewebe'},
  {id: 'organic_scales', label: 'Schuppen & Leder'},
  {id: 'terrain_rock', label: 'Fels & Boden'},
  {id: 'energy_marble', label: 'Marmor & Lava'},
  {id: 'abstract_noise', label: 'Wolken & Wasser'},
];

const PROMPT_PRESETS = [
  {label: 'Kirschblüten Wasser', prompt: 'Japanische Kirschblüten auf türkisem Teichwasser', pattern: 'auto' as TexturePattern, p: '#1f6f8b', s: '#0d3b4c', a: '#fda4af'},
  {label: 'Cyberpunk Platine', prompt: 'Dunkle Cyberpunk Platine mit Neon Cyan Leiterbahnen', pattern: 'auto' as TexturePattern, p: '#141e2e', s: '#090d16', a: '#22d3ee'},
  {label: 'Goldene Honigwaben', prompt: 'Glänzende goldene Bienenwaben mit warmem Honig', pattern: 'auto' as TexturePattern, p: '#d97706', s: '#78350f', a: '#fde047'},
  {label: 'Rostiges Wellblech', prompt: 'Altes rostiges Wellblech mit Einschusslöchern und Kratzern', pattern: 'auto' as TexturePattern, p: '#6b4c3b', s: '#2b1b15', a: '#d97706'},
  {label: 'Galaxie Nebel', prompt: 'Kosmischer Galaxie Nebel mit Sternenstaub und violetten Wolken', pattern: 'auto' as TexturePattern, p: '#2e1065', s: '#09061a', a: '#e879f9'},
  {label: 'Buntglas Mosaik', prompt: 'Kathedralen Buntglas Mosaik mit goldenen Bleilinien', pattern: 'auto' as TexturePattern, p: '#2563eb', s: '#111827', a: '#f59e0b'},
  {label: 'Carbon Rallye', prompt: 'Schwarzes Carbon Gewebe mit roten Rallye Rennstreifen', pattern: 'auto' as TexturePattern, p: '#1f2937', s: '#09090b', a: '#ef4444'},
  {label: 'Moos-Steinmauer', prompt: 'Moosbewachsene mittelalterliche Steinmauer', pattern: 'auto' as TexturePattern, p: '#6c7466', s: '#3a522c', a: '#90b852'},
];

export function TextureGeneratorTab({onOpen3DStudio}: TextureGeneratorTabProps) {
  const [sourceMode, setSourceMode] = useState<SourceMode>('procedural');
  const [prompt, setPrompt] = useState('Japanische Kirschblüten auf türkisem Teichwasser');
  const [style, setStyle] = useState<TextureStyle>('stylized');
  const [styleBlend, setStyleBlend] = useState(34);
  const [pattern, setPattern] = useState<TexturePattern>('auto');
  const [resolution, setResolution] = useState<512 | 1024 | 2048>(1024);
  const [seamless, setSeamless] = useState(true);
  const [blendWidthPct, setBlendWidthPct] = useState(24);
  const [seed, setSeed] = useState(42);
  const [scale, setScale] = useState(3);
  const [detail, setDetail] = useState(0.75);
  const [useCustomColors, setUseCustomColors] = useState(false);
  const [primaryColor, setPrimaryColor] = useState('#6c7466');
  const [secondaryColor, setSecondaryColor] = useState('#3a522c');
  const [accentColor, setAccentColor] = useState('#90b852');

  const [exportFormat, setExportFormat] = useState<TextureExportFormat>('png');
  const [webpQuality, setWebpQuality] = useState(90);

  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [uploadedPreviewUrl, setUploadedPreviewUrl] = useState<string | null>(null);

  const [previewLayout, setPreviewLayout] = useState<PreviewLayout>('2x2');
  const [mapChannel, setMapChannel] = useState<MapChannel>('albedo');
  const [showSeamGrid, setShowSeamGrid] = useState(false);
  const [previewShape3D, setPreviewShape3D] = useState<'sphere' | 'box'>('sphere');

  const [result, setResult] = useState<TextureGenerateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [lagerItems, setLagerItems] = useState<TextureLagerEntry[]>([]);
  const [lagerName, setLagerName] = useState('');

  // 3D material sphere/cube preview refs
  const preview3DMountRef = useRef<HTMLDivElement>(null);
  const mat3DRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const mesh3DRef = useRef<THREE.Mesh | null>(null);
  const texLoaderRef = useRef(new THREE.TextureLoader());

  const refreshLager = useCallback(() => {
    listLagerTextures().then(setLagerItems).catch(() => setLagerItems([]));
  }, []);

  useEffect(() => {
    refreshLager();
    window.addEventListener('vs-lager-updated', refreshLager);
    return () => window.removeEventListener('vs-lager-updated', refreshLager);
  }, [refreshLager]);

  const handleGenerate = useCallback(async () => {
    setLoading(true);
    setError(null);
    setStatusMsg(null);
    try {
      if (sourceMode === 'image') {
        if (!uploadedFile) {
          throw new Error('Bitte zuerst ein Ausgangsbild für die Seamless-Konvertierung wählen.');
        }
        const res = await commandAdapter.convertImageToSeamlessTexture(uploadedFile, {
          style,
          styleBlend,
          resolution,
          seamless,
          blendWidthPct,
          exportFormat,
          webpQuality,
        });
        setResult(res);
      } else {
        const res = await commandAdapter.generateTexture({
          prompt: prompt.trim(),
          style,
          styleBlend,
          pattern,
          resolution,
          seamless,
          seed,
          scale,
          detail,
          ...(useCustomColors
            ? {primaryColor, secondaryColor, accentColor}
            : {}),
          exportFormat,
          webpQuality,
        });
        setResult(res);
        if (!useCustomColors) {
          setPrimaryColor(res.resolvedColors.primary);
          setSecondaryColor(res.resolvedColors.secondary);
          setAccentColor(res.resolvedColors.accent);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Textur-Generierung fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }, [
    accentColor,
    blendWidthPct,
    detail,
    exportFormat,
    pattern,
    primaryColor,
    prompt,
    resolution,
    scale,
    seamless,
    secondaryColor,
    seed,
    sourceMode,
    style,
    styleBlend,
    uploadedFile,
    useCustomColors,
    webpQuality,
  ]);

  // Generate an initial texture once on mount
  useEffect(() => {
    void handleGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initialize lightweight Three.js 3D Preview only when '3d' layout is active
  useEffect(() => {
    if (previewLayout !== '3d') return;
    const container = preview3DMountRef.current;
    if (!container) return;

    const width = Math.max(280, container.clientWidth);
    const height = Math.max(280, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x09090b);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 50);
    camera.position.set(0, 0.4, 2.75);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.autoRotate = true;
    orbit.autoRotateSpeed = 1.4;

    const key = new THREE.DirectionalLight(0xfff6ea, 2.2);
    key.position.set(3, 4, 3);
    scene.add(key);
    scene.add(new THREE.AmbientLight(0xd4e4ff, 0.45));

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.65,
      metalness: 0.1,
    });
    mat3DRef.current = mat;

    const geo =
      previewShape3D === 'sphere'
        ? new THREE.SphereGeometry(0.85, 64, 48)
        : new THREE.BoxGeometry(1.25, 1.25, 1.25);
    const mesh = new THREE.Mesh(geo, mat);
    mesh3DRef.current = mesh;
    scene.add(mesh);

    let rafId = 0;
    const animate = () => {
      orbit.update();
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(animate);
    };
    rafId = requestAnimationFrame(animate);

    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(240, Math.floor(rect.width));
      const h = Math.max(240, Math.floor(rect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      orbit.dispose();
      geo.dispose();
      if (mat.map) mat.map.dispose();
      if (mat.bumpMap) mat.bumpMap.dispose();
      if (mat.roughnessMap) mat.roughnessMap.dispose();
      mat.dispose();
      renderer.dispose();
      mat3DRef.current = null;
      mesh3DRef.current = null;
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [previewLayout, previewShape3D]);

  // Sync generated maps into 3D material preview
  useEffect(() => {
    const mat = mat3DRef.current;
    if (!mat || !result || previewLayout !== '3d') return;
    const loader = texLoaderRef.current;

    const applyTex = (url: string, isColor: boolean, assign: (t: THREE.Texture) => void) => {
      loader.load(url, (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(2, 2);
        tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.needsUpdate = true;
        assign(tex);
        mat.needsUpdate = true;
      });
    };

    applyTex(result.albedoDataUrl, true, (t) => {
      mat.map?.dispose();
      mat.map = t;
    });
    applyTex(result.bumpDataUrl, false, (t) => {
      mat.bumpMap?.dispose();
      mat.bumpMap = t;
      mat.bumpScale = 0.035;
    });
    applyTex(result.roughnessDataUrl, false, (t) => {
      mat.roughnessMap?.dispose();
      mat.roughnessMap = t;
    });
  }, [previewLayout, result]);

  const activePreviewDataUrl = result
    ? mapChannel === 'bump'
      ? result.bumpDataUrl
      : mapChannel === 'roughness'
        ? result.roughnessDataUrl
        : result.albedoDataUrl
    : null;

  const handleDownload = async (fmt: TextureExportFormat) => {
    if (!activePreviewDataUrl) return;
    setExporting(true);
    setError(null);
    try {
      const baseName = (lagerName.trim() || prompt || pattern || 'texture')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 48);
      const suffix = mapChannel === 'albedo' ? '' : `_${mapChannel}`;
      const res = await commandAdapter.exportTextureFile(
        activePreviewDataUrl,
        fmt,
        webpQuality,
        `${baseName}_${style}${seamless ? '_seamless' : ''}${suffix}`,
      );
      triggerBlobDownload(res.blob, res.filename);
      setStatusMsg(`Als ${fmt.toUpperCase()} exportiert (${Math.round(res.outputSizeBytes / 1024)} KB).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download fehlgeschlagen.');
    } finally {
      setExporting(false);
    }
  };

  const handleSaveToLager = async () => {
    if (!result) return;
    const entry: TextureLagerEntry = {
      id: `tex-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: lagerName.trim() || (sourceMode === 'image' ? uploadedFile?.name || 'Custom Bild' : prompt.slice(0, 32) || pattern),
      prompt,
      style,
      pattern: sourceMode === 'image' ? 'custom-image' : pattern,
      seamless: result.seamless,
      resolution: result.width,
      format: result.format,
      albedoDataUrl: result.albedoDataUrl,
      bumpDataUrl: result.bumpDataUrl,
      roughnessDataUrl: result.roughnessDataUrl,
      createdAt: Date.now(),
    };
    await saveTextureToLager(entry);
    setLagerName('');
    setStatusMsg(`„${entry.name}“ im Lager gesichert.`);
  };

  const handleSendTo3D = (targetModel: 'A' | 'B') => {
    if (!result) return;
    queueTextureFor3DStudio({
      targetModel,
      name: lagerName.trim() || prompt.slice(0, 28) || pattern,
      albedoDataUrl: result.albedoDataUrl,
      bumpDataUrl: result.bumpDataUrl,
      roughnessDataUrl: result.roughnessDataUrl,
      seamless: result.seamless,
    });
    setStatusMsg(`Textur an 3D Studio Modell ${targetModel} gesendet.`);
    if (onOpen3DStudio) onOpen3DStudio();
  };

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-zinc-300 p-0.5 dark:border-zinc-700">
            {[
              {id: 'procedural', label: 'Prozedural & Stil-Synthese'},
              {id: 'image', label: 'Bild → Seamless Textur'},
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSourceMode(m.id as SourceMode)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  sourceMode === m.id
                    ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSeamless((s) => !s)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
              seamless
                ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800'
            }`}
          >
            {seamless ? <Check className="h-3.5 w-3.5" /> : <Sliders className="h-3.5 w-3.5" />}
            True Seamless (Oben/Unten &amp; Links/Rechts): {seamless ? 'AN' : 'AUS'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          {result && (
            <span className="font-mono tabular-nums">
              {result.width}×{result.height}px · {style.toUpperCase()} · {result.seamless ? '4-Wege Nahtlos' : 'Einzelbild'}
            </span>
          )}
        </div>
      </div>

      {result?.promptNotes && (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50/80 px-3 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
          <span className="font-semibold text-zinc-800 dark:text-zinc-200">Synthese-Aufbau:</span> {result.promptNotes}
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-300 bg-red-50/50 px-4 py-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {statusMsg && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-300 bg-zinc-50 px-4 py-2 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
          >
            OK
          </button>
        </div>
      )}

      {/* Main Workspace: Controls + Seam Preview */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left Controls */}
        <section className="xl:col-span-5 space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70">
          {/* Style Spectrum: Realistic -> Stylized -> Cartoon -> Anime */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Stil-Spektrum (Realistic → Cartoon → Anime)
              </label>
              <span className="font-mono text-[11px] text-zinc-500">{styleBlend}%</span>
            </div>
            <div className="grid grid-cols-4 gap-1 rounded-lg border border-zinc-200 p-1 dark:border-zinc-800">
              {STYLE_STOPS.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setStyle(st.id);
                    setStyleBlend(st.blend);
                  }}
                  className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                    style === st.id
                      ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                      : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={styleBlend}
              onChange={(e) => {
                const v = Number(e.target.value);
                setStyleBlend(v);
                setStyle(v < 20 ? 'realistic' : v < 52 ? 'stylized' : v < 82 ? 'cartoon' : 'anime');
              }}
              className="vs-range w-full"
            />
            <p className="text-[11px] text-zinc-500">
              {STYLE_STOPS.find((s) => s.id === style)?.hint}
            </p>
          </div>

          {sourceMode === 'procedural' ? (
            <>
              {/* Prompt / Material Description */}
              <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold">Freier Prompt &amp; Motiv-Vorgaben</label>
                  <span className="text-[10px] text-zinc-500">Praktisch alles möglich</span>
                </div>
                <textarea
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Beschreibe jede beliebige Textur, Motiv oder Material (z.B. Kirschblüten auf Teichwasser, Cyberpunk Platine, goldene Honigwaben, Galaxie, Buntglas...)"
                  className="w-full resize-none rounded-md border border-zinc-300 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                />
                <div className="flex flex-wrap gap-1">
                  {PROMPT_PRESETS.map((pr) => (
                    <button
                      key={pr.label}
                      type="button"
                      onClick={() => {
                        setPrompt(pr.prompt);
                        setPattern(pr.pattern);
                        setPrimaryColor(pr.p);
                        setSecondaryColor(pr.s);
                        setAccentColor(pr.a);
                        setUseCustomColors(false);
                      }}
                      className="rounded border border-zinc-200 px-2 py-1 text-[10px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Pattern & Tiling Parameters */}
              <div className="grid grid-cols-2 gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <div>
                  <label className="text-[11px] text-zinc-500">Oberflächen-Struktur</label>
                  <select
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value as TexturePattern)}
                    className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    {PATTERN_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-zinc-500">Seed (Variation)</label>
                  <div className="mt-1 flex gap-1">
                    <input
                      type="number"
                      min={1}
                      max={999999}
                      value={seed}
                      onChange={(e) => setSeed(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                    />
                    <button
                      type="button"
                      onClick={() => setSeed(Math.floor(Math.random() * 90000) + 1)}
                      title="Zufalls-Seed"
                      className="rounded-md border border-zinc-300 px-2 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-500">Muster-Dichte</span>
                    <span className="font-mono">{scale}×</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={1}
                    value={scale}
                    onChange={(e) => setScale(Number(e.target.value))}
                    className="vs-range mt-1 w-full"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-500">Detailgrad</span>
                    <span className="font-mono">{Math.round(detail * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={detail}
                    onChange={(e) => setDetail(Number(e.target.value))}
                    className="vs-range mt-1 w-full"
                  />
                </div>
              </div>

              {/* Palette Controls */}
              <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={useCustomColors}
                      onChange={(e) => setUseCustomColors(e.target.checked)}
                      className="accent-zinc-950 dark:accent-white"
                    />
                    Eigene Farbpalette erzwingen
                  </label>
                  <span className="text-[10px] text-zinc-500">
                    {useCustomColors ? 'Manuell' : 'Auto aus Prompt'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    {label: 'Basis', val: primaryColor, set: setPrimaryColor},
                    {label: 'Tiefe / Fuge', val: secondaryColor, set: setSecondaryColor},
                    {label: 'Akzent', val: accentColor, set: setAccentColor},
                  ].map((c) => (
                    <div key={c.label} className="space-y-1">
                      <span className="text-[10px] text-zinc-500">{c.label}</span>
                      <input
                        type="color"
                        value={c.val}
                        onChange={(e) => {
                          c.set(e.target.value);
                          setUseCustomColors(true);
                        }}
                        className="h-7 w-full cursor-pointer rounded border border-zinc-300 bg-transparent dark:border-zinc-700"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : (
            /* Image-to-Seamless Upload Mode */
            <div className="space-y-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-300 p-5 text-center hover:border-zinc-500 dark:border-zinc-700">
                <Upload className="h-5 w-5 text-zinc-400" />
                <span className="text-xs font-medium">
                  {uploadedFile ? uploadedFile.name : 'Foto oder Textur hochladen (PNG, JPG, WebP)'}
                </span>
                <span className="text-[11px] text-zinc-500">
                  4-Quadranten Toroidal-Blending macht alle 4 Kanten (Oben/Unten &amp; Links/Rechts) nahtlos.
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setUploadedFile(f);
                    if (uploadedPreviewUrl) URL.revokeObjectURL(uploadedPreviewUrl);
                    setUploadedPreviewUrl(URL.createObjectURL(f));
                    e.target.value = '';
                  }}
                />
              </label>

              {uploadedPreviewUrl && (
                <div className="flex items-center gap-3 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
                  <img
                    src={uploadedPreviewUrl}
                    alt="Quelle"
                    className="h-12 w-12 rounded object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{uploadedFile?.name}</p>
                    <p className="text-[11px] text-zinc-500">Bereit für Seamless-Konvertierung</p>
                  </div>
                </div>
              )}

              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-500">Naht-Blend-Breite (Oben/Unten &amp; Seite)</span>
                  <span className="font-mono">{blendWidthPct}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={45}
                  step={1}
                  value={blendWidthPct}
                  onChange={(e) => setBlendWidthPct(Number(e.target.value))}
                  className="vs-range mt-1 w-full"
                />
              </div>
            </div>
          )}

          {/* Resolution & Export Format */}
          <div className="grid grid-cols-2 gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <div>
              <label className="text-[11px] text-zinc-500">Auflösung</label>
              <select
                value={resolution}
                onChange={(e) => setResolution(Number(e.target.value) as 512 | 1024 | 2048)}
                className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value={512}>512 × 512 px</option>
                <option value={1024}>1024 × 1024 px</option>
                <option value={2048}>2048 × 2048 px</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-zinc-500">Standard-Export / WebP Qualität</label>
              <div className="mt-1 flex items-center gap-2">
                <select
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value as TextureExportFormat)}
                  className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 font-mono text-xs uppercase dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value="png">PNG</option>
                  <option value="webp">WEBP</option>
                </select>
                <input
                  type="number"
                  min={40}
                  max={100}
                  value={webpQuality}
                  onChange={(e) => setWebpQuality(Math.max(40, Math.min(100, Number(e.target.value) || 90)))}
                  title="WebP Qualität (40-100)"
                  className="w-16 rounded-md border border-zinc-300 bg-white px-2 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                />
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void handleGenerate()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {loading
              ? 'Synthetisiere Textur + Maps…'
              : sourceMode === 'image'
                ? 'Bild als Seamless-Textur verarbeiten'
                : 'Textur + Normal/Roughness generieren'}
          </button>

          {loading && (
            <TaskProgressBar
              indeterminate
              compact
              label={
                sourceMode === 'image'
                  ? `Berechne ${resolution}×${resolution} Seamless-Textur & PBR-Maps…`
                  : `Synthetisiere ${resolution}×${resolution} Textur + Normal/Roughness…`
              }
            />
          )}
        </section>

        {/* Right Preview, Seam Check & Export Actions */}
        <section className="xl:col-span-7 flex flex-col gap-4">
          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-3">
            {/* Preview Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-zinc-200 p-1 dark:border-zinc-800">
                {(
                  [
                    {id: '1x1', label: '1×1', icon: Square},
                    {id: '2x2', label: '2×2 Seam-Test', icon: Grid2x2},
                    {id: '3x3', label: '3×3 Endlos', icon: Grid3x3},
                    {id: '3d', label: '3D Material', icon: Box},
                  ] as const
                ).map((v) => {
                  const Icon = v.icon;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setPreviewLayout(v.id)}
                      className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                        previewLayout === v.id
                          ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                          : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {v.label}
                    </button>
                  );
                })}
              </div>

              {previewLayout === '3d' ? (
                <div className="flex items-center gap-1">
                  {(['sphere', 'box'] as const).map((sh) => (
                    <button
                      key={sh}
                      type="button"
                      onClick={() => setPreviewShape3D(sh)}
                      className={`rounded border px-2 py-1 text-[11px] font-medium ${
                        previewShape3D === sh
                          ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                      }`}
                    >
                      {sh === 'sphere' ? 'Kugel' : 'Würfel'}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      {id: 'albedo', label: 'Albedo'},
                      {id: 'bump', label: 'Normal'},
                      {id: 'roughness', label: 'Roughness'},
                    ] as const
                  ).map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setMapChannel(ch.id)}
                      className={`rounded border px-2 py-1 text-[11px] font-medium ${
                        mapChannel === ch.id
                          ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                      }`}
                    >
                      {ch.label}
                    </button>
                  ))}
                  {previewLayout !== '1x1' && (
                    <button
                      type="button"
                      onClick={() => setShowSeamGrid((g) => !g)}
                      className={`rounded border px-2 py-1 text-[11px] font-medium ${
                        showSeamGrid
                          ? 'border-amber-500 text-amber-500'
                          : 'border-zinc-300 text-zinc-500 dark:border-zinc-700'
                      }`}
                    >
                      Naht-Linien
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Preview Canvas */}
            <div className="relative h-[420px] w-full overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950 dark:border-zinc-800">
              {previewLayout === '3d' ? (
                <div ref={preview3DMountRef} className="h-full w-full" />
              ) : activePreviewDataUrl ? (
                <div
                  className="h-full w-full"
                  style={
                    previewLayout === '1x1'
                      ? {
                          backgroundImage: `url("${activePreviewDataUrl}")`,
                          backgroundSize: 'contain',
                          backgroundRepeat: 'no-repeat',
                          backgroundPosition: 'center',
                        }
                      : {
                          backgroundImage: `url("${activePreviewDataUrl}")`,
                          backgroundSize: previewLayout === '2x2' ? '50% 50%' : '33.333% 33.333%',
                          backgroundRepeat: 'repeat',
                          backgroundPosition: 'top left',
                        }
                  }
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-zinc-500">
                  Noch keine Textur generiert.
                </div>
              )}

              {/* Seam Line Overlay to verify H+V continuity */}
              {showSeamGrid && previewLayout !== '1x1' && previewLayout !== '3d' && (
                <div className="pointer-events-none absolute inset-0">
                  {previewLayout === '2x2' ? (
                    <>
                      <div className="absolute inset-y-0 left-1/2 w-px border-l border-dashed border-amber-400/80" />
                      <div className="absolute inset-x-0 top-1/2 h-px border-t border-dashed border-amber-400/80" />
                    </>
                  ) : (
                    <>
                      <div className="absolute inset-y-0 left-1/3 w-px border-l border-dashed border-amber-400/80" />
                      <div className="absolute inset-y-0 left-2/3 w-px border-l border-dashed border-amber-400/80" />
                      <div className="absolute inset-x-0 top-1/3 h-px border-t border-dashed border-amber-400/80" />
                      <div className="absolute inset-x-0 top-2/3 h-px border-t border-dashed border-amber-400/80" />
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Export, Send to 3D & Save to Lager Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!activePreviewDataUrl || exporting}
                  onClick={() => void handleDownload('png')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  PNG Export
                </button>
                <button
                  type="button"
                  disabled={!activePreviewDataUrl || exporting}
                  onClick={() => void handleDownload('webp')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  WebP Export
                </button>
                <button
                  type="button"
                  disabled={!result}
                  onClick={() => handleSendTo3D('A')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Send className="h-3.5 w-3.5" />
                  3D Modell A
                </button>
                <button
                  type="button"
                  disabled={!result}
                  onClick={() => handleSendTo3D('B')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Send className="h-3.5 w-3.5" />
                  3D Modell B
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={lagerName}
                  onChange={(e) => setLagerName(e.target.value)}
                  placeholder="Name fürs Lager..."
                  className="w-36 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                />
                <button
                  type="button"
                  disabled={!result}
                  onClick={() => void handleSaveToLager()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-900 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-200 dark:text-white dark:hover:bg-zinc-800"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Ins Lager
                </button>
              </div>
            </div>

            {exporting && (
              <TaskProgressBar
                indeterminate
                compact
                label="Exportiere Textur-Datei…"
              />
            )}
          </div>

          {/* Texture Lager (Browser IndexedDB — Desktop Folder Ready for Tauri / Electron) */}
          <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Textur-Lager ({lagerItems.length})
                </h3>
                <p className="text-[11px] text-zinc-500">
                  {isElectronLagerActive()
                    ? 'Nativer Electron-Desktop-Ordner (PNG/WebP + Metadaten) — direkt nutzbar im 3D-Animator.'
                    : 'Lokaler Browser-Cache (IndexedDB) — im Electron-Export automatisch als echter Desktop-Ordner.'}
                </p>
              </div>
              {isElectronLagerActive() && (
                <button
                  type="button"
                  onClick={() => void openElectronLagerFolder()}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Ordner öffnen
                </button>
              )}
            </div>

            {lagerItems.length === 0 ? (
              <p className="rounded-lg border border-dashed border-zinc-200 py-5 text-center text-xs text-zinc-400 dark:border-zinc-800">
                Noch keine Texturen im Lager gespeichert.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {lagerItems.map((item) => (
                  <div
                    key={item.id}
                    className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/60"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setResult({
                          albedoDataUrl: item.albedoDataUrl,
                          bumpDataUrl: item.bumpDataUrl || item.albedoDataUrl,
                          roughnessDataUrl: item.roughnessDataUrl || item.albedoDataUrl,
                          width: item.resolution,
                          height: item.resolution,
                          format: item.format,
                          seamless: item.seamless,
                          style: item.style,
                          resolvedColors: {primary: primaryColor, secondary: secondaryColor, accent: accentColor},
                        });
                        setStatusMsg(`„${item.name}“ aus dem Lager geladen.`);
                      }}
                      className="block aspect-square w-full overflow-hidden bg-zinc-950"
                    >
                      <img src={item.albedoDataUrl} alt={item.name} className="h-full w-full object-cover" />
                    </button>
                    <div className="p-2 space-y-1.5">
                      <p className="truncate text-[11px] font-semibold">{item.name}</p>
                      <p className="font-mono text-[10px] text-zinc-500">
                        {item.style} · {item.resolution}px · {item.seamless ? 'Seamless' : 'Flat'}
                      </p>
                      <div className="flex items-center justify-between gap-1 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            queueTextureFor3DStudio({
                              targetModel: 'A',
                              name: item.name,
                              albedoDataUrl: item.albedoDataUrl,
                              bumpDataUrl: item.bumpDataUrl,
                              roughnessDataUrl: item.roughnessDataUrl,
                              seamless: item.seamless,
                            });
                            if (onOpen3DStudio) onOpen3DStudio();
                          }}
                          className="flex-1 rounded border border-zinc-300 py-1 text-[10px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                        >
                          → 3D (A)
                        </button>
                        <button
                          type="button"
                          title="Aus Lager entfernen"
                          onClick={() => void deleteTextureFromLager(item.id)}
                          className="rounded border border-zinc-300 p-1 text-zinc-400 hover:text-red-500 dark:border-zinc-700"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
