import type {
  ParticlePreset,
  RigAnimationScript,
  RigBoneMapping,
  ScriptActorPlacement,
  ScriptBoneTrack,
  ScriptEasing,
  ScriptKeyframe,
  ScriptParticleCue,
  ScriptSceneLayout,
  ScriptSwarmCue,
  ScriptTempObjectCue,
  SwarmCollideTarget,
  SwarmHitBehavior,
  SwarmPattern,
  SwarmShape,
  TempObjectShape,
} from '../shared/types';

const EASING_DECODE: Record<string, ScriptEasing> = {
  l: 'linear',
  linear: 'linear',
  i: 'easeIn',
  in: 'easeIn',
  easein: 'easeIn',
  o: 'easeOut',
  out: 'easeOut',
  easeout: 'easeOut',
  io: 'easeInOut',
  inout: 'easeInOut',
  easeinout: 'easeInOut',
  b: 'bounce',
  bounce: 'bounce',
  sm: 'smooth',
  sp: 'smooth',
  smooth: 'smooth',
  spline: 'smooth',
  catmull: 'smooth',
};

const EASING_ENCODE: Record<ScriptEasing, string> = {
  linear: 'l',
  easeIn: 'i',
  easeOut: 'o',
  easeInOut: 'io',
  bounce: 'b',
  smooth: 'sm',
};

const PRESET_DECODE: Record<string, ParticlePreset> = {
  sp: 'sparks',
  sparks: 'sparks',
  sm: 'smoke',
  smoke: 'smoke',
  au: 'aura',
  aura: 'aura',
  em: 'ember',
  ember: 'ember',
  sn: 'snow',
  snow: 'snow',
};

const PRESET_ENCODE: Record<ParticlePreset, string> = {
  sparks: 'sp',
  smoke: 'sm',
  aura: 'au',
  ember: 'em',
  snow: 'sn',
};

const OBJ_SHAPE_DECODE: Record<string, TempObjectShape> = {
  sph: 'sphere',
  sphere: 'sphere',
  box: 'box',
  cube: 'box',
  cyl: 'cylinder',
  cylinder: 'cylinder',
  cone: 'cone',
  tor: 'torus',
  torus: 'torus',
  ring: 'torus',
  ico: 'icosahedron',
  icosahedron: 'icosahedron',
  crystal: 'icosahedron',
};

const OBJ_SHAPE_ENCODE: Record<TempObjectShape, string> = {
  sphere: 'sph',
  box: 'box',
  cylinder: 'cyl',
  cone: 'cone',
  torus: 'tor',
  icosahedron: 'ico',
};

const SWARM_SHAPE_DECODE: Record<string, SwarmShape> = {
  sph: 'sphere',
  sphere: 'sphere',
  bul: 'bullet',
  bullet: 'bullet',
  box: 'box',
  cube: 'box',
  cone: 'cone',
  ico: 'icosahedron',
  icosahedron: 'icosahedron',
  shard: 'icosahedron',
};

const SWARM_SHAPE_ENCODE: Record<SwarmShape, string> = {
  sphere: 'sph',
  bullet: 'bul',
  box: 'box',
  cone: 'cone',
  icosahedron: 'ico',
};

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/);
  if (fenceMatch) return fenceMatch[1].trim();
  const innerMatch = trimmed.match(/```(?:vscacode|vsc|json)?\s*\n([\s\S]*?)\n```/i);
  if (innerMatch) return innerMatch[1].trim();
  return trimmed;
}

