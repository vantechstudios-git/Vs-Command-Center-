import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {
  Play,
  Pause,
  RotateCcw,
  Upload,
  Wand2,
  Code2,
  Sliders,
  Flame,
  Bone,
  Plus,
  Trash2,
  Copy,
  Check,
  AlertCircle,
  Loader2,
  Download,
  Eye,
  EyeOff,
  Footprints,
  KeyRound,
  Search,
  Users,
  Sparkles,
  Swords,
  X,
} from 'lucide-react';
import {commandAdapter} from '../core/runtimeAdapter';
import type {
  ParticleEmitterConfig,
  ParticlePreset,
  RigAnimationScript,
  RigBoneMapping,
  ScriptParticleCue,
  StudioShaderMode,
} from '../shared/types';
import {
  applyStudioShader,
  createHumanoidTestRig,
  evaluateDuoRigScriptAtTime,
  getRelativeNodeTransform,
  IDLE_BREATHE_SCRIPT,
  load3DModelFromFile,
  resetRigToRestPose,
  resolveRigNodeByTarget,
  StudioParticleSystem,
  suggestSemanticMappingForBone,
  TEST_WALKCYCLE_SCRIPT,
  WAVE_GREET_SCRIPT,
  type LoadedStudioModel,
} from '../utils/studioRigEngine';
import {
  ANIME_20S_FIGHT_SCRIPT,
  ANIME_CLASH_DUO_SCRIPT,
  buildWebGeminiContextBlock,
  parseAnyAnimationScript,
  serializeToVSCacode,
} from '../utils/vscacode';
import {triggerBlobDownload} from '../utils/formatters';

type StudioTab = 'rig' | 'ai-script' | 'manual' | 'particles';
type GizmoMode = 'off' | 'rotate' | 'translate';

const SHADER_OPTIONS: Array<{id: StudioShaderMode; label: string}> = [
  {id: 'pbr', label: 'PBR'},
  {id: 'cel', label: 'Cel / Toon'},
  {id: 'rim', label: 'Rim GLSL'},
  {id: 'clay', label: 'Clay'},
  {id: 'xray', label: 'X-Ray'},
  {id: 'wireframe', label: 'Wire'},
];

const PARTICLE_PRESETS: Array<{id: ParticlePreset; label: string; defaultColor: string}> = [
  {id: 'sparks', label: 'Funken', defaultColor: '#ffffff'},
  {id: 'smoke', label: 'Rauch / Staub', defaultColor: '#d4d4d8'},
  {id: 'aura', label: 'Magie / Aura', defaultColor: '#e4e4e7'},
  {id: 'ember', label: 'Glut / Aufstieg', defaultColor: '#fca5a5'},
  {id: 'snow', label: 'Schnee / Drift', defaultColor: '#f4f4f5'},
];

const AI_PROMPT_EXAMPLES = [
  'Stolzer Siegessprung mit ausgebreiteten Armen und weißen Funken an beiden Händen',
  'Müdes, langsames Gehen mit hängenden Schultern und gesenktem Kopf',
  'Dynamische Kampf-Bereitschaft mit erhobener Deckung und Rauch unter den Füßen',
  'Herzliches Winken mit der rechten Hand und leichtem Hüftschwung',
];

const _scratchPos = new THREE.Vector3();

