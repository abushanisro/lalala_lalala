"""drawing3d/sheet.py: one sheet of a vector PDF drawing as numbered segments, tokens, views, dimensions and leaders.

Every drawing here is written by hand, stroke by stroke, so each case states exactly what the page holds: a plate at
1:1 is 144 x 72 points for 50.8 x 25.4 mm (72 points are 25.4 mm). Positions are given in the sheet's own frame
(origin top left, y down), as the reader returns them.
"""
from __future__ import annotations

import base64
import json
import math

import pytest

pdfium = pytest.importorskip("pypdfium2")

from shared.pdf_text import TextLine  # noqa: E402
from drawing3d.pipeline import reconstruct  # noqa: E402
from drawing3d.sheet import MM_PER_POINT, _pieces, _Stroke, _token, read_sheet  # noqa: E402
from test_pdf_text import _ink, _pdf, _show  # noqa: E402

W, H = 842.0, 595.0
THICK, THIN = 1.4, 0.5
OSLASH = "\xe9"  # the diameter sign in Helvetica's standard encoding


def _stroke(points, width, dash=(), close=False):
    ops = f"{width} w [{' '.join(str(d) for d in dash)}] 0 d {points[0][0]:.3f} {H - points[0][1]:.3f} m "
    ops += " ".join(f"{x:.3f} {H - y:.3f} l" for x, y in points[1:])
    return ops + (" s\n" if close else " S\n")


def _box(x0, y0, x1, y1, width):
    return _stroke([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], width, close=True)


def _circle(cx, cy, r, width):
    """A circle as a CAD program writes it: four Béziers."""
    k, y = 0.5522847498 * r, H - cy
    return (f"{width} w [] 0 d {cx + r} {y} m {cx + r} {y + k} {cx + k} {y + r} {cx} {y + r} c "
            f"{cx - k} {y + r} {cx - r} {y + k} {cx - r} {y} c {cx - r} {y - k} {cx - k} {y - r} {cx} {y - r} c "
            f"{cx + k} {y - r} {cx + r} {y - k} {cx + r} {y} c S\n")


def _head(tip, direction, length=8.0, half=1.4):
    """A filled arrowhead whose tip is at `tip` and which points along `direction`."""
    (tx, ty), (dx, dy) = tip, direction
    bx, by = tx - dx * length, ty - dy * length
    p, q = (bx - dy * half, by + dx * half), (bx + dy * half, by - dx * half)
    return f"{tx:.3f} {H - ty:.3f} m {p[0]:.3f} {H - p[1]:.3f} l {q[0]:.3f} {H - q[1]:.3f} l f\n"


def _text(x, y, text, size=8, angle=0.0):
    return _show(x, H - y, size, text, angle)


def _across(x0, x1, y, text, text_x=None):
    """A horizontal dimension between x0 and x1, drawn at height y, its arrowheads inside pointing out."""
    return (_stroke([(x0, y), (x1, y)], THIN) + _head((x0, y), (-1, 0)) + _head((x1, y), (1, 0))
            + _text((x0 + x1) / 2 - 8 if text_x is None else text_x, y - 3, text))


def _frame():
    """A border with a title block drawn onto its bottom right corner."""
    return (_box(20, 20, 822, 575, THIN) + _stroke([(560, 500), (822, 500)], THIN) + _stroke([(560, 500), (560, 575)], THIN)
            + _stroke([(560, 540), (822, 540)], THIN))