function parseTriple(raw: string): [number, number, number] {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Ungültiges 3er-Tupel "${raw}" (erwartet x,y,z).`);
  }
  return [parts[0], parts[1], parts[2]];
}

function parseScaleExpr(raw: string): [number, number, number] {
  const trimmed = raw.trim();
  if (!trimmed.includes(',')) {
    const v = Number(trimmed);
    if (!Number.isFinite(v)) throw new Error(`Ungültiger Skalierungswert "${raw}".`);
    return [v, v, v];
  }
  return parseTriple(trimmed);
}

function parseTimeRange(raw: string): [number, number] {
  const clean = raw.replace(/s$/i, '');
  if (clean.includes('..')) {
    const [aStr, bStr] = clean.split('..');
    const a = Number(aStr.replace(/s$/i, ''));
    const b = Number(bStr.replace(/s$/i, ''));
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a) {
      throw new Error(`Ungültiger Zeitbereich "${raw}" (erwartet z.B. 0.4..1.8).`);
    }
    return [a, b];
  }
  const a = Number(clean);
  if (!Number.isFinite(a) || a < 0) {
    throw new Error(`Ungültige Zeit "${raw}".`);
  }
  return [a, a + 1.0];
}

function fmtNum(n: number, decimals: number): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function fmtTriple(v: [number, number, number], decimals: number): string {
  return `${fmtNum(v[0], decimals)},${fmtNum(v[1], decimals)},${fmtNum(v[2], decimals)}`;
}

function fmtScalePair(a?: [number, number, number], b?: [number, number, number]): string | null {
  if (!a && !b) return null;
  const fmtOne = (s: [number, number, number]) =>
    Math.abs(s[0] - s[1]) < 0.005 && Math.abs(s[1] - s[2]) < 0.005
      ? fmtNum(s[0], 2)
      : fmtTriple(s, 2);
  if (a && b) return `sc=${fmtOne(a)}->${fmtOne(b)}`;
  if (a) return `sc=${fmtOne(a)}`;
  return null;
}

/**
 * Parse token-saving VSCacode DSL into a RigAnimationScript.
 *
 * Syntax:
 *   @VSC 1 "Title" 3.2 loop=0
 *   DIST 1.15
 *   POS A -0.6,0,0 ry=90 | POS B 0.6,0,0 face=A
 *   T A.huefte io | 0:0,0,0@0,0,0 | 0.4:10,20,0@0,0.1,0.5
 *   T DIST io | 0:1.6 | 0.4:1.0
 *   FX 0.42 B.brustkorb sp 45 #ffffff spd=3.5 sz=0.14 life=0.7
 *   OBJ boom sph 0.8..1.6 A.brustkorb @0,0,0 r=0.25 count=18 sc=0.2->1.8 op=0.95->0 col=#fb923c em=2.0 spd=2.8
 *   SWARM hail bul 0.2..3.2 from=@0,1.3,3.5 to=A count=180 spd=16 r=0.045 spread=10 hit=both collide=A col=#facc15
 */
export function parseVSCacode(rawInput: string): RigAnimationScript {
  const cleaned = stripCodeFences(rawInput);
  const lines = cleaned.split(/\r?\n/);

  let name = 'VSCacode Animation';
  let durationSec = 0;
  let loop = false;
  let smoothing: number | undefined;
  let layout: ScriptSceneLayout | undefined;
  const tracks: ScriptBoneTrack[] = [];
  const particles: ScriptParticleCue[] = [];
  const objects: ScriptTempObjectCue[] = [];
  const swarms: ScriptSwarmCue[] = [];
  let maxTime = 0;

  const ensureLayout = (): ScriptSceneLayout => {
    if (!layout) layout = {};
    return layout;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    // Header: @VSC [1] ["Title"|Title] <durationSec> [loop=0|1|true|false] [dist=<m>] [smooth=<0..1>]
    if (/^@vsc\b/i.test(line)) {
      let rest = line.replace(/^@vsc\b/i, '').trim();
      rest = rest.replace(/^1\s+/, '');
      const quotedMatch = rest.match(/^"([^"]+)"\s*(.*)$/);
      if (quotedMatch) {
        name = quotedMatch[1].trim() || name;
        rest = quotedMatch[2].trim();
      }
      const tokens = rest.split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (/^loop=(1|true|ja)$/i.test(tok)) {
          loop = true;
        } else if (/^loop=(0|false|nein)$/i.test(tok)) {
          loop = false;
        } else if (/^dist=/i.test(tok)) {
          const d = Number(tok.slice(5).replace(/m$/i, ''));
          if (Number.isFinite(d) && d > 0) ensureLayout().dist = Math.max(0.25, Math.min(16, d));
        } else if (/^smooth=/i.test(tok)) {
          const s = Number(tok.slice(7));
          if (Number.isFinite(s)) smoothing = Math.max(0, Math.min(1, s));
        } else if (/^\d+(\.\d+)?s?$/i.test(tok)) {
          durationSec = Number(tok.replace(/s$/i, ''));
        } else if (!quotedMatch && !tok.includes('=')) {
          name = tok;
        }
      }
      continue;
    }

    // Sequence spline smoothing directive: SMOOTH <0..1>
    if (/^smooth\s+/i.test(line)) {
      const valStr = line.replace(/^smooth\s+/i, '').trim().split(/\s+/)[0].replace(/%$/, '');
      const raw = Number(valStr);
      if (!Number.isFinite(raw)) {
        throw new Error(`Zeile ${lineIdx + 1}: Ungültiger SMOOTH-Wert "${valStr}".`);
      }
      smoothing = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw));
      continue;
    }

    // Distance directive: DIST <meters>
    if (/^dist\s+/i.test(line)) {
      const valStr = line.replace(/^dist\s+/i, '').trim().split(/\s+/)[0].replace(/m$/i, '');
      const d = Number(valStr);
      if (!Number.isFinite(d) || d <= 0) {
        throw new Error(`Zeile ${lineIdx + 1}: Ungültiger DIST-Abstand "${valStr}".`);
      }
      ensureLayout().dist = Math.max(0.25, Math.min(16, d));
      continue;
    }

    // Placement directive: POS <A|B> <x,y,z> [ry=<deg>] [face=<A|B>]
    if (/^pos\s+/i.test(line)) {
      const parts = line.replace(/^pos\s+/i, '').trim().split(/\s+/);
      const actor = parts[0]?.toUpperCase();
      if (actor !== 'A' && actor !== 'B') {
        throw new Error(`Zeile ${lineIdx + 1}: POS erwartet A oder B als erstes Argument.`);
      }
      if (!parts[1]) {
        throw new Error(`Zeile ${lineIdx + 1}: POS benötigt Koordinaten x,y,z.`);
      }
      const pos = parseTriple(parts[1].replace(/^@/, ''));
      const placement: ScriptActorPlacement = {pos};
      for (let i = 2; i < parts.length; i++) {
        const p = parts[i];
        if (/^ry=/i.test(p)) {
          const ry = Number(p.slice(3));
          if (Number.isFinite(ry)) placement.rotYDeg = ry;
        } else if (/^face=(a|b)$/i.test(p)) {
          placement.face = p.slice(5).toUpperCase() as 'A' | 'B';
        }
      }
      if (actor === 'A') ensureLayout().actorA = placement;
      else ensureLayout().actorB = placement;
      continue;
    }

    // Track line: T <target> [<easing>] | <kf1> | <kf2> ...
    if (/^t\s+/i.test(line)) {
      const segments = line.split('|').map((s) => s.trim()).filter(Boolean);
      if (segments.length < 2) {
        throw new Error(`Zeile ${lineIdx + 1}: Track benötigt mindestens einen Keyframe nach "|".`);
      }
      const headerParts = segments[0].replace(/^t\s+/i, '').trim().split(/\s+/);
      const target = headerParts[0];
      if (!target) {
        throw new Error(`Zeile ${lineIdx + 1}: Track-Ziel fehlt.`);
      }
      const easingRaw = (headerParts[1] || 'io').toLowerCase();
      const easing: ScriptEasing = EASING_DECODE[easingRaw] || 'easeInOut';
      const isDistTrack = target.toLowerCase() === 'dist';

      const keyframes: ScriptKeyframe[] = [];
      for (let k = 1; k < segments.length; k++) {
        let token = segments[k];

        if (isDistTrack) {
          const colonIdx = token.indexOf(':');
          if (colonIdx === -1) {
            throw new Error(`Zeile ${lineIdx + 1}: T DIST erwartet <zeit>:<abstand>.`);
          }
          const tVal = Number(token.slice(0, colonIdx).trim().replace(/s$/i, ''));
          const dVal = Number(token.slice(colonIdx + 1).trim().replace(/m$/i, ''));
          if (!Number.isFinite(tVal) || tVal < 0 || !Number.isFinite(dVal) || dVal <= 0) {
            throw new Error(`Zeile ${lineIdx + 1}: Ungültiger DIST-Keyframe "${token}".`);
          }
          maxTime = Math.max(maxTime, tVal);
          keyframes.push({t: tVal, pos: [dVal, 0, 0]});
          continue;
        }

        // Parse optional *scale
        let scale: [number, number, number] | undefined;
        const starIdx = token.indexOf('*');
        if (starIdx !== -1) {
          scale = parseTriple(token.slice(starIdx + 1));
          token = token.slice(0, starIdx).trim();
        }
        // Parse optional @pos
        let pos: [number, number, number] | undefined;
        const atIdx = token.indexOf('@');
        if (atIdx !== -1) {
          pos = parseTriple(token.slice(atIdx + 1));
          token = token.slice(0, atIdx).trim();
        }
        // Parse <t>[:<rx>,<ry>,<rz>]
        const colonIdx = token.indexOf(':');
        let tVal = 0;
        let rot: [number, number, number] | undefined;
        if (colonIdx !== -1) {
          tVal = Number(token.slice(0, colonIdx).trim().replace(/s$/i, ''));
          const rotStr = token.slice(colonIdx + 1).trim();
          if (rotStr) rot = parseTriple(rotStr);
        } else {
          tVal = Number(token.trim().replace(/s$/i, ''));
        }
        if (!Number.isFinite(tVal) || tVal < 0) {
          throw new Error(`Zeile ${lineIdx + 1}: Ungültige Zeit "${token}" im Keyframe.`);
        }
        maxTime = Math.max(maxTime, tVal);
        keyframes.push({
          t: tVal,
          ...(rot ? {rot} : {}),
          ...(pos ? {pos} : {}),
          ...(scale ? {scale} : {}),
        });
      }

      keyframes.sort((a, b) => a.t - b.t);
      tracks.push({target, easing, keyframes});
      continue;
    }

    // Particle cue line: FX <t> <target|world> <preset> <count> [<#hex>] [spd=..] [sz=..] [grav=..] [life=..]
    if (/^fx\s+/i.test(line)) {
      const parts = line.replace(/^fx\s+/i, '').trim().split(/\s+/);
      if (parts.length < 4) {
        throw new Error(`Zeile ${lineIdx + 1}: FX benötigt Zeit, Ziel, Preset und Anzahl.`);
      }
      const tVal = Number(parts[0].replace(/s$/i, ''));
      const target = parts[1];
      const preset = PRESET_DECODE[parts[2].toLowerCase()] || 'sparks';
      const count = Math.max(4, Math.min(300, Math.round(Number(parts[3]) || 24)));
      let color = '#ffffff';
      let speed: number | undefined;
      let size: number | undefined;
      let gravity: number | undefined;
      let lifetime: number | undefined;

      for (let i = 4; i < parts.length; i++) {
        const p = parts[i];
        if (/^#[0-9a-fA-F]{6}$/.test(p)) {
          color = p;
        } else if (p.startsWith('spd=')) {
          speed = Number(p.slice(4));
        } else if (p.startsWith('sz=')) {
          size = Number(p.slice(3));
        } else if (p.startsWith('grav=')) {
          gravity = Number(p.slice(5));
        } else if (p.startsWith('life=')) {
          lifetime = Number(p.slice(5));
        }
      }

      if (!Number.isFinite(tVal) || tVal < 0) {
        throw new Error(`Zeile ${lineIdx + 1}: Ungültige FX-Zeit.`);
      }
      maxTime = Math.max(maxTime, tVal);
      particles.push({
        t: tVal,
        target,
        preset,
        count,
        color,
        ...(Number.isFinite(speed) ? {speed} : {}),
        ...(Number.isFinite(size) ? {size} : {}),
        ...(Number.isFinite(gravity) ? {gravity} : {}),
        ...(Number.isFinite(lifetime) ? {lifetime} : {}),
      });
      continue;
    }

    // Temporary Object line:
    // OBJ <id> <shape> <t0..t1> [anchor] [@ox,oy,oz] [r=..] [sc=a->b] [op=a->b] [col=#..] [col2=#..] [em=..] [vel=..] [grav=..] [rot=..] [spin=..] [wire=0|1] [add=0|1] [count=..] [spd=..] [spread=..]
    if (/^obj\s+/i.test(line)) {
      const parts = line.replace(/^obj\s+/i, '').trim().split(/\s+/);
      if (parts.length < 3) {
        throw new Error(`Zeile ${lineIdx + 1}: OBJ benötigt ID, Form und Zeitbereich (z.B. OBJ boom sph 0.5..1.5).`);
      }
      const id = parts[0];
      const shape = OBJ_SHAPE_DECODE[parts[1].toLowerCase()] || 'sphere';
      const [tStart, tEnd] = parseTimeRange(parts[2]);
      maxTime = Math.max(maxTime, tEnd);

      const obj: ScriptTempObjectCue = {
        id,
        shape,
        tStart,
        tEnd,
        anchor: 'world',
        radius: 0.25,
        color: '#ffffff',
      };

      for (let i = 3; i < parts.length; i++) {
        const p = parts[i];
        if (p.startsWith('@')) {
          obj.offset = parseTriple(p.slice(1));
        } else if (/^#[0-9a-fA-F]{6}$/.test(p)) {
          obj.color = p;
        } else if (p.includes('=')) {
          const eqIdx = p.indexOf('=');
          const k = p.slice(0, eqIdx).toLowerCase();
          const v = p.slice(eqIdx + 1);
          if (k === 'anchor' || k === 'at') {
            obj.anchor = v;
          } else if (k === 'r' || k === 'rad' || k === 'radius') {
            obj.radius = Math.max(0.01, Number(v) || 0.25);
          } else if (k === 'sc' || k === 'scale') {
            if (v.includes('->')) {
              const [s0, s1] = v.split('->');
              obj.scaleStart = parseScaleExpr(s0);
              obj.scaleEnd = parseScaleExpr(s1);
            } else {
              obj.scaleStart = parseScaleExpr(v);
              obj.scaleEnd = obj.scaleStart;
            }
          } else if (k === 'op' || k === 'opacity') {
            if (v.includes('->')) {
              const [o0, o1] = v.split('->');
              obj.opacityStart = Math.max(0, Math.min(1, Number(o0)));
              obj.opacityEnd = Math.max(0, Math.min(1, Number(o1)));
            } else {
              obj.opacityStart = Math.max(0, Math.min(1, Number(v)));
              obj.opacityEnd = obj.opacityStart;
            }
          } else if (k === 'col' || k === 'color') {
            if (/^#[0-9a-fA-F]{6}$/.test(v)) obj.color = v;
          } else if (k === 'col2') {
            if (/^#[0-9a-fA-F]{6}$/.test(v)) obj.colorEnd = v;
          } else if (k === 'em' || k === 'glow') {
            obj.emissiveIntensity = Math.max(0, Math.min(5, Number(v) || 0));
          } else if (k === 'vel') {
            obj.velocity = parseTriple(v);
          } else if (k === 'grav') {
            obj.gravity = Number(v) || 0;
          } else if (k === 'rot') {
            obj.rotDeg = parseTriple(v);
          } else if (k === 'spin') {
            obj.spinDegPerSec = parseTriple(v);
          } else if (k === 'wire') {
            obj.wireframe = v === '1' || v === 'true';
          } else if (k === 'add' || k === 'additive') {
            obj.additive = v === '1' || v === 'true';
          } else if (k === 'count' || k === 'n') {
            obj.count = Math.max(1, Math.min(60, Math.round(Number(v) || 1)));
          } else if (k === 'spd' || k === 'speed') {
            obj.speed = Number(v) || 0;
          } else if (k === 'spread') {
            obj.spreadDeg = Number(v) || 180;
          }
        } else if (!p.includes('=') && i <= 4) {
          obj.anchor = p;
        }
      }

      objects.push(obj);
      continue;
    }

    // Swarm / Projectile Hail line:
    // SWARM <id> <shape> <t0..t1> [from=..] [to=..] [pattern=stream|burst|rain|ring] [count=120] [spd=14] [r=0.045] [spread=10] [grav=1] [hit=both|ricochet|shatter|none] [collide=A|B|AB|ground|none] [col=#..] [em=..] [life=..] [shards=..] [rest=..]
    if (/^swarm\s+/i.test(line)) {
      const parts = line.replace(/^swarm\s+/i, '').trim().split(/\s+/);
      if (parts.length < 3) {
        throw new Error(`Zeile ${lineIdx + 1}: SWARM benötigt ID, Form und Zeitbereich.`);
      }
      const id = parts[0];
      const shape = SWARM_SHAPE_DECODE[parts[1].toLowerCase()] || 'sphere';
      const [tStart, tEnd] = parseTimeRange(parts[2]);

      const swarm: ScriptSwarmCue = {
        id,
        shape,
        tStart,
        tEnd,
        from: '@0,1.3,3.2',
        to: 'A',
        pattern: 'stream',
        count: 100,
        speed: 14,
        radius: 0.045,
        spreadDeg: 10,
        gravity: 0.6,
        hit: 'both',
        collide: 'A',
        color: '#facc15',
        emissiveIntensity: 0.8,
        lifetime: 2.2,
        shardsPerHit: 5,
        restitution: 0.62,
      };

      for (let i = 3; i < parts.length; i++) {
        const p = parts[i];
        if (/^#[0-9a-fA-F]{6}$/.test(p)) {
          swarm.color = p;
        } else if (p.includes('=')) {
          const eqIdx = p.indexOf('=');
          const k = p.slice(0, eqIdx).toLowerCase();
          const v = p.slice(eqIdx + 1);
          if (k === 'from') {
            swarm.from = v;
          } else if (k === 'fromoff') {
            swarm.fromOffset = parseTriple(v.replace(/^@/, ''));
          } else if (k === 'to') {
            swarm.to = v;
          } else if (k === 'tooff') {
            swarm.toOffset = parseTriple(v.replace(/^@/, ''));
          } else if (k === 'pattern' || k === 'pat') {
            const pv = v.toLowerCase();
            if (pv === 'burst' || pv === 'rain' || pv === 'ring' || pv === 'stream') {
              swarm.pattern = pv as SwarmPattern;
            } else if (pv === 'hail') {
              swarm.pattern = 'stream';
            }
          } else if (k === 'count' || k === 'n') {
            swarm.count = Math.max(1, Math.min(600, Math.round(Number(v) || 100)));
          } else if (k === 'spd' || k === 'speed') {
            swarm.speed = Math.max(0.5, Math.min(80, Number(v) || 14));
          } else if (k === 'r' || k === 'rad' || k === 'radius') {
            swarm.radius = Math.max(0.01, Math.min(1.0, Number(v) || 0.045));
          } else if (k === 'spread') {
            swarm.spreadDeg = Math.max(0, Math.min(180, Number(v) || 10));
          } else if (k === 'grav') {
            swarm.gravity = Number(v) || 0;
          } else if (k === 'hit') {
            const hv = v.toLowerCase();
            if (hv === 'ricochet' || hv === 'bounce') swarm.hit = 'ricochet';
            else if (hv === 'shatter' || hv === 'break') swarm.hit = 'shatter';
            else if (hv === 'none') swarm.hit = 'none';
            else swarm.hit = 'both';
          } else if (k === 'collide' || k === 'coltarget') {
            const cv = v.toUpperCase();
            if (cv === 'A' || cv === 'B' || cv === 'AB') swarm.collide = cv as SwarmCollideTarget;
            else if (cv === 'GROUND') swarm.collide = 'ground';
            else if (cv === 'NONE') swarm.collide = 'none';
          } else if (k === 'col' || k === 'color') {
            if (/^#[0-9a-fA-F]{6}$/.test(v)) swarm.color = v;
          } else if (k === 'em' || k === 'glow') {
            swarm.emissiveIntensity = Math.max(0, Math.min(5, Number(v) || 0));
          } else if (k === 'life') {
            swarm.lifetime = Math.max(0.2, Math.min(12, Number(v) || 2.2));
          } else if (k === 'shards') {
            swarm.shardsPerHit = Math.max(1, Math.min(16, Math.round(Number(v) || 5)));
          } else if (k === 'rest') {
            swarm.restitution = Math.max(0.1, Math.min(0.95, Number(v) || 0.62));
          }
        }
      }

      maxTime = Math.max(maxTime, tEnd + Math.min(1.2, swarm.lifetime * 0.4));
      swarms.push(swarm);
    }
  }

  if (
    tracks.length === 0 &&
    particles.length === 0 &&
    objects.length === 0 &&
    swarms.length === 0 &&
    !layout
  ) {
    throw new Error(
      'Kein gültiger VSCacode gefunden (mindestens eine T-, FX-, OBJ-, SWARM-, DIST- oder POS-Zeile erwartet).',
    );
  }

  const finalDuration = Math.max(0.4, Math.min(30, durationSec || maxTime || 2.0), maxTime);
  return {
    name,
    durationSec: Number(finalDuration.toFixed(2)),
    loop,
    ...(smoothing !== undefined ? {smoothing} : {}),
    ...(layout ? {layout} : {}),
    tracks,
    particles,
    ...(objects.length > 0 ? {objects} : {}),
    ...(swarms.length > 0 ? {swarms} : {}),
  };
}

/**
 * Serialize a RigAnimationScript into compact, token-saving VSCacode.
 */
export function serializeToVSCacode(script: RigAnimationScript): string {
  const safeName = (script.name || 'VSCacode').replace(/"/g, "'");
  const lines: string[] = [
    `@VSC 1 "${safeName}" ${fmtNum(script.durationSec, 2)} loop=${script.loop ? 1 : 0}`,
  ];

  if (script.smoothing !== undefined) {
    lines.push(`SMOOTH ${fmtNum(script.smoothing, 2)}`);
  }
  if (script.layout?.dist !== undefined) {
    lines.push(`DIST ${fmtNum(script.layout.dist, 2)}`);
  }
  if (script.layout?.actorA) {
    const a = script.layout.actorA;
    const extras: string[] = [];
    if (a.rotYDeg !== undefined) extras.push(`ry=${fmtNum(a.rotYDeg, 1)}`);
    if (a.face) extras.push(`face=${a.face}`);
    lines.push(`POS A ${fmtTriple(a.pos, 2)}${extras.length ? ' ' + extras.join(' ') : ''}`);
  }
  if (script.layout?.actorB) {
    const b = script.layout.actorB;
    const extras: string[] = [];
    if (b.rotYDeg !== undefined) extras.push(`ry=${fmtNum(b.rotYDeg, 1)}`);
    if (b.face) extras.push(`face=${b.face}`);
    lines.push(`POS B ${fmtTriple(b.pos, 2)}${extras.length ? ' ' + extras.join(' ') : ''}`);
  }

  for (const tr of script.tracks) {
    const easingCode = EASING_ENCODE[tr.easing || 'easeInOut'] || 'io';
    const isDist = tr.target.trim().toLowerCase() === 'dist';
    const kfTokens = tr.keyframes.map((kf) => {
      if (isDist) {
        return `${fmtNum(kf.t, 2)}:${fmtNum(kf.pos?.[0] ?? 1.35, 2)}`;
      }
      let s = `${fmtNum(kf.t, 2)}`;
      if (kf.rot) {
        s += `:${fmtTriple(kf.rot, 1)}`;
      }
      if (
        kf.pos &&
        (Math.abs(kf.pos[0]) > 0.0005 || Math.abs(kf.pos[1]) > 0.0005 || Math.abs(kf.pos[2]) > 0.0005)
      ) {
        s += `@${fmtTriple(kf.pos, 3)}`;
      }
      if (
        kf.scale &&
        (Math.abs(kf.scale[0] - 1) > 0.001 ||
          Math.abs(kf.scale[1] - 1) > 0.001 ||
          Math.abs(kf.scale[2] - 1) > 0.001)
      ) {
        s += `*${fmtTriple(kf.scale, 2)}`;
      }
      return s;
    });
    lines.push(`T ${tr.target} ${easingCode} | ${kfTokens.join(' | ')}`);
  }

  for (const obj of script.objects || []) {
    const shCode = OBJ_SHAPE_ENCODE[obj.shape] || 'sph';
    const extras: string[] = [];
    if (obj.anchor && obj.anchor !== 'world') extras.push(obj.anchor);
    if (obj.offset) extras.push(`@${fmtTriple(obj.offset, 2)}`);
    extras.push(`r=${fmtNum(obj.radius, 2)}`);
    if (obj.count && obj.count > 1) extras.push(`count=${obj.count}`);
    const scExpr = fmtScalePair(obj.scaleStart, obj.scaleEnd);
    if (scExpr) extras.push(scExpr);
    if (obj.opacityStart !== undefined || obj.opacityEnd !== undefined) {
      const o0 = obj.opacityStart ?? 1;
      const o1 = obj.opacityEnd ?? o0;
      extras.push(Math.abs(o0 - o1) > 0.01 ? `op=${fmtNum(o0, 2)}->${fmtNum(o1, 2)}` : `op=${fmtNum(o0, 2)}`);
    }
    extras.push(`col=${obj.color}`);
    if (obj.colorEnd) extras.push(`col2=${obj.colorEnd}`);
    if (obj.emissiveIntensity !== undefined) extras.push(`em=${fmtNum(obj.emissiveIntensity, 2)}`);
    if (obj.speed !== undefined) extras.push(`spd=${fmtNum(obj.speed, 2)}`);
    if (obj.spreadDeg !== undefined) extras.push(`spread=${fmtNum(obj.spreadDeg, 0)}`);
    if (obj.velocity) extras.push(`vel=${fmtTriple(obj.velocity, 2)}`);
    if (obj.gravity) extras.push(`grav=${fmtNum(obj.gravity, 2)}`);
    if (obj.rotDeg) extras.push(`rot=${fmtTriple(obj.rotDeg, 0)}`);
    if (obj.spinDegPerSec) extras.push(`spin=${fmtTriple(obj.spinDegPerSec, 0)}`);
    if (obj.wireframe) extras.push('wire=1');
    if (obj.additive) extras.push('add=1');

    lines.push(`OBJ ${obj.id} ${shCode} ${fmtNum(obj.tStart, 2)}..${fmtNum(obj.tEnd, 2)} ${extras.join(' ')}`);
  }

  for (const sw of script.swarms || []) {
    const shCode = SWARM_SHAPE_ENCODE[sw.shape] || 'sph';
    const extras = [
      `from=${sw.from}`,
      ...(sw.fromOffset ? [`fromOff=${fmtTriple(sw.fromOffset, 2)}`] : []),
      `to=${sw.to}`,
      ...(sw.toOffset ? [`toOff=${fmtTriple(sw.toOffset, 2)}`] : []),
      `pattern=${sw.pattern}`,
      `count=${sw.count}`,
      `spd=${fmtNum(sw.speed, 1)}`,
      `r=${fmtNum(sw.radius, 3)}`,
      `spread=${fmtNum(sw.spreadDeg, 1)}`,
      `grav=${fmtNum(sw.gravity, 2)}`,
      `hit=${sw.hit}`,
      `collide=${sw.collide}`,
      `col=${sw.color}`,
      ...(sw.emissiveIntensity !== undefined ? [`em=${fmtNum(sw.emissiveIntensity, 2)}`] : []),
      `life=${fmtNum(sw.lifetime, 2)}`,
      `shards=${sw.shardsPerHit}`,
    ];
    lines.push(`SWARM ${sw.id} ${shCode} ${fmtNum(sw.tStart, 2)}..${fmtNum(sw.tEnd, 2)} ${extras.join(' ')}`);
  }

  for (const fx of script.particles) {
    const presetCode = PRESET_ENCODE[fx.preset] || 'sp';
    const extras: string[] = [];
    if (fx.speed !== undefined) extras.push(`spd=${fmtNum(fx.speed, 2)}`);
    if (fx.size !== undefined) extras.push(`sz=${fmtNum(fx.size, 2)}`);
    if (fx.gravity !== undefined) extras.push(`grav=${fmtNum(fx.gravity, 2)}`);
    if (fx.lifetime !== undefined) extras.push(`life=${fmtNum(fx.lifetime, 2)}`);
    lines.push(
      `FX ${fmtNum(fx.t, 2)} ${fx.target} ${presetCode} ${fx.count} ${fx.color}${
        extras.length > 0 ? ' ' + extras.join(' ') : ''
      }`,
    );
  }

  return lines.join('\n');
}

/**
 * Auto-detect VSCacode vs JSON and return normalized RigAnimationScript.
 */
export function parseAnyAnimationScript(rawInput: string): {
  script: RigAnimationScript;
  format: 'vscacode' | 'json';
} {
  const cleaned = stripCodeFences(rawInput);
  if (cleaned.startsWith('{')) {
    const parsed = JSON.parse(cleaned) as RigAnimationScript;
    if (!parsed || !Array.isArray(parsed.tracks) || typeof parsed.durationSec !== 'number') {
      throw new Error('JSON benötigt "durationSec" und "tracks".');
    }
    return {
      format: 'json',
      script: {
        name: parsed.name || 'Custom Script',
        durationSec: Math.max(0.4, Math.min(30, parsed.durationSec)),
        loop: Boolean(parsed.loop),
        ...(typeof parsed.smoothing === 'number'
          ? {smoothing: Math.max(0, Math.min(1, parsed.smoothing))}
          : {}),
        ...(parsed.layout ? {layout: parsed.layout} : {}),
        tracks: parsed.tracks,
        particles: Array.isArray(parsed.particles) ? parsed.particles : [],
        ...(Array.isArray(parsed.objects) ? {objects: parsed.objects} : {}),
        ...(Array.isArray(parsed.swarms) ? {swarms: parsed.swarms} : {}),
      },
    };
  }
  return {
    format: 'vscacode',
    script: parseVSCacode(cleaned),
  };
}

/**
 * Built-in Anime Clash Duo Demo in VSCacode for immediate Model A vs Model B testing.
 */
export const ANIME_CLASH_DUO_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "Anime Clash (A vs B)" 3.0 loop=1
SMOOTH 0.88
# Exakte Nahkampf-Distanzen: Faust-Treffer ~0.74m | Unterarm-Block ~0.98m | B-Konter ~0.74m
T DIST sm | 0:1.35 | 0.3:1.42 | 0.62:0.74 | 1.05:0.98 | 1.55:0.74 | 2.25:1.35 | 3.0:1.35

# Model A (links) greift mit rechter Gerade zum Kinn an, blockt und kassiert Konter
T A.huefte sm | 0:4,0,0@0,-0.04,0 | 0.3:6,8,0@0,-0.07,0 | 0.62:8,0,0@0,-0.02,0 | 1.05:4,0,0@0,-0.05,0 | 1.55:0,0,0@0,-0.04,0 | 1.74:-12,6,0@0,-0.03,0 | 2.25:4,0,0@0,-0.05,0 | 3.0:4,0,0@0,-0.04,0
T A.wirbelsaeule sm | 0:4,0,0 | 0.62:6,0,0 | 1.05:4,0,0 | 1.55:0,0,0 | 1.74:-12,0,0 | 3.0:4,0,0
T A.brustkorb sm | 0:4,8,0 | 0.3:8,-22,0 | 0.62:6,14,0 | 1.05:4,8,0 | 1.55:0,-8,0 | 1.74:-14,-16,0 | 2.25:6,0,0 | 3.0:4,8,0
T A.kopf sm | 0:-4,-8,0 | 0.62:-8,-14,0 | 1.55:2,8,0 | 1.74:18,14,0 | 3.0:-4,-8,0
T A.rechter_oberarm sm | 0:-42,0,-14 | 0.3:35,0,-24 | 0.62:-120,0,10 | 1.05:-74,0,-10 | 1.55:-35,0,-35 | 3.0:-42,0,-14
T A.rechter_unterarm sm | 0:-82,0,0 | 0.3:-102,0,0 | 0.62:-6,0,0 | 1.05:-82,0,0 | 3.0:-82,0,0
T A.linker_oberarm sm | 0:-52,8,16 | 0.62:25,0,28 | 1.05:-76,-6,-10 | 1.55:-72,-8,-10 | 3.0:-52,8,16
T A.linker_unterarm sm | 0:-86,0,0 | 1.05:-84,0,0 | 1.55:-82,0,0 | 3.0:-86,0,0
T A.linker_oberschenkel sm | 0:-20,0,0 | 0.62:-32,0,0 | 1.55:16,0,0 | 3.0:-20,0,0
T A.rechter_oberschenkel sm | 0:20,0,0 | 0.62:28,0,0 | 1.55:-18,0,0 | 3.0:20,0,0

# Model B (rechts) pariert eng, kontert mit linker Gerade auf A's Kopf und drückt A weg
T B.huefte sm | 0:4,0,0@0,-0.04,0 | 0.62:0,0,0@0,-0.05,0 | 0.80:-10,0,0@0,-0.05,0 | 1.05:6,0,0@0,-0.04,0 | 1.55:8,0,0@0,-0.01,0 | 2.25:4,0,0@0,-0.05,0 | 3.0:4,0,0@0,-0.04,0
T B.wirbelsaeule sm | 0:4,0,0 | 0.62:0,0,0 | 0.80:-10,0,0 | 1.05:6,0,0 | 1.55:6,0,0 | 3.0:4,0,0
T B.brustkorb sm | 0:4,-8,0 | 0.62:0,-8,0 | 0.80:-12,-14,0 | 1.05:6,12,0 | 1.55:6,-14,0 | 2.25:4,0,0 | 3.0:4,-8,0
T B.kopf sm | 0:-4,8,0 | 0.62:2,8,0 | 0.80:-14,18,0 | 1.55:-8,14,0 | 3.0:-4,8,0
T B.linker_oberarm sm | 0:-52,-8,16 | 0.62:-74,-4,-10 | 1.05:-62,0,18 | 1.55:-120,0,-10 | 2.25:-52,0,16 | 3.0:-52,-8,16
T B.linker_unterarm sm | 0:-86,0,0 | 0.62:-82,0,0 | 1.05:-94,0,0 | 1.55:-6,0,0 | 3.0:-86,0,0
T B.rechter_oberarm sm | 0:-42,0,-14 | 0.62:-35,0,-25 | 1.05:-76,0,10 | 1.55:26,0,-28 | 3.0:-42,0,-14
T B.rechter_unterarm sm | 0:-82,0,0 | 1.05:-84,0,0 | 3.0:-82,0,0

FX 0.62 A.rechte_hand sp 60 #ffffff spd=4.0 sz=0.14 life=0.65
FX 1.55 B.linke_hand sp 65 #ffffff spd=4.2 sz=0.15 life=0.7
OBJ clash_ring tor 1.54..2.05 B.linke_hand r=0.14 rot=0,90,0 sc=0.3->2.2 op=0.8->0 col=#ffffff em=1.6 add=1`);

