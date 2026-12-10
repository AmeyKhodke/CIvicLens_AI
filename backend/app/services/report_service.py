"""Shared structured report builders for PDF, DOCX, and Excel (.xlsx) formats."""
from datetime import datetime
from io import BytesIO
import logging
import os
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple
from fastapi import HTTPException
from fastapi.responses import StreamingResponse

logging.getLogger("fontTools.subset").setLevel(logging.ERROR)
logging.getLogger("fontTools.ttLib").setLevel(logging.ERROR)

_UNICODE_FONT_PATHS = [
    r"C:\Windows\Fonts\Nirmala.ttc",
    r"C:\Windows\Fonts\segoeui.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

_EMOJI_RE = re.compile(
    "["
    "\U00010000-\U0010ffff"
    "\u2600-\u27bf"
    "\u2300-\u23ff"
    "\u2b00-\u2bff"
    "\ufe0f"
    "]+",
    flags=re.UNICODE,
)


def clean_report_text(text: Any) -> str:
    """Remove unsupported pictograph emojis while preserving Latin & Indic Unicode text."""
    if text is None:
        return ""
    s = str(text)
    s = _EMOJI_RE.sub("", s)
    s = s.replace("₹", "Rs. ")
    # Collapse extra horizontal spaces left by removed emojis
    s = re.sub(r"[ \t]{2,}", " ", s)
    return s.strip()


def pdf_safe(text: Any) -> str:
    """Fallback sanitizer when built-in Latin-1 Helvetica is used."""
    s = clean_report_text(text)
    replacements = {
        "—": "-",
        "–": "-",
        "•": "*",
        "’": "'",
        "‘": "'",
        "“": '"',
        "”": '"',
        "→": "->",
    }
    for src, dst in replacements.items():
        s = s.replace(src, dst)
    return s.encode("latin-1", errors="replace").decode("latin-1")


def strip_markdown(text: Optional[str]) -> str:
    """Clean markdown headings/bold markers into readable plain report text."""
    if not text:
        return ""
    out = clean_report_text(text)
    out = re.sub(r"^#{1,6}\s*", "", out, flags=re.MULTILINE)
    out = out.replace("**", "").replace("__", "")
    # Remove single italic wrappers *Word:* -> Word:
    out = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", out)
    return out.strip()


def _parse_markdown_blocks(text: str) -> List[Dict[str, Any]]:
    """Parse AI markdown summary into structured heading, bullet, and paragraph blocks."""
    blocks: List[Dict[str, Any]] = []
    if not text:
        return blocks

    known_subheadings = {
        "overview",
        "document overview",
        "key findings",
        "key findings & concepts",
        "financial highlights",
        "key actions & decisions",
        "decisions and recommendations",
        "recommendations & best practices",
        "conclusion",
        "executive summary",
    }

    for raw_line in text.splitlines():
        line = clean_report_text(raw_line.rstrip())
        stripped = line.strip()
        if not stripped:
            continue

        # Markdown heading (#, ##, ###)
        h_match = re.match(r"^(#{1,6})\s*(.+)$", stripped)
        if h_match:
            heading_txt = h_match.group(2).replace("**", "").strip()
            if heading_txt:
                blocks.append({"type": "subheading", "text": heading_txt})
            continue

        # Bullet item (- , * , • )
        b_match = re.match(r"^(\s*)([-*•])\s+(.+)$", raw_line)
        if b_match:
            indent_len = len(b_match.group(1))
            body = clean_report_text(b_match.group(3))
            # Strip stray italics like *Structure:* -> Structure:
            body = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", body).replace("**", "").strip()
            if body:
                blocks.append({
                    "type": "bullet",
                    "indent": 1 if indent_len >= 2 else 0,
                    "text": body,
                })
            continue

        # Numbered heading / numbered list item
        num_match = re.match(r"^(\d+\.)\s+(.+)$", stripped)
        if num_match:
            body = num_match.group(2).replace("**", "").strip()
            body = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", body)
            if len(body) <= 70 and ":" not in body and body.lower() in known_subheadings or re.match(r"^\d+\.\s+[A-Z][^:.]{3,55}$", stripped):
                blocks.append({"type": "subheading", "text": f"{num_match.group(1)} {body}"})
            else:
                blocks.append({"type": "numbered", "prefix": num_match.group(1), "text": body})
            continue

        # Plain standalone section labels (e.g. "Overview", "Key Findings", "A. State Finances")
        clean_plain = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"\1", stripped).replace("**", "").strip()
        base_lower = re.sub(r"^\(?.*?\)?$", "", clean_plain).strip().lower()
        if (
            clean_plain.lower().split("(")[0].strip() in known_subheadings
            or re.match(r"^[A-Z]\.\s+[A-Za-z0-9 &()/-]{3,70}$", clean_plain)
            or base_lower in known_subheadings
        ):
            blocks.append({"type": "subheading", "text": clean_plain})
            continue

        blocks.append({"type": "paragraph", "text": clean_plain})

    return blocks


