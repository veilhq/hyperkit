"""Unit tests for theme_prefs. Run: python .hyperspace/.hyperkit/python/test_theme_prefs.py -v"""

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import theme_prefs  # noqa: E402
from palette import GRADIENT_MAPS  # noqa: E402


class ThemePrefsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.theme = root / "HyperKit" / "theme.json"
        self.legacy = root / "preferences.json"

    def tearDown(self):
        self.tmp.cleanup()

    def legacy_prefs(self, **values):
        self.legacy.write_text(json.dumps(values), encoding="utf-8")

    def test_no_files_reads_the_default_preset(self):
        theme = theme_prefs.read_theme(self.theme, self.legacy)
        self.assertEqual((theme["mode"], theme["gradientMap"]), ("preset", "mono"))
        self.assertEqual(theme_prefs.read_palette(self.theme, self.legacy)["accent"], GRADIENT_MAPS["mono"]["accent"])

    def test_legacy_theme_is_read_while_the_shared_file_is_missing(self):
        self.legacy_prefs(**{"hypervisor-theme-mode": "custom", "hypervisor-accent": "#3366FF",
                             "hypervisor-palette-mode": "triadic", "hypervisor-light-mode": "1"})
        theme = theme_prefs.read_theme(self.theme, self.legacy)
        self.assertEqual(theme["mode"], "custom")
        self.assertEqual(theme["accent"], "#3366ff")
        self.assertEqual(theme["paletteMode"], "triadic")
        self.assertTrue(theme["lightMode"])
        self.assertFalse(self.theme.exists())

    def test_legacy_accent_without_mode_stays_custom(self):
        self.legacy_prefs(**{"hypervisor-accent": "#ff8800"})
        self.assertEqual(theme_prefs.read_theme(self.theme, self.legacy)["mode"], "custom")

    def test_seed_copies_the_legacy_theme_once(self):
        self.legacy_prefs(**{"hypervisor-theme-mode": "preset", "hypervisor-gradient-map": "chase"})
        self.assertTrue(theme_prefs.seed(self.theme, self.legacy))
        self.legacy_prefs(**{"hypervisor-theme-mode": "preset", "hypervisor-gradient-map": "nordic"})
        self.assertFalse(theme_prefs.seed(self.theme, self.legacy))
        self.assertEqual(theme_prefs.read_theme(self.theme, self.legacy)["gradientMap"], "chase")

    def test_seed_initial_fields_win_over_the_legacy_theme(self):
        self.legacy_prefs(**{"hypervisor-theme-mode": "preset", "hypervisor-gradient-map": "chase"})
        theme_prefs.seed(self.theme, self.legacy, {"mode": "custom", "accent": "#123456"})
        theme = theme_prefs.read_theme(self.theme, self.legacy)
        self.assertEqual((theme["mode"], theme["accent"]), ("custom", "#123456"))

    def test_write_merges_and_rejects_invalid_fields(self):
        theme_prefs.write_theme({"mode": "preset", "gradientMap": "tundra"}, self.theme, self.legacy)
        theme_prefs.write_theme({"lightMode": True}, self.theme, self.legacy)
        theme = theme_prefs.read_theme(self.theme, self.legacy)
        self.assertEqual((theme["gradientMap"], theme["lightMode"]), ("tundra", True))
        for bad in ({}, {"mode": "neon"}, {"accent": "red"}, {"paletteMode": "x"}, {"other": 1}, None):
            with self.assertRaises(ValueError):
                theme_prefs.write_theme(bad, self.theme, self.legacy)

    def test_corrupt_shared_file_falls_back_to_legacy(self):
        self.theme.parent.mkdir(parents=True)
        self.theme.write_text("{not json", encoding="utf-8")
        self.legacy_prefs(**{"hypervisor-theme-mode": "preset", "hypervisor-gradient-map": "frost2"})
        self.assertEqual(theme_prefs.read_theme(self.theme, self.legacy)["gradientMap"], "frost2")

    def test_preset_palette_carries_semantics_and_ramp(self):
        pal = theme_prefs.build_palette({"mode": "preset", "gradientMap": "chase"})
        self.assertEqual(pal["ramp"], GRADIENT_MAPS["chase"]["ramp"])
        self.assertEqual(pal["semantics"], GRADIENT_MAPS["chase"]["semantics"])

    def test_user_gradient_map_preset_and_unknown_map(self):
        user = {"mine": {"accent": "#111111", "warm": "#222222", "cool": "#333333", "comp": "#444444"}}
        pal = theme_prefs.build_palette({"mode": "preset", "gradientMap": "mine", "userGradientMaps": user})
        self.assertEqual((pal["mode"], pal["accent"]), ("preset", "#111111"))
        pal = theme_prefs.build_palette({"mode": "preset", "gradientMap": "gone", "accent": "#336699"})
        self.assertEqual((pal["mode"], pal["accent"]), ("custom", "#336699"))

    def test_save_user_map_adds_selects_and_replaces(self):
        entry = {"name": "Ember", "accent": "#FF6600", "warm": "#ffaa00", "cool": "#3366ff", "comp": "#00ffcc"}
        key, theme = theme_prefs.save_user_map(None, entry, self.theme, self.legacy)
        self.assertEqual((key, theme["mode"], theme["gradientMap"]), ("user-ember", "preset", "user-ember"))
        self.assertEqual(theme_prefs.read_palette(self.theme, self.legacy)["accent"], "#ff6600")
        again, _ = theme_prefs.save_user_map(None, entry, self.theme, self.legacy)
        self.assertEqual(again, "user-ember-2")
        ramp = ["#000000", "#111111", "#222222", "#333333", "#444444"]
        sem = {"success": "#00ff00", "warning": "#ffff00", "error": "#ff0000", "info": "#00ffff"}
        theme_prefs.save_user_map(key, {**entry, "name": "Ember 2", "ramp": ramp, "semantics": sem}, self.theme, self.legacy)
        theme_prefs.write_theme({"gradientMap": key}, self.theme, self.legacy)
        pal = theme_prefs.read_palette(self.theme, self.legacy)
        self.assertEqual((pal["ramp"], pal["semantics"]), (ramp, sem))
        self.assertEqual(theme_prefs.read_theme(self.theme, self.legacy)["userGradientMaps"][key]["name"], "Ember 2")

    def test_save_user_map_rejects_bad_input(self):
        good = {"name": "x", "accent": "#000000", "warm": "#000000", "cool": "#000000", "comp": "#000000"}
        for key, entry in ((None, {**good, "accent": "red"}), (None, {**good, "name": "  "}), ("nope", good), (None, None)):
            with self.assertRaises(ValueError):
                theme_prefs.save_user_map(key, entry, self.theme, self.legacy)
        self.assertFalse(self.theme.exists())

    def test_bad_ramp_and_state_colors_are_dropped(self):
        entry = theme_prefs.clean_user_map({"accent": "#000000", "warm": "#000000", "cool": "#000000", "comp": "#000000",
                                            "ramp": ["#000000"], "semantics": {"success": "#00ff00"}}, "k")
        self.assertEqual(entry["name"], "k")
        self.assertNotIn("ramp", entry)
        self.assertNotIn("semantics", entry)

    def test_a_user_map_cannot_shadow_a_built_in(self):
        raw = {"userGradientMaps": {"mono": {"accent": "#000000", "warm": "#000000", "cool": "#000000", "comp": "#000000"}}}
        self.assertEqual(theme_prefs.clean(raw)["userGradientMaps"], {})

    def test_delete_user_map_moves_an_active_theme_to_the_default(self):
        entry = {"name": "Ember", "accent": "#ff6600", "warm": "#ffaa00", "cool": "#3366ff", "comp": "#00ffcc"}
        key, _ = theme_prefs.save_user_map(None, entry, self.theme, self.legacy)
        theme = theme_prefs.delete_user_map(key, self.theme, self.legacy)
        self.assertEqual((theme["mode"], theme["gradientMap"], theme["userGradientMaps"]), ("preset", "mono", {}))
        with self.assertRaises(ValueError):
            theme_prefs.delete_user_map(key, self.theme, self.legacy)
        with self.assertRaises(ValueError):
            theme_prefs.write_theme({"gradientMap": key}, self.theme, self.legacy)

    def test_snapshot_keeps_the_colors_in_force(self):
        snap = theme_prefs.snapshot_map({"mode": "preset", "gradientMap": "chase"}, "Copy")
        self.assertEqual((snap["accent"], snap["ramp"]), (GRADIENT_MAPS["chase"]["accent"], GRADIENT_MAPS["chase"]["ramp"]))
        custom = theme_prefs.snapshot_map({"mode": "custom", "accent": "#336699"}, "Mine")
        self.assertEqual(custom["semantics"], theme_prefs.DEFAULT_SEMANTICS)
        self.assertNotIn("ramp", custom)

    def test_custom_palette_is_built_from_the_accent(self):
        pal = theme_prefs.build_palette({"mode": "custom", "accent": "#336699", "paletteMode": "square"})
        self.assertEqual(pal["accent"], "#336699")
        self.assertEqual(pal["paletteMode"], "square")
        for key in ("warm", "cool", "comp"):
            self.assertRegex(pal[key], r"^#[0-9a-f]{6}$")

    def test_apply_js_guards_the_page_function(self):
        js = theme_prefs.apply_js({"accent": "#000000"}, "hcApply")
        self.assertTrue(js.startswith("if(window.hcApply)window.hcApply({"))

    def test_watch_reports_a_change(self):
        seen = []
        theme_prefs.watch(seen.append, interval=0.05, path=self.theme, legacy=self.legacy)
        time.sleep(0.1)
        theme_prefs.write_theme({"mode": "preset", "gradientMap": "nordic"}, self.theme, self.legacy)
        deadline = time.time() + 2
        while not seen and time.time() < deadline:
            time.sleep(0.05)
        self.assertEqual(seen[0]["gradientMap"], "nordic")


if __name__ == "__main__":
    unittest.main()