def _plate(scale_text="SCALE 1:1", width_text="50.8"):
    """A 50.8 x 25.4 plate at 1:1 with a 12.7 hole: front view, side view, two dimensions and a leader."""
    tip = (172 + 18 * math.cos(math.radians(45)), 236 - 18 * math.sin(math.radians(45)))
    toward = (-math.cos(math.radians(45)), math.sin(math.radians(45)))
    return (
        _frame() + _text(570, 530, scale_text) + _text(570, 562, "THIRD ANGLE PROJECTION") + _text(720, 530, "6061")
        + _box(100, 200, 244, 272, THICK) + _circle(172, 236, 18, THICK)  # front view
        + _stroke([(100, 220), (244, 220)], THIN, dash=(4, 2))  # a hidden edge
        + _stroke([(90, 236), (254, 236)], THIN, dash=(12, 2, 2, 2))  # the centre line
        + _box(320, 200, 350, 272, THICK)  # side view
        + _stroke([(100, 276), (100, 300)], THIN) + _stroke([(244, 276), (244, 300)], THIN) + _across(100, 244, 295, width_text)
        + _stroke([(96, 200), (66, 200)], THIN) + _stroke([(96, 272), (66, 272)], THIN)
        + _stroke([(70, 200), (70, 272)], THIN) + _head((70, 200), (0, -1)) + _head((70, 272), (0, 1))
        + _text(67, 246, "25.4", angle=90)
        + _stroke([tip, (230, 178)], THIN) + _stroke([(230, 178), (245, 178)], THIN) + _head(tip, toward)
        + _text(248, 181, f"{OSLASH}12.7")
    )


def _read(content, **page):
    return read_sheet(_pdf(content, W, H, **page))


def _of(sheet, key, **where):
    return [row for row in sheet[key] if all(row.get(k) == v for k, v in where.items())]


def _token_named(sheet, text):
    (token,) = [t for t in sheet["tokens"] if t["text"] == text]
    return token


def test_a_plate_is_read_as_two_views_with_their_lines_and_the_frame_apart():
    sheet = _read(_plate())
    assert sheet["status"] == "ok" and sheet["projection"] == "third"
    assert sheet["scale"] == {"text": "1:1", "mmPerPt": round(MM_PER_POINT, 6)}
    assert [[round(v) for v in view["box"]] for view in sheet["views"]] == [[100, 200, 244, 272], [320, 200, 350, 272]]

    (hole,) = _of(sheet, "segments", kind="circle")
    assert hole["style"] == "visible" and hole["view"] == "v1"
    assert (hole["cx"], hole["cy"]) == pytest.approx((172, 236), abs=0.05) and hole["r"] == pytest.approx(18, abs=0.02)
    assert [s["view"] for s in _of(sheet, "segments", style="hidden")] == ["v1"]
    assert [s["view"] for s in _of(sheet, "segments", style="centre")] == ["v1"]
    assert len(_of(sheet, "segments", style="visible", kind="line")) == 8  # two outlines, nothing of the frame

    assert [[round(v) for v in box] for box in sheet["tables"]] == [[560, 500, 822, 575]]
    assert _token_named(sheet, "6061")["inTable"] is True and "inTable" not in _token_named(sheet, "50.8")


def test_the_same_drawing_reads_the_same_every_time_with_its_ids_in_page_order():
    """What the AI answers about a sheet is stored by these ids: the same PDF must give the same ids on every read."""
    pdf = _pdf(_plate(), W, H)
    first = read_sheet(pdf)
    assert json.dumps(first, sort_keys=True) == json.dumps(read_sheet(pdf), sort_keys=True)
    for key, letter in (("segments", "s"), ("tokens", "t"), ("views", "v"), ("dimensions", "d")):
        assert [row["id"] for row in first[key]] == [f"{letter}{n}" for n in range(1, len(first[key]) + 1)]
    in_views = [(int(s["view"][1:]), s.get("y0", s.get("cy", 0) - s.get("r", 0))) for s in first["segments"] if s["view"]]
    assert [view for view, _ in in_views] == sorted(view for view, _ in in_views)  # view by view ...
    assert first["segments"][0]["view"] == "v1" and first["segments"][-1]["view"] is None  # ... and the rest after them
    assert [d["token"] for d in first["dimensions"]] == sorted((d["token"] for d in first["dimensions"]), key=lambda t: int(t[1:]))


