"""drawing3d/document.py: every page of a PDF drawing classed, with the counts the class was decided from.

Every file here is written by hand, page by page, so each case states exactly what a page holds: drawn lines, text,
pictures of a stated pixel size placed into a stated box. A picture of 60 x 40 pixels drawn into 120 x 80 points is half
a pixel per point: 1.417 pixels per millimetre of paper (72 points are 25.4 mm).
"""
from __future__ import annotations

import base64
import hashlib
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from drawing3d import document  # noqa: E402
from drawing3d.document import CLASSES, DOC_VERSION, classify, class_of, sheet_of  # noqa: E402
from drawing3d.sheet import MM_PER_POINT, read_sheet  # noqa: E402
from test_drawing3d_sheet import H, W, _document, _plate, _stroke, _text  # noqa: E402

FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"


def _picture(x, y, width, height, px=(60, 40), turn=False):
    """A grey picture of `px` pixels drawn into the box whose top left corner is (x, y) on the shown page."""
    data = "\x80" * (px[0] * px[1])
    head = f"BI /W {px[0]} /H {px[1]} /CS /G /BPC 8 ID {data} EI Q\n"
    if turn:  # a quarter turn: the picture's width runs up the page
        return f"q 0 {height} {-width} 0 {x + width} {H - y - height} cm " + head
    return f"q {width} 0 0 {height} {x} {H - y - height} cm " + head


def _pages(*contents):
    """A PDF with one page per content stream, each W x H points."""
    count = len(contents)
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(count))
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", f"<< /Type /Pages /Kids [{kids}] /Count {count} >>", FONT]
    for i, content in enumerate(contents):
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {W} {H}] /Resources << /Font << /F1 3 0 R >> >> "
                       f"/Contents {5 + 2 * i} 0 R >>")
        objects.append(f"<< /Length {len(content.encode('latin-1'))} >>\nstream\n{content}endstream")
    return _document(objects)


def _one(content):
    answer = classify(_pages(content))
    assert answer["pageCount"] == answer["classed"] == 1
    return answer["pages"][0]


TITLE = _text(570, 530, "SCALE 1:1") + _text(570, 562, "PART 100")
BIG = _picture(100, 100, 400, 300, px=(80, 60))  # 400 x 300 of 842 x 595 points: 24 % of the page, a fifth of a pixel per point
LOGO = _picture(700, 510, 60, 40)             # 0.5 % of the page


# ── the class from the counts ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("strokes, text_lines, pictures, expected", [
    (10, 5, 0, "vector"), (10, 5, 2, "mixed"), (10, 0, 1, "mixed"), (10, 0, 0, "outlined"),
    (0, 5, 3, "bitmap"), (0, 0, 1, "bitmap"), (0, 5, 0, "text_only"), (0, 0, 0, "blank"),
])
def test_the_class_follows_from_strokes_text_and_pictures(strokes, text_lines, pictures, expected):
    assert class_of(strokes, text_lines, pictures) == expected and expected in CLASSES


# ── pages written by hand ───────────────────────────────────────────────────────────────────────────────────────────────

def test_a_cad_page_is_vector_and_the_sheet_reader_reads_it():
    page = _one(_plate())
    assert page["class"] == "vector" and page["readable"] is True and page["page"] == 1
    assert page["why"]["strokes"] > 10 and page["why"]["textLines"] >= 5
    assert page["why"]["pictures"] == 0 and page["why"]["pictureShare"] == 0 and page["why"]["pxPerMm"] is None
    assert (page["widthMm"], page["heightMm"]) == (pytest.approx(W * MM_PER_POINT, abs=0.01), pytest.approx(H * MM_PER_POINT, abs=0.01))
    assert read_sheet(_pages(_plate()))["status"] == "ok"


def test_a_page_of_pictures_with_real_title_text_is_bitmap_and_says_its_pixels_per_millimetre():
    page = _one(TITLE + BIG)
    assert page["class"] == "bitmap" and page["readable"] is False
    assert page["why"] == {"strokes": 0, "chords": 0, "textLines": 2, "pictures": 1,
                           "pictureShare": pytest.approx(400 * 300 / (W * H), abs=1e-4),
                           "pxPerMm": pytest.approx(0.2 / MM_PER_POINT, abs=1e-3)}
    (picture,) = page["pictures"]
    assert picture["box"] == pytest.approx([100, 100, 500, 400], abs=0.01) and (picture["widthPx"], picture["heightPx"]) == (80, 60)
    sheet = read_sheet(_pages(TITLE + BIG))
    assert sheet["status"] == "not_vector" and "no drawn lines" in sheet["reason"]


