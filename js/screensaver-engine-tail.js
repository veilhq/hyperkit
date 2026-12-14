/* === Screensaver Engine: Registry, Activation & Event Handling === */

// Self-contained IIFE. Reads shared state from window.__ss
// (mutable primitives) and window.ss* (stable refs). No dependency on head's
// closure - all cross-file state flows through window.
(function () {
  "use strict";

  var $ = window.__ss;
  if (!$) {
    console.error("[screensaver] window.__ss missing - engine head failed to init.");
    return;
  }

  var animFrame = null;
  var clockInterval = null;
  var idleTimer = null;

  // ========== Public API ==========
  window.__screensaver = {
    getMode: function () { return $.currentMode; },
    setMode: function (m) {
      if (window.ssModes[m]) {
        $.currentMode = m;
        try { localStorage.setItem($.MODE_KEY, m); } catch (e) {}
        if (window.savePreference) window.savePreference($.MODE_KEY, m);
      }
    },
    getIdleTimeout: function () { return $.idleTimeout; },
    setIdleTimeout: function (ms) {
      $.idleTimeout = ms;
      try { localStorage.setItem($.IDLE_KEY, String(ms)); } catch (e) {}
      if (window.savePreference) window.savePreference($.IDLE_KEY, String(ms));
      resetIdleTimer();
    },
    getClockFace: function () { return $.clockFace; },
    setClockFace: function (face) {
      if (face !== "none" && !window.ssClockFaces[face]) return;
      $.clockFace = face;
      try { localStorage.setItem($.CLOCK_FACE_KEY, face); } catch (e) {}
      if (window.savePreference) window.savePreference($.CLOCK_FACE_KEY, face);
      // If the screensaver is live, swap the rendered face immediately and
      // keep the tick interval in sync with whether a face is shown.
      if ($.isActive) {
        applyClockFace();
        if ($.clockFace === "none") {
          if (clockInterval) { clearInterval(clockInterval); clockInterval = null; }
        } else if (!clockInterval) {
          clockInterval = setInterval(updateClock, 1000);
        }
      }
    },
    getUsePalette: function () { return $.usePalette; },
    setUsePalette: function (v) {
      $.usePalette = !!v;
      try { localStorage.setItem($.PALETTE_KEY, $.usePalette ? "1" : "0"); } catch (e) {}
      if (window.savePreference) window.savePreference($.PALETTE_KEY, $.usePalette ? "1" : "0");
    },
    getDitherPattern: function () { return $.ditherPattern; },
    setDitherPattern: function (p) {
      $.ditherPattern = p;
      try { localStorage.setItem($.DITHER_PATTERN_KEY, p); } catch (e) {}
      if (window.savePreference) window.savePreference($.DITHER_PATTERN_KEY, p);
    },
    getChaseHue: function () { return $.chaseHue; },
    setChaseHue: function (hue) {
      if (hue !== "red" && hue !== "morph" && hue !== "blue") return;
      $.chaseHue = hue;
      try { localStorage.setItem($.CHASE_HUE_KEY, hue); } catch (e) {}
      if (window.savePreference) window.savePreference($.CHASE_HUE_KEY, hue);
    },
    getChaseBase: function () { return $.chaseBase; },
    setChaseBase: function (base) {
      if (base !== "color" && base !== "black" && base !== "grey") return;
      $.chaseBase = base;
      try { localStorage.setItem($.CHASE_BASE_KEY, base); } catch (e) {}
      if (window.savePreference) window.savePreference($.CHASE_BASE_KEY, base);
    },
    getChaseMirror: function () { return $.chaseMirror; },
    setChaseMirror: function (v) {
      $.chaseMirror = !!v;
      try { localStorage.setItem($.CHASE_MIRROR_KEY, $.chaseMirror ? "1" : "0"); } catch (e) {}
      if (window.savePreference) window.savePreference($.CHASE_MIRROR_KEY, $.chaseMirror ? "1" : "0");
    },
    activate: function (mode) {
      if (mode && window.ssModes[mode]) $.currentMode = mode;
      activate();
    },
    dismiss: dismiss,
    toggle: function () { if ($.isActive) dismiss(); else activate(); },
    isActive: function () { return $.isActive; },
    // Live list: app-local mode files can register after the tail loads.
    get modes() { return Object.keys(window.ssModes); },
    preview: function (modeKey, extCtx, w, h) {
      var modes = window.ssModes;
      if (!modes[modeKey]) return;
      if (modes[modeKey].gl && modes[modeKey].preview) {
        modes[modeKey].preview(extCtx, w, h);
        return;
      }
      if (modes[modeKey].gl) {
        extCtx.fillStyle = "#000000";
        extCtx.fillRect(0, 0, w, h);
        extCtx.fillStyle = window.ssGetAccent();
        extCtx.font = "10px monospace";
        extCtx.textAlign = "center";
        extCtx.fillText("WebGL", w / 2, h / 2);
        return;
      }
      var origCtx = window.ssCtx;
      var origCanvas = window.ssCanvas;
      var proxyCanvas = { width: w, height: h };
      window.ssCtx = extCtx;
      window.ssCanvas = proxyCanvas;
      modes[modeKey].init();
      var frames = modeKey === "worm" ? 150 : modeKey === "dither" ? 30 : modeKey === "life" ? 80 : modeKey === "ferrofluid" ? 100 : modeKey === "rorschach" ? 1 : 60;
      for (var i = 0; i < frames; i++) {
        modes[modeKey].draw();
      }
      window.ssCtx = origCtx;
      window.ssCanvas = origCanvas;
    }
  };

  function resize() {
    var c = $.canvas;
    c.width = window.innerWidth;
    c.height = window.innerHeight;
    // Update shared refs (mode files use ssCanvas/ssCtx)
    window.ssCanvas = c;
    window.ssCtx = c.getContext("2d");
    var m = window.ssModes[$.currentMode];
    if (m && m.resize) m.resize();
  }

  function drawFrame() {
    var m = window.ssModes[$.currentMode];
    if (m) m.draw();
    animFrame = requestAnimationFrame(drawFrame);
  }

  // Tear down whatever face is currently mounted into clockEl, if any.
  function unmountClockFace() {
    var mounted = $.mountedClockFace;
    if (mounted && window.ssClockFaces[mounted] && window.ssClockFaces[mounted].unmount) {
      window.ssClockFaces[mounted].unmount($.clockEl);
    }
    $.mountedClockFace = null;
  }

  // Bring clockEl in sync with $.clockFace: "none" hides it; any other face is
  // (re)mounted and shown. Safe to call repeatedly - only remounts on a change.
  function applyClockFace() {
    var face = $.clockFace;
    if (face === "none" || !window.ssClockFaces[face]) {
      unmountClockFace();
      $.clockEl.style.display = "none";
      return;
    }
    if ($.mountedClockFace !== face) {
      unmountClockFace();
      $.clockEl.textContent = "";
      if (window.ssClockFaces[face].mount) window.ssClockFaces[face].mount($.clockEl);
      $.mountedClockFace = face;
    }
    $.clockEl.style.display = "";
    updateClock();
  }

  // Tick the active face. No-op when the clock is off.
  function updateClock() {
    var face = $.clockFace;
    if (face === "none" || !window.ssClockFaces[face]) return;
    if ($.mountedClockFace !== face) return; // not mounted yet; applyClockFace will tick
    window.ssClockFaces[face].update($.clockEl, new Date());
  }

  function activate() {
    if ($.isActive) return;
    var tag = document.activeElement ? document.activeElement.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (!window.ssModes[$.currentMode]) $.currentMode = window.ssModes.particles ? "particles" : Object.keys(window.ssModes)[0];
    if (!window.ssModes[$.currentMode]) return;

    $.isActive = true;
    resize();

    var mode = window.ssModes[$.currentMode];
    if (mode && mode.gl) {
      $.canvas.style.display = "none";
      window.ssGetGLCanvas().style.display = "";
    } else {
      $.canvas.style.display = "";
      if (window.ssGLCanvas) window.ssGLCanvas.style.display = "none";
    }

    window.ssCtx.fillStyle = "#000000";
    window.ssCtx.fillRect(0, 0, window.ssCanvas.width, window.ssCanvas.height);
    if (mode) mode.init();
    $.overlay.classList.add("active");
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    applyClockFace();
    if ($.clockFace !== "none") {
      clockInterval = setInterval(updateClock, 1000);
    }
    animFrame = requestAnimationFrame(drawFrame);
  }

  function dismiss() {
    if (!$.isActive) return;
    $.isActive = false;
    var m = window.ssModes[$.currentMode];
    if (m && m.cleanup) m.cleanup();
    $.overlay.classList.remove("active");
    document.body.style.overflow = "";
    document.documentElement.style.overflow = "";
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
    if (clockInterval) { clearInterval(clockInterval); clockInterval = null; }
    unmountClockFace();
    if (window.ssGLCanvas) window.ssGLCanvas.style.display = "none";
    $.canvas.style.display = "";
    resetIdleTimer();
  }

  function reducedMotion() {
    return document.documentElement.classList.contains("a11y-reduce-motion");
  }

  function resetIdleTimer() {
    if (idleTimer) clearTimeout(idleTimer);
    if ($.idleTimeout > 0 && !reducedMotion()) {
      idleTimer = setTimeout(activate, $.idleTimeout);
    }
  }

  // Dismiss on click or keypress. Window capture runs before app handlers, so the
  // dismissing input stops here instead of also acting on the page underneath.
  var justDismissed = false;
  var dismissEvents = ["mousedown", "keydown", "touchstart"];
  dismissEvents.forEach(function (evt) {
    window.addEventListener(evt, function (e) {
      if ($.isActive) {
        e.preventDefault();
        e.stopImmediatePropagation();
        justDismissed = true;
        dismiss();
        setTimeout(function () { justDismissed = false; }, 0);
        return;
      }
      resetIdleTimer();
    }, true);
  });

  // Track mouse position for interactive modes (shared state)
  $.overlay.addEventListener("mousemove", function (e) {
    var ms = window.ssMouseState;
    ms.prevX = ms.x; ms.prevY = ms.y;
    ms.x = e.clientX; ms.y = e.clientY;
    if (window.ssParticleState) {
      window.ssParticleState.mouseX = e.clientX;
      window.ssParticleState.mouseY = e.clientY;
    }
  });
  $.overlay.addEventListener("mouseleave", function () {
    var ms = window.ssMouseState;
    ms.prevX = ms.x; ms.prevY = ms.y;
    ms.x = -1; ms.y = -1;
    if (window.ssParticleState) {
      window.ssParticleState.mouseX = -1;
      window.ssParticleState.mouseY = -1;
    }
  });

  // Reset idle timer on movement/scroll
  ["mousemove", "scroll"].forEach(function (evt) {
    document.addEventListener(evt, function () {
      if (!$.isActive) resetIdleTimer();
    }, true);
  });

  // Keyboard shortcut: a bare s launches, never while typing or with a modifier held
  document.addEventListener("keydown", function (e) {
    if (justDismissed || e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    var el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
    if (e.key === "s") activate();
  });

  window.addEventListener("resize", function () {
    if ($.isActive) resize();
  });

  resetIdleTimer();
})();
