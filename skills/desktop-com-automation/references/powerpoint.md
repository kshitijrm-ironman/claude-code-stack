# PowerPoint patterns

PowerPoint is single-instance: DispatchEx still returns the running app. So:
- Mode A = open a COPY of the file (com_common.copy_to_work) or a new presentation, and close
  only presentations you opened. Never call `Quit()` if the user had PowerPoint open before
  (check `app.Presentations.Count` first and record which presentations existed).
- Mode B = attach via `com_common.attach_running("PowerPoint.Application")`, pick the
  presentation by exact `.Name`, back up with `pres.SaveCopyAs(str(com_common.timestamped(pres.Name)))`.

```python
import sys; sys.path.insert(0, r"<skill_dir>\scripts")
from com_common import attach_running, copy_to_work, com_retry, timestamped
app = attach_running("PowerPoint.Application")
pres = [p for p in app.Presentations if p.Name == "Site progress.pptx"][0]
pres.SaveCopyAs(str(timestamped(pres.Name)))
for slide in pres.Slides:
    for shp in slide.Shapes:
        if shp.HasTextFrame and shp.TextFrame.HasText:
            print(slide.SlideIndex, shp.Name, shp.TextFrame.TextRange.Text)
```
- Edit text: `shp.TextFrame.TextRange.Replace("Old", "New")`, then read `.Text` back to verify.
- Export: `pres.SaveAs(r"...\out.pdf", 32)` (32 = ppSaveAsPDF) - path must be new.
