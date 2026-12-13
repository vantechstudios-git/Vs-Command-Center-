import * as THREE from 'three';
import type {
  RigAnimationScript,
  RigBoneMapping,
  ScriptSwarmCue,
  ScriptTempObjectCue,
  SwarmShape,
  TempObjectShape,
} from '../shared/types';
import {
  resolveRigNodeByTarget,
  sampleTrackAtTime,
  StudioParticleSystem,
  type RigNodeEntry,
} from './studioRigEngine';

const MAX_SWARM_INSTANCES = 800;
const MAX_SHARDS = 1200;
const MAX_TEMP_OBJECTS = 220;

// Pre-allocated scratch math objects (zero GC in render loop)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _norm = new THREE.Vector3();
const _upZ = new THREE.Vector3(0, 0, 1);
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _scale = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _color = new THREE.Color();
const _color2 = new THREE.Color();
const _box3 = new THREE.Box3();
const _sphere = new THREE.Sphere();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface ActorColliderSphere {
  x: number;
  y: number;
  z: number;
  r: number;
}

interface NodeColliderMeta {
  node: RigNodeEntry;
  localOffset: THREE.Vector3;
  radius: number;
}

const colliderMetaCache = new WeakMap<RigNodeEntry[], NodeColliderMeta[]>();

function getHeuristicNodeRadius(rawName: string): number {
  const lower = rawName.toLowerCase();
  if (/head|kopf/.test(lower)) return 0.145;
  if (/chest|brust|thorax/.test(lower)) return 0.21;
  if (/hips|pelvis|huefte/.test(lower)) return 0.185;
  if (/spine|wirbel/.test(lower)) return 0.165;
  if (/neck|nacken/.test(lower)) return 0.085;
  if (/shoulder|oberarm|hip|oberschenkel|thigh/.test(lower)) return 0.095;
  if (/elbow|unterarm|knee|knie/.test(lower)) return 0.08;
  if (/hand|ankle|foot|fuss/.test(lower)) return 0.075;
  return 0.09;
}

function buildColliderMeta(nodes: RigNodeEntry[]): NodeColliderMeta[] {
  const cached = colliderMetaCache.get(nodes);
  if (cached) return cached;

  const list: NodeColliderMeta[] = [];
  for (const node of nodes) {
    // Check direct mesh children belonging to this bone/node
    _box3.makeEmpty();
    let meshCount = 0;
    for (const child of node.object.children) {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) {
          const b = mesh.geometry.boundingBox.clone();
          b.translate(mesh.position);
          _box3.union(b);
          meshCount++;
        }
      }
    }

    if (meshCount > 0 && !_box3.isEmpty()) {
      _box3.getBoundingSphere(_sphere);
      const radius = Math.max(0.065, Math.min(0.28, _sphere.radius * 0.88));
      list.push({
        node,
        localOffset: _sphere.center.clone(),
        radius,
      });
    } else {
      list.push({
        node,
        localOffset: new THREE.Vector3(0, 0, 0),
        radius: getHeuristicNodeRadius(node.rawName),
      });
    }
  }

  colliderMetaCache.set(nodes, list);
  return list;
}

function resolveAnchorWorldPos(
  target: string,
  offset: [number, number, number] | undefined,
  nodesA: RigNodeEntry[] | null,
  mappingsA: RigBoneMapping[],
  nodesB: RigNodeEntry[] | null,
  mappingsB: RigBoneMapping[],
  out: THREE.Vector3,
): void {
  const trimmed = target.trim();
  if (trimmed.startsWith('@')) {
    const parts = trimmed.slice(1).split(',').map(Number);
    out.set(parts[0] || 0, parts[1] || 0, parts[2] || 0);
  } else if (trimmed.toLowerCase() === 'world') {
    out.set(0, 0, 0);
  } else {
    const isB = /^B\./i.test(trimmed);
    const targetNodes = isB ? nodesB : nodesA;
    const targetMaps = isB ? mappingsB : mappingsA;
    if (targetNodes && targetMaps.length > 0) {
      const node = resolveRigNodeByTarget(trimmed, targetNodes, targetMaps);
      if (node) {
        node.object.getWorldPosition(out);
      } else {
        out.set(0, 1.0, 0);
      }
    } else {
      out.set(0, 1.0, 0);
    }
  }

  if (offset) {
    out.x += offset[0];
    out.y += offset[1];
    out.z += offset[2];
  }
}

interface ActiveSwarmProjectile {
  active: boolean;
  shape: SwarmShape;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  radius: number;
  gravity: number;
  age: number;
  lifetime: number;
  hit: ScriptSwarmCue['hit'];
  collide: ScriptSwarmCue['collide'];
  restitution: number;
  shardsPerHit: number;
  bounces: number;
  r: number;
  g: number;
  b: number;
}

interface ActiveShatterShard {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  sx: number;
  sy: number;
  sz: number;
  age: number;
  lifetime: number;
  r: number;
  g: number;
  b: number;
}

interface ManagedTempMesh {
  cueId: string;
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  dirX: number;
  dirY: number;
  dirZ: number;
  speed: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  radiusJitter: number;
}