/**
 * 20-Second Choreographed Two-Character Anime Test Fight in VSCacode.
 * Geometrically verified so every punch, parry, kick, spinning backfist, and hand clash physically connects in 3D space.
 */
export const ANIME_20S_FIGHT_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "20s Anime Test-Kampf (A vs B)" 20.0 loop=1
SMOOTH 0.88

# === DYNAMISCHE KAMPF-DISTANZ (Zentrum-zu-Zentrum in Metern) ===
# Guard: 1.35m | Direkter Treffer: 0.72–0.78m | Block-Parade: 1.00–1.04m | Kick: 0.78–0.88m | Faust-Clash: 1.40–1.44m | Knockback: 1.60–1.72m
T DIST sm | 0:1.35 | 1.1:1.25 | 1.65:0.78 | 2.25:0.74 | 2.75:0.96 | 3.65:0.74 | 4.35:0.78 | 5.05:1.65 | 5.75:1.02 | 6.25:0.74 | 6.75:0.78 | 7.20:1.42 | 8.05:1.72 | 9.50:1.55 | 10.35:0.86 | 11.15:1.28 | 11.95:0.78 | 12.50:0.74 | 13.20:0.76 | 13.95:0.72 | 14.70:1.58 | 15.95:1.42 | 16.90:1.65 | 18.20:1.38 | 20.0:1.35

