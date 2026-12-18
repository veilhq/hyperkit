/* ===== HyperKit: Accent and cursors =====
   Applies a palette from the shared theme (gradient map or custom accent, light or dark)
   to the root custom properties and tints the three cursors to the accent.
   Exposed as window.applyAccent(palette); calls window.onThemeChange(isLight) when present.
*/
(function () {
  "use strict";

  function applyRamp(rs, stops) {
    for (var i = 0; i < 5; i++) {
      if (stops && stops[i]) rs.setProperty('--ramp-' + i, stops[i]);
      else rs.removeProperty('--ramp-' + i);
    }
  }

  function cursorSvg(kind, hex) {
    var c = encodeURIComponent(hex), head = "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24' fill='";
    var arrow = "<path d='M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z'/>";
    var beam = "<path d='M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1'/><path d='M7 22h1a4 4 0 0 0 4-4V6a4 4 0 0 0-4-4H7'/>";
    var tail = "' stroke='" + c + "' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'>";
    if (kind === 'pointer') return head + c + tail + arrow + "</svg>\") 2 2, pointer";
    if (kind === 'text') return head + 'none' + tail + beam + "</svg>\") 10 10, text";
    return head + 'none' + tail + arrow + "</svg>\") 2 2, auto";
  }

  function applyLightPalette(rs) {
    var fixed = { '--accent': '#0000ff', '--accent-dim': '#0000cc', '--accent-glow': 'rgba(0,0,255,0.15)', '--accent-border': '#0000ff',
      '--warm': '#ffd500', '--cool': '#0000ff', '--comp': '#ff0000', '--success': '#007a00', '--warning': '#b35900',
      '--error': '#cc0000', '--info': '#0000ff', '--surface-active': 'var(--selected-wash)' };
    Object.keys(fixed).forEach(function (k) { rs.setProperty(k, fixed[k]); });
    applyRamp(rs, null);
  }

  function applyDarkPalette(rs, palette, hex) {
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    rs.setProperty('--accent', hex);
    rs.setProperty('--accent-dim', hex + 'cc');
    rs.setProperty('--accent-glow', 'rgba(' + r + ',' + g + ',' + b + ',0.06)');
    rs.setProperty('--accent-border', 'rgba(' + r + ',' + g + ',' + b + ',0.15)');
    if (typeof palette !== 'object') return;
    rs.setProperty('--warm', palette.warm);
    rs.setProperty('--cool', palette.cool);
    rs.setProperty('--comp', palette.comp);
    var sem = palette.semantics || { success: '#00ff41', warning: '#ffb000', error: '#ff3333', info: '#00cccc' };
    ['success', 'warning', 'error', 'info'].forEach(function (k) { if (sem[k]) rs.setProperty('--' + k, sem[k]); });
    applyRamp(rs, palette.ramp);
    rs.setProperty('--surface-active', 'var(--selected-wash)');
  }

  function applyAccent(palette) {
    if (!palette) return;
    var hex = typeof palette === 'string' ? palette : palette.accent;
    var root = document.documentElement, rs = root.style;
    if (typeof palette === 'object') root.classList.toggle('a11y-bw-theme', !!palette.lightMode);
    if (root.classList.contains('a11y-bw-theme')) { hex = '#0000ff'; applyLightPalette(rs); }
    else applyDarkPalette(rs, palette, hex);
    rs.setProperty('--cursor-default', cursorSvg('default', hex));
    rs.setProperty('--cursor-pointer', cursorSvg('pointer', hex));
    rs.setProperty('--cursor-text', cursorSvg('text', hex));
    if (window.onThemeChange) window.onThemeChange(root.classList.contains('a11y-bw-theme'));
  }

  window.applyAccent = applyAccent;
})();
