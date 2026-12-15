/*
 * Ink Bleed theme transition for ASET PPM BKI.
 * Port of codemure-official/ink-bleed-theme-changer (MIT, https://www.codemure.com):
 * WebGL2 organic ink shader, tileable Perlin noise, ping-pong composite framebuffers for
 * mid-transition interruption/reversal, and viewport snapshots via html2canvas.
 */
(function () {
  'use strict';

  var NOISE_SIZE = 256;
  var NOISE_CELLS = 32;
  var PARAMS = { duration: 1.4, tendril: 1, noiseScale: 1, softness: 1.4, drift: 1 };
  var SPREAD = { growth: 0.7, cleanupFrom: 0.45, cleanupReach: 0.4, cleanupPow: 2 };
  var FADE_OUT = 0.15;
  var BACKGROUND = { light: '#f8fafc', dark: '#0b0f17' };
  var RIM_COLOR = { dark: [0.02, 0.03, 0.055], light: [1.0, 1.0, 1.0] };

  var VERT = '#version 300 es\n' +
    'void main() {\n' +
    '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n' +
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n' +
    '}\n';

  var FRAG = '#version 300 es\n' +
'precision highp float;\n' +
'precision highp int;\n' +
'uniform sampler2D uFrom;\n' +
'uniform sampler2D uTo;\n' +
'uniform vec2 uFromSize;\n' +
'uniform vec2 uToSize;\n' +
'uniform vec4 uFromMap;\n' +
'uniform vec4 uToMap;\n' +
'uniform float uCanvasScale;\n' +
'uniform vec2 uRes;\n' +
'uniform vec2 uCenter;\n' +
'uniform float uRadius;\n' +
'uniform float uCleanup;\n' +
'uniform float uTime;\n' +
'uniform float uRef;\n' +
'uniform vec2 uSeed;\n' +
'uniform mat2 uSeedRot;\n' +
'uniform float uTendril;\n' +
'uniform float uNoiseScale;\n' +
'uniform float uSoftness;\n' +
'uniform float uDrift;\n' +
'uniform vec3 uRimColor;\n' +
'uniform sampler2D uNoise;\n' +
'out vec4 outColor;\n' +
'const float A_LOBE = 0.22;\n' +
'const float A_BLOB = 0.20;\n' +
'const float A_SUM = A_LOBE + A_BLOB;\n' +
'const float TENDRIL_REACH = 0.24;\n' +
'const float FIBRE_PX = 1.8;\n' +
'const float THIN_MAX_PX = 26.0;\n' +
'const float SPECK_PX = 18.0;\n' +
'const float HAZE_PX = 16.0;\n' +
'const float INV_CELLS = 1.0 / ' + NOISE_CELLS.toFixed(1) + ';\n' +
'float gnoise(vec2 p) { return textureLod(uNoise, p * INV_CELLS, 0.0).r * 2.0 - 1.0; }\n' +
'float gnoise2(vec2 p) { return textureLod(uNoise, p * INV_CELLS, 0.0).g * 2.0 - 1.0; }\n' +
'const mat2 OCT = mat2(0.8, 0.6, -0.6, 0.8) * 2.03;\n' +
'float fbm3(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; } return s / 0.875; }\n' +
'float fbm4(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; } return s / 0.9375; }\n' +
'float fbm5(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; } return s / 0.96875; }\n' +
'vec3 sampleDoc(sampler2D tex, vec2 size, vec4 map, vec2 devPx) {\n' +
'  vec2 texPx = devPx * map.x + map.yz;\n' +
'  if (map.w > 0.5) texPx.y = size.y - texPx.y;\n' +
'  vec2 uv = clamp(texPx, vec2(0.5), size - 0.5) / size;\n' +
'  return texture(tex, uv).rgb;\n' +
'}\n' +
'void main() {\n' +
'  vec2 devPx = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);\n' +
'  vec2 css = devPx / uCanvasScale;\n' +
'  vec2 rel = css - uCenter;\n' +
'  float d = length(rel);\n' +
'  float R = uRadius;\n' +
'  float cleanup = uCleanup;\n' +
'  float inner = R * (1.0 - A_SUM) + cleanup - FIBRE_PX - THIN_MAX_PX - uSoftness * 2.0;\n' +
'  float outer = R * (1.0 + A_SUM) * (1.0 + TENDRIL_REACH * uTendril) + cleanup + FIBRE_PX + SPECK_PX + uSoftness * 2.0;\n' +
'  if (d < inner) { outColor = vec4(sampleDoc(uTo, uToSize, uToMap, devPx), 1.0); return; }\n' +
'  if (d > outer) { outColor = vec4(sampleDoc(uFrom, uFromSize, uFromMap, devPx), 1.0); return; }\n' +
'  float t = uTime * uDrift;\n' +
'  vec2 p = rel / uRef;\n' +
'  vec2 dir = uSeedRot * (rel / max(d, 1e-3));\n' +
'  float ns = uNoiseScale;\n' +
'  vec2 q = p * (2.4 * ns) + uSeed;\n' +
'  vec2 w = vec2(fbm3(q + vec2(0.0, 0.31 * t)), fbm3(q + vec2(5.2, 1.3) - vec2(0.27 * t, 0.0)));\n' +
'  float blob = fbm5(q + 2.3 * w + vec2(0.12 * t, -0.08 * t));\n' +
'  vec2 lq = dir * 0.9 + uSeed.yx * 0.37 + vec2(0.06 * t);\n' +
'  float lobes = gnoise(lq) * 0.75 + gnoise(lq * 2.1 + 9.1) * 0.25;\n' +
'  float reach = clamp(1.0 + A_LOBE * 1.6 * lobes + A_BLOB * 1.5 * blob, 1.0 - A_SUM, 1.0 + A_SUM);\n' +
'  float f = d - R * reach;\n' +
'  float gate = smoothstep(-0.35, 0.4, fbm3(dir * 1.6 + uSeed * 0.61 + 3.7));\n' +
'  vec2 tq = dir * (2.2 * ns) + (d / uRef) * vec2(2.6, -1.9) * ns + 1.2 * w + uSeed * 1.7 + vec2(0.0, 0.18 * t);\n' +
'  float n = fbm4(tq);\n' +
'  float ridgePx = abs(n) * max(d, 24.0) / (4.0 * ns);\n' +
'  float lenN = gnoise(dir * 3.1 + uSeed * 0.43 + vec2(0.1 * t)) * 0.5 + 0.5;\n' +
'  float L = uTendril * TENDRIL_REACH * R * gate * (0.35 + 0.65 * lenN);\n' +
'  float along = clamp(f / max(L, 1.0), 0.0, 1.0);\n' +
'  float width = clamp(R * 0.022, 1.5, 9.0) * (1.0 - along * along) * gate;\n' +
'  float ft = max(f - L, ridgePx - width);\n' +
'  float k = 6.0;\n' +
'  float hh = clamp(0.5 + 0.5 * (ft - f) / k, 0.0, 1.0);\n' +
'  f = mix(ft, f, hh) - k * hh * (1.0 - hh);\n' +
'  vec2 fq = css * 0.34 + uSeed * 13.0;\n' +
'  float fibre = gnoise2(fq) * 0.65 + gnoise2(OCT * fq + 5.3) * 0.35;\n' +
'  f += fibre * FIBRE_PX;\n' +
'  f -= cleanup;\n' +
'  float soft = max(uSoftness, 0.6);\n' +
'  float inked = 1.0 - smoothstep(-soft, soft, f);\n' +
'  float thinW = mix(3.0, THIN_MAX_PX, clamp(blob * 0.8 + 0.3, 0.0, 1.0));\n' +
'  float density = mix(0.6, 1.0, smoothstep(0.0, thinW, -f));\n' +
'  float cov = inked * density;\n' +
'  float hazeW = mix(4.0, HAZE_PX, clamp(0.5 + 0.5 * blob, 0.0, 1.0));\n' +
'  float haze = (1.0 - smoothstep(0.0, hazeW, f)) * smoothstep(-0.3, 0.6, 0.35 * fibre + w.x);\n' +
'  cov = max(cov, haze * 0.24 * step(0.0, f));\n' +
'  float ahead = clamp(f / SPECK_PX, 0.0, 1.0);\n' +
'  if (f > 0.0 && ahead < 1.0) {\n' +
'    float sn = gnoise2(css * 0.55 + uSeed * 7.0 + 41.0) * 0.5 + 0.5;\n' +
'    float th = mix(0.80, 0.96, ahead);\n' +
'    cov = max(cov, smoothstep(th, th + 0.04, sn) * 0.75 * (1.0 - ahead));\n' +
'  }\n' +
'  vec3 from = sampleDoc(uFrom, uFromSize, uFromMap, devPx);\n' +
'  vec3 to = sampleDoc(uTo, uToSize, uToMap, devPx);\n' +
'  vec3 col = mix(from, to, cov);\n' +
'  float rimX = (f + soft * 1.1) / (soft * 1.4 + 1.2);\n' +
'  float rim = exp(-rimX * rimX) * inked;\n' +
'  col = mix(col, uRimColor, rim * 0.45);\n' +
'  outColor = vec4(col, 1.0);\n' +
'}\n';

  // ---------- tileable gradient noise ----------

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function noiseChannel(rand) {
    var cells = NOISE_CELLS * NOISE_CELLS;
    var gx = new Float32Array(cells);
    var gy = new Float32Array(cells);
    for (var i = 0; i < cells; i++) {
      var ang = rand() * Math.PI * 2;
      gx[i] = Math.cos(ang);
      gy[i] = Math.sin(ang);
    }
    var tpc = NOISE_SIZE / NOISE_CELLS;
    var out = new Float32Array(NOISE_SIZE * NOISE_SIZE);
    var fade = function (t) { return t * t * t * (t * (t * 6 - 15) + 10); };
    var at = function (cx, cy) {
      return ((cy + NOISE_CELLS) % NOISE_CELLS) * NOISE_CELLS + ((cx + NOISE_CELLS) % NOISE_CELLS);
    };
    for (var y = 0; y < NOISE_SIZE; y++) {
      var py = (y + 0.5) / tpc;
      var cy = Math.floor(py);
      var fy = py - cy;
      var v = fade(fy);
      for (var x = 0; x < NOISE_SIZE; x++) {
        var px = (x + 0.5) / tpc;
        var cx = Math.floor(px);
        var fx = px - cx;
        var u = fade(fx);
        var i00 = at(cx, cy), i10 = at(cx + 1, cy), i01 = at(cx, cy + 1), i11 = at(cx + 1, cy + 1);
        var n00 = gx[i00] * fx + gy[i00] * fy;
        var n10 = gx[i10] * (fx - 1) + gy[i10] * fy;
        var n01 = gx[i01] * fx + gy[i01] * (fy - 1);
        var n11 = gx[i11] * (fx - 1) + gy[i11] * (fy - 1);
        var nx0 = n00 + (n10 - n00) * u;
        var nx1 = n01 + (n11 - n01) * u;
        out[y * NOISE_SIZE + x] = nx0 + (nx1 - nx0) * v;
      }
    }
    for (var j = 0; j < out.length; j++) out[j] = Math.max(-1, Math.min(1, out[j] * 1.45));
    return out;
  }

  function createNoiseTexture(gl) {
    var rand = mulberry32(0x1b1eed);
    var chans = [noiseChannel(rand), noiseChannel(rand), noiseChannel(rand), noiseChannel(rand)];
    var data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
    for (var i = 0; i < NOISE_SIZE * NOISE_SIZE; i++) {
      for (var c = 0; c < 4; c++) data[i * 4 + c] = Math.round((chans[c][i] * 0.5 + 0.5) * 255);
    }
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, NOISE_SIZE, NOISE_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return tex;
  }

  // ---------- GL + transition state ----------

  var canvas = null;
  var gl = null;
  var program = null;
  var vao = null;
  var noiseTex = null;
  var uniforms = {};
  var textures = { light: null, dark: null };
  var composites = [];
  var activeComposite = -1;
  var canvasScale = 1;

  // Content dirtiness never invalidates already-valid GPU snapshots before fresh ones upload.
  var dirty = true;
  var capturePromise = null;
  var queued = false;
  var captureTimer = 0;

  var running = false;
  var pendingOnDemand = false;
  var activeBase = null;
  var activeElapsed = 0;
  var rafId = 0;
  var reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('Ink shader: ' + log);
    }
    return sh;
  }

  function uni(name) {
    if (!(name in uniforms)) uniforms[name] = gl.getUniformLocation(program, name);
    return uniforms[name];
  }

  function createTex() {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function initGLResources() {
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Ink link: ' + gl.getProgramInfoLog(prog));
    program = prog;
    uniforms = {};
    vao = gl.createVertexArray();
    noiseTex = createNoiseTexture(gl);
    composites = [];
    activeComposite = -1;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  function ensureGL() {
    if (gl) return true;
    if (ensureGL.failed) return false;
    try {
      canvas = document.createElement('canvas');
      canvas.className = 'ink-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.setAttribute('data-html2canvas-ignore', '');
      gl = canvas.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false,
        powerPreference: 'high-performance'
      });
      if (!gl) throw new Error('WebGL2 unavailable');
      initGLResources();
      document.body.appendChild(canvas);
      canvas.addEventListener('webglcontextlost', function (e) {
        e.preventDefault();
        cancelAnimation();
        gl = null;
        textures = { light: null, dark: null };
        composites = [];
        activeComposite = -1;
        ensureGL.failed = true;
      });
      return true;
    } catch (err) {
      console.warn('[ink-bleed] disabled:', err && err.message);
      ensureGL.failed = true;
      gl = null;
      return false;
    }
  }

  function renderScale() {
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2);
  }

  function viewport() {
    var el = document.documentElement;
    return { w: el.clientWidth, h: el.clientHeight };
  }

  function activeViewTag() {
    var pages = document.querySelectorAll('.page-content');
    var pageId = 'none';
    for (var i = 0; i < pages.length; i++) {
      if (!pages[i].classList.contains('hidden')) {
        pageId = pages[i].id || ('p' + i);
        break;
      }
    }
    var sidebar = document.getElementById('sidebar');
    var sb = sidebar ? (sidebar.classList.contains('collapsed') ? 'c' : (sidebar.classList.contains('active') ? 'm' : 'o')) : 'x';
    var hasModal = document.querySelector('.modal.active') ? '1' : '0';
    return pageId + ':' + sb + ':' + hasModal;
  }

  function layoutKey() {
    var v = viewport();
    return activeViewTag() + '|' + v.w + 'x' + v.h + '@' + renderScale() + '@' + Math.round(window.scrollX) + ',' + Math.round(window.scrollY);
  }

  function appActive() {
    var app = document.getElementById('appContainer');
    return !!(app && app.classList.contains('active'));
  }

  function hasValidPair(key) {
    var k = key || layoutKey();
    return !!(gl && !ensureGL.failed && textures.light && textures.dark && textures.light.key === k && textures.dark.key === k);
  }

  // ---------- snapshots ----------

  function grab(theme, scale, v, sx, sy) {
    return window.html2canvas(document.body, {
      scale: scale,
      backgroundColor: BACKGROUND[theme],
      x: sx,
      y: sy,
      width: v.w,
      height: v.h,
      scrollX: 0,
      scrollY: 0,
      windowWidth: v.w,
      windowHeight: v.h,
      logging: false,
      useCORS: true,
      onclone: function (doc) {
        // Disable transitions BEFORE flipping data-theme so computed colors settle immediately,
        // and let html2canvas synthetic ::before/::after nodes inherit the target theme color
        // (fixes FontAwesome icons staying painted in the live theme's color).
        var extraCss =
          '*,*::before,*::after{box-shadow:none !important;transition:none !important;animation:none !important}' +
          'html2canvaspseudoelement{color:inherit !important}' +
          '.toast-container,.initial-loader,.ui-tooltip,.ui-popover{display:none !important}';
        if (sy > 0) {
          extraCss +=
            '.main-content{position:relative !important}' +
            '.sidebar{position:absolute !important;top:' + sy + 'px !important;height:' + v.h + 'px !important}' +
            '.topbar{position:absolute !important;top:' + sy + 'px !important;left:0 !important;right:0 !important;z-index:200 !important}' +
            '.mobile-bottom-nav{position:absolute !important;top:' + (sy + v.h) + 'px !important;transform:translateY(-100%) !important;bottom:auto !important}';
        }
        var fix = doc.createElement('style');
        fix.textContent = extraCss;
        doc.head.appendChild(fix);

        doc.documentElement.dataset.theme = theme;
        var meta = doc.querySelector('meta[name="color-scheme"]');
        if (meta) meta.content = theme;
      }
    });
  }

  function upload(theme, source, key) {
    if (!gl) return;
    var entry = textures[theme];
    if (!entry) {
      entry = textures[theme] = { texture: createTex(), width: 0, height: 0, key: '' };
    }
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    entry.width = source.width;
    entry.height = source.height;
    entry.key = key;
  }

  function isCoarsePointer() {
    return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  function isTypingTarget() {
    var ae = document.activeElement;
    if (!ae || !ae.tagName) return false;
    var tag = ae.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(ae.isContentEditable);
  }

  function captureAll(force) {
    if (reduced.matches || document.hidden) return Promise.resolve(false);
    if (!force && (isCoarsePointer() || isTypingTarget())) return Promise.resolve(false);
    if (!appActive() || typeof window.html2canvas !== 'function' || !ensureGL()) return Promise.resolve(false);
    if (running) {
      queued = true;
      return Promise.resolve(false);
    }
    if (capturePromise) return capturePromise;

    var startKey = layoutKey();
    var needBoth = Boolean(force) || dirty || !hasValidPair(startKey);
    if (!needBoth) return Promise.resolve(true);

    var v = viewport();
    var scale = renderScale();
    var sx = Math.round(window.scrollX);
    var sy = Math.round(window.scrollY);
    var cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    var order = [cur, cur === 'dark' ? 'light' : 'dark'];

    dirty = false;
    capturePromise = (async function () {
      var snaps = {};
      try {
        for (var i = 0; i < order.length; i++) {
          var t = order[i];
          var snap = await grab(t, scale, v, sx, sy);
          if (layoutKey() !== startKey || !gl) {
            queued = true;
            return false;
          }
          snaps[t] = snap;
        }
        // Upload both themes together so textures.light and textures.dark always match.
        upload('light', snaps.light, startKey);
        upload('dark', snaps.dark, startKey);
        return true;
      } catch (err) {
        console.warn('[ink-bleed] capture failed:', err && err.message);
        return false;
      } finally {
        capturePromise = null;
        if (queued && !running) {
          queued = false;
          schedule(450);
        }
      }
    })();

    return capturePromise;
  }

  function schedule(delay) {
    window.clearTimeout(captureTimer);
    captureTimer = window.setTimeout(function () { captureAll(false); }, delay == null ? 600 : delay);
  }

  function markDirty(delay) {
    dirty = true;
    schedule(delay == null ? 1000 : delay);
  }

  // ---------- compositing + drawing ----------

  function sizeCanvas() {
    var v = viewport();
    var scale = renderScale();
    canvas.style.width = v.w + 'px';
    canvas.style.height = v.h + 'px';
    var w = Math.max(1, Math.round(v.w * scale));
    var h = Math.max(1, Math.round(v.h * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    canvasScale = canvas.width / v.w;
  }

  function ensureComposite(index) {
    var w = canvas.width;
    var h = canvas.height;
    var c = composites[index];
    if (!c) {
      var fb = gl.createFramebuffer();
      if (!fb) throw new Error('createFramebuffer failed');
      c = { texture: createTex(), framebuffer: fb, width: 0, height: 0 };
      composites[index] = c;
    }
    if (c.width !== w || c.height !== h) {
      gl.bindTexture(gl.TEXTURE_2D, c.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, c.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, c.texture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      c.width = w;
      c.height = h;
    }
    return c;
  }

  function samplerFor(source) {
    if (source === 'composite') {
      var c = composites[activeComposite];
      if (!c) return null;
      return { texture: c.texture, width: c.width, height: c.height, ratio: 1, flipY: 1 };
    }
    var t = textures[source];
    if (!t) return null;
    return { texture: t.texture, width: t.width, height: t.height, ratio: t.width / canvas.width, flipY: 0 };
  }

  function render(frame) {
    var from = samplerFor(frame.from);
    var to = samplerFor(frame.to);
    if (!from || !to) return false;

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, from.texture);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, to.texture);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, noiseTex);
    gl.uniform1i(uni('uFrom'), 0);
    gl.uniform1i(uni('uTo'), 1);
    gl.uniform1i(uni('uNoise'), 2);
    gl.uniform2f(uni('uFromSize'), from.width, from.height);
    gl.uniform2f(uni('uToSize'), to.width, to.height);
    gl.uniform4f(uni('uFromMap'), from.ratio, 0, 0, from.flipY);
    gl.uniform4f(uni('uToMap'), to.ratio, 0, 0, to.flipY);
    gl.uniform1f(uni('uCanvasScale'), canvasScale);
    gl.uniform2f(uni('uRes'), canvas.width, canvas.height);
    gl.uniform2f(uni('uCenter'), frame.center.x, frame.center.y);
    gl.uniform1f(uni('uRadius'), frame.radius);
    gl.uniform1f(uni('uCleanup'), frame.cleanup);
    gl.uniform1f(uni('uTime'), frame.time);
    gl.uniform1f(uni('uRef'), Math.max(canvas.width, canvas.height) / canvasScale);
    gl.uniform2f(uni('uSeed'), frame.seed.x, frame.seed.y);
    var cos = Math.cos(frame.seed.angle), sin = Math.sin(frame.seed.angle);
    gl.uniformMatrix2fv(uni('uSeedRot'), false, [cos, sin, -sin, cos]);
    gl.uniform1f(uni('uTendril'), PARAMS.tendril);
    gl.uniform1f(uni('uNoiseScale'), PARAMS.noiseScale);
    gl.uniform1f(uni('uSoftness'), PARAMS.softness);
    gl.uniform1f(uni('uDrift'), PARAMS.drift);
    gl.uniform3fv(uni('uRimColor'), RIM_COLOR[frame.to]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  function freeze(frame) {
    if (!gl) return false;
    var index = activeComposite === 0 ? 1 : 0;
    var target = ensureComposite(index);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    var ok = render(frame);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) return false;
    activeComposite = index;
    return true;
  }

  function farthestCorner(p, v) {
    return Math.max(
      Math.hypot(p.x, p.y), Math.hypot(v.w - p.x, p.y),
      Math.hypot(p.x, v.h - p.y), Math.hypot(v.w - p.x, v.h - p.y)
    ) + 4;
  }

  function frameAt(base, elapsed) {
    var linear = Math.min(1, elapsed / PARAMS.duration);
    var progress = 1 - Math.pow(1 - linear, 3); // power3.out
    var ramp = Math.max(0, (linear - SPREAD.cleanupFrom) / (1 - SPREAD.cleanupFrom));
    var cleanup = Math.pow(ramp, SPREAD.cleanupPow) * base.maxDist * SPREAD.cleanupReach +
      Math.max(0, (linear - 0.97) / 0.03) * base.maxDist;
    return {
      from: base.from, to: base.to, center: base.center, seed: base.seed,
      time: elapsed, radius: progress * base.maxDist * SPREAD.growth, cleanup: cleanup
    };
  }

  function cancelAnimation() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    running = false;
    activeBase = null;
    if (canvas) canvas.classList.remove('is-active');
  }

  function startBleed(to, point, applyFn, onDone) {
    var v = viewport();
    var center = {
      x: Math.min(v.w, Math.max(0, point.x)),
      y: Math.min(v.h, Math.max(0, point.y))
    };

    var fromSource = to === 'dark' ? 'light' : 'dark';
    sizeCanvas();

    // If clicked mid-transition, freeze the live blended frame into a ping-pong FBO
    // and bleed the reverse theme's ink directly over it.
    if (running && activeBase) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      var frozen = frameAt(activeBase, Math.min(activeElapsed, PARAMS.duration));
      if (freeze(frozen)) fromSource = 'composite';
    }

    var base = {
      from: fromSource,
      to: to,
      center: center,
      maxDist: farthestCorner(center, v),
      seed: { x: Math.random() * 64 - 32, y: Math.random() * 64 - 32, angle: Math.random() * Math.PI * 2 }
    };

    running = true;
    activeBase = base;
    activeElapsed = 0;

    render(frameAt(base, 0));
    canvas.style.opacity = '1';
    canvas.classList.add('is-active');
    if (applyFn) applyFn();

    var t0 = performance.now();
    var fadeStart = 0;

    var finish = function () {
      rafId = 0;
      activeBase = null;
      running = false;
      canvas.classList.remove('is-active');
      if (onDone) onDone();
      // Keep valid light + dark GPU snapshots intact so reversing Dark <-> Light is instant.
      if (queued) {
        queued = false;
        schedule(300);
      }
    };

    var fade = function (ts) {
      var k = Math.min(1, (ts - fadeStart) / (FADE_OUT * 1000));
      canvas.style.opacity = String(1 - k);
      if (k < 1) rafId = requestAnimationFrame(fade);
      else finish();
    };

    var tick = function (now) {
      var elapsed = (now - t0) / 1000;
      activeElapsed = elapsed;
      render(frameAt(base, Math.min(elapsed, PARAMS.duration)));
      if (elapsed < PARAMS.duration) {
        rafId = requestAnimationFrame(tick);
      } else {
        fadeStart = now;
        rafId = requestAnimationFrame(fade);
      }
    };

    rafId = requestAnimationFrame(tick);
  }

  function run(to, point, applyFn, onDone) {
    if (reduced.matches || !ensureGL()) return false;

    if (hasValidPair()) {
      startBleed(to, point, applyFn, onDone);
      return true;
    }

    // Snapshots for this viewport/scroll are not ready yet: capture on-demand so the
    // click still gets the real WebGL2 ink bleed instead of falling back to a plain swap.
    if (pendingOnDemand) return true;
    pendingOnDemand = true;
    captureAll(true).then(function (ok) {
      pendingOnDemand = false;
      if (ok && hasValidPair()) {
        startBleed(to, point, applyFn, onDone);
      } else {
        if (applyFn) applyFn();
        if (onDone) onDone();
      }
    });
    return true;
  }

  function isIgnoredMutation(mutation) {
    var el = mutation.target && mutation.target.nodeType === 1 ? mutation.target : (mutation.target && mutation.target.parentElement);
    if (!el || !el.closest) return false;
    return Boolean(el.closest('.toast-container, #topbarSyncPill, .ink-canvas, .ui-tooltip'));
  }

  function init() {
    if (isCoarsePointer()) return;
    var app = document.getElementById('appContainer');
    if (app && 'MutationObserver' in window) {
      new MutationObserver(function (records) {
        if (running) return;
        for (var i = 0; i < records.length; i++) {
          if (!isIgnoredMutation(records[i])) {
            markDirty(1100);
            return;
          }
        }
      }).observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    window.addEventListener('resize', function () { markDirty(450); });
    window.addEventListener('scroll', function () { schedule(400); }, { passive: true });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) schedule(400); });
    var toggle = document.getElementById('btnThemeToggle');
    if (toggle) ['pointerenter', 'focus'].forEach(function (ev) {
      toggle.addEventListener(ev, function () { schedule(80); }, { passive: true });
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { schedule(400); });
    } else {
      schedule(1200);
    }
  }

  window.InkBleed = {
    run: run,
    isRunning: function () { return running || pendingOnDemand; },
    invalidate: markDirty,
    schedule: schedule,
    isReady: function () { return hasValidPair(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
