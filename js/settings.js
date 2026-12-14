/* Settings row builders for the shared settings page: label-and-control rows,
   segmented pickers and switches. Exposed as window.HvSettings. */
(function () {
  "use strict";

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // A settings row: name over description on the left, the control on the right.
  function row(name, desc, control) {
    var r = el("div", "settings-row");
    var text = el("div", "settings-row-text");
    text.appendChild(el("span", "settings-row-name", name));
    text.appendChild(el("p", "settings-row-desc", desc || ""));
    r.appendChild(text);
    if (control) r.appendChild(control);
    return r;
  }

  // A segmented picker from [value, label] pairs; onPick gets the new value.
  function segmented(options, current, onPick, testPrefix) {
    var track = el("div", "segmented");
    var index = 0;
    options.forEach(function (opt, i) {
      var btn = el("button", "segmented-option", opt[1]);
      btn.type = "button";
      var on = opt[0] === current;
      if (on) index = i;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      if (testPrefix) btn.setAttribute("data-testid", testPrefix + opt[0]);
      btn.addEventListener("click", function () {
        if (!on) onPick(opt[0]);
      });
      track.appendChild(btn);
    });
    track.style.setProperty("--segment-count", String(options.length || 1));
    track.style.setProperty("--segment-index", String(index));
    return track;
  }

  // A switch button; onToggle gets the requested state. Needs switch.js for the goo filter.
  function switchControl(on, onToggle, testId) {
    var btn = el("button", "switch");
    btn.type = "button";
    btn.setAttribute("role", "switch");
    btn.setAttribute("aria-checked", on ? "true" : "false");
    if (testId) btn.setAttribute("data-testid", testId);
    btn.appendChild(el("span", "switch-goo"));
    btn.addEventListener("click", function () {
      onToggle(!on);
    });
    return btn;
  }

  window.HvSettings = { row: row, segmented: segmented, switchControl: switchControl };
})();
