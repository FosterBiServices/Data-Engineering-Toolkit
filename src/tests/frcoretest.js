// The Data Notebook's file reader, no browser: Zstandard against Node's own zstd, CSV edge cases, what text looks like, the example's
// findings, and (when Python with pyarrow is found: set PYTHON to choose one) every Parquet case and the Delta tables
// from fr_make.py, value by value against pyarrow.
const fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), cp = require('child_process'), crypto = require('crypto');
const P = path.join(__dirname, '..', 'parts');
const Z = require(path.join(P, 'fr_unzip.js')), R = require(path.join(P, 'fr_read.js')), F = require(path.join(P, 'fr_core.js')), EX = require(path.join(P, 'fr_ex.js'));
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const memSrc = (name, b) => ({ name, path: name, size: b.length, read: async (a, e) => b.subarray(a, e) });
const fileSrc = (f, rel) => { const b = fs.readFileSync(f); return { name: path.basename(f), path: rel || path.basename(f), size: b.length, read: async (a, e) => new Uint8Array(b.buffer, b.byteOffset + a, e - a) }; };
async function csv(text, o) { const rows = []; let names; const info = await R.csvRead(memSrc('t.csv', typeof text === 'string' ? new TextEncoder().encode(text) : text), Object.assign({ header: true, onHeader: n => { names = n; }, onBatch: b => { for (let i = 0; i < b.n; i++) rows.push(b.cols.map(c => c[i])); } }, o || {})); return { names, rows, info }; }