export class StudioDynamicObjectEngine {
  readonly group = new THREE.Group();

  private readonly shapeGeos: Record<TempObjectShape, THREE.BufferGeometry>;
  private readonly swarmGeos: Record<SwarmShape, THREE.BufferGeometry>;
  private readonly shardGeo: THREE.BufferGeometry;

  private readonly swarmMeshes: Record<SwarmShape, THREE.InstancedMesh>;
  private readonly swarmMaterial: THREE.MeshStandardMaterial;
  private readonly shardMesh: THREE.InstancedMesh;
  private readonly shardMaterial: THREE.MeshStandardMaterial;

  private readonly projectiles: ActiveSwarmProjectile[] = [];
  private readonly shards: ActiveShatterShard[] = [];
  private projCursor = 0;
  private shardCursor = 0;

  private readonly collidersA: ActorColliderSphere[] = [];
  private readonly collidersB: ActorColliderSphere[] = [];

  private readonly tempObjectGroup = new THREE.Group();
  private tempMeshPool: ManagedTempMesh[] = [];
  private activeTempSignature = '';

  // Track which projectile indices per swarm cue have already spawned
  private swarmSpawnedCounts = new Map<string, number>();
  private lastSimTime = 0;
  private sparkBudgetThisFrame = 0;

  constructor() {
    this.group.name = 'VSA_Dynamic_Objects_Root';
    this.group.add(this.tempObjectGroup);

    // Shared geometries for OBJ
    this.shapeGeos = {
      sphere: new THREE.SphereGeometry(1, 20, 16),
      box: new THREE.BoxGeometry(1.6, 1.6, 1.6),
      cylinder: new THREE.CylinderGeometry(0.6, 0.6, 2.0, 16),
      cone: new THREE.ConeGeometry(0.85, 2.0, 16),
      torus: new THREE.TorusGeometry(1, 0.14, 12, 36),
      icosahedron: new THREE.IcosahedronGeometry(1, 0),
    };

    // Shared geometries for SWARM (bullet & cone oriented along +Z for velocity alignment)
    const bulletGeo = new THREE.CylinderGeometry(0.28, 0.36, 2.8, 8);
    bulletGeo.rotateX(Math.PI / 2);

    const coneSwarmGeo = new THREE.ConeGeometry(0.65, 2.2, 8);
    coneSwarmGeo.rotateX(Math.PI / 2);

    this.swarmGeos = {
      sphere: new THREE.SphereGeometry(1, 10, 8),
      bullet: bulletGeo,
      box: new THREE.BoxGeometry(1.4, 1.4, 1.4),
      cone: coneSwarmGeo,
      icosahedron: new THREE.IcosahedronGeometry(1, 0),
    };

    this.shardGeo = new THREE.IcosahedronGeometry(1, 0);

    this.swarmMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.2,
      metalness: 0.72,
    });

    this.shardMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.6,
    });

    const swarmShapes: SwarmShape[] = ['sphere', 'bullet', 'box', 'cone', 'icosahedron'];
    this.swarmMeshes = {} as Record<SwarmShape, THREE.InstancedMesh>;

    for (const shape of swarmShapes) {
      const im = new THREE.InstancedMesh(this.swarmGeos[shape], this.swarmMaterial, MAX_SWARM_INSTANCES);
      im.count = 0;
      im.frustumCulled = false;
      im.castShadow = true;
      im.receiveShadow = false;
      im.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(MAX_SWARM_INSTANCES * 3),
        3,
      );
      this.swarmMeshes[shape] = im;
      this.group.add(im);
    }

    this.shardMesh = new THREE.InstancedMesh(this.shardGeo, this.shardMaterial, MAX_SHARDS);
    this.shardMesh.count = 0;
    this.shardMesh.frustumCulled = false;
    this.shardMesh.castShadow = true;
    this.shardMesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(MAX_SHARDS * 3),
      3,
    );
    this.group.add(this.shardMesh);

    for (let i = 0; i < MAX_SWARM_INSTANCES; i++) {
      this.projectiles.push({
        active: false,
        shape: 'sphere',
        px: 0,
        py: -999,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        spinX: 0,
        spinY: 0,
        spinZ: 0,
        radius: 0.05,
        gravity: 0,
        age: 0,
        lifetime: 2,
        hit: 'both',
        collide: 'A',
        restitution: 0.65,
        shardsPerHit: 5,
        bounces: 0,
        r: 1,
        g: 1,
        b: 1,
      });
    }

    for (let i = 0; i < MAX_SHARDS; i++) {
      this.shards.push({
        active: false,
        px: 0,
        py: -999,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        spinX: 0,
        spinY: 0,
        spinZ: 0,
        sx: 0.03,
        sy: 0.03,
        sz: 0.03,
        age: 0,
        lifetime: 0.7,
        r: 1,
        g: 1,
        b: 1,
      });
    }
  }

  getActiveCounts(): {tempObjects: number; projectiles: number; shards: number} {
    let tempObjects = 0;
    for (const item of this.tempMeshPool) {
      if (item.mesh.visible) tempObjects++;
    }
    let projectiles = 0;
    for (let i = 0; i < MAX_SWARM_INSTANCES; i++) {
      if (this.projectiles[i].active) projectiles++;
    }
    let shards = 0;
    for (let i = 0; i < MAX_SHARDS; i++) {
      if (this.shards[i].active) shards++;
    }
    return {tempObjects, projectiles, shards};
  }

  clearSimulation() {
    for (let i = 0; i < MAX_SWARM_INSTANCES; i++) {
      this.projectiles[i].active = false;
    }
    for (let i = 0; i < MAX_SHARDS; i++) {
      this.shards[i].active = false;
    }
    this.swarmSpawnedCounts.clear();
    this.lastSimTime = 0;
    this.projCursor = 0;
    this.shardCursor = 0;
    this.syncInstancedMeshes();
  }

  private clearTempMeshes() {
    for (const entry of this.tempMeshPool) {
      this.tempObjectGroup.remove(entry.mesh);
      entry.material.dispose();
    }
    this.tempMeshPool = [];
    this.activeTempSignature = '';
  }

  private ensureTempObjectsBuilt(script: RigAnimationScript) {
    const objects = script.objects || [];
    const sig = objects
      .map(
        (o) =>
          `${o.id}:${o.shape}:${o.count || 1}:${o.wireframe ? 1 : 0}:${o.additive ? 1 : 0}:${o.color}:${o.tStart}:${o.tEnd}`,
      )
      .join('|');

    if (sig === this.activeTempSignature) return;
    this.clearTempMeshes();
    this.activeTempSignature = sig;

    let totalSpawned = 0;
    for (const cue of objects) {
      const count = Math.max(1, Math.min(60, cue.count ?? 1));
      const rng = mulberry32(hashString(cue.id) ^ Math.round(cue.tStart * 1000));
      const spreadRad = THREE.MathUtils.degToRad(cue.spreadDeg ?? (count > 1 ? 180 : 0));

      for (let i = 0; i < count; i++) {
        if (totalSpawned >= MAX_TEMP_OBJECTS) break;
        totalSpawned++;

        const mat = new THREE.MeshStandardMaterial({
          color: cue.color || '#ffffff',
          emissive: cue.color || '#ffffff',
          emissiveIntensity: cue.emissiveIntensity ?? 0.65,
          roughness: 0.25,
          metalness: 0.15,
          transparent: true,
          opacity: cue.opacityStart ?? 1,
          wireframe: Boolean(cue.wireframe),
          blending: cue.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
          depthWrite: !cue.additive && (cue.opacityStart ?? 1) >= 0.99,
          side: cue.shape === 'torus' ? THREE.DoubleSide : THREE.FrontSide,
        });

        const mesh = new THREE.Mesh(this.shapeGeos[cue.shape] || this.shapeGeos.sphere, mat);
        mesh.visible = false;
        mesh.castShadow = !cue.additive;
        mesh.receiveShadow = false;
        this.tempObjectGroup.add(mesh);

        // Deterministic radial burst direction for cluster temp objects
        let dx = 0;
        let dy = 0;
        let dz = 0;
        if (count > 1) {
          const theta = rng() * Math.PI * 2;
          const cosPhi = 1 - rng() * (1 - Math.cos(spreadRad));
          const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
          dx = sinPhi * Math.cos(theta);
          dy = cosPhi * 0.7 + 0.15;
          dz = sinPhi * Math.sin(theta);
          const len = Math.hypot(dx, dy, dz) || 1;
          dx /= len;
          dy /= len;
          dz /= len;
        }

        const speedScale = count > 1 ? (cue.speed ?? 2.0) * (0.45 + rng() * 0.85) : 0;

        this.tempMeshPool.push({
          cueId: cue.id,
          mesh,
          material: mat,
          dirX: dx,
          dirY: dy,
          dirZ: dz,
          speed: speedScale,
          spinX: (cue.spinDegPerSec?.[0] ?? (count > 1 ? (rng() - 0.5) * 160 : 0)),
          spinY: (cue.spinDegPerSec?.[1] ?? (count > 1 ? (rng() - 0.5) * 160 : 0)),
          spinZ: (cue.spinDegPerSec?.[2] ?? (count > 1 ? (rng() - 0.5) * 160 : 0)),
          radiusJitter: count > 1 ? 0.65 + rng() * 0.7 : 1,
        });
      }
    }
  }

  private updateTempObjectsAtTime(
    script: RigAnimationScript,
    t: number,
    nodesA: RigNodeEntry[] | null,
    mappingsA: RigBoneMapping[],
    nodesB: RigNodeEntry[] | null,
    mappingsB: RigBoneMapping[],
  ) {
    this.ensureTempObjectsBuilt(script);
    const objects = script.objects || [];
    if (objects.length === 0) return;

    const cueMap = new Map<string, ScriptTempObjectCue>();
    for (const o of objects) cueMap.set(o.id, o);

    for (const item of this.tempMeshPool) {
      const cue = cueMap.get(item.cueId);
      if (!cue || t < cue.tStart || t > cue.tEnd) {
        item.mesh.visible = false;
        continue;
      }

      item.mesh.visible = true;
      const span = Math.max(0.01, cue.tEnd - cue.tStart);
      const elapsed = t - cue.tStart;
      const u = Math.max(0, Math.min(1, elapsed / span));
      // Smooth ease-out curve for explosive growth
      const easeOut = 1 - (1 - u) * (1 - u);

      // Anchor position
      resolveAnchorWorldPos(cue.anchor, cue.offset, nodesA, mappingsA, nodesB, mappingsB, _v1);

      // Check optional keyframe track targeting this object's id
      const objTrack = script.tracks.find((tr) => tr.target.toLowerCase() === cue.id.toLowerCase());
      const sampledTrack = objTrack
        ? sampleTrackAtTime(objTrack.keyframes, t, objTrack.easing || 'easeInOut', {
            smoothing: script.smoothing,
            loop: script.loop,
          })
        : null;

      // Velocity + Gravity + Cluster Burst
      const vx = (cue.velocity?.[0] ?? 0) + item.dirX * item.speed;
      const vy = (cue.velocity?.[1] ?? 0) + item.dirY * item.speed;
      const vz = (cue.velocity?.[2] ?? 0) + item.dirZ * item.speed;
      const grav = cue.gravity ?? 0;

      let px = _v1.x + vx * elapsed;
      let py = _v1.y + vy * elapsed - 0.5 * grav * elapsed * elapsed;
      let pz = _v1.z + vz * elapsed;

      if (py < 0.02 && (cue.gravity || (cue.count ?? 1) > 1)) {
        py = Math.max(0.02, py);
      }

      if (sampledTrack?.pos) {
        px += sampledTrack.pos[0];
        py += sampledTrack.pos[1];
        pz += sampledTrack.pos[2];
      }
      item.mesh.position.set(px, py, pz);

      // Scale interpolation
      const s0 = cue.scaleStart ?? [1, 1, 1];
      const s1 = cue.scaleEnd ?? s0;
      const baseR = cue.radius * item.radiusJitter;
      let sx = THREE.MathUtils.lerp(s0[0], s1[0], easeOut) * baseR;
      let sy = THREE.MathUtils.lerp(s0[1], s1[1], easeOut) * baseR;
      let sz = THREE.MathUtils.lerp(s0[2], s1[2], easeOut) * baseR;
      if (sampledTrack?.scale) {
        sx *= sampledTrack.scale[0];
        sy *= sampledTrack.scale[1];
        sz *= sampledTrack.scale[2];
      }
      item.mesh.scale.set(Math.max(0.001, sx), Math.max(0.001, sy), Math.max(0.001, sz));

      // Rotation + Spin
      const baseRotX = cue.rotDeg?.[0] ?? 0;
      const baseRotY = cue.rotDeg?.[1] ?? 0;
      const baseRotZ = cue.rotDeg?.[2] ?? 0;
      const trackRotX = sampledTrack?.rot?.[0] ?? 0;
      const trackRotY = sampledTrack?.rot?.[1] ?? 0;
      const trackRotZ = sampledTrack?.rot?.[2] ?? 0;

      item.mesh.rotation.set(
        THREE.MathUtils.degToRad(baseRotX + trackRotX + item.spinX * elapsed),
        THREE.MathUtils.degToRad(baseRotY + trackRotY + item.spinY * elapsed),
        THREE.MathUtils.degToRad(baseRotZ + trackRotZ + item.spinZ * elapsed),
      );

      // Opacity & Color
      const op0 = cue.opacityStart ?? 0.95;
      const op1 = cue.opacityEnd ?? op0;
      const opacity = THREE.MathUtils.lerp(op0, op1, u);
      item.material.opacity = Math.max(0, Math.min(1, opacity));
      item.material.depthWrite = !cue.additive && opacity >= 0.98;

      _color.set(cue.color || '#ffffff');
      if (cue.colorEnd) {
        _color2.set(cue.colorEnd);
        _color.lerp(_color2, u);
      }
      item.material.color.copy(_color);
      item.material.emissive.copy(_color);
      item.material.emissiveIntensity = (cue.emissiveIntensity ?? 0.7) * (0.4 + 0.6 * (1 - u * 0.5));
    }
  }

  private updateActorColliders(nodes: RigNodeEntry[] | null, out: ActorColliderSphere[]) {
    out.length = 0;
    if (!nodes || nodes.length === 0) return;
    const metas = buildColliderMeta(nodes);
    for (let i = 0; i < metas.length; i++) {
      const m = metas[i];
      _v1.copy(m.localOffset).applyMatrix4(m.node.object.matrixWorld);
      out.push({
        x: _v1.x,
        y: _v1.y,
        z: _v1.z,
        r: m.radius,
      });
    }
  }

  private spawnProjectile(
    cue: ScriptSwarmCue,
    idx: number,
    nodesA: RigNodeEntry[] | null,
    mappingsA: RigBoneMapping[],
    nodesB: RigNodeEntry[] | null,
    mappingsB: RigBoneMapping[],
  ) {
    const rng = mulberry32(hashString(cue.id) ^ (idx * 2654435761));
    const slot = this.projectiles[this.projCursor];
    this.projCursor = (this.projCursor + 1) % MAX_SWARM_INSTANCES;

    // Resolve origin
    if (cue.pattern === 'rain') {
      resolveAnchorWorldPos(cue.to === 'A' ? 'A.brustkorb' : cue.to === 'B' ? 'B.brustkorb' : cue.to, cue.toOffset, nodesA, mappingsA, nodesB, mappingsB, _v1);
      _v1.x += (rng() - 0.5) * 2.4;
      _v1.y += 2.6 + rng() * 1.4;
      _v1.z += (rng() - 0.5) * 2.4;
    } else {
      resolveAnchorWorldPos(cue.from, cue.fromOffset, nodesA, mappingsA, nodesB, mappingsB, _v1);
      // Small muzzle jitter so simultaneous bullets don't stack identically
      _v1.x += (rng() - 0.5) * 0.08;
      _v1.y += (rng() - 0.5) * 0.08;
      _v1.z += (rng() - 0.5) * 0.08;
    }

    // Resolve aim direction
    const toLower = cue.to.trim().toLowerCase();
    if (cue.pattern === 'ring') {
      const angle = (idx / Math.max(1, cue.count)) * Math.PI * 2 + (rng() - 0.5) * 0.12;
      _dir.set(Math.cos(angle), (rng() - 0.35) * 0.35, Math.sin(angle)).normalize();
    } else if (toLower === 'outward') {
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      _dir.set(Math.sin(phi) * Math.cos(theta), Math.cos(phi) * 0.8 + 0.2, Math.sin(phi) * Math.sin(theta)).normalize();
    } else if (cue.pattern === 'rain') {
      _dir.set((rng() - 0.5) * 0.25, -1, (rng() - 0.5) * 0.25).normalize();
    } else {
      // Aim at target collider silhouette ('A', 'B') or specific anchor
      if (toLower === 'a' && this.collidersA.length > 0) {
        const c = this.collidersA[Math.floor(rng() * this.collidersA.length)];
        _v2.set(c.x, c.y, c.z);
      } else if (toLower === 'b' && this.collidersB.length > 0) {
        const c = this.collidersB[Math.floor(rng() * this.collidersB.length)];
        _v2.set(c.x, c.y, c.z);
      } else {
        resolveAnchorWorldPos(cue.to, cue.toOffset, nodesA, mappingsA, nodesB, mappingsB, _v2);
      }

      _dir.subVectors(_v2, _v1);
      if (_dir.lengthSq() < 0.0001) _dir.set(0, 0, -1);
      else _dir.normalize();
    }

    // Apply angular cone spread
    const spreadRad = THREE.MathUtils.degToRad(cue.spreadDeg) * Math.sqrt(rng());
    if (spreadRad > 0.0001) {
      const rotAxis = _v3.set(rng() - 0.5, rng() - 0.5, rng() - 0.5);
      if (rotAxis.lengthSq() < 0.001) rotAxis.set(0, 1, 0);
      rotAxis.normalize();
      _quat.setFromAxisAngle(rotAxis, spreadRad);
      _dir.applyQuaternion(_quat).normalize();
    }

    const spd = cue.speed * (0.85 + rng() * 0.3);

    slot.active = true;
    slot.shape = cue.shape;
    slot.px = _v1.x;
    slot.py = _v1.y;
    slot.pz = _v1.z;
    slot.vx = _dir.x * spd;
    slot.vy = _dir.y * spd;
    slot.vz = _dir.z * spd;
    slot.rx = rng() * Math.PI * 2;
    slot.ry = rng() * Math.PI * 2;
    slot.rz = rng() * Math.PI * 2;
    slot.spinX = (rng() - 0.5) * 14;
    slot.spinY = (rng() - 0.5) * 14;
    slot.spinZ = (rng() - 0.5) * 14;
    slot.radius = cue.radius * (0.85 + rng() * 0.3);
    slot.gravity = cue.gravity;
    slot.age = 0;
    slot.lifetime = cue.lifetime;
    slot.hit = cue.hit;
    slot.collide = cue.collide;
    slot.restitution = cue.restitution;
    slot.shardsPerHit = cue.shardsPerHit;
    slot.bounces = 0;

    // HDR color boost when emissiveIntensity is set (glows cleanly under ACESFilmicToneMapping)
    _color.set(cue.color || '#facc15');
    const boost = 1 + Math.max(0, cue.emissiveIntensity ?? 0.4) * 1.4;
    slot.r = _color.r * boost;
    slot.g = _color.g * boost;
    slot.b = _color.b * boost;
  }

  private spawnShatterShards(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    count: number,
    baseRadius: number,
    r: number,
    g: number,
    b: number,
    seed: number,
  ) {
    const rng = mulberry32(seed);
    for (let k = 0; k < count; k++) {
      const sh = this.shards[this.shardCursor];
      this.shardCursor = (this.shardCursor + 1) % MAX_SHARDS;

      const tanX = (rng() - 0.5) * 2.2;
      const tanY = (rng() - 0.3) * 2.0;
      const tanZ = (rng() - 0.5) * 2.2;
      const spd = 2.4 + rng() * 4.8;

      const vx = nx * spd * 0.75 + tanX * spd * 0.55;
      const vy = Math.max(0.6, ny * spd * 0.75 + tanY * spd * 0.45);
      const vz = nz * spd * 0.75 + tanZ * spd * 0.55;

      sh.active = true;
      sh.px = px + (rng() - 0.5) * 0.03;
      sh.py = Math.max(0.025, py + (rng() - 0.5) * 0.03);
      sh.pz = pz + (rng() - 0.5) * 0.03;
      sh.vx = vx;
      sh.vy = vy;
      sh.vz = vz;
      sh.rx = rng() * Math.PI * 2;
      sh.ry = rng() * Math.PI * 2;
      sh.rz = rng() * Math.PI * 2;
      sh.spinX = (rng() - 0.5) * 24;
      sh.spinY = (rng() - 0.5) * 24;
      sh.spinZ = (rng() - 0.5) * 24;
      const s = baseRadius * (0.45 + rng() * 0.55);
      sh.sx = s * (0.6 + rng() * 0.9);
      sh.sy = s * (0.35 + rng() * 0.65);
      sh.sz = s * (0.6 + rng() * 0.9);
      sh.age = 0;
      sh.lifetime = 0.55 + rng() * 0.55;
      sh.r = r;
      sh.g = g;
      sh.b = b;
    }
  }

  private stepPhysics(
    dt: number,
    particleSys: StudioParticleSystem | null,
    emitSparks: boolean,
  ) {
    this.sparkBudgetThisFrame = 0;

    // 1. Step projectiles & test collisions
    for (let i = 0; i < MAX_SWARM_INSTANCES; i++) {
      const p = this.projectiles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.lifetime) {
        p.active = false;
        continue;
      }

      p.vy -= p.gravity * dt;

      // Sub-step fast bullets so high-speed projectiles never tunnel through thin arms/head
      const speedSq = p.vx * p.vx + p.vy * p.vy + p.vz * p.vz;
      const subSteps = speedSq * dt * dt > p.radius * p.radius * 0.9 ? 3 : 1;
      const subDt = dt / subSteps;

      for (let s = 0; s < subSteps; s++) {
        if (!p.active) break;
        p.px += p.vx * subDt;
        p.py += p.vy * subDt;
        p.pz += p.vz * subDt;

        p.rx += p.spinX * subDt;
        p.ry += p.spinY * subDt;
        p.rz += p.spinZ * subDt;

        // Check actor sphere colliders
        if (p.collide !== 'none' && p.collide !== 'ground') {
          let hitCollider: ActorColliderSphere | null = null;
          let hitDistSq = Infinity;

          if (p.collide === 'A' || p.collide === 'AB') {
            for (let c = 0; c < this.collidersA.length; c++) {
              const col = this.collidersA[c];
              const dx = p.px - col.x;
              const dy = p.py - col.y;
              const dz = p.pz - col.z;
              const sumR = col.r + p.radius;
              const dSq = dx * dx + dy * dy + dz * dz;
              if (dSq < sumR * sumR && dSq < hitDistSq) {
                hitDistSq = dSq;
                hitCollider = col;
              }
            }
          }
          if (p.collide === 'B' || p.collide === 'AB') {
            for (let c = 0; c < this.collidersB.length; c++) {
              const col = this.collidersB[c];
              const dx = p.px - col.x;
              const dy = p.py - col.y;
              const dz = p.pz - col.z;
              const sumR = col.r + p.radius;
              const dSq = dx * dx + dy * dy + dz * dz;
              if (dSq < sumR * sumR && dSq < hitDistSq) {
                hitDistSq = dSq;
                hitCollider = col;
              }
            }
          }

          if (hitCollider) {
            let nx = p.px - hitCollider.x;
            let ny = p.py - hitCollider.y;
            let nz = p.pz - hitCollider.z;
            const len = Math.hypot(nx, ny, nz) || 1;
            nx /= len;
            ny /= len;
            nz /= len;

            const pushDist = hitCollider.r + p.radius + 0.006;
            p.px = hitCollider.x + nx * pushDist;
            p.py = hitCollider.y + ny * pushDist;
            p.pz = hitCollider.z + nz * pushDist;

            if (emitSparks && particleSys && this.sparkBudgetThisFrame < 14) {
              this.sparkBudgetThisFrame++;
              _v1.set(p.px, p.py, p.pz);
              particleSys.spawnBurst(_v1, 'sparks', 8, '#ffffff', 3.4, 4.5, 0.42, 0.09);
            }

            if (p.hit === 'shatter' || (p.hit === 'both' && p.bounces >= 1)) {
              this.spawnShatterShards(
                p.px,
                p.py,
                p.pz,
                nx,
                ny,
                nz,
                p.shardsPerHit,
                p.radius,
                p.r,
                p.g,
                p.b,
                i * 97 + Math.round(p.age * 1000),
              );
              p.active = false;
              break;
            } else if (p.hit === 'ricochet' || p.hit === 'both') {
              const dot = p.vx * nx + p.vy * ny + p.vz * nz;
              p.vx = (p.vx - 2 * dot * nx) * p.restitution;
              p.vy = (p.vy - 2 * dot * ny) * p.restitution;
              p.vz = (p.vz - 2 * dot * nz) * p.restitution;
              // Add slight grazing deflection & spin on armor impact
              p.vx += ((i % 5) - 2) * 0.35;
              p.vy += 0.45;
              p.spinX = 18;
              p.spinY = -22;
              p.bounces++;
              p.gravity = Math.max(p.gravity, 8.5);
              if (p.hit === 'both') {
                this.spawnShatterShards(
                  p.px,
                  p.py,
                  p.pz,
                  nx,
                  ny,
                  nz,
                  Math.max(2, Math.floor(p.shardsPerHit * 0.5)),
                  p.radius * 0.85,
                  p.r,
                  p.g,
                  p.b,
                  i * 131 + Math.round(p.age * 1000),
                );
              }
            }
          }
        }

        // Ground collision
        if (p.active && p.collide !== 'none' && p.py <= p.radius) {
          p.py = p.radius;
          if (p.hit === 'shatter' || (p.hit === 'both' && p.bounces >= 1)) {
            this.spawnShatterShards(
              p.px,
              p.radius + 0.01,
              p.pz,
              0,
              1,
              0,
              Math.max(3, Math.floor(p.shardsPerHit * 0.75)),
              p.radius,
              p.r,
              p.g,
              p.b,
              i * 193 + Math.round(p.age * 1000),
            );
            p.active = false;
            break;
          } else if (p.hit === 'ricochet' || p.hit === 'both') {
            p.vy = Math.abs(p.vy) * p.restitution;
            p.vx *= 0.78;
            p.vz *= 0.78;
            p.bounces++;
            if (Math.abs(p.vy) < 0.35) {
              p.vy = 0;
              p.vx *= 0.9;
              p.vz *= 0.9;
            }
          }
        }
      }
    }

    // 2. Step shatter shards
    for (let i = 0; i < MAX_SHARDS; i++) {
      const sh = this.shards[i];
      if (!sh.active) continue;

      sh.age += dt;
      if (sh.age >= sh.lifetime) {
        sh.active = false;
        continue;
      }

      sh.vy -= 11.5 * dt;
      sh.px += sh.vx * dt;
      sh.py += sh.vy * dt;
      sh.pz += sh.vz * dt;
      sh.rx += sh.spinX * dt;
      sh.ry += sh.spinY * dt;
      sh.rz += sh.spinZ * dt;

      if (sh.py < 0.015) {
        sh.py = 0.015;
        sh.vy = Math.abs(sh.vy) * 0.32;
        sh.vx *= 0.72;
        sh.vz *= 0.72;
        sh.spinX *= 0.7;
        sh.spinY *= 0.7;
        sh.spinZ *= 0.7;
      }
    }
  }

  private syncInstancedMeshes() {
    const counts: Record<SwarmShape, number> = {
      sphere: 0,
      bullet: 0,
      box: 0,
      cone: 0,
      icosahedron: 0,
    };

    for (let i = 0; i < MAX_SWARM_INSTANCES; i++) {
      const p = this.projectiles[i];
      if (!p.active) continue;

      const idx = counts[p.shape];
      if (idx >= MAX_SWARM_INSTANCES) continue;
      counts[p.shape] = idx + 1;

      const im = this.swarmMeshes[p.shape];
      _v1.set(p.px, p.py, p.pz);

      if (p.shape === 'bullet' || p.shape === 'cone') {
        _dir.set(p.vx, p.vy, p.vz);
        if (_dir.lengthSq() > 0.001) {
          _dir.normalize();
          _quat.setFromUnitVectors(_upZ, _dir);
        } else {
          _quat.identity();
        }
      } else {
        _euler.set(p.rx, p.ry, p.rz, 'XYZ');
        _quat.setFromEuler(_euler);
      }

      const fadeOut = p.age > p.lifetime * 0.8 ? Math.max(0.05, 1 - (p.age - p.lifetime * 0.8) / (p.lifetime * 0.2)) : 1;
      const r = p.radius * fadeOut;
      _scale.set(r, r, r);

      _mat4.compose(_v1, _quat, _scale);
      im.setMatrixAt(idx, _mat4);
      _color.setRGB(p.r, p.g, p.b);
      im.setColorAt(idx, _color);
    }

    (Object.keys(counts) as SwarmShape[]).forEach((shape) => {
      const im = this.swarmMeshes[shape];
      im.count = counts[shape];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });

    // Sync shards
    let shardIdx = 0;
    for (let i = 0; i < MAX_SHARDS; i++) {
      const sh = this.shards[i];
      if (!sh.active) continue;

      const lifeT = sh.age / sh.lifetime;
      const shrink = lifeT > 0.65 ? Math.max(0.02, 1 - (lifeT - 0.65) / 0.35) : 1;
      _v1.set(sh.px, sh.py, sh.pz);
      _euler.set(sh.rx, sh.ry, sh.rz, 'XYZ');
      _quat.setFromEuler(_euler);
      _scale.set(sh.sx * shrink, sh.sy * shrink, sh.sz * shrink);
      _mat4.compose(_v1, _quat, _scale);

      this.shardMesh.setMatrixAt(shardIdx, _mat4);
      _color.setRGB(sh.r, sh.g, sh.b);
      this.shardMesh.setColorAt(shardIdx, _color);
      shardIdx++;
    }

    this.shardMesh.count = shardIdx;
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
  }

  /**
   * Advance live simulation (OBJ + SWARM) during playback.
   */
  update(
    script: RigAnimationScript,
    playhead: number,
    dt: number,
    wrapped: boolean,
    nodesA: RigNodeEntry[] | null,
    mappingsA: RigBoneMapping[],
    nodesB: RigNodeEntry[] | null,
    mappingsB: RigBoneMapping[],
    particleSys: StudioParticleSystem | null,
  ) {
    this.updateActorColliders(nodesA, this.collidersA);
    this.updateActorColliders(nodesB, this.collidersB);
    this.updateTempObjectsAtTime(script, playhead, nodesA, mappingsA, nodesB, mappingsB);

    if (wrapped || playhead < this.lastSimTime - 0.05) {
      this.clearSimulation();
    }

    const swarms = script.swarms || [];
    for (const cue of swarms) {
      if (playhead < cue.tStart) continue;
      const alreadySpawned = this.swarmSpawnedCounts.get(cue.id) ?? 0;
      if (alreadySpawned >= cue.count) continue;

      let targetSpawned = cue.count;
      if (cue.pattern !== 'burst' && cue.pattern !== 'ring' && cue.tEnd > cue.tStart) {
        const ratio = Math.max(0, Math.min(1, (playhead - cue.tStart) / (cue.tEnd - cue.tStart)));
        targetSpawned = Math.min(cue.count, Math.floor(ratio * cue.count) + 1);
      }

      for (let k = alreadySpawned; k < targetSpawned; k++) {
        this.spawnProjectile(cue, k, nodesA, mappingsA, nodesB, mappingsB);
      }
      this.swarmSpawnedCounts.set(cue.id, targetSpawned);
    }

    if (dt > 0) {
      this.stepPhysics(dt, particleSys, true);
    }
    this.lastSimTime = playhead;
    this.syncInstancedMeshes();
  }

  /**
   * Deterministic evaluation at arbitrary timeline time t (for pausing/scrubbing).
   */
  syncToTime(
    script: RigAnimationScript,
    t: number,
    nodesA: RigNodeEntry[] | null,
    mappingsA: RigBoneMapping[],
    nodesB: RigNodeEntry[] | null,
    mappingsB: RigBoneMapping[],
  ) {
    this.updateActorColliders(nodesA, this.collidersA);
    this.updateActorColliders(nodesB, this.collidersB);
    this.updateTempObjectsAtTime(script, t, nodesA, mappingsA, nodesB, mappingsB);

    this.clearSimulation();
    const swarms = script.swarms || [];
    if (swarms.length === 0 || t <= 0) {
      this.syncInstancedMeshes();
      return;
    }

    // Fast deterministic catch-up at 45Hz so scrubbing shows mid-air ricochets & shards
    const step = 1 / 45;
    let simT = 0;
    while (simT < t) {
      const nextT = Math.min(t, simT + step);
      const subDt = nextT - simT;
      simT = nextT;

      for (const cue of swarms) {
        if (simT < cue.tStart) continue;
        const already = this.swarmSpawnedCounts.get(cue.id) ?? 0;
        if (already >= cue.count) continue;

        let target = cue.count;
        if (cue.pattern !== 'burst' && cue.pattern !== 'ring' && cue.tEnd > cue.tStart) {
          const ratio = Math.max(0, Math.min(1, (simT - cue.tStart) / (cue.tEnd - cue.tStart)));
          target = Math.min(cue.count, Math.floor(ratio * cue.count) + 1);
        }
        for (let k = already; k < target; k++) {
          this.spawnProjectile(cue, k, nodesA, mappingsA, nodesB, mappingsB);
        }
        this.swarmSpawnedCounts.set(cue.id, target);
      }

      this.stepPhysics(subDt, null, false);
    }

    this.lastSimTime = t;
    this.syncInstancedMeshes();
  }

  dispose() {
    this.clearTempMeshes();
    Object.values(this.shapeGeos).forEach((g) => g.dispose());
    Object.values(this.swarmGeos).forEach((g) => g.dispose());
    this.shardGeo.dispose();
    this.swarmMaterial.dispose();
    this.shardMaterial.dispose();
    Object.values(this.swarmMeshes).forEach((im) => im.dispose());
    this.shardMesh.dispose();
  }
}
