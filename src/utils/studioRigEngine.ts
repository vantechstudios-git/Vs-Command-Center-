import * as THREE from 'three';
import {FBXLoader} from 'three/addons/loaders/FBXLoader.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OBJLoader} from 'three/addons/loaders/OBJLoader.js';
import {ColladaLoader} from 'three/addons/loaders/ColladaLoader.js';
import type {
  ParticleEmitterConfig,
  ParticlePreset,
  RigAnimationScript,
  RigBoneMapping,
  ScriptEasing,
  ScriptKeyframe,
  StudioMaterialPatch,
  StudioMaterialSlotInfo,
  StudioShaderMode,
} from '../shared/types';

export interface RigNodeEntry {
  rawName: string;
  object: THREE.Object3D;
  parentRawName: string | null;
  depth: number;
  restPos: THREE.Vector3;
  restQuat: THREE.Quaternion;
  restScale: THREE.Vector3;
  isBone: boolean;
}

export interface LoadedStudioModel {
  root: THREE.Group;
  label: string;
  nodes: RigNodeEntry[];
  mappings: RigBoneMapping[];
  embeddedScripts: RigAnimationScript[];
  skeletonHelpers: THREE.SkeletonHelper[];
}

// Reusable math scratchpad (zero GC in render loop)
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _deltaQuat = new THREE.Quaternion();
const _targetQuat = new THREE.Quaternion();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _q0 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _qSpline = new THREE.Quaternion();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _sA = new THREE.Vector3();
const _sB = new THREE.Vector3();
const _worldPos = new THREE.Vector3();

// Default semantic bone mappings & axis hints for the built-in humanoid test character
export const DEFAULT_HUMANOID_MAPPINGS: Omit<RigBoneMapping, 'id' | 'depth'>[] = [
  {
    rawName: 'Hips',
    semanticName: 'huefte',
    description: 'Becken/Wurzel. pos Y hebt/senkt die Figur. rot X neigt vor/zurück, rot Y dreht die Hüfte.',
    parentRawName: null,
  },
  {
    rawName: 'Spine',
    semanticName: 'wirbelsaeule',
    description: 'Unterer Rücken. rot X beugt den Oberkörper nach vorn (+) oder hinten (-), rot Z neigt seitlich.',
    parentRawName: 'Hips',
  },
  {
    rawName: 'Chest',
    semanticName: 'brustkorb',
    description: 'Oberkörper/Brust. rot Y dreht Schultern nach links (+)/rechts (-), rot X atmet/beugt.',
    parentRawName: 'Spine',
  },
  {
    rawName: 'Neck',
    semanticName: 'nacken',
    description: 'Halsansatz. Kleine Nick- und Drehbewegungen.',
    parentRawName: 'Chest',
  },
  {
    rawName: 'Head',
    semanticName: 'kopf',
    description: 'Kopf/Visor. rot X nickt (+ nach unten, - nach oben), rot Y schaut links (+)/rechts (-).',
    parentRawName: 'Neck',
  },
  {
    rawName: 'LeftShoulder',
    semanticName: 'linker_oberarm',
    description: 'Linker Oberarm. rot X negativ hebt den Arm nach vorne/oben, rot Z positiv hebt seitlich ab.',
    parentRawName: 'Chest',
  },
  {
    rawName: 'LeftElbow',
    semanticName: 'linker_unterarm',
    description: 'Linker Ellbogen. rot X negativ beugt den Unterarm nach vorne/oben (z.B. -90°).',
    parentRawName: 'LeftShoulder',
  },
  {
    rawName: 'LeftHand',
    semanticName: 'linke_hand',
    description: 'Linke Hand. Winken und Handgelenk-Drehung über rot X / rot Z.',
    parentRawName: 'LeftElbow',
  },
  {
    rawName: 'RightShoulder',
    semanticName: 'rechter_oberarm',
    description: 'Rechter Oberarm. rot X negativ hebt den Arm nach vorne/oben, rot Z negativ hebt seitlich ab.',
    parentRawName: 'Chest',
  },
  {
    rawName: 'RightElbow',
    semanticName: 'rechter_unterarm',
    description: 'Rechter Ellbogen. rot X negativ beugt den Unterarm nach vorne/oben (z.B. -90°).',
    parentRawName: 'RightShoulder',
  },
  {
    rawName: 'RightHand',
    semanticName: 'rechte_hand',
    description: 'Rechte Hand. Gut geeignet für Winken oder als Partikel-Anker.',
    parentRawName: 'RightElbow',
  },
  {
    rawName: 'LeftHip',
    semanticName: 'linker_oberschenkel',
    description: 'Linker Oberschenkel. rot X negativ schwingt Bein nach vorne, rot X positiv nach hinten.',
    parentRawName: 'Hips',
  },
  {
    rawName: 'LeftKnee',
    semanticName: 'linkes_knie',
    description: 'Linkes Knie. rot X positiv beugt den Unterschenkel nach hinten (+45° bis +110°).',
    parentRawName: 'LeftHip',
  },
  {
    rawName: 'LeftAnkle',
    semanticName: 'linker_fuss',
    description: 'Linker Fuß/Knöchel. rot X hebt/senkt die Fußspitze beim Gehen.',
    parentRawName: 'LeftKnee',
  },
  {
    rawName: 'RightHip',
    semanticName: 'rechter_oberschenkel',
    description: 'Rechter Oberschenkel. rot X negativ schwingt Bein nach vorne, rot X positiv nach hinten.',
    parentRawName: 'Hips',
  },
  {
    rawName: 'RightKnee',
    semanticName: 'rechtes_knie',
    description: 'Rechtes Knie. rot X positiv beugt den Unterschenkel nach hinten (+45° bis +110°).',
    parentRawName: 'RightHip',
  },
  {
    rawName: 'RightAnkle',
    semanticName: 'rechter_fuss',
    description: 'Rechter Fuß/Knöchel. rot X hebt/senkt die Fußspitze beim Gehen.',
    parentRawName: 'RightKnee',
  },
];

// Clean, LLM-readable Test Walkcycle in the VSA Script DSL
export const TEST_WALKCYCLE_SCRIPT: RigAnimationScript = {
  name: 'Test Walkcycle (Figur)',
  durationSec: 1.2,
  loop: true,
  tracks: [
    {
      target: 'huefte',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, pos: [0, 0.02, 0], rot: [3, -6, 2]},
        {t: 0.3, pos: [0, -0.04, 0], rot: [5, 0, -2]},
        {t: 0.6, pos: [0, 0.02, 0], rot: [3, 6, -2]},
        {t: 0.9, pos: [0, -0.04, 0], rot: [5, 0, 2]},
        {t: 1.2, pos: [0, 0.02, 0], rot: [3, -6, 2]},
      ],
    },
    {
      target: 'brustkorb',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [4, 8, 0]},
        {t: 0.3, rot: [6, 0, 0]},
        {t: 0.6, rot: [4, -8, 0]},
        {t: 0.9, rot: [6, 0, 0]},
        {t: 1.2, rot: [4, 8, 0]},
      ],
    },
    {
      target: 'kopf',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-3, -4, 0]},
        {t: 0.6, rot: [-3, 4, 0]},
        {t: 1.2, rot: [-3, -4, 0]},
      ],
    },
    {
      target: 'linker_oberschenkel',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-32, 0, 0]},
        {t: 0.3, rot: [2, 0, 0]},
        {t: 0.6, rot: [28, 0, 0]},
        {t: 0.9, rot: [-14, 0, 0]},
        {t: 1.2, rot: [-32, 0, 0]},
      ],
    },
    {
      target: 'linkes_knie',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [8, 0, 0]},
        {t: 0.3, rot: [16, 0, 0]},
        {t: 0.6, rot: [12, 0, 0]},
        {t: 0.9, rot: [56, 0, 0]},
        {t: 1.2, rot: [8, 0, 0]},
      ],
    },
    {
      target: 'linker_fuss',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-12, 0, 0]},
        {t: 0.3, rot: [4, 0, 0]},
        {t: 0.6, rot: [18, 0, 0]},
        {t: 0.9, rot: [-8, 0, 0]},
        {t: 1.2, rot: [-12, 0, 0]},
      ],
    },
    {
      target: 'rechter_oberschenkel',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [28, 0, 0]},
        {t: 0.3, rot: [-14, 0, 0]},
        {t: 0.6, rot: [-32, 0, 0]},
        {t: 0.9, rot: [2, 0, 0]},
        {t: 1.2, rot: [28, 0, 0]},
      ],
    },
    {
      target: 'rechtes_knie',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [12, 0, 0]},
        {t: 0.3, rot: [56, 0, 0]},
        {t: 0.6, rot: [8, 0, 0]},
        {t: 0.9, rot: [16, 0, 0]},
        {t: 1.2, rot: [12, 0, 0]},
      ],
    },
    {
      target: 'rechter_fuss',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [18, 0, 0]},
        {t: 0.3, rot: [-8, 0, 0]},
        {t: 0.6, rot: [-12, 0, 0]},
        {t: 0.9, rot: [4, 0, 0]},
        {t: 1.2, rot: [18, 0, 0]},
      ],
    },
    {
      target: 'linker_oberarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [24, 0, 6]},
        {t: 0.6, rot: [-28, 0, 6]},
        {t: 1.2, rot: [24, 0, 6]},
      ],
    },
    {
      target: 'linker_unterarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-18, 0, 0]},
        {t: 0.6, rot: [-38, 0, 0]},
        {t: 1.2, rot: [-18, 0, 0]},
      ],
    },
    {
      target: 'rechter_oberarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-28, 0, -6]},
        {t: 0.6, rot: [24, 0, -6]},
        {t: 1.2, rot: [-28, 0, -6]},
      ],
    },
    {
      target: 'rechter_unterarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-38, 0, 0]},
        {t: 0.6, rot: [-18, 0, 0]},
        {t: 1.2, rot: [-38, 0, 0]},
      ],
    },
  ],
  particles: [
    {t: 0.05, target: 'linker_fuss', preset: 'smoke', count: 10, color: '#d4d4d8', size: 0.14, speed: 0.7, lifetime: 0.6},
    {t: 0.65, target: 'rechter_fuss', preset: 'smoke', count: 10, color: '#d4d4d8', size: 0.14, speed: 0.7, lifetime: 0.6},
  ],
};

