/* Excel workbooks (.xlsx, .xlsm), read and written in the browser: no packages, nothing downloaded. No DOM, so Node can
   test it. An .xlsx is a zip of XML files; the zip is unpacked with the browser's own (De)CompressionStream. */
(function (root) {
  'use strict';
  const X = {};
  const BATCH = 4096, CHUNK = 1 << 20;
  X.MAX_ROWS = 1048576; X.MAX_COLS = 16384; X.MAX_TEXT = 32767;

  /* ---- zip ---- */
  const u16 = (b, i) => b[i] | (b[i + 1] << 8), u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const u64 = (b, i) => u32(b, i) + u32(b, i + 4) * 4294967296;
  async function zipDir(src) {
    const n = Math.min(src.size, 65557), tail = await src.read(src.size - n, src.size);
    let e = -1; for (let i = tail.length - 22; i >= 0; i--) if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 5 && tail[i + 3] === 6) { e = i; break; }
    if (e < 0) throw new Error('This isn’t an Excel workbook the page can read (it isn’t a zip file). An .xls from Excel 97-2003 needs saving as .xlsx first.');
    let count = u16(tail, e + 10), size = u32(tail, e + 12), off = u32(tail, e + 16);
    if ((off === 0xFFFFFFFF || count === 0xFFFF || size === 0xFFFFFFFF) && e >= 20 && u32(tail, e - 20) === 0x07064b50) {   // zip64
      const at = u64(tail, e - 12), z = await src.read(at, at + 56);
      count = u64(z, 32); size = u64(z, 40); off = u64(z, 48);
    }
    const cd = await src.read(off, off + size), dec = new TextDecoder(), out = new Map();
    for (let p = 0, k = 0; k < count && p + 46 <= cd.length && u32(cd, p) === 0x02014b50; k++) {
      const nl = u16(cd, p + 28), xl = u16(cd, p + 30), cl = u16(cd, p + 32);
      const ent = { name: dec.decode(cd.subarray(p + 46, p + 46 + nl)), method: u16(cd, p + 10), csize: u32(cd, p + 20), usize: u32(cd, p + 24), lho: u32(cd, p + 42) };
      for (let q = p + 46 + nl, qe = q + xl; q + 4 <= qe;) {   // zip64 sizes and offset
        const id = u16(cd, q), len = u16(cd, q + 2); let r = q + 4;
        if (id === 1) { if (ent.usize === 0xFFFFFFFF) { ent.usize = u64(cd, r); r += 8; } if (ent.csize === 0xFFFFFFFF) { ent.csize = u64(cd, r); r += 8; } if (ent.lho === 0xFFFFFFFF) ent.lho = u64(cd, r); }
        q += 4 + len;
      }
      out.set(ent.name.replace(/\\/g, '/').toLowerCase(), ent);
      p += 46 + nl + xl + cl;
    }
    return out;
  }
  async function entryStream(src, ent, onBytes) {
    const h = await src.read(ent.lho, ent.lho + 30);
    if (u32(h, 0) !== 0x04034b50) throw new Error('The workbook is damaged (' + ent.name + ').');
    const start = ent.lho + 30 + u16(h, 26) + u16(h, 28), end = start + ent.csize; let pos = start;
    const raw = new ReadableStream({ async pull(c) { if (pos >= end) { c.close(); return; } const n = Math.min(end, pos + CHUNK); c.enqueue(await src.read(pos, n)); pos = n; if (onBytes) onBytes((pos - start) / Math.max(1, ent.csize)); } });
    if (ent.method === 0) return raw;
    if (ent.method === 8) return raw.pipeThrough(new DecompressionStream('deflate-raw'));
    throw new Error('The workbook uses a compression the page can’t read (' + ent.method + ').');
  }
  async function entryText(src, ent) {
    const r = (await entryStream(src, ent)).pipeThrough(new TextDecoderStream()).getReader(); let s = '';
    for (;;) { const { done, value } = await r.read(); if (done) return s; s += value; }
  }

  /* ---- XML bits ---- */
  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] != null ? ENT[e] : m))
    .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const attrs = s => { const o = {}; s.replace(/([\w:]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (m, k, a, b) => { o[k] = decode(a != null ? a : b); return ''; }); return o; };
  /* the text of a shared or inline string: every <t>, leaving out phonetic runs */
  const richText = x => { let s = ''; x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g, (m, t) => { if (t) s += decode(t); return ''; }); return s; };
  const colNum = letters => { let n = 0; for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64; return n - 1; };
  X.colName = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  /* ---- dates: which cell styles show a date, a time or both ---- */
  const BUILTIN = { 14: 'd', 15: 'd', 16: 'd', 17: 'd', 18: 't', 19: 't', 20: 't', 21: 't', 22: 'dt', 45: 't', 46: 't', 47: 't' };
  for (let i = 27; i <= 36; i++) BUILTIN[i] = 'd'; for (let i = 50; i <= 58; i++) BUILTIN[i] = 'd';
  X.fmtKind = function (code) {
    if (!code) return '';
    const s = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/_.|\*./g, '').replace(/\[(?!h\]|hh\]|m\]|mm\]|s\]|ss\])[^\]]*\]/gi, '').toLowerCase().split(';')[0];
    if (/general|^[@0#?.,%e+\- ]*$/.test(s)) return '';
    const d = /[dy]/.test(s), t = /[hs]/.test(s);
    return d && t ? 'dt' : d ? 'd' : t ? 't' : /m/.test(s) ? 'd' : '';
  };
  const pad = n => String(n).padStart(2, '0');
  X.serialToText = function (x, kind, d1904) {
    if (!isFinite(x)) return String(x);
    if (kind === 't' && x < 1) { const s = Math.round(x * 86400); return pad(Math.floor(s / 3600) % 24) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60); }
    let ms = Math.round(((d1904 ? x + 1462 : x) - 25569) * 86400) * 1000;
    if (!d1904 && x < 60) ms += 86400000;   // Excel counts a 29 February 1900 that never was
    const iso = new Date(ms).toISOString();
    return kind === 'd' && Math.abs(x - Math.round(x)) < 1e-9 ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 19);
  };
  /* a number as Excel shows it with General: at most 15 significant digits */
  X.numText = function (v) { const x = Number(v); if (!isFinite(x)) return v; if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x); return String(parseFloat(x.toPrecision(15))); };

  /* ---- open a workbook: its sheets, shared strings and date styles ---- */
  X.open = async function (src) {
    const dir = await zipDir(src), get = p => dir.get(p.toLowerCase());
    const text = async p => { const e = get(p); return e ? entryText(src, e) : null; };
    const resolve = (base, t) => { if (t[0] === '/') return t.slice(1); const parts = (base + t).split('/'), out = []; parts.forEach(x => { if (x === '..') out.pop(); else if (x !== '.') out.push(x); }); return out.join('/'); };
    const relsOf = async (path) => { const i = path.lastIndexOf('/'), base = path.slice(0, i + 1), x = await text(base + '_rels/' + path.slice(i + 1) + '.rels'); const m = {}; if (x) x.replace(/<Relationship\b([^>]*)\/?>/g, (z, a) => { const r = attrs(a); m[r.Id] = { target: resolve(base, r.Target || ''), type: (r.Type || '').split('/').pop() }; return ''; }); return m; };
    const top = await relsOf('');
    let wbPath = 'xl/workbook.xml'; Object.values(top).forEach(r => { if (r.type === 'officeDocument') wbPath = r.target; });
    const wb = await text(wbPath);
    if (!wb) throw new Error(get('word/document.xml') ? 'That is a Word document, not a workbook.' : get('ppt/presentation.xml') ? 'That is a PowerPoint file, not a workbook.' : 'This zip file isn’t an Excel workbook (it has no workbook.xml).');
    const rels = await relsOf(wbPath);
    const pr = /<workbookPr\b([^>]*)/.exec(wb), d1904 = !!(pr && /date1904\s*=\s*["'](1|true)["']/i.test(pr[1]));
    const sheets = []; wb.replace(/<sheet\b([^>]*?)\/?>/g, (m, a) => { const s = attrs(a), r = rels[s['r:id']] || {}; sheets.push({ name: s.name || 'Sheet', state: s.state || 'visible', path: r.target || '', type: r.type || '' }); return ''; });
    const relOf = t => Object.values(rels).find(r => r.type === t);
    const book = { src, dir, d1904, sheets, sst: null, styles: [], hasStyles: false };
    const sx = relOf('styles') && await text(relOf('styles').target);
    if (sx) {
      const fm = {}; sx.replace(/<numFmt\b([^>]*?)\/?>/g, (m, a) => { const f = attrs(a); fm[f.numFmtId] = f.formatCode; return ''; });
      const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(sx);
      if (xfs) xfs[1].replace(/<xf\b([^>]*?)(?:\/>|>)/g, (m, a) => { const id = +(attrs(a).numFmtId || 0); book.styles.push(fm[id] != null ? X.fmtKind(fm[id]) : BUILTIN[id] || ''); return ''; });
    }
    const ss = relOf('sharedStrings');
    book.sstPath = ss ? ss.target : get('xl/sharedStrings.xml') ? 'xl/sharedStrings.xml' : null;
    book.text = text; book.get = get;
    return book;
  };
  async function sharedStrings(book) {
    if (book.sst) return book.sst;
    book.sst = [];
    const x = book.sstPath && await book.text(book.sstPath);
    if (x) x.replace(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g, (m, inner) => { book.sst.push(inner ? richText(inner) : ''); return ''; });
    return book.sst;
  }

  /* ---- read one sheet: o = { header (bool), headerRow (row number, 0 = the first row with a value), limit, progress(f),
     onHeader(names, kinds), onBatch(batch) ('stop' to stop) }. Batches carry rowNos: the rows' numbers in Excel. ---- */
  X.read = async function (book, index, o) {
    const sh = book.sheets[index]; if (!sh) throw new Error('The workbook has no sheet ' + (index + 1) + '.');
    if (sh.type && sh.type !== 'worksheet') throw new Error('“' + sh.name + '” is a ' + (sh.type === 'chartsheet' ? 'chart' : sh.type) + ' sheet, with no cells to read.');
    const ent = book.get(sh.path); if (!ent) throw new Error('The workbook is missing the sheet “' + sh.name + '”.');
    const sst = await sharedStrings(book), styles = book.styles, d1904 = book.d1904;
    const info = { sheet: sh.name, dimension: '', rows: 0, blankRows: 0, aboveHeader: 0, headerRow: 0, extraCells: 0, extraEx: [], formulas: 0, noValue: 0, noValueEx: [], merged: 0, dateCells: 0, stopped: false, cutText: 0 };
    let names = null, width = 0, off = 0, batch = null, sent = 0, stop = false, told = false, pending = [], dimW = 0, lastRow = 0;
    const newBatch = () => { batch = { n: 0, cols: Array.from({ length: width }, () => []), rowNos: [] }; };
    const flush = async () => { if (batch && batch.n) { const b = batch; newBatch(); if ((await o.onBatch(b)) === 'stop') { stop = true; told = true; } } };
    const parseRow = (attr, body) => {
      const rm = /\br="(\d+)"/.exec(attr), r = rm ? +rm[1] : lastRow + 1; lastRow = r;
      const cells = []; let prev = -1;
      if (body) body.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (m, a, inner) => {
        const ref = /\br="([A-Z]+)\d*"/.exec(a), col = ref ? colNum(ref[1]) : prev + 1; prev = col;
        const t = (/\bt="(\w+)"/.exec(a) || [])[1], s = +((/\bs="(\d+)"/.exec(a) || [])[1] || 0);
        let v = null; const vm = inner && /<v>([\s\S]*?)<\/v>/.exec(inner), f = inner && /<f\b/.test(inner);
        if (f) info.formulas++;
        if (t === 's') v = vm ? (sst[+vm[1]] != null ? sst[+vm[1]] : '') : null;
        else if (t === 'inlineStr') { const im = inner && /<is>([\s\S]*?)<\/is>/.exec(inner); v = im ? richText(im[1]) : ''; }
        else if (t === 'str' || t === 'e') v = vm ? decode(vm[1]) : null;
        else if (t === 'b') v = vm ? (vm[1].trim() === '1' ? 'TRUE' : 'FALSE') : null;
        else if (t === 'd') v = vm ? vm[1].replace('T', ' ').replace(/(\.\d+)?Z?$/, '') : null;
        else if (vm && vm[1].trim() !== '') { const k = styles[s] || ''; if (k) { v = X.serialToText(Number(vm[1]), k, d1904); info.dateCells++; } else v = X.numText(vm[1]); }
        if (v === null && f) { info.noValue++; if (info.noValueEx.length < 5) info.noValueEx.push({ row: r, v: X.colName(col) + r }); }
        if (v !== null) cells.push([col, v]);
        return '';
      });
      return { r, cells };
    };
    const startHeader = (rows) => {   // names and width, from the header row (a table may start in a later column) or (no header) the widest of the first rows
      if (o.header) { const h = rows[0]; let w = 0; off = Infinity; h.cells.forEach(([c, v]) => { if (String(v).trim() !== '') { if (c + 1 > w) w = c + 1; if (c < off) off = c; } }); if (!w) off = 0; width = Math.min(w - off, X.MAX_COLS); names = Array.from({ length: width }, () => ''); h.cells.forEach(([c, v]) => { if (c >= off && c - off < width) names[c - off] = String(v); }); info.headerRow = h.r; }
      else { let w = dimW; rows.forEach(x => x.cells.forEach(([c]) => { if (c + 1 > w) w = c + 1; })); width = Math.min(w, X.MAX_COLS); names = Array.from({ length: width }, (_, i) => X.colName(i)); }
      o.onHeader(names, names.map(() => 'text')); newBatch();
    };
    const addRow = async x => {
      let any = false; const vals = new Array(width).fill(null);
      x.cells.forEach(([c, v]) => { if (c >= off && c - off < width) { vals[c - off] = v; if (v !== '') any = true; } else if (v !== '') { info.extraCells++; if (info.extraEx.length < 5) info.extraEx.push({ row: x.r, v: X.colName(c) + x.r + ': ' + String(v).slice(0, 40) }); } });
      if (!any) { info.blankRows++; return; }
      for (let c = 0; c < width; c++) batch.cols[c].push(vals[c]);
      batch.rowNos.push(x.r); batch.n++; info.rows++; sent++;
      if (batch.n >= BATCH) await flush();
      if (o.limit != null && sent >= o.limit) { stop = true; info.stopped = true; }
    };
    const onRow = async x => {
      if (names) return addRow(x);
      const has = x.cells.some(([, v]) => String(v).trim() !== '');
      if (o.header) {
        if ((o.headerRow && x.r < o.headerRow) || (!o.headerRow && !has)) { if (has) info.aboveHeader++; return; }
        startHeader([x]); return;
      }
      pending.push(x); if (pending.length >= 200) { startHeader(pending); const p = pending; pending = []; for (const y of p) { if (stop) break; await addRow(y); } }
    };
    const reader = (await entryStream(book.src, ent, f => o.progress && o.progress(f))).pipeThrough(new TextDecoderStream()).getReader();
    let buf = '', inData = false, tail = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buf += value;
      if (!inData) {
        const dm = /<dimension\b[^>]*\bref="([A-Z]+\d+)(?::([A-Z]+)\d+)?"/.exec(buf);
        if (dm) { info.dimension = dm[0].replace(/^.*ref="/, '').replace(/"$/, ''); const last = dm[2] || /[A-Z]+/.exec(dm[1])[0]; dimW = colNum(last) + 1; }
        const sd = buf.indexOf('<sheetData'); if (sd >= 0) { const gt = buf.indexOf('>', sd); if (gt >= 0) { inData = true; if (buf[gt - 1] === '/') { tail = buf.slice(gt + 1); buf = ''; inData = 'done'; } else buf = buf.slice(gt + 1); } }
      }
      if (inData === true) {
        let p = 0;
        for (;;) {
          const i = buf.indexOf('<row', p);
          const endData = buf.indexOf('</sheetData>', p);
          if (endData >= 0 && (i < 0 || endData < i)) { tail = buf.slice(endData); buf = ''; inData = 'done'; break; }
          if (i < 0) { const lt = buf.lastIndexOf('<'); p = lt >= p ? lt : buf.length; break; }   // keep a tag cut in two by the chunk
          const gt = buf.indexOf('>', i); if (gt < 0) { p = i; break; }
          let body = null, next;
          if (buf[gt - 1] === '/') next = gt + 1;
          else { const e = buf.indexOf('</row>', gt); if (e < 0) { p = i; break; } body = buf.slice(gt + 1, e); next = e + 6; }
          await onRow(parseRow(buf.slice(i + 4, gt), body)); p = next;
          if (stop) break;
        }
        if (inData === true) buf = buf.slice(p);
      } else if (inData === 'done' && value && tail.length < 8 * CHUNK) tail += value;
      if (stop || done) { if (!done) { info.stopped = true; try { await reader.cancel(); } catch (e) { } } break; }
    }
    if (!names) { if (pending.length || !o.header) startHeader(pending.length ? pending : [{ r: 0, cells: [] }]); else { names = []; o.onHeader([], []); newBatch(); } for (const y of pending) { if (stop) break; await addRow(y); } }
    if (!told) await flush();
    info.merged = (tail.match(/<mergeCell\b/g) || []).length;
    info.names = names;
    return info;
  };

  /* ---- write: one sheet, a bold header row that stays in view, numbers as numbers ---- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (crc, b) => { let c = crc ^ 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const xesc = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const PLAIN_NUM = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,15})?$/;
  X.writer = function (names, sheetName) {
    const enc = new TextEncoder(), parts = []; let str = '', crc = 0, size = 0, rows = 0, dropped = 0, cut = 0;
    const width = Math.min(names.length, X.MAX_COLS);
    const push = s => { str += s; if (str.length > CHUNK) spill(); };
    const spill = () => { if (!str) return; const b = enc.encode(str); crc = crc32(crc, b); size += b.length; parts.push(b); str = ''; };
    const cell = (v, ref, head) => {
      if (v === null || v === undefined || v === '') return '';
      if (typeof v === 'boolean') return '<c r="' + ref + '" t="b"><v>' + (v ? 1 : 0) + '</v></c>';
      if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"><v>' + v + '</v></c>';
      if (typeof v === 'bigint' || (!head && typeof v === 'string' && PLAIN_NUM.test(v) && !/^-?0\d/.test(v) && v !== '-0' && v.replace(/\D/g, '').replace(/^0+/, '').length <= 15)) return '<c r="' + ref + '"><v>' + String(v) + '</v></c>';
      let s = String(v); if (s.length > X.MAX_TEXT) { s = s.slice(0, X.MAX_TEXT); cut++; }
      return '<c r="' + ref + '"' + (head ? ' s="1"' : '') + ' t="inlineStr"><is><t xml:space="preserve">' + xesc(s) + '</t></is></c>';
    };
    const cols = Array.from({ length: width }, (_, i) => X.colName(i));
    const row = (vals, head) => { rows++; let s = '<row r="' + rows + '">'; for (let i = 0; i < width; i++) s += cell(vals[i], cols[i] + rows, head); push(s + '</row>'); };
    push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>');
    row(names, true);
    return {
      add(vals) { if (rows >= X.MAX_ROWS) { dropped++; return false; } row(vals, false); return true; },
      get rows() { return rows - 1; }, get dropped() { return dropped; }, get cut() { return cut; }, wide: names.length > X.MAX_COLS,
      async finish() {
        push('</sheetData></worksheet>'); spill();
        const name = xesc(String(sheetName || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1');
        const files = [
          ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
          ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
          ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="' + name + '" sheetId="1" r:id="rId1"/></sheets></workbook>'],
          ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
          ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>']
        ].map(([n, t]) => { const b = enc.encode(t); return { name: n, parts: [b], crc: crc32(0, b), size: b.length }; });
        files.push({ name: 'xl/worksheets/sheet1.xml', parts, crc, size });
        return X.zip(files);
      }
    };
  };
  /* files: [{name, parts: [Uint8Array], crc, size}] -> Blob; the big ones deflated where the browser can */
  X.zip = async function (files) {
    const enc = new TextEncoder(), out = [], central = []; let off = 0;
    const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const hdr = (n) => new DataView(new ArrayBuffer(n));
    for (const f of files) {
      let data = new Blob(f.parts), method = 0;
      if (f.size > 1024 && typeof CompressionStream === 'function') { data = await new Response(data.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob(); method = 8; }
      if (data.size > 0xFFFFFFF0 || off > 0xFFFFFFF0) throw new Error('Too large for one .xlsx file. Download a CSV instead.');
      const name = enc.encode(f.name), L = hdr(30);
      L.setUint32(0, 0x04034b50, true); L.setUint16(4, 20, true); L.setUint16(6, 0x0800, true); L.setUint16(8, method, true); L.setUint16(10, time, true); L.setUint16(12, date, true);
      L.setUint32(14, f.crc, true); L.setUint32(18, data.size, true); L.setUint32(22, f.size, true); L.setUint16(26, name.length, true); L.setUint16(28, 0, true);
      out.push(L.buffer, name, data);
      const C = hdr(46);
      C.setUint32(0, 0x02014b50, true); C.setUint16(4, 20, true); C.setUint16(6, 20, true); C.setUint16(8, 0x0800, true); C.setUint16(10, method, true); C.setUint16(12, time, true); C.setUint16(14, date, true);
      C.setUint32(16, f.crc, true); C.setUint32(20, data.size, true); C.setUint32(24, f.size, true); C.setUint16(28, name.length, true); C.setUint32(42, off, true);
      central.push(C.buffer, name);
      off += 30 + name.length + data.size;
    }
    const cdSize = central.reduce((a, x) => a + x.byteLength, 0), E = hdr(22);
    E.setUint32(0, 0x06054b50, true); E.setUint16(8, files.length, true); E.setUint16(10, files.length, true); E.setUint32(12, cdSize, true); E.setUint32(16, off, true);
    return new Blob(out.concat(central, [E.buffer]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  };

  root.DFR_XLSX = X;
})(typeof window !== 'undefined' ? window : globalThis);