# === ARENA-DRIFT / SPIN (A Root) ===
# A dreht sich bei 13.20s um 270° (seitlich zu B), sodass linker Arm als echte Spinning-Backfist einschlägt, und beendet 360° bei 13.55s
T A.root sm | 0:0,0,0 | 12.80:0,0,0 | 13.00:0,160,0 | 13.20:0,270,0 | 13.55:0,360,0 | 20.0:0,360,0

# === MODELL A (Links, Silber/Weiß — schaut nach +X) ===
# Treffer-Timing: Verteidiger steht beim Impact aufrecht und schnellt 0.16–0.20s DANACH zurück (physikalisch exakter Treffer!)
T A.huefte sm | 0:4,0,0@0,-0.04,0 | 1.1:6,-6,0@0,-0.07,0 | 1.65:6,0,0@0,-0.04,0 | 2.25:8,0,0@0,-0.03,0 | 2.75:6,0,0@0,-0.06,0 | 3.65:-6,0,0@0,-0.02,0 | 4.35:-4,0,0@0,-0.04,0 | 4.55:-18,0,0@0,-0.06,0 | 5.05:-10,0,0@0,-0.10,0 | 5.75:6,0,0@0,-0.04,0 | 6.25:6,0,0@0,-0.03,0 | 6.75:-2,0,0@0,-0.05,0 | 6.90:-12,0,0@0,-0.05,0 | 7.20:8,0,0@0,-0.02,0 | 8.05:-16,0,0@0,-0.12,0 | 9.50:14,0,0@0,-0.18,0 | 10.35:-8,0,0@0,-0.09,0 | 11.15:6,0,0@0,-0.05,0 | 11.95:6,0,0@0,-0.03,0 | 12.50:8,0,0@0,-0.03,0 | 13.20:0,0,0@0,-0.02,0 | 13.95:-14,0,0@0,0.16,0 | 14.70:8,0,0@0,-0.07,0 | 15.20:14,0,0@0,-0.16,0 | 15.95:8,0,0@0,-0.02,0 | 16.90:-18,0,0@0,-0.14,0 | 18.20:4,0,0@0,-0.06,0 | 20.0:4,0,0@0,-0.04,0
T A.wirbelsaeule sm | 0:4,0,0 | 1.65:6,-4,0 | 2.25:6,4,0 | 3.65:-8,0,0 | 4.35:-4,4,0 | 4.55:-18,8,0 | 5.75:6,0,0 | 6.25:6,-4,0 | 6.75:-2,-4,0 | 6.90:-14,-8,0 | 7.20:6,4,0 | 8.05:-14,0,0 | 9.50:16,0,0 | 10.35:-8,0,0 | 11.95:6,-4,0 | 12.50:6,4,0 | 13.20:0,0,0 | 13.95:-12,8,0 | 15.20:18,-8,0 | 15.95:6,4,0 | 16.90:-16,0,0 | 20.0:4,0,0
T A.brustkorb sm | 0:4,10,0 | 1.1:6,14,0 | 1.65:6,-16,0 | 1.95:8,-22,0 | 2.25:6,14,0 | 2.75:6,10,0 | 3.65:-10,-10,0 | 4.35:-4,8,0 | 4.55:-18,16,0 | 5.05:-10,8,0 | 5.75:6,0,0 | 6.25:6,-14,0 | 6.75:-2,-8,0 | 6.90:-16,-16,0 | 7.20:6,12,0 | 8.05:-16,0,0 | 9.50:18,12,0 | 10.35:-8,0,0 | 11.15:6,10,0 | 11.95:6,-16,0 | 12.50:6,14,0 | 13.20:0,0,0 | 13.95:-10,14,0 | 15.20:16,-22,0 | 15.95:6,12,0 | 16.90:-16,0,0 | 18.20:6,8,0 | 20.0:4,10,0
T A.kopf sm | 0:-4,-10,0 | 1.65:-6,16,0 | 2.25:-8,-14,0 | 3.65:-16,12,0 | 4.35:6,-8,0 | 4.55:18,-14,0 | 5.75:-6,0,0 | 6.25:-8,14,0 | 6.75:6,-10,0 | 6.90:18,-18,0 | 7.20:-8,-12,0 | 8.05:18,0,0 | 9.50:-16,-10,0 | 10.35:10,0,0 | 11.95:-6,16,0 | 12.50:-8,-14,0 | 13.20:-4,-68,0 | 15.20:-12,20,0 | 15.95:-8,-12,0 | 16.90:20,0,0 | 20.0:-4,-10,0

