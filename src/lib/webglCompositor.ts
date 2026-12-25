import type { BlendMode, FitMode, LayerEffects } from '../types';

export interface WebGLLayerDrawItem {
  id: string;
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;
  sourceKey: string;
  mediaWidth: number;
  mediaHeight: number;
  /** Video playback time (or revision counter for overlay canvases). Pass null for static images. */
  frameToken: number | string | null;
  opacity: number;
  blendMode: BlendMode;
  effects?: Partial<LayerEffects>;
  wipeCutoff: number;
  audioPulse: number;
  maxBlurPx: number;
}

export interface WebGLCompositorOptions {
  /** Override for headless/unit tests. */
  getContext?: (
    canvas: HTMLCanvasElement
  ) => WebGLRenderingContext | WebGL2RenderingContext | null;
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

interface TextureRecord {
  texture: WebGLTexture;
  sourceKey: string;
  frameToken: number | string | null;
  width: number;
  height: number;
}

interface UniformLocations {
  u_tex: WebGLUniformLocation | null;
  u_texSize: WebGLUniformLocation | null;
  u_uvScale: WebGLUniformLocation | null;
  u_uvOffset: WebGLUniformLocation | null;
  u_viewportSize: WebGLUniformLocation | null;
  u_offsetPx: WebGLUniformLocation | null;
  u_transformScale: WebGLUniformLocation | null;
  u_rotationRad: WebGLUniformLocation | null;
  u_opacity: WebGLUniformLocation | null;
  u_brightness: WebGLUniformLocation | null;
  u_contrast: WebGLUniformLocation | null;
  u_saturation: WebGLUniformLocation | null;
  u_hueRad: WebGLUniformLocation | null;
  u_invert: WebGLUniformLocation | null;
  u_mirror: WebGLUniformLocation | null;
  u_vignette: WebGLUniformLocation | null;
  u_rgbSplit: WebGLUniformLocation | null;
  u_wipeX: WebGLUniformLocation | null;
  u_blurPx: WebGLUniformLocation | null;
  u_isMultiply: WebGLUniformLocation | null;
  u_flashAlpha: WebGLUniformLocation | null;
}

const VERTEX_SHADER_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec2 v_uv;

uniform sampler2D u_tex;
uniform vec2 u_texSize;
uniform vec2 u_uvScale;
uniform vec2 u_uvOffset;
uniform vec2 u_viewportSize;
uniform vec2 u_offsetPx;
uniform vec2 u_transformScale;
uniform float u_rotationRad;
uniform float u_opacity;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_hueRad;
uniform float u_invert;
uniform float u_mirror;
uniform float u_vignette;
uniform float u_rgbSplit;
uniform float u_wipeX;
uniform float u_blurPx;
uniform float u_isMultiply;
uniform float u_flashAlpha;

vec3 applyHue(vec3 color, float angle) {
  float cosA = cos(angle);
  float sinA = sin(angle);
  vec3 k = vec3(0.57735, 0.57735, 0.57735);
  return color * cosA + cross(k, color) * sinA + k * dot(k, color) * (1.0 - cosA);
}

vec4 sampleTex(vec2 uv) {
  if (u_blurPx <= 0.05) {
    return texture2D(u_tex, uv);
  }
  vec2 stepUv = (u_blurPx / max(u_texSize, vec2(1.0))) * 0.65;
  vec4 acc = texture2D(u_tex, uv) * 0.36;
  acc += texture2D(u_tex, clamp(uv + vec2(stepUv.x, 0.0), 0.0, 1.0)) * 0.16;
  acc += texture2D(u_tex, clamp(uv - vec2(stepUv.x, 0.0), 0.0, 1.0)) * 0.16;
  acc += texture2D(u_tex, clamp(uv + vec2(0.0, stepUv.y), 0.0, 1.0)) * 0.16;
  acc += texture2D(u_tex, clamp(uv - vec2(0.0, stepUv.y), 0.0, 1.0)) * 0.16;
  return acc;
}

void main() {
  if (u_flashAlpha > 0.001) {
    gl_FragColor = vec4(vec3(u_flashAlpha), u_flashAlpha);
    return;
  }
  if (v_uv.x > u_wipeX) {
    discard;
  }
  vec2 safeVp = max(u_viewportSize, vec2(1.0));
  vec2 screenUv = v_uv;
  if (abs(u_offsetPx.x) > 0.01 || abs(u_offsetPx.y) > 0.01 || abs(u_rotationRad) > 0.0001 || abs(u_transformScale.x - 1.0) > 0.0001 || abs(u_transformScale.y - 1.0) > 0.0001) {
    vec2 shiftedPx = (v_uv - 0.5) * safeVp - u_offsetPx;
    float c = cos(u_rotationRad);
    float s = sin(u_rotationRad);
    vec2 rotPx = vec2(shiftedPx.x * c + shiftedPx.y * s, -shiftedPx.x * s + shiftedPx.y * c);
    vec2 localPx = rotPx / max(u_transformScale, vec2(0.0001));
    screenUv = localPx / safeVp + 0.5;
  }
  vec2 mapped = (screenUv - u_uvOffset) / max(u_uvScale, vec2(0.0001));
  if (u_mirror > 0.5) {
    mapped.x = 1.0 - mapped.x;
  }
  if (mapped.x < 0.0 || mapped.x > 1.0 || mapped.y < 0.0 || mapped.y > 1.0) {
    discard;
  }

  vec4 texel = sampleTex(mapped);
  vec3 rgb = texel.rgb;
  if (u_rgbSplit > 0.0001) {
    vec2 d = vec2(u_rgbSplit, 0.0);
    rgb.r = sampleTex(clamp(mapped + d, 0.0, 1.0)).r;
    rgb.b = sampleTex(clamp(mapped - d, 0.0, 1.0)).b;
  }

  rgb *= u_brightness;
  rgb = (rgb - 0.5) * u_contrast + 0.5;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, u_saturation);
  if (abs(u_hueRad) > 0.001) {
    rgb = applyHue(rgb, u_hueRad);
  }
  if (u_invert > 0.5) {
    rgb = vec3(1.0) - rgb;
  }
  if (u_vignette > 0.0001) {
    float dist = length((mapped - 0.5) * 2.0);
    float vig = 1.0 - clamp(u_vignette, 0.0, 1.0) * smoothstep(0.4, 1.414, dist);
    rgb *= vig;
  }
  rgb = clamp(rgb, 0.0, 1.0);

