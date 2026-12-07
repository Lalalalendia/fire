from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).parent / "fixtures"
ROOT.mkdir(exist_ok=True)
CONTENT = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""
REL = """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""
BOOK = """<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Statement" sheetId="1" r:id="rId1"/></sheets></workbook>"""
BOOK_RELS = """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""
STYLE = """<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>"""
def text(pos, value):
    return f'<c r="{pos}" t="inlineStr"><is><t>{value}</t></is></c>'
header = '<row r="1">' + ''.join(text(c + "1", v) for c, v in zip("ABCD", ["ID", "Date", "Description", "Amount"])) + '</row>'
income = '<row r="2">' + text("A2", "000001") + '<c r="B2" s="1"><v>45351</v></c>' + text("C2", "Income; quoted") + '<c r="D2"><v>1000.20</v></c></row>'
expense = '<row r="3">' + text("A3", "000002") + '<c r="B3" s="1"><v>45351</v></c>' + text("C3", "Purchase") + '<c r="D3"><v>-20.01</v></c></row>'
def make(name, rows, extra=None):
    sheet = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + rows + '</sheetData></worksheet>'
    with ZipFile(ROOT / name, "w", ZIP_DEFLATED) as z:
        for path, data in {"[Content_Types].xml": CONTENT, "_rels/.rels": REL,
            "xl/workbook.xml": BOOK, "xl/_rels/workbook.xml.rels": BOOK_RELS,
            "xl/styles.xml": STYLE, "xl/worksheets/sheet1.xml": sheet}.items():
            z.writestr(path, data)
        if extra:
            z.writestr("xl/extra.xml", extra)
make("valid.xlsx", header + income + expense)
make("formula.xlsx", header + income.replace("<v>1000.20</v>", "<f>500+500</f><v>1000</v>"))
make("far-cell.xlsx", header + income + '<row r="1048576"><c r="XFD1048576"><v>1</v></c></row>')
make("oversize.xlsx", header + income, b"x" * (5 * 1024 * 1024))
make("missing-header.xlsx", income + expense)
