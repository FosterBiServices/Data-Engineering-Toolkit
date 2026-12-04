/* Data Notebook: a column of steps over one file read in the browser. Each step gets the rows the steps above it leave
   (Filter rows, Choose columns), and one read of the file feeds every step that needs running. Only the read options are
   saved (dnb.cfg); the file and the steps are never saved. */
(function () {
  'use strict';
  const S = window.DE_SUITE, R = window.DFR_READ, F = window.DFR, XL = window.DFR_XLSX, ST = window.DNB_STEPS, $ = S.$, esc = S.esc;
  const store = S.store('dnb.');
  const BLANK = { limit: '0', sep: '', encoding: '', header: true, xrow: '' };
  const num = n => Number(n).toLocaleString('en-US');
  const plural = (n, one, many) => num(n) + ' ' + (n === 1 ? one : (many || one + 's'));
  let cfg, D = null, base = null, res = null, busy = false, stopReq = false, interrupt = false, again = false;
  let cells = [], seq = 0, touched = false, runTimer = null;

  /* ---- read options ---- */
  function load() {
    const s = store.get('cfg', null), o = s && typeof s === 'object' ? s : {};
    cfg = Object.assign({}, BLANK);
    if (['0', '100000', '1000000', '10000000'].indexOf(o.limit) >= 0) cfg.limit = o.limit;
    if (['', ',', ';', 'tab', '|'].indexOf(o.sep) >= 0) cfg.sep = o.sep;
    if (['', 'utf-8', 'windows-1252', 'utf-16le'].indexOf(o.encoding) >= 0) cfg.encoding = o.encoding;
    if (typeof o.header === 'boolean') cfg.header = o.header;
    if (/^[1-9]\d{0,6}$/.test(String(o.xrow))) cfg.xrow = String(o.xrow);
    return !s && !store.get('blank', false);
  }
  const save = () => { store.set('cfg', cfg); store.del('blank'); };
  const fill = () => document.querySelectorAll('[data-k]').forEach(el => { const v = cfg[el.dataset.k]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; });
  $('opts').addEventListener('change', e => {
    const el = e.target; if (!el.dataset.k) return;
    const k = el.dataset.k;
    if (k === 'xrow') { const n = parseInt(el.value, 10); cfg.xrow = n >= 1 ? String(n) : ''; el.value = cfg.xrow; }
    else cfg[k] = el.type === 'checkbox' ? el.checked : el.value;
    save();
    if (D && (k === 'limit' || (D.kind === 'csv' && k !== 'xrow') || (D.kind === 'xlsx' && (k === 'header' || k === 'xrow')))) reopen();
  });
  $('optsBtn').addEventListener('click', () => { const o = $('opts'); o.hidden = !o.hidden; $('optsBtn').setAttribute('aria-expanded', String(!o.hidden)); });

  /* ---- sources ---- */
  const fileSrc = (f, path) => ({ name: f.name, path: path || f.name, size: f.size, file: f, read: async (a, b) => new Uint8Array(await f.slice(a, b).arrayBuffer()) });
  const bytesSrc = (name, bytes) => ({ name, path: name, size: bytes.length, read: async (a, b) => bytes.subarray(a, b) });
  const fmtBytes = n => (n < 1024 ? n + ' bytes' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');
  async function looksParquet(src) { if (src.size < 12) return false; const h = await src.read(0, 4); return String.fromCharCode.apply(null, h) === 'PAR1'; }

  async function openFile(f) {
    const src = fileSrc(f), ext = (/\.[^.]+$/.exec(f.name) || [''])[0].toLowerCase();
    if (ext === '.xls' || ext === '.xlsb') return fail((ext === '.xls' ? 'Excel 97-2003 files (.xls)' : 'Excel binary workbooks (.xlsb)') + ' can’t be read here. In Excel, use File > Save As > Excel Workbook (.xlsx), then open that.');
    if (ext === '.xlsx' || ext === '.xlsm') { let book; try { book = await XL.open(src); } catch (e) { return fail(e.message); } if (!book.sheets.length) return fail('The workbook has no sheets.'); return setData(xlsxData(src, book)); }
    if (/^\.(json|jsonl|avro|orc|zip|gz)$/.test(ext)) return fail('The page reads CSV and text files, Parquet and Delta tables. ' + ext + ' files can’t be opened here.');
    if (ext === '.crc' || f.name === '_last_checkpoint') return fail('That file is part of a Delta table. Choose the table’s folder instead (Open folder).');
    if (await looksParquet(src)) return setData(parquetData(src));
    if (ext === '.parquet' || ext === '.pq') return fail('This file ends in ' + ext + ' but isn’t Parquet (it doesn’t start with PAR1).');
    setData(csvData(src));
  }
  function csvData(src) {
    return {
      kind: 'csv', name: src.name, size: src.size, what: 'CSV / text', src,
      async read(o) {
        let names = null;
        const info = await R.csvRead(src, {
          sep: cfg.sep === 'tab' ? '\t' : cfg.sep, header: cfg.header, encoding: cfg.encoding, limit: o.limit, progress: o.progress,
          onHeader: n => { names = n; o.onHeader(n, n.map(() => 'text')); },
          onBatch: b => o.onBatch(b)
        });
        if (!names) o.onHeader([], []);
        this.csv = info; return { csv: info };
      }
    };
  }
  function xlsxData(src, book) {
    const sel = $('xlSheet'), first = book.sheets.findIndex(s => s.state === 'visible' && (!s.type || s.type === 'worksheet'));
    sel.innerHTML = book.sheets.map((s, i) => '<option value="' + i + '"' + (s.type && s.type !== 'worksheet' ? ' disabled' : '') + '>' + esc(s.name) + (s.state !== 'visible' ? ' (hidden)' : '') + (s.type === 'chartsheet' ? ' (chart)' : '') + '</option>').join('');
    const data = {
      kind: 'xlsx', name: src.name, size: src.size, what: 'Excel workbook', src, book, sheet: Math.max(0, first),
      async read(o) {
        const info = await XL.read(book, this.sheet, { header: cfg.header, headerRow: +cfg.xrow || 0, limit: o.limit, progress: o.progress, onHeader: o.onHeader, onBatch: o.onBatch });
        this.xl = info; return { xlsx: info };
      }
    };
    sel.value = String(data.sheet); sel.onchange = () => { data.sheet = +sel.value; reopen(); };
    return data;
  }
  function parquetData(src) {
    return {
      kind: 'parquet', name: src.name, size: src.size, what: 'Parquet', src, typed: true,
      async read(o) {
        const m = this.meta || (this.meta = await R.parquetMeta(src)), cols = R.parquetColumns(m);
        o.onHeader(cols.map(c => c.name), cols.map(c => c.kind));
        const groups = m.rowGroups.length || 1;
        await R.parquetRead(src, m, { cols, limit: o.limit, onBatch: (b, at) => { o.progress && o.progress((at.group + 0.5) / groups); return o.onBatch(b); } });
        return {};
      }
    };
  }
  function openFolder(entries, rootName) {
    entries = entries.filter(e => !/(^|\/)(\.|__MACOSX)/.test(e.path));
    const roots = new Set(); entries.forEach(e => { const i = e.path.indexOf('_delta_log/'); if (i >= 0 && (i === 0 || e.path[i - 1] === '/')) roots.add(e.path.slice(0, i)); });
    const tables = Array.from(roots).sort();
    const sel = $('deltaTable'), lab = sel.closest('[data-only]');
    if (tables.length > 1) {
      sel.innerHTML = tables.map(t => '<option value="' + esc(t) + '">' + esc(t.replace(/\/$/, '') || '(this folder)') + '</option>').join('');
      lab.hidden = false; sel.onchange = () => openDelta(entries, sel.value, rootName);
    } else lab.hidden = true;
    if (tables.length) return openDelta(entries, tables[0], rootName);
    const pq = entries.filter(e => /\.(parquet|pq)$/i.test(e.path) && !/(^|\/)_/.test(e.path.replace(/[^/]*$/, '')) && !/^_/.test(e.path.split('/').pop()));
    if (pq.length) return setData(pqFolderData(pq, rootName));
    const csv = entries.filter(e => /\.(csv|txt|tsv)$/i.test(e.path));
    if (csv.length === 1) return openFile(csv[0].file);
    fail('That folder has no Delta log (_delta_log) and no Parquet files.' + (csv.length ? ' It has ' + csv.length + ' CSV files: open them one at a time with Open file.' : ''));
  }
  function openDelta(entries, prefix, rootName) {
    const files = entries.filter(e => e.path.indexOf(prefix) === 0).map(e => fileSrc(e.file, e.path.slice(prefix.length)));
    const d = R.deltaOpen(files);
    if (!d) return fail('The Delta log in that folder is empty.');
    const tname = (prefix.replace(/\/$/, '').split('/').pop()) || rootName || 'Delta table';
    const vsel = $('deltaVersion'), vs = []; const minV = Math.min(...[...d.logs.keys(), ...d.cps.keys()]);
    for (let v = d.latest; v >= minV; v--) vs.push(v);
    vsel.innerHTML = vs.map(v => '<option value="' + v + '">' + (v === d.latest ? 'Latest (' + v + ')' : 'Version ' + v) + '</option>').join('');
    vsel.closest('[data-only]').hidden = false;
    vsel.onchange = () => { data.version = +vsel.value; reopen(); };
    const data = {
      kind: 'delta', name: tname, what: 'Delta table', delta: d, version: d.latest, typed: true,
      size: files.reduce((a, f) => a + f.size, 0),
      async read(o) {
        const snap = this.snap && this.snap.version === this.version ? this.snap : (this.snap = await R.deltaSnapshot(d, this.version));
        const cols = R.deltaColumns(snap); o.onHeader(cols.map(c => c.name), cols.map(c => c.kind));
        const r = await R.deltaRead(d, snap, { limit: o.limit, onBatch: b => o.onBatch(b), onFile: (i, n) => o.progress && o.progress(i / Math.max(1, n)) });
        this.deleted = r.deleted; return { delta: snap };
      }
    };
    setData(data);
  }
  function pqFolderData(list, rootName) {
    const files = list.map(e => fileSrc(e.file, e.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
    const common = files.length ? files[0].path.split('/').slice(0, -1) : [];
    files.forEach(f => { const p = f.path.split('/').slice(0, -1); let k = 0; while (k < common.length && common[k] === p[k]) k++; common.length = k; });
    const partsOf = f => f.path.split('/').slice(common.length, -1).map(s => /^([^=]+)=(.*)$/.exec(s)).filter(Boolean).map(m => [decodeURIComponent(m[1]), decodeURIComponent(m[2])]);
    return {
      kind: 'pqfolder', name: (common[common.length - 1] || rootName || 'folder') + ' (' + files.length + ' Parquet file' + (files.length > 1 ? 's' : '') + ')', what: 'Folder of Parquet files', files, typed: true,
      size: files.reduce((a, f) => a + f.size, 0),
      async read(o) {
        if (!this.metas) { this.metas = []; for (const f of files) this.metas.push(await R.parquetMeta(f)); }
        const names = [], kinds = [], add = (n, k) => { if (names.indexOf(n) < 0) { names.push(n); kinds.push(k); } };
        this.metas.forEach(m => R.parquetColumns(m).forEach(c => add(c.name, c.kind)));
        const pnames = []; files.forEach(f => partsOf(f).forEach(([k]) => { if (pnames.indexOf(k) < 0 && names.indexOf(k) < 0) pnames.push(k); }));
        pnames.forEach(k => add(k, 'text'));
        o.onHeader(names, kinds);
        let sent = 0, stop = false;
        for (let i = 0; i < files.length && !stop; i++) {
          o.progress && o.progress(i / files.length);
          const m = this.metas[i], cols = R.parquetColumns(m), idx = names.map(n => cols.findIndex(c => c.name === n)), parts = Object.fromEntries(partsOf(files[i]));
          const left = o.limit ? o.limit - sent : null; if (left !== null && left <= 0) break;
          sent += await R.parquetRead(files[i], m, { cols, limit: left, onBatch: async b => {
            const out = { n: b.n, cols: names.map((n, ci) => (idx[ci] >= 0 ? b.cols[idx[ci]] : new Array(b.n).fill(parts[n] != null ? parts[n] : null))) };
            if ((await o.onBatch(out)) === 'stop') { stop = true; return 'stop'; }
          } });
        }
        return {};
      }
    };
  }

  /* ---- the file card ---- */
  function fail(msg) { busyOn(false); $('status').innerHTML = S.msg('err', esc(msg)); }
  function busyOn(on, label) {
    busy = on; $('progress').hidden = !on;
    if (on) { $('progBar').style.width = '0%'; $('progText').textContent = label || 'Reading…'; }
  }
  function drawCard() {
    $('empty').hidden = !!D; $('runAll').hidden = !D;
    $('exampleBanner').hidden = !(D && D.example);
    if (!D) { $('fcName').textContent = 'No file open'; $('fcMeta').textContent = 'Open a CSV, an Excel workbook, a Parquet file or a Delta table folder, or drop one anywhere on the page.'; drawSide(); return; }
    $('fcName').textContent = D.name;
    const m = [D.what + (D.kind === 'delta' ? ', version ' + D.version : D.kind === 'xlsx' ? ', sheet “' + D.book.sheets[D.sheet].name + '”' : ''), fmtBytes(D.size)];
    if (res) { m.push(plural(res.rows, 'row') + (res.limited ? ' (the first ' + num(res.rows) + ' only)' : '')); m.push(plural(res.cols.length, 'column')); if (D.kind === 'delta' && D.deleted) m.push(num(D.deleted) + ' deleted rows left out'); m.push('read in ' + (res.ms / 1000).toFixed(1) + ' s'); }
    $('fcMeta').textContent = m.join(' · ');
    drawSide();
  }
  function setData(d) {
    if (busy) { interrupt = true; stopReq = true; }
    D = d; res = null; base = null; side.open = {}; $('status').innerHTML = ''; $('clearDone').hidden = true;   // "Cleared" is old news once a file is open
    document.querySelectorAll('[data-only]').forEach(el => { const k = el.dataset.only.split(' '); if (k[0] !== 'delta' && k[0] !== 'tables') el.hidden = k.indexOf(d.kind) < 0; });
    if (d.kind !== 'delta') { $('deltaVersion').closest('[data-only]').hidden = true; $('deltaTable').closest('[data-only]').hidden = true; }
    $('deltaOpts').hidden = d.kind !== 'delta' && d.kind !== 'xlsx';
    cells = defaults(!!d.example); touched = false;   // a new file starts clean (owner, Dec 2026); another sheet or Delta version keeps the steps (reopen)
    clearFrom(0);
    drawCard(); renderAll(); runSoon(0);
  }
  function reopen() { if (!D) return; res = null; base = null; clearFrom(0); renderAll(); runSoon(0); }

  /* ---- steps: those that look at the data (here) and those that change it (nb_steps.js) ---- */
  const ISNUM = k => ['integer', 'number', 'decimal'].indexOf(k) >= 0;
  const OPS = ST.OPS, NOVAL = ST.NOVAL;
  const opLabel = op => (OPS.find(o => o[0] === op) || [0, op])[1];
  const T = {
    rows: { label: 'Show rows', hint: 'The rows as they are at this point, from any row.', blank: () => ({ n: 20, from: 1 }) },
    check: { label: 'Check columns', hint: 'Missing values, types, ranges and things worth a look, per column, with fixes.', blank: () => ({ lv: ['high', 'medium', 'info'] }) },
    sum: { label: 'Summarize', hint: 'Totals by group: rows, sum, average, distinct, smallest, largest.', blank: () => ({ group: [], m: [{ fn: 'count', col: '' }] }) },
    key: { label: 'Check a key', hint: 'Which values of a key column (or columns) are used more than once.', blank: () => ({ cols: [] }) },
    about: { label: 'About the file', hint: 'How the file is built: Parquet footer, Delta history, CSV encoding, Excel sheets.', blank: () => ({}) },
    note: { label: 'Note', hint: 'Your own words, to explain what the steps do.', blank: () => ({ text: '', edit: true }) }
  };
  const isCh = type => ST.isChange(type);
  const DEF = type => T[type] || ST.DEFS[type];
  const label = type => DEF(type).label;
  const MENU = [['Look at the data', ['rows', 'check', 'sum', 'key', 'about', 'note']]].concat(['Rows', 'Columns', 'Clean values'].map(g => ['Change ' + g.toLowerCase(), ST.ORDER.filter(t => ST.DEFS[t].group === g)]));
  const newCell = (type, o) => Object.assign({ id: ++seq, type, out: null, err: null, fold: false }, DEF(type).blank(), o || {});
  function defaults(example) {
    if (example) return [
      newCell('note', { text: 'An example orders file with a few problems put in it. The side panel has its schema and a profile of every column. Each step works on what the steps above it leave; change one and it runs again. Add steps with + Add step: Check columns finds problems and fixes them, and once a step changes the data the Result at the bottom shows it, ready to download.', edit: false }),
      newCell('rows', { n: 10 }),
      newCell('sum', { group: ['Sales Region'], m: [{ fn: 'count', col: '' }, { fn: 'sum', col: 'Amount' }] })
    ];
    return [newCell('rows')];
  }
  /* the columns a step sees: the file's, through every change step above it */
  const baseCols = () => (base ? base.names.map((name, i) => ({ name, kind: base.kinds[i], src: i })) : []);
  const colsAt = k => (base ? ST.through(cells.slice(0, k), baseCols()).cols : []);
  const active = c => (c.type === 'filter' ? ST.filterReady(c) : c.type === 'cols' ? c.keep.length > 0 : c.type === 'rename' ? Object.values(c.to).some(v => v) : true);
  const shapedAbove = k => cells.slice(0, k).some(c => isCh(c.type) && active(c));
  const srcRes = col => (res && col && col.src != null ? res.cols[col.src] : null);
  const isNumCol = (name, k) => { const col = colsAt(k == null ? cells.length : k).find(x => x.name === name); if (!col) return false; if (ISNUM(col.kind)) return true; const r = srcRes(col); return !!(r && /number/i.test(r.suggest)); };
  const list = (a, n) => (a.length > n ? a.slice(0, n).join(', ') + ' +' + (a.length - n) : a.join(', '));
  function heads(c) {
    switch (c.type) {
      case 'rows': return [plural(c.n, 'row')].concat(c.from > 1 ? ['from row ' + num(c.from)] : []);
      case 'filter': { const q = c.conds.filter(x => x.col); return q.slice(0, 2).map(x => x.col + ' ' + opLabel(x.op) + (NOVAL.indexOf(x.op) >= 0 ? '' : ' ' + JSON.stringify(x.val))).concat(q.length > 2 ? ['+' + (q.length - 2) + ' more'] : []).concat(q.length > 1 ? [c.join === 'any' ? 'any of them' : 'all of them'] : []); }
      case 'cols': return c.keep.length ? [c.keep.length + ' kept'] : ['all columns'];
      case 'sum': return (c.group.length ? ['by ' + c.group.join(', ')] : ['whole file']).concat(c.m.map(mLabel));
      case 'key': return c.cols.length ? [c.cols.join(' + ')] : [];
      case 'rename': { const n = Object.values(c.to).filter(v => v).length; return n ? [plural(n, 'new name')] : []; }
      case 'dedupe': return [c.cols.length ? 'by ' + list(c.cols, 3) : 'exact copies'];
      case 'split': return c.col ? [c.col + ' at ' + JSON.stringify(c.sep)] : [];
      case 'combine': return c.cols.length ? [list(c.cols, 3)] : [];
      case 'add': return c.name ? [c.name] : [];
      case 'lookup': return c.look ? [c.look.name].concat(c.bring.length ? [list(c.bring, 3)] : []) : [];
      case 'unpivot': return c.cols.length ? [list(c.cols, 3)] : [];
      default: return c.cols ? [c.cols.length ? list(c.cols, 3) : (c.type === 'trim' || c.type === 'clean' || c.type === 'same' ? 'every text column' : c.type === 'missing' ? 'every column' : '')].filter(Boolean) : [];
    }
  }
  const mLabel = m => (F.MEASURES.find(x => x[0] === m.fn) || [0, m.fn])[1] + (m.fn === 'count' ? '' : ' of ' + m.col);

  /* ---- running: one read of the file feeds every step that needs it; change steps pass the batch on, changed ---- */
  let result = { out: null, err: null };
  function runSoon(ms) { clearTimeout(runTimer); runTimer = setTimeout(runStale, ms); }
  function clearFrom(k) {   // every step from k down, and the result, must run again
    for (let j = k; j < cells.length; j++) { cells[j].out = null; cells[j].err = null; if (cells[j].type === 'same') cells[j].map = null; }
    result = { out: null, err: null };
  }
  function stale(k) {   // a step that changes the data makes every step below it stale too
    const c = cells[k]; if (!c) return; c.out = null; c.err = null;
    if (isCh(c.type)) { if (c.type === 'same') c.map = null; clearFrom(k + 1); }
  }
  const need = name => { throw new Error('There is no column “' + name + '” here.'); };
  const idxOf = (cols, name) => { const k = cols.findIndex(c => c.name === name); return k < 0 ? need(name) : k; };
  /* a consumer for one step that looks: add(batch), done(), finish() -> out */
  function consumer(c, cols, k) {
    const names = cols.map(x => x.name), kinds = cols.map(x => x.kind);
    switch (c.type) {
      case 'rows': { const got = []; return { add(b) { for (let i = 0; i < b.n; i++) { const rn = b.rowNos[i]; if (rn >= c.from && got.length < c.n) got.push({ n: rn, v: b.cols.map(x => x[i]) }); } }, done: () => got.length >= c.n, finish: () => ({ rows: got, cols, hit: c.hit }) }; }
      case 'check': { if (!shapedAbove(k) && res) return null; const p = F.profiler(names, kinds, { preview: 0 }); return { add: b => p.add(b), finish: () => ({ r: p.finish({ typed: !!D.typed, delta: D.kind === 'delta' }) }) }; }
      case 'sum': {
        const g = c.group.map(n => idxOf(cols, n)), ms = c.m.map(m => { if (m.fn !== 'count' && !m.col) throw new Error('Choose a column for ' + mLabel(m).replace(/ of $/, '') + '.'); return { fn: m.fn, col: m.fn === 'count' ? null : idxOf(cols, m.col) }; });
        const sm = F.summarize(g, ms);
        return { add: b => sm.add(b), finish: () => { const r = sm.finish(); return { r, heads: c.group.concat(c.m.map(mLabel)), kinds: g.map(i => kinds[i]).concat(ms.map(m => (['count', 'filled', 'distinct', 'sum', 'avg'].indexOf(m.fn) >= 0 ? 'number' : kinds[m.col]))), ng: g.length, sort: { k: g.length < g.length + ms.length ? g.length : 0, asc: false } }; } };
      }
      case 'key': { if (!c.cols.length) throw new Error('Pick the column or columns that make the key.'); const idx = c.cols.map(n => idxOf(cols, n)); const kc = F.keyCheck(idx); return { add: b => kc.add(b), finish: () => ({ r: kc.finish(), names: c.cols.slice() }) }; }
      default: return null;
    }
  }
  const RESULT_ROWS = 20;
  function resultCons(cols) { const got = []; let n = 0; return { add(b) { for (let i = 0; i < b.n; i++) { n++; if (got.length < RESULT_ROWS) got.push({ n: b.rowNos[i], v: b.cols.map(x => x[i]) }); } }, finish: () => ({ rows: got, n, cols }) }; }
  const ctx = () => ({ fileName: D ? D.name : '' });
  /* what this read has to do, step by step; a change step that can't run stops the plan there */
  function plan(fresh) {
    const out = []; let cols = baseCols();
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k];
      if (isCh(c.type)) {
        let rt; try { rt = ST.make(c, cols, ctx()); } catch (e) { c.err = e.message; c.out = null; blockBelow(k); return out; }
        c.err = null; out.push({ k, rt, write: !c.out, prev: [] }); cols = rt.cols; continue;
      }
      if (c.out || c.err) continue;
      if (c.type === 'check' && fresh && !shapedAbove(k)) { out.push({ k, base: true }); continue; }
      try { const cons = consumer(c, cols, k); if (cons) out.push({ k, use: true, cons }); } catch (e) { c.err = e.message; }
    }
    if (!result.out && shapedAbove(cells.length)) out.push({ k: cells.length, use: true, result: true, cons: resultCons(cols) });
    return out;
  }
  function quick() {   // steps that need no reading
    cells.forEach((c, k) => {
      if (c.out || c.err) return;
      if (c.type === 'note') c.out = { note: true };
      else if (c.type === 'about') c.out = { about: true };
      else if (c.type === 'check' && res && !shapedAbove(k)) c.out = { r: res, whole: true };
    });
  }
  async function runStale() {
    if (!D) return;
    if (busy) { interrupt = true; stopReq = true; again = true; return; }
    const fresh = !res; let P = null;
    if (!fresh) { quick(); P = plan(false); if (!P.some(p => p.use || p.write)) { renderOuts(); return; } }
    stopReq = false; interrupt = false; busyOn(true, (fresh ? 'Opening ' : 'Reading ') + D.name + '…');
    if (P) P.forEach(p => { if (p.use || p.write) markRunning(p.k, true); });
    if (fresh) cells.forEach((c, k) => { if (!c.out && !c.err) markRunning(k, true); });
    let prof = null, seen = 0, last2 = Date.now(), frac = 0; const t0 = Date.now();
    try {
      const extra = await D.read({
        limit: +cfg.limit || null,
        progress: f => { frac = f; },
        onHeader: (names, kinds) => { if (fresh) { base = { names, kinds }; prof = F.profiler(names, kinds, { preview: 0 }); P = plan(true); drawSide(); } },
        onBatch: async raw => {
          const start = seen; seen += raw.n;
          if (prof) prof.add(raw);
          if (!P) return;
          let b = { n: raw.n, cols: raw.cols, rowNos: raw.rowNos || Array.from({ length: raw.n }, (_, i) => start + i + 1) }, all = true;
          for (const p of P) {
            if (p.rt) {
              if (b.n) b = p.rt.apply(b);
              if (p.write) { all = false; for (let i = 0; i < b.n && p.prev.length < 5; i++) p.prev.push({ n: b.rowNos[i], v: b.cols.map(x => x[i]) }); }
              continue;
            }
            if (!p.use || p.done) continue;
            if (b.n) p.cons.add(b);
            if (p.cons.done && p.cons.done()) p.done = true; else all = false;
          }
          if (Date.now() - last2 > 80) { last2 = Date.now(); $('progBar').style.width = Math.min(100, Math.round(frac * 100)) + '%'; $('progText').textContent = 'Read ' + num(seen) + ' rows…'; await new Promise(r => setTimeout(r, 0)); }
          if (stopReq) return 'stop';
          if (all && !prof) return 'stop';
        }
      });
      const stopped = stopReq && !interrupt;
      if (interrupt) { busyOn(false); cells.forEach((c, k) => markRunning(k, false)); if (fresh) { res = null; } interrupt = false; again = false; runSoon(0); return; }
      if (prof) {
        res = prof.finish(Object.assign({ typed: !!D.typed, delta: D.kind === 'delta' }, extra || {}));
        res.ms = Date.now() - t0; res.stopped = stopped || !!(extra && extra.csv && extra.csv.stopped); res.limited = !!(+cfg.limit && res.rows >= +cfg.limit);
        if (D.kind === 'delta') D.deleted = D.deleted || 0;
      }
      for (const p of P || []) {
        const c = cells[p.k];
        if (p.rt) {
          if (!p.write) continue;
          c.out = Object.assign(p.rt.finish(), { prev: p.prev, cols: p.rt.cols, partial: stopped });
          if (c.out.learned && !stopped) { c.map = c.out.learned; c.groups = c.out.groups; c.out = null; clearFrom(p.k + 1); again = true; break; }   // Same spelling: now it knows the spellings, run again
          continue;
        }
        if (p.base) c.out = { r: res, whole: true };
        else if (p.result) result.out = Object.assign(p.cons.finish(), { partial: stopped });
        else if (p.use) { c.out = p.cons.finish(); c.out.partial = stopped; }
      }
      busyOn(false);
      if (fresh) quick();
      const msgs = [];
      if (stopped) msgs.push(S.msg('warn', 'Stopped after ' + num(seen) + ' rows. The results marked “stopped” cover those rows only.'));
      else if (res && res.limited) msgs.push(S.msg('warn', 'Only the first ' + num(res.rows) + ' rows were read (Read options). Choose All rows to read the whole file.'));
      $('status').innerHTML = msgs.join('');
    } catch (e) {
      busyOn(false);
      $('status').innerHTML = S.msg('err', esc(e && e.message ? e.message : String(e)));
      if (fresh) { res = null; cells.forEach(c => { if (!c.out) c.err = c.err || 'The file couldn’t be read.'; }); }
    }
    cells.forEach((c, k) => markRunning(k, false));
    drawCard();
    if (fresh) renderAll(); else renderOuts();
    if (again) { again = false; runSoon(0); }
  }
  function blockBelow(k) {
    for (let j = k + 1; j < cells.length; j++) if ((isCh(cells[j].type) || !cells[j].out) && cells[j].type !== 'note') { cells[j].out = null; cells[j].err = 'Step ' + (k + 1) + ' can’t run yet, so this step waits for it.'; }
    result = { out: null, err: 'Step ' + (k + 1) + ' can’t run yet, so there is no result.' };
  }
  /* rows reaching step k (for the counts under Show rows) */
  function rowsAt(k) { for (let j = k - 1; j >= 0; j--) { const c = cells[j]; if (isCh(c.type) && c.out) return c.out.partial ? null : c.out.rowsOut; } return res && !res.stopped ? res.rows : null; }

  /* ---- drawing ---- */
  function markRunning(k, on) { const el = document.querySelector('.cell[data-id="' + (cells[k] && cells[k].id) + '"]'); if (el) el.classList.toggle('running', on); }
  function adder(k, lastOne) { return '<div class="adder' + (lastOne ? ' last' : '') + '" data-at="' + k + '"><button type="button" class="addbtn" data-act="menu" aria-haspopup="true" aria-expanded="false">+ Add step</button></div>'; }
  function renderAll() {
    const box = $('cells');
    if (!D) { box.innerHTML = ''; return; }
    box.innerHTML = cells.map((c, k) => adder(k) + cellHtml(c, k)).join('') + adder(cells.length, true) + resultHtml();
    cells.forEach(c => { if (c.type === 'about' && c.out) fillHistory(c); });
  }
  function cellHtml(c, k) {
    return '<section class="cell ' + c.type + (c.fold ? ' folded' : '') + (c.err ? ' err' : '') + '" data-id="' + c.id + '" aria-label="Step ' + (k + 1) + ': ' + esc(label(c.type)) + '">'
      + '<div class="cell-gut"><button type="button" class="runbtn" data-act="run" aria-label="Run this step" title="Run this step"></button><span class="cno">' + (k + 1) + '</span></div>'
      + '<div class="cell-main"><div class="cell-head"><button type="button" class="cell-title" data-act="fold" aria-expanded="' + !c.fold + '">' + esc(label(c.type)) + '</button><span class="cell-sum">' + heads(c).map(h => '<span title="' + esc(h) + '">' + esc(h) + '</span>').join('') + '</span>'
      + '<span class="cell-tools">' + (c.type === 'note' ? '<button type="button" data-act="edit" aria-label="Edit the note" title="Edit">✎</button>' : '') + '<button type="button" data-act="up" aria-label="Move up" title="Move up"' + (k ? '' : ' disabled') + '>↑</button><button type="button" data-act="down" aria-label="Move down" title="Move down"' + (k < cells.length - 1 ? '' : ' disabled') + '>↓</button><button type="button" data-act="del" aria-label="Remove this step" title="Remove">×</button></span></div>'
      + '<div class="cell-form">' + formHtml(c, k) + '</div><div class="cell-out" aria-live="polite">' + outHtml(c, k) + '</div></div></section>';
  }
  const colOpts = (cols, sel, none) => (none ? '<option value="">' + esc(none) + '</option>' : '') + cols.map(x => '<option' + (x.name === sel ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + (sel && !cols.some(x => x.name === sel) ? '<option selected>' + esc(sel) + '</option>' : '');
  const chipList = (cols, picked, kind) => '<div class="chips">' + cols.map(x => '<button type="button" class="chip" data-chip="' + kind + '" data-name="' + esc(x.name) + '" aria-pressed="' + (picked.indexOf(x.name) >= 0) + '">' + esc(x.name) + '</button>').join('') + picked.filter(n => !cols.some(x => x.name === n)).map(n => '<button type="button" class="chip" data-chip="' + kind + '" data-name="' + esc(n) + '" aria-pressed="true" title="Not in this file">' + esc(n) + ' ?</button>').join('') + '</div>';
  function formHtml(c, k) {
    const cols = colsAt(k);
    switch (c.type) {
      case 'rows': return '<div class="line">Show <input type="number" min="1" max="10000" step="1" data-f="n" value="' + c.n + '" aria-label="How many rows"> rows, starting at row <input type="number" min="1" step="1" data-f="from" value="' + c.from + '" aria-label="First row"></div>';
      case 'filter': return '<div class="line">Keep rows that match <select data-f="join" aria-label="All or any"><option value="all"' + (c.join === 'all' ? ' selected' : '') + '>all</option><option value="any"' + (c.join === 'any' ? ' selected' : '') + '>any</option></select> of these:</div>'
        + c.conds.map((q, i) => '<div class="line" data-i="' + i + '"><select data-f="col" aria-label="Column">' + colOpts(cols, q.col, 'Choose a column') + '</select><select data-f="op" aria-label="How">' + OPS.map(o => '<option value="' + o[0] + '"' + (o[0] === q.op ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>'
          + (NOVAL.indexOf(q.op) >= 0 ? '' : '<input type="text" data-f="val" value="' + esc(q.val) + '" spellcheck="false" autocomplete="off" aria-label="Value" placeholder="value">') + (c.conds.length > 1 ? '<button type="button" class="x" data-act="cdel" aria-label="Remove this condition">×</button>' : '') + '</div>').join('')
        + '<div><button type="button" class="linkbtn" data-act="cadd">+ Add a condition</button></div>';
      case 'check': return '';
      case 'sum': return '<span class="lbl">Group by (none: one line for all the rows)</span>' + chipList(cols, c.group, 'group')
        + '<span class="lbl">Work out</span>' + c.m.map((m, i) => '<div class="line" data-i="' + i + '"><select data-f="fn" aria-label="What to work out">' + F.MEASURES.map(x => '<option value="' + x[0] + '"' + (x[0] === m.fn ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select>'
          + (m.fn === 'count' ? '' : '<span class="lbl">of</span><select data-f="mcol" aria-label="Column">' + colOpts(cols, m.col, 'Choose a column') + '</select>') + (c.m.length > 1 ? '<button type="button" class="x" data-act="mdel" aria-label="Remove">×</button>' : '') + '</div>').join('')
        + '<div><button type="button" class="linkbtn" data-act="madd">+ Add another</button></div>';
      case 'key': return '<span class="lbl">The column or columns that should be different on every row</span>' + chipList(cols, c.cols, 'key');
      case 'note': return c.edit ? '<textarea data-f="text" aria-label="Note" placeholder="What these steps show">' + esc(c.text) + '</textarea><div><button type="button" class="btn" data-act="done">Done</button></div>' : '';
      default: return isCh(c.type) ? chForm(c, k, cols) : '';
    }
  }
  function outHtml(c, k) {
    if (c.err) return S.msg('err', esc(c.err));
    if (c.type === 'note') return c.edit ? '' : '<div class="notetext">' + esc(c.text) + '</div>';
    if (!c.out) return '<span class="pending">' + (busy ? 'Waiting for the file…' : 'Not run yet. Select ▶ to run it.') + '</span>';
    const part = c.out.partial ? S.msg('warn', 'Stopped early: this covers only the rows read before Stop.') : '';
    switch (c.type) {
      case 'rows': return part + rowsOut(c, k);
      case 'check': return part + checkOut(c, k);
      case 'sum': return part + sumOut(c);
      case 'key': return part + keyOut(c);
      case 'about': return aboutOut(c);
      default: return isCh(c.type) ? part + chOut(c, k) : '';
    }
  }
  function renderOuts() {
    cells.forEach((c, k) => {
      const el = document.querySelector('.cell[data-id="' + c.id + '"]'); if (!el) return;
      el.querySelector('.cell-out').innerHTML = outHtml(c, k); el.classList.toggle('err', !!c.err);
      if (c.type === 'about' && c.out) fillHistory(c);
    });
    const r = $('resultCell'); if (r) r.outerHTML = resultHtml();
  }
  function renderHead(c) { const el = document.querySelector('.cell[data-id="' + c.id + '"] .cell-sum'); if (el) el.innerHTML = heads(c).map(h => '<span title="' + esc(h) + '">' + esc(h) + '</span>').join(''); }
  function renderForm(c) { const k = cells.indexOf(c), el = document.querySelector('.cell[data-id="' + c.id + '"] .cell-form'); if (el) el.innerHTML = formHtml(c, k); }

  /* ---- the forms and results of the steps that change the data ---- */
  const inp = (f, v, lab, ph, wide) => '<input type="text" data-f="' + f + '" value="' + esc(v == null ? '' : v) + '" spellcheck="false" autocomplete="off" aria-label="' + esc(lab) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + (wide ? ' class="wide"' : '') + '>';
  const chk = (f, on, text) => '<label class="chk"><input type="checkbox" data-f="' + f + '"' + (on ? ' checked' : '') + '> ' + esc(text) + '</label>';
  const sel = (f, v, opts, lab) => '<select data-f="' + f + '" aria-label="' + esc(lab) + '">' + opts.map(o => '<option value="' + esc(o[0]) + '"' + (o[0] === v ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>';
  const lbl = t => '<span class="lbl">' + esc(t) + '</span>';
  const order = names => (names.length > 1 ? '<p class="note">In this order: ' + esc(names.join(', ')) + '</p>' : '');
  function chForm(c, k, cols) {
    const pick = (t, picked) => lbl(t) + chipList(cols, picked || c.cols, 'cols');
    switch (c.type) {
      case 'cols': return lbl('Columns to keep, in the order you pick them (none picked keeps them all)') + chipList(cols, c.keep, 'keep') + order(c.keep);
      case 'dedupe': return pick('Rows are the same when these columns match (none picked: every column). The first row is kept.');
      case 'unpivot': return pick('Columns to turn into rows') + '<div class="line">' + lbl('New columns') + inp('nameCol', c.nameCol, 'Column for the names', 'attribute') + inp('valCol', c.valCol, 'Column for the values', 'value') + '</div>' + chk('skip', c.skip, 'Leave out empty values');
      case 'rename': return '<div class="line"><button type="button" class="btn" data-act="tidy" data-how="tidy">Tidy every name (order_date)</button><button type="button" class="btn" data-act="tidy" data-how="safe">Only what Parquet refuses</button><button type="button" class="btn" data-act="tidy" data-how="">Clear</button></div>'
        + '<div class="tablewrap"><table class="renames"><thead><tr><th>Column</th><th>New name</th></tr></thead><tbody>' + cols.map((x, i) => { const key = i + ':' + x.name; return '<tr><td class="mono">' + esc(x.name) + '</td><td><input type="text" data-f="to" data-key="' + esc(key) + '" value="' + esc(c.to[key] || '') + '" placeholder="' + esc(x.name) + '" aria-label="New name for ' + esc(x.name) + '" spellcheck="false" autocomplete="off"></td></tr>'; }).join('') + '</tbody></table></div>';
      case 'split': return '<div class="line">' + lbl('Split') + '<select data-f="col" aria-label="Column">' + colOpts(cols, c.col, 'Choose a column') + '</select>' + lbl('at') + inp('sep', c.sep, 'Separator', ', or \\t') + '</div>'
        + lbl('Into these columns (the last one gets whatever is left)') + c.names.map((n, i) => '<div class="line" data-i="' + i + '">' + '<input type="text" data-f="sname" value="' + esc(n) + '" placeholder="' + esc((c.col || 'part') + '_' + (i + 1)) + '" aria-label="Name of part ' + (i + 1) + '" spellcheck="false">' + (c.names.length > 2 ? '<button type="button" class="x" data-act="sdel" aria-label="Remove this part">×</button>' : '') + '</div>').join('')
        + '<div><button type="button" class="linkbtn" data-act="sadd">+ One more part</button></div>' + chk('keep', c.keep, 'Keep the original column');
      case 'combine': return pick('Columns to join, in the order you pick them') + order(c.cols) + '<div class="line">' + lbl('with') + inp('sep', c.sep, 'Separator', 'a space') + lbl('into') + inp('name', c.name, 'New column name', c.cols.join('_') || 'new column') + '</div>' + chk('keep', c.keep, 'Keep the original columns');
      case 'add': {
        const how = sel('how', c.how, ST.DEFS.add.HOW, 'What goes in it');
        let more = '';
        if (c.how === 'text') more = inp('value', c.value, 'Text', 'text for every row');
        else if (c.how === 'copy') more = '<select data-f="a" aria-label="Column">' + colOpts(cols, c.a, 'Choose a column') + '</select>';
        else if (c.how === 'calc') more = '<select data-f="a" aria-label="First column">' + colOpts(cols, c.a, 'Choose a column') + '</select>' + sel('op', c.op, [['+', '+'], ['-', '−'], ['*', '×'], ['/', '÷']], 'Sum') + '<select data-f="b" aria-label="Second column">' + colOpts(cols, c.b, 'a number:') + '</select>' + (c.b ? '' : inp('bnum', c.bnum, 'Number', '2'));
        return '<div class="line">' + lbl('New column') + inp('name', c.name, 'Name of the new column', 'new_column') + how + '</div>' + (more ? '<div class="line">' + more + '</div>' : '');
      }
      case 'lookup': {
        const L = c.look, lc = L ? L.names.map(n => ({ name: n })) : [];
        return '<div class="line"><label class="btn">' + (L ? 'Open another file' : 'Open the file to look up from') + '<input type="file" data-f="lfile" accept=".csv,.txt,.tsv,.xlsx,.xlsm,.parquet,.pq" hidden></label>' + (L ? '<span class="muted small">' + esc(L.name) + ': ' + plural(L.rows.length, 'row') + ', ' + plural(L.names.length, 'column') + '</span>' : '<span class="muted small">' + ('CSV, Excel or Parquet. It is read in your browser.') + '</span>') + '</div>'
          + (L ? '<div class="line">' + lbl('Match') + '<select data-f="key" aria-label="Column in this file">' + colOpts(cols, c.key, 'a column here') + '</select>' + lbl('with') + '<select data-f="lkey" aria-label="Column in the lookup file">' + colOpts(lc, c.lkey, 'a column there') + '</select></div>' + lbl('Columns to bring in') + chipList(lc.filter(x => x.name !== c.lkey), c.bring, 'bring') + chk('nocase', c.nocase, 'Ignore capitals and spaces at the ends when matching') : '');
      }
      case 'trim': return pick('Columns (none picked: every text column)');
      case 'clean': return pick('Columns (none picked: every text column)') + '<div class="line">' + chk('hidden', c.hidden, 'Remove hidden characters') + chk('garbled', c.garbled, 'Repair garbled characters (CafÃ© → Café)') + chk('inner', c.inner, 'Make double spaces single') + '</div><div class="line">' + lbl('Capitals') + sel('cap', c.cap, [['', 'Leave as they are'], ['upper', 'UPPER CASE'], ['lower', 'lower case'], ['title', 'Title Case']], 'Capitals') + '</div>';
      case 'missing': return pick('Columns (none picked: every column)') + '<div class="line">' + chk('ph', c.ph, 'NULL, N/A, -, none and the like become empty') + chk('dates', c.dates, 'Stand-in dates (1900-01-01, 9999-12-31…) become empty') + '</div><div class="line">' + lbl('Then fill empty values with') + inp('fill', c.fill, 'Fill with', 'leave empty') + '</div>';
      case 'filldown': return pick('Columns to fill down');
      case 'replace': return pick('Columns (none picked: every text column)') + lbl('Old => new, one pair a line (or old, a tab, new). Leave new empty to make the value empty.') + '<textarea data-f="pairs" aria-label="Pairs" placeholder="N => North&#10;S => South" spellcheck="false">' + esc(c.pairs) + '</textarea><div class="line">' + chk('part', c.part, 'Replace any part of a value, not only whole values') + chk('caseSens', c.caseSens, 'Match capitals exactly') + '</div>';
      case 'same': return pick('Columns (none picked: every text column)');
      case 'number': return pick('Columns to make numbers') + '<div class="line">' + lbl('Decimal mark') + sel('dec', c.dec, [['.', '1,234.50 (point)'], [',', '1.234,50 (comma)']], 'Decimal mark') + lbl('15% becomes') + sel('pct', c.pct, [['fraction', '0.15'], ['number', '15']], 'Percent') + '</div>';
      case 'date': return pick('Columns to make dates') + '<div class="line">' + lbl('03/04/2026 is') + sel('amb', c.amb, [['mdy', '4 March (month first)'], ['dmy', '3 April (day first)']], 'Day or month first') + sel('time', c.time, [['keep', 'Keep the time when there is one'], ['drop', 'Date only']], 'Time') + '</div>';
      default: return '';
    }
  }
  const showV = v => (v === null || v === undefined ? '<span class="nullv">empty</span>' : v === '' ? '<span class="nullv">empty text</span>' : esc(typeof v === 'string' ? (v.length > 60 ? JSON.stringify(v.slice(0, 60)) + '…' : JSON.stringify(v)) : String(v)));
  function gridHtml(rows, cols, hit) {
    return '<div class="tablewrap gridwrap"><table class="grid"><thead><tr><th class="rn">#</th>' + cols.map(x => '<th>' + esc(x.name) + '<small>' + esc(kindOf(x)) + '</small></th>').join('') + '</tr></thead><tbody>'
      + rows.map(r => '<tr' + (hit && r.n === hit ? ' class="hit"' : '') + '><td class="rn">' + num(r.n) + '</td>' + r.v.map((v, i) => td(v, cols[i] && cols[i].kind)).join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function chOut(c, k) {
    const o = c.out, m = [], rows = (a, b) => '<b>' + num(a) + '</b>' + (b != null ? ' of ' + plural(b, 'row') : '');
    switch (c.type) {
      case 'filter': m.push(o.ready ? '<p class="count">' + rows(o.rowsOut, o.rowsIn) + ' match. The steps below use these rows.</p>' : '<p class="pending">Choose a column and a value to filter on.</p>'); break;
      case 'dedupe': m.push('<p class="count">' + (o.removed ? 'Removed <b>' + num(o.removed) + '</b> of ' + plural(o.rowsIn, 'row') + '; ' + num(o.rowsOut) + ' left.' : 'No duplicates in ' + plural(o.rowsIn, 'row') + '.') + '</p>' + exBtns(o.ex)); break;
      case 'unpivot': m.push('<p class="count">' + plural(o.rowsIn, 'row') + ' became <b>' + num(o.rowsOut) + '</b>.</p>'); break;
      case 'cols': m.push('<p class="count">The steps below see <b>' + num(o.keep) + '</b> of ' + plural(o.of, 'column') + '.</p>'); break;
      case 'rename': m.push('<p class="count">' + (o.renamed.length ? plural(o.renamed.length, 'column') + ' renamed.' : 'No names changed yet.') + '</p>'); break;
      case 'split': m.push('<p class="count">' + plural(o.rowsIn, 'row') + ' split.' + (o.short ? ' ' + num(o.short) + ' had fewer parts; the missing parts are empty.' : '') + '</p>' + exBtns(o.ex)); break;
      case 'add': m.push(o.bad ? S.msg('warn', num(o.bad) + ' row' + (o.bad > 1 ? 's' : '') + ' had a value that isn’t a number, so the new column is empty there.' + exBtns(o.ex)) : ''); break;
      case 'lookup': m.push('<p class="count"><b>' + num(o.hit) + '</b> of ' + plural(o.rowsIn, 'row') + ' found a match.</p>' + (o.miss ? S.msg('warn', num(o.miss) + ' row' + (o.miss > 1 ? 's have a key' : ' has a key') + ' that isn’t in ' + esc(c.look ? c.look.name : 'the lookup file') + '; the new columns are empty there.' + exBtns(o.ex)) : '') + (o.dups ? S.msg('warn', num(o.dups) + ' key' + (o.dups > 1 ? 's are' : ' is') + ' in the lookup file more than once (e.g. ' + esc(o.dupEx.slice(0, 3).map(String).join(', ')) + '). The first row of each is used.') : '')); break;
      default: {
        m.push('<p class="count">' + (o.changed ? '<b>' + num(o.changed) + '</b> value' + (o.changed > 1 ? 's' : '') + (c.type === 'number' ? ' made numbers' : c.type === 'date' ? ' rewritten as dates' : ' changed') + (Object.keys(o.per).length > 1 ? ': ' + esc(Object.entries(o.per).map(([n, x]) => n + ' ' + num(x)).join(', ')) : Object.keys(o.per).length ? ' in ' + esc(Object.keys(o.per)[0]) : '') + '.' : 'Nothing to change in ' + plural(o.rowsIn, 'row') + '.') + '</p>');
        if (o.bad) m.push(S.msg('warn', num(o.bad) + ' value' + (o.bad > 1 ? 's' : '') + (c.type === 'date' ? ' aren’t real dates' : ' aren’t numbers') + ' and became empty. Check them before you rely on the result.' + exBtns(o.badEx)));
        if (c.type === 'same' && c.groups && c.groups.length) m.push('<details class="extra"><summary>Spellings put together (' + num(c.groups.length) + (c.groups.length >= 50 ? '+' : '') + ')</summary><div class="extra-body"><ul class="plain">' + c.groups.map(g => '<li>' + g.from.map(([v, n]) => showV(v) + ' <span class="muted small">' + num(n) + '</span>').join(', ') + ' → <b>' + showV(g.to) + '</b></li>').join('') + '</ul></div></details>');
        if (o.ex && o.ex.length) m.push('<div class="tablewrap"><table class="chg"><thead><tr><th>Row</th><th>Column</th><th>Was</th><th>Now</th></tr></thead><tbody>' + o.ex.map(e => '<tr><td><button type="button" class="linkbtn" data-row="' + e.row + '">' + num(e.row) + '</button></td><td>' + esc(e.col) + '</td><td>' + showV(e.from) + '</td><td>' + showV(e.to) + '</td></tr>').join('') + '</tbody></table></div>');
      }
    }
    if (o.prev && o.prev.length) m.push('<p class="note">The first rows after this step:</p>' + gridHtml(o.prev, o.cols));
    return m.join('');
  }
  /* the Result: only once a step changes the data (before that it would just be the file) */
  function resultHtml() {
    if (!D || !shapedAbove(cells.length)) return '<section class="cell resultcell" id="resultCell" aria-label="Result" hidden></section>';
    const r = result, n = cells.filter(c => isCh(c.type)).length;
    let body;
    if (r.err) body = S.msg('err', esc(r.err));
    else if (!r.out) body = '<span class="pending">' + (busy ? 'Waiting for the file…' : 'Not run yet.') + '</span>';
    else {
      const o = r.out;
      body = (o.partial ? S.msg('warn', 'Stopped early: this covers only the rows read before Stop.') : '')
        + '<div class="outbar"><span class="muted small">' + plural(o.n, 'row') + ', ' + plural(o.cols.length, 'column') + ' after ' + plural(n, 'change step') + '.' + (o.rows.length < o.n ? ' The first ' + num(o.rows.length) + ' are shown.' : '') + '</span>'
        + '<span class="dl"><span class="muted small">Download all</span><button type="button" class="btn" data-act="dlres" data-fmt="csv">.csv</button><button type="button" class="btn" data-act="dlres" data-fmt="xlsx">.xlsx</button><button type="button" class="btn" data-act="checkres">Check the result</button></span></div>'
        + (o.rows.length ? gridHtml(o.rows, o.cols) : '<p class="note">No rows are left.</p>');
    }
    return '<section class="cell resultcell" id="resultCell" aria-label="Result"><div class="cell-gut"><span class="cno" aria-hidden="true">=</span></div><div class="cell-main"><div class="cell-head"><span class="cell-title">Result</span><span class="cell-sum"><span>the data after every step</span></span></div><div class="cell-out" aria-live="polite">' + body + '</div></div></section>';
  }

  /* ---- a rename carries into the steps below it ---- */
  function swapNames(c, map) {
    const f = n => (typeof n === 'string' && Object.prototype.hasOwnProperty.call(map, n) ? map[n] : n);
    ['keep', 'group', 'cols'].forEach(p => { if (Array.isArray(c[p])) c[p] = c[p].map(f); });
    ['col', 'a', 'b', 'key'].forEach(p => { if (typeof c[p] === 'string') c[p] = f(c[p]); });
    if (c.conds) c.conds.forEach(q => { q.col = f(q.col); });
    if (c.m) c.m.forEach(m => { m.col = f(m.col); });
    if (c.type === 'rename') { const to = {}; Object.keys(c.to).forEach(key => { const i = key.indexOf(':'); to[key.slice(0, i) + ':' + f(key.slice(i + 1))] = c.to[key]; }); c.to = to; }
  }
  function followRename(k, before) {
    const after = colsAt(k + 1).map(x => x.name); if (after.length !== before.length) return;
    const map = {}; before.forEach((n, i) => { if (after[i] !== n && before.indexOf(n) === i) map[n] = after[i]; });
    if (Object.keys(map).length) for (let j = k + 1; j < cells.length; j++) swapNames(cells[j], map);
  }
  /* ---- fixes from Check columns ---- */
  function fixedBy(k, fx) {
    for (let j = k + 1; j < cells.length; j++) {
      const c = cells[j];
      if (fx.type === 'drop') { if (c.type === 'cols' && c.keep.length && c.keep.indexOf(fx.col) < 0) return j; continue; }
      if (c.type !== fx.type) continue;
      if (fx.type === 'rename') { if (active(c)) return j; continue; }
      if (fx.type === 'dedupe') { if (!c.cols.length) return j; continue; }
      if (fx.type === 'missing' && !((fx.set.ph && c.ph) || (fx.set.dates && c.dates))) continue;
      if (fx.type === 'clean' && !((fx.set.hidden && c.hidden) || (fx.set.garbled && c.garbled))) continue;
      if (c.cols.length ? c.cols.indexOf(fx.col) >= 0 : ['trim', 'clean', 'same', 'missing', 'replace'].indexOf(fx.type) >= 0) return j;
    }
    return -1;
  }
  function fixSettings(fx, r) {
    const set = Object.assign({}, fx.set), x = r && r.cols.find(cc => cc.name === fx.col);
    if (fx.type === 'date' && x) { const f = Object.keys(x.fmts || {}); if (f.some(s => /^dd/.test(s)) && !f.some(s => /^mm/.test(s))) set.amb = 'dmy'; set.time = (x.kinds && x.kinds.datetime) ? 'keep' : 'drop'; }
    if (fx.type === 'number' && x && x.ex && x.ex.k_sym && x.ex.k_sym.some(e => /\d\.\d{3},\d/.test(String(e.v)))) set.dec = ',';
    return set;
  }
  /* add the step that fixes one finding: into a step of the same kind right below the check, or a new one there */
  function addFix(k, f, r) {
    const fx = fixFits(ST.fixFor(f), r); if (!fx || fixedBy(k, fx) >= 0) return null;
    const type = fx.type === 'drop' ? 'cols' : fx.type, set = fixSettings(fx, r);
    let j = k + 1, target = null;
    for (; j < cells.length && isCh(cells[j].type); j++) if (cells[j].type === type && !target) target = cells[j];
    const at = target ? cells.indexOf(target) : j, cols = colsAt(at);
    if (type === 'rename') {
      const how = /Parquet/.test(f.title) ? 'safe' : 'trim', names = ST.renameAll(cols.map(x => x.name), how), to = {};
      cols.forEach((x, i) => { if (names[i] !== x.name) to[i + ':' + x.name] = names[i]; });
      const before = cols.map(x => x.name);
      if (target) { const b2 = colsAt(at + 1).map(x => x.name); Object.assign(target.to, to); followRename(at, b2); stale(at); return target; }
      const c = insert(at, 'rename', { to }, true); followRename(at, before); return c;
    }
    if (type === 'cols') {
      if (target) { const keep = target.keep.length ? target.keep : cols.map(x => x.name); target.keep = keep.filter(n => n !== fx.col); stale(at); return target; }
      return insert(at, 'cols', { keep: cols.map(x => x.name).filter(n => n !== fx.col) }, true);
    }
    if (type === 'dedupe') return target ? null : insert(at, 'dedupe', { cols: [] }, true);
    if (target) { if (fx.col && target.cols.length && target.cols.indexOf(fx.col) < 0) target.cols.push(fx.col); Object.keys(set).forEach(s => { if (set[s] === true) target[s] = true; else if (set[s] !== false) target[s] = set[s]; }); stale(at); return target; }
    return insert(at, type, Object.assign({ cols: fx.col ? [fx.col] : [] }, set), true);
  }

  /* ---- reading a whole second file (for Look up) ---- */
  async function readAll(f) {
    const src = fileSrc(f), ext = (/\.[^.]+$/.exec(f.name) || [''])[0].toLowerCase(), rows = [], MAX = 2000000;
    let names = [], kinds = [];
    const onBatch = b => { for (let i = 0; i < b.n; i++) { rows.push(b.cols.map(x => x[i])); if (rows.length >= MAX) return 'stop'; } };
    if (ext === '.xlsx' || ext === '.xlsm') { const book = await XL.open(src), i = Math.max(0, book.sheets.findIndex(s => s.state === 'visible' && (!s.type || s.type === 'worksheet'))); await XL.read(book, i, { header: true, headerRow: 0, onHeader: n => { names = n; kinds = n.map(() => 'text'); }, onBatch }); }
    else if (await looksParquet(src)) { const m = await R.parquetMeta(src), cols = R.parquetColumns(m); names = cols.map(x => x.name); kinds = cols.map(x => x.kind); await R.parquetRead(src, m, { cols, onBatch }); }
    else await R.csvRead(src, { sep: '', header: true, encoding: '', onHeader: n => { names = n; kinds = n.map(() => 'text'); }, onBatch });
    return { name: f.name, names, kinds, rows, cut: rows.length >= MAX };
  }

  /* values in a grid */
  function td(v, kind) {
    if (v === null || v === undefined) return '<td><span class="nullv">null</span></td>';
    if (v === '') return '<td><span class="nullv">empty</span></td>';
    const s = typeof v === 'string' ? v : String(v), cut = s.length > 300 ? s.slice(0, 300) + '…' : s;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(cut);
    const body = (m[1] ? '<span class="sp">' + esc(m[1]) + '</span>' : '') + esc(m[2]) + (m[3] ? '<span class="sp">' + esc(m[3]) + '</span>' : '');
    return '<td' + (ISNUM(kind) ? ' class="num"' : '') + (s.length > 40 ? ' title="' + esc(s.slice(0, 2000)) + '"' : '') + '>' + body + '</td>';
  }
  const KL = k => (F.KIND_LABEL[k] || k).toLowerCase();
  function kindOf(col) { if (col.kind === 'text' && !D.typed) { const r = srcRes(col); if (r) return r.suggest.toLowerCase(); } return KL(col.kind); }
  function rowsOut(c, k) {
    const o = c.out, total = rowsAt(k);
    const note = o.rows.length ? (o.rows.length < (total || Infinity) || c.from > 1 ? 'Rows ' + num(o.rows[0].n) + ' to ' + num(o.rows[o.rows.length - 1].n) + (total != null ? ' of ' + plural(total, 'row') + (shapedAbove(k) ? ' that reach this step' : '') : '') : plural(o.rows.length, 'row')) + '. Row numbers are as in the file.' : 'No rows' + (c.from > 1 ? ' from row ' + num(c.from) : '') + '.';
    return '<div class="outbar"><span class="muted small">' + esc(note) + '</span></div>' + (o.rows.length ? gridHtml(o.rows, o.cols, o.hit) : '');
  }
  const exBtns = ex => (ex && ex.length ? '<div class="exs">' + ex.map(e => '<button type="button" data-row="' + e.row + '" title="Show row ' + e.row + '">row ' + num(e.row) + (e.v === '' && e.v !== 0 ? '' : ': ' + esc(typeof e.v === 'string' ? (e.v.length > 60 ? JSON.stringify(e.v.slice(0, 60)) + '…' : JSON.stringify(e.v)) : String(e.v))) + '</button>').join('') + '</div>' : '');
  const FEW = 6;
  const LV = { high: ['high', 'High'], medium: ['medium', 'Medium'], info: ['low', 'Info'] };
  const findLi = (f, withCol, fix) => '<li><div class="h"><span class="pill ' + LV[f.level][0] + '">' + LV[f.level][1] + '</span>' + (withCol && f.col ? '<span class="col">' + esc(f.col) + '</span>' : '') + '<b>' + esc(f.title) + '</b>' + (fix || '') + '</div><p>' + esc(f.detail) + '</p>' + exBtns(f.ex) + '</li>';
  /* the Fix button of a finding (fi: its place in the result's findings), or where it was fixed */
  const IDLIKE = /(^|[^a-z])(id|code|zip|postal|postcode|phone|tel|no|nr|number|key|sku|account|acct)([^a-z]|$)/i;
  /* a fix that would do harm: numbers for ids and codes (leading zeros go) */
  const fixFits = (fx, r) => { if (!fx) return null; if (fx.type === 'number') { const x = r && r.cols.find(cc => cc.name === fx.col); if (IDLIKE.test(fx.col.replace(/([a-z])([A-Z])/g, '$1 $2')) || (x && x.lead0)) return null; } return fx; };
  function fixBtn(k, f, fi, r) {
    if (k == null) return '';
    const fx = fixFits(ST.fixFor(f), r); if (!fx) return '';
    const j = fixedBy(k, fx);
    return j >= 0 ? '<span class="fixed">✓ step ' + (j + 1) + '</span>' : '<button type="button" class="btn fixbtn" data-act="fix" data-fi="' + fi + '" title="Add a step that does this">Fix: ' + esc(fx.label) + '</button>';
  }
  function range(c) {
    if (c.dmin) return esc(c.dmin) + ' to ' + esc(c.dmax);
    if (c.min != null) return esc(F.fmt(c.min)) + ' to ' + esc(F.fmt(c.max));
    if (c.kind === 'boolean') return num(c.t) + ' true, ' + num(c.f) + ' false';
    if (c.lmin != null) return 'length ' + c.lmin + (c.lmax !== c.lmin ? ' to ' + num(c.lmax) : '');
    return '';
  }
  function checkOut(c, k) {
    const r = c.out.r, cnt = { high: 0, medium: 0, info: 0 }; r.findings.forEach(f => cnt[f.level]++);
    const list = r.findings.filter(f => c.lv.indexOf(f.level) >= 0), fixable = list.filter(f => { const fx = fixFits(ST.fixFor(f), r); return fx && fixedBy(k, fx) < 0; }).length;
    const typeOf = x => (x.kind === 'text' && !D.typed ? esc(x.suggest) : esc(F.KIND_LABEL[x.kind] || x.kind) + (x.kind === 'text' && x.suggest !== 'Text' && !/empty/.test(x.suggest) ? '<br><span class="muted small">looks like ' + esc(x.suggest.toLowerCase()) + '</span>' : ''));
    return '<div class="outbar"><span class="muted small">' + plural(r.rows, 'row') + ', ' + plural(r.cols.length, 'column') + ', ' + plural(r.dupRows, 'exact duplicate row') + '. Select a column for its most common values, numbers, lengths and dates.</span><span class="btns"><button type="button" class="btn" data-act="copysum">Copy summary</button><button type="button" class="btn" data-act="dlcols">Download column checks (.csv)</button></span></div>'
      + '<div class="tablewrap"><table class="coltable"><thead><tr><th>Column</th><th>Type</th><th>Missing</th><th>Distinct</th><th>Range</th><th>Findings</th></tr></thead><tbody>' + r.cols.map(x => {
        const miss = x.rows ? x.missing / x.rows : 0, fl = x.findings, worst = fl.some(f => f.level === 'high') ? 'high' : fl.some(f => f.level === 'medium') ? 'medium' : 'low';
        return '<tr class="c" tabindex="0" data-col="' + x.i + '" aria-expanded="false"><td class="nm">' + esc(x.name) + '</td><td>' + typeOf(x) + '</td><td class="mini">' + F.pct(miss) + '<span class="mbar"><i style="width:' + Math.round(miss * 100) + '%"></i></span></td><td>' + (x.capped ? 'over ' : '') + num(x.distinct) + (x.unique ? ' <span class="pill ok">unique</span>' : '') + '</td><td>' + range(x) + '</td><td>' + (fl.length ? '<span class="pill ' + worst + '">' + fl.length + '</span>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>'
      + '<div class="outbar"><h3>Findings</h3><span class="filters" role="group" aria-label="Show findings">'
      + ['high', 'medium', 'info'].map(l => '<label class="chk"><input type="checkbox" data-lv="' + l + '"' + (c.lv.indexOf(l) >= 0 ? ' checked' : '') + '> <span class="pill ' + LV[l][0] + '">' + LV[l][1] + ' ' + cnt[l] + '</span></label>').join('') + '</span>' + (fixable > 1 ? '<button type="button" class="btn" data-act="fixall">Fix all ' + fixable + ' shown</button>' : '') + '</div>'
      + '<ul class="finds compact">' + (r.findings.length ? list.slice(0, c.allf ? list.length : FEW).map(f => findLi(f, true, fixBtn(k, f, r.findings.indexOf(f), r))).join('') : '<li>Nothing stood out. Still look at the columns above: the page can’t know what the values should be.</li>') + '</ul>'
      + (list.length > FEW ? '<div><button type="button" class="linkbtn" data-act="allf">' + (c.allf ? 'Show fewer' : 'Show all ' + list.length + ' findings') + '</button></div>' : '');
  }
  function detail(x) {
    const box = [], shown = x.rows - x.nulls;
    const vb = (rows, total) => '<ul class="vbars">' + rows.map(([v, n]) => '<li><span class="v" title="' + esc(String(v).slice(0, 500)) + '">' + (v === '' ? '<span class="nullv">empty</span>' : esc(String(v).length > 80 ? String(v).slice(0, 80) + '…' : String(v))) + '</span><span class="n">' + num(n) + ' · ' + F.pct(total ? n / total : 0) + '</span><span class="mbar"><i style="width:' + Math.round((total ? n / total : 0) * 100) + '%"></i></span></li>').join('') + '</ul>';
    if (x.top.length) box.push('<div><h4>Most common values</h4>' + vb(x.top, shown) + (x.capped ? '<p class="note">More than ' + num(F.DISTINCT_MAX) + ' distinct values: counts are for values seen before that.</p>' : '') + '</div>');
    const kv = []; const k = (a, b) => kv.push('<dt>' + esc(a) + '</dt><dd>' + b + '</dd>');
    k('Rows', num(x.rows)); k('Null', num(x.nulls)); if (x.kind === 'text' || x.empty) { k('Empty text', num(x.empty)); k('Only spaces', num(x.blank)); } if (x.ph) k('NULL, N/A and the like', num(x.ph));
    k('Distinct', (x.capped ? 'over ' : '') + num(x.distinct));
    if (x.lmin != null) k('Length', x.lmin + ' to ' + num(x.lmax) + ' (average ' + x.lavg.toFixed(1) + ')');
    box.push('<div><h4>Values</h4><dl class="kv">' + kv.join('') + '</dl></div>');
    if (x.kind === 'text' && Object.keys(x.kinds).length) {
      const names = { int: 'Whole numbers', dec: 'Decimal numbers', sym: 'Numbers with symbols ($ , % brackets)', date: 'Dates', datetime: 'Dates with a time', time: 'Times', bool: 'True / false, yes / no', text: 'Other text' };
      const tot = Object.values(x.kinds).reduce((a, b) => a + b, 0);
      box.push('<div><h4>What the text looks like</h4>' + vb(Object.entries(x.kinds).sort((a, b) => b[1] - a[1]).map(([kk, n]) => [names[kk] || kk, n]), tot) + (Object.keys(x.fmts).length ? '<p class="note">Date formats: ' + Object.entries(x.fmts).map(([f, n]) => esc(f.replace(/\?/g, 'd or m')) + ' (' + num(n) + ')').join(', ') + '</p>' : '') + '</div>');
    }
    if (x.numN) {
      const nk = []; const q = (a, b) => nk.push('<dt>' + a + '</dt><dd>' + esc(F.fmt(b)) + '</dd>');
      q('Smallest', x.min); q('1st percentile', x.p[0]); q('Lower quartile', x.p[1]); q('Median', x.p[2]); q('Upper quartile', x.p[3]); q('99th percentile', x.p[4]); q('Largest', x.max); q('Mean', x.mean); q('Std deviation', x.sd);
      nk.push('<dt>Zeros</dt><dd>' + num(x.zeros) + '</dd><dt>Negative</dt><dd>' + num(x.neg) + '</dd>'); if (x.dp) nk.push('<dt>Most decimals</dt><dd>' + x.dp + '</dd>');
      box.push('<div><h4>Numbers' + (x.kind === 'text' ? ' (the ' + num(x.numN) + ' that are numbers)' : '') + '</h4><dl class="kv">' + nk.join('') + '</dl>' + (x.numN > F.SAMPLE ? '<p class="note">Percentiles from a random sample of ' + num(F.SAMPLE) + '.</p>' : '') + '</div>');
    }
    if (x.dmin) box.push('<div><h4>Dates</h4><dl class="kv"><dt>Earliest</dt><dd>' + esc(x.dmin) + '</dd><dt>Latest</dt><dd>' + esc(x.dmax) + '</dd></dl></div>');
    if (x.findings.length) box.push('<div style="grid-column:1/-1"><h4>Findings</h4><ul class="finds">' + x.findings.map(f => findLi(f, false)).join('') + '</ul></div>');
    return '<div class="cdetail">' + box.join('') + '</div>';
  }
  const less = (a, b) => { const x = F.toNum(a), y = F.toNum(b); return x !== null && y !== null ? x < y : String(a) < String(b); };
  function sortedSum(o) {
    const k = o.sort.k, g = o.r.groups.slice(), val = x => (k < o.ng ? x.key[k] : x.vals[k - o.ng]);
    g.sort((a, b) => { const x = val(a), y = val(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; const r2 = less(x, y) ? -1 : less(y, x) ? 1 : 0; return o.sort.asc ? r2 : -r2; });
    return g;
  }
  const showVal = (v, kind) => (v == null ? null : typeof v === 'number' && kind === 'number' && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v);
  function sumOut(c) {
    const o = c.out, r = o.r, rows = sortedSum(o), shown = rows.slice(0, 1000), m = [];
    if (r.capped) m.push(S.msg('warn', 'More than ' + num(F.GROUP_MAX) + ' groups: ' + num(r.skipped) + ' rows in further groups were left out. Group by fewer columns.'));
    if (r.notNum) m.push(S.msg('warn', num(r.notNum) + ' value' + (r.notNum > 1 ? 's' : '') + ' in a Sum or Average column ' + (r.notNum > 1 ? 'aren’t numbers and were' : 'isn’t a number and was') + ' left out.'));
    return m.join('') + '<div class="outbar"><span class="muted small">' + plural(r.groups.length, 'group') + ' from ' + plural(r.rows, 'row') + '.' + (rows.length > shown.length ? ' The first ' + num(shown.length) + ' are shown; the download has them all.' : '') + ' Select a heading to sort.</span><span class="dl"><span class="muted small">Download</span><button type="button" class="btn" data-act="dlsum" data-fmt="csv">.csv</button><button type="button" class="btn" data-act="dlsum" data-fmt="xlsx">.xlsx</button></span></div>'
      + '<div class="tablewrap gridwrap"><table class="grid sumtable"><thead><tr>' + o.heads.map((h, k) => '<th data-sk="' + k + '"' + (k === o.sort.k ? ' aria-sort="' + (o.sort.asc ? 'ascending' : 'descending') + '"' : '') + '>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>'
      + shown.map(g => '<tr>' + g.key.concat(g.vals).map((v, k) => td(showVal(v, o.kinds[k]), o.kinds[k])).join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function keyOut(c) {
    const r = c.out.r, names = c.out.names, m = [];
    m.push(S.msg(r.dupKeys ? 'warn' : 'ok', (r.dupKeys ? '<b>' + num(r.dupKeys) + ' key' + (r.dupKeys > 1 ? 's are' : ' is') + ' used more than once</b>, on ' + num(r.dupRows) + ' rows.' : '<b>Every key is used once.</b>') + ' ' + esc(names.join(' + ')) + ': ' + num(r.keys) + ' distinct in ' + plural(r.rows, 'row') + '.'));
    if (r.nullKeys) m.push(S.msg('warn', num(r.nullKeys) + ' row' + (r.nullKeys > 1 ? 's have' : ' has') + ' an empty or null part of the key.' + exBtns(r.nullEx.map(n => ({ row: n, v: '' })))));
    if (!r.top.length) return m.join('');
    return m.join('') + '<div class="tablewrap"><table><thead><tr>' + names.map(n => '<th>' + esc(n) + '</th>').join('') + '<th>Times</th><th>Rows</th></tr></thead><tbody>' + r.top.map(d => '<tr>' + d.key.map(v => '<td class="mono">' + (v === null ? '<span class="nullv">null</span>' : v === '' ? '<span class="nullv">empty</span>' : esc(v)) + '</td>').join('') + '<td>' + num(d.c) + '</td><td class="finds">' + exBtns(d.rows.map(n => ({ row: n, v: '' }))) + '</td></tr>').join('') + '</tbody></table></div>'
      + (r.dupKeys > r.top.length ? '<p class="note">The ' + r.top.length + ' keys used most are listed.</p>' : '');
  }
  const table = (headRow, rows) => '<div class="tablewrap"><table><thead><tr>' + headRow.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(v => '<td class="mono">' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  const dl = pairs => '<dl class="kv">' + pairs.filter(p => p[1] !== '' && p[1] != null).map(p => '<dt>' + esc(p[0]) + '</dt><dd>' + p[1] + '</dd>').join('') + '</dl>';
  /* what the file says about itself, as label/value pairs (the About step and the side panel's File tab) */
  function kindPairs() {
    if (D.kind === 'csv') { const I = D.csv || {}; return [['Encoding', esc(I.encoding)], ['Byte order mark', I.bom ? 'yes' : 'no'], ['Separator', esc(({ ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' })[I.sep] || I.sep)], ['Line endings', esc(I.lineEnd)], ['Lines', num(I.lines || 0)], ['Rows (without the header)', num(I.rows || 0)], ['Rows with the wrong number of fields', num(I.raggedCount || 0)], ['Values over more than one line', num(I.multiline || 0)], ['Blank lines skipped', num(I.blankLines || 0)]]; }
    if (D.kind === 'parquet' || D.kind === 'pqfolder') {
      const m = D.kind === 'parquet' ? D.meta : D.metas && D.metas[0]; if (!m) return [];
      const codecs = new Set(), encs = new Set(); m.rowGroups.forEach(g => g.cols.forEach(x => { codecs.add(window.DFR_ZIP.CODECS[x.codec] || x.codec); x.encodings.forEach(e => encs.add(R.ENCODINGS[e] || e)); }));
      return [['Written by', esc(m.createdBy)], ['Format version', esc(m.version)], ['Rows', num(m.rows)], ['Row groups', num(m.rowGroups.length)], ['Compression', esc(Array.from(codecs).join(', '))], ['Encodings', esc(Array.from(encs).join(', '))], ['Footer size', fmtBytes(m.footer)]].concat(D.kind === 'pqfolder' ? [['Files', esc(D.files.length + ' (' + fmtBytes(D.size) + ')')]] : []);
    }
    if (D.kind === 'xlsx') { const I = D.xl || {}, b = D.book; return [['Sheet read', esc(I.sheet || '')], ['Used range', esc(I.dimension || 'not given')], ['Column names', cfg.header ? (I.headerRow ? 'row ' + num(I.headerRow) : 'none found') : 'none (columns named A, B, C…)'], ['Rows with values above them', num(I.aboveHeader || 0)], ['Rows (without the header)', num(I.rows || 0)], ['Blank rows skipped', num(I.blankRows || 0)], ['Cells read as dates or times', num(I.dateCells || 0)], ['Formulas', num(I.formulas || 0) + (I.noValue ? ' (' + num(I.noValue) + ' with no saved result)' : '')], ['Merged areas', num(I.merged || 0)], ['Date system', b.d1904 ? '1904 (older Mac workbooks)' : '1900']]; }
    if (D.kind === 'delta' && D.snap) { const s = D.snap, d = D.delta; return [['Version shown', esc(s.version + (s.version === d.latest ? ' (latest)' : ' of ' + d.latest))], ['Data files', num(s.adds.length) + ' (' + fmtBytes(s.adds.reduce((a, x) => a + (+x.size || 0), 0)) + ')'], ['Partitioned by', esc((s.partitionColumns || []).join(', ') || 'not partitioned')], ['Column mapping', esc((s.config || {})['delta.columnMapping.mode'] || 'none')], ['Deletion vectors', num(s.adds.filter(a => a.deletionVector).length) + ' file(s), ' + num(D.deleted || 0) + ' rows deleted'], ['Reader version', esc((s.protocol.minReaderVersion || '') + (s.protocol.readerFeatures && s.protocol.readerFeatures.length ? ' (' + s.protocol.readerFeatures.join(', ') + ')' : ''))], ['Read from', s.fromCheckpoint != null ? 'checkpoint ' + s.fromCheckpoint + ' and the log after it' : 'the log from version 0']]; }
    return [];
  }
  function aboutOut(c) {
    const box = [];
    if (D.kind === 'csv') {
      box.push('<p class="note">How the page read this text file. If the columns look wrong, change the separator or encoding in Read options.</p>');
      box.push(dl(kindPairs()));
    } else if (D.kind === 'parquet' || D.kind === 'pqfolder') {
      const m = D.kind === 'parquet' ? D.meta : D.metas && D.metas[0];
      box.push('<p class="note">' + (D.kind === 'parquet' ? 'What the file says about itself, from its footer.' : 'Read from the first of ' + D.files.length + ' files.') + '</p>');
      if (m) {
        box.push(dl(kindPairs()));
        box.push('<h3>Columns as stored</h3>' + table(['Column', 'Stored as', 'Logical type', 'Nullable', 'Compressed', 'Uncompressed'], m.leaves.map(l => {
          const cs = m.rowGroups.reduce((a, g) => a + ((g.cols[l.index] || {}).csize || 0), 0), us = m.rowGroups.reduce((a, g) => a + ((g.cols[l.index] || {}).usize || 0), 0), L = l.logical;
          return [esc(l.key), esc(R.PTYPES[l.type] + (l.type === 7 ? '(' + l.tlen + ')' : '')), esc(L ? L.t + (L.t === 'DECIMAL' ? '(' + L.precision + ',' + L.scale + ')' : L.unit ? ' ' + L.unit.toLowerCase() : '') : ''), l.maxDef > 0 ? 'yes' : 'no', fmtBytes(cs), fmtBytes(us)];
        })));
        if (m.rowGroups.length > 1) box.push('<h3>Row groups</h3>' + table(['#', 'Rows', 'Size'], m.rowGroups.slice(0, 200).map((g, i) => [i + 1, num(g.rows), fmtBytes(g.bytes || 0)])));
        const kv = m.kv.filter(x => x[0] !== 'ARROW:schema');
        if (kv.length) box.push('<details class="extra"><summary>Key-value metadata (' + kv.length + ')</summary><div class="extra-body">' + dl(kv.map(x => [x[0], esc(x[1].length > 3000 ? x[1].slice(0, 3000) + '…' : x[1])])) + '</div></details>');
      }
    } else if (D.kind === 'xlsx') {
      const b = D.book;
      box.push('<p class="note">How the page read this workbook. Values are read as Excel saved them: dates and times become text (yyyy-mm-dd), and number formats such as % or currency aren’t applied.</p>');
      box.push(dl(kindPairs()));
      box.push('<h3>Sheets</h3>' + table(['#', 'Name', 'Kind', 'Shown'], b.sheets.map((x, i) => [i + 1 + (i === D.sheet ? ' ◀' : ''), esc(x.name), esc(x.type === 'chartsheet' ? 'chart' : x.type && x.type !== 'worksheet' ? x.type : 'worksheet'), x.state === 'visible' ? 'yes' : esc(x.state)])));
    } else if (D.kind === 'delta' && D.snap) {
      const s = D.snap, conf = Object.entries(s.config || {});
      box.push('<p class="note">What the Delta log says: the table at the version chosen in Read options, and its history.</p>');
      box.push(dl(kindPairs()));
      const known = ['columnMapping', 'deletionVectors', 'timestampNtz', 'typeWidening', 'typeWidening-preview', 'vacuumProtocolCheck'];
      const unk = (s.protocol.readerFeatures || []).filter(f => known.indexOf(f) < 0);
      if (unk.length) box.push(S.msg('warn', 'This table uses ' + esc(unk.join(', ')) + ', which the page doesn’t fully understand. Compare the row count with Databricks before relying on it.'));
      if (conf.length) box.push('<details class="extra"><summary>Table properties (' + conf.length + ')</summary><div class="extra-body">' + dl(conf.map(([k2, v]) => [k2, esc(v)])) + '</div></details>');
      box.push('<h3>History</h3><div class="hist muted small" data-hist="' + c.id + '">Reading the log…</div>');
    }
    return '<div class="about-grid">' + box.join('') + '</div>';
  }
  async function fillHistory(c) {
    const el = document.querySelector('[data-hist="' + c.id + '"]'); if (!el || D.kind !== 'delta') return;
    const s = D.snap, d = D.delta;
    try {
      const h = c.hist && c.hist.v === s.version ? c.hist.h : await R.deltaHistory(d, 100); c.hist = { v: s.version, h };
      const mt = x => Object.entries(x).filter(([k2]) => /^num(Output|Deleted|Updated|Copied|Inserted|Removed|Added|Target)|Rows$/.test(k2)).slice(0, 4).map(([k2, v]) => k2.replace(/^num/, '').replace(/([A-Z])/g, ' $1').trim().toLowerCase() + ' ' + num(v)).join(', ');
      const now = document.querySelector('[data-hist="' + c.id + '"]');
      if (now) now.outerHTML = table(['Version', 'When (UTC)', 'Operation', 'Rows'], h.map(x => [x.version + (x.version === s.version ? ' ◀' : ''), esc(x.when), esc(x.operation), esc(mt(x.metrics))])) + (d.logs.size > 100 ? '<p class="note">The latest 100 versions.</p>' : '');
    } catch (e) { el.textContent = 'The history couldn’t be read: ' + e.message; }
  }

  /* ---- the side panel: the file's schema, a profile of every column and what the file says about itself.
     It always describes the file as read, before any step changes it. Beside the steps on a wide screen
     (shown unless hidden), a drawer over the page on a narrow one (shown when asked). ---- */
  const WIDE = window.matchMedia('(min-width: 1100px)');
  const side = { tab: 'schema', q: '', hideWide: false, showNarrow: false, open: {} };
  (() => { const o = store.get('side', null); if (o && typeof o === 'object') { if (['schema', 'prof', 'file'].indexOf(o.tab) >= 0) side.tab = o.tab; side.hideWide = o.hide === true; } })();
  const saveSide = () => store.set('side', { tab: side.tab, hide: side.hideWide });
  const sideOn = () => !!D && (WIDE.matches ? !side.hideWide : side.showNarrow);
  function storedTypes() {   // Parquet: the type each column is stored as
    const m = D && (D.kind === 'parquet' ? D.meta : D.kind === 'pqfolder' && D.metas ? D.metas[0] : null), out = {};
    if (!m) return out;
    m.leaves.forEach(l => { const L = l.logical; out[l.key] = { t: R.PTYPES[l.type] + (l.type === 7 ? '(' + l.tlen + ')' : ''), l: L ? L.t + (L.t === 'DECIMAL' ? '(' + L.precision + ',' + L.scale + ')' : L.unit ? ' ' + L.unit.toLowerCase() : '') : '', nul: l.maxDef > 0 }; });
    return out;
  }
  const hits = name => !side.q || name.toLowerCase().indexOf(side.q.toLowerCase()) >= 0;
  function schemaPane() {
    if (!base) return '<p class="side-note">' + (busy ? 'Reading the column names…' : 'No columns yet.') + '</p>';
    const st = storedTypes(), parts = D.kind === 'delta' && D.snap ? D.snap.partitionColumns || [] : [];
    const cols = baseCols(), shown = cols.filter(x => hits(x.name));
    return '<p class="side-note">' + plural(cols.length, 'column') + (side.q ? ', ' + num(shown.length) + ' match' : '') + (D.typed ? '. Types as stored in the file.' : '. The file has no types: what each column looks like.') + '</p>'
      + '<ul class="side-list schema">' + shown.map(x => {
        const s = st[x.name], sub = s ? [s.t, s.l, s.nul ? 'nullable' : 'required'].filter(Boolean).join(' · ') : '';
        return '<li><span class="nm" title="' + esc(x.name) + '">' + esc(x.name) + '</span><span class="ty">' + esc(kindOf(x)) + '</span>' + (sub || parts.indexOf(x.name) >= 0 ? '<span class="ss">' + esc(sub) + (parts.indexOf(x.name) >= 0 ? (sub ? ' · ' : '') + 'partition' : '') + '</span>' : '') + '</li>';
      }).join('') + '</ul>';
  }
  function profPane() {
    if (!res) return '<p class="side-note">' + (busy ? 'Profiles appear once the whole file has been read.' : 'No profile yet.') + '</p>';
    const shown = res.cols.filter(x => hits(x.name));
    return '<p class="side-note">The file as read, before any step: ' + plural(res.rows, 'row') + (res.limited ? ' (the first only)' : '') + ', ' + plural(res.dupRows, 'exact duplicate row') + '. Select a column for its values.</p>'
      + '<p><button type="button" class="btn" data-act="checkstep">Check columns and fix what it finds</button></p><ul class="side-list prof">' + shown.map(x => {
        const miss = x.rows ? x.missing / x.rows : 0, fl = x.findings, worst = fl.some(f => f.level === 'high') ? 'high' : fl.some(f => f.level === 'medium') ? 'medium' : 'low', op = !!side.open[x.i];
        return '<li' + (op ? ' class="open"' : '') + '><button type="button" class="pc" data-pc="' + x.i + '" aria-expanded="' + op + '"><span class="car" aria-hidden="true">' + (op ? '▾' : '▸') + '</span><span class="nm" title="' + esc(x.name) + '">' + esc(x.name) + '</span>' + (fl.length ? '<span class="pill ' + worst + '" title="' + plural(fl.length, 'finding') + '">' + fl.length + '</span>' : '')
          + '<span class="ss">' + esc(x.kind === 'text' && !D.typed ? x.suggest.toLowerCase() : KL(x.kind)) + ' · ' + (x.capped ? 'over ' : '') + num(x.distinct) + ' distinct' + (x.unique ? ' · unique' : '') + ' · ' + F.pct(miss) + ' missing</span><span class="mbar"><i style="width:' + Math.round(miss * 100) + '%"></i></span></button>'
          + (op ? detail(x) : '') + '</li>';
      }).join('') + '</ul>';
  }
  function filePane() {
    const m = [['Name', esc(D.name)], ['Kind', esc(D.what)], ['Size', fmtBytes(D.size)]];
    if (D.kind === 'xlsx') m.push(['Sheet', esc(D.book.sheets[D.sheet].name)]);
    if (res) { m.push(['Rows', num(res.rows) + (res.limited ? ' (the first only)' : '')], ['Columns', num(res.cols.length)], ['Read in', (res.ms / 1000).toFixed(1) + ' s']); }
    const box = [dl(m)];
    try { const k = kindPairs(); if (k.length) box.push('<h4>' + esc({ csv: 'How it was read', xlsx: 'How it was read', delta: 'The Delta log' }[D.kind] || 'From the footer') + '</h4>' + dl(k)); } catch (e) { }
    const pm = D.kind === 'parquet' ? D.meta : null;
    if (pm && pm.rowGroups.length > 1) box.push('<h4>Row groups</h4>' + dl(pm.rowGroups.slice(0, 50).map((g, i) => ['#' + (i + 1), num(g.rows) + ' rows · ' + fmtBytes(g.bytes || 0)])) + (pm.rowGroups.length > 50 ? '<p class="side-note">The first 50 of ' + num(pm.rowGroups.length) + '.</p>' : ''));
    box.push('<p><button type="button" class="btn" data-act="aboutstep">' + (D.kind === 'delta' ? 'Show the history and properties as a step' : 'Show everything as a step') + '</button></p>');
    return box.join('');
  }
  function drawSide() {
    const on = sideOn(), wide = WIDE.matches;
    $('side').hidden = !on; $('nbgrid').classList.toggle('withside', on && wide); $('side').classList.toggle('drawer', on && !wide);
    $('sideBtn').hidden = !D || (on && wide); $('sideBtn').setAttribute('aria-expanded', String(on));
    if (!on) return;
    document.querySelectorAll('.side-tabs [data-tab]').forEach(b => { const sel = b.dataset.tab === side.tab; b.setAttribute('aria-selected', String(sel)); b.tabIndex = sel ? 0 : -1; if (sel) $('sidePane').setAttribute('aria-labelledby', b.id); });
    $('sideFind').hidden = side.tab === 'file';
    const pane = $('sidePane'), top = pane.scrollTop;
    pane.innerHTML = side.tab === 'schema' ? schemaPane() : side.tab === 'prof' ? profPane() : filePane();
    pane.scrollTop = top;
  }
  function showSide(on) {
    if (WIDE.matches) { side.hideWide = !on; saveSide(); } else side.showNarrow = on;
    drawSide();
    if (on) { const b = document.querySelector('.side-tabs [aria-selected=true]'); if (b) b.focus(); } else $('sideBtn').focus();
  }
  $('sideBtn').addEventListener('click', () => showSide(!sideOn()));
  $('sideClose').addEventListener('click', () => showSide(false));
  WIDE.addEventListener('change', () => { side.showNarrow = false; drawSide(); });
  document.querySelector('.side-tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; side.tab = b.dataset.tab; saveSide(); $('sidePane').scrollTop = 0; drawSide(); });
  document.querySelector('.side-tabs').addEventListener('keydown', e => {
    const tabs = Array.from(document.querySelectorAll('.side-tabs [data-tab]')), i = tabs.findIndex(b => b.dataset.tab === side.tab);
    const to = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (to < 0) return; e.preventDefault(); side.tab = tabs[to].dataset.tab; saveSide(); drawSide(); tabs[to].focus();
  });
  $('sideQ').addEventListener('input', e => { side.q = e.target.value.trim(); drawSide(); });
  $('side').addEventListener('keydown', e => { if (e.key === 'Escape' && !WIDE.matches) showSide(false); });
  document.addEventListener('mousedown', e => { if (side.showNarrow && !WIDE.matches && !e.target.closest('#side, #sideBtn')) { side.showNarrow = false; drawSide(); } });   // the drawer closes on a click beside it
  $('sidePane').addEventListener('click', e => {
    const pc = e.target.closest('[data-pc]');
    if (pc) { const i = +pc.dataset.pc; side.open[i] = !side.open[i]; drawSide(); const nb = $('sidePane').querySelector('[data-pc="' + i + '"]'); if (nb) nb.focus(); return; }
    const row = e.target.closest('[data-row]');
    if (row) { if (!WIDE.matches) showSide(false); goRow(-1, +row.dataset.row); return; }
    if (e.target.closest('[data-act=checkstep]')) {
      let k = cells.findIndex(c => c.type === 'check' && !shapedAbove(cells.indexOf(c))); if (k < 0) { k = cells.findIndex(c => isCh(c.type)); if (k < 0) k = cells.length; insert(k, 'check'); }
      if (!WIDE.matches) showSide(false);
      const id = cells[k].id; setTimeout(() => { const el = document.querySelector('.cell[data-id="' + id + '"]'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 50);
      return;
    }
    if (e.target.closest('[data-act=aboutstep]')) {
      let k = cells.findIndex(c => c.type === 'about'); if (k < 0) { insert(0, 'about'); k = 0; }
      if (!WIDE.matches) showSide(false);
      const id = cells[k].id; setTimeout(() => { const el = document.querySelector('.cell[data-id="' + id + '"]'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 50);
    }
  });

  /* ---- editing ---- */
  const cellOf = el => { const s = el.closest('.cell'); if (!s) return null; const id = +s.dataset.id; const k = cells.findIndex(c => c.id === id); return k < 0 ? null : { c: cells[k], k, el: s }; };
  function edited(k, ms) {
    touched = true; stale(k); renderHead(cells[k]);
    if (isCh(cells[k].type)) for (let j = k + 1; j < cells.length; j++) renderForm(cells[j]);   // the columns below may have changed
    for (let j = k; j < cells.length; j++) if (!cells[j].out) { const el = document.querySelector('.cell[data-id="' + cells[j].id + '"] .cell-out'); if (el) el.innerHTML = outHtml(cells[j], j); }
    const r = $('resultCell'); if (r) r.outerHTML = resultHtml();
    runSoon(ms);
  }
  $('cells').addEventListener('input', e => {
    const x = cellOf(e.target), f = e.target.dataset.f; if (!x || !f) return; const c = x.c;
    if (f === 'n' || f === 'from') { let n = parseInt(e.target.value, 10); if (!(n >= 1)) return; c[f] = f === 'n' ? Math.min(10000, n) : n; delete c.hit; edited(x.k, 500); }
    else if (f === 'val') { c.conds[+e.target.closest('[data-i]').dataset.i].val = e.target.value; edited(x.k, 500); }
    else if (f === 'text') { c.text = e.target.value; touched = true; }
    else if (f === 'to') { const before = colsAt(x.k + 1).map(cc => cc.name), key = e.target.dataset.key, v = e.target.value.trim(); if (v) c.to[key] = v; else delete c.to[key]; followRename(x.k, before); edited(x.k, 600); }
    else if (f === 'sname') { c.names[+e.target.closest('[data-i]').dataset.i] = e.target.value; edited(x.k, 600); }
    else if (isCh(c.type) && (e.target.type === 'text' || e.target.tagName === 'TEXTAREA')) { c[f] = e.target.value; edited(x.k, 600); }
  });
  $('cells').addEventListener('change', e => {
    const x = cellOf(e.target), f = e.target.dataset.f; if (!x) return; const c = x.c;
    if (e.target.dataset.lv) { const l = e.target.dataset.lv, i = c.lv.indexOf(l); if (e.target.checked && i < 0) c.lv.push(l); if (!e.target.checked && i >= 0) c.lv.splice(i, 1); x.el.querySelector('.cell-out').innerHTML = outHtml(c, x.k); return; }
    if (!f || f === 'n' || f === 'from' || e.target.type === 'text' || e.target.tagName === 'TEXTAREA') return;
    if (f === 'lfile') { const file = e.target.files && e.target.files[0]; e.target.value = ''; if (file) loadLookup(c, file); return; }
    const row = e.target.closest('[data-i]'), i = row ? +row.dataset.i : -1;
    if (c.type === 'filter' && f === 'join') c.join = e.target.value;
    else if (c.type === 'filter' && f === 'col') c.conds[i].col = e.target.value;
    else if (c.type === 'filter' && f === 'op') { c.conds[i].op = e.target.value; renderForm(c); }
    else if (f === 'fn') { const m = c.m[i]; m.fn = e.target.value; if (m.fn === 'count') m.col = ''; else if (!m.col) { const cols = colsAt(x.k), pick = (['sum', 'avg'].indexOf(m.fn) >= 0 && cols.find(cc => isNumCol(cc.name))) || cols[0]; m.col = pick ? pick.name : ''; } renderForm(c); }
    else if (f === 'mcol') c.m[i].col = e.target.value;
    else if (isCh(c.type)) {
      c[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      if (c.type === 'lookup' && f === 'lkey') c.bring = c.bring.filter(n => n !== c.lkey);
      if (f === 'how' || f === 'b' || f === 'lkey') renderForm(c);
    }
    edited(x.k, 150);
  });
  function move(k, to) {   // what reaches each step from the lower of the two places down may change
    const c = cells.splice(k, 1)[0]; cells.splice(to, 0, c);
    clearFrom(Math.min(k, to));
  }
  function closeMenus() { document.querySelectorAll('.addmenu').forEach(m => m.remove()); document.querySelectorAll('.addbtn[aria-expanded=true]').forEach(b => b.setAttribute('aria-expanded', 'false')); }
  function insert(k, type, o, quiet) {
    const c = newCell(type, o);
    if (type === 'sum' && res) {   // a first guess: a short text column to group by, a number column to add up
      const cols = colsAt(k), g = cols.find(x => { const r = srcRes(x); return r && !r.capped && r.distinct > 1 && r.distinct <= 50 && !isNumCol(x.name) && x.kind !== 'date' && x.kind !== 'datetime'; });
      const m = cols.find(x => isNumCol(x.name, k) && !(srcRes(x) || {}).unique && !/(^|[^a-z])(id|key|code|no|number)$/i.test(x.name));
      if (g) c.group = [g.name]; if (m) c.m.push({ fn: 'sum', col: m.name });
    }
    if (type === 'key' && res) { const cols = colsAt(k), u = cols.find(x => (srcRes(x) || {}).unique) || cols.find(x => /(^|[^a-z])(id|key|no|number|code)$/i.test(x.name)); if (u) c.cols = [u.name]; }
    if (type === 'filter' && !o) { const cols = colsAt(k); if (cols.length) c.conds[0].col = cols[0].name; }
    cells.splice(k, 0, c); touched = true;
    if (isCh(type)) clearFrom(k + 1);
    if (quiet) return c;
    renderAll(); runSoon(type === 'filter' || type === 'note' || isCh(type) ? 400 : 0);
    const el = document.querySelector('.cell[data-id="' + c.id + '"]');
    if (el) { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); const f = el.querySelector('textarea, input[type=text], select, .chip, input'); if (f) f.focus({ preventScroll: true }); }
    return c;
  }
  /* a row number clicked in a result: show that row and its neighbours in a step right below */
  function goRow(k, n) {
    const nx = cells[k + 1], from = Math.max(1, n - 5);
    if (nx && nx.type === 'rows' && nx.auto) { nx.from = from; nx.n = 11; nx.hit = n; nx.out = null; renderForm(nx); renderHead(nx); runSoon(0); }
    else insert(k + 1, 'rows', { n: 11, from, hit: n, auto: true });
    const id = cells[k + 1].id; setTimeout(() => { const el = document.querySelector('.cell[data-id="' + id + '"]'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 50);
  }
  $('cells').addEventListener('click', e => {
    const t = e.target;
    const add = t.closest('[data-add]');
    if (add) { const at = +add.closest('.adder').dataset.at; closeMenus(); insert(at, add.dataset.add); return; }
    const menuBtn = t.closest('[data-act=menu]');
    if (menuBtn) {
      const open = menuBtn.getAttribute('aria-expanded') === 'true'; closeMenus(); if (open) return;
      menuBtn.setAttribute('aria-expanded', 'true');
      const m = document.createElement('div'); m.className = 'addmenu'; m.setAttribute('role', 'menu');
      m.innerHTML = MENU.map(([g, types]) => '<div class="mgroup" role="presentation">' + esc(g) + '</div>' + types.map(ty => '<button type="button" role="menuitem" data-add="' + ty + '"><b>' + esc(label(ty)) + '</b><span>' + esc(DEF(ty).hint) + '</span></button>').join('')).join('');
      menuBtn.after(m); m.querySelector('button').focus(); return;
    }
    const rb = t.closest('#resultCell [data-act]');
    if (rb) { if (rb.dataset.act === 'dlres') exportResult(rb.dataset.fmt); else if (rb.dataset.act === 'checkres') insert(cells.length, 'check'); return; }
    const rowBtn = t.closest('[data-row]');
    if (rowBtn) { const x = cellOf(rowBtn); if (x) goRow(x.k, +rowBtn.dataset.row); return; }
    const x = cellOf(t); if (!x) return; const c = x.c, k = x.k;
    const chip = t.closest('[data-chip]');
    if (chip) { const list = { keep: c.keep, group: c.group, key: c.cols, cols: c.cols, bring: c.bring }[chip.dataset.chip], n = chip.dataset.name, i = list.indexOf(n); if (i >= 0) list.splice(i, 1); else list.push(n); chip.setAttribute('aria-pressed', String(i < 0)); if (i >= 0 && chip.title) chip.remove(); if (c.type === 'cols' || c.type === 'combine') renderForm(c); edited(k, 400); return; }
    const th = t.closest('[data-sk]');
    if (th && c.out && c.out.sort) { const kk = +th.dataset.sk, o = c.out; o.sort = { k: kk, asc: o.sort.k === kk ? !o.sort.asc : kk < o.ng }; x.el.querySelector('.cell-out').innerHTML = outHtml(c, k); return; }
    const tr = t.closest('tr.c');
    if (tr && c.out && c.out.r) { toggleCol(tr, c.out.r); return; }
    const b = t.closest('[data-act]'); if (!b) return;
    switch (b.dataset.act) {
      case 'run': stale(k); renderOuts(); runSoon(0); break;
      case 'fold': c.fold = !c.fold; x.el.classList.toggle('folded', c.fold); b.setAttribute('aria-expanded', String(!c.fold)); break;
      case 'up': if (k) { move(k, k - 1); touched = true; renderAll(); runSoon(0); } break;
      case 'down': if (k < cells.length - 1) { move(k, k + 1); touched = true; renderAll(); runSoon(0); } break;
      case 'del': { cells.splice(k, 1); touched = true; if (isCh(c.type)) clearFrom(k); renderAll(); runSoon(0); const nb = document.querySelector('.adder[data-at="' + k + '"] .addbtn'); if (nb) nb.focus({ preventScroll: true }); break; }
      case 'edit': c.edit = true; renderForm(c); x.el.querySelector('.cell-out').innerHTML = ''; { const ta = x.el.querySelector('textarea'); if (ta) ta.focus(); } break;
      case 'done': c.edit = false; renderForm(c); x.el.querySelector('.cell-out').innerHTML = outHtml(c, k); break;
      case 'cadd': c.conds.push({ col: (colsAt(k)[0] || {}).name || '', op: 'has', val: '' }); renderForm(c); renderHead(c); break;
      case 'cdel': c.conds.splice(+b.closest('[data-i]').dataset.i, 1); renderForm(c); edited(k, 150); break;
      case 'madd': { const cols = colsAt(k), m = cols.find(cc => isNumCol(cc.name)) || cols[0]; c.m.push({ fn: m && isNumCol(m.name) ? 'sum' : 'filled', col: m ? m.name : '' }); renderForm(c); edited(k, 150); break; }
      case 'mdel': c.m.splice(+b.closest('[data-i]').dataset.i, 1); renderForm(c); edited(k, 150); break;
      case 'tidy': { const cols = colsAt(k), how = b.dataset.how, before = colsAt(k + 1).map(cc => cc.name); c.to = {}; if (how) { const nn = ST.renameAll(cols.map(cc => cc.name), how); cols.forEach((cc, i) => { if (nn[i] !== cc.name) c.to[i + ':' + cc.name] = nn[i]; }); } followRename(k, before); renderForm(c); edited(k, 0); break; }
      case 'sadd': c.names.push(''); renderForm(c); edited(k, 150); break;
      case 'sdel': c.names.splice(+b.closest('[data-i]').dataset.i, 1); renderForm(c); edited(k, 150); break;
      case 'fix': case 'fixall': {
        const r = c.out && c.out.r; if (!r) break;
        const todo = b.dataset.act === 'fix' ? [r.findings[+b.dataset.fi]] : r.findings.filter(f => c.lv.indexOf(f.level) >= 0);
        let added = 0; todo.forEach(f => { if (addFix(k, f, r)) added++; });
        if (added) { renderAll(); runSoon(0); const nx = cells[k + 1]; if (nx && b.dataset.act === 'fixall') setTimeout(() => { const el = document.querySelector('.cell[data-id="' + nx.id + '"]'); if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 50); }
        break;
      }
      case 'dlsum': if (c.out && c.out.r) saveSum(c, b.dataset.fmt); break;
      case 'dlcols': if (c.out && c.out.r) S.saveBlob(fileBase() + '_column_checks.csv', new Blob([F.columnsCsv(c.out.r)], { type: 'text/csv;charset=utf-8' })); break;
      case 'allf': c.allf = !c.allf; x.el.querySelector('.cell-out').innerHTML = outHtml(c, k); break;
      case 'copysum': if (c.out && c.out.r) S.copyText(F.summaryText(c.out.r, { name: D.name, what: D.what }), b); break;
    }
  });
  $('cells').addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.querySelector('.addmenu')) { const b = document.querySelector('.addbtn[aria-expanded=true]'); closeMenus(); if (b) b.focus(); return; }
    const tr = e.target.closest('tr.c'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); const x = cellOf(tr); if (x && x.c.out) toggleCol(tr, x.c.out.r); }
  });
  document.addEventListener('click', e => { if (!e.target.closest('.adder')) closeMenus(); });
  function toggleCol(tr, r) {
    const open = tr.getAttribute('aria-expanded') === 'true', nx = tr.nextElementSibling;
    if (nx && nx.classList.contains('d')) nx.remove();
    tr.setAttribute('aria-expanded', open ? 'false' : 'true');
    if (!open) { const d = document.createElement('tr'); d.className = 'd'; d.innerHTML = '<td colspan="6">' + detail(r.cols[+tr.dataset.col]) + '</td>'; tr.after(d); }
  }

  async function saveSum(c, fmt) {
    const rows = sortedSum(c.out).map(g => g.key.concat(g.vals));
    if (fmt !== 'xlsx') { S.saveBlob(fileBase() + '_summary.csv', new Blob(['\uFEFF' + F.csvLine(c.out.heads) + rows.map(F.csvLine).join('')], { type: 'text/csv;charset=utf-8' })); return; }
    const w = XL.writer(c.out.heads, 'Summary'); rows.forEach(r => w.add(r.map(v => (typeof v === 'number' && !isFinite(v) ? null : v))));
    S.saveBlob(fileBase() + '_summary.xlsx', await w.finish());
  }
  /* ---- download: every row that reaches a step, written as CSV or .xlsx in the browser ---- */
  const fileBase = () => (D.name.replace(/\.[^.]+$/, '').replace(/ \(.*\)$/, '').replace(/[^\w.-]+/g, '_') || 'file');
  async function exportResult(fmt) {
    if (!D || busy) return;
    const rts = []; let cols = baseCols();
    try {
      for (const c of cells) if (isCh(c.type)) { if (c.type === 'same' && !c.map) throw new Error('Let the steps finish running first.'); const rt = ST.make(c, cols, ctx()); rts.push(rt); cols = rt.cols; }
    } catch (e) { $('status').innerHTML = S.msg('err', esc(e.message)); return; }
    const names = cols.map(x => x.name), xl = fmt === 'xlsx' ? XL.writer(names, 'Result') : null, parts = xl ? null : ['﻿' + F.csvLine(names)];
    let n = 0, last = Date.now(), seen = 0;
    stopReq = false; busyOn(true, 'Writing the result…');
    try {
      await D.read({
        limit: +cfg.limit || null, progress: () => { }, onHeader: () => { },
        onBatch: async raw => {
          const start = seen; seen += raw.n;
          let b = { n: raw.n, cols: raw.cols, rowNos: raw.rowNos || Array.from({ length: raw.n }, (_, i) => start + i + 1) };
          for (const rt of rts) if (b.n) b = rt.apply(b);
          let chunk = '';
          for (let i = 0; i < b.n; i++) {
            if (xl) { if (xl.add(b.cols.map(x => x[i]))) n++; continue; }
            chunk += F.csvLine(b.cols.map(x => { const v = x[i]; return typeof v === 'boolean' ? (v ? 'true' : 'false') : v; })); n++;
          }
          if (chunk) parts.push(chunk);
          if (Date.now() - last > 80) { last = Date.now(); $('progText').textContent = 'Read ' + num(seen) + ' rows…'; await new Promise(r => setTimeout(r, 0)); }
          if (stopReq) return 'stop';
        }
      });
    } catch (e) { busyOn(false); $('status').innerHTML = S.msg('err', esc(e.message)); return; }
    const stopped = stopReq; let blob;
    if (xl) { $('progText').textContent = 'Packing the workbook…'; try { blob = await xl.finish(); } catch (e) { busyOn(false); $('status').innerHTML = S.msg('err', esc(e.message)); return; } }
    else blob = new Blob(parts, { type: 'text/csv;charset=utf-8' });
    busyOn(false);
    S.saveBlob(fileBase() + (rts.length ? '_result' : '_rows') + (xl ? '.xlsx' : '.csv'), blob);
    const more = [];
    if (xl && xl.dropped) more.push(num(xl.dropped) + ' more rows didn’t fit: an Excel sheet holds 1,048,576 rows. Download a CSV for all of them');
    if (xl && xl.wide) more.push('only the first 16,384 columns fit in Excel');
    if (xl && xl.cut) more.push(plural(xl.cut, 'value') + ' cut to Excel’s 32,767 characters');
    $('status').innerHTML = S.msg(stopped || more.length ? 'warn' : 'ok', 'Downloaded ' + plural(n, 'row') + (stopped ? ' (stopped early)' : '') + '.' + (more.length ? ' ' + esc(more.join('; ')) + '.' : ''));
  }
  async function loadLookup(c, f) {
    $('status').innerHTML = S.msg('info', 'Reading ' + esc(f.name) + '…');
    try {
      const L = await readAll(f); c.look = L;
      const k = cells.indexOf(c), here = colsAt(k).map(x => x.name);
      if (!c.lkey || L.names.indexOf(c.lkey) < 0) c.lkey = L.names.find(n => here.indexOf(n) >= 0) || L.names[0] || '';
      if (!c.key || here.indexOf(c.key) < 0) c.key = here.indexOf(c.lkey) >= 0 ? c.lkey : '';
      c.bring = c.bring.filter(n => L.names.indexOf(n) >= 0 && n !== c.lkey);
      $('status').innerHTML = L.cut ? S.msg('warn', 'Only the first 2,000,000 rows of ' + esc(f.name) + ' were read.') : '';
      if (k >= 0) { renderForm(c); edited(k, 0); }
    } catch (e) { $('status').innerHTML = S.msg('err', esc(f.name) + ': ' + esc(e.message)); }
  }

  /* ---- opening: buttons, the whole page as a drop target ---- */
  $('runAll').addEventListener('click', () => { cells.forEach(c => { c.out = null; c.err = null; }); res = null; renderAll(); runSoon(0); });
  $('stopBtn').addEventListener('click', () => { stopReq = true; });
  const pickOne = e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) openFile(f); };
  $('pickFile').addEventListener('change', pickOne);
  document.querySelectorAll('.pickAlt').forEach(el => el.addEventListener('change', pickOne));
  $('pickFolder').addEventListener('change', e => {
    const list = Array.from(e.target.files || []); e.target.value = ''; if (!list.length) return;
    const top = (list[0].webkitRelativePath || '').split('/')[0];
    openFolder(list.map(f => ({ path: top ? (f.webkitRelativePath || f.name).split('/').slice(1).join('/') : f.name, file: f })), top);
  });
  function walkEntry(entry, path, out) {
    return new Promise(done => {
      if (entry.isFile) entry.file(f => { out.push({ path: path + f.name, file: f }); done(); }, () => done());
      else if (entry.isDirectory) {
        const rd = entry.createReader(), all = [];
        const more = () => rd.readEntries(async ents => { if (!ents.length) { for (const en of all) await walkEntry(en, path + entry.name + '/', out); done(); } else { all.push(...ents); more(); } }, () => done());
        more();
      } else done();
    });
  }
  let dragN = 0;
  const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0;
  document.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragN++; $('dropVeil').hidden = false; });
  document.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) $('dropVeil').hidden = true; });
  document.addEventListener('drop', async e => {
    if (!hasFiles(e)) return; e.preventDefault(); dragN = 0; $('dropVeil').hidden = true;
    const items = Array.from(e.dataTransfer.items || []).map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (items.length === 1 && items[0].isDirectory) {
      busyOn(true, 'Listing the folder…'); const out = []; await walkEntry(items[0], '', out); busyOn(false);
      const pre = items[0].name + '/'; openFolder(out.map(x => ({ path: x.path.indexOf(pre) === 0 ? x.path.slice(pre.length) : x.path, file: x.file })), items[0].name);
    } else { const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (f) openFile(f); }
  });

  /* ---- example, clear ---- */
  function example() { const d = csvData(bytesSrc('orders_example.csv', new TextEncoder().encode(window.DFR_EXAMPLE()))); d.example = true; touched = false; setData(d); }
  $('loadExample').addEventListener('click', () => { store.del('blank'); example(); });
  function blank() {
    if (busy) { interrupt = true; stopReq = true; }
    D = null; res = null; base = null; cells = []; touched = false; result = { out: null, err: null }; $('status').innerHTML = '';
    document.querySelectorAll('[data-only="delta"],[data-only="tables"]').forEach(el => { el.hidden = true; }); $('deltaOpts').hidden = true;
    document.querySelectorAll('[data-only]').forEach(el => { const k = el.dataset.only.split(' '); if (k[0] !== 'delta' && k[0] !== 'tables') el.hidden = k.indexOf('csv') < 0; });
    drawCard(); renderAll();
  }
  S.clearSetup({ onClear() { cfg = Object.assign({}, BLANK); store.clear(); store.set('blank', true); fill(); blank(); } });

  const showExample = load(); fill(); S.nav();
  if (showExample) example(); else blank();
})();