# A Arme
T A.linker_oberarm sm | 0:-56,8,16 | 1.1:-64,10,20 | 1.65:-98,0,-10 | 2.25:20,0,28 | 2.75:-68,-6,-10 | 3.65:16,0,34 | 4.35:22,0,38 | 5.75:-80,-6,-10 | 6.25:-120,0,-10 | 6.75:-72,-6,-10 | 7.20:24,0,32 | 9.50:-45,0,28 | 10.35:-84,-8,-12 | 11.95:-98,0,-10 | 12.50:22,0,28 | 13.20:0,8,100 | 13.95:18,0,38 | 15.20:-52,0,24 | 15.95:24,0,32 | 18.20:-56,8,16 | 20.0:-56,8,16
T A.linker_unterarm sm | 0:-86,0,0 | 1.1:-94,0,0 | 1.65:-6,0,0 | 2.75:-86,0,0 | 4.35:-48,0,0 | 5.75:-78,0,0 | 6.25:-6,0,0 | 6.75:-82,0,0 | 9.50:-88,0,0 | 10.35:-80,0,0 | 11.95:-6,0,0 | 13.20:-6,0,0 | 15.95:-52,0,0 | 20.0:-86,0,0

T A.rechter_oberarm sm | 0:-44,0,-14 | 1.1:-52,0,-18 | 1.65:28,0,-26 | 1.95:42,0,-24 | 2.25:-120,0,10 | 2.75:-76,-6,12 | 3.65:22,0,-36 | 4.35:26,0,-40 | 5.75:-80,6,10 | 6.25:26,0,-26 | 7.20:-98,0,8 | 8.05:24,0,-38 | 9.50:32,0,-28 | 10.35:-84,8,14 | 11.95:26,0,-26 | 12.50:-120,0,10 | 13.20:22,0,-32 | 13.95:24,0,-42 | 15.20:42,0,-24 | 15.95:-98,0,8 | 16.90:24,0,-36 | 20.0:-44,0,-14
T A.rechter_unterarm sm | 0:-82,0,0 | 1.95:-106,0,0 | 2.25:-6,0,0 | 2.75:-88,0,0 | 4.35:-46,0,0 | 5.75:-78,0,0 | 7.20:-6,0,0 | 9.50:-96,0,0 | 10.35:-80,0,0 | 12.50:-6,0,0 | 15.20:-108,0,0 | 15.95:-6,0,0 | 20.0:-82,0,0