export function ThreeDStudioTab() {
  const canvasMountRef = useRef<HTMLDivElement>(null);

  const [studioTab, setStudioTab] = useState<StudioTab>('rig');
  const [modelLabel, setModelLabel] = useState('VSA Test-Figur (Humanoid Rig)');
  const [mappings, setMappings] = useState<RigBoneMapping[]>([]);
  const [hasModelB, setHasModelB] = useState(false);
  const [modelBLabel, setModelBLabel] = useState('VSA Rival B (Obsidian Rig)');
  const [mappingsB, setMappingsB] = useState<RigBoneMapping[]>([]);
  const [activeSlot, setActiveSlot] = useState<'A' | 'B'>('A');
  const [selectedRawName, setSelectedRawName] = useState<string>('RightShoulder');
  const [rigSearch, setRigSearch] = useState('');

  const [shaderMode, setShaderMode] = useState<StudioShaderMode>('pbr');
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('rotate');

  // Animation & Script state (VSCacode default for token efficiency, JSON also supported)
  const [scriptFormat, setScriptFormat] = useState<'vscacode' | 'json'>('vscacode');
  const [activeScript, setActiveScript] = useState<RigAnimationScript>(TEST_WALKCYCLE_SCRIPT);
  const [scriptText, setScriptText] = useState(() => serializeToVSCacode(TEST_WALKCYCLE_SCRIPT));
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(true);
  const [playhead, setPlayhead] = useState(0);
  const [speed, setSpeed] = useState(1);

  // Manual pose readout for selected bone
  const [poseRot, setPoseRot] = useState<[number, number, number]>([0, 0, 0]);
  const [posePos, setPosePos] = useState<[number, number, number]>([0, 0, 0]);

  // AI Script Generator & Web-Gemini Context Block Modal state
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiDuration, setAiDuration] = useState(2.4);
  const [aiLoop, setAiLoop] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{ok: boolean; msg: string} | null>(null);
  const [copiedPromptSchema, setCopiedPromptSchema] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [contextBlockText, setContextBlockText] = useState('');

  // Model loading state
  const [modelLoading, setModelLoading] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  // Particle emitters state
  const [emitters, setEmitters] = useState<ParticleEmitterConfig[]>([
    {
      id: 'emit-1',
      name: 'Hand-Funken',
      target: 'rechte_hand',
      preset: 'sparks',
      active: false,
      rate: 24,
      burstCount: 36,
      color: '#ffffff',
      size: 0.12,
      speed: 2.0,
      gravity: 3.0,
      lifetime: 0.9,
    },
  ]);

  // Refs synced to Three.js animation loop without tearing down WebGL context
  const modelRef = useRef<LoadedStudioModel | null>(null);
  const modelBRef = useRef<LoadedStudioModel | null>(null);
  const mappingsRef = useRef<RigBoneMapping[]>([]);
  const mappingsBRef = useRef<RigBoneMapping[]>([]);
  const activeSlotRef = useRef<'A' | 'B'>('A');
  const scriptFormatRef = useRef<'vscacode' | 'json'>('vscacode');
  const activeScriptRef = useRef<RigAnimationScript>(TEST_WALKCYCLE_SCRIPT);
  const playingRef = useRef(true);
  const playheadRef = useRef(0);
  const speedRef = useRef(1);
  const emittersRef = useRef<ParticleEmitterConfig[]>(emitters);
  const selectedRawNameRef = useRef(selectedRawName);
  const shaderModeRef = useRef<StudioShaderMode>(shaderMode);
  const showSkeletonRef = useRef(showSkeleton);
  const gizmoModeRef = useRef<GizmoMode>(gizmoMode);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orbitRef = useRef<OrbitControls | null>(null);
  const transformRef = useRef<TransformControls | null>(null);
  const particleSysRef = useRef<StudioParticleSystem | null>(null);
  const selectionRingRef = useRef<THREE.Mesh | null>(null);
  const lastCueTimeRef = useRef<number>(-1);
  const manualOverrideRef = useRef<boolean>(false);

  mappingsRef.current = mappings;
  mappingsBRef.current = mappingsB;
  activeSlotRef.current = activeSlot;
  scriptFormatRef.current = scriptFormat;
  activeScriptRef.current = activeScript;
  playingRef.current = playing;
  speedRef.current = speed;
  emittersRef.current = emitters;
  selectedRawNameRef.current = selectedRawName;
  shaderModeRef.current = shaderMode;
  showSkeletonRef.current = showSkeleton;
  gizmoModeRef.current = gizmoMode;

  const activeMappings = activeSlot === 'B' && hasModelB ? mappingsB : mappings;

  const selectedMapping = useMemo(
    () => activeMappings.find((m) => m.rawName === selectedRawName) || null,
    [activeMappings, selectedRawName],
  );

  const formatScriptText = useCallback(
    (script: RigAnimationScript, fmt: 'vscacode' | 'json' = scriptFormatRef.current) =>
      fmt === 'vscacode' ? serializeToVSCacode(script) : JSON.stringify(script, null, 2),
    [],
  );

  const syncSceneLayout = useCallback(() => {
    const modA = modelRef.current;
    const modB = modelBRef.current;
    if (modA) {
      if (modB) {
        modA.root.position.set(-1.1, 0, 0);
        modA.root.rotation.set(0, Math.PI / 2, 0);
      } else {
        modA.root.position.set(0, 0, 0);
        modA.root.rotation.set(0, 0, 0);
      }
      modA.root.updateMatrixWorld(true);
    }
    if (modB) {
      modB.root.position.set(1.1, 0, 0);
      modB.root.rotation.set(0, -Math.PI / 2, 0);
      modB.root.updateMatrixWorld(true);
    }
  }, []);

  const syncPoseReadout = useCallback(() => {
    const mod = activeSlotRef.current === 'B' && modelBRef.current ? modelBRef.current : modelRef.current;
    if (!mod) return;
    const node = mod.nodes.find((n) => n.rawName === selectedRawNameRef.current);
    if (!node) return;
    const rel = getRelativeNodeTransform(node);
    setPoseRot(rel.rot);
    setPosePos(rel.pos);
  }, []);

  const mountModelB = useCallback(
    (loadedB: LoadedStudioModel) => {
      const scene = sceneRef.current;
      const transform = transformRef.current;
      if (!scene) return;
      if (transform && activeSlotRef.current === 'B') transform.detach();

      if (modelBRef.current) {
        scene.remove(modelBRef.current.root);
        modelBRef.current.skeletonHelpers.forEach((h) => {
          scene.remove(h);
          h.dispose();
        });
      }

      modelBRef.current = loadedB;
      scene.add(loadedB.root);
      loadedB.skeletonHelpers.forEach((h) => {
        h.visible = showSkeletonRef.current;
        scene.add(h);
      });

      applyStudioShader(loadedB.root, shaderModeRef.current);
      setHasModelB(true);
      setModelBLabel(loadedB.label);
      setMappingsB(loadedB.mappings);
      syncSceneLayout();
    },
    [syncSceneLayout],
  );

  const removeModelB = useCallback(() => {
    const scene = sceneRef.current;
    const transform = transformRef.current;
    if (transform && activeSlotRef.current === 'B') transform.detach();
    if (scene && modelBRef.current) {
      scene.remove(modelBRef.current.root);
      modelBRef.current.skeletonHelpers.forEach((h) => {
        scene.remove(h);
        h.dispose();
      });
    }
    modelBRef.current = null;
    setHasModelB(false);
    setMappingsB([]);
    setActiveSlot('A');
    activeSlotRef.current = 'A';
    syncSceneLayout();
  }, [syncSceneLayout]);

  const mountStudioModel = useCallback(
    (loaded: LoadedStudioModel, slot: 'A' | 'B' = 'A') => {
      if (slot === 'B') {
        mountModelB(loaded);
        setActiveSlot('B');
        activeSlotRef.current = 'B';
        const firstBoneB = loaded.mappings[0]?.rawName || '';
        setSelectedRawName(firstBoneB);
        selectedRawNameRef.current = firstBoneB;
        return;
      }

      const scene = sceneRef.current;
      const transform = transformRef.current;
      if (!scene) return;

      if (transform) transform.detach();

      if (modelRef.current) {
        scene.remove(modelRef.current.root);
        modelRef.current.skeletonHelpers.forEach((h) => {
          scene.remove(h);
          h.dispose();
        });
      }

      modelRef.current = loaded;
      scene.add(loaded.root);
      loaded.skeletonHelpers.forEach((h) => {
        h.visible = showSkeletonRef.current;
        scene.add(h);
      });

      applyStudioShader(loaded.root, shaderModeRef.current);
      syncSceneLayout();

      setModelLabel(loaded.label);
      setMappings(loaded.mappings);
      setActiveSlot('A');
      activeSlotRef.current = 'A';
      const firstBone = loaded.mappings[0]?.rawName || '';
      setSelectedRawName(firstBone);
      selectedRawNameRef.current = firstBone;
      manualOverrideRef.current = false;

      if (loaded.label.includes('Test-Figur')) {
        setActiveScript(TEST_WALKCYCLE_SCRIPT);
        setScriptText(formatScriptText(TEST_WALKCYCLE_SCRIPT));
        setPlaying(true);
      } else {
        const emptyScript: RigAnimationScript = {
          name: `${loaded.label.replace(/\.[^.]+$/, '')} Script`,
          durationSec: 2.0,
          loop: true,
          tracks: [],
          particles: [],
        };
        setActiveScript(emptyScript);
        setScriptText(formatScriptText(emptyScript));
        setPlaying(false);
      }
      playheadRef.current = 0;
      setPlayhead(0);
      lastCueTimeRef.current = -1;
    },
    [formatScriptText, mountModelB, syncSceneLayout],
  );

  // Initialize Three.js Scene & WebGLRenderer once
  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(320, container.clientHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x09090b);
    scene.fog = new THREE.FogExp2(0x09090b, 0.045);
    sceneRef.current = scene;

    // Studio reflection environment
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 100);
    camera.position.set(2.2, 1.65, 3.1);
    cameraRef.current = camera;

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.set(0, 0.9, 0);
    orbit.enableDamping = !isSoftwareGl;
    orbit.dampingFactor = 0.07;
    orbit.minDistance = 0.8;
    orbit.maxDistance = 12;
    orbit.maxPolarAngle = Math.PI * 0.49;
    orbit.update();
    orbitRef.current = orbit;

    // 3-Point Studio Lighting (Warm Key + Cool Sky/Ground Fill + Rim Light)
    const hemi = new THREE.HemisphereLight(0xd4e4ff, 0x18181b, 0.65);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff5e8, 2.2);
    keyLight.position.set(3.5, 5.5, 4.0);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 16;
    const d = 2.5;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xe0ecff, 1.25);
    rimLight.position.set(-3.0, 3.2, -3.5);
    scene.add(rimLight);

    // Ground plane + crisp grid + contact shadow disc
    const floorGeo = new THREE.PlaneGeometry(24, 24);
    const floorMat = new THREE.MeshStandardMaterial({color: 0x0f0f12, roughness: 0.9, metalness: 0.05});
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(12, 24, 0x3f3f46, 0x1f1f23);
    grid.position.y = 0.004;
    scene.add(grid);

    // Radial contact grounding shadow
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const sctx = shadowCanvas.getContext('2d')!;
    const sgrad = sctx.createRadialGradient(64, 64, 4, 64, 64, 60);
    sgrad.addColorStop(0, 'rgba(0,0,0,0.65)');
    sgrad.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = sgrad;
    sctx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    shadowTex.colorSpace = THREE.SRGBColorSpace;
    const contactMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.4, 1.4),
      new THREE.MeshBasicMaterial({map: shadowTex, transparent: true, depthWrite: false, opacity: 0.6}),
    );
    contactMesh.rotation.x = -Math.PI / 2;
    contactMesh.position.y = 0.008;
    scene.add(contactMesh);

    // Selection indicator ring around active bone
    const ringGeo = new THREE.RingGeometry(0.055, 0.078, 24);
    const ringMat = new THREE.MeshBasicMaterial({color: 0xffffff, side: THREE.DoubleSide, depthTest: false});
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.renderOrder = 10;
    ringMesh.visible = false;
    scene.add(ringMesh);
    selectionRingRef.current = ringMesh;

    // TransformControls for interactive bone posing
    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.7);
    transform.setMode('rotate');
    transform.setSpace('local');
    scene.add(transform.getHelper());
    transformRef.current = transform;

    transform.addEventListener('dragging-changed', (ev) => {
      orbit.enabled = !ev.value;
      if (ev.value) {
        manualOverrideRef.current = true;
        playingRef.current = false;
        setPlaying(false);
      }
    });
    transform.addEventListener('objectChange', () => {
      manualOverrideRef.current = true;
      syncPoseReadout();
    });

    // Particle system
    const particleSys = new StudioParticleSystem();
    scene.add(particleSys.points);
    particleSysRef.current = particleSys;

    // Mount default procedural Humanoid Test Character
    const testRig = createHumanoidTestRig();
    mountStudioModel(testRig);

    // Click raycasting on character to pick bone/part
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPos = {x: 0, y: 0};

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = {x: e.clientX, y: e.clientY};
    };

    const onPointerUp = (e: PointerEvent) => {
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 5 || !modelRef.current || transform.dragging) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const pickTargets: THREE.Object3D[] = [...modelRef.current.root.children];
      if (modelBRef.current) pickTargets.push(...modelBRef.current.root.children);
      const hits = raycaster.intersectObjects(pickTargets, true);
      if (hits.length > 0) {
        const hitObj = hits[0].object;
        // Determine whether hit belongs to Model B or Model A
        let hitModel = modelRef.current;
        let hitSlot: 'A' | 'B' = 'A';
        if (modelBRef.current) {
          let p: THREE.Object3D | null = hitObj;
          while (p) {
            if (p === modelBRef.current.root) {
              hitModel = modelBRef.current;
              hitSlot = 'B';
              break;
            }
            p = p.parent;
          }
        }
        const taggedBone = hitObj.userData.rigTargetRawName as string | undefined;
        let matchedRaw = taggedBone;
        if (!matchedRaw) {
          let curr: THREE.Object3D | null = hitObj;
          while (curr) {
            if (hitModel.nodes.some((n) => n.rawName === curr!.name)) {
              matchedRaw = curr.name;
              break;
            }
            curr = curr.parent;
          }
        }
        if (matchedRaw) {
          setActiveSlot(hitSlot);
          activeSlotRef.current = hitSlot;
          setSelectedRawName(matchedRaw);
          selectedRawNameRef.current = matchedRaw;
          syncPoseReadout();
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // Resize observer
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(260, Math.floor(entry.contentRect.width));
      const h = Math.max(260, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    // Pre-compile shaders on hardware GPU
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // Animation loop with Software-WebGL afterDraw pacing
    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let uiSyncAccum = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const tick = () => {
      if (disposed) return;
      if (container.clientWidth === 0 || container.clientHeight === 0) {
        lastTime = performance.now();
        if (isSoftwareGl) frameId = window.setTimeout(tick, 120);
        else frameId = requestAnimationFrame(tick);
        return;
      }

      const now = performance.now();
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const mod = modelRef.current;
      const modB = modelBRef.current;
      const script = activeScriptRef.current;

      if (mod && playingRef.current && script.durationSec > 0) {
        const prevT = playheadRef.current;
        let nextT = prevT + dt * speedRef.current;
        let wrapped = false;
        if (nextT >= script.durationSec) {
          if (script.loop) {
            nextT = nextT % script.durationSec;
            wrapped = true;
          } else {
            nextT = script.durationSec;
            playingRef.current = false;
            setPlaying(false);
          }
        }
        playheadRef.current = nextT;
        manualOverrideRef.current = false;

        evaluateDuoRigScriptAtTime(
          script,
          nextT,
          mod.nodes,
          mappingsRef.current,
          modB ? modB.nodes : null,
          modB ? mappingsBRef.current : null,
        );

        // Fire script particle cues when playhead crosses cue.t
        script.particles.forEach((cue) => {
          const crossed = wrapped
            ? cue.t >= prevT || cue.t <= nextT
            : cue.t > prevT && cue.t <= nextT;
          if (crossed) {
            if (cue.target === 'world') {
              _scratchPos.set(0, 0.05, 0);
            } else {
              const useB = /^B\./i.test(cue.target.trim()) && modB;
              const targetNode = useB
                ? resolveRigNodeByTarget(cue.target, modB.nodes, mappingsBRef.current)
                : resolveRigNodeByTarget(cue.target, mod.nodes, mappingsRef.current);
              if (targetNode) targetNode.object.getWorldPosition(_scratchPos);
              else _scratchPos.set(0, 1.0, 0);
            }
            particleSys.spawnBurst(
              _scratchPos,
              cue.preset,
              cue.count,
              cue.color,
              cue.speed ?? 1.8,
              cue.gravity,
              cue.lifetime ?? 1.0,
              cue.size ?? 0.14,
            );
          }
        });

        uiSyncAccum += dt;
        if (uiSyncAccum >= 0.05) {
          uiSyncAccum = 0;
          setPlayhead(nextT);
          syncPoseReadout();
        }
      }

      // Continuous particle emitters
      if (mod) {
        emittersRef.current.forEach((em) => {
          const useB = /^B\./i.test(em.target.trim()) && modB;
          particleSys.emitContinuous(
            em,
            dt,
            useB ? modB.nodes : mod.nodes,
            useB ? mappingsBRef.current : mappingsRef.current,
          );
        });

        // Update selection ring world position
        const activeMod = activeSlotRef.current === 'B' && modB ? modB : mod;
        const selNode = activeMod.nodes.find((n) => n.rawName === selectedRawNameRef.current);
        if (selNode && selectionRingRef.current) {
          selNode.object.getWorldPosition(_scratchPos);
          selectionRingRef.current.position.copy(_scratchPos);
          selectionRingRef.current.lookAt(camera.position);
          selectionRingRef.current.visible = !playingRef.current || gizmoModeRef.current !== 'off';
        }
      }

      particleSys.update(dt);
      orbit.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };

    if (isSoftwareGl) frameId = window.setTimeout(tick, 16);
    else frameId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      transform.dispose();
      orbit.dispose();
      particleSys.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [mountStudioModel, syncPoseReadout]);

  // Attach/detach TransformControls when selected bone, gizmo mode, or playing state changes
  useEffect(() => {
    const transform = transformRef.current;
    const mod = activeSlot === 'B' && modelBRef.current ? modelBRef.current : modelRef.current;
    if (!transform || !mod) return;

    const node = mod.nodes.find((n) => n.rawName === selectedRawName);
    if (!node || gizmoMode === 'off' || playing) {
      transform.detach();
    } else {
      transform.setMode(gizmoMode);
      transform.attach(node.object);
    }
    syncPoseReadout();
  }, [activeSlot, selectedRawName, gizmoMode, playing, syncPoseReadout]);

  // Toggle SkeletonHelper visibility across both models
  useEffect(() => {
    modelRef.current?.skeletonHelpers.forEach((h) => {
      h.visible = showSkeleton;
    });
    modelBRef.current?.skeletonHelpers.forEach((h) => {
      h.visible = showSkeleton;
    });
  }, [showSkeleton]);

  // Apply Shader mode live across both models
  useEffect(() => {
    if (modelRef.current) {
      applyStudioShader(modelRef.current.root, shaderMode);
    }
    if (modelBRef.current) {
      applyStudioShader(modelBRef.current.root, shaderMode);
    }
  }, [shaderMode]);

  // Keyboard shortcuts for TransformControls (R = Rotate, G = Move, Space = Play/Pause)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'r' || e.key === 'R') setGizmoMode('rotate');
      else if (e.key === 'g' || e.key === 'G') setGizmoMode('translate');
      else if (e.key === 'Escape') setGizmoMode('off');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleModelUpload = async (file: File, targetSlot: 'A' | 'B' = activeSlot) => {
    setModelLoading(true);
    setModelError(null);
    try {
      const loaded = await load3DModelFromFile(file);
      mountStudioModel(loaded, targetSlot);
      setStudioTab('rig');
    } catch (err) {
      setModelError(err instanceof Error ? err.message : '3D-Modell konnte nicht geladen werden.');
    } finally {
      setModelLoading(false);
    }
  };

  const ensureModelBIfNeeded = useCallback(
    (script: RigAnimationScript) => {
      const needsB =
        script.tracks.some((tr) => /^B\./i.test(tr.target.trim())) ||
        script.particles.some((p) => /^B\./i.test(p.target.trim()));
      if (needsB && !modelBRef.current) {
        mountModelB(createHumanoidTestRig('B'));
        if (cameraRef.current && orbitRef.current) {
          cameraRef.current.position.set(0, 1.85, 4.35);
          orbitRef.current.target.set(0, 0.9, 0);
          orbitRef.current.update();
        }
      }
    },
    [mountModelB],
  );

  const scrubTo = (t: number) => {
    setPlaying(false);
    playingRef.current = false;
    const clamped = Math.max(0, Math.min(activeScript.durationSec, t));
    playheadRef.current = clamped;
    setPlayhead(clamped);
    if (modelRef.current) {
      evaluateDuoRigScriptAtTime(
        activeScript,
        clamped,
        modelRef.current.nodes,
        mappings,
        modelBRef.current ? modelBRef.current.nodes : null,
        modelBRef.current ? mappingsB : null,
      );
      syncPoseReadout();
    }
  };

  const loadPresetScript = (preset: RigAnimationScript) => {
    ensureModelBIfNeeded(preset);
    setActiveScript(preset);
    setScriptText(formatScriptText(preset));
    setScriptError(null);
    playheadRef.current = 0;
    setPlayhead(0);
    setPlaying(true);
    if (modelRef.current) {
      evaluateDuoRigScriptAtTime(
        preset,
        0,
        modelRef.current.nodes,
        mappings,
        modelBRef.current ? modelBRef.current.nodes : null,
        modelBRef.current ? mappingsB : null,
      );
    }
  };

  const applyManualBoneDelta = (nextRot: [number, number, number], nextPos: [number, number, number]) => {
    setPoseRot(nextRot);
    setPosePos(nextPos);
    const mod = activeSlot === 'B' && modelBRef.current ? modelBRef.current : modelRef.current;
    if (!mod) return;
    const node = mod.nodes.find((n) => n.rawName === selectedRawName);
    if (!node) return;
    setPlaying(false);
    playingRef.current = false;
    manualOverrideRef.current = true;

    const e = new THREE.Euler(
      THREE.MathUtils.degToRad(nextRot[0]),
      THREE.MathUtils.degToRad(nextRot[1]),
      THREE.MathUtils.degToRad(nextRot[2]),
      'XYZ',
    );
    const dq = new THREE.Quaternion().setFromEuler(e);
    node.object.quaternion.copy(node.restQuat).multiply(dq);
    node.object.position.set(
      node.restPos.x + nextPos[0],
      node.restPos.y + nextPos[1],
      node.restPos.z + nextPos[2],
    );
  };

  const recordKeyframeAtPlayhead = () => {
    if (!selectedMapping) return;
    const t = Number(playhead.toFixed(2));
    const baseName = selectedMapping.semanticName || selectedMapping.rawName;
    const targetName = hasModelB ? `${activeSlot}.${baseName}` : baseName;

    setActiveScript((prev) => {
      const nextTracks = [...prev.tracks];
      const trackIdx = nextTracks.findIndex(
        (tr) =>
          tr.target.toLowerCase() === targetName.toLowerCase() ||
          (!hasModelB &&
            (tr.target.toLowerCase() === selectedMapping.semanticName.toLowerCase() ||
              tr.target.toLowerCase() === selectedMapping.rawName.toLowerCase())),
      );

      const newKf = {
        t,
        rot: [...poseRot] as [number, number, number],
        ...(Math.abs(posePos[0]) > 0.001 || Math.abs(posePos[1]) > 0.001 || Math.abs(posePos[2]) > 0.001
          ? {pos: [...posePos] as [number, number, number]}
          : {}),
      };

      if (trackIdx === -1) {
        nextTracks.push({
          target: targetName,
          easing: 'easeInOut',
          keyframes: [newKf],
        });
      } else {
        const filtered = nextTracks[trackIdx].keyframes.filter((k) => Math.abs(k.t - t) > 0.04);
        filtered.push(newKf);
        filtered.sort((a, b) => a.t - b.t);
        nextTracks[trackIdx] = {...nextTracks[trackIdx], target: targetName, keyframes: filtered};
      }

      const updated: RigAnimationScript = {...prev, tracks: nextTracks};
      setScriptText(formatScriptText(updated));
      return updated;
    });
  };

  const deleteKeyframe = (target: string, t: number) => {
    setActiveScript((prev) => {
      const nextTracks = prev.tracks
        .map((tr) =>
          tr.target === target
            ? {...tr, keyframes: tr.keyframes.filter((k) => Math.abs(k.t - t) > 0.01)}
            : tr,
        )
        .filter((tr) => tr.keyframes.length > 0);
      const updated = {...prev, tracks: nextTracks};
      setScriptText(formatScriptText(updated));
      return updated;
    });
  };

  const applyScriptFromEditor = () => {
    try {
      const {script: normalized, format} = parseAnyAnimationScript(scriptText);
      ensureModelBIfNeeded(normalized);
      setActiveScript(normalized);
      setScriptFormat(format);
      setScriptText(formatScriptText(normalized, format));
      setScriptError(null);
      playheadRef.current = 0;
      setPlayhead(0);
      setPlaying(true);
      if (modelRef.current) {
        evaluateDuoRigScriptAtTime(
          normalized,
          0,
          modelRef.current.nodes,
          mappings,
          modelBRef.current ? modelBRef.current.nodes : null,
          modelBRef.current ? mappingsB : null,
        );
      }
    } catch (err) {
      setScriptError(err instanceof Error ? err.message : 'Ungültiges VSCacode- oder JSON-Script.');
    }
  };

  const handleGenerateAiScript = async () => {
    if (!aiPrompt.trim() || mappings.length === 0) return;
    setAiLoading(true);
    setAiFeedback(null);
    try {
      const combinedMappings = hasModelB
        ? [
            ...mappings.map((m) => ({
              semanticName: `A.${m.semanticName}`,
              rawName: m.rawName,
              description: `[Modell A links] ${m.description}`,
              parentRawName: m.parentRawName,
            })),
            ...mappingsB.map((m) => ({
              semanticName: `B.${m.semanticName}`,
              rawName: m.rawName,
              description: `[Modell B rechts] ${m.description}`,
              parentRawName: m.parentRawName,
            })),
          ]
        : mappings.map((m) => ({
            semanticName: m.semanticName,
            rawName: m.rawName,
            description: m.description,
            parentRawName: m.parentRawName,
          }));

      const res = await commandAdapter.generateRigAnimationScript({
        prompt: aiPrompt.trim(),
        durationSec: aiDuration,
        loop: aiLoop,
        modelLabel: hasModelB ? `${modelLabel} vs ${modelBLabel}` : modelLabel,
        rigMappings: combinedMappings,
      });
      ensureModelBIfNeeded(res.script);
      setActiveScript(res.script);
      setScriptText(formatScriptText(res.script));
      setScriptError(null);
      setAiFeedback({ok: true, msg: res.notes || `Script "${res.script.name}" angewendet.`});
      playheadRef.current = 0;
      setPlayhead(0);
      setPlaying(true);
    } catch (err) {
      setAiFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'KI-Animation konnte nicht erstellt werden.',
      });
    } finally {
      setAiLoading(false);
    }
  };

  const openWebGeminiContextModal = async () => {
    const doc = buildWebGeminiContextBlock({
      modelALabel: modelLabel,
      mappingsA: mappings,
      hasModelB,
      modelBLabel,
      mappingsB,
    });
    setContextBlockText(doc);
    setContextModalOpen(true);
    await navigator.clipboard.writeText(doc).catch(() => undefined);
    setCopiedPromptSchema(true);
    setTimeout(() => setCopiedPromptSchema(false), 2200);
  };

  const triggerEmitterBurst = (em: ParticleEmitterConfig) => {
    const mod = modelRef.current;
    const modB = modelBRef.current;
    const pSys = particleSysRef.current;
    if (!mod || !pSys) return;
    if (em.target === 'world') {
      _scratchPos.set(0, 0.05, 0);
    } else {
      const useB = /^B\./i.test(em.target.trim()) && modB;
      const node = useB
        ? resolveRigNodeByTarget(em.target, modB.nodes, mappingsB)
        : resolveRigNodeByTarget(em.target, mod.nodes, mappings);
      if (node) node.object.getWorldPosition(_scratchPos);
      else _scratchPos.set(0, 1.0, 0);
    }
    pSys.spawnBurst(_scratchPos, em.preset, em.burstCount, em.color, em.speed, em.gravity, em.lifetime, em.size);
  };

  const appendEmitterCueToScript = (em: ParticleEmitterConfig) => {
    const cue: ScriptParticleCue = {
      t: Number(playhead.toFixed(2)),
      target: em.target,
      preset: em.preset,
      count: em.burstCount,
      color: em.color,
      size: em.size,
      speed: em.speed,
      gravity: em.gravity,
      lifetime: em.lifetime,
    };
    setActiveScript((prev) => {
      const updated: RigAnimationScript = {...prev, particles: [...prev.particles, cue]};
      setScriptText(formatScriptText(updated));
      return updated;
    });
    triggerEmitterBurst(em);
  };

  const filteredMappings = useMemo(() => {
    const q = rigSearch.trim().toLowerCase();
    if (!q) return activeMappings;
    return activeMappings.filter(
      (m) =>
        m.semanticName.toLowerCase().includes(q) ||
        m.rawName.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q),
    );
  }, [activeMappings, rigSearch]);

  const selectedTrackKeyframes = useMemo(() => {
    if (!selectedMapping) return [];
    const prefixed = `${activeSlot}.${selectedMapping.semanticName}`.toLowerCase();
    const sem = selectedMapping.semanticName.toLowerCase();
    const raw = selectedMapping.rawName.toLowerCase();
    const tr = activeScript.tracks.find((t) => {
      const n = t.target.toLowerCase();
      return n === prefixed || ((activeSlot === 'A' || !hasModelB) && (n === sem || n === raw));
    });
    return tr?.keyframes || [];
  }, [activeScript, activeSlot, hasModelB, selectedMapping]);

  return (
    <div className="space-y-4">
      {/* Top Studio Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-950 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200">
            {modelLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {hasModelB ? `Modell ${activeSlot} laden` : '3D-Modell laden (FBX / GLB / OBJ / DAE)'}
            <input
              type="file"
              accept=".fbx,.glb,.gltf,.obj,.dae"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleModelUpload(f, activeSlot);
                e.target.value = '';
              }}
            />
          </label>

          <button
            type="button"
            onClick={() => mountStudioModel(createHumanoidTestRig('A'), 'A')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Footprints className="h-3.5 w-3.5" />
            Test-Figur A
          </button>

          <button
            type="button"
            onClick={() => {
              if (hasModelB) {
                removeModelB();
              } else {
                mountStudioModel(createHumanoidTestRig('B'), 'B');
              }
            }}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
              hasModelB
                ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                : 'border-zinc-300 text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {hasModelB ? 'Duo A & B aktiv (B entfernen)' : '+ Modell B (Kampf-Partner)'}
          </button>

          <button
            type="button"
            onClick={() => loadPresetScript(TEST_WALKCYCLE_SCRIPT)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Play className="h-3.5 w-3.5" />
            Test-Walkcycle
          </button>

          <button
            type="button"
            onClick={() => loadPresetScript(ANIME_20S_FIGHT_SCRIPT)}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeScript.name === ANIME_20S_FIGHT_SCRIPT.name
                ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                : 'border-zinc-300 text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
            }`}
          >
            <Swords className="h-3.5 w-3.5" />
            20s Test-Kampf (A vs B)
          </button>

          <button
            type="button"
            onClick={openWebGeminiContextModal}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-900 bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-zinc-200 dark:border-zinc-200 dark:bg-zinc-900 dark:text-white dark:hover:bg-zinc-800"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Web-Gemini Kontext (VSCacode)
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="font-mono tabular-nums">
            {hasModelB ? `A: ${mappings.length} · B: ${mappingsB.length} Bones` : `${modelLabel} · ${mappings.length} Bones`} · {activeScript.tracks.length} Tracks
          </span>
        </div>
      </div>

      {modelError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-300 bg-red-50/50 px-4 py-2.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{modelError}</span>
        </div>
      )}

      {/* Main 2-Column Studio Grid */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Left/Center: 3D WebGL Viewport + Transport Timeline */}
        <div className="xl:col-span-7 flex flex-col gap-3">
          <div className="relative h-[460px] w-full overflow-hidden rounded-xl border border-zinc-200 bg-[#09090b] dark:border-zinc-800">
            {/* Dedicated WebGL Mount Container */}
            <div ref={canvasMountRef} className="h-full w-full" />

            {/* Top-left subtle info */}
            <div className="pointer-events-none absolute top-3 left-3 z-10 flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950/90 px-2.5 py-1 text-[11px] font-medium text-zinc-200">
              <span>{activeScript.name}</span>
              <span className="text-zinc-500">/</span>
              <span className="font-mono text-zinc-400">
                {selectedMapping ? selectedMapping.semanticName : 'Kein Bone'}
              </span>
            </div>

            {/* Top-right Viewport Quick Tools */}
            <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowSkeleton((s) => !s)}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  showSkeleton
                    ? 'border-white bg-white text-zinc-950'
                    : 'border-zinc-700 bg-zinc-950/90 text-zinc-300 hover:border-zinc-500'
                }`}
              >
                {showSkeleton ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                Skelett
              </button>
              <button
                type="button"
                onClick={() => {
                  if (cameraRef.current && orbitRef.current) {
                    cameraRef.current.position.set(2.2, 1.65, 3.1);
                    orbitRef.current.target.set(0, 0.9, 0);
                    orbitRef.current.update();
                  }
                }}
                className="rounded-md border border-zinc-700 bg-zinc-950/90 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-zinc-500"
              >
                Kamera
              </button>
            </div>

            {/* Bottom-center Compact Shader & Gizmo Dock (Zero Viewport Occlusion) */}
            <div className="absolute bottom-3 left-1/2 z-10 flex max-w-[96%] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/95 p-1.5">
              <div className="flex items-center gap-0.5 border-r border-zinc-800 pr-1.5">
                {SHADER_OPTIONS.map((sh) => (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => setShaderMode(sh.id)}
                    className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                      shaderMode === sh.id
                        ? 'bg-white text-zinc-950'
                        : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
                    }`}
                  >
                    {sh.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5">
                {(
                  [
                    {id: 'off', label: 'Gizmo Aus'},
                    {id: 'rotate', label: 'Rotieren (R)'},
                    {id: 'translate', label: 'Schieben (G)'},
                  ] as Array<{id: GizmoMode; label: string}>
                ).map((gz) => (
                  <button
                    key={gz.id}
                    type="button"
                    onClick={() => setGizmoMode(gz.id)}
                    className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                      gizmoMode === gz.id
                        ? 'bg-zinc-800 text-white border border-zinc-600'
                        : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
                    }`}
                  >
                    {gz.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Transport & Keyframe Timeline Bar */}
          <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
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
                  onClick={() => scrubTo(0)}
                  title="Zurück auf 0s"
                  className="rounded-md border border-zinc-300 p-1.5 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={recordKeyframeAtPlayhead}
                  disabled={!selectedMapping}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Keyframe setzen
                </button>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1">
                  {[0.5, 1, 1.5].map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => setSpeed(sp)}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                        speed === sp
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-500 dark:border-zinc-800'
                      }`}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
                <span className="font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-300">
                  {playhead.toFixed(2)}s / {activeScript.durationSec.toFixed(2)}s
                </span>
              </div>
            </div>

            {/* Timeline Scrubber + Keyframe Markers */}
            <div className="relative pt-1">
              <input
                type="range"
                min={0}
                max={activeScript.durationSec}
                step={0.01}
                value={Math.min(activeScript.durationSec, playhead)}
                onChange={(e) => scrubTo(Number(e.target.value))}
                className="vs-range w-full"
              />
              <div className="relative mt-1 h-3 w-full">
                {selectedTrackKeyframes.map((kf, idx) => (
                  <button
                    key={`${kf.t}-${idx}`}
                    type="button"
                    title={`Keyframe bei ${kf.t}s`}
                    onClick={() => scrubTo(kf.t)}
                    style={{left: `${(kf.t / Math.max(0.1, activeScript.durationSec)) * 100}%`}}
                    className="absolute top-0 h-2.5 w-2.5 -translate-x-1/2 rotate-45 border border-zinc-950 bg-white dark:border-white dark:bg-zinc-950 hover:scale-125"
                  />
                ))}
                {activeScript.particles.map((cue, idx) => (
                  <button
                    key={`p-${cue.t}-${idx}`}
                    type="button"
                    title={`Partikel-Cue: ${cue.preset} bei ${cue.t}s`}
                    onClick={() => scrubTo(cue.t)}
                    style={{left: `${(cue.t / Math.max(0.1, activeScript.durationSec)) * 100}%`}}
                    className="absolute top-0 h-2 w-2 -translate-x-1/2 rounded-full bg-zinc-400"
                  />
                ))}
              </div>
            </div>

            {/* Quick Script Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-2.5 text-xs dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-zinc-500">Presets:</span>
                {[
                  TEST_WALKCYCLE_SCRIPT,
                  IDLE_BREATHE_SCRIPT,
                  WAVE_GREET_SCRIPT,
                  ANIME_CLASH_DUO_SCRIPT,
                  ANIME_20S_FIGHT_SCRIPT,
                ].map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => loadPresetScript(preset)}
                      className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        activeScript.name === preset.name
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                          : 'border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
                      }`}
                    >
                      {preset.name}
                    </button>
                  ),
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (modelRef.current) {
                    setPlaying(false);
                    playingRef.current = false;
                    resetRigToRestPose(modelRef.current.nodes);
                    if (modelBRef.current) resetRigToRestPose(modelBRef.current.nodes);
                    syncPoseReadout();
                  }
                }}
                className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Ruhepose (T-Pose)
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Rig Mapping, AI & Script, Manual Pose, Particles */}
        <section className="xl:col-span-5 flex flex-col rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/70">
          {/* 4 Studio Tabs */}
          <div className="grid grid-cols-4 gap-1 rounded-lg border border-zinc-200 p-1 dark:border-zinc-800">
            {[
              {id: 'rig', label: 'Rig & Namen', icon: Bone},
              {id: 'ai-script', label: 'KI & Script', icon: Wand2},
              {id: 'manual', label: 'Manuell', icon: Sliders},
              {id: 'particles', label: 'Partikel', icon: Flame},
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStudioTab(tab.id as StudioTab)}
                  className={`inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                    studioTab === tab.id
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

          <div className="mt-4 flex-1 space-y-4 overflow-y-auto max-h-[560px] pr-1">
            {/* TAB 1: Rig Mapping (Assign Semantic Names & Explanations) */}
            {studioTab === 'rig' && (
              <div className="space-y-3">
                {hasModelB && (
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-zinc-200 p-1 dark:border-zinc-800">
                    {(['A', 'B'] as const).map((slot) => (
                      <button
                        key={slot}
                        type="button"
                        onClick={() => {
                          setActiveSlot(slot);
                          activeSlotRef.current = slot;
                          const list = slot === 'B' ? mappingsB : mappings;
                          if (list[0]) setSelectedRawName(list[0].rawName);
                        }}
                        className={`rounded py-1 text-xs font-semibold transition-colors ${
                          activeSlot === slot
                            ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                            : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
                        }`}
                      >
                        Modell {slot} ({slot === 'A' ? mappings.length : mappingsB.length})
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Rig-Namen & Erklärungen {hasModelB ? `(Modell ${activeSlot})` : ''}
                    </h3>
                    <p className="text-[11px] text-zinc-500">
                      KI & VSCacode nutzen diese Namen & Achsen-Erklärungen direkt.
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const updater = (prev: RigBoneMapping[]) =>
                          prev.map((m) => {
                            const sug = suggestSemanticMappingForBone(m.rawName);
                            return {...m, semanticName: sug.semanticName, description: sug.description};
                          });
                        if (activeSlot === 'B' && hasModelB) setMappingsB(updater);
                        else setMappings(updater);
                      }}
                      className="rounded border border-zinc-300 px-2 py-1 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                    >
                      Auto-Erkennung
                    </button>
                    <button
                      type="button"
                      title="Rig-Mapping als JSON exportieren"
                      onClick={() =>
                        triggerBlobDownload(
                          new Blob([JSON.stringify(activeMappings, null, 2)], {type: 'application/json'}),
                          `${(activeSlot === 'B' ? modelBLabel : modelLabel).replace(/[^a-zA-Z0-9_-]/g, '_')}_rig_profile.json`,
                        )
                      }
                      className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    <label
                      title="Rig-Profil JSON importieren"
                      className="cursor-pointer rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <input
                        type="file"
                        accept=".json"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          try {
                            const imported = JSON.parse(await f.text()) as RigBoneMapping[];
                            if (Array.isArray(imported)) {
                              const applyImport = (prev: RigBoneMapping[]) =>
                                prev.map((m) => {
                                  const match = imported.find((im) => im.rawName === m.rawName);
                                  return match
                                    ? {...m, semanticName: match.semanticName, description: match.description}
                                    : m;
                                });
                              if (activeSlot === 'B' && hasModelB) setMappingsB(applyImport);
                              else setMappings(applyImport);
                            }
                          } catch {
                            // ignore invalid json
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                </div>

                {/* Search Bones */}
                <div className="relative">
                  <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-400" />
                  <input
                    type="text"
                    value={rigSearch}
                    onChange={(e) => setRigSearch(e.target.value)}
                    placeholder="Bone oder Beschreibung suchen..."
                    className="w-full rounded-md border border-zinc-300 bg-white py-1.5 pr-3 pl-8 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />
                </div>

                {/* Editable Bone Mapping List */}
                <div className="space-y-2">
                  {filteredMappings.map((m) => {
                    const isSelected = m.rawName === selectedRawName;
                    return (
                      <div
                        key={m.id}
                        onClick={() => setSelectedRawName(m.rawName)}
                        className={`cursor-pointer rounded-lg border p-2.5 transition-colors ${
                          isSelected
                            ? 'border-zinc-950 bg-zinc-50 dark:border-white dark:bg-zinc-900'
                            : 'border-zinc-200 hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              style={{paddingLeft: `${Math.min(24, m.depth * 6)}px`}}
                              className="font-mono text-[11px] text-zinc-400 truncate"
                            >
                              {m.rawName}
                            </span>
                            {m.parentRawName && (
                              <span className="text-[10px] text-zinc-400 truncate">
                                ← {m.parentRawName}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-1.5 grid grid-cols-1 gap-1.5">
                          <input
                            type="text"
                            value={m.semanticName}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updater = (prev: RigBoneMapping[]) =>
                                prev.map((item) => (item.id === m.id ? {...item, semanticName: val} : item));
                              if (activeSlot === 'B' && hasModelB) setMappingsB(updater);
                              else setMappings(updater);
                            }}
                            placeholder="Semantischer Name (z.B. rechter_arm)"
                            className="w-full rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                          />
                          <textarea
                            rows={2}
                            value={m.description}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const val = e.target.value;
                              const updater = (prev: RigBoneMapping[]) =>
                                prev.map((item) => (item.id === m.id ? {...item, description: val} : item));
                              if (activeSlot === 'B' && hasModelB) setMappingsB(updater);
                              else setMappings(updater);
                            }}
                            placeholder="Erklärung für KI (Funktion, Drehachsen, Grenzen...)"
                            className="w-full rounded border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 2: KI-Animation & LLM Script DSL */}
            {studioTab === 'ai-script' && (
              <div className="space-y-4">
                <div className="space-y-2.5 border-b border-zinc-200 pb-4 dark:border-zinc-800">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Per KI-Script animieren
                    </h3>
                    <span className="text-[11px] text-zinc-500">
                      Nutzt {mappings.length} benannte Rig-Teile
                    </span>
                  </div>

                  <textarea
                    rows={3}
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Beschreibe die gewünschte Bewegung (z.B. 'Die Figur soll stolz winken, den Kopf neigen und Funken an der rechten Hand erzeugen')..."
                    className="w-full rounded-lg border border-zinc-300 bg-white p-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                  />

                  <div className="flex flex-wrap gap-1">
                    {AI_PROMPT_EXAMPLES.map((ex) => (
                      <button
                        key={ex}
                        type="button"
                        onClick={() => setAiPrompt(ex)}
                        className="rounded border border-zinc-200 px-2 py-1 text-left text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900"
                      >
                        {ex.slice(0, 44)}…
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 text-xs">
                      <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                        Dauer (s)
                        <input
                          type="number"
                          min={0.5}
                          max={20}
                          step={0.2}
                          value={aiDuration}
                          onChange={(e) => setAiDuration(Math.max(0.5, Number(e.target.value)))}
                          className="w-16 rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                        />
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={aiLoop}
                          onChange={(e) => setAiLoop(e.target.checked)}
                          className="accent-zinc-950 dark:accent-white"
                        />
                        Loop
                      </label>
                    </div>

                    <button
                      type="button"
                      disabled={aiLoading || !aiPrompt.trim()}
                      onClick={handleGenerateAiScript}
                      className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                    >
                      {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                      {aiLoading ? 'Generiere Script…' : 'KI-Script erzeugen'}
                    </button>
                  </div>

                  {aiFeedback && (
                    <div
                      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                        aiFeedback.ok
                          ? 'border-zinc-300 bg-zinc-50 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'
                          : 'border-red-300 bg-red-50/50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300'
                      }`}
                    >
                      {aiFeedback.ok ? <Check className="h-3.5 w-3.5 shrink-0 mt-0.5" /> : <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />}
                      <span>{aiFeedback.msg}</span>
                    </div>
                  )}
                </div>

                {/* Live VSCacode / JSON Script DSL Editor */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Code2 className="h-3.5 w-3.5 text-zinc-500" />
                      <span className="text-xs font-semibold">VSCacode & Script-Editor</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <div className="flex rounded border border-zinc-300 p-0.5 dark:border-zinc-700">
                        {(['vscacode', 'json'] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={() => {
                              setScriptFormat(fmt);
                              setScriptText(formatScriptText(activeScript, fmt));
                            }}
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                              scriptFormat === fmt
                                ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                                : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
                            }`}
                          >
                            {fmt === 'vscacode' ? 'VSCacode' : 'JSON'}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={openWebGeminiContextModal}
                        className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2 py-1 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      >
                        {copiedPromptSchema ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedPromptSchema ? 'Kontext kopiert' : 'Web-Gemini Kontext'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerBlobDownload(
                            new Blob([scriptText], {type: 'text/plain'}),
                            `${activeScript.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.${
                              scriptFormat === 'vscacode' ? 'vscacode' : 'vsa.json'
                            }`,
                          )
                        }
                        className="rounded border border-zinc-300 p-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <textarea
                    rows={12}
                    spellCheck={false}
                    value={scriptText}
                    onChange={(e) => setScriptText(e.target.value)}
                    placeholder="VSCacode (z.B. von Web Gemini) oder JSON hier einfügen..."
                    className="w-full rounded-lg border border-zinc-300 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />

                  {scriptError && (
                    <p className="text-[11px] text-red-500">{scriptError}</p>
                  )}

                  <button
                    type="button"
                    onClick={applyScriptFromEditor}
                    className="w-full rounded-md border border-zinc-900 bg-zinc-900 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:border-white dark:bg-white dark:text-zinc-950"
                  >
                    VSCacode / Script kompilieren & abspielen
                  </button>
                </div>
              </div>
            )}

            {/* TAB 3: Manual Bone Posing & Keyframes */}
            {studioTab === 'manual' && (
              <div className="space-y-4">
                <div>
                  <label className="text-[11px] text-zinc-500">
                    Aktives Gelenk / Bone {hasModelB ? `(Modell ${activeSlot})` : ''}
                  </label>
                  <select
                    value={selectedRawName}
                    onChange={(e) => setSelectedRawName(e.target.value)}
                    className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    {activeMappings.map((m) => (
                      <option key={m.id} value={m.rawName}>
                        {hasModelB ? `${activeSlot}.` : ''}
                        {m.semanticName} ({m.rawName})
                      </option>
                    ))}
                  </select>
                  {selectedMapping?.description && (
                    <p className="mt-1.5 text-[11px] text-zinc-500">{selectedMapping.description}</p>
                  )}
                </div>

                {/* Rotation XYZ */}
                <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">Rotation (Grad relativ)</span>
                    <button
                      type="button"
                      onClick={() => applyManualBoneDelta([0, 0, 0], posePos)}
                      className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
                    >
                      0° Reset
                    </button>
                  </div>
                  {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                    <div key={axis}>
                      <div className="flex justify-between text-[11px]">
                        <span className="font-mono text-zinc-500">Rot {axis}</span>
                        <span className="font-mono tabular-nums">{poseRot[idx].toFixed(1)}°</span>
                      </div>
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        value={poseRot[idx]}
                        onChange={(e) => {
                          const next = [...poseRot] as [number, number, number];
                          next[idx] = Number(e.target.value);
                          applyManualBoneDelta(next, posePos);
                        }}
                        className="vs-range mt-1 w-full"
                      />
                    </div>
                  ))}
                </div>

                {/* Position Offset XYZ */}
                <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">Positions-Offset (m)</span>
                    <button
                      type="button"
                      onClick={() => applyManualBoneDelta(poseRot, [0, 0, 0])}
                      className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
                    >
                      Reset
                    </button>
                  </div>
                  {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                    <div key={axis}>
                      <div className="flex justify-between text-[11px]">
                        <span className="font-mono text-zinc-500">Pos {axis}</span>
                        <span className="font-mono tabular-nums">{posePos[idx].toFixed(2)}m</span>
                      </div>
                      <input
                        type="range"
                        min={-1}
                        max={1}
                        step={0.02}
                        value={posePos[idx]}
                        onChange={(e) => {
                          const next = [...posePos] as [number, number, number];
                          next[idx] = Number(e.target.value);
                          applyManualBoneDelta(poseRot, next);
                        }}
                        className="vs-range mt-1 w-full"
                      />
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={recordKeyframeAtPlayhead}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-zinc-950 py-2 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Keyframe bei {playhead.toFixed(2)}s speichern
                </button>

                {/* Keyframe List for Selected Bone */}
                <div className="space-y-1.5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <p className="text-[11px] font-medium text-zinc-500">
                    Keyframes auf „{selectedMapping?.semanticName}“ ({selectedTrackKeyframes.length})
                  </p>
                  {selectedTrackKeyframes.length === 0 ? (
                    <p className="text-[11px] text-zinc-400">
                      Noch keine Keyframes auf diesem Bone. Pose anpassen & speichern.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {selectedTrackKeyframes.map((kf, idx) => (
                        <div
                          key={`${kf.t}-${idx}`}
                          onClick={() => scrubTo(kf.t)}
                          className="flex cursor-pointer items-center justify-between rounded border border-zinc-200 px-2.5 py-1.5 text-[11px] hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-900"
                        >
                          <span className="font-mono tabular-nums">
                            {kf.t.toFixed(2)}s · rot [{kf.rot?.map((v) => Math.round(v)).join(', ') || '0,0,0'}]
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (selectedMapping) {
                                const prefixed = `${activeSlot}.${selectedMapping.semanticName}`.toLowerCase();
                                const sem = selectedMapping.semanticName.toLowerCase();
                                const raw = selectedMapping.rawName.toLowerCase();
                                const tr = activeScript.tracks.find((t) => {
                                  const n = t.target.toLowerCase();
                                  return n === prefixed || ((activeSlot === 'A' || !hasModelB) && (n === sem || n === raw));
                                });
                                if (tr) deleteKeyframe(tr.target, kf.t);
                              }
                            }}
                            className="text-zinc-400 hover:text-red-500"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 4: Particles Studio */}
            {studioTab === 'particles' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Partikel-Emitter
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setEmitters((prev) => [
                        ...prev,
                        {
                          id: `emit-${Date.now()}`,
                          name: `Emitter ${prev.length + 1}`,
                          target: selectedMapping?.semanticName || 'world',
                          preset: 'sparks',
                          active: false,
                          rate: 24,
                          burstCount: 32,
                          color: '#ffffff',
                          size: 0.14,
                          speed: 1.8,
                          gravity: 2.5,
                          lifetime: 1.0,
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                  >
                    <Plus className="h-3 w-3" />
                    Emitter
                  </button>
                </div>

                {emitters.map((em) => (
                  <div
                    key={em.id}
                    className="space-y-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={em.name}
                        onChange={(e) =>
                          setEmitters((prev) =>
                            prev.map((item) => (item.id === em.id ? {...item, name: e.target.value} : item)),
                          )
                        }
                        className="w-36 rounded border border-zinc-200 bg-transparent px-2 py-0.5 text-xs font-semibold dark:border-zinc-800"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setEmitters((prev) =>
                              prev.map((item) => (item.id === em.id ? {...item, active: !item.active} : item)),
                            )
                          }
                          className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                            em.active
                              ? 'border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950'
                              : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'
                          }`}
                        >
                          {em.active ? 'Dauer-An' : 'Dauer-Aus'}
                        </button>
                        {emitters.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setEmitters((prev) => prev.filter((item) => item.id !== em.id))}
                            className="text-zinc-400 hover:text-red-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-zinc-500">Preset</label>
                        <select
                          value={em.preset}
                          onChange={(e) => {
                            const preset = e.target.value as ParticlePreset;
                            const found = PARTICLE_PRESETS.find((p) => p.id === preset);
                            setEmitters((prev) =>
                              prev.map((item) =>
                                item.id === em.id
                                  ? {...item, preset, color: found?.defaultColor || item.color}
                                  : item,
                              ),
                            );
                          }}
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          {PARTICLE_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="text-[11px] text-zinc-500">Anker / Rig-Teil</label>
                        <select
                          value={em.target}
                          onChange={(e) =>
                            setEmitters((prev) =>
                              prev.map((item) => (item.id === em.id ? {...item, target: e.target.value} : item)),
                            )
                          }
                          className="mt-1 w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          <option value="world">Welt-Ursprung (0,0,0)</option>
                          {mappings.map((m) => (
                            <option key={`A-${m.id}`} value={hasModelB ? `A.${m.semanticName}` : m.semanticName}>
                              {hasModelB ? `A.${m.semanticName}` : m.semanticName}
                            </option>
                          ))}
                          {hasModelB &&
                            mappingsB.map((m) => (
                              <option key={`B-${m.id}`} value={`B.${m.semanticName}`}>
                                B.{m.semanticName}
                              </option>
                            ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[11px] text-zinc-500">Farbe</label>
                        <input
                          type="color"
                          value={em.color}
                          onChange={(e) =>
                            setEmitters((prev) =>
                              prev.map((item) => (item.id === em.id ? {...item, color: e.target.value} : item)),
                            )
                          }
                          className="mt-1 h-7 w-full cursor-pointer rounded border border-zinc-300 bg-transparent dark:border-zinc-700"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Anzahl</span>
                          <span className="font-mono">{em.burstCount}</span>
                        </div>
                        <input
                          type="range"
                          min={6}
                          max={150}
                          step={2}
                          value={em.burstCount}
                          onChange={(e) =>
                            setEmitters((prev) =>
                              prev.map((item) =>
                                item.id === em.id ? {...item, burstCount: Number(e.target.value)} : item,
                              ),
                            )
                          }
                          className="vs-range mt-2 w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px]">
                          <span className="text-zinc-500">Tempo</span>
                          <span className="font-mono">{em.speed.toFixed(1)}</span>
                        </div>
                        <input
                          type="range"
                          min={0.3}
                          max={6}
                          step={0.1}
                          value={em.speed}
                          onChange={(e) =>
                            setEmitters((prev) =>
                              prev.map((item) =>
                                item.id === em.id ? {...item, speed: Number(e.target.value)} : item,
                              ),
                            )
                          }
                          className="vs-range mt-2 w-full"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => triggerEmitterBurst(em)}
                        className="rounded-md bg-zinc-950 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950"
                      >
                        Burst auslösen
                      </button>
                      <button
                        type="button"
                        onClick={() => appendEmitterCueToScript(em)}
                        className="rounded-md border border-zinc-300 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        Als Cue ({playhead.toFixed(1)}s) ins Script
                      </button>
                    </div>
                  </div>
                ))}

                {activeScript.particles.length > 0 && (
                  <div className="space-y-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
                    <p className="text-[11px] font-medium text-zinc-500">
                      Script-Partikel-Cues ({activeScript.particles.length})
                    </p>
                    {activeScript.particles.map((cue, idx) => (
                      <div
                        key={`cue-${idx}`}
                        className="flex items-center justify-between rounded border border-zinc-200 px-2.5 py-1 text-[11px] dark:border-zinc-800"
                      >
                        <span className="font-mono">
                          {cue.t.toFixed(2)}s · {cue.preset} → {cue.target} ({cue.count})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setActiveScript((prev) => {
                              const updated = {
                                ...prev,
                                particles: prev.particles.filter((_, i) => i !== idx),
                              };
                              setScriptText(formatScriptText(updated));
                              return updated;
                            })
                          }
                          className="text-zinc-400 hover:text-red-500"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Web-Gemini Kontext Block Modal (VSCacode) */}
      {contextModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-800 dark:bg-[#0c0c0f] space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-zinc-200 pb-3 dark:border-zinc-800">
              <div>
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  Web-Gemini Kontext Block · VSCacode
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Dieser kompakte Kontext erklärt Web Gemini das System, Modell A &amp; B sowie das tokensparende VSCacode-Format (~70% kürzer als JSON). Einfach einfügen und danach z.B. „Animiere mit Model A und B einen Anime Kampf“ prompten.
                </p>
              </div>
              <button
                type="button"
                aria-label="Schließen"
                onClick={() => setContextModalOpen(false)}
                className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <textarea
              rows={15}
              value={contextBlockText}
              onChange={(e) => setContextBlockText(e.target.value)}
              spellCheck={false}
              className="w-full rounded-lg border border-zinc-300 bg-zinc-50 p-3 font-mono text-[11px] leading-relaxed text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                {contextBlockText.length} Zeichen · ≈{Math.ceil(contextBlockText.length / 4)} Tokens
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!hasModelB && (
                  <button
                    type="button"
                    onClick={() => {
                      const rival = createHumanoidTestRig('B');
                      mountStudioModel(rival, 'B');
                      setContextBlockText(
                        buildWebGeminiContextBlock({
                          modelALabel: modelLabel,
                          mappingsA: mappings,
                          hasModelB: true,
                          modelBLabel: rival.label,
                          mappingsB: rival.mappings,
                        }),
                      );
                    }}
                    className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    Modell B jetzt dazuschalten
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(contextBlockText).catch(() => undefined);
                    setCopiedPromptSchema(true);
                    setTimeout(() => setCopiedPromptSchema(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
                >
                  {copiedPromptSchema ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedPromptSchema ? 'In Zwischenablage kopiert!' : 'Kontext kopieren'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