def _compute_col_widths(headers: Sequence[str], rows: Sequence[Sequence[Any]]) -> Tuple[float, ...]:
    """Calculate balanced proportional column widths for PDF tables."""
    col_count = len(headers)
    if col_count == 0:
        return tuple()
    weights: List[float] = []
    for c_idx in range(col_count):
        h_len = len(str(headers[c_idx]))
        sample_lens = [len(str(r[c_idx])) for r in rows[:20] if c_idx < len(r) and r[c_idx] is not None]
        avg_len = sum(sample_lens) / len(sample_lens) if sample_lens else 6
        w = max(h_len * 1.15, min(avg_len, 42))
        weights.append(max(w, 10.0))
    total = sum(weights)
    return tuple(round((w / total) * 100.0, 2) for w in weights)


def stream_excel_workbook(
    filename: str,
    sheets: List[Dict[str, Any]],
) -> StreamingResponse:
    """
    Build a styled multi-sheet Excel (.xlsx) workbook using openpyxl.
    """
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
        from openpyxl.utils import get_column_letter
    except ImportError:
        raise HTTPException(status_code=500, detail="Excel library (openpyxl) is not installed")

    wb = Workbook()
    default_ws = wb.active

    banner_fill = PatternFill(start_color="0A1628", end_color="0A1628", fill_type="solid")
    header_fill = PatternFill(start_color="152847", end_color="152847", fill_type="solid")
    stripe_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")

    banner_font = Font(name="Calibri", size=14, bold=True, color="F0D078")
    subtitle_font = Font(name="Calibri", size=10, italic=True, color="475569")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    body_font = Font(name="Calibri", size=10, color="0F172A")

    thin_side = Side(border_style="thin", color="CBD5E1")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    for idx, spec in enumerate(sheets):
        raw_title = str(spec.get("title") or f"Sheet{idx + 1}")
        safe_title = re.sub(r"[\\/*?:\[\]]", "_", raw_title)[:31]
        ws = default_ws if idx == 0 else wb.create_sheet(title=safe_title)
        if idx == 0:
            ws.title = safe_title

        headers: Sequence[str] = spec.get("headers") or []
        rows: Sequence[Sequence[Any]] = spec.get("rows") or []
        col_count = max(len(headers), max((len(r) for r in rows), default=1), 2)

        row_cursor = 1
        banner = spec.get("banner")
        if banner:
            ws.merge_cells(start_row=row_cursor, start_column=1, end_row=row_cursor, end_column=col_count)
            cell = ws.cell(row=row_cursor, column=1, value=clean_report_text(banner))
            cell.font = banner_font
            cell.fill = banner_fill
            cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
            ws.row_dimensions[row_cursor].height = 28
            row_cursor += 1

        subtitle = spec.get("subtitle")
        if subtitle:
            ws.merge_cells(start_row=row_cursor, start_column=1, end_row=row_cursor, end_column=col_count)
            sub_cell = ws.cell(row=row_cursor, column=1, value=clean_report_text(subtitle))
            sub_cell.font = subtitle_font
            sub_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
            ws.row_dimensions[row_cursor].height = 20
            row_cursor += 1

        if banner or subtitle:
            row_cursor += 1

        if headers:
            for c_idx, h in enumerate(headers, start=1):
                c = ws.cell(row=row_cursor, column=c_idx, value=str(h))
                c.font = header_font
                c.fill = header_fill
                c.border = cell_border
                c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            ws.row_dimensions[row_cursor].height = 24
            ws.freeze_panes = ws.cell(row=row_cursor + 1, column=1)
            row_cursor += 1

        for r_idx, r in enumerate(rows):
            for c_idx, val in enumerate(r, start=1):
                norm_val = ", ".join(str(x) for x in val) if isinstance(val, list) else val
                c = ws.cell(row=row_cursor, column=c_idx, value=norm_val)
                c.font = body_font
                c.border = cell_border
                c.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
                if r_idx % 2 == 1:
                    c.fill = stripe_fill
            row_cursor += 1

        for c_idx in range(1, col_count + 1):
            col_letter = get_column_letter(c_idx)
            max_len = 12
            start_check = 4 if (banner or subtitle) else 1
            for r_num in range(start_check, row_cursor):
                v = ws.cell(row=r_num, column=c_idx).value
                if v is not None:
                    line_max = max((len(line) for line in str(v).splitlines()), default=0)
                    if line_max > max_len:
                        max_len = line_max
            ws.column_dimensions[col_letter].width = min(max_len + 4, 58)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def stream_structured_pdf(
    filename: str,
    title: str,
    subtitle: str,
    kv_rows: List[tuple],
    sections: List[Dict[str, Any]],
) -> StreamingResponse:
    """
    Build a polished, publication-ready CivicLens governance PDF using fpdf2.

    Supports:
      - Full Unicode font embedding (Latin + Hindi/Marathi Devanagari via Nirmala UI)
      - Real shaded bordered tables via pdf.table()
      - Section metadata strips, structured markdown formatting, running page headers/footers
    """
    try:
        from fpdf import FPDF
        from fpdf.enums import XPos, YPos
        from fpdf.fonts import FontFace
    except ImportError:
        raise HTTPException(status_code=500, detail="PDF library (fpdf2) is not installed")

    # Detect whether report content contains non-Latin scripts (e.g. Hindi/Marathi Devanagari)
    def _has_non_latin(obj: Any) -> bool:
        if obj is None:
            return False
        if isinstance(obj, (list, tuple)):
            return any(_has_non_latin(x) for x in obj)
        if isinstance(obj, dict):
            return any(_has_non_latin(v) for v in obj.values())
        return any(ord(ch) > 255 for ch in clean_report_text(str(obj)))

    needs_indic_unicode = _has_non_latin(title) or _has_non_latin(subtitle) or _has_non_latin(kv_rows) or _has_non_latin(sections)
    font_path = next((p for p in _UNICODE_FONT_PATHS if os.path.exists(p)), None) if needs_indic_unicode else None
    use_unicode = font_path is not None
    font_family = "CivicFont" if use_unicode else "Helvetica"

    def fmt_txt(val: Any) -> str:
        return clean_report_text(val) if use_unicode else pdf_safe(val)

    class CivicLensPDF(FPDF):
        def header(self):
            if self.page_no() > 1:
                self.set_font(font_family, "B", 8.5)
                self.set_text_color(100, 116, 139)
                self.cell(self.epw * 0.65, 6, fmt_txt(title), align="L")
                self.set_font(font_family, "", 8)
                self.cell(self.epw * 0.35, 6, fmt_txt("CivicLens AI Governance"), align="R", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
                self.set_draw_color(226, 232, 240)
                self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
                self.ln(4)

        def footer(self):
            self.set_y(-13)
            self.set_draw_color(226, 232, 240)
            self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
            self.ln(1.5)
            self.set_font(font_family, "", 8)
            self.set_text_color(100, 116, 139)
            self.cell(self.epw * 0.7, 5, fmt_txt("CivicLens AI Governance Platform - Confidential Official Report"), align="L")
            self.cell(self.epw * 0.3, 5, f"Page {self.page_no()} of {{nb}}", align="R")

    pdf = CivicLensPDF()
    if use_unicode:
        pdf.add_font(font_family, "", font_path)
        pdf.add_font(font_family, "B", font_path)
        pdf.add_font(font_family, "I", font_path)

    pdf.alias_nb_pages()
    pdf.set_margins(14, 14, 14)
    pdf.set_auto_page_break(auto=True, margin=18)
    pdf.add_page()

    # Executive Title Banner
    pdf.set_fill_color(10, 22, 40)
    pdf.set_text_color(240, 208, 120)
    pdf.set_font(font_family, "B", 15)
    pdf.cell(pdf.epw, 13, fmt_txt(title), new_x=XPos.LMARGIN, new_y=YPos.NEXT, align="C", fill=True)

    # Gold Accent Strip
    pdf.set_fill_color(212, 168, 67)
    pdf.cell(pdf.epw, 1.2, "", new_x=XPos.LMARGIN, new_y=YPos.NEXT, fill=True)
    pdf.ln(2)

    if subtitle:
        pdf.set_text_color(71, 85, 105)
        pdf.set_font(font_family, "I", 9)
        pdf.cell(pdf.epw, 6, fmt_txt(subtitle), new_x=XPos.LMARGIN, new_y=YPos.NEXT, align="C")
        pdf.ln(3)

    # Top Metadata Box
    if kv_rows:
        kv_col_widths = (32, 68)
        with pdf.table(
            col_widths=kv_col_widths,
            first_row_as_headings=False,
            borders_layout="HORIZONTAL_LINES",
            line_height=5.5,
            padding=2.2,
            cell_fill_color=(248, 250, 252),
            cell_fill_mode="ALL",
        ) as kv_table:
            pdf.set_draw_color(203, 213, 225)
            for label, value in kv_rows:
                row = kv_table.row()
                row.cell(fmt_txt(label), style=FontFace(emphasis="BOLD", size_pt=9, color=(15, 23, 42)))
                row.cell(fmt_txt(value), style=FontFace(size_pt=9, color=(51, 65, 85)))
        pdf.ln(5)

    def render_section_heading(text: str):
        if pdf.get_y() > pdf.h - 40:
            pdf.add_page()
        pdf.set_x(pdf.l_margin)
        pdf.set_fill_color(241, 245, 249)
        pdf.set_text_color(10, 22, 40)
        pdf.set_font(font_family, "B", 11.5)
        pdf.cell(pdf.epw, 8.5, fmt_txt(f"  {text}"), new_x=XPos.LMARGIN, new_y=YPos.NEXT, fill=True)
        pdf.set_draw_color(212, 168, 67)
        pdf.line(pdf.l_margin, pdf.get_y(), pdf.w - pdf.r_margin, pdf.get_y())
        pdf.ln(3)

    def render_table(headers: Sequence[str], rows: Sequence[Sequence[Any]]):
        col_widths = _compute_col_widths(headers, rows)
        heading_style = FontFace(emphasis="BOLD", size_pt=8.5, color=(255, 255, 255), fill_color=(21, 40, 71))
        pdf.set_draw_color(203, 213, 225)
        pdf.set_font(font_family, "", 8.5)
        pdf.set_text_color(15, 23, 42)
        with pdf.table(
            headings_style=heading_style,
            col_widths=col_widths,
            cell_fill_color=(248, 250, 252),
            cell_fill_mode="EVEN_ROWS",
            line_height=5.0,
            padding=2.0,
            repeat_headings=1,
        ) as table:
            hdr_row = table.row()
            for h in headers:
                hdr_row.cell(fmt_txt(h))
            for r in rows:
                trow = table.row()
                for c_idx in range(len(headers)):
                    val = r[c_idx] if c_idx < len(r) else ""
                    trow.cell(fmt_txt(val))
        pdf.ln(4)

    def render_markdown_body(raw_markdown: str):
        blocks = _parse_markdown_blocks(raw_markdown)
        for blk in blocks:
            btype = blk["type"]
            txt = fmt_txt(blk["text"])
            if btype == "subheading":
                if pdf.get_y() > pdf.h - 32:
                    pdf.add_page()
                pdf.ln(1.5)
                pdf.set_x(pdf.l_margin)
                pdf.set_font(font_family, "B", 10.5)
                pdf.set_text_color(21, 40, 71)
                pdf.cell(pdf.epw, 6.5, txt, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
                pdf.ln(0.5)
            elif btype == "bullet":
                indent_mm = 7 if blk.get("indent", 0) == 1 else 3.5
                bullet_char = "•" if use_unicode else "-"
                pdf.set_x(pdf.l_margin + indent_mm)
                avail_w = pdf.epw - indent_mm
                pdf.set_text_color(30, 41, 59)
                if ":" in txt and txt.index(":") < 45:
                    lead, rest = txt.split(":", 1)
                    pdf.set_font(font_family, "B", 9.5)
                    pdf.write(5.2, f"{bullet_char} {lead}:")
                    pdf.set_font(font_family, "", 9.5)
                    pdf.multi_cell(avail_w - 2, 5.2, f" {rest.strip()}", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
                else:
                    pdf.set_font(font_family, "", 9.5)
                    pdf.multi_cell(avail_w, 5.2, f"{bullet_char} {txt}", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            elif btype == "numbered":
                prefix = fmt_txt(blk.get("prefix", ""))
                pdf.set_x(pdf.l_margin + 3.5)
                avail_w = pdf.epw - 3.5
                pdf.set_text_color(30, 41, 59)
                if ":" in txt and txt.index(":") < 45:
                    lead, rest = txt.split(":", 1)
                    pdf.set_font(font_family, "B", 9.5)
                    pdf.write(5.2, f"{prefix} {lead}:")
                    pdf.set_font(font_family, "", 9.5)
                    pdf.multi_cell(avail_w - 2, 5.2, f" {rest.strip()}", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
                else:
                    pdf.set_font(font_family, "", 9.5)
                    pdf.multi_cell(avail_w, 5.2, f"{prefix} {txt}", new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            else:
                pdf.set_x(pdf.l_margin)
                pdf.set_font(font_family, "", 9.5)
                pdf.set_text_color(30, 41, 59)
                pdf.multi_cell(pdf.epw, 5.3, txt, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
                pdf.ln(1)

    for sec in sections:
        if sec.get("page_break"):
            pdf.add_page()

        heading = sec.get("heading")
        if heading:
            render_section_heading(str(heading))

        # Optional metadata strip inside a section (e.g. per-document brief card)
        meta_rows = sec.get("meta_kv") or []
        if meta_rows:
            with pdf.table(
                col_widths=(25, 75),
                first_row_as_headings=False,
                borders_layout="HORIZONTAL_LINES",
                line_height=4.8,
                padding=1.6,
                cell_fill_color=(248, 250, 252),
                cell_fill_mode="ALL",
            ) as mtable:
                pdf.set_draw_color(226, 232, 240)
                for mk, mv in meta_rows:
                    mrow = mtable.row()
                    mrow.cell(fmt_txt(mk), style=FontFace(emphasis="BOLD", size_pt=8.5, color=(51, 65, 85)))
                    mrow.cell(fmt_txt(mv), style=FontFace(size_pt=8.5, color=(15, 23, 42)))
            pdf.ln(3)

        if sec.get("markdown"):
            render_markdown_body(str(sec["markdown"]))

        for p in sec.get("paragraphs") or []:
            render_markdown_body(str(p))

        items = sec.get("items") or []
        if items:
            pdf.set_font(font_family, "", 9.5)
            pdf.set_text_color(30, 41, 59)
            bullet_char = "•" if use_unicode else "-"
            for it in items:
                pdf.set_x(pdf.l_margin + 3.5)
                pdf.multi_cell(pdf.epw - 3.5, 5.2, fmt_txt(f"{bullet_char} {it}"), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.ln(2)

        headers = sec.get("headers") or []
        rows = sec.get("rows") or []
        if headers and rows:
            render_table(headers, rows)

    buf = BytesIO(pdf.output())
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def stream_structured_docx(
    filename: str,
    title: str,
    subtitle: str,
    kv_rows: List[tuple],
    sections: List[Dict[str, Any]],
) -> StreamingResponse:
    """Build a structured Word (.docx) governance report using python-docx."""
    try:
        from docx import Document
    except ImportError:
        raise HTTPException(status_code=500, detail="DOCX library (python-docx) is not installed")

    doc = Document()
    doc.add_heading(clean_report_text(title), 0)
    if subtitle:
        p = doc.add_paragraph(clean_report_text(subtitle))
        p.italic = True

    if kv_rows:
        kv_table = doc.add_table(rows=0, cols=2)
        kv_table.style = "Table Grid"
        for label, value in kv_rows:
            r_cells = kv_table.add_row().cells
            run_k = r_cells[0].paragraphs[0].add_run(clean_report_text(label))
            run_k.bold = True
            r_cells[1].paragraphs[0].add_run(clean_report_text(value))
        doc.add_paragraph()

    def _render_md_docx(raw_md: str):
        for blk in _parse_markdown_blocks(raw_md):
            btype = blk["type"]
            txt = blk["text"]
            if btype == "subheading":
                doc.add_heading(txt, level=2)
            elif btype == "bullet":
                p = doc.add_paragraph(style="List Bullet")
                if ":" in txt and txt.index(":") < 45:
                    lead, rest = txt.split(":", 1)
                    r = p.add_run(f"{lead}:")
                    r.bold = True
                    p.add_run(f" {rest.strip()}")
                else:
                    p.add_run(txt)
            elif btype == "numbered":
                p = doc.add_paragraph(style="List Number")
                p.add_run(txt)
            else:
                doc.add_paragraph(txt)

    for sec in sections:
        if sec.get("page_break"):
            doc.add_page_break()

        heading = sec.get("heading")
        if heading:
            doc.add_heading(clean_report_text(heading), level=1)

        meta_rows = sec.get("meta_kv") or []
        if meta_rows:
            mtable = doc.add_table(rows=0, cols=2)
            mtable.style = "Table Grid"
            for mk, mv in meta_rows:
                mc = mtable.add_row().cells
                rk = mc[0].paragraphs[0].add_run(clean_report_text(mk))
                rk.bold = True
                mc[1].paragraphs[0].add_run(clean_report_text(mv))
            doc.add_paragraph()

        if sec.get("markdown"):
            _render_md_docx(str(sec["markdown"]))

        for p_text in sec.get("paragraphs") or []:
            _render_md_docx(str(p_text))

        for it in sec.get("items") or []:
            doc.add_paragraph(clean_report_text(it), style="List Bullet")

        headers = sec.get("headers") or []
        rows = sec.get("rows") or []
        if headers:
            table = doc.add_table(rows=1, cols=len(headers))
            table.style = "Table Grid"
            hdr_cells = table.rows[0].cells
            for idx, h in enumerate(headers):
                hdr_cells[idx].text = clean_report_text(h)
                if hdr_cells[idx].paragraphs and hdr_cells[idx].paragraphs[0].runs:
                    hdr_cells[idx].paragraphs[0].runs[0].bold = True
            for r in rows:
                row_cells = table.add_row().cells
                for idx, val in enumerate(r):
                    if idx < len(row_cells):
                        row_cells[idx].text = "" if val is None else clean_report_text(val)

    buf = BytesIO()
    doc.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def utc_stamp() -> str:
    return datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC")