# A Beine (mit echtem High-Kick zum Kopf bei 13.95s)
T A.linker_oberschenkel sm | 0:-20,0,0 | 1.65:-32,0,0 | 2.25:-36,0,0 | 3.65:16,0,0 | 4.35:22,0,0 | 5.75:-28,0,0 | 7.20:-36,0,0 | 9.50:-44,0,0 | 10.35:-32,0,0 | 12.50:-36,0,0 | 13.95:22,0,0 | 15.20:-46,0,0 | 15.95:-42,0,0 | 20.0:-20,0,0
T A.linkes_knie sm | 0:28,0,0 | 2.25:34,0,0 | 5.75:32,0,0 | 9.50:66,0,0 | 10.35:44,0,0 | 15.20:68,0,0 | 15.95:38,0,0 | 20.0:28,0,0
T A.rechter_oberschenkel sm | 0:20,0,0 | 2.25:30,0,0 | 4.35:-18,0,0 | 7.20:32,0,0 | 9.50:32,0,0 | 12.50:30,0,0 | 13.95:-104,0,8 | 15.95:38,0,0 | 20.0:20,0,0
T A.rechtes_knie sm | 0:24,0,0 | 9.50:44,0,0 | 13.95:6,0,0 | 15.95:28,0,0 | 20.0:24,0,0

# === MODELL B (Rechts, Obsidian/Weiß — schaut nach -X) ===
T B.huefte sm | 0:4,0,0@0,-0.04,0 | 1.1:6,6,0@0,-0.07,0 | 1.65:-2,0,0@0,-0.05,0 | 2.25:-2,0,0@0,-0.04,0 | 2.44:-14,0,0@0,-0.05,0 | 3.05:14,0,0@0,-0.20,0 | 3.65:8,0,0@0,-0.02,0 | 4.35:-14,0,0@0,-0.02,0 | 5.05:8,0,0@0,-0.07,0 | 5.75:6,0,0@0,-0.04,0 | 6.25:-2,0,0@0,-0.05,0 | 6.42:-14,0,0@0,-0.06,0 | 6.75:8,0,0@0,-0.03,0 | 7.20:8,0,0@0,-0.02,0 | 8.05:-16,0,0@0,-0.12,0 | 9.50:14,0,0@0,-0.18,0 | 10.35:6,0,0@0,0.40,0 | 11.15:6,0,0@0,-0.05,0 | 11.95:-2,0,0@0,-0.05,0 | 12.50:-2,0,0@0,-0.04,0 | 12.68:-12,0,0@0,-0.05,0 | 13.20:-2,0,0@0,-0.04,0 | 13.38:-14,0,0@0,-0.05,0 | 13.95:-4,0,0@0,-0.05,0 | 14.15:-18,0,0@0,-0.07,0 | 14.70:10,0,0@0,-0.09,0 | 15.20:14,0,0@0,-0.16,0 | 15.95:8,0,0@0,-0.02,0 | 16.90:-18,0,0@0,-0.14,0 | 18.20:4,0,0@0,-0.06,0 | 20.0:4,0,0@0,-0.04,0
T B.wirbelsaeule sm | 0:4,0,0 | 1.65:-2,0,0 | 2.25:-2,-4,0 | 2.44:-14,-8,0 | 3.05:18,0,0 | 3.65:6,-4,0 | 4.35:-14,6,0 | 5.75:6,0,0 | 6.25:-2,4,0 | 6.42:-14,10,0 | 6.75:6,6,0 | 7.20:6,4,0 | 8.05:-14,0,0 | 9.50:16,0,0 | 10.35:10,0,0 | 12.50:-2,-4,0 | 12.68:-14,-8,0 | 13.20:-2,-4,0 | 13.38:-14,-10,0 | 13.95:-4,0,0 | 14.15:-18,0,0 | 15.20:18,-8,0 | 15.95:6,4,0 | 16.90:-16,0,0 | 20.0:4,0,0
T B.brustkorb sm | 0:4,-10,0 | 1.1:6,-14,0 | 1.65:-2,8,0 | 2.25:-2,-8,0 | 2.44:-16,-16,0 | 3.05:20,16,0 | 3.65:6,-16,0 | 4.35:-14,14,0 | 5.75:6,0,0 | 6.25:-2,8,0 | 6.42:-16,18,0 | 6.75:6,16,0 | 7.20:6,12,0 | 8.05:-16,0,0 | 9.50:18,-12,0 | 10.35:10,8,0 | 11.95:-2,-8,0 | 12.50:-2,8,0 | 12.68:-14,16,0 | 13.20:-2,-10,0 | 13.38:-16,-18,0 | 13.95:-4,6,0 | 14.15:-18,14,0 | 15.20:16,-22,0 | 15.95:6,12,0 | 16.90:-16,0,0 | 18.20:6,-8,0 | 20.0:4,-10,0
T B.kopf sm | 0:-4,10,0 | 1.65:-6,-8,0 | 2.25:0,-8,0 | 2.44:-18,-18,0 | 3.05:14,-16,0 | 3.65:-8,16,0 | 4.35:-12,-14,0 | 5.75:-6,0,0 | 6.25:2,-8,0 | 6.42:18,-18,0 | 6.75:-8,-16,0 | 7.20:-8,-12,0 | 8.05:18,0,0 | 10.35:-12,0,0 | 12.50:0,-8,0 | 12.68:-16,-18,0 | 13.20:2,10,0 | 13.38:18,18,0 | 13.95:4,0,0 | 14.15:22,0,0 | 15.95:-8,-12,0 | 16.90:20,0,0 | 20.0:-4,10,0

# B Arme
T B.linker_oberarm sm | 0:-56,8,16 | 1.65:-55,0,24 | 2.25:22,0,34 | 3.05:32,0,28 | 3.65:-104,0,-10 | 4.35:20,0,38 | 5.75:-80,-6,-10 | 6.25:22,0,34 | 6.75:26,0,30 | 7.20:24,0,32 | 9.50:-45,0,28 | 10.35:-68,0,26 | 11.95:-74,-6,-10 | 13.20:26,0,38 | 15.20:-52,0,24 | 15.95:24,0,32 | 20.0:-56,8,16
T B.linker_unterarm sm | 0:-86,0,0 | 3.05:-108,0,0 | 3.65:-6,0,0 | 5.75:-78,0,0 | 10.35:-92,0,0 | 11.95:-84,0,0 | 15.95:-52,0,0 | 20.0:-86,0,0

T B.rechter_oberarm sm | 0:-44,0,-14 | 1.65:-74,0,12 | 2.25:20,0,-34 | 3.65:26,0,-28 | 4.35:24,0,-40 | 5.75:-80,6,10 | 6.25:-74,0,12 | 6.75:-98,0,10 | 7.20:-98,0,8 | 8.05:24,0,-38 | 9.50:32,0,-28 | 10.35:-58,0,-28 | 12.50:-74,0,12 | 13.95:22,0,-40 | 15.20:42,0,-24 | 15.95:-98,0,8 | 16.90:24,0,-36 | 20.0:-44,0,-14
T B.rechter_unterarm sm | 0:-82,0,0 | 1.65:-84,0,0 | 4.35:-48,0,0 | 5.75:-78,0,0 | 6.25:-84,0,0 | 6.75:-6,0,0 | 7.20:-6,0,0 | 9.50:-96,0,0 | 12.50:-84,0,0 | 15.20:-108,0,0 | 15.95:-6,0,0 | 20.0:-82,0,0

# B Beine (mit Front-Kick 4.35s und Sprung-Kick 10.35s)
T B.rechter_oberschenkel sm | 0:20,0,0 | 3.05:-42,0,0 | 4.35:-102,0,8 | 5.75:26,0,0 | 7.20:32,0,0 | 9.50:-44,0,0 | 10.35:28,0,0 | 12.50:26,0,0 | 15.20:-46,0,0 | 15.95:38,0,0 | 20.0:20,0,0
T B.rechtes_knie sm | 0:24,0,0 | 3.05:68,0,0 | 4.35:6,0,0 | 9.50:66,0,0 | 15.20:68,0,0 | 15.95:28,0,0 | 20.0:24,0,0
T B.linker_oberschenkel sm | 0:-20,0,0 | 3.05:24,0,0 | 4.35:22,0,0 | 5.75:-28,0,0 | 7.20:-36,0,0 | 9.50:28,0,0 | 10.35:-94,0,-8 | 13.95:26,0,0 | 15.95:-42,0,0 | 20.0:-20,0,0
T B.linkes_knie sm | 0:28,0,0 | 10.35:18,0,0 | 20.0:28,0,0

