// Excel workbooks, no browser: fr_xlsx.js reads what xlsx_make.py writes with openpyxl, value by value, and what the page
// writes reads back the same in openpyxl. Needs Python with openpyxl (set PYTHON to choose one).
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const P = path.join(__dirname, '..', 'parts');
require(path.join(P, 'fr_read.js')); const F = require(path.join(P, 'fr_core.js'));
require(path.join(P, 'fr_xlsx.js')); const X = globalThis.DFR_XLSX;
const PY = process.env.PYTHON || 'python';
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const fileSrc = f => { const b = fs.readFileSync(f); return { name: path.basename(f), size: b.length, read: async (a, e) => new Uint8Array(b.buffer, b.byteOffset + a, Math.min(e, b.length) - a) }; };
async function readSheet(book, i, o) {
  let names; const rows = [], rowNos = [];
  const info = await X.read(book, i, Object.assign({ header: true, headerRow: 0, onHeader: n => { names = n; },
    onBatch: b => { for (let r = 0; r < b.n; r++) { rows.push(b.cols.map(c => (c[r] === undefined ? null : c[r]))); rowNos.push(b.rowNos[r]); } } }, o || {}));
  return { names, rows, rowNos, info };
}
const J = JSON.stringify;

(async () => {
  /* small helpers */
  ok(X.fmtKind('yyyy-mm-dd') === 'd' && X.fmtKind('hh:mm:ss') === 't' && X.fmtKind('m/d/yy h:mm') === 'dt' && X.fmtKind('0.00%') === '' && X.fmtKind('"Qty" 0') === '' && X.fmtKind('[$-409]mmm d') === 'd' && X.fmtKind('#,##0;[Red]-#,##0') === '', 'fmtKind');
  ok(X.serialToText(1, 'd') === '1900-01-01' && X.serialToText(61, 'd') === '1900-03-01' && X.serialToText(46000.5, 'dt') === '2025-12-09 12:00:00' && X.serialToText(0.75, 't') === '18:00:00', 'serialToText');
  ok(X.numText('0.30000000000000004') === '0.3' && X.numText('12') === '12' && X.colName(0) === 'A' && X.colName(26) === 'AA' && X.colName(16383) === 'XFD', 'numText / colName');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsx-'));
  const made = cp.spawnSync(PY, [path.join(__dirname, 'xlsx_make.py'), dir], { encoding: 'utf8' });
  if (made.status) { console.log('xlsx_make.py failed (needs Python with openpyxl):', made.stderr.slice(-400)); process.exit(1); }
  const cases = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
  const books = {};
  for (const c of cases) {
    const book = books[c.file] || (books[c.file] = await X.open(fileSrc(path.join(dir, c.file))));
    const r = await readSheet(book, c.sheet, { headerRow: c.headerRowOpt || 0 });
    const tag = c.file + ' sheet ' + c.sheet;
    if (c.rowCount) {
      ok(r.rows.length === c.rowCount && J(r.rows[r.rows.length - 1]) === J(c.last) && r.rows[1000][3] === 'row 1000 é', tag + ': ' + r.rows.length + ' ' + J(r.rows[r.rows.length - 1]));
      const s = await readSheet(book, c.sheet, { limit: 10 }); ok(s.rows.length >= 10 && s.rows.length <= 4096 && s.info.stopped, tag + ' limit: ' + s.rows.length);
      let seen = 0; await readSheet(book, c.sheet, { onBatch: b => { seen += b.n; return 'stop'; } }); ok(seen > 0 && seen <= 4096, tag + ' stop: ' + seen);
      continue;
    }
    ok(J(r.names) === J(c.names), tag + ' names ' + J(r.names) + ' vs ' + J(c.names));
    ok(r.rows.length === c.rows.length, tag + ' rows ' + r.rows.length + ' vs ' + c.rows.length);
    let bad = 0;
    c.rows.forEach((row, i) => { if (J(r.rows[i]) !== J(row)) { if (bad++ < 4) console.log('  ', tag, 'row', c.rowNos[i], J(r.rows[i]), 'vs', J(row)); } });
    ok(!bad, tag + ': ' + bad + ' rows differ');
    ok(J(r.rowNos) === J(c.rowNos), tag + ' row numbers');
    ok(r.info.headerRow === c.headerRow && r.info.aboveHeader === c.aboveHeader && r.info.extraCells === c.extraCells, tag + ' info ' + J(r.info));
    if (c.merged != null) ok(r.info.merged === c.merged && r.info.formulas === c.formulas && r.info.noValue === c.noValue && r.info.noValueEx[0].v === 'F44', tag + ' merged/formulas ' + J(r.info));
    if (c.d1904) ok(book.d1904, tag + ' 1904 system');
  }

  /* the workbook's sheets, a chart sheet refused, findings */
  const ob = books['orders.xlsx'];
  ok(J(ob.sheets.map(s => [s.name, s.state, s.type || 'worksheet'])) === J([['Orders', 'visible', 'worksheet'], ['Regions', 'visible', 'worksheet'], ['Old', 'hidden', 'worksheet'], ['Chart', 'visible', 'chartsheet']]), 'sheets ' + J(ob.sheets));
  let err = ''; try { await readSheet(ob, 3); } catch (e) { err = e.message; } ok(/chart/.test(err), 'chart sheet refused: ' + err);
  const r0 = await readSheet(ob, 0);
  const prof = F.profiler(r0.names, r0.names.map(() => 'text'), { preview: 0 });
  prof.add({ n: r0.rows.length, cols: r0.names.map((_, ci) => r0.rows.map(x => x[ci])), rowNos: r0.rowNos });
  const res = prof.finish({ xlsx: r0.info }), titles = res.findings.map(f => f.title);
  ok(titles.includes('Values outside the named columns') && titles.includes('Formulas with no saved result') && titles.includes('Merged cells'), 'findings ' + J(titles));
  const ex = res.findings.find(f => f.title === 'Values outside the named columns').examples || res.findings.find(f => f.title === 'Values outside the named columns').ex;
  ok(J(ex || []).includes('L47'), 'extra cell example ' + J(ex));
  const noHead = await readSheet(books['report.xlsx'], 0, { header: false });
  ok(J(noHead.names) === J(['A', 'B', 'C', 'D', 'E']) && noHead.rows[0][0] === 'Sales report' && noHead.rowNos[0] === 1, 'no header ' + J(noHead.names) + J(noHead.rows[0]));
  const rep = await readSheet(books['report.xlsx'], 0);   // header = first row with a value: the title
  ok(rep.names[0] === 'Sales report', 'first row with a value is the header');

  /* not a workbook */
  const zipOnly = path.join(dir, 'w.docx');
  err = ''; try { await X.open(fileSrc(zipOnly)); } catch (e) { err = e.message; } ok(/Word/.test(err), 'Word refused: ' + err);

  /* write, then read back with openpyxl and with the page */
  const names = ['id', 'name', 'amount', 'code', 'paid', 'when', 'note', 'big', 'long'];
  const w = X.writer(names, 'Rows/2026: test');
  const long = 'x'.repeat(40000);
  w.add(['1', 'Avery <&> "Stone"', '12.50', '007', true, '2026-01-02', null, '12345678901234567890', long]);
  w.add([2, 'Café Nord', -0.5, '1e5', false, '2026-01-03 08:00:00', '', 1e-7, 'a\u0001b']);
  w.add(['3', '  spaced  ', '0.1', '-0', null, null, 'two\nlines', '-12', '']);
  ok(w.rows === 3 && w.cut === 1, 'writer counts ' + w.rows + ' ' + w.cut);
  const out = path.join(dir, 'written.xlsx'); fs.writeFileSync(out, Buffer.from(await (await w.finish()).arrayBuffer()));
  const rd = cp.spawnSync(PY, [path.join(__dirname, 'xlsx_make.py'), '--read', out], { encoding: 'utf8' });
  ok(!rd.status, 'openpyxl opens the written workbook: ' + (rd.stderr || '').slice(-300));
  if (!rd.status) {
    const got = JSON.parse(rd.stdout), sh = Object.keys(got)[0], g = got[sh];
    ok(sh === 'Rows 2026  test', 'sheet name cleaned: ' + J(sh));
    ok(J(g.rows[0]) === J(names) && g.bold === true && g.frozen === 'A2', 'header bold and frozen ' + J(g.rows[0]) + g.bold + g.frozen);
    ok(J(g.rows[1].slice(0, 8)) === J([1, 'Avery <&> "Stone"', 12.5, '007', 'TRUE', '2026-01-02', null, '12345678901234567890']) && g.rows[1][8].length === 32767, 'row 1 ' + J(g.rows[1].slice(0, 8)));
    ok(J(g.rows[2]) === J([2, 'Café Nord', -0.5, '1e5', 'FALSE', '2026-01-03 08:00:00', null, 1e-7, 'ab']), 'row 2 ' + J(g.rows[2]));
    ok(J(g.rows[3]) === J([3, '  spaced  ', 0.1, '-0', null, null, 'two\nlines', -12, null]), 'row 3 ' + J(g.rows[3]));
  }
  const back = await readSheet(await X.open(fileSrc(out)), 0);
  ok(J(back.names) === J(names) && back.rows[0][1] === 'Avery <&> "Stone"' && back.rows[0][3] === '007' && back.rows[0][4] === 'TRUE' && back.rows[1][1] === 'Café Nord' && back.rows[2][6] === 'two\nlines', 'page reads its own workbook ' + J(back.rows.map(r => r.slice(0, 7))));

  /* row limit */
  const w2 = X.writer(['n'], 'S'); let added = 0; for (let i = 0; i < X.MAX_ROWS + 5; i++) if (w2.add([i])) added++;
  ok(added === X.MAX_ROWS - 1 && w2.dropped === 6, 'row limit ' + added + ' ' + w2.dropped);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? fails + ' FAILED' : 'xlsxtest: all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