def test_a_dimension_is_its_token_and_the_span_between_its_arrowheads():
    sheet = _read(_plate())
    by_token = {d["token"]: d for d in sheet["dimensions"]}
    across, up = by_token[_token_named(sheet, "50.8")["id"]], by_token[_token_named(sheet, "25.4")["id"]]
    assert across["span"] == pytest.approx(144, abs=0.01) and up["span"] == pytest.approx(72, abs=0.01)
    assert (across["x0"], across["x1"], across["y0"]) == pytest.approx((100, 244, 295), abs=0.01)
    assert across["mmPerPt"] == pytest.approx(MM_PER_POINT, rel=1e-6)
    assert [d["agrees"] for d in sheet["dimensions"]] == [True, True] and {d["view"] for d in sheet["dimensions"]} == {"v1"}
    assert sheet["views"][0]["scale"] == {"mmPerPt": round(MM_PER_POINT, 6), "from": "title", "dimensions": 2, "agree": 2}


def test_a_leader_names_the_circle_its_arrowhead_touches():
    sheet = _read(_plate())
    (leader,) = sheet["leaders"]
    (hole,) = _of(sheet, "segments", kind="circle")
    token = _token_named(sheet, "Ø12.7")
    assert token["kind"] == "diameter" and token["value"] == 12.7
    assert leader["token"] == token["id"] and leader["target"] == hole["id"]
    assert leader["mmPerPt"] == pytest.approx(MM_PER_POINT, rel=1e-3) and leader["agrees"] is True


def _control_frame(x, y, value, datums=("A",), cell=20.0):
    """A feature control frame as a CAD program draws it: a row of cells of thin lines, the first holding the
    characteristic's symbol (flatness: a parallelogram drawn as lines), then the tolerance value, then datum letters."""
    out = _box(x, y, x + cell, y + cell, THIN)
    out += _stroke([(x + 4, y + 14), (x + 7, y + 6), (x + 16, y + 6), (x + 13, y + 14)], THIN, close=True)
    value_x1 = x + cell + 34
    out += _stroke([(x + cell, y), (value_x1, y), (value_x1, y + cell), (x + cell, y + cell)], THIN)
    out += _text(x + cell + 4, y + 14, value)
    at = value_x1
    for letter in datums:
        out += _stroke([(at, y), (at + cell, y), (at + cell, y + cell), (at, y + cell)], THIN) + _text(at + 6, y + 14, letter)
        at += cell
    return out


def test_a_value_in_a_feature_control_frame_is_a_geometric_tolerance_not_a_size():
    sheet = _read(_plate() + _control_frame(400, 120, "0.05") + _control_frame(400, 160, "0.1", datums=()))
    assert [t["kind"] for t in sheet["tokens"] if t["text"] in ("0.05", "0.1")] == ["geometric", "geometric"]
    assert _token_named(sheet, "0.05")["value"] == 0.05            # the tolerance itself is kept
    assert _token_named(sheet, "50.8")["kind"] == "linear"        # the plate's own sizes are untouched


def test_a_value_boxed_alone_is_a_basic_dimension_and_stays_a_size():
    sheet = _read(_plate() + _box(400, 120, 440, 140, THIN) + _text(406, 134, "32.5"))
    assert _token_named(sheet, "32.5")["kind"] == "linear"


def test_a_dimension_that_is_not_its_span_is_flagged_and_kept():
    sheet = _read(_plate(width_text="60"))
    wrong = next(d for d in sheet["dimensions"] if d["token"] == _token_named(sheet, "60")["id"])
    assert wrong["agrees"] is False and wrong["span"] == pytest.approx(144, abs=0.01)
    assert sheet["views"][0]["scale"]["agree"] == 1