# === EXAKTE TREFFER-VFX & SCHOCKWELLEN (synchron zu den Kontakten!) ===
FX 1.65 A.linke_hand sp 45 #ffffff spd=3.4 sz=0.13 life=0.55
FX 2.25 A.rechte_hand sp 75 #ffffff spd=4.4 sz=0.15 life=0.65
OBJ hit_225 sph 2.24..2.62 A.rechte_hand r=0.18 sc=0.3->2.2 op=0.85->0 col=#ffffff col2=#fde047 em=2.0 add=1
FX 3.65 B.linke_hand sp 75 #ffffff spd=4.4 sz=0.15 life=0.65
FX 4.35 B.rechter_fuss sp 80 #ffffff spd=4.8 sz=0.16 life=0.70
FX 5.05 A.linker_fuss sm 22 #d4d4d8 spd=1.6 sz=0.22 life=0.75
FX 5.75 A.rechte_hand sp 65 #ffffff spd=4.2 sz=0.15 life=0.60
FX 6.25 A.linke_hand sp 55 #ffffff spd=3.8 sz=0.14 life=0.60
FX 6.75 B.rechte_hand sp 55 #ffffff spd=3.8 sz=0.14 life=0.60
FX 7.20 world sp 110 #ffffff spd=5.2 sz=0.17 life=0.85
OBJ clash_720 sph 7.19..7.68 world @0,1.32,0 r=0.24 sc=0.25->2.9 op=0.95->0 col=#ffffff col2=#fb923c em=2.2 add=1
OBJ ring_720 tor 7.20..7.78 world @0,0.08,0 r=0.32 rot=90,0,0 sc=0.4->3.6 op=0.8->0 col=#e4e4e7 em=1.6 add=1
FX 8.05 A.linker_fuss sm 20 #d4d4d8 spd=1.5 sz=0.22 life=0.75
FX 8.05 B.rechter_fuss sm 20 #d4d4d8 spd=1.5 sz=0.22 life=0.75
FX 9.20 A.rechte_hand au 28 #e4e4e7 spd=1.9 sz=0.17 life=0.85
FX 9.20 B.rechter_fuss au 28 #fca5a5 spd=1.9 sz=0.17 life=0.85
FX 10.35 B.linker_fuss sp 90 #ffffff spd=5.0 sz=0.16 life=0.75
FX 10.38 A.linker_fuss sm 24 #d4d4d8 spd=1.7 sz=0.24 life=0.80
FX 11.95 A.linke_hand sp 45 #ffffff spd=3.5 sz=0.13 life=0.55
FX 12.50 A.rechte_hand sp 65 #ffffff spd=4.2 sz=0.15 life=0.65
FX 13.20 A.linke_hand sp 85 #ffffff spd=4.8 sz=0.16 life=0.70
FX 13.95 A.rechter_fuss sp 90 #ffffff spd=5.0 sz=0.16 life=0.75
FX 14.70 B.rechter_fuss sm 24 #d4d4d8 spd=1.6 sz=0.24 life=0.80
OBJ charge_a sph 15.10..15.96 A.rechte_hand r=0.14 sc=0.6->1.45 op=0.75->0.95 col=#ffffff col2=#38bdf8 em=2.1 add=1
OBJ charge_b sph 15.10..15.96 B.rechte_hand r=0.14 sc=0.6->1.45 op=0.75->0.95 col=#fde047 col2=#ef4444 em=2.1 add=1
FX 15.95 world sp 130 #ffffff spd=5.8 sz=0.18 life=0.95
OBJ fin_core sph 15.95..16.65 world @0,1.32,0 r=0.30 sc=0.25->3.3 op=1->0 col=#ffffff col2=#f97316 em=2.6 add=1
OBJ fin_cluster sph 15.96..16.95 world @0,1.32,0 r=0.18 count=20 spd=2.8 spread=165 sc=0.3->1.6 op=0.9->0 col=#fb923c col2=#ef4444 em=1.8 grav=1.6
OBJ fin_ring tor 15.96..16.85 world @0,0.08,0 r=0.38 rot=90,0,0 sc=0.4->4.6 op=0.85->0 col=#fde047 em=1.9 add=1
SWARM fin_shards ico 15.97..16.05 from=@0,1.32,0 to=outward pattern=burst count=48 spd=7.2 r=0.05 spread=180 grav=9.5 hit=shatter collide=ground col=#fb923c em=1.5 life=1.6 shards=3
FX 16.90 A.linker_fuss sm 22 #d4d4d8 spd=1.5 sz=0.24 life=0.85
FX 16.90 B.rechter_fuss sm 22 #d4d4d8 spd=1.5 sz=0.24 life=0.85`);

/**
 * Unflinching Model A under a dense 240-projectile hailstorm that ricochets & shatters.
 */
export const BULLET_HAIL_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "Kugelhagel vs Modell A (Unerschütterlich)" 4.8 loop=1
POS A 0,0,0 ry=0
# Modell A steht absolut regungslos — kein einziges Zucken im Kugelhagel
T A.huefte l | 0:0,0,0 | 4.8:0,0,0
T A.linker_oberarm l | 0:0,0,8 | 4.8:0,0,8
T A.rechter_oberarm l | 0:0,0,-8 | 4.8:0,0,-8

# 220 Hochgeschwindigkeits-Kugeln + 45 schwere Metall-Sphären prallen ab & zerschellen an Modell A
SWARM hail_main bul 0.20..3.60 from=@0.25,1.25,3.5 to=A pattern=stream count=220 spd=15.5 r=0.042 spread=11 grav=0.8 hit=both collide=A col=#facc15 em=1.25 life=2.1 shards=6
SWARM hail_heavy sph 0.80..3.20 from=@-0.4,1.45,3.7 to=A pattern=stream count=45 spd=12.5 r=0.075 spread=13 grav=1.8 hit=both collide=A col=#fb923c em=1.4 life=2.2 shards=8

# Kurzes Aufleuchten einer Abwehr-Schockwelle um A beim Höhepunkt
OBJ shield_pulse sph 1.80..2.45 A.brustkorb r=0.32 sc=0.8->2.4 op=0.42->0 col=#e4e4e7 em=1.2 add=1
OBJ shock_floor tor 1.80..2.50 world @0,0.06,0 r=0.45 rot=90,0,0 sc=0.5->3.8 op=0.75->0 col=#ffffff em=1.5 add=1
FX 0.22 world sm 14 #d4d4d8 spd=1.2 sz=0.2 life=0.8`);

/**
 * Close-combat Duo Sphere Explosion showcase demonstrating tight DIST positioning & layered temporary spheres.
 */
export const SPHERE_EXPLOSION_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "Sphären-Explosion (Nahkampf)" 3.4 loop=1
SMOOTH 0.88
# Enge Kampfdistanz (1.25m, bei Impact auf 0.76m für direkten Faustkontakt verkürzt!)
T DIST sm | 0:1.25 | 0.68:0.76 | 1.35:1.55 | 2.6:1.25 | 3.4:1.25

T A.brustkorb sm | 0:4,10,0 | 0.35:10,-22,0 | 0.68:10,16,0 | 1.35:-14,-16,0 | 2.6:4,10,0 | 3.4:4,10,0
T A.rechter_oberarm sm | 0:-42,0,-14 | 0.35:40,0,-24 | 0.68:-104,0,10 | 1.4:-30,0,-32 | 3.4:-42,0,-14
T A.rechter_unterarm sm | 0:-78,0,0 | 0.35:-105,0,0 | 0.68:-6,0,0 | 3.4:-78,0,0

T B.brustkorb sm | 0:4,-10,0 | 0.68:-2,-8,0 | 0.92:-22,22,0 | 1.6:-14,0,0 | 3.4:4,-10,0
T B.linker_oberarm sm | 0:-48,0,18 | 0.68:-74,0,-10 | 1.2:22,0,42 | 3.4:-48,0,18
T B.linker_unterarm sm | 0:-82,0,0 | 0.68:-82,0,0 | 3.4:-82,0,0

# Mehrschichtige Sphären-Explosion (weißer Kern + orange/rote Explosions-Cluster + Druckwellen-Ring)
OBJ exp_core sph 0.68..1.45 world @0,1.38,0 r=0.28 sc=0.25->3.1 op=1->0 col=#ffffff col2=#f97316 em=2.6 add=1
OBJ exp_cluster sph 0.70..1.85 world @0,1.38,0 r=0.22 count=24 spd=2.6 spread=165 sc=0.3->1.8 op=0.95->0 col=#fb923c col2=#ef4444 em=1.8 grav=1.5
OBJ exp_ring tor 0.70..1.65 world @0,0.08,0 r=0.38 rot=90,0,0 sc=0.4->4.8 op=0.88->0 col=#fde047 em=1.9 add=1
SWARM exp_shards ico 0.72..0.80 from=@0,1.38,0 to=outward pattern=burst count=60 spd=7.5 r=0.055 spread=180 grav=9.5 hit=shatter collide=ground col=#fb923c em=1.5 life=1.8 shards=4

