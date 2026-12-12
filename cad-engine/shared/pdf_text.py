"""Text of a PDF drawing as positioned blocks, read with PDFium (pypdfium2: Apache-2.0 / BSD-3).

A block is a run of lines that sit one under the other and overlap across, or side by side on one row close together:
on a drawing that is one title-block cell, one note or one dimension. Blocks are made in drawing order, as MuPDF's
reading made them (the drawing analyzer's title-block matching was tuned on those). Coordinates are PDF points on the
page as it is shown (its /Rotate applied), origin top left, y down.

Annotations that carry text (a FreeText note added in a viewer) are part of what the page shows: they are merged
into the page first (FPDFPage_Flatten), as a viewer prints them.

Lines: PDFium's text page reads the characters in the order the page draws them and puts a generated line break
where it sees one end. A line also ends here where the next character leaves it: it starts off the line's band
across, steps back, or starts more than _LINE_GAP_HEIGHTS character heights on, along the text's own direction (a
drawing's dimension text is often turned 90 degrees). A title block's stacked cells and a dimension beside a note are
then separate lines. A character's box is its font's full height (FPDFText_GetLooseCharBox), not its glyph's ink: a
full stop's ink sits below the line's middle. A line's box is the union of its characters' boxes. PDFium's text
rectangles are not used: a drawing that places every letter on its own gives one rectangle per letter.
"""

from __future__ import annotations

import math
import threading
from dataclasses import dataclass

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

# PDFium is not thread-safe: no two threads may be inside it at once, not even on two different documents. The engine's
# drawing routes run on the web server's thread pool, so two drawings sent together (a zip of parts) were read at the
# same time, and the engine's process died with them. Whatever calls PDFium holds this lock while it does.
PDFIUM_LOCK = threading.RLock()

# Two lines are one block when the gap between them is at most this share of the taller line's height, they
# overlap across, and neither is more than this much taller than the other.
_BLOCK_GAP_SHARE = 0.6
_BLOCK_HEIGHT_RATIO = 1.6
# Lines on one row are one block when the gap between them is at most this many line heights.
_ROW_GAP_HEIGHTS = 5.0
# A character that starts more than this many character heights after the one before it begins a new line.
_LINE_GAP_HEIGHTS = 1.5


@dataclass(frozen=True)
class TextLine:
    x0: float
    y0: float
    x1: float
    y1: float
    text: str

    @property
    def height(self) -> float:
        return self.y1 - self.y0


@dataclass(frozen=True)
class TextBlock:
    x0: float
    y0: float
    x1: float
    y1: float
    text: str  # its lines, top to bottom, joined by "\n"


def shown_frame(page: pdfium.PdfPage):
    """The map from PDF user space (y up) to the shown page (its /Rotate applied, origin top left, y down)."""
    left, bottom, right, top = page.get_bbox()
    w, h = right - left, top - bottom
    rotation = page.get_rotation() % 360

    def to_shown(x: float, y: float) -> tuple[float, float]:
        x, y = x - left, y - bottom
        if rotation == 90:
            return y, x
        if rotation == 180:
            return w - x, y
        if rotation == 270:
            return h - y, w - x
        return x, h - y

    return to_shown