def test_the_scale_comes_from_the_dimensions_when_the_title_states_none_or_another():
    for stated in ("DRAWN BY", "SCALE 1:5"):
        view = _read(_plate(scale_text=stated))["views"][0]
        assert view["scale"]["from"] == "dimensions" and view["scale"]["agree"] == 2
        assert view["scale"]["mmPerPt"] == pytest.approx(MM_PER_POINT, rel=1e-6)


def test_a_scale_written_in_the_cell_under_its_label_is_read():
    content = (_frame() + _text(570, 520, "SCALE:") + _text(574, 533, "2:1") + _text(700, 533, "1/1")
               + _box(100, 200, 244, 272, THICK) + _across(100, 244, 295, "25.4"))
    sheet = _read(content)
    assert sheet["scale"] == {"text": "2:1", "mmPerPt": round(MM_PER_POINT / 2, 6)}
    assert sheet["views"][0]["scale"]["from"] == "title" and sheet["dimensions"][0]["agrees"] is True


def test_a_rotated_page_is_read_as_it_is_shown():
    sheet = _read(_plate(), rotate=90)
    assert (sheet["page"]["width"], sheet["page"]["height"]) == (H, W)
    assert len(sheet["views"]) == 2 and [d["agrees"] for d in sheet["dimensions"]] == [True, True]
    assert sorted(round(d["span"]) for d in sheet["dimensions"]) == [72, 144]


def test_arrowheads_outside_a_short_dimension_point_in():
    content = (_box(100, 200, 244, 272, THICK) + _across(100, 244, 295, "50.8")
               + _head((200, 320), (1, 0)) + _head((208.5, 320), (-1, 0)) + _stroke([(185, 320), (192, 320)], THIN)
               + _stroke([(216.5, 320), (236, 320)], THIN) + _text(222, 317, "3"))
    sheet = _read(content)
    short = next(d for d in sheet["dimensions"] if d["token"] == _token_named(sheet, "3")["id"])
    assert short["span"] == pytest.approx(8.5, abs=0.01) and short["agrees"] is True


def test_dimensions_in_a_chain_each_take_their_own_span():
    y = 295
    content = (_box(100, 200, 244, 272, THICK) + _stroke([(100, y), (244, y)], THIN)
               + _head((100, y), (-1, 0)) + _head((156.69, y), (1, 0)) + _head((156.69, y), (-1, 0)) + _head((244, y), (1, 0))
               + _text(120, y - 3, "20") + _text(192, y - 3, "30.8"))
    sheet = _read(content)
    spans = {next(t["text"] for t in sheet["tokens"] if t["id"] == d["token"]): d["span"] for d in sheet["dimensions"]}
    assert spans == {"20": pytest.approx(56.69, abs=0.01), "30.8": pytest.approx(87.31, abs=0.01)}
    assert all(d["agrees"] for d in sheet["dimensions"])


def test_a_stroked_arrowhead_outline_is_not_geometry():
    tip, y = (100.0, 295.0), 295.0
    outline = _stroke([tip, (108, y + 1.4), (108, y - 1.4)], THIN, close=True)
    plain = _read(_box(100, 200, 244, 272, THICK) + _across(100, 244, y, "50.8"))
    outlined = _read(_box(100, 200, 244, 272, THICK) + _across(100, 244, y, "50.8") + outline)
    assert len(outlined["segments"]) == len(plain["segments"])


def _cut_plate(cut):
    """The plate's two views and its height dimension, and a cutting line (`cut`, drawn by the test) across them."""
    return (
        _frame() + _text(570, 530, "SCALE 1:1") + _text(570, 562, "THIRD ANGLE PROJECTION")
        + _box(100, 200, 244, 272, THICK) + _circle(172, 236, 18, THICK) + _box(320, 200, 350, 272, THICK)
        + _stroke([(96, 200), (66, 200)], THIN) + _stroke([(96, 272), (66, 272)], THIN)
        + _stroke([(70, 200), (70, 272)], THIN) + _head((70, 200), (0, -1)) + _head((70, 272), (0, 1))
        + _text(67, 246, "25.4", angle=90) + cut
    )


