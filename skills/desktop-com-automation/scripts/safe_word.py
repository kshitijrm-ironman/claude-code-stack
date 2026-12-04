"""Guard-railed Word automation via pywin32 COM.

Mode A: with isolated_word() as word: doc = word.Documents.Add() ...
Mode B: doc = attach_document("Agreement.docx"); backup_document(doc); replace_verified(doc, ...)
"""
from __future__ import annotations

import os
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from com_common import (attach_running, audit, com_retry, new_instance,
                        timestamped)

WD_DO_NOT_SAVE = 0
WD_FIND_STOP = 0
WD_REPLACE_ALL = 2


@contextmanager
def isolated_word(visible: bool = True) -> Iterator[object]:
    """Separate Word instance; all its documents close WITHOUT saving on exit."""
    word = new_instance("Word.Application")
    word.Visible = visible
    word.DisplayAlerts = 0
    try:
        yield word
    finally:
        try:
            for i in range(word.Documents.Count, 0, -1):
                word.Documents(i).Close(WD_DO_NOT_SAVE)
            word.Quit(WD_DO_NOT_SAVE)
        except Exception:
            pass
        audit("word_isolated_end")


def list_open_documents() -> list[dict]:
    try:
        word = attach_running("Word.Application")
    except RuntimeError:
        return []
    docs = [{"name": d.Name, "fullname": d.FullName, "saved": bool(d.Saved)}
            for d in word.Documents]
    audit("word_list_open", count=len(docs))
    return docs


def attach_document(name_or_path: str):
    word = attach_running("Word.Application")
    key = name_or_path.lower()
    hits = [d for d in word.Documents if d.Name.lower() == key or d.FullName.lower() == key]
    if len(hits) != 1:
        raise LookupError(f"{len(hits)} open documents match {name_or_path!r}: "
                          f"{[d['name'] for d in list_open_documents()]}")
    audit("word_attach", fullname=hits[0].FullName)
    return hits[0]


def backup_document(doc) -> Path:
    """Copy current content (including unsaved edits) into a new file in backups/.

    Word has no SaveCopyAs; this builds a new document from the full formatted range
    in a hidden separate instance, saves it, and closes it. The user's document is untouched.
    """
    name = doc.Name if os.path.splitext(doc.Name)[1] else doc.Name + ".docx"
    dst = timestamped(name)
    helper = new_instance("Word.Application")
    try:
        helper.Visible = False
        tmp = helper.Documents.Add()
        tmp.Range().FormattedText = com_retry(lambda: doc.Content.FormattedText)
        tmp.SaveAs2(str(dst), FileFormat=16)  # wdFormatDocumentDefault
        tmp.Close(WD_DO_NOT_SAVE)
    finally:
        helper.Quit(WD_DO_NOT_SAVE)
    audit("word_backup", doc=doc.FullName, backup=str(dst))
    return dst


def read_text(doc) -> str:
    return com_retry(lambda: doc.Content.Text)


def replace_verified(doc, find: str, replace: str, expected_count: int | None = None) -> int:
    """Replace all occurrences, then verify none of `find` remain (when replace doesn't contain it)."""
    before = read_text(doc).count(find)
    if expected_count is not None and before != expected_count:
        raise AssertionError(f"Expected {expected_count} occurrence(s) of {find!r}, found {before}.")
    rng = doc.Content
    com_retry(lambda: rng.Find.Execute(find, True, False, False, False, False, True,
                                       WD_FIND_STOP, False, replace, WD_REPLACE_ALL))
    after_text = read_text(doc)
    if find not in replace and find in after_text:
        raise AssertionError(f"{find!r} still present after replace.")
    audit("word_replace", doc=doc.Name, find=find, replace=replace, count=before)
    return before


def append_paragraph_verified(doc, text: str) -> None:
    com_retry(lambda: doc.Content.InsertParagraphAfter())
    com_retry(lambda: doc.Content.InsertAfter(text))
    if not read_text(doc).rstrip("\r\n").endswith(text.rstrip("\r\n")):
        raise AssertionError("Appended text not found at end of document.")
    audit("word_append", doc=doc.Name, chars=len(text))
