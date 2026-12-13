import type {
  ParticlePreset,
  RigAnimationScript,
  RigBoneMapping,
  ScriptBoneTrack,
  ScriptEasing,
  ScriptKeyframe,
  ScriptParticleCue,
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
};

const EASING_ENCODE: Record<ScriptEasing, string> = {
  linear: 'l',
  easeIn: 'i',
  easeOut: 'o',
  easeInOut: 'io',
  bounce: 'b',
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

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/);
  if (fenceMatch) return fenceMatch[1].trim();
  // Also handle inline markdown block anywhere inside an LLM response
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

function fmtNum(n: number, decimals: number): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function fmtTriple(v: [number, number, number], decimals: number): string {
  return `${fmtNum(v[0], decimals)},${fmtNum(v[1], decimals)},${fmtNum(v[2], decimals)}`;
}

/**
 * Parse token-saving VSCacode DSL into a RigAnimationScript.
 *
 * Syntax:
 *   @VSC 1 "Title" 3.2 loop=0
 *   T A.huefte io | 0:0,0,0@0,0,0 | 0.4:10,20,0@0,0.1,0.5
 *   FX 0.42 B.brustkorb sp 45 #ffffff spd=3.5 sz=0.14 life=0.7
 */
export function parseVSCacode(rawInput: string): RigAnimationScript {
  const cleaned = stripCodeFences(rawInput);
  const lines = cleaned.split(/\r?\n/);

  let name = 'VSCacode Animation';
  let durationSec = 0;
  let loop = false;
  const tracks: ScriptBoneTrack[] = [];
  const particles: ScriptParticleCue[] = [];
  let maxTime = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    // Header: @VSC [1] ["Title"|Title] <durationSec> [loop=0|1|true|false]
    if (/^@vsc\b/i.test(line)) {
      let rest = line.replace(/^@vsc\b/i, '').trim();
      // Optional leading version number like "1 "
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
        } else if (/^\d+(\.\d+)?s?$/i.test(tok)) {
          durationSec = Number(tok.replace(/s$/i, ''));
        } else if (!quotedMatch && !tok.includes('=')) {
          name = tok;
        }
      }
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

      const keyframes: ScriptKeyframe[] = [];
      for (let k = 1; k < segments.length; k++) {
        let token = segments[k];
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
    }
  }

  if (tracks.length === 0 && particles.length === 0) {
    throw new Error('Kein gültiger VSCacode gefunden (mindestens eine "T ..."- oder "FX ..."-Zeile erwartet).');
  }

  const finalDuration = Math.max(0.4, Math.min(30, durationSec || maxTime || 2.0), maxTime);
  return {
    name,
    durationSec: Number(finalDuration.toFixed(2)),
    loop,
    tracks,
    particles,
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

  for (const tr of script.tracks) {
    const easingCode = EASING_ENCODE[tr.easing || 'easeInOut'] || 'io';
    const kfTokens = tr.keyframes.map((kf) => {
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
        tracks: parsed.tracks,
        particles: Array.isArray(parsed.particles) ? parsed.particles : [],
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
export const ANIME_CLASH_DUO_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "Anime Clash (A vs B)" 2.8 loop=1
# Model A (links) greift mit Dash-Schlag an, Model B (rechts) blockt & kontert
T A.huefte io | 0:0,0,0@0,0,0 | 0.25:18,12,0@0,0.04,-0.15 | 0.55:14,-22,0@0,0.06,0.72 | 0.95:8,-10,0@0,0.02,0.55 | 1.5:-10,18,0@0,0.05,0.18 | 2.1:4,0,0@0,0,0 | 2.8:0,0,0@0,0,0
T A.brustkorb io | 0:4,0,0 | 0.25:16,-24,0 | 0.55:18,38,0 | 0.95:8,15,0 | 1.5:-20,-22,0 | 2.8:4,0,0
T A.kopf io | 0:-4,0,0 | 0.55:-10,-28,0 | 1.5:12,18,0 | 2.8:-4,0,0
T A.rechter_oberarm b | 0:-25,0,-12 | 0.25:35,0,-25 | 0.55:-95,-18,-8 | 0.95:-65,0,-15 | 1.5:-45,0,-40 | 2.8:-25,0,-12
T A.rechter_unterarm io | 0:-45,0,0 | 0.25:-95,0,0 | 0.55:-12,0,0 | 1.5:-85,0,0 | 2.8:-45,0,0
T A.linker_oberarm io | 0:-35,0,15 | 0.55:28,0,28 | 1.4:-82,12,18 | 2.8:-35,0,15
T A.linker_oberschenkel io | 0:-18,0,0 | 0.55:-42,0,0 | 1.5:22,0,0 | 2.8:-18,0,0
T A.rechter_oberschenkel io | 0:18,0,0 | 0.55:34,0,0 | 1.5:-28,0,0 | 2.8:18,0,0

T B.huefte io | 0:0,0,0@0,0,0 | 0.45:8,15,0@0,-0.04,0 | 0.62:-14,22,0@0,0.03,-0.25 | 1.15:16,-18,0@0,0.08,0.58 | 1.55:12,24,0@0,0.06,0.75 | 2.2:6,0,0@0,0,0 | 2.8:0,0,0@0,0,0
T B.brustkorb io | 0:6,0,0 | 0.45:10,-25,0 | 0.62:-18,-35,0 | 1.15:16,32,0 | 1.55:20,-40,0 | 2.8:6,0,0
T B.kopf io | 0:-6,0,0 | 0.62:-14,25,0 | 1.55:-8,22,0 | 2.8:-6,0,0
T B.linker_oberarm b | 0:-55,0,18 | 0.52:-88,-28,15 | 0.95:-20,0,30 | 1.55:-92,15,10 | 2.8:-55,0,18
T B.linker_unterarm io | 0:-78,0,0 | 0.52:-105,0,0 | 1.55:-14,0,0 | 2.8:-78,0,0
T B.rechter_oberarm io | 0:-20,0,-16 | 1.15:35,0,-25 | 1.55:-72,-15,-12 | 2.8:-20,0,-16

FX 0.56 A.rechte_hand sp 55 #ffffff spd=3.8 sz=0.14 life=0.65
FX 0.58 B.linke_hand sm 18 #d4d4d8 spd=1.4 sz=0.22 life=0.8
FX 1.54 B.linke_hand sp 60 #ffffff spd=4.1 sz=0.15 life=0.7
FX 1.56 A.brustkorb au 28 #e4e4e7 spd=2.0 sz=0.18 life=0.75`);

/**
 * 20-Second Choreographed Two-Character Anime Test Fight in VSCacode.
 * Phases:
 *  0.0-2.2s  Stance & Power-Up Aura
 *  2.2-5.5s  Rapid Dash & 3-Hit Guard Exchange
 *  5.5-9.2s  Flying Knee Dodge & Rising Uppercut Launch
 *  9.2-13.0s Rival Ember Counter-Combo & Spin Kick
 * 13.0-17.5s Final Double-Dash Clash & Shockwave Rebound
 * 17.5-20.0s Heavy Breathing & Seamless Stance Reset
 */
export const ANIME_20S_FIGHT_SCRIPT: RigAnimationScript = parseVSCacode(`@VSC 1 "20s Anime Test-Kampf (A vs B)" 20.0 loop=1

# === MODELL A (Links, Silber/Weiß) ===
T A.huefte io | 0:6,0,0@0,-0.05,0 | 1.1:8,-10,0@0,-0.09,0 | 2.1:10,0,0@0,-0.06,0 | 2.6:16,-24,0@0,0.04,0.78 | 3.2:12,18,0@0,-0.04,0.72 | 3.7:14,-28,0@0,0.03,0.82 | 4.4:-16,18,0@0,0.02,0.22 | 5.2:8,0,0@0,-0.06,0.1 | 6.0:24,15,0@0,-0.24,0.28 | 6.8:14,-18,0@0,0.14,0.74 | 7.4:10,-28,0@0,0.08,0.82 | 8.6:6,0,0@0,-0.04,0.35 | 9.5:8,0,0@0,-0.07,0.15 | 10.3:-8,14,0@0,-0.05,0.2 | 11.1:-10,-16,0@0,-0.06,0.12 | 12.0:-26,28,0@0,0.1,-0.38 | 12.8:12,0,0@0,-0.08,-0.25 | 14.0:18,0,0@0,-0.14,-0.1 | 14.9:22,-22,0@0,0.18,0.84 | 15.4:14,-18,0@0,0.06,0.82 | 16.3:-18,12,0@0,0.04,-0.22 | 17.4:10,0,0@0,-0.09,0 | 18.8:6,0,0@0,-0.06,0 | 20.0:6,0,0@0,-0.05,0
T A.wirbelsaeule io | 0:6,0,0 | 1.1:10,-8,0 | 2.6:14,18,0 | 3.7:12,24,0 | 4.4:-16,-14,0 | 6.0:22,10,0 | 7.3:-12,26,0 | 9.5:6,0,0 | 12.0:-20,-18,0 | 14.0:16,0,0 | 15.3:14,28,0 | 16.3:-16,-12,0 | 18.5:8,0,0 | 20.0:6,0,0
T A.brustkorb io | 0:4,12,0 | 1.1:8,18,0 | 2.6:16,32,0 | 3.2:10,-28,0 | 3.7:16,-34,0 | 4.4:-18,22,0 | 6.0:18,-12,0 | 7.3:-8,38,0 | 9.5:6,14,0 | 10.3:-10,-22,0 | 11.1:-12,24,0 | 12.0:-24,-34,0 | 14.0:16,0,0 | 15.3:16,40,0 | 16.3:-20,-15,0 | 18.3:10,6,0 | 19.1:2,10,0 | 20.0:4,12,0
T A.kopf io | 0:-4,-10,0 | 1.1:-6,-14,0 | 2.6:-10,-24,0 | 3.7:-8,22,0 | 4.4:14,-18,0 | 6.0:-24,-10,0 | 7.3:-12,-28,0 | 12.0:22,28,0 | 14.0:-14,0,0 | 15.3:-10,-32,0 | 17.5:6,-8,0 | 20.0:-4,-10,0

T A.rechter_oberarm b | 0:-42,0,-14 | 1.1:-52,-12,-22 | 2.2:28,0,-28 | 2.75:-96,-18,-6 | 3.3:-58,15,-22 | 3.8:-32,0,-24 | 4.4:-22,0,-35 | 6.0:-65,20,-35 | 6.9:38,0,-22 | 7.35:-132,12,-8 | 8.6:-48,0,-18 | 9.8:-78,24,-16 | 10.3:-88,30,-10 | 11.2:-45,0,-24 | 12.0:25,0,-48 | 14.0:35,0,-32 | 15.3:-96,-16,-6 | 16.4:-30,0,-40 | 18.0:-45,0,-16 | 20.0:-42,0,-14
T A.rechter_unterarm io | 0:-78,0,0 | 1.1:-92,0,0 | 2.2:-105,0,0 | 2.75:-12,0,0 | 3.3:-88,0,0 | 4.4:-45,0,0 | 6.0:-95,0,0 | 7.35:-24,0,0 | 9.8:-98,0,0 | 10.3:-110,0,0 | 12.0:-35,0,0 | 14.0:-95,0,0 | 15.3:-10,0,0 | 18.0:-72,0,0 | 20.0:-78,0,0
T A.linker_oberarm b | 0:-56,14,18 | 1.1:-64,18,22 | 2.75:26,0,28 | 3.3:-75,-20,14 | 3.7:-95,-24,10 | 4.4:-18,0,36 | 6.0:-85,-18,24 | 7.35:30,0,32 | 9.8:-68,0,20 | 11.1:-92,-28,14 | 12.0:20,0,50 | 14.0:-40,0,28 | 15.3:34,0,38 | 18.0:-54,10,18 | 20.0:-56,14,18
T A.linker_unterarm io | 0:-82,0,0 | 2.75:-45,0,0 | 3.7:-18,0,0 | 6.0:-102,0,0 | 9.8:-92,0,0 | 11.1:-108,0,0 | 14.0:-80,0,0 | 15.3:-55,0,0 | 20.0:-82,0,0

T A.linker_oberschenkel io | 0:-24,0,0 | 1.1:-32,0,0 | 2.6:-44,0,0 | 3.7:28,0,0 | 4.4:-18,0,0 | 6.0:-52,0,0 | 7.35:-38,0,0 | 9.5:-26,0,0 | 12.0:24,0,0 | 14.0:-42,0,0 | 15.3:-48,0,0 | 16.3:22,0,0 | 18.0:-24,0,0 | 20.0:-24,0,0
T A.linkes_knie io | 0:34,0,0 | 1.1:44,0,0 | 2.6:48,0,0 | 3.7:18,0,0 | 6.0:74,0,0 | 7.35:26,0,0 | 12.0:22,0,0 | 14.0:62,0,0 | 15.3:36,0,0 | 20.0:34,0,0
T A.rechter_oberschenkel io | 0:22,0,0 | 1.1:28,0,0 | 2.6:34,0,0 | 3.7:-38,0,0 | 4.4:16,0,0 | 6.0:28,0,0 | 7.35:32,0,0 | 9.5:20,0,0 | 12.0:-16,0,0 | 14.0:36,0,0 | 15.3:42,0,0 | 16.3:-28,0,0 | 18.0:22,0,0 | 20.0:22,0,0
T A.rechtes_knie io | 0:26,0,0 | 2.6:22,0,0 | 3.7:42,0,0 | 6.0:58,0,0 | 14.0:45,0,0 | 15.3:28,0,0 | 20.0:26,0,0

# === MODELL B (Rechts, Obsidian/Weißer Visor) ===
T B.huefte io | 0:6,0,0@0,-0.05,0 | 1.1:10,12,0@0,-0.1,0 | 2.2:8,0,0@0,-0.06,0 | 2.75:-12,20,0@0,-0.04,-0.12 | 3.6:-8,-18,0@0,-0.05,-0.18 | 4.35:18,-24,0@0,0.06,0.56 | 5.2:12,0,0@0,-0.12,0.15 | 5.9:10,0,0@0,0.52,0.78 | 6.5:6,0,0@0,0,0.45 | 7.35:-28,16,0@0,0.22,-0.32 | 8.3:-10,0,0@0,-0.08,-0.35 | 9.3:14,0,0@0,-0.12,-0.15 | 10.3:16,-24,0@0,0.04,0.68 | 11.1:14,26,0@0,0.03,0.74 | 11.95:16,180,0@0,0.18,0.82 | 12.7:8,360,0@0,-0.04,0.35 | 14.0:18,360,0@0,-0.14,-0.1 | 14.9:22,338,0@0,0.18,0.84 | 15.4:14,342,0@0,0.06,0.82 | 16.3:-18,372,0@0,0.04,-0.22 | 17.4:10,360,0@0,-0.09,0 | 18.8:6,360,0@0,-0.06,0 | 20.0:6,360,0@0,-0.05,0
T B.wirbelsaeule io | 0:6,0,0 | 1.1:10,8,0 | 2.75:-14,-18,0 | 4.35:16,22,0 | 5.9:18,0,0 | 7.35:-22,-18,0 | 9.3:14,0,0 | 10.3:14,22,0 | 11.1:14,-24,0 | 12.0:18,-28,0 | 14.0:16,0,0 | 15.3:14,28,0 | 16.3:-16,-12,0 | 20.0:6,0,0
T B.brustkorb io | 0:4,-12,0 | 1.1:8,-18,0 | 2.75:-14,-28,0 | 3.7:-10,24,0 | 4.35:18,36,0 | 5.9:14,16,0 | 7.35:-26,-32,0 | 9.3:12,0,0 | 10.3:16,32,0 | 11.1:16,-34,0 | 12.0:20,-38,0 | 14.0:16,0,0 | 15.3:16,40,0 | 16.3:-20,-15,0 | 18.3:10,-6,0 | 19.1:2,-10,0 | 20.0:4,-12,0
T B.kopf io | 0:-4,10,0 | 2.75:-10,22,0 | 4.35:-10,-28,0 | 5.9:-12,0,0 | 7.35:26,22,0 | 12.0:-10,28,0 | 14.0:-14,0,0 | 15.3:-10,-32,0 | 20.0:-4,10,0

T B.linker_oberarm b | 0:-56,14,18 | 1.1:-64,18,22 | 2.75:-88,-28,14 | 3.7:-45,0,28 | 4.35:24,0,34 | 5.9:-78,0,24 | 7.35:26,0,46 | 9.3:-38,0,28 | 10.3:28,0,30 | 11.1:-98,-18,12 | 12.0:-48,0,38 | 14.0:-40,0,28 | 15.3:34,0,38 | 20.0:-56,14,18
T B.linker_unterarm io | 0:-82,0,0 | 2.75:-106,0,0 | 5.9:-95,0,0 | 7.35:-38,0,0 | 11.1:-14,0,0 | 14.0:-80,0,0 | 20.0:-82,0,0
T B.rechter_oberarm b | 0:-42,0,-14 | 1.1:-52,-12,-22 | 2.75:-55,0,-24 | 3.7:-88,28,-12 | 4.35:-98,-16,-6 | 5.9:-75,0,-24 | 7.35:28,0,-48 | 9.3:-35,0,-28 | 10.3:-96,-14,-8 | 11.1:28,0,-30 | 12.0:-45,0,-42 | 14.0:35,0,-32 | 15.3:-96,-16,-6 | 16.4:-30,0,-40 | 20.0:-42,0,-14
T B.rechter_unterarm io | 0:-78,0,0 | 3.7:-104,0,0 | 4.35:-14,0,0 | 7.35:-40,0,0 | 10.3:-12,0,0 | 14.0:-95,0,0 | 15.3:-10,0,0 | 20.0:-78,0,0

T B.rechter_oberschenkel io | 0:22,0,0 | 1.1:28,0,0 | 4.35:-34,0,0 | 5.9:-94,0,0 | 7.35:26,0,0 | 10.3:-32,0,0 | 11.95:-96,0,-18 | 12.7:-22,0,0 | 14.0:36,0,0 | 15.3:42,0,0 | 20.0:22,0,0
T B.rechtes_knie io | 0:26,0,0 | 5.9:14,0,0 | 7.35:45,0,0 | 11.95:8,0,0 | 12.7:28,0,0 | 14.0:45,0,0 | 15.3:28,0,0 | 20.0:26,0,0
T B.linker_oberschenkel io | 0:-24,0,0 | 1.1:-32,0,0 | 4.35:28,0,0 | 5.9:32,0,0 | 7.35:-24,0,0 | 11.95:28,0,0 | 14.0:-42,0,0 | 15.3:-48,0,0 | 20.0:-24,0,0
T B.linkes_knie io | 0:34,0,0 | 5.9:82,0,0 | 14.0:62,0,0 | 15.3:36,0,0 | 20.0:34,0,0

# === PARTIKEL & ANIME IMPACT FX ===
FX 0.9 A.brustkorb au 26 #e4e4e7 spd=1.8 sz=0.18 life=0.85
FX 1.0 B.brustkorb au 26 #fca5a5 spd=1.8 sz=0.18 life=0.85
FX 2.25 A.linker_fuss sm 16 #d4d4d8 spd=1.4 sz=0.22 life=0.65
FX 2.75 B.linke_hand sp 50 #ffffff spd=3.8 sz=0.14 life=0.65
FX 3.7 A.linke_hand sp 46 #ffffff spd=3.6 sz=0.14 life=0.6
FX 4.35 B.rechte_hand sp 55 #ffffff spd=4.0 sz=0.14 life=0.65
FX 5.6 B.rechter_fuss sm 18 #d4d4d8 spd=1.6 sz=0.22 life=0.7
FX 7.35 B.brustkorb sp 80 #ffffff spd=4.8 sz=0.16 life=0.8
FX 8.35 B.rechter_fuss sm 22 #d4d4d8 spd=1.5 sz=0.24 life=0.85
FX 9.35 B.brustkorb em 42 #fca5a5 spd=2.4 sz=0.18 life=0.9
FX 10.3 A.rechte_hand sp 48 #ffffff spd=3.8 sz=0.14 life=0.6
FX 11.1 A.linke_hand sp 48 #ffffff spd=3.8 sz=0.14 life=0.6
FX 11.98 A.brustkorb sp 85 #ffffff spd=5.0 sz=0.16 life=0.8
FX 12.6 A.linker_fuss sm 22 #d4d4d8 spd=1.6 sz=0.24 life=0.8
FX 14.05 A.rechte_hand au 32 #ffffff spd=2.2 sz=0.16 life=0.85
FX 14.05 B.rechte_hand em 32 #fca5a5 spd=2.2 sz=0.16 life=0.85
FX 15.3 A.rechte_hand sp 115 #ffffff spd=5.6 sz=0.18 life=0.95
FX 15.32 B.brustkorb au 48 #e4e4e7 spd=3.0 sz=0.22 life=0.9
FX 15.35 world sm 30 #d4d4d8 spd=2.2 sz=0.28 life=1.0
FX 16.5 A.rechter_fuss sm 16 #d4d4d8 spd=1.2 sz=0.22 life=0.75
FX 16.5 B.rechter_fuss sm 16 #d4d4d8 spd=1.2 sz=0.22 life=0.75`);

/**
 * Build the compact Web-Gemini System Context Block explaining VS Command Center,
 * Model A & Model B coordinate conventions, all semantic rig bones, and VSCacode.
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
    '=== VS COMMAND CENTER · 3D ANIMATION SYSTEM (VSCacode) ===',
    'Du bist mein 3D-Anime- & Rig-Animator. Erzeuge kompakte, direkt ausführbare Animationen im tokensparenden Format "VSCacode".',
    '',
    '1) SZENE & KOORDINATEN (Model A & Model B):',
    `- Modell A ("${opts.modelALabel}"): Steht links (x=-1.1m) und schaut nach +X Richtung Modell B.`,
    opts.hasModelB
      ? `- Modell B ("${opts.modelBLabel || 'Gegner B'}"): Steht rechts (x=+1.1m) und schaut nach -X Richtung Modell A.`
      : '- Modell B (Kampf-Partner): Steht rechts (x=+1.1m) und schaut nach -X Richtung Modell A (wird bei "B."-Tracks automatisch als gespiegelter Kämpfer aktiviert, oder nutzt die untenstehenden Rig-Namen).',
    '- Lokale Achsen in BEIDEN Rigs (wichtig!):',
    '  * pos [dx,dy,dz] (nur nötig bei Wurzel/huefte, in Metern): dy = hoch(+)/runter(-), dz = VORWÄRTS auf Gegner zu(+)/zurück(-), dx = seitlich.',
    '  * rot [rx,ry,rz] = RELATIVE Euler-Winkel in GRAD zur Ruhepose (T-Pose).',
    '',
    '2) VSCacode SYNTAX (tokensparend, 1 Zeile pro Bone-Track / Effekt):',
    '@VSC 1 "<Titel>" <DauerSek> loop=<0|1>',
    'T <ziel> <easing> | <t>:<rx>,<ry>,<rz>[@<px>,<py>,<pz>] | <t2>:<rx>,<ry>,<rz> ...',
    'FX <t> <ziel|world> <preset> <anzahl> <#hex> [spd=3.5 sz=0.14 life=0.7]',
    '',
    'Kürzel:',
    '- <easing>: l=linear, i=easeIn, o=easeOut, io=easeInOut, b=bounce',
    '- <preset>: sp=Funken(sparks), sm=Rauch(smoke), au=Aura(aura), em=Glut(ember), sn=Schnee(snow)',
    '- @px,py,pz nur schreiben wenn sich Position ändert (z.B. Dash/Sprung auf huefte).',
    '- Beispiel (Schlag + Funken):',
    '  @VSC 1 "Anime Strike" 1.6 loop=0',
    '  T A.huefte io | 0:0,0,0@0,0,0 | 0.35:15,-20,0@0,0.05,0.65 | 0.8:0,0,0@0,0,0',
    '  T A.rechter_oberarm b | 0:-20,0,-10 | 0.35:-105,15,0 | 0.8:-20,0,-10',
    '  T B.brustkorb o | 0:0,0,0 | 0.38:-24,-30,0 | 0.85:0,0,0',
    '  FX 0.36 A.rechte_hand sp 45 #ffffff spd=3.8 sz=0.14 life=0.65',
    '',
    `3) RIG-WÖRTERBUCH MODELL A (${opts.mappingsA.length} Bones):`,
    formatGlossary('A', opts.mappingsA),
  ];

  if (opts.hasModelB && opts.mappingsB && opts.mappingsB.length > 0) {
    lines.push('');
    lines.push(`4) RIG-WÖRTERBUCH MODELL B (${opts.mappingsB.length} Bones):`);
    lines.push(formatGlossary('B', opts.mappingsB));
  } else {
    lines.push('');
    lines.push('4) RIG-WÖRTERBUCH MODELL B:');
    lines.push('Nutze dieselben semantischen Namen wie Modell A mit Prefix "B." (z.B. B.huefte, B.brustkorb, B.rechter_oberarm, B.linkes_knie).');
  }

  lines.push('');
  lines.push(
    'ANWEISUNG: Bestätige dieses System jetzt nur mit einem kurzen Satz ("VSCacode System & A/B Rigs verstanden — nenne mir deine Szene!"). Bei meinen folgenden Animations-Prompts antworte dann immer mit einem sauberen ```vscacode Codeblock (viel Dynamik, Sekundärbewegung auf Hüfte/Brust/Kopf und passenden FX-Treffer-Effekten).',
  );

  return lines.join('\n');
}
