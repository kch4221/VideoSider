/**
 * Self-contained WebGL2 Live2D Engine ported from `iswhater/gemini-neko-live2d`
 * (original artwork by ZipZipPipe, CC BY-NC-SA 4.0 — personal non-commercial use).
 *
 * Zero global `window` pollution, clean GPU resource teardown, real-time lip-sync,
 * 8 facial expressions, 12-chain spring physics, auto-blink, gaze tracking,
 * head-pat sparkle particles, and automatic `document.hidden` rAF pausing.
 */

import {
  isNekoExpression,
  NEKO_EXPRESSIONS,
  type NekoExpression,
} from '../../shared/live2dSettings';

export { isNekoExpression, NEKO_EXPRESSIONS, type NekoExpression };

export interface SpeakingHeadMotion {
  angleX: number;
  angleY: number;
  angleZ: number;
  bodyX: number;
  bodyZ: number;
  earImpulse: number;
  ahogeImpulse: number;
}

export interface IdleAttentionPose {
  tiltZ: number;
  lookX: number;
  lookY: number;
}

/**
 * Pure helper coupling speech RMS / cadence energy (0..1) into lively, natural
 * head nodding, slight tilt, gentle upper-body sway, and ear/ahoge bounce impulses.
 */
export function computeSpeakingHeadMotion(
  timeSec: number,
  energy: number,
  prevEnergy = 0
): SpeakingHeadMotion {
  const clamped = Number.isFinite(energy) ? Math.max(0, Math.min(1, energy)) : 0;
  if (clamped <= 0.03) {
    return {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyZ: 0,
      earImpulse: 0,
      ahogeImpulse: 0,
    };
  }

  const prev = Number.isFinite(prevEnergy) ? Math.max(0, Math.min(1, prevEnergy)) : 0;
  const rising = Math.max(0, clamped - prev);

  return {
    angleX: Math.sin(timeSec * 2.8) * 5.2 * clamped,
    angleY: Math.sin(timeSec * 5.6) * 4.8 * clamped + 1.6 * clamped,
    angleZ: Math.cos(timeSec * 3.4 + 0.6) * 5.8 * clamped,
    bodyX: Math.sin(timeSec * 2.4) * 1.8 * clamped,
    bodyZ: Math.cos(timeSec * 2.9 + 0.4) * 1.6 * clamped,
    earImpulse: rising > 0.04 ? Math.min(2.6, rising * 7.5) : 0,
    ahogeImpulse: rising > 0.04 ? Math.min(3.2, rising * 9.0) : 0,
  };
}

interface ExpressionValues {
  eyeROpen: number;
  eyeLOpen: number;
  eyeSmile: number;
  browRY: number;
  browLY: number;
  mouthOpen: number;
  mouthForm: number;
  catMouth: number;
  cheekPuff: number;
  blush: number;
}

const EXPRESSION_PRESETS: Record<NekoExpression, ExpressionValues> = {
  default: {
    eyeROpen: 1.0,
    eyeLOpen: 1.0,
    eyeSmile: 0.0,
    browRY: 0.0,
    browLY: 0.0,
    mouthOpen: 0.0,
    mouthForm: 0.1,
    catMouth: 0.0,
    cheekPuff: 0.0,
    blush: 0.12,
  },
  happy: {
    eyeROpen: 0.0,
    eyeLOpen: 0.0,
    eyeSmile: 1.0,
    browRY: 0.35,
    browLY: 0.35,
    mouthOpen: 0.52,
    mouthForm: 0.65,
    catMouth: 0.0,
    cheekPuff: 0.0,
    blush: 0.55,
  },
  shy: {
    eyeROpen: 0.85,
    eyeLOpen: 0.85,
    eyeSmile: 0.08,
    browRY: -0.35,
    browLY: -0.35,
    mouthOpen: 0.0,
    mouthForm: -0.2,
    catMouth: 0.0,
    cheekPuff: 0.0,
    blush: 1.0,
  },
  cat: {
    eyeROpen: 0.94,
    eyeLOpen: 0.94,
    eyeSmile: 0.1,
    browRY: 0.25,
    browLY: 0.25,
    mouthOpen: 0.0,
    mouthForm: 0.35,
    catMouth: 1.0,
    cheekPuff: 0.0,
    blush: 0.32,
  },
  surprised: {
    eyeROpen: 1.15,
    eyeLOpen: 1.15,
    eyeSmile: 0.0,
    browRY: 0.82,
    browLY: 0.82,
    mouthOpen: 0.85,
    mouthForm: -0.45,
    catMouth: 0.0,
    cheekPuff: 0.0,
    blush: 0.22,
  },
  sleepy: {
    eyeROpen: 0.4,
    eyeLOpen: 0.4,
    eyeSmile: 0.0,
    browRY: -0.48,
    browLY: -0.48,
    mouthOpen: 0.14,
    mouthForm: -0.3,
    catMouth: 0.0,
    cheekPuff: 0.0,
    blush: 0.3,
  },
  winkR: {
    eyeROpen: 0.0,
    eyeLOpen: 1.02,
    eyeSmile: 0.0,
    browRY: 0.15,
    browLY: 0.4,
    mouthOpen: 0.0,
    mouthForm: 0.5,
    catMouth: 1.0,
    cheekPuff: 0.0,
    blush: 0.45,
  },
  puff: {
    eyeROpen: 0.9,
    eyeLOpen: 0.9,
    eyeSmile: 0.0,
    browRY: -0.55,
    browLY: -0.55,
    mouthOpen: 0.0,
    mouthForm: -0.75,
    catMouth: 0.0,
    cheekPuff: 1.0,
    blush: 0.72,
  },
};

interface ManifestLayer {
  id: string;
  zIndex: number;
  group: string;
  role: string;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pivotX: number;
  pivotY: number;
  gridCols?: number;
  gridRows?: number;
  visibleByDefault?: boolean;
  clipTo?: string | null;
}

interface ModelManifest {
  modelName: string;
  canvasWidth: number;
  canvasHeight: number;
  headPivot: { x: number; y: number };
  bodyPivot: { x: number; y: number };
  layers: ManifestLayer[];
}

interface LayerMesh {
  meta: ManifestLayer;
  texture: WebGLTexture;
  numVerts: number;
  basePos: Float32Array;
  uv: Float32Array;
  dynPos: Float32Array;
  vao: WebGLVertexArrayObject;
  posBuf: WebGLBuffer;
  uvBuf: WebGLBuffer;
  triBuf: WebGLBuffer;
  triCount: number;
}

interface SparkleParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  color: string;
}

class Spring {
  k: number;
  c: number;
  x: number;
  v: number;

  constructor(stiffness = 110, damping = 12, initial = 0) {
    this.k = stiffness;
    this.c = damping;
    this.x = initial;
    this.v = 0;
  }

  step(target: number, impulse: number, dt: number): number {
    this.v += impulse;
    const acc = -this.k * (this.x - target) - this.c * this.v;
    this.v += acc * dt;
    this.x += this.v * dt;
    if (this.x > 3.2) {
      this.x = 3.2;
      this.v *= 0.3;
    }
    if (this.x < -3.2) {
      this.x = -3.2;
      this.v *= 0.3;
    }
    return this.x;
  }
}

const VS_TEX = `#version 300 es
  precision highp float;
  layout(location = 0) in vec2 a_pos;
  layout(location = 1) in vec2 a_uv;
  out vec2 v_uv;
  void main() {
    gl_Position = vec4(a_pos, 0.0, 1.0);
    v_uv = a_uv;
  }
`;