CHAIN = (12, 2, 2, 2)


def _ended(x, top, bottom, toward, letters=("A", "A")):
    """A vertical cutting line at x from top to bottom, a short stem out of each end with an arrowhead at its far end
    pointing `toward` (the direction of sight), a letter beyond each head."""
    out = _stroke([(x, top), (x, bottom)], THIN, dash=CHAIN)
    for y, letter in zip((top, bottom), letters):
        out += _stroke([(x, y), (x + 12 * toward, y)], THIN) + _head((x + 20 * toward, y), (toward, 0))
        out += _text(x + 32 * toward - 4, y + 4, letter, size=10)
    return out


def test_a_cutting_line_with_its_arrows_and_letters_is_a_section_of_the_view_it_crosses():
    sheet = _read(_cut_plate(_ended(172, 184, 288, -1)))
    (cut,) = sheet["sections"]
    letters = [t["id"] for t in sheet["tokens"] if t["text"] == "A"]
    assert cut == {"id": "x1", "letter": "A", "view": "v1", "x0": pytest.approx(172, abs=0.01), "y0": pytest.approx(288, abs=0.01),
                   "x1": pytest.approx(172, abs=0.01), "y1": pytest.approx(184, abs=0.01), "sight": [-1.0, 0.0], "tokens": letters}
    assert sheet["leaders"] == []                                  # the stems are no leaders


def test_arrowheads_on_the_cutting_line_point_the_way_it_is_seen():
    """Heads touching the line from outside, their stems behind them (another program's way): the same reading."""
    cut = _stroke([(88, 236), (256, 236)], THIN, dash=CHAIN)
    for x in (92, 252):
        cut += _stroke([(x, 262), (x, 236)], THICK) + _head((x, 236), (0, -1), length=10)
        cut += _text(x - 14, 262, "B", size=10)
    (got,) = _read(_cut_plate(cut))["sections"]
    assert (got["letter"], got["view"], got["sight"]) == ("B", "v1", [0.0, -1.0])
    assert (got["x0"], got["y0"], got["x1"], got["y1"]) == pytest.approx((92, 236, 252, 236), abs=0.01)


@pytest.mark.parametrize("cut", [
    _ended(172, 184, 288, -1, letters=("A", "B")),                 # two letters: two lines, not one
    _ended(172, 184, 288, -1, letters=("A", "")),                  # one letter
    _ended(172, 184, 250, -1),                                     # a line that stops inside the view
    _ended(290, 184, 288, -1),                                     # a line between views, through none
])
def test_what_is_not_one_named_cutting_line_through_one_view_is_no_section(cut):
    assert _read(_cut_plate(cut))["sections"] == []


def test_a_corner_cut_by_a_chamfer_is_three_lines_not_an_arc():
    """Two long edges either side of a short 45-degree chamfer bend as evenly as an arc's chords and their four ends lie
    near one circle; each long edge would span 75 and 91 degrees of it, more than a corner may turn: lines."""
    pieces = _pieces(_Stroke([(686.52, 219.36), (686.52, 198.78), (685.08, 197.4), (660.96, 197.4)], THICK, ()))
    assert [p.kind for p in pieces] == ["line", "line", "line"]


def test_a_picture_placed_on_the_page_is_kept_as_its_box_and_not_read():
    image = f"q 120 0 0 80 400 {H - 280} cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q\n"
    sheet, plain = _read(_plate() + image), _read(_plate())
    assert sheet["pictures"] == [pytest.approx([400, 200, 520, 280], abs=0.01)] and plain["pictures"] == []
    assert sheet["segments"] == plain["segments"] and sheet["views"] == plain["views"]


