"""
Run state and graceful stop - Hyperkit shared Python module.

Each hyper app calls set_app_id() at the top of main and register() once its
window exists. register() writes .run/{app_id}.pid under the hyperspace root,
removes it on a normal exit, and watches for .run/{app_id}.stop; when that file
appears the app's window is destroyed, which runs its closing handlers.

Hypervisor and other launchers use status(), launch(), and stop() to read and
change that state. Windows only; every call is a safe no-op elsewhere.

Usage:
    import run_state
    run_state.set_app_id("hyperline")
    window = webview.create_window(...)
    run_state.register("hyperline", window, logger)
"""
from __future__ import annotations

import atexit
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import app_registry

RUN_DIR = app_registry.HYPERSPACE_ROOT / ".run"
POLL_SECONDS = 1.0
# A PID file names the same process only if its creation time matches this closely.
CREATED_TOLERANCE_SECONDS = 2.0

_STILL_ACTIVE = 259
_PROCESS_TERMINATE = 0x0001
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_EPOCH_AS_FILETIME = 116444736000000000
_SW_RESTORE = 9

_registered: dict[str, threading.Event] = {}


# ---------------------------------------------------------------------------
# Process helpers
# ---------------------------------------------------------------------------

def pid_alive(pid: int | None) -> bool:
    """True if a process with this PID exists and has not exited."""
    if not pid or sys.platform != "win32":
        return False
    import ctypes
    from ctypes import wintypes
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return False
    try:
        code = wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        return code.value == _STILL_ACTIVE
    finally:
        kernel32.CloseHandle(handle)


def process_created(pid: int | None) -> float | None:
    """Creation time of a process as epoch seconds, or None when unavailable."""
    if not pid or sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not handle:
        return None
    try:
        times = [wintypes.FILETIME() for _ in range(4)]
        if not kernel32.GetProcessTimes(handle, *(ctypes.byref(item) for item in times)):
            return None
        created = times[0]
        ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
        return (ticks - _EPOCH_AS_FILETIME) / 10_000_000
    finally:
        kernel32.CloseHandle(handle)


def terminate_pid(pid: int) -> bool:
    """End a process by PID. Returns True when it is gone afterward."""
    if sys.platform != "win32":
        return False
    import ctypes
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(_PROCESS_TERMINATE, False, int(pid))
    if not handle:
        return not pid_alive(pid)
    try:
        return bool(kernel32.TerminateProcess(handle, 1))
    finally:
        kernel32.CloseHandle(handle)


def focus_window(pid: int, title: str | None = None) -> bool:
    """Bring a visible top-level window owned by `pid` to the front.

    Prefers the window whose title matches `title`; otherwise takes the first
    visible titled window of that process. Returns True when one was focused.
    """
    if sys.platform != "win32":
        return False
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    found: list[tuple[int, str]] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def _collect(hwnd, _lparam):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            buffer = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buffer, length + 1)
            if buffer.value:
                found.append((hwnd, buffer.value))
        return True

    user32.EnumWindows(_collect, 0)
    if not found:
        return False
    hwnd = next((handle for handle, text in found if text == title), found[0][0])
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, _SW_RESTORE)
    # Windows' foreground lock refuses SetForegroundWindow from a thread outside
    # the foreground input queue, so join that queue for the call.
    foreground_thread = user32.GetWindowThreadProcessId(user32.GetForegroundWindow(), None)
    own_thread = ctypes.windll.kernel32.GetCurrentThreadId()
    attached = (foreground_thread not in (0, own_thread)
                and bool(user32.AttachThreadInput(own_thread, foreground_thread, True)))
    try:
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
    finally:
        if attached:
            user32.AttachThreadInput(own_thread, foreground_thread, False)
    return user32.GetForegroundWindow() == hwnd


def pythonw_path() -> str:
    """The windowless interpreter beside the running Python, or `pythonw` from PATH."""
    candidate = Path(sys.executable).with_name("pythonw.exe")
    return str(candidate) if candidate.exists() else "pythonw"


# ---------------------------------------------------------------------------
# Run files
# ---------------------------------------------------------------------------

def pid_file(app_id: str, run_dir: Path | None = None) -> Path:
    """Path of an app's PID file."""
    return (run_dir or RUN_DIR) / f"{app_id}.pid"


def stop_file(app_id: str, run_dir: Path | None = None) -> Path:
    """Path of an app's stop-request file."""
    return (run_dir or RUN_DIR) / f"{app_id}.stop"


def read_pid_file(app_id: str, run_dir: Path | None = None) -> dict | None:
    """The parsed PID file, {} when it exists but cannot be parsed, None when absent."""
    path = pid_file(app_id, run_dir)
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}


def clear(app_id: str, run_dir: Path | None = None) -> None:
    """Remove an app's PID and stop files."""
    pid_file(app_id, run_dir).unlink(missing_ok=True)
    stop_file(app_id, run_dir).unlink(missing_ok=True)


