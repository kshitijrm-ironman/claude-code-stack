# Other applications

## Does the app have COM?
```powershell
Get-ChildItem Registry::HKEY_CLASSES_ROOT | Where-Object { $_.PSChildName -match '\.Application$' } | Select-Object -ExpandProperty PSChildName
```
Lists registered automation ProgIDs (e.g. `Excel.Application`, `AcroExch.App`). Then test:
`python -c "import win32com.client as w; print(w.GetActiveObject('<ProgID>'))"` with the app open.

Known on typical Windows/Office machines:
| App | ProgID | Notes |
|---|---|---|
| Excel / Word / PowerPoint / Outlook (classic) / Access | `Excel.Application` etc. | Full object models |
| AutoCAD (full) | `AutoCAD.Application` | See autocad.md |
| Adobe Acrobat (Pro, not Reader) | `AcroExch.App` | Limited; prefer pypdf / the pdf skill on copies |
| Windows Shell | `Shell.Application` | Folders, zip; prefer Python pathlib |

## Apps with NO interface (Tally, government portals' desktop utilities, most custom software)
1. Look for an import/export route first: Tally has XML/ODBC import-export; many apps accept CSV/Excel.
   Generating a correct import file (Mode A rules) beats driving the UI.
2. Read-only inspection: agent-desktop headless `snapshot` (tested: reliable for reading).
3. Writes through the UI: not by default. Headless writes were shown to report false success.
   Only with the user's explicit OK, in a session with nothing else open, `--headed`, and a
   read-back after every action. Never for banking, GST filing, payments or submissions.

## Web apps
Use Playwright / the browser tools, not COM or agent-desktop.