def _beside(values):
    """Two short dimensions side by side at 1:1: 10 mm (28.35 pt) at y 406 and 3 mm (8.5 pt) at y 420, the first value
    written nearer the second's arrows than its own (its own still in reach) and the second value beside them."""
    ten, three = 10.0 / MM_PER_POINT, 3.0 / MM_PER_POINT
    return (_stroke([(560, 406), (560 + ten, 406)], THIN) + _head((560, 406), (-1, 0)) + _head((560 + ten, 406), (1, 0))
            + _stroke([(600, 420), (600 + three, 420)], THIN) + _head((600, 420), (-1, 0)) + _head((600 + three, 420), (1, 0))
            + _text(597, 414, values[0]) + _text(622, 423, values[1]))


@pytest.mark.parametrize("values, swapped", [(("10.00", "3.00"), True), (("10.00", "4.00"), False)])
def test_a_value_nearer_its_neighbours_arrows_takes_its_own_when_both_then_agree(values, swapped):
    sheet = _read(_plate() + _beside(values))
    by_text = {_token_named(sheet, text)["id"]: text for text in values}
    spans = {by_text[d["token"]]: round(d["span"] * MM_PER_POINT, 3) for d in sheet["dimensions"] if d["token"] in by_text}
    if swapped:
        assert spans == {"10.00": 10.0, "3.00": 3.0}
    else:                                   # the value left over is not the other pair's size: nothing moves
        assert spans == {"10.00": 3.0}


def _chords(cx, cy, r, start, sweep, n):
    return [(cx + r * math.cos(math.radians(start + sweep * i / n)), cy + r * math.sin(math.radians(start + sweep * i / n)))
            for i in range(n + 1)]


def test_a_circle_written_as_short_chords_is_one_circle():
    (circle,) = _pieces(_Stroke(_chords(200, 150, 25, 0, 360, 48), THICK, ()))
    assert circle.kind == "circle" and circle.radius == pytest.approx(25, abs=0.01)
    assert circle.centre == pytest.approx((200, 150), abs=0.01)


def test_a_fillet_between_two_lines_is_line_arc_line():
    # Along y = 100 to the right, a quarter turn of radius 20 written as twelve chords, then straight down.
    points = [(100.0, 100.0)] + _chords(150, 120, 20, -90, 90, 12) + [(170.0, 180.0)]
    line_in, arc, line_out = _pieces(_Stroke(points, THICK, ()))
    assert (line_in.kind, arc.kind, line_out.kind) == ("line", "arc", "line")
    assert arc.radius == pytest.approx(20, abs=0.01) and arc.centre == pytest.approx((150, 120), abs=0.01)
    assert arc.a1 - arc.a0 == pytest.approx(90, abs=0.01)
    assert line_in.length == pytest.approx(50, abs=0.01) and line_out.length == pytest.approx(60, abs=0.01)


def test_chords_in_one_line_are_one_line_and_a_corner_stays_a_corner():
    one, two = _pieces(_Stroke([(0, 0), (10, 0), (25, 0), (25, 30)], THICK, ()))
    assert (one.a, one.b, two.a, two.b) == ((0, 0), (25, 0), (25, 0), (25, 30))


def _dashes(x, y, lengths, gap):
    out, at = "", x
    for length in lengths:
        out += _stroke([(at, y), (at + length, y)], THIN)
        at += length + gap
    return out


def test_dashes_written_out_one_by_one_are_one_hidden_or_centre_line():
    content = (_box(100, 200, 300, 300, THICK) + _text(400, 300, "10")
               + _dashes(110, 250, [6] * 5, 3)  # a hidden line: 110 to 152
               + _dashes(110, 270, [20, 2, 20, 2, 20], 2)  # a chain: 110 to 182
               + _dashes(110, 220, [7, 7], 3)  # two dashes inside the view: 110 to 127
               + _stroke([(100, 150), (100, 196)], THIN) + _stroke([(100, 304), (100, 350)], THIN))  # two extension lines
    sheet = _read(content)
    hidden = sorted((s["x0"], s["x1"], s["y0"]) for s in _of(sheet, "segments", style="hidden"))
    assert hidden == [(110, 127, 220), (110, 152, 250)]
    (chain,) = _of(sheet, "segments", style="centre")
    assert (chain["x0"], chain["x1"], chain["y0"], chain["view"]) == (110, 182, 270, "v1")
    assert len(_of(sheet, "segments", style="thin")) == 2


