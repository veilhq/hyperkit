"""
App registry - Hyperkit shared Python module.

One list of every hyper ecosystem app and service: where it lives, how it is
launched, what its window is called, where it logs, and how to build and test
it. Launchers, the Hypervisor homepage row, and run-state tracking read this
list instead of keeping their own copies.

Usage:
    from app_registry import get_app, launchable_apps
    entry = get_app("hyperline")
    entry.script_path  # absolute path to hyperline.py
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

HYPERSPACE_ROOT = Path(__file__).resolve().parent.parent.parent

# Neuevisor keeps its venv, logs and data in a per-user folder outside the workspace.
NEUEVISOR_DATA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "Neuevisor"

STOP_TIMEOUT_SECONDS = 15


@dataclass(frozen=True)
class AppEntry:
    """One hyper ecosystem app or service.

    Paths are relative to the hyperspace root unless they are absolute or
    start with `~`, which expands to the user's home folder. `launch_action` is the Hypervisor
    bridge method the homepage launcher calls; None means no launcher button.
    """

    id: str
    label: str
    folder: str
    script: str
    log: str
    kind: str = "app"
    shortcut: str | None = None
    title: str | None = None
    app_user_model_id: str | None = None
    icon: str | None = None
    launch_action: str | None = None
    data: tuple[str, ...] = ()
    build: tuple[str, ...] | None = None
    test: tuple[str, ...] | None = None
    stop_timeout: int = STOP_TIMEOUT_SECONDS

    @property
    def app_dir(self) -> Path:
        """Absolute path to the app's folder."""
        return HYPERSPACE_ROOT / self.folder

    @property
    def script_path(self) -> Path:
        """Absolute path to the app's entry script."""
        return self.app_dir / self.script

    @property
    def shortcut_path(self) -> Path | None:
        """Absolute path to the app's .lnk, or None when it has no shortcut."""
        return self.app_dir / self.shortcut if self.shortcut else None

    @property
    def icon_path(self) -> Path | None:
        """Absolute path to the app's .ico, or None when it has none."""
        return self.app_dir / self.icon if self.icon else None

    @property
    def log_path(self) -> Path:
        """Absolute path to the app's current log file."""
        return HYPERSPACE_ROOT / ".logs" / self.log

    def data_paths(self) -> list[Path]:
        """Absolute paths of the app's data stores."""
        return [Path(item).expanduser() if item.startswith("~") else HYPERSPACE_ROOT / item
                for item in self.data]


_BUILD = ("python", "build.py")

# Order is the homepage launcher order.
APPS: tuple[AppEntry, ...] = (
    AppEntry(
        id="hypervisor", label="Hypervisor", folder=".hypervisor", script="hypervisor-app.py",
        log="hypervisor.log", shortcut="Hypervisor.lnk", title="Hypervisor",
        app_user_model_id="Hyper.Hypervisor", icon="assets/hypervisor.ico",
        data=(".hypervisor/preferences.json",), build=_BUILD,
        test=("python", "-m", "unittest", "discover", "-s", "tests"),
    ),
    AppEntry(
        id="neuevisor", label="Neuevisor", folder=".neuevisor", script="neuevisor.py",
        log=str(NEUEVISOR_DATA / "logs" / "neuevisor.log"), shortcut="Neuevisor.lnk", title="Neuevisor",
        app_user_model_id="Hyper.Neuevisor", icon="assets/brand/neuevisor-box.ico",
        data=(str(NEUEVISOR_DATA),), build=(str(NEUEVISOR_DATA / "venv" / "Scripts" / "python.exe"), "build.py"),
    ),
    AppEntry(
        id="hyperagent", label="Hyperagent", folder=".hyperagent", script="hyperagent.py",
        log="hyperagent.log", shortcut="Hyperagent.lnk", title="Hyperagent",
        app_user_model_id="Hyper.Hyperagent", icon="assets/hyperagent.ico",
        launch_action="launch_hyperagent",
        data=(".hyperagent/preferences.json", "~/.kiro/sessions/cli"), build=_BUILD,
    ),
    AppEntry(
        id="hypernote", label="Hypernote", folder=".hypernote", script="hypernote.py",
        log="hypernote.log", shortcut="Hypernote.lnk", title="Hypernote",
        app_user_model_id="Hyper.Hypernote", icon="assets/hypernote.ico",
        launch_action="launch_hypernote", data=("notes",), build=_BUILD,
    ),
    AppEntry(
        id="hypereye", label="HyperEye", folder=".hypereye", script="hypereye.py",
        log="hypereye.log", shortcut="Hypereye.lnk", title="Hypereye",
        app_user_model_id="Hyper.Hypereye", icon="assets/hypereye.ico",
        launch_action="launch_hypereye",
        data=(".hypereye/preferences.json", ".events/file-changes.jsonl"), build=_BUILD,
    ),
    AppEntry(
        id="hyperbridge", label="Hyperbridge", folder=".hyperbridge", script="hyperbridge.py",
        log="hyperbridge.log", shortcut="Hyperbridge.lnk", title="Hyperbridge",
        app_user_model_id="Hyper.Hyperbridge", icon="assets/hyperbridge.ico",
        launch_action="launch_hyperbridge", data=(".hyperbridge/data",), build=_BUILD,
        test=("python", "-m", "unittest", "discover", "-s", "tests", "-t", "."),
    ),
    AppEntry(
        id="hyperfield", label="HyperField", folder=".hyperfield", script="hyperfield.py",
        log="hyperfield.log", shortcut="HyperField.lnk", title="HyperField",
        app_user_model_id="Hyper.HyperField", icon="assets/hyperfield.ico",
        launch_action="launch_dither_widget", build=_BUILD,
    ),
    AppEntry(
        id="hyperline", label="Hyperline", folder=".hyperline", script="hyperline.py",
        log="hyperline.log", shortcut="Hyperline.lnk", title="Hyperline",
        app_user_model_id="Hyper.Hyperline", icon="hyperline.ico",
        launch_action="launch_hyperline", build=_BUILD,
    ),
    AppEntry(
        id="hypercycle", label="Hypercycle", folder=".hypercycle", script="hypercycle.py",
        log="hypercycle.log", shortcut="Hypercycle.lnk", title="Hypercycle",
        app_user_model_id="Hyper.Hypercycle", icon="assets/icons/hypercycle.ico",
        launch_action="launch_hypercycle", build=_BUILD,
        test=("python", "test/selftest.py"),
    ),
    AppEntry(
        id="mcp", label="MCP service", folder=".hypervisor", script="mcp-server.py",
        log="mcp-server.log", kind="service",
    ),
)

_BY_ID = {entry.id: entry for entry in APPS}


def get_app(app_id: str) -> AppEntry:
    """Return the registry entry for an id. Raises KeyError for an unknown id."""
    return _BY_ID[app_id]


def apps(kind: str | None = "app") -> list[AppEntry]:
    """Registry entries of one kind ("app" or "service"); None returns every entry."""
    return [entry for entry in APPS if kind is None or entry.kind == kind]


def launchable_apps() -> list[AppEntry]:
    """Apps with a Hypervisor launcher button: every app except Hypervisor and Neuevisor."""
    return [entry for entry in apps() if entry.launch_action]
