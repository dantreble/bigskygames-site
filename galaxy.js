// Procedural galaxy behind the page: one WebGL fragment shader (nebula, Milky Way band,
// twinkling stars). Without WebGL the canvas keeps its CSS gradient and static stars.
(() => {
  "use strict";

  const canvas = document.getElementById("sky");
  if (!canvas) return;

  const MAX_DPR = 1.5;          // stars stay crisp; beyond this the GPU cost isn't worth it
  const MAX_PIXELS = 2_400_000; // caps 4K/5K screens
  const FRAME_MS = 1000 / 30;
  const PARALLAX = 0.06;        // background moves at 6% of scroll speed

  const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;     // drawing-buffer pixels
uniform float uScale;  // buffer pixels per CSS pixel
uniform float uTime;   // seconds
uniform float uScroll; // CSS pixels, already scaled for parallax

float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = m * p; a *= 0.5; }
  return v;
}

// One layer of stars on a jittered grid; cell and radius in CSS pixels.
float stars(vec2 q, float cell, float density, float rMin, float rMax) {
  vec2 g = q / cell, id = floor(g), f = fract(g);
  if (hash(id) > density) return 0.0;
  vec2 pos = vec2(hash(id + 11.3), hash(id + 27.1)) * 0.8 + 0.1;
  float r = mix(rMin, rMax, pow(hash(id + 5.7), 3.0));
  float d = length((f - pos) * cell);
  float aa = 1.0 / uScale;
  float core = 1.0 - smoothstep(r - 0.5 * aa, r + aa, d);
  float halo = exp(-d * d / (r * r * 7.0)) * 0.35;
  float twinkle = 0.72 + 0.28 * sin(uTime * (0.7 + 1.8 * hash(id + 2.9)) + 6.283 * hash(id + 8.1));
  return (core + halo) * twinkle;
}

void main() {
  vec2 view = uRes / uScale;
  vec2 css = gl_FragCoord.xy / uScale;  // y up
  float y = 1.0 - gl_FragCoord.y / uRes.y;  // 0 top, 1 bottom
  float x = gl_FragCoord.x / uRes.x;

  // Night gradient: navy at the top, through indigo and violet, to plum.
  vec3 col = mix(vec3(0.016, 0.020, 0.160), vec3(0.060, 0.068, 0.220), smoothstep(0.12, 0.55, y));
  col = mix(col, vec3(0.160, 0.125, 0.330), smoothstep(0.45, 0.88, y));
  col = mix(col, vec3(0.330, 0.190, 0.420), smoothstep(0.78, 1.10, y));
  col += vec3(0.10, 0.02, 0.08) * smoothstep(0.65, 1.25, y + (x - 0.5) * 0.5);

  // Scene coordinates drift slowly; layers lag behind the page by different amounts on scroll.
  vec2 p = css + vec2(uTime * 1.2, uTime * 0.4);
  vec2 q = p - vec2(0.0, uScroll * 0.8);

  // Milky Way: a slightly tilted band rising from the bottom centre.
  float bandX = (0.47 + (1.0 - y) * 0.07) * view.x;
  float w = max(view.x * 0.16, 150.0);
  float dx = (css.x - bandX) / w;
  float band = exp(-dx * dx) * smoothstep(0.08, 0.85, y);
  float cloud = fbm(q * 0.0035);
  float dust = smoothstep(0.52, 0.78, fbm(q * 0.009 + 7.3));
  col += band * (0.06 + 0.26 * cloud) * vec3(0.55, 0.42, 0.88);
  col *= 1.0 - band * dust * 0.45;
  col += (fbm(q * 0.0018 + 3.1) - 0.45) * 0.10 * vec3(0.55, 0.25, 0.65) * smoothstep(0.25, 1.0, y);

  // Three star layers; denser inside the band, sparse in the navy at the top.
  float fade = 0.35 + 0.65 * smoothstep(0.0, 0.5, y);
  float bias = 0.6 + 1.4 * band;
  float s = stars(p - vec2(0.0, uScroll * 0.5), 5.0, 0.10 * bias, 0.30, 0.65) * 0.55
          + stars(p + vec2(17.3, 5.1 - uScroll), 13.0, 0.13 * bias, 0.45, 0.95) * 0.80
          + stars(p + vec2(3.7, 29.9 - uScroll * 1.8), 41.0, 0.10, 0.70, 1.50);
  vec3 tint = mix(vec3(1.0), vec3(0.86, 0.80, 1.0), hash(floor(p / 13.0)));
  col += tint * s * fade;

  // Dither so the dark gradient doesn't band.
  col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

  const gl = canvas.getContext("webgl", {
    alpha: false, antialias: false, depth: false, stencil: false,
    powerPreference: "low-power", preserveDrawingBuffer: false,
  });
  if (!gl) return;

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let program, uni, raf = 0, last = 0, start = performance.now();

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  function init() {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    uni = {};
    for (const n of ["uRes", "uScale", "uTime", "uScroll"]) uni[n] = gl.getUniformLocation(program, n);
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    let scale = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (w * h * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (w * h));
    const bw = Math.max(1, Math.round(w * scale)), bh = Math.max(1, Math.round(h * scale));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    gl.viewport(0, 0, bw, bh);
    gl.uniform2f(uni.uRes, bw, bh);
    gl.uniform1f(uni.uScale, bw / w);
  }

  function draw(now) {
    const still = motion.matches;
    gl.uniform1f(uni.uTime, still ? 0 : (now - start) / 1000);
    gl.uniform1f(uni.uScroll, still ? 0 : window.scrollY * PARALLAX);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_MS - 1) return; // 1 ms slack so 60 Hz lands on every other frame
    last = now;
    draw(now);
  }

  function play() {
    if (raf || motion.matches || document.hidden || gl.isContextLost()) return;
    raf = requestAnimationFrame(frame);
  }

  function pause() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  // Reduced motion: one still frame, redrawn only when the size changes.
  function refresh() {
    if (gl.isContextLost()) return;
    resize();
    draw(performance.now());
    if (motion.matches) pause(); else play();
  }

  try {
    init();
  } catch (err) {
    console.warn("galaxy: WebGL shader failed, keeping the CSS sky", err);
    return;
  }

  canvas.classList.add("is-live");
  new ResizeObserver(refresh).observe(canvas);
  motion.addEventListener("change", refresh);
  document.addEventListener("visibilitychange", () => (document.hidden ? pause() : play()));
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); pause(); });
  canvas.addEventListener("webglcontextrestored", () => { init(); refresh(); });
  refresh();
})();
