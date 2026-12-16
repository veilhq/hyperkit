/* ===== Hyperkit - Visualization Primitives (window.HvViz) =====
   Vanilla renderers for the viz-* CSS primitives (css/viz.css). No frameworks,
   no charting library - SVG for donut/bar/stacked/legend, <canvas> for line/spark.

   Self-contained IIFE, idempotent, strict mode - same idiom as HvToast/HvUtils.
   Load once, ahead of app scripts that call it.

   API (all take a container element or its id):
     HvViz.donut(target, { segments:[{label,value,color}], total?, totalLabel?, thickness?, gap? })
     HvViz.bars(target, { rows:[{label,value,color?}], max? })
     HvViz.cellBar(target, { value, max, color?, cells?, ramp?, emptyMessage? })
     HvViz.segmentDisplay(target, { value, color?, emptyMessage? })   // 7-segment numeric
     HvViz.flip(target, { value, color?, emptyMessage? })             // split-flap cards
     HvViz.stackedBar(target, { segments:[{label,value,color}], legend? })
     HvViz.teamBars(target, { rows:[{name,meta?,segments:[{label,value,color?}]}] })
     HvViz.legend(target, items:[{label,color,style?}])   // style: 'swatch'|'line'|'line-dashed'
     HvViz.lineChart(target, { series:[{points:[y...],color?,dashed?}], xLabels?, yMax?, yTitle?, xTitle?, todayIndex?, todayLabel?, legend? })
     HvViz.sparkline(target, { values:[n...], color?, baseline?, showValues? })
     HvViz.timeline(target, { domain:{start,end}, today?, phaseKinds:[...], bands?:[{start,end,label,current}],
       lanes:[{id,label,sub?,meta?,spans:[{start,end,kind,label?}],progress?(0..1),markers:[{id,date,baseline?,icon,tone?,tooltip?,ariaLabel?}]}],
       onLaneClick?(laneId), onMarkerClick?(laneId, markerId) })   // returns the root element
     HvViz.timelinePhaseColor(phaseKinds, kind)   // the ramp color timeline uses for a kind (for legends)

   Colors: pass explicit per-item colors, or omit to fall back to the shared
   palette (accent/warm/cool/... resolved from tokens at render time).
*/
(function initHvViz() {
  'use strict';
  if (window.HvViz) return; // idempotent

  // --- helpers -----------------------------------------------------------
  function el(target) {
    return typeof target === 'string' ? document.getElementById(target) : target;
  }
  function token(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  // Default categorical palette - token-resolved, cycles for extra segments.
  function palette() {
    return [
      token('--accent', '#00ff41'),
      token('--warm', '#ffb000'),
      token('--cool', '#00cccc'),
      token('--comp', '#ff3333'),
      token('--text-muted', '#909090'),
      token('--accent-dim', '#00cc33')
    ];
  }
  function colorAt(i, explicit) {
    if (explicit) return explicit;
    var p = palette();
    return p[i % p.length];
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function svgEl(tag, attrs) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (var k in attrs) if (attrs.hasOwnProperty(k)) e.setAttribute(k, attrs[k]);
    return e;
  }
  function emptyState(node, msg) {
    clear(node);
    var d = document.createElement('div');
    d.className = 'viz-empty';
    d.textContent = msg || 'No data available';
    node.appendChild(d);
  }
  // Canvas hi-DPI setup - returns {ctx, w, h} or null if no element.
  function setupCanvas(canvas, fallbackH) {
    if (!canvas) return null;
    var container = canvas.parentElement;
    var dpr = window.devicePixelRatio || 1;
    var w = container.offsetWidth;
    var h = container.offsetHeight || fallbackH;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return { ctx: ctx, w: w, h: h };
  }

  // --- legend ------------------------------------------------------------
  function legend(target, items) {
    var node = el(target);
    if (!node) return;
    clear(node);
    node.className = 'viz-legend';
    (items || []).forEach(function (it) {
      var item = document.createElement('div');
      item.className = 'viz-legend-item';
      var mark = document.createElement('div');
      var style = it.style || 'swatch';
      if (style === 'line') {
        mark.className = 'viz-legend-line';
        mark.style.background = it.color;
      } else if (style === 'line-dashed') {
        mark.className = 'viz-legend-line-dashed';
      } else {
        mark.className = 'viz-legend-swatch';
        mark.style.background = it.color;
      }
      item.appendChild(mark);
      var label = document.createElement('span');
      label.textContent = it.label;
      item.appendChild(label);
      node.appendChild(item);
    });
  }

  // --- donut / ring (SVG stroke-dasharray) -------------------------------
  function donut(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var segs = (opts.segments || []).filter(function (s) { return s.value > 0; });
    var total = opts.total != null
      ? opts.total
      : segs.reduce(function (a, s) { return a + s.value; }, 0);

    if (!segs.length || total <= 0) { emptyState(node, opts.emptyMessage); return; }

    clear(node);
    node.className = 'viz-donut-wrap';

    // Geometry: viewBox 100x100, radius chosen so stroke sits inside.
    var thickness = opts.thickness || 10;
    var gap = opts.gap != null ? opts.gap : 2;
    var r = 50 - thickness / 2;
    var circ = 2 * Math.PI * r;

    var donutBox = document.createElement('div');
    donutBox.className = 'viz-donut';
    var svg = svgEl('svg', { viewBox: '0 0 100 100', role: 'img' });

    // Track ring
    svg.appendChild(svgEl('circle', {
      class: 'viz-donut-track', cx: 50, cy: 50, r: r, 'stroke-width': thickness
    }));

    // Length normalization so small slices stay visible without dots:
    //   1. Any slice whose TRUE share is below the minimum visible fraction
    //      (minArc/circ ~ 7.78%) is floored to that minimum - bumped up so it
    //      can render as an arc.
    //   2. The slices above the floor split the REMAINING fraction
    //      (1 - sum of floored fractions), proportioned among their own values.
    // Original segment order is preserved (no sorting). The tooltip still
    // reports each slice's true percentage; only the drawn length is adjusted.
    var minFrac = (gap + thickness) / circ;  // ~ 7.78% floor for a visible arc

    // Pass 1 - decide floored vs free, in the caller's original order.
    var flooredSum = 0;     // sum of floored display fractions
    var freeValue = 0;      // sum of values for non-floored slices
    var meta = segs.map(function (s) {
      var trueFrac = total > 0 ? s.value / total : 0;
      var floored = trueFrac < minFrac;
      if (floored) flooredSum += minFrac;
      else freeValue += s.value;
      return { s: s, trueFrac: trueFrac, floored: floored };
    });
    // Guard: if floors would consume the whole ring (many tiny slices), cap the
    // floor fraction so `remaining` can't go negative.
    var remaining = 1 - flooredSum;
    if (remaining < 0) { remaining = 0; }

    // Pass 2 - assign each slice its display fraction.
    meta.forEach(function (m) {
      if (m.floored) {
        m.dispFrac = minFrac;
      } else {
        m.dispFrac = freeValue > 0 ? (m.s.value / freeValue) * remaining : 0;
      }
    });

    // Render - every slice is a full-thickness round-capped arc.
    var offset = 0;
    meta.forEach(function (m, i) {
      var s = m.s, color = colorAt(i, s.color);
      var slotLen = m.dispFrac * circ;
      var dash = Math.max(0.01, slotLen - gap - thickness);
      var pad = (slotLen - (dash + thickness)) / 2;

      // TRUE percentage (not display-adjusted) for the tooltip + accessible name.
      var segLabel = s.label + ': ' + s.value + ' (' + Math.round(m.trueFrac * 100) + '%)';
      var arc = svgEl('circle', {
        class: 'viz-donut-seg',
        cx: 50, cy: 50, r: r,
        stroke: color,
        'stroke-width': thickness,
        'stroke-linecap': 'round',
        'stroke-dasharray': dash.toFixed(3) + ' ' + (circ - dash).toFixed(3),
        'stroke-dashoffset': (-(offset + pad + thickness / 2)).toFixed(3),
        'data-tooltip': segLabel,
        'aria-label': segLabel
      });
      svg.appendChild(arc);
      offset += slotLen;
    });
    donutBox.appendChild(svg);

    // Center total
    var center = document.createElement('div');
    center.className = 'viz-donut-center';
    var totalEl = document.createElement('div');
    totalEl.className = 'viz-donut-total';
    totalEl.textContent = total;
    center.appendChild(totalEl);
    if (opts.totalLabel) {
      var lbl = document.createElement('div');
      lbl.className = 'viz-donut-total-label';
      lbl.textContent = opts.totalLabel;
      center.appendChild(lbl);
    }
    donutBox.appendChild(center);
    node.appendChild(donutBox);

    // Legend
    if (opts.legend !== false) {
      var legendNode = document.createElement('div');
      node.appendChild(legendNode);
      legend(legendNode, segs.map(function (s, i) {
        return { label: s.label + ' (' + s.value + ')', color: colorAt(i, s.color) };
      }));
    }
  }

  // --- horizontal bars ---------------------------------------------------
  function bars(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var rows = opts.rows || [];
    if (!rows.length) { emptyState(node, opts.emptyMessage); return; }
    var max = opts.max != null
      ? opts.max
      : Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([0]));
    clear(node);
    node.className = 'viz-bars';
    rows.forEach(function (r, i) {
      var pct = max > 0 ? (r.value / max) * 100 : 0;
      var row = document.createElement('div');
      row.className = 'viz-bar-row';

      var track = document.createElement('div');
      track.className = 'viz-bar-track';
      var fill = document.createElement('div');
      fill.className = 'viz-bar-fill';
      fill.style.width = pct + '%';
      if (r.color) fill.style.background = r.color;
      track.appendChild(fill);

      // Label overlaid inside the track. mix-blend-mode (see viz.css) makes the
      // text auto-contrast against both the filled and empty parts of the bar,
      // so it stays legible regardless of fill color or bar length.
      var label = document.createElement('span');
      label.className = 'viz-bar-label';
      label.textContent = r.label;
      track.appendChild(label);

      var val = document.createElement('span');
      val.className = 'viz-bar-val';
      val.textContent = r.value;

      row.appendChild(track);
      row.appendChild(val);
      node.appendChild(row);
    });
  }

  // --- cell bar (discrete filled/empty cells - magnitude on the dot grid) --
  // A row of `cells` cells; the first `fillCount` read as filled, the rest
  // empty. fillCount is value/max scaled to the cell count, so a 0-59 second
  // value can render across 60 cells (1:1) or a 0-1440 minute-of-day value can
  // render across 24 cells (one per hour). Discrete counterpart to the
  // continuous .viz-bar-fill - the charter's dot/cell grid for magnitude.
  function cellBar(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var max = opts.max != null ? opts.max : 1;
    if (max <= 0) { emptyState(node, opts.emptyMessage); return; }
    var cells = opts.cells != null ? opts.cells : max;
    cells = Math.max(1, Math.round(cells));
    var value = opts.value != null ? opts.value : 0;
    var frac = Math.max(0, Math.min(1, value / max));
    var fillCount = Math.round(frac * cells);
    var color = opts.color || token('--magnitude', token('--accent', '#00ff41'));

    clear(node);
    node.className = 'viz-cell-bar' + (opts.ramp ? ' viz-cell-bar-ramp' : '');
    for (var i = 0; i < cells; i++) {
      var cell = document.createElement('span');
      cell.className = 'viz-cell' + (i < fillCount ? ' viz-cell-filled' : '');
      // Ramp mode: each filled cell takes the ramp step for its quarter of the bar (1-4).
      if (i < fillCount) {
        cell.style.background = opts.ramp
          ? 'var(--ramp-' + (1 + Math.floor(i * 4 / cells)) + ')'
          : color;
      }
      node.appendChild(cell);
    }
  }

  // --- seven-segment display (numeric readout) ---------------------------
  // Renders a string of digits (and colons) as seven-segment glyphs. Lit
  // segments carry `color`; unlit segments stay as faint ghosts (the "off"
  // segments are the whole retro-LCD look). General numeric readout: clocks,
  // counters, countdowns. Non-digit, non-colon chars render as a blank slot.
  // Segment map per digit: [a,b,c,d,e,f,g] (top, top-right, bottom-right,
  // bottom, bottom-left, top-left, middle).
  var SEG_MAP = {
    '0': [1,1,1,1,1,1,0], '1': [0,1,1,0,0,0,0], '2': [1,1,0,1,1,0,1],
    '3': [1,1,1,1,0,0,1], '4': [0,1,1,0,0,1,1], '5': [1,0,1,1,0,1,1],
    '6': [1,0,1,1,1,1,1], '7': [1,1,1,0,0,0,0], '8': [1,1,1,1,1,1,1],
    '9': [1,1,1,1,0,1,1]
  };
  var SEG_NAMES = ['a','b','c','d','e','f','g'];
  function segmentDisplay(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var str = opts.value != null ? String(opts.value) : '';
    if (!str) { emptyState(node, opts.emptyMessage); return; }
    var color = opts.color || token('--magnitude', token('--accent', '#00ff41'));

    clear(node);
    node.className = 'viz-seg';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (ch === ':') {
        var colon = document.createElement('span');
        colon.className = 'viz-seg-colon';
        colon.style.color = color;
        colon.textContent = ':';
        node.appendChild(colon);
        continue;
      }
      var digit = document.createElement('span');
      digit.className = 'viz-seg-digit';
      var map = SEG_MAP[ch];
      for (var s = 0; s < 7; s++) {
        var seg = document.createElement('span');
        seg.className = 'viz-seg-s viz-seg-' + SEG_NAMES[s] + (map && map[s] ? ' viz-seg-on' : '');
        if (map && map[s]) seg.style.background = color;
        digit.appendChild(seg);
      }
      node.appendChild(digit);
    }
  }

  // --- flip display (split-flap cards) -----------------------------------
  // Renders a string as split-flap cards (one per char), each a filled card
  // with a horizontal hinge seam. On a value change the changed cards replay a
  // brief flip animation. General animated readout: clocks, odometer counters,
  // metric transitions. Prior value is cached on the node to detect changes.
  function flip(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var str = opts.value != null ? String(opts.value) : '';
    if (!str) { emptyState(node, opts.emptyMessage); return; }
    var color = opts.color;
    var prev = node.__flipPrev || '';

    // Rebuild only when the length changes; otherwise mutate in place so
    // unchanged cards keep their state and only changed ones re-animate.
    if (node.childNodes.length !== str.length || node.className !== 'viz-flip') {
      clear(node);
      node.className = 'viz-flip';
      for (var i = 0; i < str.length; i++) {
        var card = document.createElement('span');
        card.className = 'viz-flip-card';
        if (color) card.style.background = color;
        var val = document.createElement('span');
        val.className = 'viz-flip-val';
        val.textContent = str.charAt(i);
        card.appendChild(val);
        node.appendChild(card);
      }
    } else {
      for (var j = 0; j < str.length; j++) {
        var cardEl = node.childNodes[j];
        var valEl = cardEl.firstChild;
        var nextCh = str.charAt(j);
        if (valEl.textContent !== nextCh) {
          valEl.textContent = nextCh;
          // Retrigger the flip animation by toggling the class.
          cardEl.classList.remove('viz-flip-animate');
          void cardEl.offsetWidth; // reflow so the animation restarts
          cardEl.classList.add('viz-flip-animate');
        }
        if (color) cardEl.style.background = color;
      }
    }
    node.__flipPrev = str;
  }

  // --- stacked bar -------------------------------------------------------
  function stackedBar(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var segs = (opts.segments || []).filter(function (s) { return s.value > 0; });
    var total = segs.reduce(function (a, s) { return a + s.value; }, 0);
    if (!segs.length || total <= 0) { emptyState(node, opts.emptyMessage); return; }
    clear(node);
    node.className = '';

    var bar = document.createElement('div');
    bar.className = 'viz-stacked';
    segs.forEach(function (s, i) {
      var seg = document.createElement('div');
      seg.className = 'viz-stacked-seg';
      seg.style.width = ((s.value / total) * 100) + '%';
      seg.style.background = colorAt(i, s.color);
      seg.setAttribute('data-tooltip', s.label + ': ' + s.value);
      bar.appendChild(seg);
    });
    node.appendChild(bar);

    if (opts.legend !== false) {
      var legendNode = document.createElement('div');
      node.appendChild(legendNode);
      legend(legendNode, segs.map(function (s, i) {
        return { label: s.label + ' (' + s.value + ')', color: colorAt(i, s.color) };
      }));
    }
  }

  // --- team bars (labeled multi-row stacked: name + stacked bar + meta) ---
  // rows: [{ name, meta?, segments:[{label,value,color?}] }]
  function teamBars(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var rows = (opts.rows || []).filter(function (r) {
      return (r.segments || []).some(function (s) { return s.value > 0; });
    });
    if (!rows.length) { emptyState(node, opts.emptyMessage); return; }
    clear(node);
    node.className = 'viz-team';
    rows.forEach(function (r) {
      var total = (r.segments || []).reduce(function (a, s) { return a + s.value; }, 0) || 1;
      var row = document.createElement('div');
      row.className = 'viz-team-row';

      var name = document.createElement('span');
      name.className = 'viz-team-name';
      name.textContent = r.name;

      var bar = document.createElement('div');
      bar.className = 'viz-team-bar';
      (r.segments || []).forEach(function (s, i) {
        if (s.value <= 0) return;
        var seg = document.createElement('div');
        seg.className = 'viz-team-seg';
        seg.style.width = ((s.value / total) * 100) + '%';
        seg.style.background = colorAt(i, s.color);
        seg.setAttribute('data-tooltip', s.label + ': ' + s.value);
        bar.appendChild(seg);
      });

      var meta = document.createElement('span');
      meta.className = 'viz-team-meta';
      meta.textContent = r.meta != null ? r.meta : total;

      row.appendChild(name);
      row.appendChild(bar);
      row.appendChild(meta);
      node.appendChild(row);
    });
  }

  // --- line chart (canvas - burndown-style ideal/actual) -----------------
  function lineChart(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var series = opts.series || [];

    // Ensure a canvas child exists.
    var canvas = node.querySelector('canvas');
    if (!canvas) { clear(node); canvas = document.createElement('canvas'); node.appendChild(canvas); }
    node.classList.add('viz-line');

    function draw() {
      var s = setupCanvas(canvas, 180);
      if (!s) return;
      var ctx = s.ctx, w = s.w, h = s.h;
      var textDim = token('--text-dim', '#666');
      var textMuted = token('--text-muted', '#909090');
      var border = token('--border', '#222');
      var font = '10px ' + token('--font', 'monospace');

      var allPts = series.reduce(function (a, ser) { return a.concat(ser.points || []); }, []);
      if (!allPts.length) {
        ctx.fillStyle = textMuted; ctx.font = font; ctx.textAlign = 'center';
        ctx.fillText(opts.emptyMessage || 'no data', w / 2, h / 2);
        return;
      }

      var padL = 40, padR = 12, padT = 16, padB = 28;
      var cw = w - padL - padR, ch = h - padT - padB;
      var yMax = opts.yMax != null ? opts.yMax : Math.max.apply(null, allPts) || 1;
      var maxLen = Math.max.apply(null, series.map(function (ser) { return (ser.points || []).length; }));

      // gridlines
      ctx.strokeStyle = border; ctx.lineWidth = 1;
      var step = Math.ceil(yMax / 5 / 5) * 5; if (step < 1) step = 1;
      for (var val = 0; val <= yMax; val += step) {
        var y = padT + ch * (1 - val / yMax);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + cw, y); ctx.stroke();
        ctx.fillStyle = textDim; ctx.font = font; ctx.textAlign = 'right';
        ctx.fillText(val, padL - 6, y + 4);
      }
      // x labels
      if (opts.xLabels) {
        ctx.textAlign = 'center'; ctx.fillStyle = textDim;
        opts.xLabels.forEach(function (lab, i) {
          var x = padL + (cw / Math.max(1, opts.xLabels.length - 1)) * i;
          ctx.fillText(lab, x, padT + ch + 14);
        });
      }
      // axis titles (optional)
      var titleFont = '9px ' + token('--font', 'monospace');
      if (opts.yTitle) {
        ctx.save();
        ctx.translate(10, padT + ch / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillStyle = textMuted; ctx.font = titleFont; ctx.textAlign = 'center';
        ctx.fillText(opts.yTitle, 0, 0);
        ctx.restore();
      }
      if (opts.xTitle) {
        ctx.fillStyle = textMuted; ctx.font = titleFont; ctx.textAlign = 'center';
        ctx.fillText(opts.xTitle, padL + cw / 2, h - 2);
      }
      // series
      series.forEach(function (ser) {
        var pts = ser.points || [];
        if (!pts.length) return;
        ctx.strokeStyle = ser.color || token('--accent', '#00ff41');
        ctx.lineWidth = ser.dashed ? 1.5 : 2;
        ctx.setLineDash(ser.dashed ? [6, 4] : []);
        ctx.beginPath();
        for (var i = 0; i < pts.length; i++) {
          var x = padL + (cw / Math.max(1, maxLen - 1)) * i;
          var y = padT + ch * (1 - pts[i] / yMax);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        if (!ser.dashed) {
          ctx.fillStyle = ser.color || token('--accent', '#00ff41');
          for (var j = 0; j < pts.length; j++) {
            var px = padL + (cw / Math.max(1, maxLen - 1)) * j;
            var py = padT + ch * (1 - pts[j] / yMax);
            ctx.fillRect(px - 3, py - 3, 6, 6); // square dots, no radius
          }
        }
      });
      // today marker (optional) - vertical dashed line + label at a data index
      if (opts.todayIndex != null && opts.todayIndex >= 0) {
        var accent = token('--accent', '#00ff41');
        var tx = padL + (cw / Math.max(1, maxLen - 1)) * opts.todayIndex;
        ctx.strokeStyle = accent; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(tx, padT); ctx.lineTo(tx, padT + ch); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = accent; ctx.font = titleFont; ctx.textAlign = 'center';
        ctx.fillText(opts.todayLabel || 'today', tx, padT - 2);
      }
    }

    draw();
    if (!canvas.__hvVizBound) {
      window.addEventListener('resize', draw);
      canvas.__hvVizBound = true;
    }

    if (opts.legend) {
      var legendNode = node.querySelector('.viz-legend');
      if (!legendNode) { legendNode = document.createElement('div'); node.appendChild(legendNode); }
      legend(legendNode, opts.legend);
    }
  }

  // --- sparkline (canvas) ------------------------------------------------
  function sparkline(target, opts) {
    var node = el(target);
    if (!node) return;
    opts = opts || {};
    var values = opts.values || [];
    var canvas = node.querySelector('canvas');
    if (!canvas) { clear(node); canvas = document.createElement('canvas'); node.appendChild(canvas); }
    node.classList.add('viz-sparkline');

    function draw() {
      var s = setupCanvas(canvas, 120);
      if (!s) return;
      var ctx = s.ctx, w = s.w, h = s.h;
      if (!values.length) return;
      var accent = opts.color || token('--accent', '#00ff41');
      var textDim = token('--text-dim', '#666');
      var font = '9px ' + token('--font', 'monospace');
      var padL = 12, padR = 12, padT = 20, padB = 18;
      var cw = w - padL - padR, ch = h - padT - padB;
      var minV = Math.min.apply(null, values) - 3;
      var maxV = Math.max.apply(null, values) + 3;
      var range = (maxV - minV) || 1;
      function xAt(i) { return padL + (cw / Math.max(1, values.length - 1)) * i; }
      function yAt(v) { return padT + ch * (1 - (v - minV) / range); }

      // average baseline (optional)
      if (opts.baseline) {
        var avg = values.reduce(function (a, b) { return a + b; }, 0) / values.length;
        var ay = yAt(avg);
        ctx.strokeStyle = textDim; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(padL, ay); ctx.lineTo(padL + cw, ay); ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.beginPath();
      values.forEach(function (v, i) {
        var x = xAt(i), y = yAt(v);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.fillStyle = accent;
      values.forEach(function (v, i) {
        ctx.fillRect(xAt(i) - 2, yAt(v) - 2, 4, 4);
      });

      // value labels above points (optional)
      if (opts.showValues) {
        ctx.fillStyle = textDim; ctx.font = font; ctx.textAlign = 'center';
        values.forEach(function (v, i) {
          ctx.fillText(v, xAt(i), yAt(v) - 6);
        });
      }
    }

    draw();
    if (!canvas.__hvVizBound) {
      window.addEventListener('resize', draw);
      canvas.__hvVizBound = true;
    }
  }

  // --- timeline (swimlane Gantt on a date axis) --------------------------
  // Lanes on the .viz-team-row grid; spans, markers, bands and a today rule
  // are placed by date within a {start, end} domain (YYYY-MM-DD, inclusive).
  var DAY_MS = 86400000;
  var MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Parses YYYY-MM-DD or YYYY-MM to UTC midnight ms; NaN when unparseable.
  function parseDay(text) {
    var match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(text || ''));
    if (!match) return NaN;
    return Date.UTC(+match[1], +match[2] - 1, match[3] ? +match[3] : 1);
  }
  function monthLabel(ms) {
    var day = new Date(ms);
    return MONTH_NAMES[day.getUTCMonth()] + ' ' + day.getUTCFullYear();
  }
  function dayLabel(ms) {
    var day = new Date(ms);
    return MONTH_NAMES[day.getUTCMonth()] + ' ' + day.getUTCDate() + ', ' + day.getUTCFullYear();
  }
  // Fiscal year starts in October: Oct-Dec 2026 is Q1 FY27.
  function fiscalQuarter(ms) {
    var day = new Date(ms);
    var month = day.getUTCMonth();
    var fiscalYear = month >= 9 ? day.getUTCFullYear() + 1 : day.getUTCFullYear();
    return 'Q' + (Math.floor(((month + 3) % 12) / 3) + 1) + ' FY' + String(fiscalYear).slice(-2);
  }

  // Ramp step for a phase kind: earlier kinds climb --ramp-1..3, the last kind is quietest.
  function timelinePhaseColor(phaseKinds, kind) {
    var kinds = phaseKinds || [];
    var index = kinds.indexOf(kind);
    if (index < 0) return 'var(--text-dim)';
    if (kinds.length > 1 && index === kinds.length - 1) return 'var(--ramp-0)';
    return 'var(--ramp-' + Math.min(4, index + 1) + ')';
  }

  function timeline(target, opts) {
    var node = el(target);
    if (!node) return null;
    opts = opts || {};
    var domain = opts.domain || {};
    var domainStart = parseDay(domain.start);
    var domainEnd = parseDay(domain.end) + DAY_MS;
    var lanes = opts.lanes || [];
    if (isNaN(domainStart) || isNaN(domainEnd) || domainEnd <= domainStart || !lanes.length) {
      emptyState(node, opts.emptyMessage);
      return null;
    }
    var phaseKinds = opts.phaseKinds || [];

    function frac(ms) {
      return Math.max(0, Math.min(1, (ms - domainStart) / (domainEnd - domainStart)));
    }
    function pct(value) { return (value * 100).toFixed(3) + '%'; }
    function place(elem, left, right) {
      elem.style.left = pct(left);
      if (right != null) elem.style.width = pct(Math.max(0, right - left));
    }
    function div(className, parent) {
      var made = document.createElement('div');
      made.className = className;
      if (parent) parent.appendChild(made);
      return made;
    }
    // One row on the shared lane grid: name cell, track cell, meta cell.
    function gridRow(className, parent) {
      var row = div('viz-team-row viz-timeline-row ' + className, parent);
      var name = document.createElement('span');
      name.className = 'viz-timeline-blank';
      row.appendChild(name);
      var track = div('viz-timeline-track', row);
      var meta = document.createElement('span');
      meta.className = 'viz-timeline-blank';
      row.appendChild(meta);
      return { row: row, track: track };
    }
    function icon(name, parent) {
      var glyph = document.createElement('i');
      glyph.setAttribute('data-lucide', name || 'circle');
      parent.appendChild(glyph);
    }

    clear(node);
    node.className = 'viz-timeline';

    // Month boundaries inside the domain.
    var months = [];
    var cursor = new Date(domainStart);
    var monthMs = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1);
    while (monthMs < domainEnd) {
      var nextDate = new Date(monthMs);
      var nextMs = Date.UTC(nextDate.getUTCFullYear(), nextDate.getUTCMonth() + 1, 1);
      months.push({ start: Math.max(monthMs, domainStart), end: Math.min(nextMs, domainEnd), ms: monthMs });
      monthMs = nextMs;
    }

    // Axis: fiscal quarter headers over month ticks.
    var axis = div('viz-timeline-axis', node);
    var quarterRow = gridRow('viz-timeline-quarters', axis);
    var monthRow = gridRow('viz-timeline-months', axis);
    var quarters = [];
    months.forEach(function (month) {
      var label = fiscalQuarter(month.ms);
      var last = quarters[quarters.length - 1];
      if (last && last.label === label) last.end = month.end;
      else quarters.push({ label: label, start: month.start, end: month.end });
      var tick = div('viz-timeline-month', monthRow.track);
      place(tick, frac(month.start), frac(month.end));
      tick.textContent = MONTH_NAMES[new Date(month.ms).getUTCMonth()];
      tick.setAttribute('data-tooltip', monthLabel(month.ms));
    });
    quarters.forEach(function (quarter) {
      var cell = div('viz-timeline-quarter', quarterRow.track);
      place(cell, frac(quarter.start), frac(quarter.end));
      cell.textContent = quarter.label;
    });

    // Band ticks (e.g. sprints): every band gets a tick, current bands are labeled.
    var bands = (opts.bands || []).filter(function (band) {
      return !isNaN(parseDay(band.start)) && !isNaN(parseDay(band.end));
    });
    if (bands.length) {
      var bandRow = gridRow('viz-timeline-bands', axis);
      bands.forEach(function (band) {
        var bandStart = parseDay(band.start), bandEnd = parseDay(band.end) + DAY_MS;
        if (bandEnd <= domainStart || bandStart >= domainEnd) return;
        var cell = div('viz-timeline-band' + (band.current ? ' viz-timeline-band-current' : ''), bandRow.track);
        place(cell, frac(bandStart), frac(bandEnd));
        var tip = (band.label ? band.label + ': ' : '') + dayLabel(bandStart) + ' - ' + dayLabel(bandEnd - DAY_MS);
        cell.setAttribute('data-tooltip', tip);
        if (band.current && band.label) cell.textContent = band.label;
      });
    }

    // Today: a labeled pill in the axis over a rule through the lanes.
    var todayMs = parseDay(opts.today);
    var todayFrac = null;
    if (!isNaN(todayMs) && todayMs >= domainStart && todayMs < domainEnd) {
      todayFrac = frac(todayMs + DAY_MS / 2);
      var todayRow = gridRow('viz-timeline-today-row', axis);
      var todayTag = div('viz-timeline-today-label', todayRow.track);
      place(todayTag, todayFrac);
      todayTag.textContent = 'Today ' + MONTH_NAMES[new Date(todayMs).getUTCMonth()] + ' ' + new Date(todayMs).getUTCDate();
    }

    var body = div('viz-timeline-body', node);

    // Under layer: quarter gridlines and current band wash.
    var under = gridRow('viz-timeline-overlay viz-timeline-under', body);
    quarters.forEach(function (quarter, index) {
      if (index === 0) return;
      var line = div('viz-timeline-gridline', under.track);
      place(line, frac(quarter.start));
    });
    bands.forEach(function (band) {
      if (!band.current) return;
      var wash = div('viz-timeline-band-wash', under.track);
      place(wash, frac(parseDay(band.start)), frac(parseDay(band.end) + DAY_MS));
    });

    if (todayFrac != null) {
      var over = gridRow('viz-timeline-overlay viz-timeline-over', body);
      var rule = div('viz-timeline-today', over.track);
      place(rule, todayFrac);
    }

    lanes.forEach(function (lane) {
      var row = div('viz-team-row viz-timeline-row viz-timeline-lane', body);
      row.setAttribute('data-lane', lane.id);
      var laneText = lane.label + (lane.sub ? ', ' + lane.sub : '') + (lane.meta ? ', ' + lane.meta : '');

      var name;
      if (opts.onLaneClick) {
        name = document.createElement('button');
        name.type = 'button';
        name.setAttribute('aria-label', laneText);
        name.addEventListener('click', function () { opts.onLaneClick(lane.id); });
      } else {
        name = document.createElement('span');
      }
      name.className = 'viz-team-name viz-timeline-name';
      name.setAttribute('data-tooltip', lane.label);
      var nameText = document.createElement('span');
      nameText.className = 'viz-timeline-name-text';
      nameText.textContent = lane.label;
      name.appendChild(nameText);
      if (lane.sub) {
        var nameSub = document.createElement('span');
        nameSub.className = 'viz-timeline-name-sub';
        nameSub.textContent = lane.sub;
        name.appendChild(nameSub);
      }
      row.appendChild(name);

      var track = div('viz-timeline-track viz-timeline-lane-track', row);
      var laneLeft = null, laneRight = null;
      (lane.spans || []).forEach(function (span) {
        var spanStart = parseDay(span.start), spanEnd = parseDay(span.end) + DAY_MS;
        if (isNaN(spanStart) || isNaN(spanEnd)) return;
        var left = frac(spanStart), right = frac(spanEnd);
        if (right <= left) return;
        laneLeft = laneLeft == null ? left : Math.min(laneLeft, left);
        laneRight = laneRight == null ? right : Math.max(laneRight, right);
        // The last kind is outlined; ramp steps 3 and up take dark label text.
        var kindIndex = phaseKinds.indexOf(span.kind);
        var quiet = phaseKinds.length > 1 && kindIndex === phaseKinds.length - 1;
        var bar = div('viz-timeline-span' + (quiet ? ' viz-timeline-span-quiet' : kindIndex >= 2 ? ' viz-timeline-span-light' : ''), track);
        bar.setAttribute('data-kind', span.kind || '');
        bar.style.background = timelinePhaseColor(phaseKinds, span.kind);
        place(bar, left);
        bar.style.width = 'calc(' + pct(right - left) + ' - var(--border-rail))';
        var kindName = span.kind ? span.kind.charAt(0).toUpperCase() + span.kind.slice(1) : 'Span';
        var first = monthLabel(spanStart), lastMonth = monthLabel(spanEnd - DAY_MS);
        bar.setAttribute('data-tooltip', kindName + ': ' + (first === lastMonth ? first : first + ' - ' + lastMonth));
        var spanLabel = document.createElement('span');
        spanLabel.className = 'viz-timeline-span-label';
        spanLabel.textContent = span.label || kindName;
        bar.appendChild(spanLabel);
      });

      // Work done (0..1) fills the lane's span extent; the rest is dimmed past a done edge.
      var share = Number(lane.progress);
      if (lane.progress != null && !isNaN(share) && laneLeft != null) {
        var doneX = laneLeft + (laneRight - laneLeft) * Math.max(0, Math.min(1, share));
        if (doneX < laneRight) {
          var remaining = div('viz-timeline-remaining', track);
          place(remaining, doneX, laneRight);
        }
        var edge = div('viz-timeline-done-edge', track);
        place(edge, doneX);
      }

      (lane.markers || []).forEach(function (marker) {
        var markerMs = parseDay(marker.date);
        if (isNaN(markerMs)) return;
        var markerX = frac(markerMs + DAY_MS);
        var baselineMs = parseDay(marker.baseline);
        if (!isNaN(baselineMs) && baselineMs !== markerMs) {
          var baseX = frac(baselineMs + DAY_MS);
          var connector = div('viz-timeline-connector', track);
          place(connector, Math.min(baseX, markerX), Math.max(baseX, markerX));
          var ghost = document.createElement('span');
          ghost.className = 'viz-timeline-baseline';
          ghost.setAttribute('aria-hidden', 'true');
          ghost.setAttribute('data-tooltip', 'Plan date: ' + dayLabel(baselineMs));
          place(ghost, baseX);
          icon(marker.icon, ghost);
          track.appendChild(ghost);
        }
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'viz-timeline-marker' + (marker.tone ? ' viz-timeline-tone-' + marker.tone : '');
        button.setAttribute('data-marker', marker.id);
        button.setAttribute('aria-label', marker.ariaLabel || marker.tooltip || marker.id);
        if (marker.tooltip) button.setAttribute('data-tooltip', marker.tooltip);
        place(button, markerX);
        icon(marker.icon, button);
        if (opts.onMarkerClick) {
          button.addEventListener('click', function () { opts.onMarkerClick(lane.id, marker.id); });
        }
        track.appendChild(button);
      });

      var meta = document.createElement('span');
      meta.className = 'viz-team-meta viz-timeline-meta';
      meta.textContent = lane.meta || '';
      row.appendChild(meta);
    });

    if (window.lucide) {
      window.lucide.createIcons({ nodes: node.querySelectorAll('[data-lucide]'), attrs: { 'stroke-width': 2 } });
    }
    return node;
  }

  window.HvViz = {
    timeline: timeline,
    timelinePhaseColor: timelinePhaseColor,
    donut: donut,
    bars: bars,
    cellBar: cellBar,
    segmentDisplay: segmentDisplay,
    flip: flip,
    stackedBar: stackedBar,
    teamBars: teamBars,
    legend: legend,
    lineChart: lineChart,
    sparkline: sparkline
  };
})();
