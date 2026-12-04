---
name: desktop-com-automation
description: Automate Excel, Word, PowerPoint, Outlook and AutoCAD on Windows through COM (xlwings / pywin32) - new files in an isolated instance, or already-open files alongside the user, with backups, read-back verification and audit logging. Use for any task that reads or changes an Office or AutoCAD document on this Windows machine.
---

# Desktop COM automation (Windows)

Drive desktop apps through their own programming interface (COM), not their screen.
COM writes go into the application's data model, so they can be read back and proven.
UI automation (agent-desktop, clicks, keystrokes) is a last resort: in testing it
reported `delivered_verified` on Excel cells that stayed empty.

Decision order for any app:
1. Has a COM / scripting interface (Excel, Word, PowerPoint, Outlook, AutoCAD full) -> this skill.
2. Only a file format matters, app not needed (xlsx batch, DXF) -> openpyxl / ezdxf on a COPY.
3. No interface, read only -> agent-desktop headless snapshot.
4. No interface, must write -> stop and ask the user; never use `--headed` unasked.

## Two working modes - decide which before touching anything

**Mode A - Isolated (new work, or a file the user has NOT got open)**
- Start a separate instance: `safe_excel.isolated_session()` / `com_common.new_instance("Word.Application")`.
  Never `win32com.client.Dispatch(...)` for this: Dispatch silently attaches to the
  user's running instance. Use DispatchEx / xw.App.
- Existing files: open a COPY (`open_copy`), never the original.
- Saving: only `save_as_new` to a path that does not exist yet.
- Cleanup in `finally:` - close without saving, quit, kill as fallback (the session helpers do this).

**Mode B - Alongside (a file the user has open right now)**
1. List what is open (`list_open_workbooks()` / `list_open_documents()`), show the user, and
   attach by exact name. Never act on "the active workbook/document" implicitly: the user
   may click into another file mid-task.
2. Before the FIRST write: `backup_open(...)` - a timestamped copy including unsaved changes.
   COM edits do not enter Excel's undo stack; Ctrl+Z will not reverse them. The backup is the undo.
3. State the exact target (book, sheet, range) and wait for a yes before writing.
4. Write in whole ranges with `write_range_verified` - it refuses to overwrite non-empty
   cells unless `overwrite=True` was agreed with the user, and asserts the read-back.
5. Never save, close, or quit the user's file or app. The user saves. If asked to save,
   save only that workbook, and say so.
6. If the user is mid-edit in a cell, Excel rejects COM calls ("Call was rejected by callee").
   `com_retry` waits and retries; if it still fails, ask the user to press Enter/Esc in Excel.
   Do not loop indefinitely.

## Elevation must match (Mode B and any attach)
COM cannot cross elevation levels. If Claude Code / the terminal runs as Administrator,
`attach_running` cannot see Excel, Word or AutoCAD that the user started normally - it
fails as if the app were not running. Check first:
`python -c "import ctypes; print(ctypes.windll.shell32.IsUserAnAdmin())"` -> must print 0.
If it prints 1, tell the user to restart Claude Code from a normal (non-admin) terminal.
Do not work around it with scheduled tasks or by asking the user to elevate their app.
(Mode A is unaffected: an isolated instance runs at the script's own level.)

## Hard rules (all apps)
- Show the script before running it. Run Python with the interpreter that has xlwings/pywin32
  (check `python -c "import xlwings, win32com"`; Anaconda usually has both).
- Never read or write the clipboard as a data path; pass data directly.
- Read and write 2-D ranges in one call; per-cell loops are slow (cross-process) and
  leave half-written states if interrupted.
- Every write is followed by a read-back assertion. Report mismatches; never "fix" by retrying
  blindly.
- Formulas: write with `formulas=True`, then `recalc`, then read the computed value.
- Numbers come back as floats (7 -> 7.0); dates as datetime. Compare with tolerance
  (the helpers do).
- Outlook: read and create DRAFTS only (`.Save()`). Never `.Send()` unless the user, in chat,
  approves that specific message (recipient, subject) - see references/outlook.md.
- AutoCAD: COM exists only in full AutoCAD, not LT. Never update Autodesk software.
  See references/autocad.md.
- Every action is appended to the audit log (`%LOCALAPPDATA%\desktop-com-automation\audit.jsonl`);
  backups go to `...\backups\`. Tell the user the backup path after creating one.

## Helpers (scripts/)
Add the scripts folder to `sys.path`, then import:

```python
import sys; sys.path.insert(0, r"<skill_dir>\scripts")
import safe_excel as sx
```

| Module | Main functions |
|---|---|
| `com_common.py` | `com_retry`, `new_instance`, `attach_running`, `backup_file`, `audit`, `work_dir` |
| `safe_excel.py` | `isolated_session`, `open_copy`, `list_open_workbooks`, `attach_workbook`, `backup_open`, `read_range`, `write_range_verified`, `recalc`, `save_as_new` |
| `safe_word.py` | `isolated_word`, `list_open_documents`, `attach_document`, `backup_document`, `read_text`, `replace_verified`, `append_paragraph_verified` |
| `selftest.py` | Runs the isolated Excel 12x7=84 test and a Word round-trip. Run it once per machine before real work. |

App-specific patterns: references/excel.md, references/word.md, references/powerpoint.md,
references/outlook.md, references/autocad.md, references/other-apps.md.

## Reporting
End every task with: what was read/changed (book, sheet, range), read-back result,
backup path (Mode B), files created, and anything left for the user to do (e.g. "save Book X").
