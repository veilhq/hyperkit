/* === Screensaver Mode: Glyph Chase (WebGL2 cell automaton) === */

    // Walkers chase across a cell grid painting hatch-glyph trails; painted regions
    // spread by copying neighbors, and the field slowly floods between blue and red eras.
    // Cell state and drawing run on the GPU (ping-pong textures); walkers step on the CPU.

    (function () {
      var MAX_AGENTS = 64;
      var CFG = {
        cell: 8, roots: 2, maxWalkers: 28, turn: 0, branch: 0.01, chase: 0.12, dodge: 0.3, apart: 6, juke: 14, wander: 0.06, rest: 40,
        spread: 0.06, grow: 0.02, erode: 0.3, clearErode: 0.6, mutate: 0.008, speed: 12, head: 1
      };
      // Era cycle in seconds: hold one palette, then new paint switches and the field floods.
      // Each era opens with CLEAR seconds of stronger erosion so the field thins, then refills.
      var HOLD = 150, LEAD = 8, FLOOD = 14, CLEAR = 25;
      // Tide: coverage is sampled every SAMPLE seconds; past TIDE_AT painted, RECEDE seconds
      // of hole-punching and erosion on a soft envelope creep the field back to solid base.
      var SAMPLE = 2, TIDE_AT = 0.55, RECEDE = 50, TIDE_CLEAR = 0.0012, TIDE_ERODE = 0.55;

      var VS = [
        '#version 300 es',
        'void main() {',
        '    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);',
        '    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
        '}'
      ].join('\n');

      var SIM_FS = [
        '#version 300 es',
        'precision highp float;',
        'precision highp int;',
        'uniform sampler2D uState;',
        'uniform ivec2 uGrid;',
        'uniform float uSeed;',
        'uniform float uSpread;',
        'uniform float uGrow;',
        'uniform float uErode;',
        'uniform float uClear;',
        'uniform float uMutate;',
        'uniform float uEra;',
        'uniform float uCommit;',
        'uniform int uCount;',
        'uniform int uHalf;',
        'uniform vec4 uAgents[' + MAX_AGENTS + '];',
        'out vec4 o;',
        '',
        'float hash(vec3 p) {',
        '    p = fract(p * 0.1031);',
        '    p += dot(p, p.zyx + 31.32);',
        '    return fract((p.x + p.y) * p.z);',
        '}',
        '',
        'void main() {',
        '    ivec2 c = ivec2(gl_FragCoord.xy);',
        '    // Mirror mode keeps only the left uHalf columns; the draw pass reflects them',
        '    if (uHalf > 0 && c.x >= uHalf) { o = vec4(0.0); return; }',
        '    vec2 fc = vec2(c);',
        '    vec4 s = texelFetch(uState, c, 0);',
        '',
        '    // Voter model: copy a random neighbor; painted cells erode into empty ones at uErode',
        '    float rate = s.r > 0.0 ? uSpread : uGrow;',
        '    if (hash(vec3(fc, uSeed)) < rate) {',
        '        int k = int(hash(vec3(fc, uSeed + 17.0)) * 4.0);',
        '        ivec2 d = k == 0 ? ivec2(1, 0) : k == 1 ? ivec2(-1, 0) : k == 2 ? ivec2(0, 1) : ivec2(0, -1);',
        '        ivec2 nb = c + d;',
        '        // Past the centerline or the left edge, the neighbor is its reflection',
        '        if (uHalf > 0) nb.x = nb.x < 0 ? -1 - nb.x : nb.x >= uHalf ? 2 * uHalf - 1 - nb.x : nb.x;',
        '        vec4 n = texelFetch(uState, (nb + uGrid) % uGrid, 0);',
        '        if (n.r > 0.0) s = n;',
        '        else if (s.r > 0.0 && hash(vec3(fc, uSeed + 23.0)) < uErode) s = vec4(0.0);',
        '    }',
        '',
        '    if (s.r > 0.0 && hash(vec3(fc, uSeed + 71.0)) < uClear) s = vec4(0.0);',
        '',
        '    if (s.r > 0.0 && hash(vec3(fc, uSeed + 31.0)) < uMutate) {',
        '        s.g = floor(hash(vec3(fc, uSeed + 47.0)) * 8.0) / 255.0;',
        '    }',
        '    if (uCommit >= 0.0 && s.r > 0.0) s.b = uCommit;',
        '',
        '    s.a = 0.0;',
        '    for (int i = 0; i < ' + MAX_AGENTS + '; i++) {',
        '        if (i >= uCount) break;',
        '        vec4 a = uAgents[i];',
        '        if (ivec2(a.xy) == c) {',
        '            // z = palette index, plus 100 for chasers that draw a head',
        '            float head = a.z >= 100.0 ? 1.0 : 0.0;',
        '            float g = a.w >= 0.0 ? a.w : floor(hash(vec3(fc, uSeed + 59.0)) * 8.0);',
        '            s = vec4(mod(a.z, 100.0) / 255.0, g / 255.0, uEra, max(s.a, head));',
        '        }',
        '    }',
        '    o = s;',
        '}'
      ].join('\n');

      var DRAW_FS = [
        '#version 300 es',
        'precision highp float;',
        'precision highp int;',
        'uniform sampler2D uState;',
        'uniform ivec2 uGrid;',
        'uniform float uCell;',
        'uniform float uBase;',
        'uniform float uTarget;',
        'uniform float uAmt;',
        'uniform int uHead;',
        'uniform vec3 uField;',
        'uniform float uDark;',
        'uniform float uFold;',
        'out vec4 o;',
        '',
        'const vec3 BLUE = vec3(0.09, 0.13, 0.80);',
        'const vec3 RED = vec3(0.86, 0.14, 0.08);',
        '// Slots 1-4 are base-family tones, 5-8 are accents',
        'const vec3 COOL[8] = vec3[](',
        '    vec3(0.05, 0.08, 0.45), vec3(0.22, 0.32, 0.98), vec3(0.58, 0.62, 0.92), vec3(0.02, 0.02, 0.05),',
        '    vec3(1.00, 0.85, 0.20), vec3(0.85, 0.20, 0.75), vec3(0.20, 1.00, 0.55), vec3(0.90, 0.18, 0.12)',
        ');',
        'const vec3 WARM[8] = vec3[](',
        '    vec3(0.50, 0.04, 0.04), vec3(0.97, 0.28, 0.10), vec3(0.95, 0.52, 0.45), vec3(0.02, 0.02, 0.03),',
        '    vec3(1.00, 0.72, 0.15), vec3(0.60, 0.20, 0.75), vec3(0.20, 1.00, 0.55), vec3(0.22, 0.32, 0.95)',
        ');',
        '',
        '// 4x4 sub-pixel hatch patterns inside a cell',
        'float glyph(int id, ivec2 p) {',
        '    if (id == 0) return 1.0;',
        '    if (id == 1) return float((p.x + p.y) % 2 == 0);',
        '    if (id == 2) return float(p.y % 2 == 0);',
        '    if (id == 3) return float(p.x % 2 == 0);',
        '    if (id == 4) return float(min(p.x, p.y) == 0 || max(p.x, p.y) == 3);',
        '    if (id == 5) return float(p.x == p.y || p.x == 3 - p.y);',
        '    if (id == 6) return float(p.x > 0 && p.x < 3 && p.y > 0 && p.y < 3);',
        '    return float(p.x == p.y);',
        '}',
        '',
        'void main() {',
        '    vec2 fc = gl_FragCoord.xy;',
        '    // Mirror mode: pixels right of the screen centerline draw their reflection',
        '    if (uFold > 0.0 && fc.x > uFold * 0.5) fc.x = uFold - fc.x;',
        '    ivec2 c = ivec2(floor(fc / uCell)) % uGrid;',
        '    vec2 l = fc - floor(fc / uCell) * uCell;',
        '    ivec2 p = ivec2(min(floor(l / (uCell / 4.0)), vec2(3.0)));',
        '    vec4 s = texelFetch(uState, c, 0);',
        '    int idx = int(s.r * 255.0 + 0.5);',
        '    int gi = int(s.g * 255.0 + 0.5);',
        '',
        '    float era = mix(idx > 0 ? s.b : uBase, uTarget, uAmt);',
        '    vec3 hue = mix(BLUE, RED, era);',
        '    vec3 base = mix(hue, uField, uDark);',
        '    vec3 col = base;',
        '    if (idx > 0) {',
        '        int slot = (idx - 1) & 7;',
        '        vec3 ink = mix(COOL[slot], WARM[slot], era);',
        '        // On a dark field the near-black ink would vanish, so it paints the era hue instead',
        '        if (slot == 3) ink = mix(ink, hue, uDark);',
        '        col = mix(mix(base, vec3(0.0), 0.5), ink, glyph(gi & 7, p));',
        '    }',
        '',
        '    for (int dy = 0; dy < 3; dy++) {',
        '        for (int dx = 0; dx < 3; dx++) {',
        '            if (dx >= uHead || dy >= uHead) continue;',
        '            ivec2 h = (c - ivec2(dx, dy) + uGrid) % uGrid;',
        '            if (texelFetch(uState, h, 0).a > 0.5) col = vec3(1.0);',
        '        }',
        '    }',
        '',
        '    if (uCell >= 4.0 && (l.x >= uCell - 1.0 || l.y >= uCell - 1.0)) col *= 0.6;',
        '    o = vec4(col, 1.0);',
        '}'
      ].join('\n');

      // Palette indices 1..8 with weights; base-family tones dominate, accents stay sparse
      var COOL_W = [4, 5, 4, 3, 1.6, 1, 0.5, 0.6];
      var WARM_W = [5, 6, 3, 3, 2.2, 0.8, 0.3, 0.6];
      var DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      // Dark field colors for the base setting; "color" has no entry and keeps the era hue.
      var FIELDS = { black: [0.016, 0.016, 0.02], grey: [0.36, 0.36, 0.36] };

      var gl = null, sim = null, draw = null, vao = null, canvas = null;
      var tex = [], cur = 0, cols = 0, rows = 0, cellDev = 8;
      // Mirror mode: half is the kept column count (0 when off); walkers roam walkCols and fold into the kept half.
      var half = 0, walkCols = 0;
      var walkers = [], agentBuf = new Float32Array(MAX_AGENTS * 4);
      var acc = 0, last = 0;
      var era = { base: 0, phase: 0, cycles: 0 };
      var tag = { hunter: 0, rest: 0 };
      var tide = { since: -1, sampleIn: SAMPLE, buf: null };

      function reducedMotion() {
        return document.documentElement.classList.contains("a11y-reduce-motion") ||
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      }

      function compile(type, src) {
        var sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        return sh;
      }

      function program(fs) {
        var pr = gl.createProgram();
        gl.attachShader(pr, compile(gl.VERTEX_SHADER, VS));
        gl.attachShader(pr, compile(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(pr);
        if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
        var u = {};
        var n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < n; i++) {
          var name = gl.getActiveUniform(pr, i).name.replace('[0]', '');
          u[name] = gl.getUniformLocation(pr, name);
        }
        return { pr: pr, u: u };
      }

      function makeTarget() {
        var t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        var fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        return { t: t, fb: fb };
      }

      // --- Era cycle ---
      // Pinned era from the color setting: 0 blue, 1 red, -1 when morphing.
      function pinnedEra() {
        var hue = window.__ss && window.__ss.chaseHue;
        return hue === "red" ? 1 : hue === "blue" ? 0 : -1;
      }
      function chaseBase() { return (window.__ss && window.__ss.chaseBase) || "color"; }
      function flooding() { return era.phase >= HOLD; }
      function paintEra() { return flooding() ? 1 - era.base : era.base; }
      function floodAmt() {
        var t = Math.max(0, Math.min(1, (era.phase - HOLD - LEAD) / FLOOD));
        return t * t * (3 - 2 * t);
      }

      // Tide strength 0..1: zero while paint builds, a sine swell across the recede window.
      function tideAmt() {
        return tide.since < 0 ? 0 : Math.sin(Math.PI * Math.min(1, tide.since / RECEDE));
      }

      // Fraction of cells holding paint, read back from the current state texture.
      function coverage() {
        var size = cols * rows * 4;
        if (!tide.buf || tide.buf.length !== size) tide.buf = new Uint8Array(size);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tex[cur].fb);
        gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, tide.buf);
        var painted = 0;
        for (var i = 0; i < size; i += 4) if (tide.buf[i]) painted++;
        return painted / ((half || cols) * rows);
      }

      function stepTide(dt) {
        if (tide.since >= 0) {
          tide.since += dt;
          if (tide.since >= RECEDE) tide.since = -1;
          return;
        }
        tide.sampleIn -= dt;
        if (tide.sampleIn > 0) return;
        tide.sampleIn = SAMPLE;
        if (coverage() > TIDE_AT) tide.since = 0;
      }

      // --- Walkers ---
      function pickColor() {
        var w = paintEra() ? WARM_W : COOL_W;
        var total = 0, i;
        for (i = 0; i < w.length; i++) total += w[i];
        var r = Math.random() * total;
        for (i = 0; i < w.length; i++) { r -= w[i]; if (r < 0) return i + 1; }
        return 1;
      }
      function pickGlyph() {
        var r = Math.random();
        if (r < 0.4) return 0;
        if (r < 0.7) return -1;
        return 1 + Math.floor(Math.random() * 7);
      }
      function newWalker(x, y, dir, root) {
        return { x: x, y: y, dir: dir, root: root, color: pickColor(), glyph: pickGlyph(),
          life: root ? Infinity : 10 + Math.floor(Math.random() * 60) };
      }
      function wrapDelta(d, n) { return d > n / 2 ? d - n : d < -n / 2 ? d + n : d; }

      // Heading toward (dx, dy), picking the axis at random weighted by distance so
      // approaches come in as staircases instead of locking into a lane beside the target.
      function headingTo(dx, dy) {
        var ax = Math.abs(dx), ay = Math.abs(dy);
        if (Math.random() * (ax + ay) < ax) return dx >= 0 ? 0 : 2;
        return dy >= 0 ? 1 : 3;
      }
      function turnAside(dir) { return (dir + (Math.random() < 0.5 ? 1 : 3)) % 4; }
      function meander(w) { if (Math.random() < CFG.wander) w.dir = turnAside(w.dir); }

      // The first two roots play tag, each meandering on its own path. The hunter is
      // pulled toward the runner, which jukes sideways when it closes in. Inside CFG.apart
      // the roles swap and the new hunter rests CFG.rest steps while the runner flees.
      function playTag(pair) {
        var hunter = pair[tag.hunter], runner = pair[1 - tag.hunter];
        var dx = wrapDelta(runner.x - hunter.x, walkCols), dy = wrapDelta(runner.y - hunter.y, rows);
        var dist = Math.abs(dx) + Math.abs(dy);
        if (tag.rest > 0) {
          tag.rest--;
        } else if (dist < CFG.apart) {
          tag.hunter = 1 - tag.hunter;
          tag.rest = CFG.rest;
          var swap = hunter; hunter = runner; runner = swap;
          dx = -dx; dy = -dy;
        }
        if (dist === 0) {
          hunter.dir = turnAside(hunter.dir);
          runner.dir = (hunter.dir + 2) % 4;
          return;
        }
        if (tag.rest > 0) {
          meander(hunter);
          if (Math.random() < CFG.chase) runner.dir = headingTo(dx, dy);
          else meander(runner);
          return;
        }
        if (Math.random() < CFG.chase) hunter.dir = headingTo(dx, dy);
        else meander(hunter);
        if (dist < CFG.juke && Math.random() < CFG.dodge) runner.dir = turnAside(headingTo(dx, dy));
        else meander(runner);
      }

      function stepWalkers() {
        var roots = walkers.filter(function (w) { return w.root; });
        var born = [];
        if (roots.length > 1) playTag(roots);
        walkers.forEach(function (w) {
          var tagged = roots.length > 1 && (w === roots[0] || w === roots[1]);
          if (!tagged && Math.random() < CFG.turn) {
            w.dir = turnAside(w.dir);
          }
          w.x = (w.x + DIRS[w.dir][0] + walkCols) % walkCols;
          w.y = (w.y + DIRS[w.dir][1] + rows) % rows;
          if (Math.random() < CFG.branch && walkers.length + born.length < Math.min(CFG.maxWalkers, MAX_AGENTS)) {
            var b = newWalker(w.x, w.y, turnAside(w.dir), false);
            if (Math.random() < 0.5) b.color = w.color;
            born.push(b);
          }
          // Roots repick their ink now and then so long runs keep varying
          if (w.root && Math.random() < 0.004) { w.color = pickColor(); w.glyph = pickGlyph(); }
          w.life--;
        });
        walkers = walkers.filter(function (w) { return w.life > 0; }).concat(born);
      }

      // --- GPU passes ---
      function simPass(n, rates, commit) {
        gl.useProgram(sim.pr);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tex[1 - cur].fb);
        gl.viewport(0, 0, cols, rows);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex[cur].t);
        gl.uniform1i(sim.u.uState, 0);
        gl.uniform2i(sim.u.uGrid, cols, rows);
        gl.uniform1f(sim.u.uSeed, Math.random() * 1000);
        gl.uniform1f(sim.u.uSpread, rates ? CFG.spread : 0);
        var swell = tideAmt();
        gl.uniform1f(sim.u.uGrow, rates ? CFG.grow * (1 - swell) : 0);
        var clearing = era.cycles > 0 && era.phase < CLEAR;
        var erode = clearing ? CFG.clearErode : CFG.erode;
        gl.uniform1f(sim.u.uErode, rates ? Math.max(erode, erode + (TIDE_ERODE - erode) * swell) : 0);
        gl.uniform1f(sim.u.uClear, rates ? TIDE_CLEAR * swell : 0);
        gl.uniform1f(sim.u.uMutate, rates ? CFG.mutate : 0);
        gl.uniform1f(sim.u.uEra, paintEra());
        gl.uniform1f(sim.u.uCommit, commit);
        gl.uniform1i(sim.u.uCount, n);
        gl.uniform1i(sim.u.uHalf, half);
        gl.uniform4fv(sim.u.uAgents, agentBuf);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        cur = 1 - cur;
      }

      function simStep() {
        stepWalkers();
        var n = Math.min(walkers.length, MAX_AGENTS);
        for (var i = 0; i < n; i++) {
          var w = walkers[i];
          agentBuf[i * 4] = half && w.x >= half ? walkCols - 1 - w.x : w.x;
          agentBuf[i * 4 + 1] = w.y;
          agentBuf[i * 4 + 2] = w.color + (w.root ? 100 : 0);
          agentBuf[i * 4 + 3] = w.glyph;
        }
        simPass(n, true, -1);
      }

      function render() {
        gl.useProgram(draw.pr);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex[cur].t);
        gl.uniform1i(draw.u.uState, 0);
        gl.uniform2i(draw.u.uGrid, cols, rows);
        gl.uniform1f(draw.u.uCell, cellDev);
        gl.uniform1f(draw.u.uBase, era.base);
        gl.uniform1f(draw.u.uTarget, 1 - era.base);
        gl.uniform1f(draw.u.uAmt, floodAmt());
        gl.uniform1i(draw.u.uHead, CFG.head);
        var field = FIELDS[chaseBase()];
        gl.uniform3fv(draw.u.uField, field || FIELDS.black);
        gl.uniform1f(draw.u.uDark, field ? 1 : 0);
        gl.uniform1f(draw.u.uFold, half ? canvas.width : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      // --- Lifecycle ---
      function ensureContext() {
        canvas = ssGetGLCanvas();
        var ctx = canvas.getContext('webgl2', { alpha: false, antialias: false });
        if (!ctx) return false;
        if (ctx !== gl || ctx.isContextLost() || !sim) {
          gl = ctx;
          tex = [];
          sim = program(SIM_FS);
          draw = program(DRAW_FS);
          vao = gl.createVertexArray();
        }
        return !gl.isContextLost();
      }

      function reset() {
        var dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(window.innerWidth * dpr);
        canvas.height = Math.round(window.innerHeight * dpr);
        cellDev = Math.max(2, Math.round(CFG.cell * dpr));
        cols = Math.max(8, Math.ceil(canvas.width / cellDev));
        rows = Math.max(8, Math.ceil(canvas.height / cellDev));
        half = window.__ss && window.__ss.chaseMirror ? Math.ceil(canvas.width / 2 / cellDev) : 0;
        walkCols = half ? half * 2 : cols;
        tex.forEach(function (o) { gl.deleteTexture(o.t); gl.deleteFramebuffer(o.fb); });
        tex = [makeTarget(), makeTarget()];
        cur = 0;
        walkers = [];
        tag.hunter = 0;
        tag.rest = 0;
        tide.since = -1;
        tide.sampleIn = SAMPLE;
        var spread = Math.min(walkCols, rows) * 0.2;
        for (var i = 0; i < CFG.roots; i++) {
          walkers.push(newWalker(
            Math.floor(walkCols / 2 +(Math.random() - 0.5) * spread * 2),
            Math.floor(rows / 2 + (Math.random() - 0.5) * spread * 2),
            Math.floor(Math.random() * 4), true));
        }
        acc = 0;
        last = performance.now();
      }

      function chaseInit() {
        try {
          if (!ensureContext()) return;
        } catch (e) {
          console.error('[glyph-chase] WebGL setup failed', e);
          sim = null;
          return;
        }
        var pinned = pinnedEra();
        era.base = pinned >= 0 ? pinned : (Math.random() < 0.5 ? 0 : 1);
        era.phase = 0;
        era.cycles = 0;
        reset();
      }

      function chaseDraw() {
        if (!gl || !sim || gl.isContextLost() || !tex.length) return;
        var now = performance.now();
        var scale = reducedMotion() ? 0.15 : 1;
        var dt = Math.min(0.1, (now - last) / 1000) * scale;
        last = now;

        gl.bindVertexArray(vao);
        gl.disable(gl.BLEND);
        acc += dt * CFG.speed;
        var steps = 0;
        while (acc >= 1 && steps < 4) { simStep(); acc -= 1; steps++; }
        if (acc > 4) acc = 0;

        stepTide(dt);
        // A pinned color holds phase at 0, so the field never floods to the other era
        if (pinnedEra() < 0) era.phase += dt;
        if (era.phase >= HOLD + LEAD + FLOOD) {
          // Bake the flooded era into every painted cell, then hold the new palette
          era.base = 1 - era.base;
          era.phase = 0;
          era.cycles++;
          simPass(0, false, era.base);
        }
        render();
        gl.bindVertexArray(null);
      }

      function chaseResize() {
        if (gl && sim && !gl.isContextLost()) reset();
      }

      function chaseCleanup() {
        // Keep GL resources; init rebuilds the grid for the next activation
      }

      // Static 2D approximation for the settings card: a few walks painted on the
      // pinned era's base, or split blue | red when the color setting is morph.
      var PREVIEW = [
        { base: '#1721cc', shade: '#0c1166', weights: [4, 5, 4, 3, 1.2, 0.8],
          inks: ['#0d1473', '#3852fa', '#949eeb', '#05050d', '#ffd933', '#d933bf'] },
        { base: '#db2414', shade: '#6e120a', weights: [5, 6, 3, 3, 1.6, 0.6],
          inks: ['#800a0a', '#f7471a', '#f28573', '#050508', '#ffb826', '#9933bf'] }
      ];
      function chasePreview(ctx, w, h) {
        var cell = 6;
        var c = Math.ceil(w / cell), r = Math.ceil(h / cell);
        var pinned = pinnedEra();
        var split = pinned >= 0 ? -1 : Math.floor(c / 2);
        function eraAt(x) { return split < 0 ? pinned : (x < split ? 0 : 1); }
        // A dark base swaps the field and shade for the dark field, and the near-black ink for the era hue.
        var field = FIELDS[chaseBase()];
        var mirror = !!(window.__ss && window.__ss.chaseMirror);
        function shadeHex(rgb, amount) {
          return '#' + rgb.map(function (v) { return ('0' + Math.round(v * amount * 255).toString(16)).slice(-2); }).join('');
        }
        var palettes = PREVIEW.map(function (pal) {
          if (!field) return pal;
          var inks = pal.inks.slice();
          inks[3] = pal.base;
          return { base: shadeHex(field, 1), shade: shadeHex(field, 0.5), weights: pal.weights, inks: inks };
        });
        ctx.fillStyle = palettes[split < 0 ? pinned : 0].base;
        ctx.fillRect(0, 0, w, h);
        if (split >= 0) {
          ctx.fillStyle = palettes[1].base;
          ctx.fillRect(split * cell, 0, w - split * cell, h);
        }
        function pick() {
          var weights = PREVIEW[Math.max(pinned, 0)].weights, total = 0, i = 0;
          weights.forEach(function (wt) { total += wt; });
          var t = Math.random() * total;
          while (i < weights.length - 1 && (t -= weights[i]) > 0) i++;
          return i;
        }
        function paint(x, y, ink, g) {
          var px = x * cell, py = y * cell, s = cell / 4;
          var pal = palettes[eraAt(x)];
          ctx.fillStyle = pal.shade;
          ctx.fillRect(px, py, cell, cell);
          ctx.fillStyle = pal.inks[ink];
          for (var j = 0; j < 4; j++) {
            for (var i = 0; i < 4; i++) {
              var on = g === 0 || (g === 1 && (i + j) % 2 === 0) || (g === 2 && j % 2 === 0) || (g === 3 && i % 2 === 0);
              if (on) ctx.fillRect(px + i * s, py + j * s, s, s);
            }
          }
        }
        for (var k = 0; k < 7; k++) {
          var x = Math.floor(c / 2 + (Math.random() - 0.5) * c * 0.6);
          var y = Math.floor(r / 2 + (Math.random() - 0.5) * r * 0.6);
          var d = Math.floor(Math.random() * 4), ink = pick(), g = Math.floor(Math.random() * 4);
          for (var n = 0; n < 90; n++) {
            if (Math.random() < 0.12) d = (d + (Math.random() < 0.5 ? 1 : 3)) % 4;
            x = (x + DIRS[d][0] + c) % c;
            y = (y + DIRS[d][1] + r) % r;
            paint(x, y, ink, g);
            if (mirror) paint(c - 1 - x, y, ink, g);
          }
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x * cell, y * cell, cell, cell);
        if (mirror) ctx.fillRect((c - 1 - x) * cell, y * cell, cell, cell);
      }

      ssModes['glyph-chase'] = {
        init: chaseInit,
        draw: chaseDraw,
        resize: chaseResize,
        cleanup: chaseCleanup,
        preview: chasePreview,
        gl: true,
        meta: { name: "Glyph Chase", icon: "route", desc: "Walkers chase across a cell grid painting glyph trails - the field floods blue to red and back" }
      };
    })();
