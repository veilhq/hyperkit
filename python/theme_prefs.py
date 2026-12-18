"""
Shared theme preferences for the hyper ecosystem.

One per-user JSON file (HYPERKIT_THEME_FILE, else %LOCALAPPDATA%\\HyperKit\\theme.json)
holds the theme every app paints with. Until it exists, the theme is read from the
legacy Hypervisor preferences file (read only); seed() copies it over once.

Consumers: every hyper app except Hypervisor, which keeps its own theme engine.
"""

import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path

from palette import DEFAULT_GRADIENT_MAP, GRADIENT_MAPS, build_palette_oklch, resolve_theme_choice

DEFAULT_ACCENT = "#00ff41"
DEFAULT_PALETTE_MODE = "split"
PALETTE_MODES = ("split", "triadic", "analogous", "square", "complement")
THEME_MODES = ("preset", "custom")
HEX = re.compile(r"#[0-9a-fA-F]{6}")
SWATCH_KEYS = ("accent", "warm", "cool", "comp")
SEMANTIC_KEYS = ("success", "warning", "error", "info")
DEFAULT_SEMANTICS = dict(GRADIENT_MAPS[DEFAULT_GRADIENT_MAP]["semantics"])
RAMP_STOPS = 5
MAP_NAME_MAX = 40
FIELDS = ("mode", "gradientMap", "accent", "paletteMode", "lightMode", "userGradientMaps")
POLL_SECONDS = 2

_HYPERSPACE = Path(__file__).resolve().parent.parent.parent


def theme_file() -> Path:
    """Where the shared theme lives; the env override points tests at a temp file."""
    override = os.environ.get("HYPERKIT_THEME_FILE")
    if override:
        return Path(override)
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(base) / "HyperKit" / "theme.json"


def legacy_file() -> Path:
    """Hypervisor's preferences file, read only, used until the shared file exists."""
    override = os.environ.get("HYPERKIT_LEGACY_PREFERENCES")
    return Path(override) if override else _HYPERSPACE / ".hypervisor" / "preferences.json"


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _hex(value) -> bool:
    return isinstance(value, str) and HEX.fullmatch(value) is not None


def clean_user_map(entry, key: str = "") -> dict | None:
    """A user gradient map with four hex swatches, or None; bad state colors or ramp are dropped."""
    if not isinstance(entry, dict) or not all(_hex(entry.get(k)) for k in SWATCH_KEYS):
        return None
    name = entry.get("name")
    out = {"name": name.strip()[:MAP_NAME_MAX] if isinstance(name, str) and name.strip() else key}
    out.update({k: entry[k].lower() for k in SWATCH_KEYS})
    semantics = entry.get("semantics")
    if isinstance(semantics, dict) and all(_hex(semantics.get(k)) for k in SEMANTIC_KEYS):
        out["semantics"] = {k: semantics[k].lower() for k in SEMANTIC_KEYS}
    ramp = entry.get("ramp")
    if isinstance(ramp, list) and len(ramp) == RAMP_STOPS and all(_hex(s) for s in ramp):
        out["ramp"] = [s.lower() for s in ramp]
    return out


def _clean_user_maps(raw) -> dict:
    """Valid user gradient maps; a key may not shadow a built-in map."""
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key, entry in raw.items():
        cleaned = clean_user_map(entry, key) if isinstance(key, str) and key and key not in GRADIENT_MAPS else None
        if cleaned:
            out[key] = cleaned
    return out


def clean(raw) -> dict:
    """A complete theme from stored or legacy fields; invalid or missing fields take defaults."""
    raw = raw if isinstance(raw, dict) else {}
    user_maps = _clean_user_maps(raw.get("userGradientMaps"))
    gradient_map = raw.get("gradientMap") or DEFAULT_GRADIENT_MAP
    known = isinstance(gradient_map, str) and (gradient_map in GRADIENT_MAPS or gradient_map in user_maps)
    accent = raw.get("accent")
    mode = raw.get("mode") if raw.get("mode") in THEME_MODES else "preset"
    return {"mode": mode if known or mode == "custom" else "custom",
            "gradientMap": gradient_map if known else "",
            "accent": accent.lower() if isinstance(accent, str) and HEX.fullmatch(accent) else DEFAULT_ACCENT,
            "paletteMode": raw.get("paletteMode") if raw.get("paletteMode") in PALETTE_MODES else DEFAULT_PALETTE_MODE,
            "lightMode": raw.get("lightMode") is True,
            "userGradientMaps": user_maps}


def from_legacy(data: dict | None) -> dict:
    """The theme a Hypervisor preferences dict describes (an unset theme is the default preset)."""
    data = data or {}
    mode, gradient_map = resolve_theme_choice(data)
    return clean({"mode": mode, "gradientMap": gradient_map, "accent": data.get("hypervisor-accent"),
                  "paletteMode": data.get("hypervisor-palette-mode"),
                  "lightMode": str(data.get("hypervisor-light-mode", "0")) == "1",
                  "userGradientMaps": data.get("userGradientMaps")})


def read_theme(path: Path | None = None, legacy: Path | None = None) -> dict:
    """The shared theme, or the legacy Hypervisor theme while the shared file does not exist yet."""
    stored = _read_json(Path(path) if path else theme_file())
    if stored is not None:
        return clean(stored)
    return from_legacy(_read_json(Path(legacy) if legacy else legacy_file()))


