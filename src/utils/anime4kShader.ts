import type {UpscaleMode} from '../shared/types';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Real-time WebGL2 Anime4K-inspired fragment shader:
// Combines spatial bilateral denoise, Sobel luminance gradient line-thinning,
// Contrast Adaptive Sharpen (CAS), and crisp nearest/lanczos sampling with split curtain.
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_split;
uniform float u_sharpness;
uniform float u_denoise;
uniform float u_lineWeight;
uniform int u_mode; // 0: A4K_A, 1: A4K_B, 2: A4K_C, 3: CAS, 4: HQX

in vec2 v_uv;
out vec4 fragColor;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

vec3 samplePixel(vec2 uv) {
  return texture(u_tex, clamp(uv, 0.0, 1.0)).rgb;
}

vec3 bilateralDenoise(vec2 uv, vec3 center, float strength) {
  if (strength <= 0.01) return center;
  vec3 sum = center;
  float wSum = 1.0;
  float sigmaColor = 0.06 + strength * 0.14;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) continue;
      vec3 c = samplePixel(uv + vec2(float(x), float(y)) * u_texel);
      float diff = length(c - center);
      float w = exp(-(diff * diff) / (2.0 * sigmaColor * sigmaColor));
      sum += c * w;
      wSum += w;
    }
  }
  return mix(center, sum / wSum, strength);
}

void main() {
  vec3 raw = samplePixel(v_uv);

  // Left side of curtain = Original input
  if (v_uv.x < u_split) {
    fragColor = vec4(raw, 1.0);
    return;
  }

  // Pixel Art crisp mode
  if (u_mode == 4) {
    vec2 texSize = 1.0 / u_texel;
    vec2 nearestUv = (floor(v_uv * texSize) + 0.5) / texSize;
    vec3 px = samplePixel(nearestUv);
    fragColor = vec4(px, 1.0);
    return;
  }

  // Stage 1: Edge-preserving bilateral denoise
  vec3 base = bilateralDenoise(v_uv, raw, u_denoise);

  // Neighbor taps for CAS + Anime4K line thinning
  vec3 n = samplePixel(v_uv + vec2(0.0, -u_texel.y));
  vec3 s = samplePixel(v_uv + vec2(0.0,  u_texel.y));
  vec3 w = samplePixel(v_uv + vec2(-u_texel.x, 0.0));
  vec3 e = samplePixel(v_uv + vec2( u_texel.x, 0.0));
  vec3 nw = samplePixel(v_uv + vec2(-u_texel.x, -u_texel.y));
  vec3 ne = samplePixel(v_uv + vec2( u_texel.x, -u_texel.y));
  vec3 sw = samplePixel(v_uv + vec2(-u_texel.x,  u_texel.y));
  vec3 se = samplePixel(v_uv + vec2( u_texel.x,  u_texel.y));

  // Stage 2: Contrast Adaptive Sharpen (CAS)
  vec3 mn = min(min(min(n, s), min(w, e)), base);
  vec3 mx = max(max(max(n, s), max(w, e)), base);
  vec3 amp = clamp(min(mn, 1.0 - mx) / max(mx, vec3(0.0001)), 0.0, 1.0);
  amp = sqrt(amp);
  float peak = -1.0 / mix(8.0, 5.0, clamp(u_sharpness / 1.5, 0.0, 1.0));
  vec3 cas = clamp((base + (n + s + w + e) * (amp * peak)) / (1.0 + 4.0 * amp * peak), 0.0, 1.0);

  // Stage 3: Anime4K Gradient Push / Line Thinning (darkens line edges slightly & thins halo)
  float ln = luma(n);
  float ls = luma(s);
  float lw = luma(w);
  float le = luma(e);
  float lnw = luma(nw);
  float lne = luma(ne);
  float lsw = luma(sw);
  float lse = luma(se);

  float gx = (lne + 2.0 * le + lse) - (lnw + 2.0 * lw + lsw);
  float gy = (lsw + 2.0 * ls + lse) - (lnw + 2.0 * ln + lne);
  float grad = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

  vec3 outColor = cas;

  if (u_mode == 0 || u_mode == 2) {
    // Anime4K Line reconstruction & thinning
    vec3 minNeighbor = min(min(n, s), min(w, e));
    float lineFactor = grad * u_lineWeight * (u_mode == 2 ? 0.85 : 0.55);
    outColor = mix(outColor, minNeighbor, clamp(lineFactor, 0.0, 0.65));
    // Subtle anime contrast boost
    outColor = clamp((outColor - 0.5) * 1.04 + 0.5, 0.0, 1.0);
  } else if (u_mode == 1) {
    // Mode B: Cleaner flat tones + gentle CAS
    outColor = mix(base, cas, 0.8);
  }

  fragColor = vec4(outColor, 1.0);
}
`;

export interface Anime4KRenderer {
  renderFrame: (
    source: HTMLVideoElement | HTMLCanvasElement,
    params: {
      split: number;
      sharpness: number;
      denoise: number;
      lineWeight: number;
      mode: UpscaleMode;
    },
  ) => void;
  destroy: () => void;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Shader-Erstellung fehlgeschlagen');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unbekannter Shader-Fehler';
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

const MODE_INDEX: Record<UpscaleMode, number> = {
  anime4k_a: 0,
  anime4k_b: 1,
  anime4k_c: 2,
  realesrgan_crisp: 3,
  pixel_hqx: 4,
};

export function createAnime4KRenderer(canvas: HTMLCanvasElement): Anime4KRenderer | null {
  const gl = canvas.getContext('webgl2', {premultipliedAlpha: false, preserveDrawingBuffer: false});
  if (!gl) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  const program = gl.createProgram();
  if (!program) return null;

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    return null;
  }

  const quad = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

  const posLoc = gl.getAttribLocation(program, 'a_pos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const uTexel = gl.getUniformLocation(program, 'u_texel');
  const uSplit = gl.getUniformLocation(program, 'u_split');
  const uSharpness = gl.getUniformLocation(program, 'u_sharpness');
  const uDenoise = gl.getUniformLocation(program, 'u_denoise');
  const uLineWeight = gl.getUniformLocation(program, 'u_lineWeight');
  const uMode = gl.getUniformLocation(program, 'u_mode');

  return {
    renderFrame(source, params) {
      const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
      const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
      if (!srcW || !srcH) return;

      if (canvas.width !== srcW * 2 || canvas.height !== srcH * 2) {
        canvas.width = Math.min(3840, srcW * 2);
        canvas.height = Math.min(2160, srcH * 2);
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

      gl.uniform2f(uTexel, 1 / srcW, 1 / srcH);
      gl.uniform1f(uSplit, params.split);
      gl.uniform1f(uSharpness, params.sharpness);
      gl.uniform1f(uDenoise, params.denoise);
      gl.uniform1f(uLineWeight, params.lineWeight);
      gl.uniform1i(uMode, MODE_INDEX[params.mode]);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
    destroy() {
      gl.deleteTexture(tex);
      gl.deleteBuffer(vbo);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}
