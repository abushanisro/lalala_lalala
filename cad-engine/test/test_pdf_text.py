from __future__ import annotations

import math

import pytest

pdfium = pytest.importorskip("pypdfium2")

from shared.pdf_text import text_blocks  # noqa: E402


def _esc(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


_HELVETICA = {"M": 0.833, "E": 0.667, "T": 0.611, "R": 0.722, "I": 0.278, "C": 0.722}


def _show(x: float, y: float, size: float, text: str, angle: float = 0.0, one_by_one: bool = False) -> str:
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    if not one_by_one:
        return f"BT /F1 {size} Tf {c:.6f} {s:.6f} {-s:.6f} {c:.6f} {x} {y} Tm ({_esc(text)}) Tj ET\n"
    out, at = "", 0.0
    for ch in text:
        out += f"BT /F1 {size} Tf {c:.6f} {s:.6f} {-s:.6f} {c:.6f} {x + at * c:.3f} {y + at * s:.3f} Tm ({_esc(ch)}) Tj ET\n"
        at += _HELVETICA.get(ch, 0.6) * size
    return out


def _pdf(content: str, width: float = 600, height: float = 400, rotate: int = 0, free_text: str | None = None) -> bytes:
    font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        None,
        font,
        f"<< /Length {len(content.encode('latin-1'))} >>\nstream\n{content}endstream",
    ]
    annots = ""
    if free_text is not None:
        ap = f"BT /F1 10 Tf 2 4 Td ({_esc(free_text)}) Tj ET\n"
        objects.append(f"<< /Type /XObject /Subtype /Form /BBox [0 0 200 20] /Resources << /Font << /F1 4 0 R >> >> "
                       f"/Length {len(ap)} >>\nstream\n{ap}endstream")
        objects.append(f"<< /Type /Annot /Subtype /FreeText /Rect [100 300 300 320] /Contents ({_esc(free_text)}) "
                       f"/DA (/Helv 10 Tf 0 g) /AP << /N 6 0 R >> >>")
        annots = " /Annots [7 0 R]"
    objects[2] = (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Rotate {rotate} "
                  f"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R{annots} >>")
    out, offsets = b"%PDF-1.7\n", []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{body}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def _ink(pdf: bytes) -> tuple[float, float, float, float]:
    import numpy as np

    doc = pdfium.PdfDocument(pdf)
    page = doc[0]
    image = page.render(scale=1, may_draw_forms=True).to_numpy()
    dark = np.argwhere(image[:, :, :3].min(axis=2) < 128)
    (r0, c0), (r1, c1) = dark.min(axis=0), dark.max(axis=0)
    return float(c0), float(r0), float(c1 + 1), float(r1 + 1)


def _texts(pdf: bytes) -> list[str]:
    return [b.text for b in text_blocks(pdf)]


def test_a_title_block_cell_is_one_block_with_its_label_on_the_first_line():
    pdf = _pdf(_show(400, 60, 8, "MATERIAL") + _show(400, 50, 8, "AL 6061-T6"))
    assert _texts(pdf) == ["MATERIAL\nAL 6061-T6"]


def test_letters_placed_one_by_one_read_as_one_line():
    pdf = _pdf(_show(50, 300, 10, "METRIC", one_by_one=True))
    assert _texts(pdf) == ["METRIC"]


def test_a_decimal_point_does_not_split_a_number():
    pdf = _pdf(_show(50, 300, 10, "5.60") + _show(300, 200, 10, "122.5 0.2"))
    assert sorted(_texts(pdf)) == ["122.5 0.2", "5.60"]


def test_cells_on_one_row_drawn_one_after_the_other_are_one_block():
    pdf = _pdf(_show(400, 60, 8, "NAME") + _show(455, 60, 8, "DATE"))
    assert _texts(pdf) == ["NAME\nDATE"]


def test_a_cell_drawn_later_never_joins_an_earlier_block():
    pdf = _pdf(_show(400, 60, 8, "SIZE") + _show(100, 300, 8, "NOTE") + _show(425, 60, 8, "Material"))
    assert _texts(pdf) == ["SIZE", "NOTE", "Material"]


def test_texts_far_apart_are_separate_blocks():
    pdf = _pdf(_show(50, 300, 10, "DO NOT SCALE") + _show(400, 50, 10, "REV"))
    assert _texts(pdf) == ["DO NOT SCALE", "REV"]


def test_a_dimension_turned_90_degrees_is_one_line():
    pdf = _pdf(_show(300, 100, 10, "45.00", angle=90))
    assert _texts(pdf) == ["45.00"]


@pytest.mark.parametrize("rotate", [0, 90, 180, 270])
def test_positions_are_on_the_page_as_it_is_shown(rotate):
    pdf = _pdf(_show(120, 80, 12, "HOLE"), rotate=rotate)
    [block] = text_blocks(pdf)
    x0, y0, x1, y1 = _ink(pdf)
    assert block.x0 - 1 <= x0 and x1 <= block.x1 + 1 and block.y0 - 1 <= y0 and y1 <= block.y1 + 1
    assert abs((block.x0 + block.x1) / 2 - (x0 + x1) / 2) < 6 and abs((block.y0 + block.y1) / 2 - (y0 + y1) / 2) < 6


def test_text_of_a_free_text_note_is_read():
    pdf = _pdf(_show(50, 50, 10, "TITLE"), free_text="MATERIAL SS304")
    assert "MATERIAL SS304" in _texts(pdf)


def test_only_the_first_pages_are_read():
    pdf = _pdf(_show(50, 50, 10, "ONE"))
    assert len(text_blocks(pdf, max_pages=1)) == 1


def test_a_file_that_is_not_a_pdf_raises():
    with pytest.raises(Exception):
        text_blocks(b"not a pdf at all")


def test_the_analyzer_reads_material_and_revision_from_the_title_block():
    import base64

    from shared.drawing_analyzer import AnalyzeDrawingRequest, analyze_drawing

    pdf = _pdf(_show(400, 60, 8, "MATERIAL") + _show(400, 50, 8, "AL 6061-T6")
               + _show(520, 60, 8, "REV") + _show(520, 50, 8, "C"))
    result = analyze_drawing(AnalyzeDrawingRequest(imageBase64=base64.b64encode(pdf).decode(), mediaType="application/pdf"))
    assert "6061" in result["material"]
    assert result["drawing_revision"] == "C"