export const IDLE_BREATHE_SCRIPT: RigAnimationScript = {
  name: 'Idle Atmung',
  durationSec: 2.6,
  loop: true,
  tracks: [
    {
      target: 'huefte',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, pos: [0, 0, 0], rot: [0, 0, 0]},
        {t: 1.3, pos: [0, -0.015, 0], rot: [1, 2, 0]},
        {t: 2.6, pos: [0, 0, 0], rot: [0, 0, 0]},
      ],
    },
    {
      target: 'brustkorb',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [0, 0, 0]},
        {t: 1.3, rot: [-3, 0, 0]},
        {t: 2.6, rot: [0, 0, 0]},
      ],
    },
    {
      target: 'kopf',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [0, -4, 0]},
        {t: 1.3, rot: [-2, 4, 0]},
        {t: 2.6, rot: [0, -4, 0]},
      ],
    },
    {
      target: 'linker_oberarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [2, 0, 8]},
        {t: 1.3, rot: [-2, 0, 11]},
        {t: 2.6, rot: [2, 0, 8]},
      ],
    },
    {
      target: 'rechter_oberarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [2, 0, -8]},
        {t: 1.3, rot: [-2, 0, -11]},
        {t: 2.6, rot: [2, 0, -8]},
      ],
    },
  ],
  particles: [],
};

export const WAVE_GREET_SCRIPT: RigAnimationScript = {
  name: 'Gruß & Funken',
  durationSec: 2.4,
  loop: true,
  tracks: [
    {
      target: 'wirbelsaeule',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [0, 0, 0]},
        {t: 0.6, rot: [-4, 6, -4]},
        {t: 1.8, rot: [-4, 6, -4]},
        {t: 2.4, rot: [0, 0, 0]},
      ],
    },
    {
      target: 'rechter_oberarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [0, 0, -8]},
        {t: 0.5, rot: [-35, 0, -125]},
        {t: 1.8, rot: [-35, 0, -125]},
        {t: 2.4, rot: [0, 0, -8]},
      ],
    },
    {
      target: 'rechter_unterarm',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [-10, 0, 0]},
        {t: 0.5, rot: [-75, 0, 0]},
        {t: 0.85, rot: [-45, 0, 0]},
        {t: 1.2, rot: [-85, 0, 0]},
        {t: 1.55, rot: [-45, 0, 0]},
        {t: 2.4, rot: [-10, 0, 0]},
      ],
    },
    {
      target: 'kopf',
      easing: 'easeInOut',
      keyframes: [
        {t: 0.0, rot: [0, 0, 0]},
        {t: 0.6, rot: [-6, -10, 4]},
        {t: 1.8, rot: [-6, -10, 4]},
        {t: 2.4, rot: [0, 0, 0]},
      ],
    },
  ],
  particles: [
    {t: 0.85, target: 'rechte_hand', preset: 'sparks', count: 28, color: '#ffffff', size: 0.1, speed: 2.4, lifetime: 0.8},
  ],
};

// Build composite procedural humanoid test character with real THREE.Bone hierarchy
export function createHumanoidTestRig(variant: 'A' | 'B' = 'A'): LoadedStudioModel {
  const root = new THREE.Group();
  root.name = variant === 'B' ? 'VSA_Humanoid_Rival_B' : 'VSA_Humanoid_Mannequin_A';

  // Studio PBR materials with distinct contrast between Fighter A (Silver/White) and Fighter B (Obsidian/White Visor)
  const matArmorLight =
    variant === 'B'
      ? new THREE.MeshStandardMaterial({name: 'Rüstung_Haupt', color: 0x18181b, roughness: 0.36, metalness: 0.32})
      : new THREE.MeshStandardMaterial({name: 'Rüstung_Haupt', color: 0xe4e4e7, roughness: 0.34, metalness: 0.25});
  const matArmorDark =
    variant === 'B'
      ? new THREE.MeshStandardMaterial({name: 'Rüstung_Dunkel', color: 0x3f3f46, roughness: 0.52, metalness: 0.25})
      : new THREE.MeshStandardMaterial({name: 'Rüstung_Dunkel', color: 0x27272a, roughness: 0.58, metalness: 0.18});
  const matJoint = new THREE.MeshStandardMaterial({name: 'Gelenk_Metall', color: 0x71717a, roughness: 0.25, metalness: 0.82});
  const matVisor =
    variant === 'B'
      ? new THREE.MeshStandardMaterial({
          name: 'Visor_Glow',
          color: 0xffffff,
          emissive: 0xffffff,
          emissiveIntensity: 0.35,
          roughness: 0.1,
          metalness: 0.4,
        })
      : new THREE.MeshStandardMaterial({name: 'Visor_Glow', color: 0x09090b, roughness: 0.08, metalness: 0.92});
  const matTrim = new THREE.MeshStandardMaterial({name: 'Akzent_Trim', color: 0xffffff, roughness: 0.18, metalness: 0.7});

  const makeBone = (name: string, x: number, y: number, z: number): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    return b;
  };

  // Grounded at y=0: foot sole bottom = 0 -> ankle=0.08, knee=0.48, hip=0.92
  const hips = makeBone('Hips', 0, 0.92, 0);
  const spine = makeBone('Spine', 0, 0.14, 0);
  const chest = makeBone('Chest', 0, 0.22, 0);
  const neck = makeBone('Neck', 0, 0.24, 0);
  const head = makeBone('Head', 0, 0.1, 0);

  const leftShoulder = makeBone('LeftShoulder', 0.23, 0.17, 0);
  const leftElbow = makeBone('LeftElbow', 0.02, -0.27, 0);
  const leftHand = makeBone('LeftHand', 0, -0.25, 0);

  const rightShoulder = makeBone('RightShoulder', -0.23, 0.17, 0);
  const rightElbow = makeBone('RightElbow', -0.02, -0.27, 0);
  const rightHand = makeBone('RightHand', 0, -0.25, 0);

  const leftHip = makeBone('LeftHip', 0.11, -0.04, 0);
  const leftKnee = makeBone('LeftKnee', 0, -0.4, 0);
  const leftAnkle = makeBone('LeftAnkle', 0, -0.4, 0);

  const rightHip = makeBone('RightHip', -0.11, -0.04, 0);
  const rightKnee = makeBone('RightKnee', 0, -0.4, 0);
  const rightAnkle = makeBone('RightAnkle', 0, -0.4, 0);

  hips.add(spine, leftHip, rightHip);
  spine.add(chest);
  chest.add(neck, leftShoulder, rightShoulder);
  neck.add(head);
  leftShoulder.add(leftElbow);
  leftElbow.add(leftHand);
  rightShoulder.add(rightElbow);
  rightElbow.add(rightHand);
  leftHip.add(leftKnee);
  leftKnee.add(leftAnkle);
  rightHip.add(rightKnee);
  rightKnee.add(rightAnkle);

  // Attach articulated multi-part silhouette geometry to bones
  const tagMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, boneName: string, px = 0, py = 0, pz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.rigTargetRawName = boneName;
    return m;
  };

  // Pelvis + metallic belt buckle
  hips.add(tagMesh(new THREE.BoxGeometry(0.3, 0.13, 0.19), matArmorDark, 'Hips', 0, 0.02, 0));
  hips.add(tagMesh(new THREE.BoxGeometry(0.1, 0.05, 0.21), matTrim, 'Hips', 0, 0.04, 0));

  // Spine
  spine.add(tagMesh(new THREE.CylinderGeometry(0.11, 0.1, 0.2, 12), matJoint, 'Spine', 0, 0.08, 0));

  // Sculpted Chest Armor + Shoulder Collars
  chest.add(tagMesh(new THREE.BoxGeometry(0.34, 0.25, 0.22), matArmorLight, 'Chest', 0, 0.1, 0));
  chest.add(tagMesh(new THREE.BoxGeometry(0.16, 0.04, 0.235), matTrim, 'Chest', 0, 0.14, 0));
  chest.add(tagMesh(new THREE.CylinderGeometry(0.055, 0.065, 0.1, 10), matJoint, 'Neck', 0, 0.04, 0));

  // Head + Visor + Side Pods
  const headGeo = new THREE.BoxGeometry(0.2, 0.22, 0.21);
  head.add(tagMesh(headGeo, matArmorLight, 'Head', 0, 0.11, 0));
  head.add(tagMesh(new THREE.BoxGeometry(0.17, 0.075, 0.04), matVisor, 'Head', 0, 0.125, 0.1));
  head.add(tagMesh(new THREE.CylinderGeometry(0.035, 0.035, 0.23, 10), matJoint, 'Head', 0, 0.12, 0));
  // Orient side cylinder horizontal along X
  const earBar = head.children[head.children.length - 1];
  earBar.rotation.z = Math.PI / 2;

  // Arms
  const buildArm = (shoulder: THREE.Bone, elbow: THREE.Bone, hand: THREE.Bone, sName: string, eName: string, hName: string) => {
    shoulder.add(tagMesh(new THREE.SphereGeometry(0.062, 12, 10), matJoint, sName, 0, 0, 0));
    shoulder.add(tagMesh(new THREE.CylinderGeometry(0.048, 0.042, 0.24, 10), matArmorDark, sName, 0.01 * Math.sign(shoulder.position.x), -0.135, 0));
    elbow.add(tagMesh(new THREE.SphereGeometry(0.046, 10, 8), matJoint, eName, 0, 0, 0));
    elbow.add(tagMesh(new THREE.CylinderGeometry(0.042, 0.034, 0.22, 10), matArmorLight, eName, 0, -0.125, 0));
    hand.add(tagMesh(new THREE.BoxGeometry(0.055, 0.09, 0.075), matArmorDark, hName, 0, -0.045, 0));
  };
  buildArm(leftShoulder, leftElbow, leftHand, 'LeftShoulder', 'LeftElbow', 'LeftHand');
  buildArm(rightShoulder, rightElbow, rightHand, 'RightShoulder', 'RightElbow', 'RightHand');

  // Legs & Grounded Boots
  const buildLeg = (hip: THREE.Bone, knee: THREE.Bone, ankle: THREE.Bone, hName: string, kName: string, aName: string) => {
    hip.add(tagMesh(new THREE.SphereGeometry(0.068, 12, 10), matJoint, hName, 0, 0, 0));
    hip.add(tagMesh(new THREE.CylinderGeometry(0.068, 0.054, 0.36, 12), matArmorDark, hName, 0, -0.2, 0));
    knee.add(tagMesh(new THREE.SphereGeometry(0.054, 10, 8), matJoint, kName, 0, 0, 0));
    knee.add(tagMesh(new THREE.CylinderGeometry(0.054, 0.044, 0.36, 12), matArmorLight, kName, 0, -0.2, 0));
    ankle.add(tagMesh(new THREE.SphereGeometry(0.042, 10, 8), matJoint, aName, 0, 0, 0));
    ankle.add(tagMesh(new THREE.BoxGeometry(0.095, 0.07, 0.2), matArmorDark, aName, 0, -0.045, 0.045));
    ankle.add(tagMesh(new THREE.BoxGeometry(0.098, 0.018, 0.205), matTrim, aName, 0, -0.071, 0.045));
  };
  buildLeg(leftHip, leftKnee, leftAnkle, 'LeftHip', 'LeftKnee', 'LeftAnkle');
  buildLeg(rightHip, rightKnee, rightAnkle, 'RightHip', 'RightKnee', 'RightAnkle');

  root.add(hips);
  root.updateMatrixWorld(true);

  const nodes = extractRigNodes(root);
  const mappings: RigBoneMapping[] = nodes.map((n, idx) => {
    const preset = DEFAULT_HUMANOID_MAPPINGS.find((d) => d.rawName === n.rawName);
    return {
      id: `bone-${idx}-${n.rawName}`,
      rawName: n.rawName,
      semanticName: preset?.semanticName || sanitizeSemanticName(n.rawName),
      description: preset?.description || 'Gelenk / Bone des Modells.',
      parentRawName: n.parentRawName,
      depth: n.depth,
    };
  });

  const skelHelper = new THREE.SkeletonHelper(hips);
  skelHelper.visible = false;

  return {
    root,
    label: variant === 'B' ? 'VSA Rival B (Obsidian Rig)' : 'VSA Test-Figur (Humanoid Rig)',
    nodes,
    mappings,
    embeddedScripts: [TEST_WALKCYCLE_SCRIPT, IDLE_BREATHE_SCRIPT, WAVE_GREET_SCRIPT],
    skeletonHelpers: [skelHelper],
  };
}