  float a = clamp(texel.a * u_opacity, 0.0, 1.0);
  if (u_isMultiply > 0.5) {
    gl_FragColor = vec4(mix(vec3(1.0), rgb, a), 1.0);
  } else {
    gl_FragColor = vec4(rgb * a, a);
  }
}
`;

function defaultGetContext(
  canvas: HTMLCanvasElement
): WebGLRenderingContext | WebGL2RenderingContext | null {
  const attrs: WebGLContextAttributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'default',
  };
  try {
    const gl2 = canvas.getContext('webgl2', attrs);
    if (gl2) return gl2;
  } catch {
    // fall through to WebGL1
  }
  try {
    return (
      canvas.getContext('webgl', attrs) ||
      (canvas.getContext('experimental-webgl', attrs) as WebGLRenderingContext | null)
    );
  } catch {
    return null;
  }
}

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Lightweight zero-dependency WebGL1/WebGL2 fullscreen-quad compositor.
 *
 * Pre-allocates shaders, vertex buffer, and uniform locations once, reuses GPU textures
 * per layer (never re-uploading unchanged static images or paused videos), handles
 * `webglcontextlost` / `webglcontextrestored`, and signals callers to fall back
 * cleanly to Canvas2D whenever WebGL is unavailable.
 */
export class WebGLCompositor {
  private readonly canvas: HTMLCanvasElement;
  private readonly getContextFn: (
    canvas: HTMLCanvasElement
  ) => WebGLRenderingContext | WebGL2RenderingContext | null;
  private readonly onContextLostCb?: () => void;
  private readonly onContextRestoredCb?: () => void;

  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private uniforms: UniformLocations | null = null;
  private textures = new Map<string, TextureRecord>();
  private failedUploads = new Map<string, string>();
  private activeIdsScratch = new Set<string>();
  private contextLost = false;
  private ready = false;
  private disposed = false;

  private readonly handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.ready = false;
    this.textures.clear();
    this.failedUploads.clear();
    this.program = null;
    this.quadBuffer = null;
    this.uniforms = null;
    this.onContextLostCb?.();
  };

  private readonly handleContextRestored = () => {
    if (this.disposed) return;
    this.contextLost = false;
    this.initPipeline();
    if (this.ready) {
      this.onContextRestoredCb?.();
    }
  };

  constructor(canvas: HTMLCanvasElement, options?: WebGLCompositorOptions) {
    this.canvas = canvas;
    this.getContextFn = options?.getContext ?? defaultGetContext;
    this.onContextLostCb = options?.onContextLost;
    this.onContextRestoredCb = options?.onContextRestored;

    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
      canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    }

    this.initPipeline();
  }

  public isAvailable(): boolean {
    return this.ready && !this.contextLost && !this.disposed && this.gl !== null;
  }

  public isContextLost(): boolean {
    return this.contextLost;
  }

  public getTextureCount(): number {
    return this.textures.size;
  }

  private initPipeline(): void {
    this.ready = false;
    const gl = this.getContextFn(this.canvas);
    if (!gl) {
      this.gl = null;
      return;
    }
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      return;
    }

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(program, 'a_pos');
    if (posLoc < 0) {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      return;
    }

    gl.useProgram(program);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    this.program = program;
    this.quadBuffer = buffer;
    this.uniforms = {
      u_tex: gl.getUniformLocation(program, 'u_tex'),
      u_texSize: gl.getUniformLocation(program, 'u_texSize'),
      u_uvScale: gl.getUniformLocation(program, 'u_uvScale'),
      u_uvOffset: gl.getUniformLocation(program, 'u_uvOffset'),
      u_viewportSize: gl.getUniformLocation(program, 'u_viewportSize'),
      u_offsetPx: gl.getUniformLocation(program, 'u_offsetPx'),
      u_transformScale: gl.getUniformLocation(program, 'u_transformScale'),
      u_rotationRad: gl.getUniformLocation(program, 'u_rotationRad'),
      u_opacity: gl.getUniformLocation(program, 'u_opacity'),
      u_brightness: gl.getUniformLocation(program, 'u_brightness'),
      u_contrast: gl.getUniformLocation(program, 'u_contrast'),
      u_saturation: gl.getUniformLocation(program, 'u_saturation'),
      u_hueRad: gl.getUniformLocation(program, 'u_hueRad'),
      u_invert: gl.getUniformLocation(program, 'u_invert'),
      u_mirror: gl.getUniformLocation(program, 'u_mirror'),
      u_vignette: gl.getUniformLocation(program, 'u_vignette'),
      u_rgbSplit: gl.getUniformLocation(program, 'u_rgbSplit'),
      u_wipeX: gl.getUniformLocation(program, 'u_wipeX'),
      u_blurPx: gl.getUniformLocation(program, 'u_blurPx'),
      u_isMultiply: gl.getUniformLocation(program, 'u_isMultiply'),
      u_flashAlpha: gl.getUniformLocation(program, 'u_flashAlpha'),
    };
    if (this.uniforms.u_tex) {
      gl.uniform1i(this.uniforms.u_tex, 0);
    }
    this.ready = true;
  }

  private getOrUpdateTexture(item: WebGLLayerDrawItem): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;

    const uploadKey = `${item.sourceKey}|${item.mediaWidth}x${item.mediaHeight}|${item.frameToken ?? 'static'}`;
    if (this.failedUploads.get(item.id) === uploadKey) {
      return null;
    }

    let rec = this.textures.get(item.id);
    if (!rec) {
      const texture = gl.createTexture();
      if (!texture) return null;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      rec = {
        texture,
        sourceKey: '',
        frameToken: null,
        width: 0,
        height: 0,
      };
      this.textures.set(item.id, rec);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, rec.texture);
    }

    const sameSource = rec.sourceKey === item.sourceKey;
    const sameSize = rec.width === item.mediaWidth && rec.height === item.mediaHeight;
    const sameFrame = rec.frameToken === item.frameToken;

    // Skip GPU upload completely for unchanged static images or videos at the same frame.
    if (sameSource && sameSize && sameFrame) {
      return rec.texture;
    }

    try {
      if (sameSource && sameSize && rec.width > 0 && rec.height > 0) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, item.source);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, item.source);
        rec.width = item.mediaWidth;
        rec.height = item.mediaHeight;
        rec.sourceKey = item.sourceKey;
      }
      rec.frameToken = item.frameToken;
      this.failedUploads.delete(item.id);
    } catch {
      // Cross-origin tainted or mid-transition frame: drop uninitialized GPU texture
      // and remember this failing frame token to avoid per-frame upload thrashing.
      if (rec.width === 0 || rec.height === 0) {
        gl.deleteTexture(rec.texture);
        this.textures.delete(item.id);
      }
      this.failedUploads.set(item.id, uploadKey);
      return null;
    }

    return rec.texture;
  }

  /**
   * Draws the ordered (bottom-to-top) layer list in a single GPU pass per layer.
   * Returns `true` if rendered cleanly via WebGL, or `false` if the caller should
   * fall back to Canvas2D for this frame.
   */
  public render(
    items: ReadonlyArray<WebGLLayerDrawItem>,
    cw: number,
    ch: number,
    fitMode: FitMode,
    flashActive: boolean
  ): boolean {
    if (cw <= 0 || ch <= 0 || !this.isAvailable() || !this.gl || !this.program || !this.uniforms) {
      return false;
    }
    const gl = this.gl;
    const u = this.uniforms;

    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    gl.viewport(0, 0, cw, ch);
    gl.useProgram(this.program);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);

    this.activeIdsScratch.clear();

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.mediaWidth <= 0 || item.mediaHeight <= 0 || item.opacity <= 0.001) continue;
      this.activeIdsScratch.add(item.id);

      const tex = this.getOrUpdateTexture(item);
      if (!tex) {
        return false;
      }

      const baseScale =
        fitMode === 'cover'
          ? Math.max(cw / item.mediaWidth, ch / item.mediaHeight)
          : Math.min(cw / item.mediaWidth, ch / item.mediaHeight);
      const scale = baseScale * (item.audioPulse > 0.01 ? 1 + item.audioPulse * 0.045 : 1);
      const dw = item.mediaWidth * scale;
      const dh = item.mediaHeight * scale;
      const uvScaleX = dw / Math.max(1, cw);
      const uvScaleY = dh / Math.max(1, ch);
      const uvOffsetX = (1 - uvScaleX) * 0.5;
      const uvOffsetY = (1 - uvScaleY) * 0.5;

      const fx = item.effects;
      const pulseBoost = item.audioPulse > 0.01 ? item.audioPulse * 0.35 : 0;
      const brightness = Math.max(0, (fx?.brightness ?? 100) / 100 + pulseBoost);
      const contrast = Math.max(0, (fx?.contrast ?? 100) / 100);
      const saturation = Math.max(0, (fx?.saturation ?? 100) / 100);
      const totalHueDeg = (fx?.hue ?? 0) + (fx?.hueShiftDeg ?? 0);
      const hueRad = (totalHueDeg * Math.PI) / 180;
      const blurPx = Math.min(Math.max(0, fx?.blur ?? 0), item.maxBlurPx);
      const offsetXPx = ((Number.isFinite(fx?.offsetX) ? fx!.offsetX! : 0) / 100) * cw;
      const offsetYPx = ((Number.isFinite(fx?.offsetY) ? fx!.offsetY! : 0) / 100) * ch;
      const scaleX = Math.min(4, Math.max(0.1, Number.isFinite(fx?.scaleX) ? fx!.scaleX! : 1));
      const scaleY = Math.min(4, Math.max(0.1, Number.isFinite(fx?.scaleY) ? fx!.scaleY! : 1));
      const rotationRad = ((Number.isFinite(fx?.rotationDeg) ? fx!.rotationDeg! : 0) * Math.PI) / 180;
      const vignette = Math.min(1, Math.max(0, (Number.isFinite(fx?.vignette) ? fx!.vignette! : 0) / 100));
      const rgbSplit = Math.min(1, Math.max(0, (Number.isFinite(fx?.rgbSplit) ? fx!.rgbSplit! : 0) / 100)) * 0.05;

      let isMultiply = 0;
      if (item.blendMode === 'screen') {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      } else if (item.blendMode === 'add') {
        gl.blendFunc(gl.ONE, gl.ONE);
      } else if (item.blendMode === 'multiply') {
        gl.blendFunc(gl.DST_COLOR, gl.ZERO);
        isMultiply = 1;
      } else {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }

      if (u.u_texSize) gl.uniform2f(u.u_texSize, item.mediaWidth, item.mediaHeight);
      if (u.u_uvScale) gl.uniform2f(u.u_uvScale, uvScaleX, uvScaleY);
      if (u.u_uvOffset) gl.uniform2f(u.u_uvOffset, uvOffsetX, uvOffsetY);
      if (u.u_viewportSize) gl.uniform2f(u.u_viewportSize, cw, ch);
      if (u.u_offsetPx) gl.uniform2f(u.u_offsetPx, offsetXPx, offsetYPx);
      if (u.u_transformScale) gl.uniform2f(u.u_transformScale, scaleX, scaleY);
      if (u.u_rotationRad) gl.uniform1f(u.u_rotationRad, rotationRad);
      if (u.u_opacity) gl.uniform1f(u.u_opacity, item.opacity);
      if (u.u_brightness) gl.uniform1f(u.u_brightness, brightness);
      if (u.u_contrast) gl.uniform1f(u.u_contrast, contrast);
      if (u.u_saturation) gl.uniform1f(u.u_saturation, saturation);
      if (u.u_hueRad) gl.uniform1f(u.u_hueRad, hueRad);
      if (u.u_invert) gl.uniform1f(u.u_invert, fx?.invert ? 1 : 0);
      if (u.u_mirror) gl.uniform1f(u.u_mirror, fx?.mirror ? 1 : 0);
      if (u.u_vignette) gl.uniform1f(u.u_vignette, vignette);
      if (u.u_rgbSplit) gl.uniform1f(u.u_rgbSplit, rgbSplit);
      if (u.u_wipeX) gl.uniform1f(u.u_wipeX, item.wipeCutoff);
      if (u.u_blurPx) gl.uniform1f(u.u_blurPx, blurPx);
      if (u.u_isMultiply) gl.uniform1f(u.u_isMultiply, isMultiply);
      if (u.u_flashAlpha) gl.uniform1f(u.u_flashAlpha, 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    if (flashActive) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (u.u_wipeX) gl.uniform1f(u.u_wipeX, 1);
      if (u.u_mirror) gl.uniform1f(u.u_mirror, 0);
      if (u.u_isMultiply) gl.uniform1f(u.u_isMultiply, 0);
      if (u.u_flashAlpha) gl.uniform1f(u.u_flashAlpha, 0.92);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (u.u_flashAlpha) gl.uniform1f(u.u_flashAlpha, 0);
    }

    this.prune(this.activeIdsScratch);
    return true;
  }

  public prune(activeIds: ReadonlySet<string>): void {
    const gl = this.gl;
    for (const [id, rec] of this.textures.entries()) {
      if (!activeIds.has(id)) {
        if (gl) gl.deleteTexture(rec.texture);
        this.textures.delete(id);
      }
    }
    for (const id of this.failedUploads.keys()) {
      if (!activeIds.has(id)) {
        this.failedUploads.delete(id);
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.ready = false;
    if (typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
      this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored, false);
    }
    const gl = this.gl;
    if (gl && !this.contextLost) {
      for (const rec of this.textures.values()) {
        gl.deleteTexture(rec.texture);
      }
      if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
      if (this.program) gl.deleteProgram(this.program);
    }
    this.textures.clear();
    this.failedUploads.clear();
    this.quadBuffer = null;
    this.program = null;
    this.uniforms = null;
    this.gl = null;
  }
}

/**
 * Small reusable helper that caches rendered static text overlays onto an offscreen canvas
 * so both WebGL and Canvas2D avoid repeating font measurement and rounded-rect drawing on
 * every video frame.
 */
export class OverlayCanvasCache {
  private static readonly MAX_VARIANTS_PER_LAYER = 4;
  private entries = new Map<
    string,
    { layerId: string; canvas: HTMLCanvasElement; key: string; version: number }
  >();

  public getOrRender(
    layerId: string,
    key: string,
    cw: number,
    ch: number,
    drawFn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
  ): { canvas: HTMLCanvasElement; version: number } | null {
    if (typeof document === 'undefined' || cw <= 0 || ch <= 0) return null;
    const cacheKey = `${layerId}\x00${cw}x${ch}`;
    const fullKey = `${cw}x${ch}\x00${key}`;
    let existing = this.entries.get(cacheKey);
    if (existing && existing.key === fullKey) {
      // Refresh LRU insertion order
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, existing);
      return { canvas: existing.canvas, version: existing.version };
    }
    if (!existing) {
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      existing = { layerId, canvas, key: '', version: 0 };
      this.entries.set(cacheKey, existing);
      // Bound resolution variants per layerId so repeated window resizes never leak canvases
      let count = 0;
      let oldestKey: string | null = null;
      for (const [k, entry] of this.entries.entries()) {
        if (entry.layerId === layerId) {
          if (oldestKey === null) oldestKey = k;
          count += 1;
        }
      }
      if (count > OverlayCanvasCache.MAX_VARIANTS_PER_LAYER && oldestKey && oldestKey !== cacheKey) {
        const old = this.entries.get(oldestKey);
        if (old) {
          old.canvas.width = 0;
          old.canvas.height = 0;
        }
        this.entries.delete(oldestKey);
      }
    } else {
      if (existing.canvas.width !== cw || existing.canvas.height !== ch) {
        existing.canvas.width = cw;
        existing.canvas.height = ch;
      }
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, existing);
    }
    const ctx = existing.canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, cw, ch);
    ctx.save();
    try {
      drawFn(ctx, cw, ch);
    } finally {
      ctx.restore();
    }
    existing.key = fullKey;
    existing.version += 1;
    return { canvas: existing.canvas, version: existing.version };
  }

  public prune(activeIds: ReadonlySet<string>): void {
    for (const [k, entry] of this.entries.entries()) {
      if (!activeIds.has(entry.layerId)) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
        this.entries.delete(k);
      }
    }
  }

  public clear(): void {
    for (const entry of this.entries.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.entries.clear();
  }
}
