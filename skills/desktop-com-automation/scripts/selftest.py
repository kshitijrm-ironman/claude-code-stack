"""Run once per machine: python selftest.py  (add --word to include Word).

Isolated only: touches no open workbook/document and saves nothing.
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import safe_excel as sx  # noqa: E402
from com_common import work_dir  # noqa: E402


def excel_test() -> None:
    t = time.perf_counter()
    with sx.isolated_session(visible=True) as app:
        wb = sx.new_workbook(app)
        sh = wb.sheets[0]
        sx.write_range_verified(sh, "A1", [[12, 7]])
        sx.write_range_verified(sh, "C1", [["=A1*B1"]], formulas=True)
        sx.recalc(app)
        c1 = sx.read_range(sh, "C1")[0][0]
        assert c1 == 84, f"C1 = {c1!r}, expected 84"
        try:
            sx.write_range_verified(sh, "A1", [[99]])
            raise AssertionError("overwrite guard did not trigger")
        except PermissionError:
            pass
        time.sleep(2)
    print(f"Excel: PASS  (C1=84, overwrite guard works, {time.perf_counter() - t:.1f}s)")


def word_test() -> None:
    import safe_word as sw
    with sw.isolated_word(visible=True) as word:
        doc = word.Documents.Add()
        sw.append_paragraph_verified(doc, "Rate: OLD")
        n = sw.replace_verified(doc, "OLD", "NEW", expected_count=1)
        assert n == 1 and "Rate: NEW" in sw.read_text(doc)
    print("Word:  PASS  (append + replace verified)")


if __name__ == "__main__":
    excel_test()
    if "--word" in sys.argv:
        word_test()
    print(f"Audit log: {work_dir() / 'audit.jsonl'}")