def _along(ccw_angle: float, box: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    """A character box in PDF user space (y up) as (start, end) along its text's direction and (low, high) across it.
    The text's direction is taken to the nearest quarter turn: drawing text runs along or across the sheet."""
    x0, y0, x1, y1 = box
    quarter = round(ccw_angle / (math.pi / 2)) % 4  # 0: left to right, 1: upwards, 2: upside down, 3: downwards
    if quarter == 0:
        return x0, x1, y0, y1
    if quarter == 1:
        return y0, y1, -x1, -x0
    if quarter == 2:
        return -x1, -x0, -y1, -y0
    return -y1, -y0, x0, x1


def page_lines(page: pdfium.PdfPage) -> list[TextLine]:
    """The page's text lines in the order the page draws them."""
    textpage = page.get_textpage()
    to_shown = shown_frame(page)
    lines: list[TextLine] = []
    chars: list[str] = []
    box: list[float] = []
    last: list[float] = []  # the line's last character: start, end, low, high along its direction, and its angle

    def close_line() -> None:
        text = " ".join("".join(chars).split())
        if text and box:
            lines.append(TextLine(box[0], box[1], box[2], box[3], text))
        chars.clear()
        box.clear()
        last.clear()

    try:
        for i in range(textpage.count_chars()):
            ch = chr(pdfium_c.FPDFText_GetUnicode(textpage.raw, i))
            if ch in "\r\n":
                close_line()
                continue
            if pdfium_c.FPDFText_IsGenerated(textpage.raw, i) or ch.isspace():
                if chars:
                    chars.append(" ")
                continue
            rect = pdfium_c.FS_RECTF()
            if not pdfium_c.FPDFText_GetLooseCharBox(textpage.raw, i, rect):
                continue
            left, bottom, right, top = rect.left, rect.bottom, rect.right, rect.top
            xa, ya = to_shown(left, bottom)
            xb, yb = to_shown(right, top)
            shown = (min(xa, xb), min(ya, yb), max(xa, xb), max(ya, yb))
            # PDFium gives the angle clockwise; the line is followed in user space, where that angle holds whatever
            # the page's /Rotate (a page shown turned keeps its text running the same way in user space).
            angle = (2 * math.pi - pdfium_c.FPDFText_GetCharAngle(textpage.raw, i)) % (2 * math.pi)
            start, end, low, high = _along(angle, (left, bottom, right, top))
            if last:
                l_start, l_end, l_low, l_high, l_angle = last
                height = max(l_high - l_low, high - low, 1e-6)
                middle = (low + high) / 2
                turn = abs(angle - l_angle) % (2 * math.pi)
                turned = min(turn, 2 * math.pi - turn) > 0.2
                off_band = not (l_low - 0.25 * height <= middle <= l_high + 0.25 * height)
                if turned or off_band or start < l_start - 0.25 * height or start - l_end > _LINE_GAP_HEIGHTS * height:
                    close_line()
            chars.append(ch)
            last[:] = [start, end, low, high, angle]
            if box:
                box[:] = [min(box[0], shown[0]), min(box[1], shown[1]), max(box[2], shown[2]), max(box[3], shown[3])]
            else:
                box[:] = list(shown)
        close_line()
    finally:
        textpage.close()
    return lines


def _joins(block: list[TextLine], line: TextLine) -> bool:
    """A line continues a block when it sits under the block's last line, or beside it on the same row."""
    last = block[-1]
    tall = max(last.height, line.height, 1e-6)
    short = max(min(last.height, line.height), 1e-6)
    if tall / short > _BLOCK_HEIGHT_RATIO:
        return False
    across = min(last.x1, line.x1) - max(last.x0, line.x0)
    gap = line.y0 - last.y1
    if across > 0 and -0.5 * short <= gap <= _BLOCK_GAP_SHARE * tall:
        return True
    same_row = min(last.y1, line.y1) - max(last.y0, line.y0) > 0.5 * short
    return same_row and 0 <= line.x0 - last.x1 <= _ROW_GAP_HEIGHTS * tall


def blocks_of(lines: list[TextLine]) -> list[TextBlock]:
    """Lines joined into blocks in drawing order: a line goes on the block being written when it continues it, else
    starts the next one (a cell drawn later never joins an earlier block, however close)."""
    groups: list[list[TextLine]] = []
    for line in lines:
        if groups and _joins(groups[-1], line):
            groups[-1].append(line)
        else:
            groups.append([line])
    out = []
    for g in groups:
        g.sort(key=lambda ln: (ln.y0, ln.x0))
        out.append(TextBlock(min(ln.x0 for ln in g), min(ln.y0 for ln in g), max(ln.x1 for ln in g),
                             max(ln.y1 for ln in g), "\n".join(ln.text for ln in g)))
    return out


def page_as_shown(doc: pdfium.PdfDocument, index: int) -> pdfium.PdfPage:
    """The page with its annotations merged into it, as a viewer prints it. The caller closes it."""
    page = doc[index]
    if pdfium_c.FPDFPage_GetAnnotCount(page.raw) > 0 and \
            pdfium_c.FPDFPage_Flatten(page.raw, pdfium_c.FLAT_NORMALDISPLAY) == pdfium_c.FLATTEN_SUCCESS:
        page.close()
        page = doc[index]  # the flattened page, read again
    return page


def text_blocks(pdf_bytes: bytes, max_pages: int = 2) -> list[TextBlock]:
    """The text blocks of the first `max_pages` pages, page after page. Raises ValueError for a PDF with no pages.
    One drawing at a time (PDFIUM_LOCK): a second caller waits for the first."""
    with PDFIUM_LOCK:
        return _text_blocks(pdf_bytes, max_pages)


def _text_blocks(pdf_bytes: bytes, max_pages: int) -> list[TextBlock]:
    doc = pdfium.PdfDocument(pdf_bytes)
    try:
        if len(doc) == 0:
            raise ValueError("PDF has no pages")
        blocks: list[TextBlock] = []
        for i in range(min(max_pages, len(doc))):
            page = page_as_shown(doc, i)
            try:
                blocks.extend(blocks_of(page_lines(page)))
            finally:
                page.close()
        return blocks
    finally:
        doc.close()