export function sanitizeSemanticName(raw: string): string {
  return (
    raw
      .replace(/mixamorig[:_]?/gi, '')
      .replace(/[^a-zA-Z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase() || 'node'
  );
}

// Auto-suggest German semantic names & axis descriptions for imported FBX / Mixamo / Blender / Unreal rigs
export function suggestSemanticMappingForBone(rawName: string): {semanticName: string; description: string} {
  const lower = rawName.toLowerCase();
  const isLeft = /(^|[_\s.])(l|left)([_\s.]|$)|left|links|_l\b|\.l\b/i.test(rawName);
  const isRight = /(^|[_\s.])(r|right)([_\s.]|$)|right|rechts|_r\b|\.r\b/i.test(rawName);
  const sideDe = isLeft ? 'linker' : isRight ? 'rechter' : '';
  const sideNeut = isLeft ? 'linkes' : isRight ? 'rechtes' : '';
  const sideFem = isLeft ? 'linke' : isRight ? 'rechte' : '';

  if (/hips|pelvis|root/.test(lower)) {
    return {
      semanticName: 'huefte',
      description: 'Becken/Wurzelknochen. Steuert Gesamthöhe (pos) und Körperdrehung/Neigung (rot).',
    };
  }
  if (/spine2|chest|upperchest|thorax/.test(lower)) {
    return {
      semanticName: 'brustkorb',
      description: 'Oberer Rumpf/Brustkorb für Drehung, Atmung und Vor-/Rückbeuge.',
    };
  }
  if (/spine/.test(lower)) {
    return {
      semanticName: lower.includes('1') ? 'wirbelsaeule_1' : 'wirbelsaeule',
      description: 'Wirbelsäule für Rumpfneigung und geschmeidige Gegenbewegung.',
    };
  }
  if (/neck/.test(lower)) {
    return {semanticName: 'nacken', description: 'Hals-Gelenk zwischen Brustkorb und Kopf.'};
  }
  if (/head/.test(lower)) {
    return {
      semanticName: 'kopf',
      description: 'Kopf. rot X für Nicken, rot Y für Kopfschütteln/Blickrichtung.',
    };
  }
  if (/clavicle|collar/.test(lower)) {
    return {
      semanticName: `${sideFem ? sideFem + '_' : ''}schluesselbein`,
      description: 'Schlüsselbein zum Heben/Senken der Schultern.',
    };
  }
  if (/upperarm|shoulder|arm/.test(lower) && !/forearm|lower/.test(lower)) {
    return {
      semanticName: `${sideDe ? sideDe + '_' : ''}oberarm`,
      description: `${isLeft ? 'Linker' : isRight ? 'Rechter' : ''} Oberarm. Hebt, senkt und schwingt den Arm aus der Schulter.`,
    };
  }
  if (/forearm|lowerarm|elbow/.test(lower)) {
    return {
      semanticName: `${sideDe ? sideDe + '_' : ''}unterarm`,
      description: 'Ellbogen/Unterarm für Beugung und Streckung des Arms.',
    };
  }
  if (/hand|wrist/.test(lower)) {
    return {
      semanticName: `${sideFem ? sideFem + '_' : ''}hand`,
      description: 'Handgelenk / Hand — gut geeignet für Winken oder Partikel-Emitter.',
    };
  }
  if (/upleg|thigh|hip/.test(lower)) {
    return {
      semanticName: `${sideDe ? sideDe + '_' : ''}oberschenkel`,
      description: 'Hüftgelenk/Oberschenkel für Schrittbewegung nach vorne und hinten.',
    };
  }
  if (/leg|shin|calf|knee/.test(lower)) {
    return {
      semanticName: `${sideNeut ? sideNeut + '_' : ''}knie`,
      description: 'Kniegelenk/Unterschenkel zum Anwinkeln beim Gehen und Springen.',
    };
  }
  if (/foot|ankle/.test(lower)) {
    return {
      semanticName: `${sideDe ? sideDe + '_' : ''}fuss`,
      description: 'Fußgelenk zum Abrollen beim Gehen oder Bodenkontakt-Partikel.',
    };
  }
  if (/toe/.test(lower)) {
    return {
      semanticName: `${sideFem ? sideFem + '_' : ''}zehen`,
      description: 'Zehenspitze für Abstoßbewegung.',
    };
  }

  return {
    semanticName: sanitizeSemanticName(rawName),
    description: `Rig-Knoten "${rawName}". Nach Bedarf benennen und Bewegung erklären.`,
  };
}

export function extractRigNodes(root: THREE.Object3D): RigNodeEntry[] {
  const bones: RigNodeEntry[] = [];
  const fallbackNodes: RigNodeEntry[] = [];
  const usedNames = new Set<string>();

  const uniqueName = (raw: string, prefix: string): string => {
    const base = raw.trim() || prefix;
    let candidate = base;
    let idx = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}_${idx++}`;
    }
    usedNames.add(candidate);
    return candidate;
  };

  const walk = (obj: THREE.Object3D, parentRawName: string | null, depth: number) => {
    const isBone = (obj as THREE.Bone).isBone === true;
    const isMesh = (obj as THREE.Mesh).isMesh === true;
    let nodeRawName: string | null = parentRawName;

    if (isBone) {
      const rName = uniqueName(obj.name, 'Bone');
      obj.name = rName;
      bones.push({
        rawName: rName,
        object: obj,
        parentRawName,
        depth,
        restPos: obj.position.clone(),
        restQuat: obj.quaternion.clone(),
        restScale: obj.scale.clone(),
        isBone: true,
      });
      nodeRawName = rName;
    } else if (obj !== root && (isMesh || obj.children.length > 0)) {
      const rName = uniqueName(obj.name, isMesh ? 'Mesh' : 'Part');
      obj.name = rName;
      fallbackNodes.push({
        rawName: rName,
        object: obj,
        parentRawName,
        depth,
        restPos: obj.position.clone(),
        restQuat: obj.quaternion.clone(),
        restScale: obj.scale.clone(),
        isBone: false,
      });
      nodeRawName = rName;
    }

    obj.children.forEach((child) => walk(child, nodeRawName, depth + 1));
  };

  walk(root, null, 0);

  if (bones.length > 0) {
    return bones.slice(0, 120);
  }
  return fallbackNodes.slice(0, 80);
}

// Load external FBX / GLB / GLTF / OBJ / DAE model in browser
export async function load3DModelFromFile(file: File): Promise<LoadedStudioModel> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const buffer = await file.arrayBuffer();
  let loadedObject: THREE.Group;
  let embeddedAnimations: THREE.AnimationClip[] = [];

  if (ext === 'fbx') {
    const loader = new FBXLoader();
    loadedObject = loader.parse(buffer, '');
    embeddedAnimations = loadedObject.animations || [];
  } else if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    const gltf = await new Promise<{scene: THREE.Group; animations: THREE.AnimationClip[]}>((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    loadedObject = gltf.scene;
    embeddedAnimations = gltf.animations || [];
  } else if (ext === 'obj') {
    const loader = new OBJLoader();
    const text = new TextDecoder().decode(buffer);
    loadedObject = loader.parse(text);
  } else if (ext === 'dae') {
    const loader = new ColladaLoader();
    const text = new TextDecoder().decode(buffer);
    const collada = loader.parse(text, '');
    if (!collada) {
      throw new Error('Collada-Datei (.dae) konnte nicht gelesen werden.');
    }
    loadedObject = collada.scene as unknown as THREE.Group;
  } else {
    throw new Error(`Nicht unterstütztes 3D-Format ".${ext}". Unterstützt: FBX, GLB, GLTF, OBJ, DAE.`);
  }

  const root = new THREE.Group();
  root.name = file.name;
  root.add(loadedObject);

  // Normalize bounding box to ~1.8m height and sit flush on y=0
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(loadedObject);
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scaleFactor = 1.8 / maxDim;
  loadedObject.scale.multiplyScalar(scaleFactor);
  loadedObject.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(loadedObject);
  const center = scaledBox.getCenter(new THREE.Vector3());
  loadedObject.position.x -= center.x;
  loadedObject.position.z -= center.z;
  loadedObject.position.y -= scaledBox.min.y;
  root.updateMatrixWorld(true);

  loadedObject.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      if (!m.material) {
        m.material = new THREE.MeshStandardMaterial({color: 0xd4d4d8, roughness: 0.45, metalness: 0.2});
      }
    }
  });

  const nodes = extractRigNodes(root);
  const usedSemantic = new Set<string>();
  const mappings: RigBoneMapping[] = nodes.map((n, idx) => {
    const suggestion = suggestSemanticMappingForBone(n.rawName);
    let sem = suggestion.semanticName;
    let c = 2;
    while (usedSemantic.has(sem)) {
      sem = `${suggestion.semanticName}_${c++}`;
    }
    usedSemantic.add(sem);
    return {
      id: `bone-${idx}-${n.rawName}`,
      rawName: n.rawName,
      semanticName: sem,
      description: suggestion.description,
      parentRawName: n.parentRawName,
      depth: n.depth,
    };
  });

  const skeletonHelpers: THREE.SkeletonHelper[] = [];
  if (nodes.some((n) => n.isBone)) {
    const helper = new THREE.SkeletonHelper(loadedObject);
    helper.visible = false;
    skeletonHelpers.push(helper);
  }

  // Convert any embedded AnimationClips to VSA script if possible
  const embeddedScripts: RigAnimationScript[] = embeddedAnimations.slice(0, 4).map((clip) => ({
    name: clip.name || 'Importierte Animation',
    durationSec: Math.max(0.5, Number(clip.duration.toFixed(2))),
    loop: true,
    tracks: [],
    particles: [],
  }));

  return {
    root,
    label: file.name,
    nodes,
    mappings,
    embeddedScripts,
    skeletonHelpers,
  };
}

// Create 3-band Cel shading DataTexture
let cachedToonGradient: THREE.DataTexture | null = null;
function getToonGradient(): THREE.DataTexture {
  if (cachedToonGradient) return cachedToonGradient;
  const colors = new Uint8Array([45, 145, 255]);
  const tex = new THREE.DataTexture(colors, 3, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  cachedToonGradient = tex;
  return tex;
}

// Apply shader mode across model while preserving original/edited PBR textures & materials
export function applyStudioShader(root: THREE.Object3D, mode: StudioShaderMode) {
  root.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    const mesh = child as THREE.Mesh;

    if (!mesh.userData.__origMaterial) {
      mesh.userData.__origMaterial = mesh.material;
    }

    const origMat = mesh.userData.__origMaterial as THREE.Material | THREE.Material[];
    const sampleOrig = Array.isArray(origMat) ? origMat[0] : origMat;
    const std = sampleOrig as THREE.MeshStandardMaterial;
    const baseColor =
      std && std.color instanceof THREE.Color ? std.color.clone() : new THREE.Color(0xd4d4d8);
    const baseMap = std && 'map' in std ? std.map : null;
    const bumpMap = std && 'bumpMap' in std ? std.bumpMap : null;
    const roughnessMap = std && 'roughnessMap' in std ? std.roughnessMap : null;
    const emissiveMap = std && 'emissiveMap' in std ? std.emissiveMap : null;
    const emissiveColor =
      std && std.emissive instanceof THREE.Color ? std.emissive.clone() : new THREE.Color(0x000000);
    const emissiveIntensity = typeof std?.emissiveIntensity === 'number' ? std.emissiveIntensity : 1;
    const roughnessVal = typeof std?.roughness === 'number' ? std.roughness : 0.45;
    const metalnessVal = typeof std?.metalness === 'number' ? std.metalness : 0.25;
    const opacityVal = typeof std?.opacity === 'number' ? std.opacity : 1;
    const sideVal = std?.side ?? THREE.FrontSide;

    // Dispose temporary shader material created earlier
    if (mesh.material !== origMat && mesh.material instanceof THREE.Material) {
      mesh.material.dispose();
    }

    if (mode === 'pbr') {
      mesh.material = origMat;
      return;
    }

    if (mode === 'cel') {
      mesh.material = new THREE.MeshToonMaterial({
        color: baseColor,
        map: baseMap,
        bumpMap,
        bumpScale: bumpMap ? 0.03 : 1,
        emissive: emissiveColor,
        emissiveMap,
        emissiveIntensity,
        transparent: opacityVal < 0.99,
        opacity: opacityVal,
        side: sideVal,
        gradientMap: getToonGradient(),
      });
      return;
    }

    if (mode === 'clay') {
      mesh.material = new THREE.MeshStandardMaterial({
        color: 0xd4d4d8,
        bumpMap,
        bumpScale: bumpMap ? 0.025 : 1,
        roughness: 0.88,
        metalness: 0.04,
        side: sideVal,
      });
      return;
    }

    if (mode === 'wireframe') {
      mesh.material = new THREE.MeshBasicMaterial({
        color: 0xf4f4f5,
        wireframe: true,
      });
      return;
    }

    if (mode === 'rim') {
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor.clone().multiplyScalar(0.65),
        map: baseMap,
        bumpMap,
        bumpScale: bumpMap ? 0.03 : 1,
        roughnessMap,
        roughness: roughnessVal,
        metalness: metalnessVal,
        emissive: emissiveColor,
        emissiveMap,
        emissiveIntensity,
        transparent: opacityVal < 0.99,
        opacity: opacityVal,
        side: sideVal,
      });
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           float rimVal = pow(1.0 - max(0.0, dot(normalize(vNormal), normalize(vViewPosition))), 2.6);
           totalEmissiveRadiance += vec3(0.95, 0.96, 1.0) * rimVal * 1.15;`,
        );
      };
      mat.customProgramCacheKey = () => 'vsa-rim-shader-v1';
      mesh.material = mat;
      return;
    }

    if (mode === 'xray') {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xa1a1aa,
        roughness: 0.2,
        metalness: 0.1,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           float xRim = pow(1.0 - max(0.0, dot(normalize(vNormal), normalize(vViewPosition))), 2.0);
           totalEmissiveRadiance += vec3(0.88, 0.92, 1.0) * (0.2 + xRim * 1.25);`,
        );
      };
      mat.customProgramCacheKey = () => 'vsa-xray-shader-v1';
      mesh.material = mat;
    }
  });
}

// --- Material Inspector, Texture Map Assignment & GPU-safe Disposal ---

interface MaterialFactorySnapshot {
  colorHex: string;
  roughness: number;
  metalness: number;
  emissiveHex: string;
  emissiveIntensity: number;
  opacity: number;
  side: THREE.Side;
  map: THREE.Texture | null;
  bumpMap: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  emissiveMap: THREE.Texture | null;
}

const factorySnapshots = new WeakMap<THREE.Material, MaterialFactorySnapshot>();
const textureLoader = new THREE.TextureLoader();

function ensureFactorySnapshot(mat: THREE.Material) {
  if (factorySnapshots.has(mat)) return;
  const std = mat as THREE.MeshStandardMaterial;
  factorySnapshots.set(mat, {
    colorHex: std.color instanceof THREE.Color ? `#${std.color.getHexString()}` : '#d4d4d8',
    roughness: typeof std.roughness === 'number' ? std.roughness : 0.45,
    metalness: typeof std.metalness === 'number' ? std.metalness : 0.2,
    emissiveHex: std.emissive instanceof THREE.Color ? `#${std.emissive.getHexString()}` : '#000000',
    emissiveIntensity: typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 0,
    opacity: typeof std.opacity === 'number' ? std.opacity : 1,
    side: std.side ?? THREE.FrontSide,
    map: std.map ?? null,
    bumpMap: std.bumpMap ?? null,
    roughnessMap: std.roughnessMap ?? null,
    emissiveMap: std.emissiveMap ?? null,
  });
}