const FS_TEX = `#version 300 es
  precision highp float;
  in vec2 v_uv;
  uniform sampler2D u_tex;
  uniform float u_opacity;
  uniform float u_maskMode;
  out vec4 outColor;
  void main() {
    vec4 c = texture(u_tex, v_uv);
    if (u_maskMode > 0.5) {
      if (c.a < 0.28) discard;
      outColor = vec4(0.0);
      return;
    }
    outColor = c * u_opacity;
  }
`;

const HEAD_ROLES = new Set([
  'face',
  'blush',
  'nose',
  'brow_r',
  'brow_l',
  'bangs_shadow',
  'eye_sclera_r',
  'eye_iris_r',
  'eye_hi_r',
  'eye_ulash_r',
  'eye_llash_r',
  'eye_closed_r',
  'eye_sclera_l',
  'eye_iris_l',
  'eye_hi_l',
  'eye_ulash_l',
  'eye_llash_l',
  'eye_closed_l',
  'mouth_closed',
  'mouth_open',
  'mouth_cat',
  'hair_crown',
  'bangs_r',
  'bangs_l',
  'bangs_c',
  'ahoge',
  'star_hair',
  'hair_side_r',
  'hair_side_l',
  'ear_r',
  'ear_l',
  'bun_r',
  'bun_l',
]);

const UPPER_BODY_ROLES = new Set([
  'torso',
  'neck_shadow',
  'arm_r',
  'arm_l',
  'ribbon_r',
  'ribbon_l',
  'skirt_front',
  'skirt_base',
  'skirt_side_r',
  'skirt_side_l',
]);

const CLIP_STENCIL_IDS: Record<string, number> = {
  Eye_Sclera_R: 1,
  Eye_Sclera_L: 2,
};

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type);
  if (!s) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || 'Shader compile error';
    gl.deleteShader(s);
    throw new Error(log);
  }
  return s;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const p = gl.createProgram();
  if (!p) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Failed to create WebGL program');
  }
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p) || 'Program link error';
    gl.deleteProgram(p);
    throw new Error(log);
  }
  return p;
}

