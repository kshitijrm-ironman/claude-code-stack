# Excel patterns

## Mode A - new workbook, result saved as a new file
```python
import sys; sys.path.insert(0, r"<skill_dir>\scripts")
import safe_excel as sx
with sx.isolated_session() as app:
    wb = sx.new_workbook(app)
    sh = wb.sheets[0]
    sx.write_range_verified(sh, "A1", [["Item", "Qty", "Rate", "Amount"],
                                       ["TMT 12mm", 2.5, 61000, None]])
    sx.write_range_verified(sh, "D2", [["=B2*C2"]], formulas=True, overwrite=True)
    sx.recalc(app)
    print(sx.read_range(sh, "A1:D2"))
    sx.save_as_new(wb, r"<folder the user named>\Steel summary.xlsx")
```

## Mode A - analyse an existing file without touching it
```python
with sx.isolated_session(visible=False) as app:
    wb = sx.open_copy(app, r"D:\...\Steel register.xlsx", read_only=True)
    sh = wb.sheets["Invoices"]
    data = sx.read_range(sh, sh.used_range.address)
```
For large reads use `sheet.range("A1").expand().options(pd.DataFrame, header=1, index=False).value`
(needs pandas) - one call, then work in pandas, not cell by cell.

## Mode B - working alongside the user on an open workbook
```python
print(sx.list_open_workbooks())                 # show the user, confirm which one
wb = sx.attach_workbook("Steel register.xlsx")  # exact name
print("Backup:", sx.backup_open(wb))            # before the first write
sh = wb.sheets["Payments"]
sx.write_range_verified(sh, "H2", [[x] for x in amounts])   # refuses non-empty cells
# Do NOT save. Tell the user: "Written to Payments!H2:H40; save when you are happy."
```
- Last used row: `sh.range("A" + str(sh.cells.last_cell.row)).end("up").row`
- Never use `xw.books.active` / `xw.sheets.active`; the user may switch files.
- Turning off screen updating speeds big writes but freezes the user's view; only in Mode A.
- Tables (ListObjects): `sh.api.ListObjects("Table1").DataBodyRange` to find the live range.

## Gotchas
- Dates read back as `datetime`; write `datetime`/`date`, not strings, unless text is wanted.
- Leading zeros (GSTIN, PAN-like codes, pin codes): write as text with `"'" + value` or set
  `number_format = "@"` first, else Excel strips zeros.
- Merged cells: writes land in the top-left cell only.
- Protected sheets raise a COM error; ask the user, never unprotect with a guessed password.
- External links: open copies with `update_links=False` (open_copy does).
- Macros: `wb.macro("Module1.Name")()` runs VBA - only with the user's explicit OK.