(async () => {
  /* Zstandard: random, text and repetitive data at several levels (the repetitive kind is what Parquet pages hold) */
  if (zlib.zstdCompressSync) {
    let t = 0, bad = 0;
    for (const kind of ['rand', 'text', 'rep']) for (const n of [0, 1, 50, 700, 5000, 70000, 600000]) for (const lvl of [1, 3, 9, 19]) {
      let src;
      if (kind === 'rand') src = crypto.randomBytes(n);
      else if (kind === 'text') { let s = ''; const w = ['North', 'South', 'sales', 'order', '2026-01-0', ' ', '\n', 'Café']; while (s.length < n) s += w[(s.length * 7) % w.length] + (s.length % 3 ? s.length % 1000 : ''); src = Buffer.from(s.slice(0, n)); }
      else { src = Buffer.alloc(n); for (let i = 0; i < n; i++) src[i] = ((i % (2 + (n % 9))) * 37 + (i > n / 2 ? 5 : 0)) & 255; }
      const c = zlib.zstdCompressSync(src, { params: { [zlib.constants.ZSTD_c_compressionLevel]: lvl } }); t++;
      try { if (Buffer.compare(Buffer.from(Z.zstd(new Uint8Array(c), n)), src)) bad++; } catch (e) { bad++; }
    }
    ok(!bad, 'zstd: ' + bad + ' of ' + t + ' wrong'); console.log('zstd round trips', t, 'wrong', bad);
  } else console.log('zstd round trips skipped (this Node has no zlib.zstdCompressSync)');

  /* CSV edge cases */
  let r = await csv('a,b,c\r\n1,"x, y",3\r\n2,"he said ""hi""",4\r\n3,"two\nlines",5\r\n\r\n4,,\r\n');
  ok(r.names.join('|') === 'a|b|c', 'csv header');
  ok(r.rows.length === 4 && r.rows[0][1] === 'x, y' && r.rows[1][1] === 'he said "hi"' && r.rows[2][1] === 'two\nlines' && r.rows[3][1] === '' && r.rows[3][2] === '', 'csv quotes: ' + JSON.stringify(r.rows));
  ok(r.info.multiline === 1 && r.info.blankLines === 1 && r.info.sep === ',' && r.info.lineEnd === 'Windows (CRLF)', 'csv info ' + JSON.stringify(r.info));
  r = await csv('id;name;amount\n1;Avery;12,50\n2;Jordan;3,00\n3;Riley\n');
  ok(r.info.sep === ';' && r.info.raggedCount === 1 && r.rows[2][2] === null, 'semicolon and ragged: ' + JSON.stringify(r.info));
  r = await csv('id\tname\n1\tA\n'); ok(r.info.sep === '\t', 'tab found');
  r = await csv(new Uint8Array([0x69, 0x64, 0x2c, 0x6e, 0x0a, 0x31, 0x2c, 0x43, 0x61, 0x66, 0xe9, 0x0a]));   // cp1252 é
  ok(r.info.encoding === 'Windows (cp1252)' && r.rows[0][1] === 'Café', 'cp1252: ' + JSON.stringify(r));
  r = await csv(new Uint8Array([0xef, 0xbb, 0xbf, 0x69, 0x64, 0x0a, 0x31, 0x0a])); ok(r.names[0] === 'id' && r.info.bom, 'BOM stripped');
  r = await csv('a,b\n1,2', { header: false }); ok(r.names.join() === 'Column1,Column2' && r.rows.length === 2, 'no header');
  r = await csv('a\n"open\n'); ok(r.info.unclosed, 'unclosed quote');
  r = await csv('a,b\n1,x"y\n'); ok(r.info.strayQuotes === 1 && r.rows[0][1] === 'x"y', 'stray quote');
  const big = 'id,v\n' + Array.from({ length: 30000 }, (_, i) => i + ',' + 'x'.repeat(i % 50)).join('\n') + '\n';
  r = await csv(big); ok(r.rows.length === 30000 && r.rows[29999][0] === '29999', 'many rows');
  r = await csv(big, { limit: 100 }); ok(r.rows.length >= 100 && r.rows.length < 30000, 'limit stops reading');

  /* what text looks like */
  const k = s => F.classify(s);
  ok(k('00123').k === 'int' && k('-1.5e3').k === 'dec' && k('$1,250.00').k === 'sym' && k('12%').k === 'sym' && k('(45.10)').k === 'sym', 'numbers');
  ok(k('2026-01-31').k === 'date' && k('2026-02-30').bad && k('31/01/2026').f === 'dd/mm/yyyy' && k('01/31/2026').f === 'mm/dd/yyyy' && k('03/04/2026').amb, 'dates');
  ok(k('2026-01-31 13:45:00').k === 'datetime' && k('5 Mar 2026').k === 'date' && k('March 5, 2026').k === 'date' && k('13:45').k === 'time', 'more dates');
  ok(k('yes').k === 'bool' && k('North').k === 'text' && k('   ').k === 'empty', 'bool and text');

  /* the example: every planted problem is found */
  const exb = new TextEncoder().encode(EX()); let prof;
  const info = await R.csvRead(memSrc('ex.csv', exb), { header: true, onHeader: n => { prof = F.profiler(n, n.map(() => 'text'), { preview: 50 }); }, onBatch: b => prof.add(b) });
  const res = prof.finish({ csv: info }), has = (col, t) => res.findings.some(f => f.col === col && f.title === t);
  [['Order Date', 'Dates that don’t exist'], ['', 'Rows with the wrong number of fields'], ['Order Date', 'Dates in more than one format'], ['Order Date', 'Placeholder dates'], ['Amount', 'Placeholder text for a missing value'],
    ['Amount', 'Mostly numbers, with some that aren’t'], ['Amount', 'Values far from the rest'], ['Sales Region', 'The same value written differently'], ['Sales Region', 'Spaces before or after the value'],
    ['Postal Code', 'Leading zeros'], ['', 'Rows that are exact copies'], ['Customer Name', 'Spaces before or after the value']].forEach(([c, t]) => ok(has(c, t), 'example finding ' + c + ': ' + t));
  ok(!has('Email', 'Leading zeros'), 'no leading-zero noise on a text column');
  ok(res.cols.find(c => c.name === 'Order ID').suggest === 'Whole number' && res.preview.length === 50 && res.dupRows === 1, 'example columns');
  const kc = F.keyCheck([0]); await R.csvRead(memSrc('ex.csv', exb), { header: true, onBatch: b => kc.add(b) }); const kr = kc.finish();
  ok(kr.dupKeys === 1 && kr.top[0].c === 2, 'key check ' + JSON.stringify(kr.top[0]));
  const sm = F.summarize([0], [{ fn: 'count', col: null }, { fn: 'filled', col: 1 }, { fn: 'distinct', col: 1 }, { fn: 'sum', col: 2 }, { fn: 'avg', col: 2 }, { fn: 'min', col: 3 }, { fn: 'max', col: 3 }]);
  sm.add({ n: 6, cols: [['a', 'a', 'b', null, 'a', 'b'], ['x', '', 'y', 'z', 'x', null], ['1.5', '2', 'n/a', 4, '', 10], ['2026-01-02', '2025-12-31', '9', '10', null, 'b']] });
  const sr = sm.finish(), grp = k => sr.groups.find(g => g.key[0] === k).vals;
  ok(JSON.stringify(grp('a')) === '[3,2,1,3.5,1.75,"2025-12-31","2026-01-02"]' && JSON.stringify(grp('b')) === '[2,1,1,10,10,"9","b"]' && JSON.stringify(grp(null)) === '[1,1,1,4,4,"10","10"]' && sr.notNum === 1, 'summarize ' + JSON.stringify(sr.groups));
  const s0 = F.summarize([], [{ fn: 'count', col: null }]); ok(JSON.stringify(s0.finish().groups) === '[{"key":[],"vals":[0]}]', 'summarize nothing');
  ok(F.csvLine(['a,b', ' x', 'say "hi"', null, 3]) === '"a,b"," x","say ""hi""",,3\r\n', 'csv line');
  ok(/^column,type,looks_like/.test(F.columnsCsv(res)) && /DATA CHECK/.test(F.summaryText(res, { name: 'ex.csv', what: 'CSV' })), 'exports');

  /* Parquet and Delta from pyarrow */
  const py = [process.env.PYTHON, 'python3', 'python'].filter(Boolean).find(p => { try { return cp.spawnSync(p, ['-c', 'import pyarrow'], { stdio: 'ignore' }).status === 0; } catch (e) { return false; } });
  if (!py) { console.log('Parquet and Delta checks skipped: no Python with pyarrow (set PYTHON)'); }
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frtest-'));
    const g = cp.spawnSync(py, [path.join(__dirname, 'fr_make.py'), dir], { encoding: 'utf8' }); ok(g.status === 0, 'fr_make.py: ' + g.stderr);
    const exp = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json')));
    exp.tns = exp.tns.map((v, i) => (v == null ? null : '2023-11-14 22:13:20.' + String(123456789 + i).replace(/0+$/, '')));
    const eq = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a)) : JSON.stringify(a) === JSON.stringify(b));
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.parquet'))) {
      const s = fileSrc(path.join(dir, f));
      try {
        const m = await R.parquetMeta(s), cols = R.parquetColumns(m), got = cols.map(() => []);
        await R.parquetRead(s, m, { cols, onBatch: b => { b.cols.forEach((c, i) => { for (const v of c) got[i].push(v); }); } });
        const bad = cols.filter((c, i) => !exp[c.name] || got[i].length !== exp[c.name].length || exp[c.name].some((v, r) => !eq(got[i][r], v))).map(c => c.name);
        ok(!bad.length, f + ' differs in ' + bad.join(', ')); console.log(f, m.rows, 'rows,', cols.length, 'columns', bad.length ? 'DIFFERS' : 'same as pyarrow');
      } catch (e) { const brotli = /^brotli/.test(f) && /BROTLI/.test(e.message); ok(brotli, f + ': ' + e.message); console.log(f, brotli ? 'refused with a clear message (Brotli)' : e.message); }
    }
    const walk = (d, base, out) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p, base, out); else out.push(fileSrc(p, path.relative(base, p).split(path.sep).join('/'))); } return out; };
    const want = { orders_plain: { 0: 150, 1: 180, 2: 170, 3: 162 }, orders_mapped: { 0: 150, 1: 180, 2: 170, 3: 162 }, orders_ckpt: { 3: 162, 4: 172 } };
    for (const t of Object.keys(want)) {
      const td = path.join(dir, 'delta', t), d = R.deltaOpen(walk(td, td, []));
      for (const v of Object.keys(want[t])) {
        const snap = await R.deltaSnapshot(d, +v), cols = R.deltaColumns(snap), ids = new Set(); let n = 0, first;
        await R.deltaRead(d, snap, { onBatch: b => { n += b.n; if (!first) first = cols.map((c, i) => b.cols[i][0]); b.cols[0].forEach(x => ids.add(x)); } });
        ok(n === want[t][v] && ids.size === n, t + ' v' + v + ': ' + n + ' rows, want ' + want[t][v]);
        if (+v >= 3) ok(!ids.has(0) && !ids.has(160) && ids.has(159), t + ' v' + v + ': deleted rows still there');
        ok(cols.map(c => c.name).join() === 'order_id,customer,amount,order_date,region' && cols[4].part, t + ' columns ' + cols.map(c => c.name));
        ok(first && typeof first[0] === 'number' && /^\d+\.\d\d$/.test(first[2]) && /^\d{4}-\d\d-\d\d$/.test(first[3]) && first[4], t + ' values ' + JSON.stringify(first));
      }
      console.log(t, 'versions', Object.keys(want[t]).join(', '), 'as expected');
    }
    let threw = ''; try { await R.deltaSnapshot(R.deltaOpen(walk(path.join(dir, 'delta', 'orders_ckpt'), path.join(dir, 'delta', 'orders_ckpt'), [])), 1); } catch (e) { threw = e.message; }
    ok(/aren’t all in this folder/.test(threw), 'a version whose log was cleaned up is refused clearly');
    const h = await R.deltaHistory(R.deltaOpen(walk(path.join(dir, 'delta', 'orders_plain'), path.join(dir, 'delta', 'orders_plain'), [])));
    ok(h.map(x => x.operation).join() === 'DELETE,MERGE,WRITE,CREATE TABLE AS SELECT', 'history ' + h.map(x => x.operation));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(fails ? fails + ' FAILED' : 'all passed');
  process.exitCode = fails ? 1 : 0;
})();