function collectModelOriginalMaterials(root: THREE.Object3D): Map<THREE.Material, number> {
  const counts = new Map<THREE.Material, number>();
  root.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    const mesh = child as THREE.Mesh;
    if (!mesh.userData.__origMaterial) {
      mesh.userData.__origMaterial = mesh.material;
    }
    const orig = mesh.userData.__origMaterial as THREE.Material | THREE.Material[];
    const list = Array.isArray(orig) ? orig : [orig];
    for (const mat of list) {
      if (!mat) continue;
      ensureFactorySnapshot(mat);
      counts.set(mat, (counts.get(mat) || 0) + 1);
    }
  });
  return counts;
}

export function extractModelMaterials(root: THREE.Object3D): StudioMaterialSlotInfo[] {
  const counts = collectModelOriginalMaterials(root);
  const slots: StudioMaterialSlotInfo[] = [];
  let idx = 1;
  counts.forEach((meshCount, mat) => {
    const std = mat as THREE.MeshStandardMaterial;
    const sampleTex = std.map || std.bumpMap || std.roughnessMap || std.emissiveMap || null;
    slots.push({
      key: mat.uuid,
      name: mat.name?.trim() || `Material_${idx}`,
      meshCount,
      color: std.color instanceof THREE.Color ? `#${std.color.getHexString()}` : '#d4d4d8',
      roughness: typeof std.roughness === 'number' ? std.roughness : 0.45,
      metalness: typeof std.metalness === 'number' ? std.metalness : 0.2,
      emissive: std.emissive instanceof THREE.Color ? `#${std.emissive.getHexString()}` : '#000000',
      emissiveIntensity: typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 0,
      opacity: typeof std.opacity === 'number' ? std.opacity : 1,
      doubleSided: std.side === THREE.DoubleSide,
      repeatU: sampleTex ? Number(sampleTex.repeat.x.toFixed(2)) : 1,
      repeatV: sampleTex ? Number(sampleTex.repeat.y.toFixed(2)) : 1,
      offsetU: sampleTex ? Number(sampleTex.offset.x.toFixed(2)) : 0,
      offsetV: sampleTex ? Number(sampleTex.offset.y.toFixed(2)) : 0,
      hasAlbedoMap: Boolean(std.map),
      hasBumpMap: Boolean(std.bumpMap),
      hasRoughnessMap: Boolean(std.roughnessMap),
      hasEmissiveMap: Boolean(std.emissiveMap),
    });
    idx++;
  });
  return slots;
}