def test_dashes_written_out_along_a_circle_are_one_hidden_circle():
    dashes = "".join(_stroke(_chords(200, 250, 60, 18 * k, 12, 2), THIN) for k in range(20))
    sheet = _read(_box(100, 150, 300, 350, THICK) + _text(400, 300, "10") + dashes)
    (circle,) = _of(sheet, "segments", style="hidden")
    assert circle["kind"] == "circle" and circle["view"] == "v1"
    assert (circle["cx"], circle["cy"], circle["r"]) == pytest.approx((200, 250, 60), abs=0.05)
    assert _of(sheet, "segments", style="thin") == []


def test_a_sheet_drawn_with_one_pen_says_so():
    sheet = _read(_box(100, 200, 244, 272, THIN) + _across(100, 244, 295, "50.8"))
    assert sheet["notes"] == ["The sheet is drawn with one pen width: its visible lines cannot be told from its thin lines."]


@pytest.mark.parametrize("text, expected", [
    ("24.5", {"kind": "linear", "value": 24.5}),
    ("3X Ø2.2 THRU", {"kind": "diameter", "value": 2.2, "count": 3}),
    ("R2 TYP.", {"kind": "radius", "value": 2.0}),
    ("45°", {"kind": "angle", "value": 45.0}),
    ("12,5 ±0,1", {"kind": "linear", "value": 12.5, "tolerance": {"upper": 0.1, "lower": -0.1}}),
    ("20 +0.02/-0.01", {"kind": "linear", "value": 20.0, "tolerance": {"upper": 0.02, "lower": -0.01}}),
    ("8 +0.05 +0.02", {"kind": "linear", "value": 8.0, "tolerance": {"upper": 0.05, "lower": 0.02}}),
    ("3X  Ø2.2  THRU", {"kind": "diameter", "value": 2.2, "text": "3X  Ø2.2  THRU"}),
    ("Ø20 H7", {"kind": "diameter", "value": 20.0, "tolerance": {"fit": "H7"}}),
    ("(15)", {"kind": "linear", "value": 15.0, "reference": True}),
    ("238-∅12.0 THRU", {"kind": "diameter", "value": 12.0, "count": 238}),
    ("DP 0.5", {"kind": "depth", "value": 0.5}),
    ("DEPTH 3.2", {"kind": "depth", "value": 3.2}),
    ("↧6", {"kind": "depth", "value": 6.0}),
    ("10-32", {"kind": "note"}),
    ("2X M4x0.7 THRU", {"kind": "thread", "thread": "M4x0.7", "count": 2}),
    ("1/4-20 UNC", {"kind": "thread", "thread": "1/4-20 UNC"}),
    ("4.30-4.35", {"kind": "note"}),
    ("11/20/26", {"kind": "note"}),
    ("1. Break all edges", {"kind": "note"}),
    ("RAL 9005", {"kind": "note"}),
    ("0.05 A-B", {"kind": "note"}),
])
def test_a_token_reads_as_what_its_text_says(text, expected):
    token = _token(1, TextLine(0, 0, 30, 8, text))
    got = {key: getattr(token, key) for key in expected}
    assert got == expected


def test_a_page_with_nothing_to_point_at_is_not_vector():
    no_text = _read(_box(100, 200, 244, 272, THICK))
    no_lines = _read(_text(100, 100, "50.8"))
    no_sizes = _read(_box(100, 200, 244, 272, THICK) + _text(100, 100, "BRACKET"))
    assert [s["status"] for s in (no_text, no_lines, no_sizes)] == ["not_vector"] * 3
    assert "no text" in no_text["reason"] and "no drawn lines" in no_lines["reason"] and "no size" in no_sizes["reason"]
    assert reconstruct(_pdf(_box(100, 200, 244, 272, THICK), W, H)).status == "not_vector"
    assert reconstruct(_pdf(_plate(), W, H)).status == "not_built"


