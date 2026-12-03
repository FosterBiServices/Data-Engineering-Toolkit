/* Data File Explorer: page wiring. The file stays in the browser; only the settings are saved (dex.cfg). */
(function () {
  'use strict';
  const S = window.DE_SUITE, R = window.DFR_READ, F = window.DFR, $ = S.$, esc = S.esc;
  const store = S.store('dex.');
  const BLANK = { limit: '0', sep: '', encoding: '', header: true, show: 100 };
  const PREVIEW_MAX = 10000;
  let cfg, st, D = null, res = null, busy = false, stopReq = false, gridRows = null, keySel = [], sumG = [], sumM = [{ fn: 'count', col: null }], sumRes = null;

  /* ---- settings ---- */
  function load() {
    const s = store.get('cfg', null), o = s && typeof s === 'object' ? s : {};
    cfg = Object.assign({}, BLANK);
    if (['0', '100000', '1000000', '10000000'].indexOf(o.limit) >= 0) cfg.limit = o.limit;
    if (['', ',', ';', 'tab', '|'].indexOf(o.sep) >= 0) cfg.sep = o.sep;
    if (['', 'utf-8', 'windows-1252', 'utf-16le'].indexOf(o.encoding) >= 0) cfg.encoding = o.encoding;
    if (typeof o.header === 'boolean') cfg.header = o.header;
    const n = parseInt(o.show, 10); if (n >= 1 && n <= PREVIEW_MAX) cfg.show = n;
    st = { example: !s && !store.get('blank', false) };
  }
  const save = () => { store.set('cfg', cfg); store.del('blank'); };
  function fill() {
    document.querySelectorAll('[data-k]').forEach(el => { const v = cfg[el.dataset.k]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; });
  }
  document.addEventListener('change', e => {
    const el = e.target; if (!el.dataset || !el.dataset.k) return;
    const k = el.dataset.k;
    if (k === 'show') { let n = parseInt(el.value, 10); if (!(n >= 1)) n = 100; cfg.show = Math.min(PREVIEW_MAX, n); el.value = cfg.show; save(); showRows(); return; }
    cfg[k] = el.type === 'checkbox' ? el.checked : el.value; save();
    if (D && (k === 'limit' || (D.kind === 'csv' && (k === 'sep' || k === 'encoding' || k === 'header')))) run();
  });

  /* ---- sources ---- */
  const fileSrc = (f, path) => ({ name: f.name, path: path || f.name, size: f.size, file: f, read: async (a, b) => new Uint8Array(await f.slice(a, b).arrayBuffer()) });
  const bytesSrc = (name, bytes) => ({ name, path: name, size: bytes.length, read: async (a, b) => bytes.subarray(a, b) });
  const fmtBytes = n => (n < 1024 ? n + ' bytes' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');
  const num = n => Number(n).toLocaleString('en-US');

  async function looksParquet(src) { if (src.size < 12) return false; const h = await src.read(0, 4); return String.fromCharCode.apply(null, h) === 'PAR1'; }

  /* one file: CSV or Parquet */
  async function openFile(f) {
    const src = fileSrc(f), ext = (/\.[^.]+$/.exec(f.name) || [''])[0].toLowerCase();
    if (/^\.(xlsx|xlsm|xls|xlsb)$/.test(ext)) return fail('Excel files can’t be opened here. In Excel, use File > Save As > CSV, then open the CSV.');
    if (/^\.(json|jsonl|avro|orc|zip|gz)$/.test(ext)) return fail('The page reads CSV and text files, Parquet and Delta tables. ' + ext + ' files can’t be opened here.');
    if (ext === '.crc' || f.name === '_last_checkpoint') return fail('That file is part of a Delta table. Choose the table’s folder instead (Choose a folder).');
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
  /* a folder: a Delta table, or Parquet files (hive-style key=value folders become columns) */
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
    fail('That folder has no Delta log (_delta_log) and no Parquet files.' + (csv.length ? ' It has ' + csv.length + ' CSV files: open them one at a time with Choose a file.' : ''));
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
    vsel.onchange = () => { data.version = +vsel.value; run(); };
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

  /* ---- reading with progress ---- */
  async function pass(onHeader, onBatch, limit) {
    let last = Date.now(), rows = 0, frac = 0;
    const tick = async () => {
      if (Date.now() - last > 80) {
        last = Date.now();
        $('progBar').style.width = Math.min(100, Math.round(frac * 100)) + '%';
        $('progText').textContent = 'Read ' + num(rows) + ' rows…';
        await new Promise(r => setTimeout(r, 0));
      }
    };
    return D.read({
      limit: limit || null,
      progress: f => { frac = f; },
      onHeader,
      onBatch: async b => { rows += b.n; onBatch(b); await tick(); if (stopReq) return 'stop'; }
    });
  }
  function busyOn(on, label) {
    busy = on; $('progress').hidden = !on; if (on) { stopReq = false; $('progBar').style.width = '0%'; $('progText').textContent = label || 'Reading…'; }
    document.querySelectorAll('#keyRun').forEach(b => { b.disabled = on; });
  }
  function fail(msg) { busyOn(false); $('status').innerHTML = S.msg('err', esc(msg)); }

  function setData(d) {
    D = d; st.example = d.example === true; $('exampleBanner').hidden = !st.example;
    document.querySelectorAll('[data-only="csv"]').forEach(el => { el.hidden = d.kind !== 'csv'; });
    if (d.kind !== 'delta') { $('deltaVersion').closest('[data-only]').hidden = true; if (d.kind !== 'delta') $('deltaTable').closest('[data-only]').hidden = true; }
    keySel = []; sumG = []; sumM = [{ fn: 'count', col: null }]; sumRes = null; run();
  }

  async function run() {
    if (!D) return;
    if (busy) { stopReq = true; setTimeout(run, 120); return; }
    busyOn(true, 'Opening ' + D.name + '…'); $('status').innerHTML = '';
    const t0 = Date.now(); let prof = null;
    try {
      const extra = await pass((names, kinds) => { prof = F.profiler(names, kinds, { preview: PREVIEW_MAX }); }, b => prof.add(b), +cfg.limit || null);
      const stopped = stopReq;
      res = prof.finish(Object.assign({ typed: !!D.typed, delta: D.kind === 'delta' }, extra || {}));
      res.ms = Date.now() - t0; res.stopped = stopped || (extra && extra.csv && extra.csv.stopped); res.limited = +cfg.limit && res.rows >= +cfg.limit;
      busyOn(false); render();
    } catch (e) {
      busyOn(false);
      $('status').innerHTML = S.msg('err', esc(e && e.message ? e.message : String(e)));
      ['secRows', 'secCheck', 'secSum', 'secKey', 'secAbout'].forEach(id => { $(id).hidden = true; });
    }
  }

  /* ---- render ---- */
  const KL = k => F.KIND_LABEL[k] || k;
  function cell(v, kind) {
    if (v === null || v === undefined) return '<td><span class="nullv">null</span></td>';
    if (v === '') return '<td><span class="nullv">empty</span></td>';
    const s = typeof v === 'string' ? v : String(v), cut = s.length > 300 ? s.slice(0, 300) + '…' : s;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(cut);
    const body = (m[1] ? '<span class="sp">' + esc(m[1]) + '</span>' : '') + esc(m[2]) + (m[3] ? '<span class="sp">' + esc(m[3]) + '</span>' : '');
    const isNum = kind === 'integer' || kind === 'number' || kind === 'decimal';
    return '<td' + (isNum ? ' class="num"' : '') + (s.length > 40 ? ' title="' + esc(s.slice(0, 2000)) + '"' : '') + '>' + body + '</td>';
  }
  function render() {
    ['secRows', 'secCheck', 'secSum', 'secKey', 'secAbout'].forEach(id => { $(id).hidden = false; });
    const msgs = [];
    if (res.stopped) msgs.push(S.msg('warn', 'Stopped after ' + num(res.rows) + ' rows. Everything below is about those rows only.'));
    else if (res.limited) msgs.push(S.msg('warn', 'Only the first ' + num(res.rows) + ' rows were checked (Rows to check). Choose All rows to check the whole file.'));
    if (D.kind === 'delta' && D.deleted) msgs.push(S.msg('ok', num(D.deleted) + ' deleted row' + (D.deleted > 1 ? 's' : '') + ' (marked in deletion vectors) left out, as Databricks does.'));
    $('status').innerHTML = msgs.join('');
    const st2 = [['File', D.name], ['Type', D.what + (D.kind === 'delta' ? ', version ' + D.version : '')], ['Size', fmtBytes(D.size)], ['Rows', num(res.rows)], ['Columns', num(res.cols.length)], ['Exact duplicate rows', num(res.dupRows)], ['Read in', (res.ms / 1000).toFixed(1) + ' s']];
    $('fileStats').innerHTML = st2.map(x => '<span class="stat">' + esc(x[0]) + ' <b>' + esc(x[1]) + '</b></span>').join('');
    $('fCol').innerHTML = '<option value="">(no filter)</option>' + res.cols.map((c, i) => '<option value="' + i + '">' + esc(c.name) + '</option>').join('');
    $('fVal').value = ''; gridRows = null;
    showRows(); renderFinds(); renderCols(); renderSum(); renderKey(); renderAbout();
  }
  function head() {
    return '<thead><tr><th class="rn">#</th>' + res.cols.map(c => '<th>' + esc(c.name) + '<small>' + esc(c.kind === 'text' && D.kind === 'csv' ? c.suggest.toLowerCase() : KL(c.kind).toLowerCase()) + '</small></th>').join('') + '</tr></thead>';
  }
  function drawGrid(rows, note, hit) {
    $('grid').innerHTML = head() + '<tbody>' + rows.map(r => '<tr' + (hit && r.n === hit ? ' class="hit" id="hitRow"' : '') + '><td class="rn">' + num(r.n) + '</td>' + r.v.map((v, i) => cell(v, res.cols[i].kind)).join('') + '</tr>').join('') + '</tbody>';
    $('rowNote').textContent = note || '';
  }
  function showRows() {
    if (!res) return;
    const n = cfg.show, ci = $('fCol').value, op = $('fOp').value;
    if (ci === '') { const rows = res.preview.slice(0, n).map((v, i) => ({ n: i + 1, v })); drawGrid(rows, rows.length < res.rows ? 'Showing ' + num(rows.length) + ' of ' + num(res.rows) + ' rows.' : ''); return; }
    filterRows(+ci, op, $('fVal').value);
  }
  /* filters and "go to row" read the file again, so they cover every row, not just the first ones */
  let scanId = 0;
  async function scan(match, max, note, hit) {
    const id = ++scanId; if (busy) { stopReq = true; await new Promise(r => setTimeout(r, 150)); }
    const out = []; let n = 0; busyOn(true, 'Searching…');
    try {
      await pass(() => { }, b => { if (id !== scanId) { stopReq = true; return; } for (let i = 0; i < b.n; i++) { n++; const row = b.cols.map(c => c[i]); if (match(row, n) && out.length < max) out.push({ n, v: row }); } if (out.length >= max && !hit) stopReq = true; if (hit && n > hit + 3) stopReq = true; }, +cfg.limit || null);
    } catch (e) { $('status').innerHTML = S.msg('err', esc(e.message)); }
    busyOn(false); if (id !== scanId) return;
    drawGrid(out, typeof note === 'function' ? note(out) : note, hit);
    if (hit) { const el = $('hitRow'); if (el) el.scrollIntoView({ block: 'center' }); }
  }
  /* the Step 2 filter as a test on a row, or null when there is none (or it has no text yet) */
  function filterFn() {
    const cs = $('fCol').value, op = $('fOp').value, val = $('fVal').value; if (cs === '') return null;
    const ci = +cs, t = filterTest(op, val); if (!t) return null;
    return { test: r => t(r[ci]), text: res.cols[ci].name + ' ' + $('fOp').selectedOptions[0].textContent + (op === 'has' || op === 'eq' ? ' "' + val + '"' : '') };
  }
  function filterTest(op, val) {
    if ((op === 'has' || op === 'eq') && !val) return null;
    const v = val.toLowerCase();
    return {
      has: x => x != null && String(x).toLowerCase().indexOf(v) >= 0,
      eq: x => x != null && String(x) === val,
      empty: x => x == null || String(x).trim() === '',
      filled: x => x != null && String(x).trim() !== '',
      spaces: x => typeof x === 'string' && x !== x.trim() && x.trim() !== ''
    }[op];
  }
  function filterRows(ci, op, val) {
    if (!res || !D) return;
    const v = val.toLowerCase(), test = {
      has: x => x != null && String(x).toLowerCase().indexOf(v) >= 0,
      eq: x => x != null && String(x) === val,
      empty: x => x == null || String(x).trim() === '',
      filled: x => x != null && String(x).trim() !== '',
      spaces: x => typeof x === 'string' && x !== x.trim() && x.trim() !== ''
    }[op];
    if ((op === 'has' || op === 'eq') && !val) { drawGrid(res.preview.slice(0, cfg.show).map((r, i) => ({ n: i + 1, v: r })), 'Type something to look for.'); return; }
    scan(r => test(r[ci]), cfg.show, out => (out.length ? num(out.length) + (out.length >= cfg.show ? '+' : '') + ' matching row' + (out.length === 1 ? '' : 's') + '.' : 'No rows match.'));
  }
  function goRow(n) {
    if (!res || !D) return;
    $('fCol').value = ''; $('secRows').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (n <= res.preview.length) { const s = Math.max(0, n - 6); drawGrid(res.preview.slice(s, s + 12).map((v, i) => ({ n: s + i + 1, v })), 'Row ' + num(n) + ' and the rows around it. Choose Show the first … rows to go back.', n); const el = $('hitRow'); if (el) setTimeout(() => el.scrollIntoView({ block: 'center' }), 300); return; }
    scan((r, i) => i >= n - 5 && i <= n + 5, 11, 'Row ' + num(n) + ' and the rows around it.', n);
  }
  let fTimer = null;
  ['fCol', 'fOp'].forEach(id => $(id).addEventListener('change', () => { $('fVal').hidden = ['empty', 'filled', 'spaces'].indexOf($('fOp').value) >= 0; showRows(); }));
  $('fVal').addEventListener('input', () => { clearTimeout(fTimer); fTimer = setTimeout(showRows, 450); });

  const exBtns = ex => (ex && ex.length ? '<div class="exs">' + ex.map(e => '<button type="button" data-row="' + e.row + '" title="Show row ' + e.row + '">row ' + num(e.row) + ': ' + esc(typeof e.v === 'string' ? (e.v.length > 60 ? JSON.stringify(e.v.slice(0, 60)) + '…' : JSON.stringify(e.v)) : String(e.v)) + '</button>').join('') + '</div>' : '');
  const LV = { high: ['high', 'High'], medium: ['medium', 'Medium'], info: ['low', 'Info'] };
  function renderFinds() {
    const on = Array.from(document.querySelectorAll('#levelFilter input')).filter(x => x.checked).map(x => x.value);
    const list = res.findings.filter(f => on.indexOf(f.level) >= 0);
    $('finds').innerHTML = list.map(f => '<li><div class="h"><span class="pill ' + LV[f.level][0] + '">' + LV[f.level][1] + '</span>' + (f.col ? '<span class="col">' + esc(f.col) + '</span>' : '') + '<b>' + esc(f.title) + '</b></div><p>' + esc(f.detail) + '</p>' + exBtns(f.ex) + '</li>').join('');
    const cnt = { high: 0, medium: 0, info: 0 }; res.findings.forEach(f => cnt[f.level]++);
    document.querySelectorAll('#levelFilter input').forEach(x => { x.nextElementSibling.textContent = LV[x.value][1] + ' ' + cnt[x.value]; });
    if (!res.findings.length) $('finds').innerHTML = '<li>Nothing stood out. Still look at the columns below: the page can’t know what the values should be.</li>';
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-row]'); if (b) goRow(+b.dataset.row); });
  $('levelFilter').addEventListener('change', renderFinds);

  function range(c) {
    if (c.dmin) return esc(c.dmin) + ' to ' + esc(c.dmax);
    if (c.min != null) return esc(F.fmt(c.min)) + ' to ' + esc(F.fmt(c.max));
    if (c.kind === 'boolean') return num(c.t) + ' true, ' + num(c.f) + ' false';
    if (c.lmin != null) return 'length ' + c.lmin + (c.lmax !== c.lmin ? ' to ' + num(c.lmax) : '');
    return '';
  }
  function renderCols() {
    $('colTable').innerHTML = '<thead><tr><th>Column</th><th>Type</th><th>Missing</th><th>Distinct</th><th>Range</th><th>Findings</th></tr></thead><tbody>' + res.cols.map(c => {
      const miss = c.rows ? c.missing / c.rows : 0, fl = c.findings, worst = fl.some(f => f.level === 'high') ? 'high' : fl.some(f => f.level === 'medium') ? 'medium' : 'low';
      const type = c.kind === 'text' && D.kind === 'csv' ? esc(c.suggest) : esc(KL(c.kind)) + (c.kind === 'text' && c.suggest !== 'Text' && !/empty/.test(c.suggest) ? '<br><span class="muted small">looks like ' + esc(c.suggest.toLowerCase()) + '</span>' : '');
      return '<tr class="c" tabindex="0" data-col="' + c.i + '" aria-expanded="false"><td class="nm">' + esc(c.name) + '</td><td>' + type + '</td><td class="mini">' + F.pct(miss) + '<span class="mbar"><i style="width:' + Math.round(miss * 100) + '%"></i></span></td><td>' + (c.capped ? 'over ' : '') + num(c.distinct) + (c.unique ? ' <span class="pill ok">unique</span>' : '') + '</td><td>' + range(c) + '</td><td>' + (fl.length ? '<span class="pill ' + worst + '">' + fl.length + '</span>' : '') + '</td></tr>';
    }).join('') + '</tbody>';
  }
  function detail(c) {
    const box = [], shown = c.rows - c.nulls;
    const vb = (rows, total) => '<ul class="vbars">' + rows.map(([v, n]) => '<li><span class="v" title="' + esc(String(v).slice(0, 500)) + '">' + (v === '' ? '<span class="nullv">empty</span>' : esc(String(v).length > 80 ? String(v).slice(0, 80) + '…' : String(v))) + '</span><span class="n">' + num(n) + ' · ' + F.pct(total ? n / total : 0) + '</span><span class="mbar"><i style="width:' + Math.round((total ? n / total : 0) * 100) + '%"></i></span></li>').join('') + '</ul>';
    if (c.top.length) box.push('<div><h4>Most common values</h4>' + vb(c.top, shown) + (c.capped ? '<p class="note">More than ' + num(F.DISTINCT_MAX) + ' distinct values: counts are for values seen before that.</p>' : '') + '</div>');
    const kv = []; const k = (a, b) => kv.push('<dt>' + esc(a) + '</dt><dd>' + b + '</dd>');
    k('Rows', num(c.rows)); k('Null', num(c.nulls)); if (c.kind === 'text' || c.empty) { k('Empty text', num(c.empty)); k('Only spaces', num(c.blank)); } if (c.ph) k('NULL, N/A and the like', num(c.ph));
    k('Distinct', (c.capped ? 'over ' : '') + num(c.distinct));
    if (c.lmin != null) k('Length', c.lmin + ' to ' + num(c.lmax) + ' (average ' + c.lavg.toFixed(1) + ')');
    box.push('<div><h4>Values</h4><dl class="kv">' + kv.join('') + '</dl></div>');
    if (c.kind === 'text' && Object.keys(c.kinds).length) {
      const names = { int: 'Whole numbers', dec: 'Decimal numbers', sym: 'Numbers with symbols ($ , % brackets)', date: 'Dates', datetime: 'Dates with a time', time: 'Times', bool: 'True / false, yes / no', text: 'Other text' };
      const tot = Object.values(c.kinds).reduce((a, b) => a + b, 0);
      box.push('<div><h4>What the text looks like</h4>' + vb(Object.entries(c.kinds).sort((a, b) => b[1] - a[1]).map(([kk, n]) => [names[kk] || kk, n]), tot) + (Object.keys(c.fmts).length ? '<p class="note">Date formats: ' + Object.entries(c.fmts).map(([f, n]) => esc(f.replace(/\?/g, 'd or m')) + ' (' + num(n) + ')').join(', ') + '</p>' : '') + '</div>');
    }
    if (c.numN) {
      const nk = []; const q = (a, b) => nk.push('<dt>' + a + '</dt><dd>' + esc(F.fmt(b)) + '</dd>');
      q('Smallest', c.min); q('1st percentile', c.p[0]); q('Lower quartile', c.p[1]); q('Median', c.p[2]); q('Upper quartile', c.p[3]); q('99th percentile', c.p[4]); q('Largest', c.max); q('Mean', c.mean); q('Std deviation', c.sd);
      nk.push('<dt>Zeros</dt><dd>' + num(c.zeros) + '</dd><dt>Negative</dt><dd>' + num(c.neg) + '</dd>'); if (c.dp) nk.push('<dt>Most decimals</dt><dd>' + c.dp + '</dd>');
      box.push('<div><h4>Numbers' + (c.kind === 'text' ? ' (the ' + num(c.numN) + ' that are numbers)' : '') + '</h4><dl class="kv">' + nk.join('') + '</dl>' + (c.numN > F.SAMPLE ? '<p class="note">Percentiles from a random sample of ' + num(F.SAMPLE) + '.</p>' : '') + '</div>');
    }
    if (c.dmin) box.push('<div><h4>Dates</h4><dl class="kv"><dt>Earliest</dt><dd>' + esc(c.dmin) + '</dd><dt>Latest</dt><dd>' + esc(c.dmax) + '</dd></dl></div>');
    if (c.findings.length) box.push('<div style="grid-column:1/-1"><h4>Findings</h4><ul class="finds">' + c.findings.map(f => '<li><div class="h"><span class="pill ' + LV[f.level][0] + '">' + LV[f.level][1] + '</span><b>' + esc(f.title) + '</b></div><p>' + esc(f.detail) + '</p>' + exBtns(f.ex) + '</li>').join('') + '</ul></div>');
    return '<div class="cdetail">' + box.join('') + '</div>';
  }
  function toggleCol(tr) {
    const open = tr.getAttribute('aria-expanded') === 'true', nx = tr.nextElementSibling;
    if (nx && nx.classList.contains('d')) nx.remove();
    tr.setAttribute('aria-expanded', open ? 'false' : 'true');
    if (!open) { const d = document.createElement('tr'); d.className = 'd'; d.innerHTML = '<td colspan="6">' + detail(res.cols[+tr.dataset.col]) + '</td>'; tr.after(d); }
  }
  $('colTable').addEventListener('click', e => { if (e.target.closest('[data-row]')) return; const tr = e.target.closest('tr.c'); if (tr) toggleCol(tr); });
  $('colTable').addEventListener('keydown', e => { const tr = e.target.closest('tr.c'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCol(tr); } });

  /* ---- key check ---- */
  function renderKey() {
    keySel = keySel.filter(i => i < res.cols.length);
    if (!keySel.length) { const u = res.cols.find(c => c.unique) || res.cols.find(c => /(^|[^a-z])(id|key|no|number|code)$/i.test(c.name)); if (u) keySel = [u.i]; }
    $('keyChips').innerHTML = res.cols.map(c => '<button type="button" class="chip" data-key="' + c.i + '" aria-pressed="' + (keySel.indexOf(c.i) >= 0) + '">' + esc(c.name) + '</button>').join('');
    $('keyOut').innerHTML = ''; $('keyWrap').hidden = true;
  }
  $('keyChips').addEventListener('click', e => { const b = e.target.closest('[data-key]'); if (!b) return; const i = +b.dataset.key, k = keySel.indexOf(i); if (k >= 0) keySel.splice(k, 1); else keySel.push(i); b.setAttribute('aria-pressed', k < 0); });
  $('keyRun').addEventListener('click', async () => {
    if (!res || !D || busy) return;
    if (!keySel.length) { $('keyOut').innerHTML = S.msg('warn', 'Pick at least one column.'); return; }
    const kc = F.keyCheck(keySel.slice()); busyOn(true, 'Checking the key…');
    try { await pass(() => { }, b => kc.add(b), +cfg.limit || null); } catch (e) { busyOn(false); $('keyOut').innerHTML = S.msg('err', esc(e.message)); return; }
    busyOn(false); const r = kc.finish(), names = keySel.map(i => res.cols[i].name);
    const m = [];
    m.push(S.msg(r.dupKeys ? 'warn' : 'ok', (r.dupKeys ? '<b>' + num(r.dupKeys) + ' key' + (r.dupKeys > 1 ? 's are' : ' is') + ' used more than once</b>, on ' + num(r.dupRows) + ' rows.' : '<b>Every key is used once.</b>') + ' ' + esc(names.join(' + ')) + ': ' + num(r.keys) + ' distinct in ' + num(r.rows) + ' rows.'));
    if (r.nullKeys) m.push(S.msg('warn', num(r.nullKeys) + ' row' + (r.nullKeys > 1 ? 's have' : ' has') + ' an empty or null part of the key.' + exBtns(r.nullEx.map(n => ({ row: n, v: 'empty key' })))));
    $('keyOut').innerHTML = m.join('');
    $('keyWrap').hidden = !r.top.length;
    $('keyTable').innerHTML = '<thead><tr>' + names.map(n => '<th>' + esc(n) + '</th>').join('') + '<th>Times</th><th>Rows</th></tr></thead><tbody>' + r.top.map(d => '<tr>' + d.key.map(v => '<td class="mono">' + (v === null ? '<span class="nullv">null</span>' : v === '' ? '<span class="nullv">empty</span>' : esc(v)) + '</td>').join('') + '<td>' + num(d.c) + '</td><td>' + exBtns(d.rows.map(n => ({ row: n, v: '' }))).replace(/: ""/g, '') + '</td></tr>').join('') + '</tbody>';
    if (r.dupKeys > r.top.length) $('keyOut').insertAdjacentHTML('beforeend', '<p class="note">The ' + r.top.length + ' keys used most are listed.</p>');
  });

  /* ---- download rows: every matching row, written as CSV in the browser ---- */
  const saveBlob = (name, parts) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); };
  const baseName = () => (D.name.replace(/\.[^.]+$/, '').replace(/ \(.*\)$/, '').replace(/[^\w.-]+/g, '_') || 'file');
  $('rowsDown').addEventListener('click', async () => {
    if (!res || !D || busy) return;
    const f = filterFn(), parts = ['\uFEFF' + F.csvLine(res.cols.map(c => c.name))]; let n = 0;
    busyOn(true, 'Writing the rows…');
    try {
      await pass(() => { }, b => {
        let chunk = '';
        for (let i = 0; i < b.n; i++) { const row = b.cols.map(c => c[i]); if (f && !f.test(row)) continue; chunk += F.csvLine(row.map(v => (typeof v === 'boolean' ? (v ? 'true' : 'false') : v))); n++; }
        if (chunk) parts.push(chunk);
      }, +cfg.limit || null);
    } catch (e) { busyOn(false); $('status').innerHTML = S.msg('err', esc(e.message)); return; }
    const stopped = stopReq; busyOn(false);
    saveBlob(baseName() + (f ? '_filtered' : '_rows') + '.csv', parts);
    $('rowNote').textContent = 'Downloaded ' + num(n) + ' row' + (n === 1 ? '' : 's') + (f ? ' where ' + f.text : '') + (stopped ? ' (stopped early)' : '') + '.';
  });

  /* ---- summarize ---- */
  const isNumCol = c => ['integer', 'number', 'decimal'].indexOf(c.kind) >= 0 || /number/i.test(c.suggest);
  function renderSum() {
    sumG = sumG.filter(i => i < res.cols.length); sumM = sumM.filter(m => m.col == null || m.col < res.cols.length);
    if (!sumM.length) sumM = [{ fn: 'count', col: null }];
    if (sumM.length === 1 && sumM[0].fn === 'count' && !sumG.length) {   // a first guess: group by a short text column, sum a number column
      const g = res.cols.find(c => !c.capped && c.distinct > 1 && c.distinct <= 50 && !isNumCol(c) && c.kind !== 'date' && c.kind !== 'datetime'), m = res.cols.find(c => isNumCol(c) && !c.unique && !/(^|[^a-z])(id|key|code|no|number)$/i.test(c.name));
      if (g) sumG = [g.i]; if (m) sumM.push({ fn: 'sum', col: m.i });
    }
    $('sumGroup').innerHTML = res.cols.map(c => '<button type="button" class="chip" data-g="' + c.i + '" aria-pressed="' + (sumG.indexOf(c.i) >= 0) + '">' + esc(c.name) + '</button>').join('');
    drawMeasures(); $('sumOut').innerHTML = ''; $('sumWrap').hidden = true; $('sumHead').hidden = true; sumRes = null;
  }
  function drawMeasures() {
    $('sumMeasures').innerHTML = sumM.map((m, k) => '<div class="sumrow" data-m="' + k + '"><select data-mf aria-label="What to work out">' + F.MEASURES.map(x => '<option value="' + x[0] + '"' + (x[0] === m.fn ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select>'
      + (m.fn === 'count' ? '' : '<span class="muted small">of</span><select data-mc aria-label="Column">' + res.cols.map(c => '<option value="' + c.i + '"' + (c.i === m.col ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select>')
      + (sumM.length > 1 ? '<button type="button" class="x" data-mx aria-label="Remove">×</button>' : '') + '</div>').join('');
  }
  $('sumGroup').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (!b) return; const i = +b.dataset.g, k = sumG.indexOf(i); if (k >= 0) sumG.splice(k, 1); else sumG.push(i); b.setAttribute('aria-pressed', k < 0); });
  $('sumMeasures').addEventListener('change', e => {
    const row = e.target.closest('[data-m]'); if (!row || !res) return; const m = sumM[+row.dataset.m];
    if (e.target.matches('[data-mf]')) { m.fn = e.target.value; if (m.fn === 'count') m.col = null; else if (m.col == null) { const c = (['sum', 'avg'].indexOf(m.fn) >= 0 && res.cols.find(isNumCol)) || res.cols[0]; m.col = c ? c.i : 0; } drawMeasures(); }
    else if (e.target.matches('[data-mc]')) m.col = +e.target.value;
  });
  $('sumMeasures').addEventListener('click', e => { const b = e.target.closest('[data-mx]'); if (!b || !res) return; sumM.splice(+b.closest('[data-m]').dataset.m, 1); drawMeasures(); });
  $('sumAdd').addEventListener('click', () => { if (!res) return; const c = res.cols.find(isNumCol) || res.cols[0]; sumM.push({ fn: c && isNumCol(c) ? 'sum' : 'filled', col: c ? c.i : 0 }); drawMeasures(); });
  const mLabel = m => (F.MEASURES.find(x => x[0] === m.fn) || [0, m.fn])[1] + (m.col == null ? '' : ' of ' + res.cols[m.col].name);
  let sumSort = { k: null, asc: false };
  $('sumRun').addEventListener('click', async () => {
    if (!res || !D || busy) return;
    const f = $('sumFilter').checked ? filterFn() : null;
    if ($('sumFilter').checked && !f) { $('sumOut').innerHTML = S.msg('warn', 'There is no filter in Step 2 yet. Set one there, or untick the box.'); return; }
    const sm = F.summarize(sumG.slice(), sumM.map(m => Object.assign({}, m))); busyOn(true, 'Summarizing…');
    try { await pass(() => { }, b => { if (!f) { sm.add(b); return; } const keep = []; for (let i = 0; i < b.n; i++) if (f.test(b.cols.map(c => c[i]))) keep.push(i); if (keep.length) sm.add({ n: keep.length, cols: b.cols.map(c => keep.map(i => c[i])) }); }, +cfg.limit || null); }
    catch (e) { busyOn(false); $('sumOut').innerHTML = S.msg('err', esc(e.message)); return; }
    const stopped = stopReq; busyOn(false);
    const r = sm.finish(); sumRes = { r, heads: sumG.map(i => res.cols[i].name).concat(sumM.map(mLabel)), kinds: sumG.map(i => res.cols[i].kind).concat(sumM.map(m => (['count', 'filled', 'distinct', 'sum', 'avg'].indexOf(m.fn) >= 0 ? 'number' : m.col == null ? 'text' : res.cols[m.col].kind))), ng: sumG.length };
    sumSort = { k: sumG.length < sumRes.heads.length ? sumG.length : 0, asc: false };
    const m = [];
    if (stopped) m.push(S.msg('warn', 'Stopped early: the totals cover only the rows read so far.'));
    if (r.capped) m.push(S.msg('warn', 'More than ' + num(F.GROUP_MAX) + ' groups: ' + num(r.skipped) + ' rows in further groups were left out. Group by fewer columns.'));
    if (r.notNum) m.push(S.msg('warn', num(r.notNum) + ' value' + (r.notNum > 1 ? 's' : '') + ' in a Sum or Average column ' + (r.notNum > 1 ? 'aren’t numbers and were' : 'isn’t a number and was') + ' left out (see Step 3).'));
    $('sumOut').innerHTML = m.join('');
    $('sumNote').textContent = num(r.groups.length) + ' group' + (r.groups.length === 1 ? '' : 's') + ' from ' + num(r.rows) + ' row' + (r.rows === 1 ? '' : 's') + (f ? ' where ' + f.text : '') + '.';
    drawSum();
  });
  function sortedSum() {
    const k = sumSort.k, g = sumRes.r.groups.slice(), val = x => (k < sumRes.ng ? x.key[k] : x.vals[k - sumRes.ng]);
    g.sort((a, b) => { const x = val(a), y = val(b); if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; const r2 = less(x, y) ? -1 : less(y, x) ? 1 : 0; return sumSort.asc ? r2 : -r2; });
    return g;
  }
  const less = (a, b) => { const x = F.toNum(a), y = F.toNum(b); return x !== null && y !== null ? x < y : String(a) < String(b); };
  const showVal = (v, kind) => (v == null ? null : typeof v === 'number' && kind === 'number' && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v);
  function drawSum() {
    const rows = sortedSum(), shown = rows.slice(0, 1000);
    $('sumTable').innerHTML = '<thead><tr>' + sumRes.heads.map((h, k) => '<th data-sk="' + k + '"' + (k === sumSort.k ? ' aria-sort="' + (sumSort.asc ? 'ascending' : 'descending') + '"' : '') + '>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>'
      + shown.map(g => '<tr>' + g.key.concat(g.vals).map((v, k) => cell(showVal(v, sumRes.kinds[k]), sumRes.kinds[k])).join('') + '</tr>').join('') + '</tbody>';
    $('sumWrap').hidden = false; $('sumHead').hidden = false;
    if (rows.length > shown.length) $('sumNote').textContent += ' The first ' + num(shown.length) + ' are shown; the download has them all.';
  }
  $('sumTable').addEventListener('click', e => { const th = e.target.closest('[data-sk]'); if (!th || !sumRes) return; const k = +th.dataset.sk; sumSort = { k, asc: sumSort.k === k ? !sumSort.asc : k < sumRes.ng }; drawSum(); });

  /* ---- about the file ---- */
  const table = (headRow, rows) => '<div class="tablewrap"><table><thead><tr>' + headRow.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(v => '<td class="mono">' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
  const dl = pairs => '<dl class="kv">' + pairs.filter(p => p[1] !== '' && p[1] != null).map(p => '<dt>' + esc(p[0]) + '</dt><dd>' + p[1] + '</dd>').join('') + '</dl>';
  async function renderAbout() {
    const box = [];
    if (D.kind === 'csv') {
      const I = D.csv || {};
      $('aboutLede').textContent = 'How the page read this text file. If the columns look wrong in Step 2, change the separator or encoding in Step 1.';
      box.push(dl([['Encoding', esc(I.encoding)], ['Byte order mark', I.bom ? 'yes' : 'no'], ['Separator', esc(({ ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' })[I.sep] || I.sep)], ['Line endings', esc(I.lineEnd)], ['Lines', num(I.lines || 0)], ['Rows (without the header)', num(I.rows || 0)], ['Rows with the wrong number of fields', num(I.raggedCount || 0)], ['Values over more than one line', num(I.multiline || 0)], ['Blank lines skipped', num(I.blankLines || 0)]]));
    } else if (D.kind === 'parquet' || D.kind === 'pqfolder') {
      const m = D.kind === 'parquet' ? D.meta : D.metas && D.metas[0];
      $('aboutLede').textContent = D.kind === 'parquet' ? 'What the file says about itself, from its footer.' : 'Read from the first of ' + D.files.length + ' files; every file is checked above.';
      if (m) {
        const codecs = new Set(), encs = new Set(); m.rowGroups.forEach(g => g.cols.forEach(c => { codecs.add(window.DFR_ZIP.CODECS[c.codec] || c.codec); c.encodings.forEach(x => encs.add(R.ENCODINGS[x] || x)); }));
        box.push(dl([['Written by', esc(m.createdBy)], ['Format version', esc(m.version)], ['Rows', num(m.rows)], ['Row groups', num(m.rowGroups.length)], ['Compression', esc(Array.from(codecs).join(', '))], ['Encodings', esc(Array.from(encs).join(', '))], ['Footer size', fmtBytes(m.footer)]].concat(D.kind === 'pqfolder' ? [['Files', esc(D.files.length + ' (' + fmtBytes(D.size) + ')')]] : [])));
        box.push('<h3>Columns as stored</h3>' + table(['Column', 'Stored as', 'Logical type', 'Nullable', 'Compressed', 'Uncompressed'], m.leaves.map(l => {
          const cs = m.rowGroups.reduce((a, g) => a + ((g.cols[l.index] || {}).csize || 0), 0), us = m.rowGroups.reduce((a, g) => a + ((g.cols[l.index] || {}).usize || 0), 0), L = l.logical;
          return [esc(l.key), esc(R.PTYPES[l.type] + (l.type === 7 ? '(' + l.tlen + ')' : '')), esc(L ? L.t + (L.t === 'DECIMAL' ? '(' + L.precision + ',' + L.scale + ')' : L.unit ? ' ' + L.unit.toLowerCase() : '') : ''), l.maxDef > 0 ? 'yes' : 'no', fmtBytes(cs), fmtBytes(us)];
        })));
        if (m.rowGroups.length > 1) box.push('<h3>Row groups</h3>' + table(['#', 'Rows', 'Size'], m.rowGroups.slice(0, 200).map((g, i) => [i + 1, num(g.rows), fmtBytes(g.bytes || 0)])));
        const kv = m.kv.filter(x => x[0] !== 'ARROW:schema');
        if (kv.length) box.push('<details class="extra"><summary>Key-value metadata (' + kv.length + ')</summary><div class="extra-body">' + dl(kv.map(x => [x[0], esc(x[1].length > 3000 ? x[1].slice(0, 3000) + '…' : x[1])])) + '</div></details>');
      }
    } else if (D.kind === 'delta') {
      const s = D.snap, d = D.delta;
      $('aboutLede').textContent = 'What the Delta log says: the table at the version chosen in Step 1, and its history.';
      const conf = Object.entries(s.config || {});
      box.push(dl([['Version shown', esc(s.version + (s.version === d.latest ? ' (latest)' : ' of ' + d.latest))], ['Data files', num(s.adds.length) + ' (' + fmtBytes(s.adds.reduce((a, x) => a + (+x.size || 0), 0)) + ')'], ['Partitioned by', esc((s.partitionColumns || []).join(', ') || 'not partitioned')], ['Column mapping', esc((s.config || {})['delta.columnMapping.mode'] || 'none')], ['Deletion vectors', num(s.adds.filter(a => a.deletionVector).length) + ' file(s), ' + num(D.deleted || 0) + ' rows deleted'], ['Reader version', esc((s.protocol.minReaderVersion || '') + (s.protocol.readerFeatures && s.protocol.readerFeatures.length ? ' (' + s.protocol.readerFeatures.join(', ') + ')' : ''))], ['Read from', s.fromCheckpoint != null ? 'checkpoint ' + s.fromCheckpoint + ' and the log after it' : 'the log from version 0']]));
      const known = ['columnMapping', 'deletionVectors', 'timestampNtz', 'typeWidening', 'typeWidening-preview', 'vacuumProtocolCheck', 'v2Checkpoint', 'variantType', 'variantType-preview'];
      const unk = (s.protocol.readerFeatures || []).filter(f => known.indexOf(f) < 0 || f === 'v2Checkpoint' || /^variant/.test(f));
      if (unk.length) box.push(S.msg('warn', 'This table uses ' + esc(unk.join(', ')) + ', which the page doesn’t fully understand. Compare the row count with Databricks before relying on it.'));
      if (conf.length) box.push('<details class="extra"><summary>Table properties (' + conf.length + ')</summary><div class="extra-body">' + dl(conf.map(([k2, v]) => [k2, esc(v)])) + '</div></details>');
      box.push('<h3>History</h3><div id="hist" class="muted small">Reading the log…</div>');
      $('about').innerHTML = '<div class="about-grid">' + box.join('') + '</div>';
      try {
        const h = await R.deltaHistory(d, 100);
        const mt = x => Object.entries(x).filter(([k2]) => /^num(Output|Deleted|Updated|Copied|Inserted|Removed|Added|Target)|Rows$/.test(k2)).slice(0, 4).map(([k2, v]) => k2.replace(/^num/, '').replace(/([A-Z])/g, ' $1').trim().toLowerCase() + ' ' + num(v)).join(', ');
        if ($('hist')) $('hist').outerHTML = table(['Version', 'When (UTC)', 'Operation', 'Rows'], h.map(x => [x.version + (x.version === s.version ? ' ◀' : ''), esc(x.when), esc(x.operation), esc(mt(x.metrics))])) + (d.logs.size > 100 ? '<p class="note">The latest 100 versions.</p>' : '');
      } catch (e) { if ($('hist')) $('hist').textContent = 'The history couldn’t be read: ' + e.message; }
      return;
    }
    $('about').innerHTML = '<div class="about-grid">' + box.join('') + '</div>';
  }

  /* ---- copy and download ---- */
  S.wireCopy({
    summary: () => (res ? F.summaryText(res, { name: D.name, what: D.what }) : ''),
    sumcsv: () => (sumRes ? { name: baseName() + '_summary.csv', text: '\uFEFF' + F.csvLine(sumRes.heads) + sortedSum().map(g => F.csvLine(g.key.concat(g.vals))).join('') } : null),
    colcsv: () => (res ? { name: (D.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') || 'file') + '_column_checks.csv', text: F.columnsCsv(res) } : null)
  });

  /* ---- picking, dropping ---- */
  $('pickFile').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) openFile(f); });
  $('pickFolder').addEventListener('change', e => {
    const list = Array.from(e.target.files || []); e.target.value = ''; if (!list.length) return;
    const top = (list[0].webkitRelativePath || '').split('/')[0];
    openFolder(list.map(f => ({ path: top ? (f.webkitRelativePath || f.name).split('/').slice(1).join('/') : f.name, file: f })), top);
  });
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('pickFile').click(); } });
  function walkEntry(entry, path, out) {
    return new Promise(res2 => {
      if (entry.isFile) entry.file(f => { out.push({ path: path + f.name, file: f }); res2(); }, () => res2());
      else if (entry.isDirectory) {
        const rd = entry.createReader(), all = [];
        const more = () => rd.readEntries(async ents => { if (!ents.length) { for (const en of all) await walkEntry(en, path + entry.name + '/', out); res2(); } else { all.push(...ents); more(); } }, () => res2());
        more();
      } else res2();
    });
  }
  drop.addEventListener('drop', async e => {
    e.preventDefault();
    const items = Array.from(e.dataTransfer.items || []).map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (items.length === 1 && items[0].isDirectory) {
      busyOn(true, 'Listing the folder…'); const out = []; await walkEntry(items[0], '', out); busyOn(false);
      const pre = items[0].name + '/'; openFolder(out.map(x => ({ path: x.path.indexOf(pre) === 0 ? x.path.slice(pre.length) : x.path, file: x.file })), items[0].name);
    } else { const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (f) openFile(f); }
  });
  $('stopBtn').addEventListener('click', () => { stopReq = true; });

  /* ---- example, clear ---- */
  function example() { const bytes = new TextEncoder().encode(window.DFR_EXAMPLE()); const d = csvData(bytesSrc('orders_example.csv', bytes)); d.example = true; setData(d); }
  function blank() {
    D = null; res = null; sumRes = null; st.example = false; $('exampleBanner').hidden = true; $('status').innerHTML = '';
    ['secRows', 'secCheck', 'secSum', 'secKey', 'secAbout'].forEach(id => { $(id).hidden = true; });
    document.querySelectorAll('[data-only="delta"],[data-only="tables"]').forEach(el => { el.hidden = true; });
  }
  $('startOwn').addEventListener('click', () => { blank(); store.set('blank', true); $('pickFile').click(); });
  S.clearSetup({ onClear() { if (busy) stopReq = true; cfg = Object.assign({}, BLANK); store.clear(); store.set('blank', true); fill(); blank(); } });

  load(); fill(); S.nav();
  if (st.example) example(); else document.querySelectorAll('[data-only="csv"]').forEach(el => { el.hidden = false; });
})();
