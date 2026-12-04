"""Shared COM utilities: retries, isolated/attached instances, backups, audit log.

Windows only. Requires pywin32 (`import win32com.client`).
"""
from __future__ import annotations

import json
import os
import shutil
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

# HRESULTs Office returns while the user is busy (editing a cell, modal dialog open).
RPC_E_CALL_REJECTED = -2147418111      # 0x80010001 "Call was rejected by callee"
RPC_E_SERVERCALL_RETRYLATER = -2147417846  # 0x8001010A
VBA_E_IGNORE = -2146777998             # 0x800AC472 Excel busy
_BUSY = {RPC_E_CALL_REJECTED, RPC_E_SERVERCALL_RETRYLATER, VBA_E_IGNORE}

ROOT = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "desktop-com-automation"


def work_dir(sub: str = "") -> Path:
    """Machine-agnostic working area (backups, copies, audit log)."""
    p = ROOT / sub if sub else ROOT
    p.mkdir(parents=True, exist_ok=True)
    return p


def audit(action: str, **details: Any) -> None:
    """Append one JSON line per action. Never raises."""
    try:
        rec = {"ts": datetime.now().isoformat(timespec="seconds"), "action": action}
        rec.update({k: (v if isinstance(v, (str, int, float, bool, type(None))) else repr(v))
                    for k, v in details.items()})
        with open(work_dir() / "audit.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception:
        pass


def _is_busy(exc: Exception) -> bool:
    hr = getattr(exc, "hresult", None)
    if hr is None and getattr(exc, "args", None):
        hr = exc.args[0] if isinstance(exc.args[0], int) else None
    return hr in _BUSY


def com_retry(fn: Callable[..., Any], *args, tries: int = 8, delay: float = 0.25, **kwargs) -> Any:
    """Call fn, retrying with backoff only while the Office app reports it is busy.

    Any other error is raised immediately. After `tries` busy responses, raises a
    RuntimeError telling the user what to do (press Enter/Esc in the app).
    """
    last: Exception | None = None
    for i in range(tries):
        try:
            return fn(*args, **kwargs)
        except Exception as exc:  # pywintypes.com_error is not importable off Windows
            if not _is_busy(exc):
                raise
            last = exc
            time.sleep(delay * (2 ** min(i, 4)))
    raise RuntimeError(
        "The application stayed busy (a cell is being edited or a dialog is open). "
        "Ask the user to press Enter or Esc in the app, then retry."
    ) from last


def new_instance(progid: str):
    """Start a SEPARATE instance (never attaches to the user's). e.g. 'Word.Application'."""
    import win32com.client
    app = win32com.client.DispatchEx(progid)
    audit("new_instance", progid=progid)
    return app


CO_E_CLASSSTRING = -2147221005   # 0x800401F3 "Invalid class string"
MK_E_UNAVAILABLE = -2147221021   # 0x800401E3 "Operation unavailable"


def is_elevated() -> bool:
    """True when this process runs as Administrator (high integrity)."""
    try:
        import ctypes
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def attach_running(progid: str):
    """Attach to the user's running instance, with an error that says WHY it failed.

    An elevated (Administrator) process cannot see apps the user started normally:
    GetActiveObject then fails exactly as if the app were not running. Seen with
    AutoCAD 2020 on 2026-12-04 - both "Invalid class string" and "Operation
    unavailable" disappeared once the script ran non-elevated.
    """
    import win32com.client
    try:
        app = win32com.client.GetActiveObject(progid)
    except Exception as exc:
        hr = getattr(exc, "hresult", None)
        if hr is None and getattr(exc, "args", None) and isinstance(exc.args[0], int):
            hr = exc.args[0]
        hints = []
        if is_elevated():
            hints.append("this process is running as Administrator and cannot see apps the "
                         "user started normally - restart the terminal/Claude Code WITHOUT "
                         "'Run as administrator'")
        if hr == MK_E_UNAVAILABLE:
            hints.append(f"{progid} is not running (or runs at a different elevation level)")
        elif hr == CO_E_CLASSSTRING:
            hints.append(f"{progid} not resolved - check the app is installed (LT editions "
                         "have no COM), or try the versioned ProgID e.g. AutoCAD.Application.23.1")
        else:
            hints.append(f"{progid} could not be attached (HRESULT {hr})")
        raise RuntimeError("; ".join(hints)) from exc
    audit("attach_running", progid=progid, elevated=is_elevated())
    return app


def timestamped(path_name: str, suffix_tag: str = "backup") -> Path:
    stem, ext = os.path.splitext(os.path.basename(path_name) or "untitled")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return work_dir("backups") / f"{stem}.{suffix_tag}-{stamp}{ext}"


def backup_file(path: str | os.PathLike) -> Path:
    """Copy a file on disk to the backups folder. Does not capture unsaved changes."""
    src = Path(path)
    dst = timestamped(src.name)
    shutil.copy2(src, dst)
    audit("backup_file", src=str(src), dst=str(dst))
    return dst


def copy_to_work(path: str | os.PathLike) -> Path:
    """Copy an original into the work folder so automation never opens the original."""
    src = Path(path)
    dst = timestamped(src.name, "work")
    shutil.copy2(src, dst)
    audit("copy_to_work", src=str(src), dst=str(dst))
    return dst


def values_equal(a: Any, b: Any, tol: float = 1e-9) -> bool:
    """Compare a written value with its read-back, allowing int/float and None/'' drift."""
    if a in (None, "") and b in (None, ""):
        return True
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(float(a) - float(b)) <= tol * max(1.0, abs(float(a)))
    return a == b
