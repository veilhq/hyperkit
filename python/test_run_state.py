"""Unit tests for run_state. Run: python .hyperspace/.hyperkit/python/test_run_state.py -v"""

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import run_state  # noqa: E402

SLEEPER = "import time; time.sleep(60)"

# Child that records itself as running and exits as soon as a stop is requested.
GRACEFUL_CHILD = """
import os, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import run_state
run_dir = Path(sys.argv[2])
run_state.write_pid_file("hyperline", "Hyperline", run_dir)
run_state.watch_stop("hyperline", lambda: os._exit(0), run_dir, interval=0.1)
time.sleep(60)
"""


def _spawn(code, *args):
    return subprocess.Popen([sys.executable, "-c", code, *args],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _write_record(run_dir, app_id, pid, created):
    run_dir.mkdir(parents=True, exist_ok=True)
    record = {"app": app_id, "pid": pid, "created": created, "started": time.time()}
    run_state.pid_file(app_id, run_dir).write_text(json.dumps(record), encoding="utf-8")


@unittest.skipUnless(sys.platform == "win32", "Windows-only process helpers")
class RunStateTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.run_dir = Path(self._temp.name) / ".run"
        self.children = []

    def tearDown(self):
        for child in self.children:
            if child.poll() is None:
                child.kill()
            child.wait()
        self._temp.cleanup()

    def spawn(self, code, *args):
        child = _spawn(code, *args)
        self.children.append(child)
        return child

    def test_no_pid_file_reads_stopped(self):
        self.assertEqual(run_state.status("hyperline", self.run_dir)["state"], "stopped")

    def test_own_pid_file_reads_running_with_uptime(self):
        run_state.write_pid_file("hyperline", "Hyperline", self.run_dir)
        current = run_state.status("hyperline", self.run_dir)
        self.assertEqual(current["state"], "running")
        self.assertEqual(current["pid"], os.getpid())
        self.assertGreaterEqual(current["uptime"], 0)

    def test_dead_process_reads_crashed(self):
        child = self.spawn(SLEEPER)
        _write_record(self.run_dir, "hyperline", child.pid, run_state.process_created(child.pid))
        child.kill()
        child.wait()
        self.assertEqual(run_state.status("hyperline", self.run_dir)["state"], "crashed")

    def test_reused_pid_reads_crashed(self):
        _write_record(self.run_dir, "hyperline", os.getpid(), time.time() - 3600 * 24)
        self.assertEqual(run_state.status("hyperline", self.run_dir)["state"], "crashed")

    def test_unparseable_pid_file_reads_crashed(self):
        self.run_dir.mkdir(parents=True)
        run_state.pid_file("hyperline", self.run_dir).write_text("not json", encoding="utf-8")
        self.assertEqual(run_state.status("hyperline", self.run_dir)["state"], "crashed")

    def test_remove_own_pid_file_leaves_another_process_file(self):
        _write_record(self.run_dir, "hyperline", os.getpid() + 4, None)
        run_state.remove_own_pid_file("hyperline", self.run_dir)
        self.assertTrue(run_state.pid_file("hyperline", self.run_dir).exists())
        run_state.write_pid_file("hyperline", None, self.run_dir)
        run_state.remove_own_pid_file("hyperline", self.run_dir)
        self.assertFalse(run_state.pid_file("hyperline", self.run_dir).exists())

    def test_stop_file_triggers_callback_and_is_consumed(self):
        fired = threading.Event()
        run_state.watch_stop("hyperline", fired.set, self.run_dir, interval=0.05)
        self.run_dir.mkdir(parents=True, exist_ok=True)
        run_state.stop_file("hyperline", self.run_dir).write_text("1", encoding="utf-8")
        self.assertTrue(fired.wait(2))
        time.sleep(0.1)
        self.assertFalse(run_state.stop_file("hyperline", self.run_dir).exists())

    def test_stop_closes_a_cooperating_app(self):
        child = self.spawn(GRACEFUL_CHILD, str(HERE), str(self.run_dir))
        deadline = time.monotonic() + 10
        while run_state.status("hyperline", self.run_dir)["state"] != "running":
            self.assertLess(time.monotonic(), deadline, "child never registered")
            time.sleep(0.1)
        result = run_state.stop("hyperline", timeout=10, run_dir=self.run_dir)
        self.assertEqual(result, {"ok": True, "state": "stopped", "forced": False})
        self.assertEqual(child.wait(5), 0)
        self.assertEqual(run_state.status("hyperline", self.run_dir)["state"], "stopped")

    def test_stop_ends_an_app_that_ignores_the_request(self):
        child = self.spawn(SLEEPER)
        _write_record(self.run_dir, "hyperline", child.pid, run_state.process_created(child.pid))
        result = run_state.stop("hyperline", timeout=0.5, run_dir=self.run_dir)
        self.assertEqual(result, {"ok": True, "state": "stopped", "forced": True})
        child.wait(5)
        self.assertFalse(run_state.pid_file("hyperline", self.run_dir).exists())

    def test_stop_refuses_own_process(self):
        run_state.write_pid_file("hypervisor", None, self.run_dir)
        self.assertFalse(run_state.stop("hypervisor", run_dir=self.run_dir)["ok"])

    def test_launch_rejects_unknown_app(self):
        self.assertFalse(run_state.launch("no-such-app", run_dir=self.run_dir)["ok"])

    def test_ensure_shortcut_creates_and_corrects_app_user_model_id(self):
        try:
            from win32com.propsys import propsys, pscon
        except ImportError:
            self.skipTest("pywin32 not installed")
        import app_registry
        app_dir = Path(self._temp.name)
        (app_dir / "fake.py").write_text("", encoding="utf-8")
        entry = app_registry.AppEntry(
            id="fake", label="Fake", folder=str(app_dir), script="fake.py", log="fake.log",
            shortcut="Fake.lnk", app_user_model_id="Hyper.FakeTest")
        self.assertTrue(run_state.ensure_shortcut(entry))

        def read_model_id():
            store = propsys.SHGetPropertyStoreFromParsingName(str(entry.shortcut_path))
            return store.GetValue(pscon.PKEY_AppUserModel_ID).GetValue()

        def model_id():
            import pythoncom
            pythoncom.CoInitialize()
            try:
                return read_model_id()
            finally:
                pythoncom.CoUninitialize()

        self.assertEqual(model_id(), "Hyper.FakeTest")
        renamed = app_registry.AppEntry(**{**entry.__dict__, "app_user_model_id": "Hyper.FakeOther"})
        self.assertTrue(run_state.ensure_shortcut(renamed))
        self.assertEqual(model_id(), "Hyper.FakeOther")

    def test_register_writes_pid_file_and_closes_window_on_stop(self):
        class FakeWindow:
            title = "Fake"
            closed = threading.Event()

            def destroy(self):
                self.closed.set()

        window = FakeWindow()
        run_state._registered.pop("hyperfield", None)
        run_state.register("hyperfield", window, run_dir=self.run_dir)
        try:
            record = run_state.read_pid_file("hyperfield", self.run_dir)
            self.assertEqual(record["pid"], os.getpid())
            self.assertEqual(record["title"], "Fake")
            run_state.stop_file("hyperfield", self.run_dir).write_text("1", encoding="utf-8")
            self.assertTrue(window.closed.wait(3))
        finally:
            run_state._registered.pop("hyperfield").set()


if __name__ == "__main__":
    unittest.main()