function loadStudioTexture(dataUrl: string, isColor: boolean): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    textureLoader.load(
      dataUrl,
      (tex) => {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.anisotropy = 4;
        tex.userData.__studioCustom = true;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (err) => reject(err),
    );
  });
}

function disposeIfCustomTexture(tex: THREE.Texture | null | undefined) {
  if (tex && tex.userData.__studioCustom) {
    tex.dispose();
  }
}

export async function applyMaterialPatchToModel(
  root: THREE.Object3D,
  slotKey: string,
  patch: StudioMaterialPatch,
  currentShaderMode: StudioShaderMode,
): Promise<void> {
  const counts = collectModelOriginalMaterials(root);
  const targets = Array.from(counts.keys()).filter(
    (mat) => slotKey === '__all__' || mat.uuid === slotKey,
  );
  if (targets.length === 0) return;

  const [newAlbedo, newBump, newRough, newEmissive] = await Promise.all([
    typeof patch.albedoDataUrl === 'string' ? loadStudioTexture(patch.albedoDataUrl, true) : null,
    typeof patch.bumpDataUrl === 'string' ? loadStudioTexture(patch.bumpDataUrl, false) : null,
    typeof patch.roughnessDataUrl === 'string' ? loadStudioTexture(patch.roughnessDataUrl, false) : null,
    typeof patch.emissiveDataUrl === 'string' ? loadStudioTexture(patch.emissiveDataUrl, true) : null,
  ]);

  targets.forEach((mat, targetIdx) => {
    const std = mat as THREE.MeshStandardMaterial;

    if (patch.color !== undefined && std.color instanceof THREE.Color) {
      std.color.set(patch.color);
    }
    if (patch.roughness !== undefined && 'roughness' in std) {
      std.roughness = Math.max(0, Math.min(1, patch.roughness));
    }
    if (patch.metalness !== undefined && 'metalness' in std) {
      std.metalness = Math.max(0, Math.min(1, patch.metalness));
    }
    if (patch.emissive !== undefined && std.emissive instanceof THREE.Color) {
      std.emissive.set(patch.emissive);
    }
    if (patch.emissiveIntensity !== undefined && 'emissiveIntensity' in std) {
      std.emissiveIntensity = Math.max(0, Math.min(5, patch.emissiveIntensity));
    }
    if (patch.opacity !== undefined) {
      std.opacity = Math.max(0.05, Math.min(1, patch.opacity));
      std.transparent = std.opacity < 0.99;
    }
    if (patch.doubleSided !== undefined) {
      std.side = patch.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    }

    const assignMap = (
      key: 'map' | 'bumpMap' | 'roughnessMap' | 'emissiveMap',
      patchVal: string | null | undefined,
      loadedTex: THREE.Texture | null,
    ) => {
      if (patchVal === null) {
        if (targetIdx === targets.length - 1) disposeIfCustomTexture(std[key]);
        std[key] = null;
      } else if (loadedTex) {
        const cloneOrDirect = targetIdx === 0 ? loadedTex : loadedTex.clone();
        cloneOrDirect.needsUpdate = true;
        cloneOrDirect.userData.__studioCustom = true;
        disposeIfCustomTexture(std[key]);
        std[key] = cloneOrDirect;
        if (key === 'bumpMap' && 'bumpScale' in std) {
          std.bumpScale = 0.03;
        }
        if (key === 'emissiveMap' && std.emissive instanceof THREE.Color && std.emissive.getHex() === 0) {
          std.emissive.set(0xffffff);
          if (!std.emissiveIntensity) std.emissiveIntensity = 1;
        }
      }
    };

    assignMap('map', patch.albedoDataUrl, newAlbedo);
    assignMap('bumpMap', patch.bumpDataUrl, newBump);
    assignMap('roughnessMap', patch.roughnessDataUrl, newRough);
    assignMap('emissiveMap', patch.emissiveDataUrl, newEmissive);

    // Sync UV Repeat / Offset across all active textures on this material
    const maps = [std.map, std.bumpMap, std.roughnessMap, std.emissiveMap].filter(
      (t): t is THREE.Texture => Boolean(t),
    );
    for (const tex of maps) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      if (patch.repeatU !== undefined || patch.repeatV !== undefined) {
        tex.repeat.set(
          Math.max(0.1, patch.repeatU ?? tex.repeat.x),
          Math.max(0.1, patch.repeatV ?? tex.repeat.y),
        );
      }
      if (patch.offsetU !== undefined || patch.offsetV !== undefined) {
        tex.offset.set(patch.offsetU ?? tex.offset.x, patch.offsetV ?? tex.offset.y);
      }
      tex.needsUpdate = true;
    }

    std.needsUpdate = true;
  });

  applyStudioShader(root, currentShaderMode);
}

export function resetModelMaterials(root: THREE.Object3D, currentShaderMode: StudioShaderMode) {
  const counts = collectModelOriginalMaterials(root);
  counts.forEach((_cnt, mat) => {
    const snap = factorySnapshots.get(mat);
    if (!snap) return;
    const std = mat as THREE.MeshStandardMaterial;
    if (std.color instanceof THREE.Color) std.color.set(snap.colorHex);
    if ('roughness' in std) std.roughness = snap.roughness;
    if ('metalness' in std) std.metalness = snap.metalness;
    if (std.emissive instanceof THREE.Color) std.emissive.set(snap.emissiveHex);
    if ('emissiveIntensity' in std) std.emissiveIntensity = snap.emissiveIntensity;
    std.opacity = snap.opacity;
    std.transparent = snap.opacity < 0.99;
    std.side = snap.side;

    disposeIfCustomTexture(std.map);
    disposeIfCustomTexture(std.bumpMap);
    disposeIfCustomTexture(std.roughnessMap);
    disposeIfCustomTexture(std.emissiveMap);

    std.map = snap.map;
    std.bumpMap = snap.bumpMap;
    std.roughnessMap = snap.roughnessMap;
    std.emissiveMap = snap.emissiveMap;
    std.needsUpdate = true;
  });
  applyStudioShader(root, currentShaderMode);
}

