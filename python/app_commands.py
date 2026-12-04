"""
App commands - Hyperkit shared Python module.

Runs an app's registry build or test command in the app's folder and reports
the exit code and the tail of its output, and reads the newest ERROR line from
an app's log for status displays.

Usage:
    import app_commands
    result = app_commands.run_command("hyperline", "build", logger)
    result["ok"], result["exit_code"], result["output"]
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import app_registry

COMMANDS = ("build", "test")
TIMEOUT_SECONDS = {"build": 180, "test": 600}
OUTPUT_TAIL_LINES = 80
LOG_TAIL_BYTES = 64 * 1024
ERROR_MARKERS = ("[ERROR]", "[CRITICAL]")

_busy: set[tuple[str, str]] = set()
_busy_lock = threading.Lock()


def command_for(app_id: str, which: str) -> tuple[str, ...] | None:
    """The registry build or test command for an app, or None when it has none."""
    if which not in COMMANDS:
        raise ValueError("unknown command %r" % which)
    return getattr(app_registry.get_app(app_id), which)


def python_executable() -> str:
    """The console Python beside the running interpreter, so output can be captured."""
    exe = Path(sys.executable)
    if exe.stem.lower() == "pythonw":
        console = exe.with_name("python" + exe.suffix)
        if console.exists():
            return str(console)
    return str(exe)


def _resolve(command: tuple[str, ...]) -> list[str]:
    args = list(command)
    if args and args[0] == "python":
        args[0] = python_executable()
    return args


def _tail(text: str, lines: int = OUTPUT_TAIL_LINES) -> str:
    rows = text.splitlines()
    return "\n".join(rows[-lines:])


def run_command(app_id: str, which: str, logger, timeout: float | None = None,
                lock: threading.Lock | None = None) -> dict:
    """Run an app's build or test command and return ok, exit_code, output, and seconds.

    Holds `lock` for the run when given. Refuses a second run of the same
    command for the same app while one is in flight.
    """
    try:
        command = command_for(app_id, which)
    except KeyError:
        return {"ok": False, "error": "unknown app %s" % app_id}
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    if not command:
        return {"ok": False, "error": "%s has no %s command" % (app_id, which)}

    key = (app_id, which)
    with _busy_lock:
        if key in _busy:
            return {"ok": False, "error": "%s %s is already running" % (app_id, which)}
        _busy.add(key)
    try:
        if lock is not None:
            with lock:
                return _run(app_id, which, command, logger, timeout)
        return _run(app_id, which, command, logger, timeout)
    finally:
        with _busy_lock:
            _busy.discard(key)


def _run(app_id, which, command, logger, timeout) -> dict:
    entry = app_registry.get_app(app_id)
    limit = timeout if timeout is not None else TIMEOUT_SECONDS[which]
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    logger.info("%s %s started: %s", app_id, which, " ".join(command))
    started = time.monotonic()
    try:
        proc = subprocess.run(
            _resolve(command), cwd=str(entry.app_dir), env=env, creationflags=flags,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
            timeout=limit, encoding="utf-8", errors="replace",
        )
    except subprocess.TimeoutExpired as exc:
        seconds = round(time.monotonic() - started, 1)
        output = exc.output if isinstance(exc.output, str) else (exc.output or b"").decode("utf-8", "replace")
        logger.warning("%s %s timed out after %ss", app_id, which, limit)
        return {"ok": False, "exit_code": None, "seconds": seconds, "output": _tail(output),
                "error": "timed out after %ss" % limit}
    except OSError as exc:
        logger.error("%s %s could not start: %s", app_id, which, exc)
        return {"ok": False, "exit_code": None, "seconds": 0, "output": "", "error": str(exc)}
    seconds = round(time.monotonic() - started, 1)
    ok = proc.returncode == 0
    log = logger.info if ok else logger.warning
    log("%s %s finished: exit %d in %.1fs", app_id, which, proc.returncode, seconds)
    return {"ok": ok, "exit_code": proc.returncode, "seconds": seconds, "output": _tail(proc.stdout or "")}


def last_error_line(log_path: Path) -> str | None:
    """The newest ERROR or CRITICAL line in the tail of a log file, or None."""
    try:
        with open(log_path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - LOG_TAIL_BYTES))
            text = handle.read().decode("utf-8", "replace")
    except OSError:
        return None
    for line in reversed(text.splitlines()):
        if any(marker in line for marker in ERROR_MARKERS):
            return line.strip()
    return None
