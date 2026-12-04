# AutoCAD

- COM exists in full AutoCAD only. Verified on AutoCAD 2020 (23.1, MSI, 2026-12-04):
  attach, layer, lines, read-back all pass - when the script runs NON-elevated (see SKILL.md).
- AutoCAD LT has no COM. Two routes instead: (1) AutoLISP - LT 2024+ runs .lsp routines;
  write the .lsp, the user loads it with APPLOAD; (2) DXF + ezdxf on a saved copy, no
  AutoCAD needed - best for quantity extraction and batch work.
- If the generic ProgID fails, try the versioned one: AutoCAD 2020 = `AutoCAD.Application.23.1`.
- Never install, update or repair Autodesk software as part of a task.
- ProgID: `AutoCAD.Application` (attaches to the newest running version).

## Read (safe)
```python
import sys; sys.path.insert(0, r"<skill_dir>\scripts")
from com_common import attach_running, com_retry
acad = attach_running("AutoCAD.Application")
doc = [d for d in acad.Documents if d.Name == "GF Plan.dwg"][0]
ms = doc.ModelSpace
for i in range(ms.Count):
    ent = ms.Item(i)
    if ent.ObjectName == "AcDbText":
        print(ent.Layer, ent.TextString)
```
AutoCAD rejects COM calls while a command is active: com_retry handles short waits; if it
persists, ask the user to press Esc in AutoCAD.

## Write (Mode B rules apply)
1. Back up first: `doc.SaveAs` would change the open file's path, so instead copy the saved DWG
   on disk with `com_common.backup_file(doc.FullName)` - and if `doc.Saved` is False, tell the
   user the backup lacks unsaved work and ask them to save first.
2. Put all automated geometry on a dedicated layer (e.g. `AI-DRAFT`) so it can be reviewed,
   frozen or deleted as one set: `doc.Layers.Add("AI-DRAFT")`.
3. Coordinates go in as a VARIANT double array:
   ```python
   import win32com.client, pythoncom
   def pt(x, y, z=0.0):
       return win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, (x, y, z))
   line = ms.AddLine(pt(0, 0), pt(5000, 0)); line.Layer = "AI-DRAFT"
   ```
4. Verify by reading back (`line.StartPoint`, `line.Length`).
5. Never `doc.Save()` / `doc.Close()` - the user saves.

## Batch over many DWGs
Open copies, never originals: `acad.Documents.Open(str(copy_to_work(path)), True)` (True = read-only).
For pure data extraction from many files, DXF + ezdxf is faster and needs no AutoCAD.
