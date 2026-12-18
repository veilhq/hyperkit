"""Unit tests for app_registry. Run: python .hyperspace/.hyperkit/python/test_app_registry.py -v"""

import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app_registry  # noqa: E402

HYPERVISOR_APP = app_registry.HYPERSPACE_ROOT / ".hypervisor" / "hypervisor-app.py"


class AppRegistryTests(unittest.TestCase):
    def test_ids_are_unique(self):
        ids = [entry.id for entry in app_registry.APPS]
        self.assertEqual(len(ids), len(set(ids)))

    def test_every_entry_points_at_a_real_script(self):
        for entry in app_registry.APPS:
            with self.subTest(app=entry.id):
                self.assertTrue(entry.script_path.is_file(), entry.script_path)

    def test_every_app_has_window_identity_and_icon(self):
        for entry in app_registry.apps():
            with self.subTest(app=entry.id):
                self.assertTrue(entry.title and entry.shortcut and entry.app_user_model_id)
                self.assertTrue(entry.app_user_model_id.startswith("Hyper."))
                self.assertTrue(entry.icon_path.is_file(), entry.icon_path)

    def test_launch_actions_exist_on_the_hypervisor_bridge(self):
        source = HYPERVISOR_APP.read_text(encoding="utf-8")
        for entry in app_registry.launchable_apps():
            with self.subTest(app=entry.id):
                self.assertRegex(source, r"def %s\(self" % re.escape(entry.launch_action))

    def test_mcp_is_a_service_not_a_launchable_app(self):
        self.assertEqual(app_registry.get_app("mcp").kind, "service")
        self.assertNotIn("mcp", [entry.id for entry in app_registry.apps()])
        self.assertNotIn("hypervisor", [entry.id for entry in app_registry.launchable_apps()])

    def test_home_relative_data_paths_expand(self):
        paths = app_registry.get_app("hyperagent").data_paths()
        self.assertTrue(all(path.is_absolute() for path in paths))
        self.assertNotIn("~", str(paths[-1]))

    def test_neuevisor_runs_from_its_per_user_venv(self):
        entry = app_registry.get_app("neuevisor")
        self.assertEqual(entry.kind, "app")
        self.assertIsNone(entry.launch_action)
        self.assertEqual(entry.build[0], str(app_registry.NEUEVISOR_DATA / "venv" / "Scripts" / "python.exe"))
        self.assertEqual(entry.log_path, app_registry.NEUEVISOR_DATA / "logs" / "neuevisor.log")
        self.assertEqual(entry.data_paths(), [app_registry.NEUEVISOR_DATA])

    def test_unknown_id_raises(self):
        with self.assertRaises(KeyError):
            app_registry.get_app("no-such-app")


if __name__ == "__main__":
    unittest.main()