function rot2d(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  if (rad === 0) return [x, y];
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = x - px;
  const dy = y - py;
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

export interface NekoEngineOptions {
  assetBaseUrl: string;
  fxCanvas?: HTMLCanvasElement | null;
  onReady?: () => void;
  onError?: (err: Error) => void;
}

export class NekoEngine {
  private canvas: HTMLCanvasElement;
  private fxCanvas: HTMLCanvasElement | null;
  private fxCtx: CanvasRenderingContext2D | null = null;
  private gl: WebGL2RenderingContext;
  private progTex: WebGLProgram;
  private uTexLoc: WebGLUniformLocation | null;
  private uOpacityLoc: WebGLUniformLocation | null;
  private uMaskModeLoc: WebGLUniformLocation | null;

  private assetBaseUrl: string;
  private manifest: ModelManifest | null = null;
  private layers: LayerMesh[] = [];

  private destroyed = false;
  private ready = false;
  private paused = false;
  private rafId: number | null = null;
  private lastTs = 0;
  private time = 0;

  // Framing (waist-up portrait tuned for floating watch-together companion)
  private cam = { zoom: 1.56, panX: 0, panY: 0.31 };

  // Expressions & lip-sync
  private activeExprName: NekoExpression = 'default';
  private targetExpr: ExpressionValues = { ...EXPRESSION_PRESETS.default };
  private currentExpr: ExpressionValues = { ...EXPRESSION_PRESETS.default };
  private lipSyncTarget = 0;
  private lipSyncSmooth = 0;
  private prevLipSyncSmooth = 0;
  private lipFormTarget = 0.15;
  private lipFormSmooth = 0.15;
  private simulatedSpeaking = false;

  // Idle curious watching-along pose target & smoothed state
  private idlePoseTarget: IdleAttentionPose = { tiltZ: 0, lookX: 0, lookY: 0 };
  private idlePoseCurrent: IdleAttentionPose = { tiltZ: 0, lookX: 0, lookY: 0 };

  // Pointer gaze tracking
  private mouseNX = 0;
  private mouseNY = 0;
  private smoothMouseX = 0;
  private smoothMouseY = 0;

  // Auto-blink, ear twitch & head-pat
  private blinkTimer = 2.4;
  private blinkPhase = 0;
  private blinkActive = false;
  private blinkDouble = false;
  private earTwitchTimer = 4.2;
  private earTwitchSide = 1;
  private earTwitchVal = 0;
  private headpatTimer = 0;
  private sparkles: SparkleParticle[] = [];

  private params: Record<string, number> = {
    ParamAngleX: 0,
    ParamAngleY: 0,
    ParamAngleZ: 0,
    ParamBodyAngleX: 0,
    ParamBodyAngleZ: 0,
    ParamEyeROpen: 1,
    ParamEyeLOpen: 1,
    ParamEyeSmile: 0,
    ParamEyeBallX: 0,
    ParamEyeBallY: 0,
    ParamBrowRY: 0,
    ParamBrowLY: 0,
    ParamMouthOpenY: 0,
    ParamMouthForm: 0.1,
    ParamCatMouth: 0,
    ParamCheekPuff: 0,
    ParamBlush: 0.12,
    ParamBreath: 0.5,
  };

  private prevAngleX = 0;
  private prevAngleY = 0;
  private prevAngleZ = 0;
  private prevBodyX = 0;
  private prevBodyZ = 0;

  private springs = {
    ahoge: new Spring(165, 8.5),
    bangsC: new Spring(120, 9.8),
    bangsL: new Spring(112, 9.4),
    bangsR: new Spring(112, 9.4),
    sideHairL1: new Spring(78, 7.5),
    sideHairL2: new Spring(52, 6.2),
    sideHairR1: new Spring(78, 7.5),
    sideHairR2: new Spring(52, 6.2),
    backHairL: new Spring(48, 6.0),
    backHairR: new Spring(48, 6.0),
    backHairC: new Spring(56, 6.8),
    earL: new Spring(155, 10.0),
    earR: new Spring(155, 10.0),
    starHair: new Spring(130, 8.0),
    sleeveL: new Spring(72, 7.5),
    sleeveR: new Spring(72, 7.5),
    ribbonL: new Spring(42, 5.2),
    ribbonR: new Spring(42, 5.2),
    skirt: new Spring(86, 8.5),
    tail: new Spring(52, 5.8),
    eyeHiX: new Spring(220, 13.0),
    eyeHiY: new Spring(220, 13.0),
  };

  private readonly physicsStrength = 1.0;
  private readonly windStrength = 0.42;

  private readonly handlePointerMove = (e: PointerEvent) => {
    if (this.destroyed || this.paused) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.35;
    const normX = (e.clientX - cx) / Math.max(260, window.innerWidth * 0.45);
    const normY = (e.clientY - cy) / Math.max(240, window.innerHeight * 0.45);
    this.mouseNX = Math.max(-1, Math.min(1, normX));
    this.mouseNY = Math.max(-1, Math.min(1, normY));
  };

  private readonly handleVisibilityChange = () => {
    if (this.destroyed) return;
    if (document.hidden) {
      this.stopLoop();
    } else if (this.ready && !this.paused) {
      this.startLoop();
    }
  };

  constructor(canvas: HTMLCanvasElement, options: NekoEngineOptions) {
    this.canvas = canvas;
    this.fxCanvas = options.fxCanvas ?? null;
    this.fxCtx = this.fxCanvas ? this.fxCanvas.getContext('2d') : null;
    this.assetBaseUrl = options.assetBaseUrl.replace(/\/+$/, '');

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('浏览器不支持 WebGL2，无法渲染 Live2D 陪看伴侣');
    }
    this.gl = gl;
    this.progTex = createProgram(gl, VS_TEX, FS_TEX);
    this.uTexLoc = gl.getUniformLocation(this.progTex, 'u_tex');
    this.uOpacityLoc = gl.getUniformLocation(this.progTex, 'u_opacity');
    this.uMaskModeLoc = gl.getUniformLocation(this.progTex, 'u_maskMode');

    window.addEventListener('pointermove', this.handlePointerMove, { passive: true });
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    void this.init(options.onReady, options.onError);
  }

  private async init(onReady?: () => void, onError?: (err: Error) => void): Promise<void> {
    try {
      const resp = await fetch(`${this.assetBaseUrl}/model_manifest.json`);
      if (!resp.ok) {
        throw new Error(`加载 Live2D 模型清单失败 (HTTP ${resp.status})`);
      }
      const manifest = (await resp.json()) as ModelManifest;
      if (this.destroyed) return;
      this.manifest = manifest;

      const loadedLayers = await Promise.all(
        manifest.layers.map(async (meta) => {
          const tex = await this.loadImageTexture(`${this.assetBaseUrl}/${meta.src}`);
          return { meta, tex };
        })
      );
      if (this.destroyed) {
        for (const { tex } of loadedLayers) {
          this.gl.deleteTexture(tex);
        }
        return;
      }

      for (const { meta, tex } of loadedLayers) {
        this.layers.push(this.buildLayerMesh(meta, tex));
      }

      this.ready = true;
      this.resizeCanvas();
      onReady?.();
      if (!this.paused && !document.hidden) {
        this.startLoop();
      }
    } catch (err) {
      if (!this.destroyed) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }

  private loadImageTexture(src: string): Promise<WebGLTexture> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (this.destroyed) {
          reject(new Error('Engine destroyed'));
          return;
        }
        const gl = this.gl;
        const tex = gl.createTexture();
        if (!tex) {
          reject(new Error('Failed to create WebGL texture'));
          return;
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        resolve(tex);
      };
      img.onerror = () => reject(new Error(`无法加载纹理: ${src}`));
      img.src = src;
    });
  }

  private buildLayerMesh(layerMeta: ManifestLayer, texture: WebGLTexture): LayerMesh {
    const gl = this.gl;
    const cols = layerMeta.gridCols || 8;
    const rows = layerMeta.gridRows || 8;
    const numVerts = (cols + 1) * (rows + 1);

    const basePos = new Float32Array(numVerts * 2);
    const uv = new Float32Array(numVerts * 2);
    const dynPos = new Float32Array(numVerts * 2);

    let vi = 0;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      const y = layerMeta.y + v * layerMeta.h;
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const x = layerMeta.x + u * layerMeta.w;
        basePos[vi * 2] = x;
        basePos[vi * 2 + 1] = y;
        uv[vi * 2] = u;
        uv[vi * 2 + 1] = v;
        vi++;
      }
    }

    const triIndices = new Uint16Array(cols * rows * 6);
    let ti = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * (cols + 1) + c;
        const i1 = i0 + 1;
        const i2 = i0 + (cols + 1);
        const i3 = i2 + 1;
        triIndices[ti++] = i0;
        triIndices[ti++] = i2;
        triIndices[ti++] = i1;
        triIndices[ti++] = i1;
        triIndices[ti++] = i2;
        triIndices[ti++] = i3;
      }
    }

    const vao = gl.createVertexArray();
    const posBuf = gl.createBuffer();
    const uvBuf = gl.createBuffer();
    const triBuf = gl.createBuffer();
    if (!vao || !posBuf || !uvBuf || !triBuf) {
      throw new Error('Failed to allocate WebGL buffers');
    }

    gl.bindVertexArray(vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dynPos.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triIndices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    return {
      meta: layerMeta,
      texture,
      numVerts,
      basePos,
      uv,
      dynPos,
      vao,
      posBuf,
      uvBuf,
      triBuf,
      triCount: triIndices.length,
    };
  }

  public setExpression(name: NekoExpression): void {
    const safeName: NekoExpression = isNekoExpression(name) ? name : 'default';
    this.activeExprName = safeName;
    this.targetExpr = { ...EXPRESSION_PRESETS[safeName] };
    // Lively spring nudges tuned per expression so every transition feels alive
    if (safeName === 'surprised') {
      this.springs.ahoge.v += 3.0;
      this.springs.earL.v += 2.1;
      this.springs.earR.v -= 2.1;
      this.springs.tail.v += 1.8;
    } else if (safeName === 'happy' || safeName === 'winkR') {
      this.springs.ahoge.v += 2.3;
      this.springs.earL.v += 1.6;
      this.springs.earR.v -= 1.6;
      this.springs.tail.v += 2.2;
    } else if (safeName === 'cat') {
      this.springs.earL.v += 1.4;
      this.springs.earR.v -= 1.4;
      this.springs.tail.v += 1.6;
    } else if (safeName === 'puff' || safeName === 'shy') {
      this.springs.earL.v -= 1.5;
      this.springs.earR.v += 1.5;
      this.springs.bangsC.v += 0.9;
    } else if (safeName === 'sleepy') {
      this.springs.ahoge.v -= 0.8;
    }
  }

  public setIdlePose(pose: IdleAttentionPose | null): void {
    if (!pose) {
      this.idlePoseTarget = { tiltZ: 0, lookX: 0, lookY: 0 };
      return;
    }
    this.idlePoseTarget = {
      tiltZ: Math.max(-12, Math.min(12, Number.isFinite(pose.tiltZ) ? pose.tiltZ : 0)),
      lookX: Math.max(-1, Math.min(1, Number.isFinite(pose.lookX) ? pose.lookX : 0)),
      lookY: Math.max(-1, Math.min(1, Number.isFinite(pose.lookY) ? pose.lookY : 0)),
    };
  }

  public getExpression(): NekoExpression {
    return this.activeExprName;
  }

  /**
   * Drive real-time mouth openness (0..1) and optional vowel shape (-1..1).
   */
  public setLipSyncLevel(level: number, form?: number): void {
    this.lipSyncTarget = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
    if (typeof form === 'number' && Number.isFinite(form)) {
      this.lipFormTarget = Math.max(-1, Math.min(1, form));
    }
  }

  /**
   * Gentle simulated mouth cadence when muted or speaking without audio waveform.
   */
  public setSimulatedSpeaking(active: boolean): void {
    this.simulatedSpeaking = active;
    if (!active && this.lipSyncTarget <= 0.01) {
      this.lipSyncTarget = 0;
    }
  }

  public triggerHeadpat(): void {
    this.headpatTimer = 2.4;
    this.springs.ahoge.v += 4.5;
    this.springs.earL.v += 2.6;
    this.springs.earR.v -= 2.6;
    this.springs.tail.v += 3.0;
    this.spawnHeadpatSparkles();
  }

  public setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.stopLoop();
    } else if (this.ready && !document.hidden) {
      this.startLoop();
    }
  }

  public resize(): void {
    this.resizeCanvas();
  }

  private spawnHeadpatSparkles(): void {
    if (!this.fxCanvas) return;
    const w = this.fxCanvas.width || this.canvas.width;
    const h = this.fxCanvas.height || this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.24;
    const colors = ['#f9a8d4', '#c4b5fd', '#fde68a', '#7dd3fc'];
    for (let i = 0; i < 16; i++) {
      const ang = (Math.PI * 2 * i) / 16 + (Math.random() - 0.5) * 0.35;
      const spd = 60 + Math.random() * 115;
      this.sparkles.push({
        x: cx + (Math.random() - 0.5) * w * 0.24,
        y: cy + (Math.random() - 0.5) * h * 0.12,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 40,
        size: 5 + Math.random() * 7,
        life: 1.0,
        color: colors[i % colors.length],
      });
    }
  }

  private renderSparkles(dt: number): void {
    if (!this.fxCanvas || !this.fxCtx) return;
    const ctx = this.fxCtx;
    const w = this.fxCanvas.width;
    const h = this.fxCanvas.height;
    ctx.clearRect(0, 0, w, h);
    if (this.sparkles.length === 0) return;

    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      const p = this.sparkles[i];
      p.life -= dt * 0.9;
      if (p.life <= 0) {
        this.sparkles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 85 * dt;

      const r = p.size * p.life;
      ctx.save();
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.quadraticCurveTo(p.x, p.y, p.x + r * 0.72, p.y);
      ctx.quadraticCurveTo(p.x, p.y, p.x, p.y + r);
      ctx.quadraticCurveTo(p.x, p.y, p.x - r * 0.72, p.y);
      ctx.quadraticCurveTo(p.x, p.y, p.x, p.y - r);
      ctx.fill();
      ctx.restore();
    }
  }

  private resizeCanvas(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.gl.viewport(0, 0, w, h);
    }
    if (this.fxCanvas && (this.fxCanvas.width !== w || this.fxCanvas.height !== h)) {
      this.fxCanvas.width = w;
      this.fxCanvas.height = h;
    }
  }

  private computeLayerOpacity(role: string): number {
    const P = this.params;
    const eyeSmile = P.ParamEyeSmile;
    const eyeROpen = P.ParamEyeROpen;
    const eyeLOpen = P.ParamEyeLOpen;
    const mouthOpen = P.ParamMouthOpenY;
    const catMouth = P.ParamCatMouth;

    if (role === 'blush') return Math.max(0, Math.min(1, P.ParamBlush));
    if (role === 'fx_star_r' || role === 'fx_star_l') return 0.9;

    if (role === 'eye_closed_r') {
      const blinkClose = Math.max(0, Math.min(1, (0.26 - eyeROpen) / 0.2));
      return Math.max(eyeSmile, blinkClose);
    }
    if (
      role === 'eye_sclera_r' ||
      role === 'eye_iris_r' ||
      role === 'eye_hi_r' ||
      role === 'eye_ulash_r' ||
      role === 'eye_llash_r'
    ) {
      const openVis = Math.max(0, Math.min(1, (eyeROpen - 0.07) / 0.19));
      return openVis * (1.0 - Math.min(1, eyeSmile * 1.18));
    }

    if (role === 'eye_closed_l') {
      const blinkClose = Math.max(0, Math.min(1, (0.26 - eyeLOpen) / 0.2));
      return Math.max(eyeSmile, blinkClose);
    }
    if (
      role === 'eye_sclera_l' ||
      role === 'eye_iris_l' ||
      role === 'eye_hi_l' ||
      role === 'eye_ulash_l' ||
      role === 'eye_llash_l'
    ) {
      const openVis = Math.max(0, Math.min(1, (eyeLOpen - 0.07) / 0.19));
      return openVis * (1.0 - Math.min(1, eyeSmile * 1.18));
    }

    if (role === 'mouth_open') return Math.max(0, Math.min(1, (mouthOpen - 0.06) / 0.16));
    if (role === 'mouth_cat') {
      const closedAmt = 1.0 - Math.max(0, Math.min(1, (mouthOpen - 0.04) / 0.14));
      return closedAmt * catMouth;
    }
    if (role === 'mouth_closed') {
      const closedAmt = 1.0 - Math.max(0, Math.min(1, (mouthOpen - 0.04) / 0.14));
      return closedAmt * (1.0 - catMouth);
    }

    return 1.0;
  }

  private updateLayerVertices(
    layer: LayerMesh,
    vt: { scaleX: number; scaleY: number; offsetX: number; offsetY: number }
  ): void {
    const manifest = this.manifest;
    if (!manifest) return;

    const { meta, basePos, uv, dynPos, numVerts } = layer;
    const role = meta.role;
    const P = this.params;
    const S = this.springs;
    const t = this.time;
    const phys = this.physicsStrength;

    const headPx = manifest.headPivot.x;
    const headPy = manifest.headPivot.y;
    const bodyPx = manifest.bodyPivot.x;
    const bodyPy = manifest.bodyPivot.y;

    const ax = P.ParamAngleX / 30.0;
    const ay = P.ParamAngleY / 30.0;
    const azRad = (P.ParamAngleZ * Math.PI) / 180.0;
    const bx = P.ParamBodyAngleX / 10.0;
    const bzRad = (P.ParamBodyAngleZ * Math.PI) / 180.0;
    const breath = P.ParamBreath;
    const breathLift = (breath - 0.5) * 9.0;
    const cheekPuff = P.ParamCheekPuff || 0;

    const HEAD_BASE_X = 10.0;
    const HEAD_BASE_Y = 7.5;

    const isHeadPart = HEAD_ROLES.has(role);
    const isUpperBody = UPPER_BODY_ROLES.has(role);
    const isBackHair =
      role === 'hair_back_r' || role === 'hair_back_l' || role === 'hair_back_c';
    const isLeg = role === 'leg_r' || role === 'leg_l';
    const isFX = role === 'fx_star_r' || role === 'fx_star_l';

    const px = meta.pivotX;
    const py = meta.pivotY;
    const { scaleX, scaleY, offsetX, offsetY } = vt;

    for (let i = 0; i < numVerts; i++) {
      let x = basePos[i * 2];
      let y = basePos[i * 2 + 1];
      const u = uv[i * 2];
      const v = uv[i * 2 + 1];

      if (role === 'face') {
        const dx = (x - headPx) / 135.0;
        const dy = (y - 310.0) / 140.0;
        const sphereShift = HEAD_BASE_X + 3.0 * Math.max(0, 1.0 - dx * dx);
        x += ax * sphereShift;
        const cheekBand = Math.exp(-Math.pow((y - 360) / 48, 2));
        x += dx * (P.ParamEyeSmile * 3.5 + cheekPuff * 13.0) * cheekBand;
        y -= ay * (HEAD_BASE_Y + 3.0 * Math.max(0, 1.0 - dy * dy));
        y += Math.abs(dx) * ay * 3.0;
      } else if (role === 'neck_shadow') {
        x += ax * 8.0;
        y -= ay * 6.0 - breathLift * 0.8;
      } else if (role === 'nose') {
        x += ax * 18.5;
        y -= ay * 12.5;
      } else if (role === 'blush') {
        x += ax * 14.5 + (u - 0.5) * cheekPuff * 12.0;
        y -= ay * 10.0;
      } else if (role === 'bangs_shadow') {
        const w = v * v;
        x += ax * (HEAD_BASE_X + 3.5) + S.bangsC.x * 16.0 * w * phys;
        y -= ay * (HEAD_BASE_Y + 2.0);
      } else if (role === 'brow_r' || role === 'brow_l') {
        const isR = role === 'brow_r';
        const bY = isR ? P.ParamBrowRY : P.ParamBrowLY;
        y += -bY * 13.0 - P.ParamEyeSmile * 4.0;
        const tilt = (isR ? -1 : 1) * bY * 0.085;
        [x, y] = rot2d(x, y, px, py, tilt);
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.07;
        x = px + (x - px) * foreshorten + ax * 14.5;
        y -= ay * 10.5;
      } else if (role === 'eye_sclera_r' || role === 'eye_sclera_l') {
        const isR = role === 'eye_sclera_r';
        const open = isR ? P.ParamEyeROpen : P.ParamEyeLOpen;
        const closeAmt = 1.0 - Math.min(1.0, open);
        const wideAmt = Math.max(0.0, open - 1.0);
        y += closeAmt * (34.0 * (1.0 - v) - 4.0 * v) - wideAmt * 6.5 * (1.0 - v);
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.08;
        x = px + (x - px) * foreshorten + ax * 15.0;
        y -= ay * 10.5;
      } else if (role === 'eye_iris_r' || role === 'eye_iris_l') {
        const isR = role === 'eye_iris_r';
        const open = isR ? P.ParamEyeROpen : P.ParamEyeLOpen;
        const closeAmt = 1.0 - Math.min(1.0, open);
        const gazeX = P.ParamEyeBallX * 8.2;
        const clampedY = Math.max(-0.7, Math.min(0.4, P.ParamEyeBallY));
        const gazeY = -clampedY * 5.0 + closeAmt * 4.5;
        const irisScale = 1.0 - Math.max(0, open - 1.0) * 0.28;
        x = px + (x - px) * irisScale + gazeX;
        y = py + (y - py) * irisScale + gazeY;
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.06;
        x = px + (x - px) * foreshorten + ax * 15.5;
        y -= ay * 10.8;
      } else if (role === 'eye_hi_r' || role === 'eye_hi_l') {
        const isR = role === 'eye_hi_r';
        const open = isR ? P.ParamEyeROpen : P.ParamEyeLOpen;
        const closeAmt = 1.0 - Math.min(1.0, open);
        const clampedY = Math.max(-0.7, Math.min(0.4, P.ParamEyeBallY));
        x += P.ParamEyeBallX * 8.5 + S.eyeHiX.x * 3.5 * phys;
        y += -clampedY * 5.2 + closeAmt * 4.5 + S.eyeHiY.x * 3.0 * phys;
        const shimmer = 1.0 + 0.05 * Math.sin(t * 5.2 + (isR ? 0 : 1.2));
        x = px + (x - px) * shimmer + ax * 15.8;
        y = py + (y - py) * shimmer - ay * 10.8;
      } else if (role === 'eye_ulash_r' || role === 'eye_ulash_l') {
        const isR = role === 'eye_ulash_r';
        const open = isR ? P.ParamEyeROpen : P.ParamEyeLOpen;
        const closeAmt = 1.0 - Math.min(1.0, open);
        const wideAmt = Math.max(0.0, open - 1.0);
        const archCenter = 1.0 - Math.pow((u - 0.5) * 2.0, 2);
        y += closeAmt * (23.5 + archCenter * 5.5) - wideAmt * (6.0 + archCenter * 2.5);
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.08;
        x = px + (x - px) * foreshorten + ax * 15.0;
        y -= ay * 10.5;
      } else if (role === 'eye_llash_r' || role === 'eye_llash_l') {
        const isR = role === 'eye_llash_r';
        const open = isR ? P.ParamEyeROpen : P.ParamEyeLOpen;
        const closeAmt = 1.0 - Math.min(1.0, open);
        y -= closeAmt * 4.0;
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.08;
        x = px + (x - px) * foreshorten + ax * 15.0;
        y -= ay * 10.5;
      } else if (role === 'eye_closed_r' || role === 'eye_closed_l') {
        const isR = role === 'eye_closed_r';
        const smileBounce =
          P.ParamEyeSmile * Math.sin(t * 7.0) * 1.1 * (this.headpatTimer > 0 ? 1 : 0);
        const foreshorten = 1.0 + (isR ? ax : -ax) * 0.08;
        x = px + (x - px) * foreshorten + ax * 15.0;
        y -= ay * 10.5 - smileBounce;
      } else if (role === 'mouth_closed' || role === 'mouth_cat') {
        const form = P.ParamMouthForm;
        const dx = x - px;
        const puffScale = 1.0 - cheekPuff * 0.28;
        x = px + dx * (1.0 + form * 0.22) * puffScale + ax * 16.5;
        y -= Math.abs(dx) * form * 0.16 + ay * 11.5;
      } else if (role === 'mouth_open') {
        const openY = Math.max(0.08, P.ParamMouthOpenY);
        const form = P.ParamMouthForm;
        const sx = 0.78 + form * 0.26 + openY * 0.16;
        const sy = 0.2 + openY * 0.92;
        x = px + (x - px) * sx + ax * 16.5;
        y = py - 8 + (y - (py - 8)) * sy - ay * 11.5;
      } else if (role === 'hair_crown') {
        x += ax * HEAD_BASE_X;
        y -= ay * HEAD_BASE_Y;
      } else if (role === 'ahoge') {
        const w = Math.pow(1.0 - v, 1.5);
        const ang = (S.ahoge.x * 0.26 + Math.sin(t * 2.6) * 0.035) * phys;
        [x, y] = rot2d(x, y, px, py, ang * w);
        x += ax * HEAD_BASE_X;
        y -= ay * HEAD_BASE_Y;
      } else if (role === 'bangs_c' || role === 'bangs_r' || role === 'bangs_l') {
        const sw =
          role === 'bangs_c' ? S.bangsC.x : role === 'bangs_r' ? S.bangsR.x : S.bangsL.x;
        const tipW = Math.pow(Math.max(0, (v - 0.18) / 0.82), 1.65);
        x += ax * (HEAD_BASE_X + 5.0 * v) + sw * 22.0 * tipW * phys;
        y += Math.abs(sw) * 3.0 * tipW * phys - ay * (HEAD_BASE_Y + 3.0 * v);
      } else if (role === 'star_hair') {
        const charmW = Math.max(0, (v - 0.45) / 0.55);
        x += S.starHair.x * 22.0 * charmW * charmW * phys;
        [x, y] = rot2d(x, y, px, py, S.starHair.x * 0.05 * phys);
        x += ax * (HEAD_BASE_X - 1.0);
        y -= ay * (HEAD_BASE_Y - 1.0);
      } else if (role === 'ear_r' || role === 'ear_l') {
        const isR = role === 'ear_r';
        const sp = isR ? S.earR.x : S.earL.x;
        const twitch = isR
          ? this.earTwitchSide < 0
            ? this.earTwitchVal
            : 0
          : this.earTwitchSide > 0
            ? this.earTwitchVal
            : 0;
        const patWiggle =
          this.headpatTimer > 0 ? Math.sin(t * 16.0 + (isR ? 0 : 1.5)) * 0.08 : 0;
        const ang = sp * 0.1 * phys + (isR ? -1 : 1) * (twitch * 0.2 + patWiggle);
        [x, y] = rot2d(x, y, px, py, ang);
        x += ax * (HEAD_BASE_X - 5.0);
        y -= ay * (HEAD_BASE_Y - 4.0);
      } else if (role === 'bun_r' || role === 'bun_l') {
        const isR = role === 'bun_r';
        const sp = isR ? S.earR.x : S.earL.x;
        [x, y] = rot2d(x, y, px, py, sp * 0.045 * phys);
        x += ax * (HEAD_BASE_X - 7.0);
        y -= ay * (HEAD_BASE_Y - 6.0);
      } else if (role === 'hair_side_r' || role === 'hair_side_l') {
        const isR = role === 'hair_side_r';
        const s1 = isR ? S.sideHairR1.x : S.sideHairL1.x;
        const s2 = isR ? S.sideHairR2.x : S.sideHairL2.x;
        const wave = Math.sin(t * 2.1 + v * 2.8 + (isR ? 0 : 1.4)) * 6.5 * this.windStrength;
        const w1 = Math.pow(v, 1.35);
        const w2 = Math.pow(v, 2.3);
        x += (s1 * 34.0 * w1 + s2 * 28.0 * w2 + wave * w1) * phys;
        y += Math.abs(s1) * 4.0 * w2 * phys;
        const headFollow = 1.0 - v * 0.65;
        x += ax * (HEAD_BASE_X - 1.5) * headFollow;
        y -= ay * (HEAD_BASE_Y - 1.0) * headFollow;
      } else if (isBackHair) {
        const sp =
          role === 'hair_back_r'
            ? S.backHairR.x
            : role === 'hair_back_l'
              ? S.backHairL.x
              : S.backHairC.x;
        const phase = role === 'hair_back_r' ? 0.0 : role === 'hair_back_l' ? 1.8 : 0.9;
        const breeze = Math.sin(t * 1.7 + v * 3.2 + phase) * 13.0 * this.windStrength;
        const w = Math.pow(v, 1.5);
        x -= ax * 14.0 * (1.0 - v * 0.35);
        y += ay * 9.0 * (1.0 - v * 0.35);
        x += (sp * 50.0 + breeze) * w * phys;
        const flare =
          (role === 'hair_back_r' ? -1 : role === 'hair_back_l' ? 1 : 0) *
          (breath * 5.0 + Math.abs(sp) * 10.0 * phys);
        x += flare * w;
        y += breathLift * (1.0 - v * 0.6);
      } else if (role === 'torso') {
        const chestBell = Math.exp(-Math.pow((v - 0.42) / 0.28, 2));
        x = px + (x - px) * (1.0 + (breath - 0.5) * 0.022 * chestBell);
        y += breathLift * (1.0 - v * 0.85);
      } else if (role === 'arm_r' || role === 'arm_l') {
        const isR = role === 'arm_r';
        const sp = isR ? S.sleeveR.x : S.sleeveL.x;
        const idleSwing = Math.sin(t * 1.55 + (isR ? 0 : 0.7)) * 0.018;
        const armAng = (isR ? -1 : 1) * (breath - 0.5) * 0.024 + sp * 0.065 * phys + idleSwing;
        [x, y] = rot2d(x, y, px, py, armAng);
        const hemW = Math.pow(Math.max(0, (v - 0.38) / 0.62), 1.6);
        x +=
          (sp * 20.0 + Math.sin(t * 2.2 + v * 2.5) * 5.5 * this.windStrength) * hemW * phys;
        y += breathLift * 0.9;
      } else if (role === 'ribbon_r' || role === 'ribbon_l') {
        const isR = role === 'ribbon_r';
        const sp = isR ? S.ribbonR.x : S.ribbonL.x;
        const armSp = isR ? S.sleeveR.x : S.sleeveL.x;
        const w = Math.pow(v, 1.35);
        const breeze =
          Math.sin(t * 2.0 + v * 3.0 + (isR ? 0.4 : 2.1)) * 15.0 * this.windStrength;
        x += (sp * 58.0 + armSp * 14.0 + breeze) * w * phys;
        y += breathLift * 0.7 - Math.abs(sp) * 7.0 * w * phys;
      } else if (role === 'skirt_front' || role === 'skirt_base') {
        const w = Math.pow(v, 1.45);
        const sway =
          (S.skirt.x * 22.0 + Math.sin(t * 1.9 + u * 3.5) * 5.5 * this.windStrength) * w * phys;
        x += sway;
        x = px + (x - px) * (1.0 + (breath - 0.5) * 0.022 * w);
        y += breathLift * 0.35 * (1.0 - v * 0.5);
      } else if (role === 'skirt_side_r' || role === 'skirt_side_l') {
        const isR = role === 'skirt_side_r';
        const sp = isR ? S.ribbonR.x : S.ribbonL.x;
        const tipW = Math.pow(Math.max(0, (v - 0.35) / 0.65), 1.75);
        const breeze =
          Math.sin(t * 1.85 + v * 2.6 + (isR ? 0 : 1.5)) * 7.5 * this.windStrength;
        x += (sp * 20.0 + S.skirt.x * 10.0 + breeze) * tipW * phys;
        y += breathLift * 0.35;
      } else if (role === 'tail') {
        const patBoost = this.headpatTimer > 0 ? 2.1 : 1.0;
        const wagFreq = 2.1 * patBoost;
        const wagAmp = (32.0 + (this.headpatTimer > 0 ? 24.0 : 0.0)) * Math.max(0.35, phys);
        const w = Math.pow(v, 1.35);
        x += Math.sin(t * wagFreq - v * 2.5) * wagAmp * w + S.tail.x * 52.0 * w * phys;
        y += Math.cos(t * wagFreq - v * 2.0) * 7.5 * w * phys;
      } else if (isLeg) {
        const hipFollow = Math.pow(1.0 - v, 1.35);
        x += bx * 12.0 * hipFollow;
        y += breathLift * 0.2 * hipFollow;
      } else if (isFX) {
        const isR = role === 'fx_star_r';
        const ph = isR ? 0.0 : 2.3;
        const floatY = Math.sin(t * 1.85 + ph) * 20.0;
        const floatX = Math.cos(t * 1.25 + ph) * 9.0;
        const pulse =
          1.0 + 0.08 * Math.sin(t * 3.4 + ph) + (this.headpatTimer > 0 ? 0.14 : 0);
        const spin =
          Math.sin(t * 1.2 + ph) * 0.12 +
          (this.headpatTimer > 0 ? Math.sin(t * 8.0) * 0.18 : 0);
        x = px + (x - px) * pulse;
        y = py + (y - py) * pulse;
        [x, y] = rot2d(x, y, px, py, spin);
        x += floatX - ax * 14.0;
        y += floatY + ay * 10.0;
      }

      if (isHeadPart) {
        const zWeight =
          role === 'hair_side_r' || role === 'hair_side_l' ? 1.0 - v * 0.45 : 1.0;
        [x, y] = rot2d(x, y, headPx, headPy, azRad * zWeight);
        y += breathLift;
      } else if (isBackHair) {
        [x, y] = rot2d(x, y, headPx, headPy, azRad * 0.42 * (1.0 - v * 0.7));
      }

      if (isHeadPart || isUpperBody || isBackHair) {
        const bw = isBackHair ? 1.0 - v * 0.45 : 1.0;
        [x, y] = rot2d(x, y, bodyPx, bodyPy, bzRad * bw);
        x += bx * 18.0 * bw;
      }

      dynPos[i * 2] = x * scaleX + offsetX;
      dynPos[i * 2 + 1] = -(y * scaleY + offsetY);
    }

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, layer.posBuf);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, dynPos);
  }

  private stepSimulation(dt: number): void {
    this.time += dt;
    const t = this.time;
    const P = this.params;

    if (this.headpatTimer > 0) {
      this.headpatTimer = Math.max(0, this.headpatTimer - dt);
    }

    const exprRate = 1.0 - Math.exp(-10.0 * dt);
    const goal: ExpressionValues =
      this.headpatTimer > 0
        ? {
            eyeROpen: 0.0,
            eyeLOpen: 0.0,
            eyeSmile: 1.0,
            browRY: 0.4,
            browLY: 0.4,
            mouthOpen: 0.28,
            mouthForm: 0.75,
            catMouth: 0.0,
            cheekPuff: 0.0,
            blush: 0.95,
          }
        : this.targetExpr;

    (Object.keys(this.currentExpr) as Array<keyof ExpressionValues>).forEach((k) => {
      this.currentExpr[k] += (goal[k] - this.currentExpr[k]) * exprRate;
    });

    const mRate = 1.0 - Math.exp(-7.0 * dt);
    this.smoothMouseX += (this.mouseNX - this.smoothMouseX) * mRate;
    this.smoothMouseY += (this.mouseNY - this.smoothMouseY) * mRate;

    // Auto-blink
    let blinkMult = 1.0;
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && !this.blinkActive) {
      this.blinkActive = true;
      this.blinkPhase = 0;
      this.blinkDouble = Math.random() < 0.22;
    }
    if (this.blinkActive) {
      this.blinkPhase += dt / 0.19;
      if (this.blinkPhase >= 1.0) {
        if (this.blinkDouble) {
          this.blinkDouble = false;
          this.blinkPhase = 0;
        } else {
          this.blinkActive = false;
          this.blinkTimer = 2.4 + Math.random() * 3.6;
        }
      } else {
        blinkMult = 1.0 - Math.sin(this.blinkPhase * Math.PI);
      }
    }

    // Cat-ear twitch
    this.earTwitchTimer -= dt;
    if (this.earTwitchTimer <= 0) {
      this.earTwitchSide = Math.random() < 0.5 ? -1 : 1;
      this.earTwitchVal = 1.0;
      this.earTwitchTimer = 3.5 + Math.random() * 5.0;
    }
    if (this.earTwitchVal > 0.001) {
      this.earTwitchVal *= Math.exp(-11.0 * dt);
    } else {
      this.earTwitchVal = 0;
    }

    // Smooth real-time lip-sync or muted speaking cadence
    let desiredLipOpen = this.lipSyncTarget;
    let desiredLipForm = this.lipFormTarget;
    if (desiredLipOpen <= 0.01 && this.simulatedSpeaking) {
      const phrase = 0.5 + 0.5 * Math.sin(t * 2.1);
      const syllable = Math.pow(
        Math.max(0, Math.sin(t * 10.5) * 0.65 + Math.sin(t * 15.2) * 0.35),
        1.35
      );
      desiredLipOpen = phrase > 0.18 ? Math.min(0.85, syllable * 0.85) : 0.05;
      desiredLipForm = Math.sin(t * 4.5) * 0.55 + 0.1;
    } else if (desiredLipOpen > 0.05) {
      desiredLipForm = Math.sin(t * 5.4) * 0.42 + 0.12;
    }

    const lipRate = 1.0 - Math.exp(-24.0 * dt);
    this.prevLipSyncSmooth = this.lipSyncSmooth;
    this.lipSyncSmooth += (desiredLipOpen - this.lipSyncSmooth) * lipRate;
    this.lipFormSmooth += (desiredLipForm - this.lipFormSmooth) * (1.0 - Math.exp(-14.0 * dt));

    const poseRate = 1.0 - Math.exp(-4.5 * dt);
    this.idlePoseCurrent.tiltZ += (this.idlePoseTarget.tiltZ - this.idlePoseCurrent.tiltZ) * poseRate;
    this.idlePoseCurrent.lookX += (this.idlePoseTarget.lookX - this.idlePoseCurrent.lookX) * poseRate;
    this.idlePoseCurrent.lookY += (this.idlePoseTarget.lookY - this.idlePoseCurrent.lookY) * poseRate;

    // Idle sway + lively RMS-coupled speaking head nod / tilt / ear-bounce motion
    const speakMotion = computeSpeakingHeadMotion(t, this.lipSyncSmooth, this.prevLipSyncSmooth);
    if (speakMotion.earImpulse > 0) {
      this.springs.earL.v += speakMotion.earImpulse * 0.45;
      this.springs.earR.v -= speakMotion.earImpulse * 0.45;
    }
    if (speakMotion.ahogeImpulse > 0) {
      this.springs.ahoge.v += speakMotion.ahogeImpulse * 0.45;
    }

    P.ParamBreath = 0.5 + 0.5 * Math.sin(t * 1.95);
    const idleX = Math.sin(t * 0.85) * 3.8 + this.idlePoseCurrent.lookX * 9.5;
    const idleY = Math.sin(t * 0.62 + 1.1) * 2.6 + this.idlePoseCurrent.lookY * 6.5;
    const idleZ = Math.sin(t * 0.72 + 0.4) * 3.2 + this.idlePoseCurrent.tiltZ;
    const patTilt = this.headpatTimer > 0 ? Math.sin(t * 5.2) * 7.5 : 0;

    P.ParamAngleX = Math.max(-30, Math.min(30, this.smoothMouseX * 20.0 + idleX + speakMotion.angleX));
    P.ParamAngleY = Math.max(-30, Math.min(30, -this.smoothMouseY * 16.0 + idleY + speakMotion.angleY));
    P.ParamAngleZ = Math.max(-30, Math.min(30, this.smoothMouseX * 7.5 + idleZ + speakMotion.angleZ + patTilt));

    P.ParamBodyAngleX = Math.max(
      -10,
      Math.min(10, this.smoothMouseX * 4.5 + Math.sin(t * 0.72) * 1.4 + speakMotion.bodyX)
    );
    P.ParamBodyAngleZ = Math.max(
      -10,
      Math.min(10, this.smoothMouseX * 3.0 + Math.sin(t * 0.65) * 1.2 + speakMotion.bodyZ)
    );

    P.ParamEyeBallX = Math.max(-1, Math.min(1, this.smoothMouseX * 0.85 + this.idlePoseCurrent.lookX * 0.45));
    P.ParamEyeBallY = Math.max(-1, Math.min(1, -this.smoothMouseY * 0.75 + this.idlePoseCurrent.lookY * 0.35));

    const ce = this.currentExpr;
    P.ParamEyeROpen = ce.eyeROpen * blinkMult;
    P.ParamEyeLOpen = ce.eyeLOpen * blinkMult;
    P.ParamEyeSmile = ce.eyeSmile;
    P.ParamBrowRY = ce.browRY;
    P.ParamBrowLY = ce.browLY;

    const speakingNow = this.lipSyncSmooth > 0.06 || this.simulatedSpeaking;
    P.ParamMouthOpenY = speakingNow ? this.lipSyncSmooth : ce.mouthOpen;
    P.ParamMouthForm = speakingNow ? this.lipFormSmooth : ce.mouthForm;
    P.ParamCatMouth = speakingNow ? 0 : ce.catMouth;
    P.ParamCheekPuff = ce.cheekPuff;
    P.ParamBlush = ce.blush;

    // 12-chain spring physics
    const safeDt = Math.max(dt, 0.008);
    const dAX = (P.ParamAngleX - this.prevAngleX) / safeDt;
    const dAY = (P.ParamAngleY - this.prevAngleY) / safeDt;
    const dAZ = (P.ParamAngleZ - this.prevAngleZ) / safeDt;
    const dBX = (P.ParamBodyAngleX - this.prevBodyX) / safeDt;
    const dBZ = (P.ParamBodyAngleZ - this.prevBodyZ) / safeDt;

    this.prevAngleX = P.ParamAngleX;
    this.prevAngleY = P.ParamAngleY;
    this.prevAngleZ = P.ParamAngleZ;
    this.prevBodyX = P.ParamBodyAngleX;
    this.prevBodyZ = P.ParamBodyAngleZ;

    const headImpulse = (-dAX * 0.005 - dAZ * 0.006) * dt * 60.0;
    const bodyImpulse = (-dBX * 0.013 - dBZ * 0.011) * dt * 60.0;
    const gravityZ = -P.ParamAngleZ / 30.0;
    const bodyTilt = -P.ParamBodyAngleZ / 10.0;

    const S = this.springs;
    S.ahoge.step(gravityZ * 0.75, headImpulse * 1.4 - dAY * 0.003 * dt * 60, dt);
    S.bangsC.step(gravityZ * 0.5, headImpulse * 0.9, dt);
    S.bangsL.step(gravityZ * 0.58, headImpulse * 1.05, dt);
    S.bangsR.step(gravityZ * 0.58, headImpulse * 1.05, dt);

    const sL1 = S.sideHairL1.step(
      gravityZ * 0.72 + bodyTilt * 0.35,
      headImpulse * 1.1 + bodyImpulse * 0.5,
      dt
    );
    S.sideHairL2.step(sL1 * 1.12, (sL1 - S.sideHairL2.x) * 0.08, dt);
    const sR1 = S.sideHairR1.step(
      gravityZ * 0.72 + bodyTilt * 0.35,
      headImpulse * 1.1 + bodyImpulse * 0.5,
      dt
    );
    S.sideHairR2.step(sR1 * 1.12, (sR1 - S.sideHairR2.x) * 0.08, dt);

    S.backHairL.step(gravityZ * 0.42 + bodyTilt * 0.42, headImpulse * 0.75 + bodyImpulse * 0.85, dt);
    S.backHairR.step(gravityZ * 0.42 + bodyTilt * 0.42, headImpulse * 0.75 + bodyImpulse * 0.85, dt);
    S.backHairC.step(gravityZ * 0.32 + bodyTilt * 0.32, headImpulse * 0.6 + bodyImpulse * 0.7, dt);

    S.earL.step(gravityZ * 0.2, headImpulse * 0.85 - dAY * 0.0035 * dt * 60, dt);
    S.earR.step(gravityZ * 0.2, headImpulse * 0.85 - dAY * 0.0035 * dt * 60, dt);
    S.starHair.step(gravityZ * 0.85, headImpulse * 1.2, dt);

    const slL = S.sleeveL.step(bodyTilt * 0.5, bodyImpulse * 1.0, dt);
    const slR = S.sleeveR.step(bodyTilt * 0.5, bodyImpulse * 1.0, dt);
    S.ribbonL.step(slL * 1.15 + bodyTilt * 0.55, bodyImpulse * 1.35, dt);
    S.ribbonR.step(slR * 1.15 + bodyTilt * 0.55, bodyImpulse * 1.35, dt);

    S.skirt.step(bodyTilt * 0.36, bodyImpulse * 0.88, dt);
    S.tail.step(bodyTilt * 0.65, bodyImpulse * 1.3 + headImpulse * 0.22, dt);

    S.eyeHiX.step(0, (P.ParamEyeBallX - this.smoothMouseX) * 0.1 + dAX * 0.001, dt);
    S.eyeHiY.step(0, (-P.ParamEyeBallY + this.smoothMouseY) * 0.1 - dAY * 0.001, dt);
  }

  private getViewTransform(): {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
  } {
    const manifest = this.manifest!;
    const vw = this.canvas.width;
    const vh = this.canvas.height;
    const cw = manifest.canvasWidth;
    const ch = manifest.canvasHeight;

    const fitPixelsPerUnit = (vh / ch) * this.cam.zoom;
    const scaleX = (fitPixelsPerUnit * 2.0) / vw;
    const scaleY = (fitPixelsPerUnit * 2.0) / vh;
    const offsetX = -(cw * 0.5) * scaleX + this.cam.panX * 2.0;
    const offsetY = -(ch * 0.5) * scaleY + this.cam.panY * 2.0;
    return { scaleX, scaleY, offsetX, offsetY };
  }

  private renderFrame(dt: number): void {
    if (!this.manifest) return;
    this.resizeCanvas();
    this.renderSparkles(dt);

    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const vt = this.getViewTransform();
    const visibleLayers: Array<{ layer: LayerMesh; opacity: number }> = [];

    for (const layer of this.layers) {
      const opacity = this.computeLayerOpacity(layer.meta.role);
      if (opacity <= 0.004) continue;
      this.updateLayerVertices(layer, vt);
      visibleLayers.push({ layer, opacity });
    }

    gl.useProgram(this.progTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTexLoc, 0);

    for (const { layer, opacity } of visibleLayers) {
      const id = layer.meta.id;
      const clipTo = layer.meta.clipTo;

      gl.bindVertexArray(layer.vao);
      gl.bindTexture(gl.TEXTURE_2D, layer.texture);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, layer.triBuf);

      const stencilRef = CLIP_STENCIL_IDS[id];
      if (stencilRef) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.ALWAYS, stencilRef, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        gl.stencilMask(0xff);

        gl.colorMask(false, false, false, false);
        gl.uniform1f(this.uMaskModeLoc, 1.0);
        gl.uniform1f(this.uOpacityLoc, 1.0);
        gl.drawElements(gl.TRIANGLES, layer.triCount, gl.UNSIGNED_SHORT, 0);

        gl.colorMask(true, true, true, true);
        gl.disable(gl.STENCIL_TEST);
        gl.uniform1f(this.uMaskModeLoc, 0.0);
        gl.uniform1f(this.uOpacityLoc, opacity);
        gl.drawElements(gl.TRIANGLES, layer.triCount, gl.UNSIGNED_SHORT, 0);
      } else if (clipTo && CLIP_STENCIL_IDS[clipTo]) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, CLIP_STENCIL_IDS[clipTo], 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        gl.uniform1f(this.uMaskModeLoc, 0.0);
        gl.uniform1f(this.uOpacityLoc, opacity);
        gl.drawElements(gl.TRIANGLES, layer.triCount, gl.UNSIGNED_SHORT, 0);
        gl.disable(gl.STENCIL_TEST);
      } else {
        gl.disable(gl.STENCIL_TEST);
        gl.uniform1f(this.uMaskModeLoc, 0.0);
        gl.uniform1f(this.uOpacityLoc, opacity);
        gl.drawElements(gl.TRIANGLES, layer.triCount, gl.UNSIGNED_SHORT, 0);
      }
    }

    gl.bindVertexArray(null);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.destroyed) return;
    this.lastTs = performance.now();
    const tick = (now: number) => {
      if (this.destroyed || this.paused || document.hidden) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.stepSimulation(dt);
      this.renderFrame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopLoop();
    window.removeEventListener('pointermove', this.handlePointerMove);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);

    const gl = this.gl;
    for (const layer of this.layers) {
      gl.deleteTexture(layer.texture);
      gl.deleteBuffer(layer.posBuf);
      gl.deleteBuffer(layer.uvBuf);
      gl.deleteBuffer(layer.triBuf);
      gl.deleteVertexArray(layer.vao);
    }
    this.layers = [];
    gl.deleteProgram(this.progTex);
  }
}