def _record_matches(record: dict) -> bool:
    """True if the PID in the record is alive and is the same process that wrote it."""
    pid = record.get("pid")
    if not pid_alive(pid):
        return False
    recorded = record.get("created")
    actual = process_created(pid)
    if recorded is None or actual is None:
        return True
    return abs(actual - recorded) <= CREATED_TOLERANCE_SECONDS


def status(app_id: str, run_dir: Path | None = None, now: float | None = None) -> dict:
    """Run state of one app: running, crashed, or stopped, with PID and uptime seconds.

    A PID file whose process is gone, or now belongs to another process, reads
    as crashed: a normal exit removes the file.
    """
    record = read_pid_file(app_id, run_dir)
    if record is None:
        return {"id": app_id, "state": "stopped", "pid": None, "uptime": None}
    pid = record.get("pid")
    if not _record_matches(record):
        return {"id": app_id, "state": "crashed", "pid": pid, "uptime": None}
    started = record.get("created") or record.get("started")
    uptime = max(0, int((now or time.time()) - started)) if started else None
    return {"id": app_id, "state": "running", "pid": pid, "uptime": uptime}


# ---------------------------------------------------------------------------
# App side: identity, registration, stop watcher
# ---------------------------------------------------------------------------

def set_app_id(app_id: str) -> None:
    """Set the process AppUserModelID from the registry so the taskbar groups this app on its own."""
    if sys.platform != "win32":
        return
    model_id = app_registry.get_app(app_id).app_user_model_id
    if not model_id:
        return
    try:
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(model_id)
    except (AttributeError, OSError):
        pass


def watch_stop(app_id: str, on_stop, run_dir: Path | None = None,
               interval: float = POLL_SECONDS, cancel: threading.Event | None = None,
               logger=None) -> threading.Thread:
    """Start a daemon thread that calls `on_stop()` once the app's stop file appears."""
    path = stop_file(app_id, run_dir)
    cancel = cancel or threading.Event()

    def _watch():
        while not cancel.wait(interval):
            if not path.exists():
                continue
            path.unlink(missing_ok=True)
            if logger:
                logger.info("stop requested for %s; closing window", app_id)
            try:
                on_stop()
            except Exception:  # noqa: BLE001 - a failed close falls back to the launcher's terminate
                if logger:
                    logger.exception("closing %s after a stop request failed", app_id)
            return

    thread = threading.Thread(target=_watch, name=f"run-state-{app_id}", daemon=True)
    thread.start()
    return thread


def write_pid_file(app_id: str, title: str | None = None, run_dir: Path | None = None) -> Path:
    """Write this process's PID file and return its path."""
    pid = os.getpid()
    record = {
        "app": app_id,
        "pid": pid,
        "created": process_created(pid),
        "started": time.time(),
        "script": str(Path(sys.argv[0]).resolve()) if sys.argv and sys.argv[0] else "",
        "title": title or "",
    }
    path = pid_file(app_id, run_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".pid.tmp")
    temp.write_text(json.dumps(record), encoding="utf-8")
    os.replace(temp, path)
    return path


def remove_own_pid_file(app_id: str, run_dir: Path | None = None) -> None:
    """Remove the PID file only if it still names this process (a relaunch may own it now)."""
    record = read_pid_file(app_id, run_dir)
    if record is not None and record.get("pid") == os.getpid():
        pid_file(app_id, run_dir).unlink(missing_ok=True)


def register(app_id: str, window, logger=None, run_dir: Path | None = None) -> None:
    """Record this app as running and close `window` when a stop is requested.

    Safe to call more than once; later calls are ignored. Never raises.
    """
    if app_id in _registered:
        return
    try:
        stop_file(app_id, run_dir).unlink(missing_ok=True)
        write_pid_file(app_id, getattr(window, "title", None), run_dir)
        atexit.register(remove_own_pid_file, app_id, run_dir)
        cancel = threading.Event()
        _registered[app_id] = cancel
        watch_stop(app_id, window.destroy, run_dir, cancel=cancel, logger=logger)
        if logger:
            logger.info("run state registered for %s (pid %d)", app_id, os.getpid())
    except Exception:  # noqa: BLE001 - run state is optional; the app works without it
        if logger:
            logger.exception("run state registration failed for %s", app_id)


# ---------------------------------------------------------------------------
# Launcher side: shortcut, launch, stop
# ---------------------------------------------------------------------------

def ensure_shortcut(entry: app_registry.AppEntry, logger=None) -> bool:
    """Create the app's .lnk when missing and stamp its AppUserModelID.

    The shortcut runs pythonw on the script with the app icon. An existing
    shortcut keeps its target and only gets its AppUserModelID corrected.
    Returns True when a usable shortcut exists afterward.
    """
    path = entry.shortcut_path
    if path is None or sys.platform != "win32":
        return False
    try:
        import pythoncom
    except ImportError:
        if logger:
            logger.warning("pywin32 is not installed; cannot create %s", path.name)
        return path.exists()
    pythoncom.CoInitialize()
    try:
        message = _write_shortcut(entry, path)
        if message and logger:
            logger.info(message)
        return True
    except Exception:  # noqa: BLE001 - COM failures fall back to a direct pythonw launch
        if logger:
            logger.exception("shortcut setup failed for %s", path)
        return path.exists()
    finally:
        pythoncom.CoUninitialize()


