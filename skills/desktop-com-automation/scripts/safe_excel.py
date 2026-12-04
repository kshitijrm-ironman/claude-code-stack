"""Guard-railed Excel automation via xlwings.

Mode A (isolated):  with isolated_session() as app: ...
Mode B (alongside): wb = attach_workbook("Steel 2026.xlsx"); backup_open(wb); write_range_verified(...)
"""
from __future__ import annotations

import os
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Sequence

import xlwings as xw

from com_common import (audit, com_retry, copy_to_work, timestamped,
                        values_equal, work_dir)

Matrix = list[list[Any]]


# ---------- Mode A: isolated instance ----------

@contextmanager
def isolated_session(visible: bool = True) -> Iterator[xw.App]:
    """Separate Excel instance. Everything opened in it is closed WITHOUT saving on exit."""
    app = xw.App(visible=visible, add_book=False)
    pid = app.pid
    audit("excel_isolated_start", pid=pid)
    try:
        yield app
    finally:
        try:
            for book in list(app.books):
                book.close()          # xlwings close() does not save
            app.quit()
        except Exception:
            try:
                app.kill()
            except Exception:
                pass
        audit("excel_isolated_end", pid=pid)


def new_workbook(app: xw.App) -> xw.Book:
    wb = app.books.add()
    audit("excel_new_workbook", pid=app.pid, name=wb.name)
    return wb


def open_copy(app: xw.App, path: str | os.PathLike, read_only: bool = False) -> xw.Book:
    """Open a COPY of an existing file inside the isolated instance. The original is untouched."""
    copy = copy_to_work(path)
    wb = app.books.open(str(copy), read_only=read_only, update_links=False)
    audit("excel_open_copy", original=str(path), copy=str(copy))
    return wb


def save_as_new(wb: xw.Book, path: str | os.PathLike) -> Path:
    """Save to a path that must not exist yet. Never overwrites."""
    p = Path(path)
    if p.exists():
        raise FileExistsError(f"Refusing to overwrite existing file: {p}")
    com_retry(wb.save, str(p))
    audit("excel_save_as_new", path=str(p))
    return p


# ---------- Mode B: alongside the user ----------

def list_open_workbooks() -> list[dict]:
    """Every workbook open in every running Excel instance."""
    out = []
    for app in xw.apps:
        for book in app.books:
            out.append({"pid": app.pid, "name": book.name, "fullname": book.fullname,
                        "sheets": [s.name for s in book.sheets]})
    audit("excel_list_open", count=len(out))
    return out


def attach_workbook(name_or_path: str) -> xw.Book:
    """Attach to exactly one open workbook by name or full path. Never 'the active one'."""
    key = name_or_path.lower()
    hits = [b for app in xw.apps for b in app.books
            if b.name.lower() == key or b.fullname.lower() == key]
    if not hits:
        raise LookupError(f"No open workbook named {name_or_path!r}. Open ones: "
                          f"{[w['name'] for w in list_open_workbooks()]}")
    if len(hits) > 1:
        raise LookupError(f"{len(hits)} open workbooks match {name_or_path!r}; use the full path.")
    audit("excel_attach", name=hits[0].name, fullname=hits[0].fullname)
    return hits[0]


def backup_open(wb: xw.Book) -> Path:
    """Timestamped copy INCLUDING unsaved changes (SaveCopyAs leaves the open file untouched).

    COM edits are not in Excel's undo stack, so this copy is the undo.
    """
    name = wb.name if os.path.splitext(wb.name)[1] else wb.name + ".xlsx"
    dst = timestamped(name)
    com_retry(wb.api.SaveCopyAs, str(dst))
    audit("excel_backup_open", book=wb.fullname, backup=str(dst))
    return dst


# ---------- reading / writing (both modes) ----------

def _as_matrix(v: Any) -> Matrix:
    if not isinstance(v, list):
        return [[v]]
    if v and not isinstance(v[0], list):
        return [v]
    return v


def read_range(sheet: xw.Sheet, address: str, formulas: bool = False) -> Matrix:
    rng = sheet.range(address)
    raw = com_retry(lambda: rng.formula if formulas else rng.options(ndim=2).value)
    if formulas:
        raw = [list(r) for r in raw] if isinstance(raw, tuple) else [[raw]]
    return _as_matrix(raw)


def write_range_verified(sheet: xw.Sheet, top_left: str, values: Sequence[Sequence[Any]],
                         formulas: bool = False, overwrite: bool = False) -> dict:
    """Write a 2-D block in one call, then read it back and assert.

    - Refuses to overwrite non-empty cells unless overwrite=True.
    - formulas=True writes via .formula and verifies the formula text; call recalc()
      and read_range() afterwards for computed values.
    """
    data = [list(r) for r in values]
    rows, cols = len(data), max(len(r) for r in data)
    data = [r + [None] * (cols - len(r)) for r in data]
    target = sheet.range(top_left).resize(rows, cols)
    addr = target.address

    if not overwrite:
        existing = read_range(sheet, addr)
        occupied = [(i, j) for i, r in enumerate(existing) for j, v in enumerate(r)
                    if v not in (None, "")]
        if occupied:
            raise PermissionError(f"{sheet.name}!{addr} has {len(occupied)} non-empty cell(s); "
                                  "pass overwrite=True only if the user agreed.")

    if formulas:
        com_retry(lambda: setattr(target, "formula", data))
    else:
        com_retry(lambda: setattr(target, "value", data))

    back = read_range(sheet, addr, formulas=formulas)
    mism = [(i, j, data[i][j], back[i][j]) for i in range(rows) for j in range(cols)
            if not values_equal(data[i][j], back[i][j])]
    result = {"sheet": sheet.name, "address": addr, "cells": rows * cols,
              "verified": not mism, "mismatches": mism[:20]}
    audit("excel_write", book=sheet.book.name, **{k: v for k, v in result.items()
                                                  if k != "mismatches"},
          mismatch_count=len(mism))
    if mism:
        raise AssertionError(f"Read-back mismatch in {sheet.name}!{addr}: {mism[:5]}")
    return result


def recalc(app_or_book) -> None:
    app = app_or_book.app if isinstance(app_or_book, xw.Book) else app_or_book
    com_retry(app.calculate)