def test_a_scan_with_no_text_is_bitmap_too():
    page = _one(BIG)
    assert page["class"] == "bitmap" and page["why"]["textLines"] == 0 and page["readable"] is False
    assert read_sheet(_pages(BIG))["status"] == "not_vector"


def test_a_view_beside_a_picture_is_mixed_and_still_read():
    page = _one(_plate() + _picture(400, 300, 240, 160))
    assert page["class"] == "mixed" and page["readable"] is True
    assert page["why"]["pictures"] == 1 and page["why"]["pictureShare"] == pytest.approx(240 * 160 / (W * H), abs=1e-4)
    assert read_sheet(_pages(_plate() + _picture(400, 300, 240, 160)))["status"] == "ok"


def test_a_logo_does_not_make_a_cad_page_mixed():
    page = _one(_plate() + LOGO)
    assert page["class"] == "vector" and page["why"]["pictures"] == 0 and page["pictures"] == []


def test_lines_with_no_text_are_outlined_and_the_sheet_reader_refuses_them():
    lines = _stroke([(100, 200), (244, 200)], 1.4) + _stroke([(100, 272), (244, 272)], 1.4)
    page = _one(lines)
    assert page["class"] == "outlined" and page["readable"] is False and page["why"]["strokes"] == 2
    sheet = read_sheet(_pages(lines))
    assert sheet["status"] == "not_vector" and "no text" in sheet["reason"]


def test_a_page_of_notes_is_text_only_and_an_empty_page_is_blank():
    assert _one(_text(100, 100, "1. ALL DIMENSIONS ARE IN MM") + _text(100, 120, "2. DEBURR ALL EDGES"))["class"] == "text_only"
    blank = _one("")
    assert blank["class"] == "blank" and blank["why"] == {"strokes": 0, "chords": 0, "textLines": 0, "pictures": 0, "pictureShare": 0, "pxPerMm": None}


def test_pixels_per_millimetre_are_the_same_however_the_picture_is_turned_and_the_coarsest_is_the_pages():
    upright = _one(_picture(100, 100, 240, 160, px=(120, 80)))["pictures"][0]
    turned = _one(_picture(100, 100, 160, 240, px=(120, 80), turn=True))["pictures"][0]
    assert upright["pxPerMm"] == turned["pxPerMm"] == pytest.approx(0.5 / MM_PER_POINT, abs=1e-3)
    assert turned["box"] == pytest.approx([100, 100, 260, 340], abs=0.01)
    fine = _picture(100, 100, 240, 160, px=(480, 320))                   # two pixels per point
    page = _one(fine + _picture(400, 100, 240, 160, px=(60, 40)))        # a quarter of a pixel per point
    assert sorted(p["pxPerMm"] for p in page["pictures"]) == pytest.approx([0.25 / MM_PER_POINT, 2 / MM_PER_POINT], abs=1e-3)
    assert page["why"]["pxPerMm"] == pytest.approx(0.25 / MM_PER_POINT, abs=1e-3)


def test_pictures_that_overlap_never_cover_more_than_the_page():
    page = _one(_picture(0, 0, W, H) + _picture(0, 0, W, H))
    assert page["why"]["pictures"] == 2 and page["why"]["pictureShare"] == 1.0


def test_a_picture_half_off_the_page_counts_for_what_is_on_it():
    page = _one(_picture(W - 100, 100, 200, 200))
    assert page["pictures"][0]["share"] == pytest.approx(100 * 200 / (W * H), abs=1e-4)


def test_a_page_with_more_strokes_than_a_part_drawing_holds_is_vector_but_not_readable(monkeypatch):
    monkeypatch.setattr(document, "MAX_CHORDS", 3)
    page = _one(_plate())
    assert page["class"] == "vector" and page["readable"] is False and page["why"]["chords"] > 3


