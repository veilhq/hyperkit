"""Unit tests for app_commands. Run: python .hyperspace/.hyperkit/python/test_app_commands.py -v"""

import logging
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import app_commands  # noqa: E402
import app_registry  # noqa: E402

LOGGER = logging.getLogger("test_app_commands")


def _entry(folder, build=None, test=None):
    return app_registry.AppEntry(id="sample", label="Sample", folder=str(folder), script="sample.py",
                                 log="sample.log", build=build, test=test)


class RunCommandTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.folder = Path(self._temp.name)

    def tearDown(self):
        self._temp.cleanup()

    def run_with(self, entry, which, **kwargs):
        with mock.patch.object(app_commands.app_registry, "get_app", return_value=entry):
            return app_commands.run_command("sample", which, LOGGER, **kwargs)

    def test_success_reports_exit_code_and_output(self):
        entry = _entry(self.folder, build=("python", "-c", "import os; print('built in', os.getcwd())"))
        result = self.run_with(entry, "build")
        self.assertTrue(result["ok"])
        self.assertEqual(result["exit_code"], 0)
        self.assertIn("built in", result["output"])
        self.assertIn(self.folder.name, result["output"])

    def test_failure_reports_nonzero_exit_and_stderr(self):
        entry = _entry(self.folder, test=("python", "-c", "import sys; sys.stderr.write('boom'); sys.exit(3)"))
        result = self.run_with(entry, "test")
        self.assertFalse(result["ok"])
        self.assertEqual(result["exit_code"], 3)
        self.assertIn("boom", result["output"])

    def test_output_is_trimmed_to_the_tail(self):
        entry = _entry(self.folder, build=("python", "-c", "for i in range(500): print('line', i)"))
        result = self.run_with(entry, "build")
        lines = result["output"].splitlines()
        self.assertEqual(len(lines), app_commands.OUTPUT_TAIL_LINES)
        self.assertEqual(lines[-1], "line 499")

    def test_timeout_is_reported(self):
        entry = _entry(self.folder, build=("python", "-c", "import time; time.sleep(30)"))
        result = self.run_with(entry, "build", timeout=1)
        self.assertFalse(result["ok"])
        self.assertIsNone(result["exit_code"])
        self.assertIn("timed out", result["error"])

    def test_missing_command_is_refused(self):
        result = self.run_with(_entry(self.folder), "test")
        self.assertFalse(result["ok"])
        self.assertIn("no test command", result["error"])

    def test_unknown_app_and_command(self):
        self.assertFalse(app_commands.run_command("nope", "build", LOGGER)["ok"])
        self.assertFalse(app_commands.run_command("hyperline", "deploy", LOGGER)["ok"])

    def test_second_run_of_same_command_is_refused(self):
        entry = _entry(self.folder, build=("python", "-c", "print('x')"))
        hold = threading.Lock()
        hold.acquire()
        results = []
        with mock.patch.object(app_commands.app_registry, "get_app", return_value=entry):
            worker = threading.Thread(
                target=lambda: results.append(app_commands.run_command("sample", "build", LOGGER, lock=hold)))
            worker.start()
            for _ in range(100):
                if ("sample", "build") in app_commands._busy:
                    break
                threading.Event().wait(0.01)
            second = app_commands.run_command("sample", "build", LOGGER)
            hold.release()
            worker.join(30)
        self.assertFalse(second["ok"])
        self.assertIn("already running", second["error"])
        self.assertTrue(results[0]["ok"])

    def test_registry_commands(self):
        self.assertIsNotNone(app_commands.command_for("hypervisor", "test"))
        self.assertIsNone(app_commands.command_for("hyperline", "test"))
        self.assertIsNotNone(app_commands.command_for("hyperline", "build"))


class LastErrorLineTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.log = Path(self._temp.name) / "sample.log"

    def tearDown(self):
        self._temp.cleanup()

    def test_returns_newest_error(self):
        self.log.write_text(
            "2026-12-03T10:00:00.000 [ERROR] [sample] first\n"
            "2026-12-03T10:00:01.000 [INFO ] [sample] fine\n"
            "2026-12-03T10:00:02.000 [CRITICAL] [sample] second\n"
            "2026-12-03T10:00:03.000 [WARNING] [sample] later\n", encoding="utf-8")
        self.assertIn("second", app_commands.last_error_line(self.log))

    def test_none_without_errors_or_file(self):
        self.log.write_text("2026-12-03T10:00:00.000 [INFO ] [sample] fine\n", encoding="utf-8")
        self.assertIsNone(app_commands.last_error_line(self.log))
        self.assertIsNone(app_commands.last_error_line(self.log.with_name("missing.log")))

    def test_reads_only_the_tail(self):
        filler = "x" * 100 + "\n"
        self.log.write_text("2026-12-03T10:00:00.000 [ERROR] [sample] old\n" +
                            filler * (app_commands.LOG_TAIL_BYTES // len(filler) + 10), encoding="utf-8")
        self.assertIsNone(app_commands.last_error_line(self.log))


if __name__ == "__main__":
    unittest.main()