def _write_shortcut(entry: app_registry.AppEntry, path: Path) -> str | None:
    """Create or correct the shortcut; COM objects are released when this returns."""
    import pythoncom
    from win32com.propsys import propsys, pscon
    from win32com.shell import shell, shellcon
    model_id = propsys.PROPVARIANTType(entry.app_user_model_id)
    if not path.exists():
        link = pythoncom.CoCreateInstance(
            shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER, shell.IID_IShellLink)
        link.SetPath(pythonw_path())
        link.SetArguments(f'"{entry.script_path}"')
        link.SetWorkingDirectory(str(entry.app_dir))
        if entry.icon_path and entry.icon_path.exists():
            link.SetIconLocation(str(entry.icon_path), 0)
        store = link.QueryInterface(propsys.IID_IPropertyStore)
        store.SetValue(pscon.PKEY_AppUserModel_ID, model_id)
        store.Commit()
        link.QueryInterface(pythoncom.IID_IPersistFile).Save(str(path), 0)
        return f"created shortcut {path}"
    store = propsys.SHGetPropertyStoreFromParsingName(
        str(path), None, shellcon.GPS_READWRITE, propsys.IID_IPropertyStore)
    if store.GetValue(pscon.PKEY_AppUserModel_ID).GetValue() == entry.app_user_model_id:
        return None
    store.SetValue(pscon.PKEY_AppUserModel_ID, model_id)
    store.Commit()
    return f"set AppUserModelID on {path.name} to {entry.app_user_model_id}"


def launch(app_id: str, logger=None, run_dir: Path | None = None) -> dict:
    """Launch an app, or bring its window to the front when it is already running.

    Launches through the app's shortcut (created on first use) so the window
    groups with its pinned taskbar entry; falls back to pythonw on the script.
    """
    try:
        entry = app_registry.get_app(app_id)
    except KeyError:
        return {"ok": False, "error": f"unknown app {app_id}"}
    current = status(app_id, run_dir)
    if current["state"] == "running":
        focused = focus_window(current["pid"], entry.title)
        if logger:
            logger.info("launch %s: already running (pid %s), focused=%s", app_id, current["pid"], focused)
        return {"ok": True, "focused": focused, "pid": current["pid"]}
    if not entry.script_path.exists():
        return {"ok": False, "error": f"{entry.script} not found"}
    try:
        if ensure_shortcut(entry, logger):
            os.startfile(str(entry.shortcut_path))
            how = "shortcut"
        else:
            subprocess.Popen(
                [pythonw_path(), str(entry.script_path)],
                cwd=str(entry.app_dir),
                creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW,
            )
            how = "pythonw"
    except OSError as e:
        if logger:
            logger.error("launch %s failed: %s", app_id, e)
        return {"ok": False, "error": str(e)}
    if logger:
        logger.info("launch %s: started via %s", app_id, how)
    return {"ok": True, "focused": False}


def stop(app_id: str, timeout: float | None = None, logger=None,
         run_dir: Path | None = None, poll: float = 0.25) -> dict:
    """Ask an app to close, wait up to its stop timeout, then end it if still running.

    Returns {"ok", "state", "forced"}; state is the app's run state afterward.
    """
    try:
        entry = app_registry.get_app(app_id)
    except KeyError:
        return {"ok": False, "error": f"unknown app {app_id}"}
    current = status(app_id, run_dir)
    if current["state"] != "running":
        clear(app_id, run_dir)
        return {"ok": True, "state": "stopped", "forced": False}
    pid = current["pid"]
    if pid == os.getpid():
        return {"ok": False, "error": f"{entry.label} cannot stop itself"}
    limit = entry.stop_timeout if timeout is None else timeout
    stop_path = stop_file(app_id, run_dir)
    stop_path.parent.mkdir(parents=True, exist_ok=True)
    stop_path.write_text(str(time.time()), encoding="utf-8")
    if logger:
        logger.info("stop %s: requested (pid %d, timeout %ss)", app_id, pid, limit)
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        if not pid_alive(pid):
            clear(app_id, run_dir)
            if logger:
                logger.info("stop %s: exited cleanly", app_id)
            return {"ok": True, "state": "stopped", "forced": False}
        time.sleep(poll)
    ended = terminate_pid(pid)
    if ended:
        clear(app_id, run_dir)
    else:
        stop_path.unlink(missing_ok=True)
    if logger:
        logger.warning("stop %s: still running after %ss; terminated=%s", app_id, limit, ended)
    return {"ok": ended, "state": "stopped" if ended else "running", "forced": True}