# ── the document ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _set():
    return _pages(
        _plate() + _text(700, 562, "SHEET 1 OF 4"),
        TITLE + BIG + _text(700, 562, "SHEET 2 OF 4"),
        _text(100, 100, "NOTES") + _text(700, 562, "SHT 3 OF 4"),
        "",
    )


def test_every_page_of_a_set_is_classed_in_page_order():
    answer = classify(_set())
    assert answer["version"] == DOC_VERSION == "doc_v1" and answer["pageCount"] == answer["classed"] == 4
    assert [p["page"] for p in answer["pages"]] == [1, 2, 3, 4]
    assert [p["class"] for p in answer["pages"]] == ["vector", "bitmap", "text_only", "blank"]
    assert answer["classes"] == {"vector": 1, "bitmap": 1, "text_only": 1, "blank": 1}
    assert [p["readable"] for p in answer["pages"]] == [True, False, False, False]
    assert [p["sheet"] for p in answer["pages"]] == [{"n": 1, "of": 4}, {"n": 2, "of": 4}, {"n": 3, "of": 4}, None]


def test_the_key_is_the_files_sha256_and_the_same_file_gives_the_same_answer():
    pdf = _set()
    first, again = classify(pdf), classify(pdf)
    assert first == again and first["sha256"] == hashlib.sha256(pdf).hexdigest()
    assert classify(_pages(_plate()))["sha256"] != first["sha256"]


def test_a_readable_page_is_one_the_sheet_reader_does_not_refuse_for_its_lines_or_text():
    pdf = _set()
    for page in classify(pdf)["pages"]:
        sheet = read_sheet(pdf, page["page"] - 1)
        assert page["readable"] == (sheet["status"] == "ok"), page["class"]


def test_a_file_longer_than_any_drawing_set_is_classed_up_to_the_limit_and_says_so(monkeypatch):
    monkeypatch.setattr(document, "MAX_PAGES", 2)
    answer = classify(_set())
    assert answer["pageCount"] == 4 and answer["classed"] == 2 and len(answer["pages"]) == 2


def test_what_is_no_pdf_is_refused():
    with pytest.raises(ValueError):
        classify(b"not a pdf")


# ── "SHEET n OF N" ──────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text, expected", [
    ("SHEET 2 OF 10", (2, 10)), ("Sheet 1 of 1", (1, 1)), ("SH 3 OF 4", (3, 4)), ("SHT. 3 OF 4", (3, 4)),
    ("SHEET: 2 OF 3", (2, 3)), ("SHEET 2/3", (2, 3)), ("SCALE 1:2  SHEET 4 OF 4  REV B", (4, 4)),
])
def test_the_sheet_number_is_read_as_printed(text, expected):
    assert sheet_of([text]) == {"n": expected[0], "of": expected[1]}


@pytest.mark.parametrize("texts", [
    ["SHEET METAL 2 OF 3 PARTS"], ["SHEET 5 OF 3"], ["SHEET 0 OF 3"], ["2 OF 3"], ["SHEET 1 OF 3", "SHEET 2 OF 3"], ["SHEET"], [],
])
def test_what_is_not_one_sheet_number_is_none(texts):
    assert sheet_of(texts) is None


def test_a_sheet_number_in_two_cells_one_under_the_other_is_read():
    assert _one(_plate() + _text(700, 562, "SHEET") + _text(730, 562, "2 OF 5"))["sheet"] == {"n": 2, "of": 5}


# ── the route ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_route_returns_the_documents_pages():
    import main
    from fastapi.testclient import TestClient

    auth = {"X-API-Key": main._CAD_API_KEY}
    with TestClient(main.app) as client:
        ok = client.post("/drawing/document", json={"pdfBase64": base64.b64encode(_set()).decode()}, headers=auth)
        assert ok.status_code == 200 and ok.json()["version"] == "doc_v1" and ok.json()["classes"]["bitmap"] == 1
        assert client.post("/drawing/document", json={"pdfBase64": base64.b64encode(b"no pdf").decode()}, headers=auth).status_code == 422
        assert client.post("/drawing/document", json={"pdfBase64": "***"}, headers=auth).status_code == 422
        assert client.post("/drawing/document", json={"pdfBase64": ""}).status_code in (401, 403)