def test_what_is_no_pdf_or_no_such_page_is_refused():
    with pytest.raises(ValueError):
        read_sheet(b"not a pdf")
    with pytest.raises(ValueError):
        read_sheet(_pdf(_plate(), W, H), page_index=1)


def _document(objects):
    out, offsets = b"%PDF-1.7\n", []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{body}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def test_a_line_inside_a_placed_form_is_where_the_page_shows_it():
    """A view drawn in a form and placed scaled and moved: the line is read where PDFium paints it."""
    form = "4 w 10 10 m 110 10 l S\n"
    page = "q 2 0 0 2 100 50 cm /X1 Do Q\nBT /F1 8 Tf 1 0 0 1 300 300 Tm (50.8) Tj ET\n"
    pdf = _document([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 4 0 R >> "
        "/XObject << /X1 6 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(page)} >>\nstream\n{page}endstream",
        f"<< /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Matrix [1 0 0 1 5 5] /Length {len(form)} >>\n"
        f"stream\n{form}endstream",
    ])
    (line,) = read_sheet(pdf)["segments"]
    ink = _ink(pdf.replace(b"(50.8)", b"(    )"))  # the page's ink without its text: the line alone
    assert (min(line["x0"], line["x1"]), max(line["x0"], line["x1"])) == pytest.approx((ink[0], ink[2]), abs=1.0)
    assert line["y0"] == pytest.approx((ink[1] + ink[3]) / 2, abs=1.0)
    assert ink[3] - ink[1] == pytest.approx(8, abs=1.5)  # 4 wide in the form, placed at twice the size


def test_the_route_returns_the_sheet():
    import main
    from fastapi.testclient import TestClient

    auth = {"X-API-Key": main._CAD_API_KEY}
    with TestClient(main.app) as client:
        ok = client.post("/drawing/sheet", json={"pdfBase64": base64.b64encode(_pdf(_plate(), W, H)).decode()}, headers=auth)
        assert ok.status_code == 200 and ok.json()["status"] == "ok" and len(ok.json()["views"]) == 2
        assert client.post("/drawing/sheet", json={"pdfBase64": base64.b64encode(b"no pdf").decode()}, headers=auth).status_code == 422
        assert client.post("/drawing/sheet", json={"pdfBase64": "***"}, headers=auth).status_code == 422
        assert client.post("/drawing/sheet", json={"pdfBase64": ""}).status_code in (401, 403)


def test_no_two_sheets_are_inside_pdfium_at_the_same_time(monkeypatch):
    """PDFium is not thread-safe and the route runs on a thread pool: the sheets of a zip arrive together. A second
    sheet waits for the first, and each is read as it is read alone."""
    import threading
    import time

    import drawing3d.sheet as sheet_module

    inside, most = 0, 0
    counting = threading.Lock()
    opened = sheet_module.pdfium.PdfDocument

    def open_slowly(data):
        nonlocal inside, most
        with counting:
            inside += 1
            most = max(most, inside)
        try:
            time.sleep(0.02)  # long enough for the other threads to arrive
            return opened(data)
        finally:
            with counting:
                inside -= 1

    pdf = _pdf(_plate(), W, H)
    alone = json.dumps(read_sheet(pdf), sort_keys=True)
    monkeypatch.setattr(sheet_module.pdfium, "PdfDocument", open_slowly)
    read: list = [None] * 6

    def work(at: int) -> None:
        read[at] = json.dumps(read_sheet(pdf), sort_keys=True)

    threads = [threading.Thread(target=work, args=(at,)) for at in range(len(read))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert most == 1
    assert read == [alone] * len(read)
