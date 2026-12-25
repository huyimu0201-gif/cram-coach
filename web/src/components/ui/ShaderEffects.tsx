import { useEffect, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';
import { usePrismPrefs } from '@/lib/prismMotion';
import { createFrameTask } from '@/lib/frameClock';
import { themePalette } from '@/lib/prismOptics';

/* Lightweight WebGL ambient shaders adapted from Paper Shaders (Apache-2.0).
 * Strictly CSP-safe, pauses at 0fps when inactive, blurred, hidden, offscreen, or reduced-motion.
 */

const QUAD_VS = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const PULSING_BORDER_FS = `
precision mediump float;
varying vec2 v_uv;
uniform float u_time;
uniform vec2 u_res;
uniform vec3 u_colorA;
uniform vec3 u_colorB;
uniform float u_roundness;
uniform float u_alpha;

float roundedBoxSDF(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0);
  vec2 halfSize = vec2(aspect * 0.5, 0.5) - 0.015;
  float r = min(min(halfSize.x, halfSize.y), u_roundness * 0.5);
  float dist = abs(roundedBoxSDF(p, halfSize, r));
  float angle = atan(p.y, p.x);

  float spot1 = 0.5 + 0.5 * cos(angle * 2.0 - u_time * 1.35);
  float spot2 = 0.5 + 0.5 * sin(angle * 3.0 + u_time * 0.92);
  float pulse = 0.72 + 0.28 * sin(u_time * 2.4);

  float band = smoothstep(0.055, 0.0, dist);
  float core = smoothstep(0.018, 0.0, dist);

  vec3 col = mix(u_colorA, u_colorB, smoothstep(0.15, 0.85, spot1));
  float energy = (band * 0.55 * (0.45 + 0.55 * spot2) + core * 0.92 * spot1) * pulse * u_alpha;
  gl_FragColor = vec4(col * energy, clamp(energy, 0.0, 0.9));
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function createProgram(gl: WebGLRenderingContext, fs: string): WebGLProgram | null {
  const v = compileShader(gl, gl.VERTEX_SHADER, QUAD_VS);
  const f = compileShader(gl, gl.FRAGMENT_SHADER, fs);
  const p = gl.createProgram();
  if (!v || !f || !p) return null;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    gl.deleteProgram(p);
    return null;
  }
  return p;
}

function parseHexToRgb(raw: string, fallback: [number, number, number]): [number, number, number] {
  const s = raw.trim();
  const hex = s.startsWith('#') ? s.slice(1) : '';
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const rgbMatch = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (rgbMatch) {
    return [Number(rgbMatch[1]) / 255, Number(rgbMatch[2]) / 255, Number(rgbMatch[3]) / 255];
  }
  return fallback;
}

function animateShader(
  canvas: HTMLCanvasElement,
  minSize: number,
  maxDpr: number,
  draw: (now: number, w: number, h: number) => void,
) {
  let width = canvas.clientWidth;
  let height = canvas.clientHeight;
  const task = createFrameTask(canvas, (now) => {
    if (width < minSize || height < minSize) return;
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    const w = Math.round(width * dpr);
    const h = Math.round(height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    draw(now, w, h);
    return true;
  });
  const resize = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    task.request();
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
  if (observer) observer.observe(canvas);
  else window.addEventListener('resize', resize);
  task.request();
  return () => {
    task.dispose();
    observer?.disconnect();
    window.removeEventListener('resize', resize);
  };
}

export function PulsingBorderGlow({
  active = true,
  tone = 'accent',
  roundness = 0.65,
  className,
}: {
  active?: boolean;
  tone?: 'accent' | 'good' | 'warn';
  roundness?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = Boolean(useReducedMotion());
  const [prefs] = usePrismPrefs();
  const enabled = active && !reduced && prefs.motion !== 'off';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!gl) return;
    const program = createProgram(gl, PULSING_BORDER_FS);
    if (!program) return;

    gl.useProgram(program);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const uTime = gl.getUniformLocation(program, 'u_time');
    const uRes = gl.getUniformLocation(program, 'u_res');
    const uColorA = gl.getUniformLocation(program, 'u_colorA');
    const uColorB = gl.getUniformLocation(program, 'u_colorB');
    const uRound = gl.getUniformLocation(program, 'u_roundness');
    const uAlpha = gl.getUniformLocation(program, 'u_alpha');

    const started = performance.now();

    const getPalette = themePalette((cs) => {
      const a = parseHexToRgb(
        cs.getPropertyValue(tone === 'good' ? '--good' : tone === 'warn' ? '--warn' : '--accent'),
        tone === 'good' ? [0.16, 0.78, 0.58] : tone === 'warn' ? [0.92, 0.65, 0.25] : [0.22, 0.62, 0.92],
      );
      const b: [number, number, number] =
        tone === 'good'
          ? [0.38, 0.92, 0.82]
          : tone === 'warn'
            ? [0.98, 0.48, 0.32]
            : [0.58, 0.48, 0.96];
      return [a, b] as const;
    });

    const stop = animateShader(canvas, 8, 1.5, (now, w, h) => {
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const [cA, cB] = getPalette();
      gl.uniform1f(uTime, (now - started) / 1000);
      gl.uniform2f(uRes, w, h);
      gl.uniform3f(uColorA, cA[0], cA[1], cA[2]);
      gl.uniform3f(uColorB, cB[0], cB[1], cB[2]);
      gl.uniform1f(uRound, roundness);
      gl.uniform1f(uAlpha, prefs.motion === 'subtle' ? 0.55 : 0.88);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });

    return () => {
      stop();
      if (buf) gl.deleteBuffer(buf);
      gl.deleteProgram(program);
    };
  }, [enabled, tone, roundness, prefs.motion]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn('pointer-events-none absolute inset-0 h-full w-full rounded-[inherit]', className)}
    />
  );
}

// A stationary decorative backdrop needs neither a WebGL context nor a frame loop.
export function FlutedGlassBackdrop({ className }: { className?: string }) {
  const reduced = useReducedMotion();
  const [prefs] = usePrismPrefs();
  if (reduced || prefs.motion === 'off') return null;
  return <span aria-hidden="true" className={cn('cc-fluted pointer-events-none absolute inset-0', className)} />;
}
