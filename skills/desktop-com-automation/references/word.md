# Word patterns

```python
import sys; sys.path.insert(0, r"<skill_dir>\scripts")
import safe_word as sw
```

## Mode A - generate a new document
```python
with sw.isolated_word(visible=False) as word:
    doc = word.Documents.Add()
    sw.append_paragraph_verified(doc, "Subject: Running bill no. 7")
    doc.SaveAs2(r"<new path that does not exist>.docx", FileFormat=16)
```
Check the target path does not exist before SaveAs2.
Templates: `word.Documents.Add(Template=r"...\Letterhead.dotx")` - the .dotx is never modified.

## Mode B - edit an open document alongside the user
```python
print(sw.list_open_documents())
doc = sw.attach_document("Development Agreement CTS 545.docx")
print("Backup:", sw.backup_document(doc))
sw.replace_verified(doc, "1,250 sq.m.", "1,275 sq.m.", expected_count=3)
```
- `expected_count` protects against replacing more than intended: state the count to the user first.
- Prefer Track Changes for legal documents: `doc.TrackRevisions = True` before edits, so the user
  reviews and accepts each change in Word.
- Never save or close the user's document.

## Useful objects
- Paragraphs: `doc.Paragraphs(i).Range.Text`
- Tables: `doc.Tables(1).Cell(row, col).Range.Text` (strip trailing `\r\x07`)
- Bookmarks / content controls are the safest anchors for repeated fills:
  `doc.Bookmarks("PartyName").Range.Text = "..."`
- Export PDF: `doc.ExportAsFixedFormat(r"...\out.pdf", 17)`  (17 = wdExportFormatPDF)