FX 0.69 world sp 90 #ffffff spd=5.0 sz=0.16 life=0.85
FX 0.75 world sm 35 #a1a1aa spd=2.0 sz=0.28 life=1.1`);

/**
 * Build the compact Web-Gemini System Context Block explaining VS Command Center,
 * Model A & Model B coordinate conventions, exact contact distances, temporary objects, swarms, and VSCacode.
 */
export function buildWebGeminiContextBlock(opts: {
  modelALabel: string;
  mappingsA: RigBoneMapping[];
  hasModelB: boolean;
  modelBLabel?: string;
  mappingsB?: RigBoneMapping[];
}): string {
  const formatGlossary = (prefix: string, list: RigBoneMapping[]) =>
    list
      .slice(0, 60)
      .map((m) => `${prefix}.${m.semanticName} | ${m.description || m.rawName}`)
      .join('\n');

  const lines: string[] = [
    '=== VS COMMAND CENTER · 3D ANIMATION SYSTEM (VSCacode v2.1) ===',
    'Du bist mein 3D-Anime-, Kampf- & VFX-Director. Erzeuge kompakte, direkt ausführbare Animationen im tokensparenden Format "VSCacode".',
    '',
    '1) EXAKTE FIGUREN-GEOMETRIE, KONTAKT-DISTANZEN & ZIELEN (DAMIT SCHLÄGE WIRKLICH TREFFEN!):',
    '- Körpermaße: Höhe 1.80m | Schulter-Höhe 1.45m | Brustkorb-Front z=+0.11m (y≈1.38m) | Kopf-Zentrum y≈1.70m | Schulter-Offset x=±0.23m | Armlänge 0.61m | Beinlänge 0.92m.',
    '- EXAKTE ZENTRUM-ZU-ZENTRUM DISTANZEN (DIST) FÜR REALEN KONTAKT:',
    '  * NICHT unter 0.68m gehen (sonst clippen die Körper ineinander)!',
    '  * Direkter Faust-Treffer (Brust/Kopf): DIST 0.72 – 0.80m (Arm 0.61m + leichte Vorbeuge trifft Gegnertorso bei +0.11m exakt)!',
    '  * Block / Parade (Unterarm quer): DIST 0.96 – 1.04m.',
    '  * Faust-gegen-Faust Clash (beide Arme gestreckt): DIST 1.38 – 1.44m (beide Fäuste treffen sich exakt bei x=0)!',
    '  * Tritt-Treffer (Front-/High-Kick): DIST 0.78 – 0.90m (High-Kick zum Kopf: huefte rx=-18°, oberschenkel rx=-104°, knie rx=+6°).',
    '  * Kampf-Grundstellung (Guard): DIST 1.25 – 1.40m | Knockback: DIST 1.55 – 2.20m | Kugelhagel: DIST 2.60 – 3.80m.',
    '- PRÄZISES ZIELEN AUF DIE MITTE (z=0) & TREFFERHÖHE (SEHR WICHTIG!):',
    '  * Vorbeuge-Summe (huefte+wirbelsaeule+brustkorb rx) moderat halten (~+10..+18°, NICHT +45°, sonst schlägt die Faust in den Boden!).',
    '  * Trefferhöhe: Brust-Treffer -> oberarm rx=-94..-102° | Kopf-Treffer -> oberarm rx=-116..-124°, unterarm rx=-6°.',
    '  * Seitliche Zentrierung (Schulter x=±0.23m -> Mitte z=0): Summe aus brustkorb ry + oberarm rz sollte ~20..26° betragen (nicht 50°, sonst schlägt man seitlich vorbei!):',
    '    - Rechter Schlag zur Mitte: brustkorb ry=+14..+18° + rechter_oberarm rz=+8..+12°.',
    '    - Linker Schlag zur Mitte: brustkorb ry=-14..-18° + linker_oberarm rz=-8..-12°.',
    '  * Rückstoß-Timing: Verteidiger steht beim Treffer-Keyframe noch aufrecht und schnellt erst ~0.16s DANACH zurück.',
    `- Modell A ("${opts.modelALabel}"): Links (-DIST/2), schaut nach +X Richtung Modell B.`,
    opts.hasModelB
      ? `- Modell B ("${opts.modelBLabel || 'Gegner B'}"): Rechts (+DIST/2), schaut nach -X Richtung Modell A.`
      : '- Modell B (Kampf-Partner): Wird bei "B."- oder "DIST"-Tracks automatisch rechts (+DIST/2) zugeschaltet und schaut nach -X.',
    '- Positioning-Regel: Steuere Kampf-Annäherung und Knockback primär über "T DIST sm | ...", damit reale Abstände exakt bleiben; nutze "huefte ...@0,dy,0" primär für Höhe/Ducken/Sprung (nicht große Z-Werte)!',
    '  * DIST <Meter>           -> Fester Startabstand zwischen A & B',
    '  * T DIST sm | 0:1.35 | 0.5:0.82 -> Animiert den exakten Kontakt-Abstand flüssig über die Zeit!',
    '  * POS <A|B> <x,y,z> [ry=<Grad>] [face=A|B] -> Exakte Weltposition (z.B. POS A 0,0,0 ry=0)',
    '  * T A.root / T B.root    -> Bewegt/dreht komplette Figur (z.B. 360°-Drehkick/Backfist).',
    '',
    '2) TEMPORÄRE 3D-OBJEKTE (OBJ) — Explosionen, Schockwellen, Energiekugeln:',
    'OBJ <id> <form> <t0..t1> [<anchor|world>] [@ox,oy,oz] [r=0.25] [count=1] [spd=2.5] [sc=0.2->2.4] [op=1->0] [col=#hex] [col2=#hex] [em=1.8] [grav=0] [rot=0,0,0] [spin=0,90,0] [add=0|1] [wire=0|1]',
    '- <form>: sph (Sphäre), box, cyl, cone, tor (Ring/Schockwelle), ico (Kristall/Trümmer)',
    '- Tipp für Sphären-Explosion: count=20 spd=2.6 sc=0.3->1.8 op=0.95->0 col=#fb923c col2=#ef4444 em=1.8',
    '- Optional kann jeder OBJ-ID zusätzlich ein Keyframe-Track "T <id> sm | ..." zugewiesen werden!',
    '',
    '3) MASSEN-OBJEKTE & PROJEKTIL-PHYSIK (SWARM) — Kugelhagel, Splitter, Abpraller:',
    'SWARM <id> <form> <t0..t1> from=<ziel|@x,y,z> to=<A|B|outward|@x,y,z> pattern=<stream|burst|rain|ring> count=<1..600> spd=<15> r=<0.045> spread=<12> grav=<1.0> hit=<both|ricochet|shatter|none> collide=<A|B|AB|ground|none> col=<#hex> em=<1.2> life=<2.2> shards=<6>',
    '- <form>: bul (Geschoss), sph (Kugel), box, cone, ico (Splitter)',
    '- hit=both: Projektile prallen mit Funken an der Figur ab UND zerschellen in 3D-Splitter auf Rüstung & Boden!',
    '- Wenn eine Figur beim Kugelhagel "nicht mal zucken" soll, lasse ihre Bone-Tracks weg oder halte sie konstant (z.B. T A.huefte l | 0:0,0,0 | 4:0,0,0).',
    '',
    '4) BONE-TRACKS (T), SEQUENZ-SMOOTHING & PARTIKEL (FX):',
    '@VSC 1 "<Titel>" <DauerSek> loop=<0|1>',
    'SMOOTH 0.88   (0..1: C1 Catmull-Rom Spline-Smoothing zwischen allen Keyframes für flüssige Sequenzen statt Stop-and-Go)',
    'T <ziel> <easing> | <t>:<rx>,<ry>,<rz>[@<px>,<py>,<pz>] | ...   (easing: sm=Spline-Sequenz, io, l, i, o, b)',
    'FX <t> <ziel|world> <preset> <anzahl> <#hex> [spd=3.5 sz=0.14 life=0.7]  (sp, sm, au, em, sn)',
    '',
    `5) RIG-WÖRTERBUCH MODELL A (${opts.mappingsA.length} Bones):`,
    formatGlossary('A', opts.mappingsA),
  ];

  if (opts.hasModelB && opts.mappingsB && opts.mappingsB.length > 0) {
    lines.push('');
    lines.push(`6) RIG-WÖRTERBUCH MODELL B (${opts.mappingsB.length} Bones):`);
    lines.push(formatGlossary('B', opts.mappingsB));
  } else {
    lines.push('');
    lines.push('6) RIG-WÖRTERBUCH MODELL B:');
    lines.push('Nutze dieselben semantischen Namen wie Modell A mit Prefix "B." (z.B. B.huefte, B.brustkorb, B.rechter_oberarm).');
  }

  lines.push('');
  lines.push(
    'ANWEISUNG: Bestätige dieses erweiterte System jetzt nur mit einem kurzen Satz ("VSCacode v2.1 (Kontakt-Distanzen, Smoothing, OBJ & SWARM) verstanden — nenne mir deine Szene!"). Bei meinen folgenden Prompts antworte immer mit einem sauberen ```vscacode Codeblock.',
  );

  return lines.join('\n');
}
