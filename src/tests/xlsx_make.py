"""Excel workbooks for xlsxtest.js, with what openpyxl reads from each (generic sales data only).

python xlsx_make.py <folder>          writes the workbooks and expected.json
python xlsx_make.py --read <file>     prints every sheet of a workbook as JSON (to check what the page writes)
"""
import sys, os, re, json, datetime as dt
import openpyxl
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.utils.datetime import CALENDAR_MAC_1904
from openpyxl.chart import BarChart, Reference
import zipfile


def text(v, fmt):
    """a cell value the way the page reads it"""
    if v is None:
        return None
    if isinstance(v, bool):
        return 'TRUE' if v else 'FALSE'
    if isinstance(v, dt.datetime):
        date_only = not any(ch in fmt.lower() for ch in 'hs') and v.time() == dt.time(0)
        return v.strftime('%Y-%m-%d') if date_only else v.strftime('%Y-%m-%d %H:%M:%S')
    if isinstance(v, dt.date):
        return v.strftime('%Y-%m-%d')
    if isinstance(v, dt.time):
        return v.strftime('%H:%M:%S')
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        x = float('%.15g' % v)
        return str(int(x)) if x.is_integer() and abs(x) < 1e15 else re.sub(r'e([+-])0*', r'e\1', repr(x))
    return str(v)


def expect(path, sheet, header_row=0):
    """names, rows and row numbers as the page should read them (header on)"""
    wb = openpyxl.load_workbook(path, data_only=True, rich_text=False)
    ws = wb.worksheets[sheet]
    rows = []
    for row in ws.iter_rows():
        vals = {c.column - 1: text(c.value, c.number_format) for c in row if c.value is not None and text(c.value, c.number_format) != ''}
        if vals:
            rows.append((row[0].row, vals))
    if header_row:
        above = sum(1 for r, _ in rows if r < header_row)
        rows = [x for x in rows if x[0] >= header_row]
    else:
        above = 0
    hr, h = rows[0]
    named = [k for k, v in h.items() if v.strip()]
    first, width = min(named), max(named) + 1
    names = [h.get(i, '') for i in range(first, width)]
    body = [(r, [v.get(i) for i in range(first, width)]) for r, v in rows[1:] if any(first <= k < width for k in v)]
    extra = sum(1 for r, v in rows[1:] for k in v if k >= width or k < first)
    return {'names': names, 'rows': [b for _, b in body], 'rowNos': [r for r, _ in body], 'headerRow': hr, 'aboveHeader': above, 'extraCells': extra}


