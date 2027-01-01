"""What is in an Office file, so the app can show it: {"sheets": [...]} or {"text": markdown}."""
import datetime
import json
import os
import signal
import sys
import tempfile
import warnings

ROWS, COLUMNS, SHEETS, LIMIT = 200, 30, 10, 80_000


def show(value, pattern):
    """A value the way a spreadsheet shows it, near enough for a preview."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value).upper()
    if isinstance(value, datetime.datetime) and value.time() == datetime.time():
        value = value.date()
    if not isinstance(value, (int, float)):
        return str(value)
    pattern = pattern.split(";")[0]
    decimals = len(pattern.split(".")[1]) - len(pattern.split(".")[1].lstrip("0")) if "." in pattern else 0
    if "%" in pattern:
        return f"{value * 100:.{decimals}f}%"
    sign = next((s for s in "€$£¥" if s in pattern), "")
    if pattern == "General":
        return f"{value:.10g}"
    text = f"{value:,.{decimals}f}" if "," in pattern else f"{value:.{decimals}f}"
    return f"{sign} {text}" if sign else text


def calculated(file):
    """Results of formulas. A file made by a program has none until a spreadsheet program opens it."""
    import formulas

    def late(*_):
        raise TimeoutError

    signal.signal(signal.SIGALRM, late)
    signal.alarm(15)
    try:
        found = {}
        # This library only takes a name. The name is a link that only means something in this process, so the file itself stays in memory.
        with tempfile.TemporaryDirectory() as folder, os.fdopen(os.memfd_create("book"), "wb") as copy:
            copy.write(file.getvalue())
            copy.flush()
            name = os.path.join(folder, "book.xlsx")
            os.symlink(f"/proc/self/fd/{copy.fileno()}", name)
            for key, cell in formulas.ExcelModel().loads(name).finish().calculate().items():
                place, _, area = str(key).strip("'").rpartition("'!")
                if ":" not in area and hasattr(cell, "value"):
                    value = cell.value[0, 0]
                    value = value.item() if hasattr(value, "item") else value
                    if isinstance(value, (int, float, str, bool)) and value == value:
                        found[place.rpartition("]")[2].upper(), area] = value
        return found
    except BaseException:  # noqa: BLE001 - it is only a preview, which then shows the formulas themselves
        return {}
    finally:
        signal.alarm(0)


def spreadsheet(file):
    from openpyxl import load_workbook

    book, saved = load_workbook(file), load_workbook(file, data_only=True)
    sheets, results = [], None
    for sheet in [s for s in book.worksheets if s.sheet_state == "visible"][:SHEETS]:
        rows = []
        for row in sheet.iter_rows(max_row=min(sheet.max_row, ROWS), max_col=min(sheet.max_column, COLUMNS)):
            cells = []
            for cell in row:
                value = cell.value
                if cell.data_type == "f":
                    value = saved[sheet.title][cell.coordinate].value
                    if value is None:
                        results = calculated(file) if results is None else results
                        value = results.get((sheet.title.upper(), cell.coordinate), getattr(cell.value, "text", cell.value))
                text = show(value, cell.number_format or "General")
                cells.append({"text": text, "bold": True} if text and cell.font and cell.font.b else {"text": text})
            rows.append(cells)
        while rows and not any(c["text"] for c in rows[-1]):
            rows.pop()
        width = max((i + 1 for r in rows for i, c in enumerate(r) if c["text"]), default=0)
        sheets.append({"name": sheet.title, "rows": [r[:width] for r in rows], "more": sheet.max_row > ROWS})
    return {"sheets": sheets}


def line(text):
    return " ".join(text.split())


def table(rows):
    rows = [[line(c).replace("|", "\\|") for c in r] for r in rows]
    return "\n".join(["| " + " | ".join(r) + " |" for r in [rows[0], ["---"] * len(rows[0]), *rows[1:]]]) if rows else ""


def paragraph(item, numbers):
    """One paragraph of a Word file as Markdown."""
    from docx.oxml.ns import qn

    parts = [item.text]
    # Text in boxes that float on the page. Word keeps a second copy for older versions.
    for box in item._p.iter(qn("w:txbxContent")):
        if not any(a.tag.endswith("}Fallback") for a in box.iterancestors()):
            parts += ["".join(t.text or "" for t in p.iter(qn("w:t"))) for p in box.iter(qn("w:p"))]
    text, style = line(" ".join(parts)), item.style.name if item.style else ""
    if not text:
        return ""
    if style.startswith(("Heading", "Title")):
        return f"{'#' * min(next((int(c) for c in style if c.isdigit()), 1), 4)} {text}"
    properties = item._p.pPr
    if style.startswith("List Number"):
        numbers[0] += 1
        return f"{numbers[0]}. {text}"
    numbers[0] = 0
    if "List" in style or (properties is not None and properties.numPr is not None):
        return f"- {text}"
    runs = [r for r in item.runs if r.text.strip()]
    return f"**{text}**" if runs and all(r.bold for r in runs) and len(text) < 200 and "*" not in text else text


def cells(row):
    """The cells of a row. One that covers several columns is only there once."""
    seen = []
    for cell in row.cells:
        if not any(cell._tc is s._tc for s in seen):
            seen.append(cell)
    return seen


def blocks(container, numbers):
    """Everything in a document or in a cell, in order."""
    from docx.table import Table

    for item in container.iter_inner_content():
        if not isinstance(item, Table):
            yield paragraph(item, numbers)
            continue
        rows = [cells(r) for r in item.rows]
        # A table that only puts things in their place on the page is read from top to bottom.
        if any(c.tables or len([p for p in c.paragraphs if p.text.strip()]) > 3 for r in rows for c in r) or max(map(len, rows), default=0) < 2:
            done = []
            for cell in (c for r in rows for c in r):
                if not any(cell._tc is d for d in done):
                    done.append(cell._tc)
                    yield from blocks(cell, numbers)
        else:
            width = max(map(len, rows))
            texts = [[" · ".join(p.text for p in c.paragraphs if p.text.strip()) for c in r] for r in rows]
            yield table([r + [""] * (width - len(r)) for r in texts])


def document(file):
    from docx import Document
    from docx.oxml.ns import qn

    book = Document(file)
    body = book.element.body
    pictures = any(True for name in ("w:drawing", "w:pict", "w:object") for e in body.iter(qn(name)) if not any(True for _ in e.iter(qn("w:txbxContent"))))
    edges = any(p.text.strip() for s in book.sections for part in (s.header, s.footer) if not part.is_linked_to_previous for p in part.paragraphs)
    notes = any(True for name in ("w:footnoteReference", "w:endnoteReference") for _ in body.iter(qn(name)))
    parts, text = list(blocks(book, [0])), ""
    for part in filter(None, parts):
        # Points of one list stay together.
        before = text.rpartition("\n")[2]
        same = all(p.startswith("- ") for p in (part, before)) or all(p.split(". ")[0].isdigit() for p in (part, before))
        text += ("\n" if same else "\n\n") + part
    return {"text": text.strip(), "partial": pictures or edges or notes}


def slides(file):
    from pptx import Presentation

    parts, partial = [], False

    def shapes(group):
        for shape in group:
            if hasattr(shape, "shapes"):
                yield from shapes(shape.shapes)
            else:
                yield shape

    for number, slide in enumerate(Presentation(file).slides, 1):
        title = slide.shapes.title
        parts.append(f"## {number}. {line(title.text_frame.text)}" if title is not None else f"## {number}")
        for shape in shapes(slide.shapes):
            if getattr(shape, "has_table", False) and shape.has_table:
                parts.append(table([[c.text for c in r.cells] for r in shape.table.rows]))
            elif not shape.has_text_frame:
                partial = True  # a picture, a chart or a line
            elif title is None or shape.shape_id != title.shape_id:
                parts.extend(line(p.text) for p in shape.text_frame.paragraphs if p.text.strip())
    return {"text": "\n\n".join(parts), "partial": partial}


def read(name, file):
    warnings.filterwarnings("ignore")
    sys.stdout = sys.stderr = open(os.devnull, "w")  # some libraries report their progress there
    kind = name.lower().rpartition(".")[2]
    result = {"xlsx": spreadsheet, "xlsm": spreadsheet, "docx": document, "pptx": slides}[kind](file)
    if len(result.get("text", "")) > LIMIT:
        result["text"], result["partial"] = result["text"][:LIMIT], True
    while len(json.dumps(result)) > LIMIT and any(s["rows"] for s in result.get("sheets", [])):
        longest = max(result["sheets"], key=lambda s: len(json.dumps(s["rows"])))
        longest["rows"], longest["more"] = longest["rows"][: len(longest["rows"]) // 2], True
    return result