function applyEasing(t: number, easing: ScriptEasing = 'easeInOut'): number {
  const c = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'linear':
      return c;
    case 'easeIn':
      return c * c;
    case 'easeOut':
      return 1 - (1 - c) * (1 - c);
    case 'bounce': {
      if (c < 1 / 2.75) return 7.5625 * c * c;
      if (c < 2 / 2.75) {
        const k = c - 1.5 / 2.75;
        return 7.5625 * k * k + 0.75;
      }
      if (c < 2.5 / 2.75) {
        const k = c - 2.25 / 2.75;
        return 7.5625 * k * k + 0.9375;
      }
      const k = c - 2.625 / 2.75;
      return 7.5625 * k * k + 0.984375;
    }
    case 'smooth':
      return c * c * c * (c * (c * 6 - 15) + 10);
    case 'easeInOut':
    default:
      return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
  }
}

export interface SampleTrackOptions {
  smoothing?: number; // 0..1 Catmull-Rom sequence spline blend
  loop?: boolean;
}

function evalHermite1D(
  pPrev: number,
  pA: number,
  pB: number,
  pNext: number,
  dt0: number,
  h: number,
  dt2: number,
  u: number,
): number {
  let mA = 0;
  if (dt0 > 0.0001) {
    if (Math.abs(pA - pPrev) > 1e-4 && Math.abs(pB - pA) > 1e-4) {
      const v0 = (pA - pPrev) / dt0;
      const v1 = (pB - pA) / h;
      mA = (v0 * h + v1 * dt0) / (dt0 + h);
      if (v0 * v1 < 0) mA *= 0.55;
    }
  } else if (Math.abs(pB - pA) > 1e-4) {
    mA = ((pB - pA) / h) * 0.45;
  }

  let mB = 0;
  if (dt2 > 0.0001) {
    if (Math.abs(pB - pA) > 1e-4 && Math.abs(pNext - pB) > 1e-4) {
      const v1 = (pB - pA) / h;
      const v2 = (pNext - pB) / dt2;
      mB = (v1 * dt2 + v2 * h) / (h + dt2);
      if (v1 * v2 < 0) mB *= 0.55;
    }
  } else if (Math.abs(pB - pA) > 1e-4) {
    mB = ((pB - pA) / h) * 0.45;
  }

  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * pA + h10 * (h * mA) + h01 * pB + h11 * (h * mB);
}

export function sampleTrackAtTime(
  keyframes: ScriptKeyframe[],
  t: number,
  easing: ScriptEasing,
  options?: SampleTrackOptions,
) {
  if (keyframes.length === 0) return null;
  let alreadySorted = true;
  for (let i = 1; i < keyframes.length; i++) {
    if (keyframes[i].t < keyframes[i - 1].t) {
      alreadySorted = false;
      break;
    }
  }
  const sorted = alreadySorted ? keyframes : [...keyframes].sort((a, b) => a.t - b.t);
  const n = sorted.length;

  if (t <= sorted[0].t || n === 1) {
    return {
      rot: sorted[0].rot,
      pos: sorted[0].pos,
      scale: sorted[0].scale,
    };
  }
  const last = sorted[n - 1];
  if (t >= last.t) {
    return {
      rot: last.rot,
      pos: last.pos,
      scale: last.scale,
    };
  }

  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    if (t >= sorted[i].t && t <= sorted[i + 1].t) {
      idx = i;
      break;
    }
  }
  const kfA = sorted[idx];
  const kfB = sorted[idx + 1];
  const h = Math.max(0.0001, kfB.t - kfA.t);
  const u = Math.max(0, Math.min(1, (t - kfA.t) / h));
  const alpha = applyEasing(u, easing);

  const rawSmoothing = Math.max(0, Math.min(1, options?.smoothing ?? 0.85));
  const splineWeight =
    n < 3
      ? 0
      : easing === 'smooth'
        ? Math.max(0.85, rawSmoothing)
        : easing === 'bounce'
          ? rawSmoothing * 0.25
          : easing === 'linear'
            ? rawSmoothing * 0.65
            : rawSmoothing;

  const isLoop = Boolean(options?.loop);
  let kfPrev = kfA;
  let dt0 = 0;
  if (idx > 0) {
    kfPrev = sorted[idx - 1];
    dt0 = Math.max(0.0001, kfA.t - kfPrev.t);
  } else if (isLoop && n >= 3) {
    kfPrev = sorted[n - 2];
    dt0 = Math.max(0.02, sorted[n - 1].t - sorted[n - 2].t);
  }

  let kfNext = kfB;
  let dt2 = 0;
  if (idx + 1 < n - 1) {
    kfNext = sorted[idx + 2];
    dt2 = Math.max(0.0001, kfNext.t - kfB.t);
  } else if (isLoop && n >= 3) {
    kfNext = sorted[1];
    dt2 = Math.max(0.02, sorted[1].t - sorted[0].t);
  }

  let rot: [number, number, number] | undefined;
  if (kfA.rot || kfB.rot) {
    const rA = kfA.rot || [0, 0, 0];
    const rB = kfB.rot || [0, 0, 0];
    _euler.set(THREE.MathUtils.degToRad(rA[0]), THREE.MathUtils.degToRad(rA[1]), THREE.MathUtils.degToRad(rA[2]), 'XYZ');
    _qA.setFromEuler(_euler);
    _euler.set(THREE.MathUtils.degToRad(rB[0]), THREE.MathUtils.degToRad(rB[1]), THREE.MathUtils.degToRad(rB[2]), 'XYZ');
    _qB.setFromEuler(_euler);
    _qTargetDiscrete(_qA, _qB, alpha, _q2);

    if (splineWeight > 0.01) {
      const rPrev = kfPrev.rot || rA;
      const rNext = kfNext.rot || rB;
      _euler.set(THREE.MathUtils.degToRad(rPrev[0]), THREE.MathUtils.degToRad(rPrev[1]), THREE.MathUtils.degToRad(rPrev[2]), 'XYZ');
      _q0.setFromEuler(_euler);
      _euler.set(THREE.MathUtils.degToRad(rNext[0]), THREE.MathUtils.degToRad(rNext[1]), THREE.MathUtils.degToRad(rNext[2]), 'XYZ');
      _q3.setFromEuler(_euler);

      // Hemisphere continuity across 4-point quaternion stencil
      if (_q0.dot(_qA) < 0) _q0.set(-_q0.x, -_q0.y, -_q0.z, -_q0.w);
      if (_qB.dot(_qA) < 0) _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
      if (_q3.dot(_qB) < 0) _q3.set(-_q3.x, -_q3.y, -_q3.z, -_q3.w);

      _qSpline.set(
        evalHermite1D(_q0.x, _qA.x, _qB.x, _q3.x, dt0, h, dt2, u),
        evalHermite1D(_q0.y, _qA.y, _qB.y, _q3.y, dt0, h, dt2, u),
        evalHermite1D(_q0.z, _qA.z, _qB.z, _q3.z, dt0, h, dt2, u),
        evalHermite1D(_q0.w, _qA.w, _qB.w, _q3.w, dt0, h, dt2, u),
      );
      if (_qSpline.lengthSq() > 1e-8) {
        _qSpline.normalize();
        _q2.slerp(_qSpline, splineWeight);
      }
    }

    _euler.setFromQuaternion(_q2, 'XYZ');
    rot = [
      THREE.MathUtils.radToDeg(_euler.x),
      THREE.MathUtils.radToDeg(_euler.y),
      THREE.MathUtils.radToDeg(_euler.z),
    ];
  }

  let pos: [number, number, number] | undefined;
  if (kfA.pos || kfB.pos) {
    const pA = kfA.pos || [0, 0, 0];
    const pB = kfB.pos || [0, 0, 0];
    _vA.set(pA[0], pA[1], pA[2]);
    _vB.set(pB[0], pB[1], pB[2]);
    _vA.lerp(_vB, alpha);
    if (splineWeight > 0.01) {
      const pPrev = kfPrev.pos || pA;
      const pNext = kfNext.pos || pB;
      const sx = evalHermite1D(pPrev[0], pA[0], pB[0], pNext[0], dt0, h, dt2, u);
      const sy = evalHermite1D(pPrev[1], pA[1], pB[1], pNext[1], dt0, h, dt2, u);
      const sz = evalHermite1D(pPrev[2], pA[2], pB[2], pNext[2], dt0, h, dt2, u);
      _vA.x = THREE.MathUtils.lerp(_vA.x, sx, splineWeight);
      _vA.y = THREE.MathUtils.lerp(_vA.y, sy, splineWeight);
      _vA.z = THREE.MathUtils.lerp(_vA.z, sz, splineWeight);
    }
    pos = [_vA.x, _vA.y, _vA.z];
  }

  let scale: [number, number, number] | undefined;
  if (kfA.scale || kfB.scale) {
    const sA = kfA.scale || [1, 1, 1];
    const sB = kfB.scale || [1, 1, 1];
    _sA.set(sA[0], sA[1], sA[2]);
    _sB.set(sB[0], sB[1], sB[2]);
    _sA.lerp(_sB, alpha);
    if (splineWeight > 0.01) {
      const sPrev = kfPrev.scale || sA;
      const sNext = kfNext.scale || sB;
      const sx = evalHermite1D(sPrev[0], sA[0], sB[0], sNext[0], dt0, h, dt2, u);
      const sy = evalHermite1D(sPrev[1], sA[1], sB[1], sNext[1], dt0, h, dt2, u);
      const sz = evalHermite1D(sPrev[2], sA[2], sB[2], sNext[2], dt0, h, dt2, u);
      _sA.x = THREE.MathUtils.lerp(_sA.x, sx, splineWeight);
      _sA.y = THREE.MathUtils.lerp(_sA.y, sy, splineWeight);
      _sA.z = THREE.MathUtils.lerp(_sA.z, sz, splineWeight);
    }
    scale = [_sA.x, _sA.y, _sA.z];
  }

  return {rot, pos, scale};
}