def _write(theme: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".theme-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(theme, fh, indent=2)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def seed(path: Path | None = None, legacy: Path | None = None, initial: dict | None = None) -> bool:
    """Create the shared file once, from initial fields or the legacy theme; True when it was written."""
    target = Path(path) if path else theme_file()
    if target.exists():
        return False
    base = read_theme(target, legacy)
    _write(clean({**base, **(initial or {})}) if initial else base, target)
    return True


def valid_update(values, user_maps=None) -> bool:
    """True when values holds at least one field and every field is a known choice (a built-in or user map)."""
    checks = {"mode": lambda v: v in THEME_MODES,
              "gradientMap": lambda v: isinstance(v, str) and (v in GRADIENT_MAPS or v in (user_maps or {})),
              "accent": _hex, "paletteMode": lambda v: v in PALETTE_MODES, "lightMode": lambda v: isinstance(v, bool)}
    return isinstance(values, dict) and bool(values) and all(k in checks and checks[k](v) for k, v in values.items())


def write_theme(values: dict, path: Path | None = None, legacy: Path | None = None) -> dict:
    """Merge validated fields into the shared theme and save it atomically; returns the saved theme."""
    target = Path(path) if path else theme_file()
    current = read_theme(target, legacy)
    if not valid_update(values, current["userGradientMaps"]):
        raise ValueError("invalid theme")
    merged = clean({**current, **values})
    _write(merged, target)
    return merged


def _new_map_key(name: str, taken) -> str:
    base = "user-" + (re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:24] or "map")
    key, n = base, 2
    while key in taken:
        key, n = "%s-%d" % (base, n), n + 1
    return key


def save_user_map(key, entry, path: Path | None = None, legacy: Path | None = None) -> tuple:
    """Add (key None) or replace a user gradient map and switch the theme to it; returns (key, saved theme)."""
    target = Path(path) if path else theme_file()
    current = read_theme(target, legacy)
    maps = dict(current["userGradientMaps"])
    if key is not None and key not in maps:
        raise ValueError("unknown map")
    cleaned = clean_user_map(entry)
    if cleaned is None or not cleaned["name"]:
        raise ValueError("invalid map")
    key = key if key is not None else _new_map_key(cleaned["name"], maps)
    maps[key] = cleaned
    merged = clean({**current, "mode": "preset", "gradientMap": key, "userGradientMaps": maps})
    _write(merged, target)
    return key, merged


def delete_user_map(key, path: Path | None = None, legacy: Path | None = None) -> dict:
    """Remove a user gradient map; a theme on it moves to the default map. Returns the saved theme."""
    target = Path(path) if path else theme_file()
    current = read_theme(target, legacy)
    maps = dict(current["userGradientMaps"])
    if key not in maps:
        raise ValueError("unknown map")
    del maps[key]
    moved = {"mode": "preset", "gradientMap": DEFAULT_GRADIENT_MAP} if current["gradientMap"] == key else {}
    merged = clean({**current, **moved, "userGradientMaps": maps})
    _write(merged, target)
    return merged


def snapshot_map(theme: dict, name: str) -> dict:
    """A user map entry holding the colors a theme paints with right now."""
    pal = build_palette(theme)
    entry = {"name": name, **{k: pal[k] for k in SWATCH_KEYS}, "semantics": pal.get("semantics") or DEFAULT_SEMANTICS}
    if pal.get("ramp"):
        entry["ramp"] = list(pal["ramp"])
    return entry


def build_palette(theme: dict) -> dict:
    """The page palette for a theme: preset swatches (with semantics and ramp) or a custom OKLCH build."""
    theme = clean(theme)
    if theme["mode"] == "preset":
        preset = GRADIENT_MAPS.get(theme["gradientMap"]) or theme["userGradientMaps"][theme["gradientMap"]]
        return {**{k: preset[k] for k in SWATCH_KEYS}, "semantics": preset.get("semantics"), "ramp": preset.get("ramp"),
                "mode": "preset", "gradientMap": theme["gradientMap"], "paletteMode": theme["paletteMode"],
                "lightMode": theme["lightMode"]}
    return {**build_palette_oklch(theme["accent"], theme["paletteMode"]), "mode": "custom", "gradientMap": "",
            "paletteMode": theme["paletteMode"], "lightMode": theme["lightMode"]}


def read_palette(path: Path | None = None, legacy: Path | None = None) -> dict:
    """The palette every app paints with right now."""
    return build_palette(read_theme(path, legacy))


def stamp(path: Path | None = None, legacy: Path | None = None) -> tuple:
    """Modification times of the shared and legacy files; a change means the palette may have moved."""
    out = []
    for p in (Path(path) if path else theme_file(), Path(legacy) if legacy else legacy_file()):
        try:
            out.append(p.stat().st_mtime_ns)
        except OSError:
            out.append(0)
    return tuple(out)


def apply_js(palette: dict, fn: str = "applyAccent") -> str:
    """A JS statement that hands the palette to window[fn] when the page defines it."""
    return "if(window.%s)window.%s(%s)" % (fn, fn, json.dumps(palette))


def watch(on_change, interval: float = POLL_SECONDS, path: Path | None = None,
          legacy: Path | None = None) -> threading.Thread:
    """Poll the theme files on a daemon thread; call on_change(palette) after each change.

    The thread stops when on_change raises, which is how a closing window ends it.
    """
    def run():
        last = stamp(path, legacy)
        while True:
            time.sleep(interval)
            now = stamp(path, legacy)
            if now == last:
                continue
            last = now
            try:
                on_change(read_palette(path, legacy))
            except Exception:  # noqa: BLE001 - the window may be closing
                return

    thread = threading.Thread(target=run, daemon=True, name="hyperkit-theme-watch")
    thread.start()
    return thread