def build(out):
    os.makedirs(out, exist_ok=True)
    cases = []

    # 1. two sheets, every kind of value, rich text, a formula with no saved result, merged cells, a hidden and a chart sheet
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'Orders'
    ws.append(['Order Id', 'Customer', 'Order Date', 'Shipped At', 'Ship Time', 'Amount', 'Qty', 'Paid', 'Code', 'Note'])
    custs = ['Avery Stone', 'Jordan Lee', 'Riley Park', 'Café Nord', 'Sam & Co <wholesale>']
    for i in range(1, 41):
        ws.append([1000 + i, custs[i % 5], dt.date(2026, 1, 1) + dt.timedelta(days=i), dt.datetime(2026, 2, 1, 8, 30) + dt.timedelta(hours=7 * i),
                   dt.time(9, i % 60, 15), round(12.5 * i + 0.01, 2), i % 7, i % 3 == 0, '00' + str(i), None if i % 4 else 'rush'])
    for r in range(2, 42):
        ws.cell(r, 3).number_format = 'yyyy-mm-dd'
        ws.cell(r, 4).number_format = 'yyyy-mm-dd hh:mm'
        ws.cell(r, 5).number_format = 'hh:mm:ss'
    ws['J5'] = CellRichText(['Call ', TextBlock(InlineFont(b=True), 'before'), ' noon'])
    ws['F44'] = '=SUM(F2:F41)'           # no saved result: openpyxl stores none
    ws['A44'] = 'Total'
    ws.append([])
    ws['A47'] = 2000
    ws['L47'] = 'stray'                    # right of the last named column
    ws.merge_cells('B47:C47')
    ws['B47'] = 'Merged name'
    ws['A48'] = 1e-7
    ws['B48'] = 123456789.123456789
    ws['C48'] = -0.1 + 0.3
    s2 = wb.create_sheet('Regions')
    s2.append(['Region', 'Manager'])
    s2.append(['North', 'Avery'])
    s2.append(['South', 'Jordan'])
    s3 = wb.create_sheet('Old')
    s3.sheet_state = 'hidden'
    s3.append(['x'])
    s3.append([1])
    cs = wb.create_chartsheet('Chart')
    ch = BarChart()
    ch.add_data(Reference(s2, min_col=1, min_row=1, max_row=3))
    cs.add_chart(ch)
    p = os.path.join(out, 'orders.xlsx')
    wb.save(p)
    cases.append({'file': 'orders.xlsx', 'sheet': 0, 'merged': 1, 'formulas': 1, 'noValue': 1, **expect(p, 0)})
    cases.append({'file': 'orders.xlsx', 'sheet': 1, **expect(p, 1)})
    cases.append({'file': 'orders.xlsx', 'sheet': 2, **expect(p, 2)})

    # 2. a title above the header, blank rows, columns that start at C
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'Report'
    ws['A1'] = 'Sales report'
    ws['A2'] = 'Run 2026-12-01'
    for c, v in zip('CDE', ['Region', 'Sales', 'Margin %']):
        ws[c + '4'] = v
    for i, (reg, s, m) in enumerate([('North', 100, 0.25), ('South', 250.5, 0.1), (None, 3, None), ('West', 0, 0.333333333333333333)]):
        ws.cell(5 + i * 2, 3, reg)
        ws.cell(5 + i * 2, 4, s)
        ws.cell(5 + i * 2, 5, m).number_format = '0.0%'
    p = os.path.join(out, 'report.xlsx')
    wb.save(p)
    cases.append({'file': 'report.xlsx', 'sheet': 0, 'headerRowOpt': 4, **expect(p, 0, 4)})

    # 3. the 1904 date system
    wb = openpyxl.Workbook()
    wb.epoch = CALENDAR_MAC_1904
    ws = wb.active
    ws.append(['When', 'n'])
    for i in range(5):
        ws.append([dt.datetime(2026, 3, 1 + i, 12 if i % 2 else 0, 0), i])
        ws.cell(i + 2, 1).number_format = 'yyyy-mm-dd hh:mm' if i % 2 else 'yyyy-mm-dd'
    p = os.path.join(out, 'mac1904.xlsx')
    wb.save(p)
    cases.append({'file': 'mac1904.xlsx', 'sheet': 0, 'd1904': True, **expect(p, 0)})

    # 4. many rows (several read chunks and batches)
    wb = openpyxl.Workbook(write_only=True)
    ws = wb.create_sheet('Big')
    ws.append(['id', 'region', 'amount', 'text'])
    for i in range(60000):
        ws.append([i, ['North', 'South', 'East', 'West'][i % 4], i * 0.5, 'row ' + str(i) + (' é' if i % 1000 == 0 else '')])
    p = os.path.join(out, 'big.xlsx')
    wb.save(p)
    cases.append({'file': 'big.xlsx', 'sheet': 0, 'rowCount': 60000, 'last': ['59999', 'West', '29999.5', 'row 59999']})

    with zipfile.ZipFile(os.path.join(out, 'w.docx'), 'w') as z:
        z.writestr('word/document.xml', '<w/>')

    with open(os.path.join(out, 'expected.json'), 'w', encoding='utf-8') as f:
        json.dump(cases, f, ensure_ascii=False)


def dump(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    out = {}
    for ws in wb.worksheets:
        out[ws.title] = {'rows': [[text(c.value, c.number_format) if not isinstance(c.value, (int, float)) or isinstance(c.value, bool) else c.value for c in row] for row in ws.iter_rows()],
                         'types': [[c.data_type for c in row] for row in ws.iter_rows(max_row=3)],
                         'bold': ws['A1'].font.b, 'frozen': ws.freeze_panes}
    print(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    if sys.argv[1] == '--read':
        sys.stdout.reconfigure(encoding='utf-8')
        dump(sys.argv[2])
    else:
        build(sys.argv[1])