function _qTargetDiscrete(qA: THREE.Quaternion, qB: THREE.Quaternion, alpha: number, out: THREE.Quaternion) {
  out.copy(qA).slerp(qB, alpha);
}

export function resolveRigNodeByTarget(
  target: string,
  nodes: RigNodeEntry[],
  mappings: RigBoneMapping[],
): RigNodeEntry | undefined {
  const stripped = target.trim().replace(/^[AB]\./i, '');
  const norm = stripped.toLowerCase();
  const mapping = mappings.find(
    (m) => m.semanticName.toLowerCase() === norm || m.rawName.toLowerCase() === norm,
  );
  if (mapping) {
    return nodes.find((n) => n.rawName === mapping.rawName);
  }
  return nodes.find((n) => n.rawName.toLowerCase() === norm);
}

export function resetRigToRestPose(nodes: RigNodeEntry[]) {
  for (const node of nodes) {
    node.object.position.copy(node.restPos);
    node.object.quaternion.copy(node.restQuat);
    node.object.scale.copy(node.restScale);
  }
}

function applyTrackSampleToNode(
  node: RigNodeEntry,
  sampled: {
    rot?: [number, number, number];
    pos?: [number, number, number];
    scale?: [number, number, number];
  },
) {
  if (sampled.rot) {
    _euler.set(
      THREE.MathUtils.degToRad(sampled.rot[0]),
      THREE.MathUtils.degToRad(sampled.rot[1]),
      THREE.MathUtils.degToRad(sampled.rot[2]),
      'XYZ',
    );
    _deltaQuat.setFromEuler(_euler);
    _targetQuat.copy(node.restQuat).multiply(_deltaQuat);
    node.object.quaternion.copy(_targetQuat);
  }

  if (sampled.pos) {
    node.object.position.set(
      node.restPos.x + sampled.pos[0],
      node.restPos.y + sampled.pos[1],
      node.restPos.z + sampled.pos[2],
    );
  }

  if (sampled.scale) {
    node.object.scale.set(
      node.restScale.x * sampled.scale[0],
      node.restScale.y * sampled.scale[1],
      node.restScale.z * sampled.scale[2],
    );
  }
}

export function evaluateRigScriptAtTime(
  script: RigAnimationScript,
  t: number,
  nodes: RigNodeEntry[],
  mappings: RigBoneMapping[],
  smoothingOverride?: number,
) {
  resetRigToRestPose(nodes);
  const sampleOpts: SampleTrackOptions = {
    smoothing: smoothingOverride ?? script.smoothing ?? 0.85,
    loop: script.loop,
  };
  for (const track of script.tracks) {
    if (/^B\./i.test(track.target.trim())) continue;
    const node = resolveRigNodeByTarget(track.target, nodes, mappings);
    if (!node) continue;
    const sampled = sampleTrackAtTime(track.keyframes, t, track.easing || 'easeInOut', sampleOpts);
    if (!sampled) continue;
    applyTrackSampleToNode(node, sampled);
  }
}

export interface DuoEvalOptions {
  rootA?: THREE.Object3D;
  rootB?: THREE.Object3D | null;
  defaultDuoDist?: number;
  smoothing?: number;
}

export function applyScriptSceneLayoutAtTime(
  script: RigAnimationScript,
  t: number,
  rootA?: THREE.Object3D,
  rootB?: THREE.Object3D | null,
  defaultDuoDist = 1.35,
  smoothingOverride?: number,
): number {
  if (!rootA) return 0;

  const sampleOpts: SampleTrackOptions = {
    smoothing: smoothingOverride ?? script.smoothing ?? 0.85,
    loop: script.loop,
  };

  let baseDist = script.layout?.dist ?? defaultDuoDist;
  const distTrack = script.tracks.find((tr) => tr.target.trim().toLowerCase() === 'dist');
  if (distTrack) {
    const sampled = sampleTrackAtTime(distTrack.keyframes, t, distTrack.easing || 'easeInOut', sampleOpts);
    if (sampled?.pos) {
      baseDist = Math.max(0.25, Math.min(16, sampled.pos[0]));
    } else if (sampled?.rot) {
      baseDist = Math.max(0.25, Math.min(16, sampled.rot[0]));
    }
  }

  const posA = new THREE.Vector3();
  const posB = new THREE.Vector3();
  let rotYA = 0;
  let rotYB = 0;

  if (rootB) {
    if (script.layout?.actorA && script.layout?.actorB) {
      posA.set(...script.layout.actorA.pos);
      rotYA = THREE.MathUtils.degToRad(script.layout.actorA.rotYDeg ?? 90);
      posB.set(...script.layout.actorB.pos);
      rotYB = THREE.MathUtils.degToRad(script.layout.actorB.rotYDeg ?? -90);
    } else if (script.layout?.actorA) {
      posA.set(...script.layout.actorA.pos);
      rotYA = THREE.MathUtils.degToRad(script.layout.actorA.rotYDeg ?? 0);
      posB.set(posA.x + baseDist, posA.y, posA.z);
      rotYB = -Math.PI / 2;
    } else if (script.layout?.actorB) {
      posB.set(...script.layout.actorB.pos);
      rotYB = THREE.MathUtils.degToRad(script.layout.actorB.rotYDeg ?? -90);
      posA.set(posB.x - baseDist, posB.y, posB.z);
      rotYA = Math.PI / 2;
    } else {
      posA.set(-baseDist / 2, 0, 0);
      rotYA = Math.PI / 2;
      posB.set(baseDist / 2, 0, 0);
      rotYB = -Math.PI / 2;
    }

    if (script.layout?.actorA?.face === 'B') {
      rotYA = Math.atan2(posB.x - posA.x, posB.z - posA.z);
    }
    if (script.layout?.actorB?.face === 'A') {
      rotYB = Math.atan2(posA.x - posB.x, posA.z - posB.z);
    }
  } else {
    if (script.layout?.actorA) {
      posA.set(...script.layout.actorA.pos);
      rotYA = THREE.MathUtils.degToRad(script.layout.actorA.rotYDeg ?? 0);
    } else {
      posA.set(0, 0, 0);
      rotYA = 0;
    }
  }

  rootA.position.copy(posA);
  rootA.rotation.set(0, rotYA, 0);
  rootA.scale.set(1, 1, 1);

  if (rootB) {
    rootB.position.copy(posB);
    rootB.rotation.set(0, rotYB, 0);
    rootB.scale.set(1, 1, 1);
  }

  const rootTrackA = script.tracks.find((tr) => tr.target.trim().toLowerCase() === 'a.root');
  if (rootTrackA) {
    const sampled = sampleTrackAtTime(rootTrackA.keyframes, t, rootTrackA.easing || 'easeInOut', sampleOpts);
    if (sampled?.pos) {
      rootA.position.x += sampled.pos[0];
      rootA.position.y += sampled.pos[1];
      rootA.position.z += sampled.pos[2];
    }
    if (sampled?.rot) {
      _euler.set(
        THREE.MathUtils.degToRad(sampled.rot[0]),
        THREE.MathUtils.degToRad(sampled.rot[1]),
        THREE.MathUtils.degToRad(sampled.rot[2]),
        'XYZ',
      );
      _deltaQuat.setFromEuler(_euler);
      rootA.quaternion.multiply(_deltaQuat);
    }
    if (sampled?.scale) {
      rootA.scale.set(sampled.scale[0], sampled.scale[1], sampled.scale[2]);
    }
  }

  if (rootB) {
    const rootTrackB = script.tracks.find((tr) => tr.target.trim().toLowerCase() === 'b.root');
    if (rootTrackB) {
      const sampled = sampleTrackAtTime(rootTrackB.keyframes, t, rootTrackB.easing || 'easeInOut', sampleOpts);
      if (sampled?.pos) {
        rootB.position.x += sampled.pos[0];
        rootB.position.y += sampled.pos[1];
        rootB.position.z += sampled.pos[2];
      }
      if (sampled?.rot) {
        _euler.set(
          THREE.MathUtils.degToRad(sampled.rot[0]),
          THREE.MathUtils.degToRad(sampled.rot[1]),
          THREE.MathUtils.degToRad(sampled.rot[2]),
          'XYZ',
        );
        _deltaQuat.setFromEuler(_euler);
        rootB.quaternion.multiply(_deltaQuat);
      }
      if (sampled?.scale) {
        rootB.scale.set(sampled.scale[0], sampled.scale[1], sampled.scale[2]);
      }
    }
  }

  return rootB ? rootA.position.distanceTo(rootB.position) : 0;
}

export function evaluateDuoRigScriptAtTime(
  script: RigAnimationScript,
  t: number,
  nodesA: RigNodeEntry[],
  mappingsA: RigBoneMapping[],
  nodesB: RigNodeEntry[] | null,
  mappingsB: RigBoneMapping[] | null,
  options?: DuoEvalOptions,
): number {
  const smoothing = options?.smoothing ?? script.smoothing ?? 0.85;
  const sampleOpts: SampleTrackOptions = {
    smoothing,
    loop: script.loop,
  };

  let actorDistance = 0;
  if (options?.rootA) {
    actorDistance = applyScriptSceneLayoutAtTime(
      script,
      t,
      options.rootA,
      options.rootB ?? null,
      options.defaultDuoDist ?? 1.35,
      smoothing,
    );
  }

  resetRigToRestPose(nodesA);
  if (nodesB) resetRigToRestPose(nodesB);

  const objectIds = new Set((script.objects || []).map((o) => o.id.toLowerCase()));

  for (const track of script.tracks) {
    const trimmed = track.target.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'dist' || lower === 'a.root' || lower === 'b.root' || objectIds.has(lower)) {
      continue;
    }
    const isB = /^B\./i.test(trimmed);
    const targetNodes = isB ? nodesB : nodesA;
    const targetMappings = isB ? mappingsB : mappingsA;
    if (!targetNodes || !targetMappings) continue;

    const node = resolveRigNodeByTarget(trimmed, targetNodes, targetMappings);
    if (!node) continue;
    const sampled = sampleTrackAtTime(track.keyframes, t, track.easing || 'easeInOut', sampleOpts);
    if (!sampled) continue;
    applyTrackSampleToNode(node, sampled);
  }

  if (options?.rootA) options.rootA.updateMatrixWorld(true);
  if (options?.rootB) options.rootB.updateMatrixWorld(true);

  return actorDistance;
}

// Extract relative Euler degrees [rx, ry, rz] and pos offset from current node transform
export function getRelativeNodeTransform(node: RigNodeEntry): {
  rot: [number, number, number];
  pos: [number, number, number];
} {
  _qA.copy(node.restQuat).invert().multiply(node.object.quaternion);
  _euler.setFromQuaternion(_qA, 'XYZ');
  return {
    rot: [
      Math.round(THREE.MathUtils.radToDeg(_euler.x) * 10) / 10,
      Math.round(THREE.MathUtils.radToDeg(_euler.y) * 10) / 10,
      Math.round(THREE.MathUtils.radToDeg(_euler.z) * 10) / 10,
    ],
    pos: [
      Math.round((node.object.position.x - node.restPos.x) * 1000) / 1000,
      Math.round((node.object.position.y - node.restPos.y) * 1000) / 1000,
      Math.round((node.object.position.z - node.restPos.z) * 1000) / 1000,
    ],
  };
}

// --- GPU Particle System (Points with pre-allocated Float32Arrays & Procedural Sprite Texture) ---

const MAX_PARTICLES = 3000;

function createSoftParticleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.75)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class StudioParticleSystem {
  readonly points: THREE.Points;
  private readonly positions = new Float32Array(MAX_PARTICLES * 3);
  private readonly velocities = new Float32Array(MAX_PARTICLES * 3);
  private readonly colors = new Float32Array(MAX_PARTICLES * 3);
  private readonly ages = new Float32Array(MAX_PARTICLES);
  private readonly lifetimes = new Float32Array(MAX_PARTICLES);
  private readonly gravities = new Float32Array(MAX_PARTICLES);
  private readonly alive = new Uint8Array(MAX_PARTICLES);
  private cursor = 0;
  private accumulators = new Map<string, number>();
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.PointsMaterial;
  private readonly texture: THREE.CanvasTexture;
  private readonly tempColor = new THREE.Color();

  constructor() {
    this.geometry = new THREE.BufferGeometry();
    // Initialize offscreen
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.positions[i * 3 + 1] = -9999;
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.texture = createSoftParticleTexture();
    this.material = new THREE.PointsMaterial({
      size: 0.14,
      map: this.texture,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  spawnBurst(
    origin: THREE.Vector3,
    preset: ParticlePreset,
    count: number,
    hexColor: string,
    speed = 1.6,
    gravity?: number,
    lifetime = 1.1,
    size = 0.14,
  ) {
    this.material.size = Math.max(0.03, Math.min(0.6, size));
    this.tempColor.set(hexColor || '#ffffff');

    const defaultGravity =
      preset === 'smoke' ? -0.45 : preset === 'aura' ? -0.25 : preset === 'ember' ? -0.7 : preset === 'snow' ? 0.5 : 3.2;
    const g = gravity ?? defaultGravity;

    for (let k = 0; k < count; k++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;

      const i3 = idx * 3;
      const spread = preset === 'snow' ? 1.8 : preset === 'aura' ? 0.45 : 0.08;
      this.positions[i3] = origin.x + (Math.random() - 0.5) * spread;
      this.positions[i3 + 1] = origin.y + (preset === 'snow' ? 2.2 + Math.random() * 0.8 : (Math.random() - 0.5) * spread);
      this.positions[i3 + 2] = origin.z + (Math.random() - 0.5) * spread;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const spd = speed * (0.45 + Math.random() * 0.85);

      if (preset === 'smoke' || preset === 'ember') {
        this.velocities[i3] = Math.cos(theta) * spd * 0.35;
        this.velocities[i3 + 1] = Math.abs(Math.sin(phi)) * spd * 0.7 + 0.3;
        this.velocities[i3 + 2] = Math.sin(theta) * spd * 0.35;
      } else if (preset === 'aura') {
        this.velocities[i3] = Math.cos(theta) * spd * 0.35;
        this.velocities[i3 + 1] = (Math.random() * 0.6 + 0.15) * spd;
        this.velocities[i3 + 2] = Math.sin(theta) * spd * 0.35;
      } else if (preset === 'snow') {
        this.velocities[i3] = (Math.random() - 0.5) * 0.3;
        this.velocities[i3 + 1] = -0.35 - Math.random() * 0.4;
        this.velocities[i3 + 2] = (Math.random() - 0.5) * 0.3;
      } else {
        this.velocities[i3] = Math.sin(phi) * Math.cos(theta) * spd;
        this.velocities[i3 + 1] = Math.abs(Math.cos(phi)) * spd + 0.4;
        this.velocities[i3 + 2] = Math.sin(phi) * Math.sin(theta) * spd;
      }

      this.colors[i3] = this.tempColor.r;
      this.colors[i3 + 1] = this.tempColor.g;
      this.colors[i3 + 2] = this.tempColor.b;
      this.ages[idx] = 0;
      this.lifetimes[idx] = Math.max(0.2, lifetime * (0.7 + Math.random() * 0.6));
      this.gravities[idx] = g;
      this.alive[idx] = 1;
    }
  }

  emitContinuous(
    emitter: ParticleEmitterConfig,
    dt: number,
    nodes: RigNodeEntry[],
    mappings: RigBoneMapping[],
  ) {
    if (!emitter.active || emitter.rate <= 0) return;
    const prev = this.accumulators.get(emitter.id) || 0;
    const next = prev + emitter.rate * dt;
    const spawnCount = Math.floor(next);
    this.accumulators.set(emitter.id, next - spawnCount);
    if (spawnCount <= 0) return;

    if (emitter.target === 'world') {
      _worldPos.set(0, 0.05, 0);
    } else {
      const node = resolveRigNodeByTarget(emitter.target, nodes, mappings);
      if (node) node.object.getWorldPosition(_worldPos);
      else _worldPos.set(0, 1.0, 0);
    }

    this.spawnBurst(
      _worldPos,
      emitter.preset,
      Math.min(40, spawnCount),
      emitter.color,
      emitter.speed,
      emitter.gravity,
      emitter.lifetime,
      emitter.size,
    );
  }

  update(dt: number) {
    let anyActive = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (!this.alive[i]) continue;
      anyActive = true;
      this.ages[i] += dt;
      if (this.ages[i] >= this.lifetimes[i]) {
        this.alive[i] = 0;
        this.positions[i * 3 + 1] = -9999;
        continue;
      }
      const i3 = i * 3;
      this.velocities[i3 + 1] -= this.gravities[i] * dt;
      this.positions[i3] += this.velocities[i3] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;

      // Ground bounce
      if (this.positions[i3 + 1] < 0.02) {
        this.positions[i3 + 1] = 0.02;
        this.velocities[i3 + 1] = Math.abs(this.velocities[i3 + 1]) * 0.32;
        this.velocities[i3] *= 0.78;
        this.velocities[i3 + 2] *= 0.78;
      }

      const fade = 1 - this.ages[i] / this.lifetimes[i];
      this.colors[i3] *= 0.992 + fade * 0.008;
      this.colors[i3 + 1] *= 0.992 + fade * 0.008;
      this.colors[i3 + 2] *= 0.992 + fade * 0.008;
    }

    if (anyActive) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.color.needsUpdate = true;
    }
  }

  clear() {
    this.alive.fill(0);
    for (let i = 0; i < MAX_PARTICLES; i++) this.positions[i * 3 + 1] = -9999;
    this.geometry.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
