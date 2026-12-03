/* Data Notebook: the steps that change the data. No DOM, so Node can test it.
   A step is a plain object c ({ type, ...settings }). The columns reaching it are [{ name, kind, src }] (src: the file's
   column when the values are still the file's own). N.schema(c, cols) gives the columns after it (and throws when a
   column it names isn't there); N.make(c, cols, ctx) gives { cols, apply(batch) -> batch, finish() -> out }.
   A batch is { n, cols: [one array per column], rowNos: [the rows' numbers in the file] }; apply never changes the
   arrays it is given. */
(function (root) {
  'use strict';
  const F = root.DFR || (typeof require !== 'undefined' ? require('./fr_core.js') : null);
  const N = {};
  const EXN = 6;
  const isEmpty = v => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  const need = name => { throw new Error('There is no column “' + name + '” here.'); };
  const at = (cols, name) => { const i = cols.findIndex(c => c.name === name); return i < 0 ? need(name) : i; };
  const NUMK = ['integer', 'number', 'decimal'];
  const str = v => (v === null || v === undefined ? '' : typeof v === 'string' ? v : String(v));
  /* the columns a step works on: those named, or (none named) every text column */
  const pickCols = (cols, names, all) => (names && names.length ? names.map(n => at(cols, n)) : cols.map((c, i) => i).filter(i => all || cols[i].kind === 'text'));
  /* counting what a step changed, with a few examples */
  function tracker() {
    const t = { changed: 0, ex: [], per: {} };
    t.note = (row, col, from, to) => { t.changed++; t.per[col] = (t.per[col] || 0) + 1; if (t.ex.length < EXN) t.ex.push({ row, col, from, to }); };
    return t;
  }
  /* run fn(value) over some columns; fn returns the new value */
  function mapCols(cols, idx, fn, t) {
    return b => {
      const out = b.cols.slice();
      for (const ci of idx) {
        const src = b.cols[ci], dst = new Array(b.n), name = cols[ci].name;
        for (let i = 0; i < b.n; i++) { const v = src[i], w = fn(v, ci, i, b); dst[i] = w; if (w !== v && !(w == null && v == null)) t.note(b.rowNos[i], name, v, w); }
        out[ci] = dst;
      }
      return { n: b.n, cols: out, rowNos: b.rowNos };
    };
  }
  function subset(b, keep) {
    if (keep.length === b.n) return b;
    return { n: keep.length, cols: b.cols.map(col => keep.map(i => col[i])), rowNos: keep.map(i => b.rowNos[i]) };
  }
  const same = cols => cols.map(c => Object.assign({}, c));

  /* ---- text helpers ---- */
  const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F­​-‍⁠﻿]/g;
  const CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
  const MOJI = /[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]/;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  /* text saved as UTF-8 and read as Windows-1252 (CafÃ©) back to what it was (Café) */
  N.unGarble = function (s) {
    if (!MOJI.test(s)) return s;
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); const b = c < 0x100 ? c : CP1252[c]; if (b === undefined) return s; bytes[i] = b; }
    try { const t = utf8.decode(bytes); return t.length < s.length ? t : s; } catch (e) { return s; }
  };
  N.titleCase = s => s.toLowerCase().replace(/(^|[\s\-'’(/.])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

  /* a number from text as people write it: $1,234.50  (12)  15%  1.234,50  12-  1 234 */
  N.toNumber = function (v, o) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'boolean' || v === null || v === undefined) return null;
    let t = String(v).trim(); if (!t) return null;
    let neg = false, pct = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim(); }
    if (/-$/.test(t) && !/^-/.test(t)) { neg = true; t = t.slice(0, -1).trim(); }
    t = t.replace(/^(USD|EUR|GBP|CAD|AUD)\s*|\s*(USD|EUR|GBP|CAD|AUD)$/i, '').replace(/[$€£¥]/g, '').trim();
    if (/%$/.test(t)) { pct = true; t = t.slice(0, -1).trim(); }
    t = t.replace(/[\s ']/g, '');
    if (o && o.dec === ',') t = t.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
    else t = t.replace(/,(?=\d{3}(\D|$))/g, '');
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return undefined;   // not a number
    let x = Number(t); if (!isFinite(x)) return undefined;
    if (neg) x = -x; if (pct && !(o && o.pct === 'number')) x = x / 100;
    return x;
  };

  /* a date (and time) from text: yyyy-mm-dd [hh:mm:ss], or undefined when it isn't one */
  const pad = n => String(n).padStart(2, '0');
  const realDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
  function timeOf(t) {
    const m = /(?:^|[ T])(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([AaPp][Mm])?\s*(?:Z|[+-]\d{2}:?\d{2})?$/.exec(t); if (!m) return '';
    let h = +m[1]; const ap = m[4] && m[4].toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || +m[2] > 59 || +(m[3] || 0) > 59) return '';
    return pad(h) + ':' + m[2] + ':' + (m[3] || '00');
  }
  N.toDate = function (v, o) {
    if (v === null || v === undefined) return null;
    let t = String(v).trim(); if (!t) return null;
    const dayFirst = o && o.amb === 'dmy', keepTime = !o || o.time !== 'drop';
    if (/^\d{5}(\.\d+)?$/.test(t) && +t >= 2 && +t < 2958466) {   // an Excel day number
      const x = +t, ms = Math.round((x - 25569) * 86400) * 1000 + (x < 60 ? 86400000 : 0), s = new Date(ms).toISOString();
      const tm = s.slice(11, 19);
      return s.slice(0, 10) + (keepTime && tm !== '00:00:00' ? ' ' + tm : '');
    }
    const c = F.classify(t);
    if (c.k !== 'date' && c.k !== 'datetime') return undefined;
    if (c.bad) return undefined;
    let d = c.iso;
    if (c.amb && dayFirst) { const m = F.RE.dmy.exec(t); const yr = m[4].length === 2 ? 2000 + +m[4] : +m[4]; if (!realDate(yr, +m[1], +m[3])) return undefined; d = String(yr).padStart(4, '0') + '-' + pad(+m[3]) + '-' + pad(+m[1]); }
    if (c.k === 'datetime' && keepTime) { const tm = timeOf(t); if (tm) return d + ' ' + tm; }
    return d;
  };
  const PH_DATES = ['1900-01-01', '1899-12-30', '1899-12-31', '9999-12-31', '0001-01-01', '1753-01-01', '1970-01-01'];
  /* a tidy column name: no spaces at the ends, letters, digits and _ only, lower case */
  N.tidyName = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/#/g, ' no ').replace(/%/g, ' pct ').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  const fixName = (s, how) => (how === 'tidy' ? N.tidyName(s) : how !== 'safe' ? String(s).trim() : String(s).trim().replace(/[ ,;{}()\n\t=]+/g, '_'));
  /* names for every column: given, or tidied (how = 'tidy' | 'safe'), with blanks and repeats numbered */
  N.renameAll = function (names, how) {
    const out = names.map((n, i) => fixName(n, how) || 'column_' + (i + 1)), seen = {};
    return out.map(n => { const k = n.toLowerCase(); seen[k] = (seen[k] || 0) + 1; return seen[k] > 1 ? n + '_' + seen[k] : n; });
  };

  /* a 53-bit hash of some of a row's values */
  function hashOf(cols, idx, i) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (const c of idx) {
      const v = cols[c][i], s = v === null || v === undefined ? '\u0000' : typeof v === 'string' ? v : typeof v + ':' + String(v);
      for (let k = 0; k < s.length; k++) { const x = s.charCodeAt(k); h1 = Math.imul(h1 ^ x, 16777619); h2 = Math.imul(h2 ^ x, 2246822519); }
      h1 = Math.imul(h1 ^ 31, 16777619); h2 = Math.imul(h2 ^ 31, 2246822519);
    }
    return (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 2097151);
  }

  /* ---- filter ---- */
  N.OPS = [['has', 'contains'], ['eq', 'is'], ['ne', 'is not'], ['starts', 'starts with'], ['gt', 'is more than'], ['lt', 'is less than'], ['ge', 'is at least'], ['le', 'is at most'], ['empty', 'is empty'], ['filled', 'has a value'], ['spaces', 'has spaces at the ends']];
  N.NOVAL = ['empty', 'filled', 'spaces'];
  N.filterReady = c => c.conds.some(q => q.col && (N.NOVAL.indexOf(q.op) >= 0 || q.val !== ''));
  N.compileFilter = function (c, cols) {
    const tests = [];
    for (const q of c.conds) {
      if (!q.col) continue;
      const ci = at(cols, q.col);
      if (N.NOVAL.indexOf(q.op) < 0 && q.val === '') continue;
      const v = q.val, lv = v.toLowerCase(), nv = F.toNum(v), cmp = x => { const a = F.toNum(x); return a !== null && nv !== null ? a - nv : String(x) < v ? -1 : String(x) > v ? 1 : 0; };
      const eq = x => x != null && (String(x) === v || (nv !== null && F.toNum(x) === nv));
      const t = {
        has: x => x != null && String(x).toLowerCase().indexOf(lv) >= 0,
        eq, ne: x => !eq(x),
        starts: x => x != null && String(x).toLowerCase().indexOf(lv) === 0,
        gt: x => x != null && x !== '' && cmp(x) > 0, lt: x => x != null && x !== '' && cmp(x) < 0,
        ge: x => x != null && x !== '' && cmp(x) >= 0, le: x => x != null && x !== '' && cmp(x) <= 0,
        empty: x => x == null || String(x).trim() === '',
        filled: x => x != null && String(x).trim() !== '',
        spaces: x => typeof x === 'string' && x !== x.trim() && x.trim() !== ''
      }[q.op];
      tests.push((bc, i) => t(bc[ci][i]));
    }
    if (!tests.length) return null;
    return c.join === 'any' ? (bc, i) => tests.some(t => t(bc, i)) : (bc, i) => tests.every(t => t(bc, i));
  };

  /* ---- the steps ---- */
  const D = {};
  D.filter = {
    label: 'Filter rows', group: 'Rows', hint: 'Keep the rows that match.', blank: () => ({ conds: [{ col: '', op: 'has', val: '' }], join: 'all' }),
    schema: (c, cols) => { c.conds.forEach(q => { if (q.col) at(cols, q.col); }); return same(cols); },
    make(c, cols) {
      const test = N.compileFilter(c, cols); let before = 0, after = 0;
      return { apply(b) { before += b.n; if (!test) { after += b.n; return b; } const keep = []; for (let i = 0; i < b.n; i++) if (test(b.cols, i)) keep.push(i); after += keep.length; return subset(b, keep); },
        finish: () => ({ rowsIn: before, rowsOut: after, ready: !!test }) };
    }
  };
  D.dedupe = {
    label: 'Remove duplicate rows', group: 'Rows', hint: 'Keep the first row of each key, or of each exact copy.', blank: () => ({ cols: [] }),
    schema: (c, cols) => { c.cols.forEach(n => at(cols, n)); return same(cols); },
    make(c, cols) {
      const idx = c.cols.length ? c.cols.map(n => at(cols, n)) : cols.map((x, i) => i), seen = new Map(); let before = 0, removed = 0; const ex = [];
      return { apply(b) {
        before += b.n; const keep = [];
        for (let i = 0; i < b.n; i++) { const h = hashOf(b.cols, idx, i), first = seen.get(h); if (first === undefined) { seen.set(h, b.rowNos[i]); keep.push(i); } else { removed++; if (ex.length < EXN) ex.push({ row: b.rowNos[i], v: 'same as row ' + first.toLocaleString('en-US') }); } }
        return subset(b, keep);
      }, finish: () => ({ rowsIn: before, rowsOut: before - removed, removed, ex }) };
    }
  };
  D.unpivot = {
    label: 'Columns to rows', group: 'Rows', hint: 'Turn some columns into rows: one row per column, with its name and value.', blank: () => ({ cols: [], nameCol: 'attribute', valCol: 'value', skip: true }),
    schema(c, cols) {
      if (!c.cols.length) throw new Error('Pick the columns to turn into rows.');
      const idx = c.cols.map(n => at(cols, n)), rest = cols.filter((x, i) => idx.indexOf(i) < 0);
      const nm = (c.nameCol || '').trim(), vl = (c.valCol || '').trim();
      if (!nm || !vl) throw new Error('Name the two new columns.');
      if (nm === vl || rest.some(x => x.name === nm || x.name === vl)) throw new Error('The new column names are already used.');
      const allNum = idx.every(i => NUMK.indexOf(cols[i].kind) >= 0);
      return rest.map(x => Object.assign({}, x)).concat([{ name: nm, kind: 'text' }, { name: vl, kind: allNum ? 'number' : idx.every(i => cols[i].kind === cols[idx[0]].kind) ? cols[idx[0]].kind : 'text' }]);
    },
    make(c, cols) {
      const out = D.unpivot.schema(c, cols), idx = c.cols.map(n => at(cols, n)), rest = cols.map((x, i) => i).filter(i => idx.indexOf(i) < 0), names = idx.map(i => cols[i].name);
      let before = 0, after = 0;
      return { cols: out, apply(b) {
        before += b.n; const o = out.map(() => []), rn = [];
        for (let i = 0; i < b.n; i++) for (let j = 0; j < idx.length; j++) {
          const v = b.cols[idx[j]][i]; if (c.skip && isEmpty(v)) continue;
          rest.forEach((ci, k) => o[k].push(b.cols[ci][i])); o[rest.length].push(names[j]); o[rest.length + 1].push(v); rn.push(b.rowNos[i]);
        }
        after += rn.length; return { n: rn.length, cols: o, rowNos: rn };
      }, finish: () => ({ rowsIn: before, rowsOut: after }) };
    }
  };
  D.cols = {
    label: 'Choose columns', group: 'Columns', hint: 'Keep some columns, in the order you pick them.', blank: () => ({ keep: [] }),
    schema: (c, cols) => (c.keep.length ? c.keep.map(n => Object.assign({}, cols[at(cols, n)])) : same(cols)),
    make(c, cols) {
      const idx = c.keep.length ? c.keep.map(n => at(cols, n)) : null, out = D.cols.schema(c, cols); let rows = 0;
      return { cols: out, apply(b) { rows += b.n; return idx ? { n: b.n, cols: idx.map(i => b.cols[i]), rowNos: b.rowNos } : b; }, finish: () => ({ rowsIn: rows, rowsOut: rows, keep: out.length, of: cols.length }) };
    }
  };
  D.rename = {
    label: 'Rename columns', group: 'Columns', hint: 'New names for some columns, or tidy every name.', blank: () => ({ to: {} }),
    /* c.to: { '<position>:<old name>': new name } so two columns with one name can each get their own */
    schema(c, cols) {
      const out = cols.map((x, i) => { const nn = c.to[i + ':' + x.name]; return Object.assign({}, x, nn != null && nn !== '' ? { name: nn } : {}); });
      const seen = {};
      out.forEach(x => { if (!String(x.name).trim()) throw new Error('A column would have no name.'); const k = x.name.toLowerCase(); if (seen[k]) throw new Error('Two columns would be called “' + x.name + '”.'); seen[k] = 1; });
      return out;
    },
    make(c, cols) { const out = D.rename.schema(c, cols); let rows = 0; return { cols: out, apply(b) { rows += b.n; return b; }, finish: () => ({ rowsIn: rows, rowsOut: rows, renamed: out.filter((x, i) => x.name !== cols[i].name).map(x => x.name) }) }; }
  };
  D.split = {
    label: 'Split a column', group: 'Columns', hint: 'Cut one column into several at a separator.', blank: () => ({ col: '', sep: ',', names: ['', ''], keep: false }),
    names: (c) => c.names.map((n, i) => (n && n.trim()) || (c.col || 'part') + '_' + (i + 1)),
    schema(c, cols) {
      if (!c.col) throw new Error('Choose the column to split.');
      if (!c.sep) throw new Error('Type the separator to split at.');
      const ci = at(cols, c.col), nn = D.split.names(c), out = cols.slice(0, ci + 1).filter((x, i) => c.keep || i !== ci).concat(nn.map(n => ({ name: n, kind: 'text' }))).concat(cols.slice(ci + 1));
      const seen = {}; out.forEach(x => { const k = x.name.toLowerCase(); if (seen[k]) throw new Error('Two columns would be called “' + x.name + '”.'); seen[k] = 1; });
      return out.map(x => Object.assign({}, x));
    },
    make(c, cols) {
      const out = D.split.schema(c, cols), ci = at(cols, c.col), k = c.names.length, sep = c.sep === '\\t' ? '\t' : c.sep; let rows = 0, short = 0; const ex = [];
      return { cols: out, apply(b) {
        rows += b.n; const parts = Array.from({ length: k }, () => new Array(b.n));
        for (let i = 0; i < b.n; i++) {
          const v = b.cols[ci][i]; if (v === null || v === undefined) { for (let j = 0; j < k; j++) parts[j][i] = null; continue; }
          const p = str(v).split(sep), got = p.length;
          for (let j = 0; j < k; j++) parts[j][i] = j < k - 1 ? (j < got ? p[j].trim() : null) : (j < got ? p.slice(j).join(sep).trim() : null);
          if (got < k && str(v) !== '') { short++; if (ex.length < EXN) ex.push({ row: b.rowNos[i], v }); }
        }
        const o = b.cols.slice(0, ci + 1).filter((x, i) => c.keep || i !== ci).concat(parts).concat(b.cols.slice(ci + 1));
        return { n: b.n, cols: o, rowNos: b.rowNos };
      }, finish: () => ({ rowsIn: rows, rowsOut: rows, short, ex }) };
    }
  };
  D.combine = {
    label: 'Combine columns', group: 'Columns', hint: 'Join several columns into one, with a separator.', blank: () => ({ cols: [], sep: ' ', name: '', keep: true }),
    schema(c, cols) {
      if (c.cols.length < 2) throw new Error('Pick two or more columns, in the order to join them.');
      const idx = c.cols.map(n => at(cols, n)), nm = (c.name || '').trim() || c.cols.join('_');
      const out = cols.filter((x, i) => c.keep || idx.indexOf(i) < 0).map(x => Object.assign({}, x)); if (out.some(x => x.name.toLowerCase() === nm.toLowerCase())) throw new Error('There is already a column called “' + nm + '”.');
      return out.concat([{ name: nm, kind: 'text' }]);
    },
    make(c, cols) {
      const out = D.combine.schema(c, cols), idx = c.cols.map(n => at(cols, n)), keepIdx = cols.map((x, i) => i).filter(i => c.keep || idx.indexOf(i) < 0), sep = c.sep === '\\t' ? '\t' : c.sep; let rows = 0;
      return { cols: out, apply(b) {
        rows += b.n; const col = new Array(b.n);
        for (let i = 0; i < b.n; i++) { const p = []; for (const ci of idx) { const v = b.cols[ci][i]; if (!isEmpty(v)) p.push(str(v).trim()); } col[i] = p.length ? p.join(sep) : null; }
        return { n: b.n, cols: keepIdx.map(i => b.cols[i]).concat([col]), rowNos: b.rowNos };
      }, finish: () => ({ rowsIn: rows, rowsOut: rows }) };
    }
  };
  D.add = {
    label: 'Add a column', group: 'Columns', hint: 'Fixed text, a copy, a sum of two columns, the row number or the file name.', blank: () => ({ name: '', how: 'text', value: '', a: '', op: '+', b: '', bnum: '' }),
    HOW: [['text', 'Fixed text'], ['copy', 'A copy of a column'], ['calc', 'A sum with a column'], ['rownum', 'The row number in the file'], ['file', 'The file name']],
    schema(c, cols) {
      const nm = (c.name || '').trim(); if (!nm) throw new Error('Name the new column.');
      if (cols.some(x => x.name.toLowerCase() === nm.toLowerCase())) throw new Error('There is already a column called “' + nm + '”.');
      let kind = 'text';
      if (c.how === 'copy') { if (!c.a) throw new Error('Choose the column to copy.'); kind = cols[at(cols, c.a)].kind; }
      if (c.how === 'calc') { if (!c.a) throw new Error('Choose the first column of the sum.'); at(cols, c.a); if (c.b) at(cols, c.b); else if (F.toNum(c.bnum) === null) throw new Error('Choose a second column, or type a number.'); kind = 'number'; }
      if (c.how === 'rownum') kind = 'integer';
      return same(cols).concat([{ name: nm, kind }]);
    },
    make(c, cols, ctx) {
      const out = D.add.schema(c, cols), a = c.a ? cols.findIndex(x => x.name === c.a) : -1, bi = c.b ? cols.findIndex(x => x.name === c.b) : -1, bn = F.toNum(c.bnum);
      const num = v => N.toNumber(v), op = c.op; let rows = 0, bad = 0; const ex = [];
      return { cols: out, apply(b) {
        rows += b.n; const col = new Array(b.n);
        for (let i = 0; i < b.n; i++) {
          if (c.how === 'text') col[i] = c.value === '' ? null : c.value;
          else if (c.how === 'copy') col[i] = b.cols[a][i];
          else if (c.how === 'rownum') col[i] = b.rowNos[i];
          else if (c.how === 'file') col[i] = (ctx && ctx.fileName) || null;
          else {
            const x = num(b.cols[a][i]), y = bi >= 0 ? num(b.cols[bi][i]) : bn;
            let r = null;
            if (x != null && y != null) r = op === '+' ? x + y : op === '-' ? x - y : op === '*' ? x * y : y === 0 ? null : x / y;
            if (r !== null) r = Math.round(r * 1e10) / 1e10;
            else if (!(isEmpty(b.cols[a][i]) || (bi >= 0 && isEmpty(b.cols[bi][i])))) { bad++; if (ex.length < EXN) ex.push({ row: b.rowNos[i], v: str(b.cols[a][i]) + ' ' + op + ' ' + (bi >= 0 ? str(b.cols[bi][i]) : c.bnum) }); }
            col[i] = r;
          }
        }
        return { n: b.n, cols: b.cols.concat([col]), rowNos: b.rowNos };
      }, finish: () => ({ rowsIn: rows, rowsOut: rows, bad, ex }) };
    }
  };
  /* c.look (not saved; read by the page): { name, names, map: Map(key -> row values), dups, rows } */
  N.lookKey = (v, nocase) => { if (v === null || v === undefined) return null; let s = typeof v === 'number' ? String(v) : String(v).trim(); if (/^-?\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, ''); if (!s) return null; return nocase ? s.toLowerCase() : s; };
  N.buildLookup = function (names, rows, keyName, nocase) {
    const k = names.indexOf(keyName); if (k < 0) need(keyName);
    const map = new Map(); let dups = 0; const dupEx = [];
    rows.forEach(r => { const key = N.lookKey(r[k], nocase); if (key === null) return; if (map.has(key)) { dups++; if (dupEx.length < EXN) dupEx.push(r[k]); } else map.set(key, r); });
    return { map, dups, dupEx };
  };
  D.lookup = {
    label: 'Look up from another file', group: 'Columns', hint: 'Bring columns in from a second file, matched on a key.', blank: () => ({ key: '', lkey: '', bring: [], nocase: true }),
    outName: (c, cols, n) => (cols.some(x => x.name.toLowerCase() === n.toLowerCase()) ? n + '_lookup' : n),
    schema(c, cols) {
      if (!c.look) throw new Error('Open the file to look up from.');
      if (!c.key) throw new Error('Choose the column in this file to match on.'); at(cols, c.key);
      if (!c.lkey) throw new Error('Choose the column in ' + c.look.name + ' to match on.'); if (c.look.names.indexOf(c.lkey) < 0) throw new Error(c.look.name + ' has no column “' + c.lkey + '”.');
      if (!c.bring.length) throw new Error('Pick the columns to bring in.');
      c.bring.forEach(n => { if (c.look.names.indexOf(n) < 0) throw new Error(c.look.name + ' has no column “' + n + '”.'); });
      return same(cols).concat(c.bring.map(n => ({ name: D.lookup.outName(c, cols, n), kind: c.look.kinds ? c.look.kinds[c.look.names.indexOf(n)] || 'text' : 'text' })));
    },
    make(c, cols) {
      const out = D.lookup.schema(c, cols), ki = at(cols, c.key), L = N.buildLookup(c.look.names, c.look.rows, c.lkey, c.nocase), bi = c.bring.map(n => c.look.names.indexOf(n));
      let rows = 0, hit = 0, miss = 0; const ex = [];
      return { cols: out, apply(b) {
        rows += b.n; const add = bi.map(() => new Array(b.n));
        for (let i = 0; i < b.n; i++) {
          const key = N.lookKey(b.cols[ki][i], c.nocase), r = key === null ? undefined : L.map.get(key);
          if (r) { hit++; bi.forEach((j, k) => { add[k][i] = r[j] === undefined ? null : r[j]; }); }
          else { bi.forEach((j, k) => { add[k][i] = null; }); if (key !== null) { miss++; if (ex.length < EXN) ex.push({ row: b.rowNos[i], v: b.cols[ki][i] }); } }
        }
        return { n: b.n, cols: b.cols.concat(add), rowNos: b.rowNos };
      }, finish: () => ({ rowsIn: rows, rowsOut: rows, hit, miss, ex, dups: L.dups, dupEx: L.dupEx }) };
    }
  };
  /* value steps: same columns, some values changed */
  function valueStep(def) {
    return Object.assign({
      schema: (c, cols) => { (c.cols || []).forEach(n => at(cols, n)); return def.kindAfter ? cols.map((x, i) => (c.cols && c.cols.length ? c.cols.indexOf(x.name) >= 0 : x.kind === 'text') ? { name: x.name, kind: def.kindAfter(c) } : Object.assign({}, x)) : same(cols); },
      make(c, cols, ctx) {
        const out = this.schema(c, cols), idx = pickCols(cols, c.cols, def.all), t = tracker(), st = def.state ? def.state(c, cols, idx) : {};
        if (!idx.length) throw new Error('Pick the columns to work on.');
        let rows = 0; const apply = mapCols(cols, idx, (v, ci, i, b) => def.fn(c, v, st, ci, i, b), t);
        return { cols: out, apply(b) { rows += b.n; return apply(b); }, finish: () => Object.assign({ rowsIn: rows, rowsOut: rows, changed: t.changed, per: t.per, ex: t.ex }, def.more ? def.more(st) : {}) };
      }
    }, def);
  }
  D.trim = valueStep({
    label: 'Trim spaces', group: 'Clean values', hint: 'Spaces before and after each value (values of only spaces become empty).', blank: () => ({ cols: [] }),
    fn: (c, v) => (typeof v === 'string' ? (v.trim() === '' ? (v === '' ? v : null) : v.trim()) : v)
  });
  D.clean = valueStep({
    label: 'Clean text', group: 'Clean values', hint: 'Hidden characters, garbled characters (CafÃ©), double spaces, capitals.', blank: () => ({ cols: [], hidden: true, garbled: true, inner: true, cap: '' }),
    fn(c, v) {
      if (typeof v !== 'string') return v;
      let s = v;
      if (c.hidden) s = s.replace(HIDDEN, '');
      if (c.garbled) s = N.unGarble(s);
      if (c.inner) s = s.replace(/([ \t ]){2,}/g, ' ');
      if (c.cap === 'upper') s = s.toUpperCase(); else if (c.cap === 'lower') s = s.toLowerCase(); else if (c.cap === 'title') s = N.titleCase(s);
      return s === v ? v : s;
    }
  });
  D.missing = valueStep({
    label: 'Missing values', group: 'Clean values', hint: 'Make NULL, N/A and stand-in dates empty, then fill empty values if you like.', blank: () => ({ cols: [], ph: true, dates: false, fill: '' }),
    all: true,
    fn(c, v) {
      let w = v;
      if (typeof w === 'string') {
        const t = w.trim();
        if (!t) w = null;
        else if (c.ph && F.RE.placeholder.test(t)) w = null;
        else if (c.dates && PH_DATES.indexOf(t.slice(0, 10)) >= 0 && /^\d{4}-\d{2}-\d{2}/.test(t)) w = null;
      }
      if (isEmpty(w) && c.fill !== '') { const x = F.toNum(c.fill); w = typeof v === 'number' && x !== null ? x : c.fill; }
      return w === v ? v : (w === null && (v === null || v === undefined) ? v : w);
    }
  });
  D.filldown = valueStep({
    label: 'Fill down', group: 'Clean values', hint: 'An empty value takes the value above it (as in a report with merged cells).', blank: () => ({ cols: [] }),
    all: true, state: () => ({ last: {} }),
    fn(c, v, st, ci) { if (isEmpty(v)) return st.last[ci] !== undefined ? st.last[ci] : v; st.last[ci] = v; return v; }
  });
  D.filldown.schema = (c, cols) => { if (!c.cols.length) throw new Error('Pick the columns to fill down.'); c.cols.forEach(n => at(cols, n)); return same(cols); };
  N.parsePairs = text => String(text || '').split(/\r?\n/).map(l => { if (!l.trim()) return null; const m = /^(.*?)(?:\s*=>\s*|\t)(.*)$/.exec(l); return m ? [m[1].trim(), m[2].trim()] : null; }).filter(Boolean);
  D.replace = valueStep({
    label: 'Replace values', group: 'Clean values', hint: 'Old => new, one pair a line. Whole values or any part.', blank: () => ({ cols: [], pairs: '', part: false, caseSens: false }),
    state(c) {
      const pairs = N.parsePairs(c.pairs); if (!pairs.length) throw new Error('Type at least one pair: old => new.');
      const map = new Map(); pairs.forEach(([a, b]) => map.set(c.caseSens ? a : a.toLowerCase(), b));
      const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), re = new RegExp(pairs.map(p => esc(p[0])).filter(Boolean).sort((x, y) => y.length - x.length).join('|') || '(?!)', c.caseSens ? 'g' : 'gi');
      return { map, re, pairs };
    },
    fn(c, v, st) {
      if (v === null || v === undefined) return st.map.has('') ? (st.map.get('') === '' ? v : st.map.get('')) : v;
      const s = str(v);
      if (!c.part) { const k = c.caseSens ? s.trim() : s.trim().toLowerCase(); if (!st.map.has(k)) return v; const w = st.map.get(k); return w === '' ? null : w; }
      const w = s.replace(st.re, m => st.map.get(c.caseSens ? m : m.toLowerCase()) || ''); return w === s ? v : w;
    }
  });
  /* the same value written differently: the first run counts the spellings, then the most used one is put in (c.map) */
  D.same = valueStep({
    label: 'Same spelling', group: 'Clean values', hint: 'Values that differ only in capitals or spaces take the spelling used most.', blank: () => ({ cols: [], map: null }),
    state: c => ({ learn: !c.map, seen: {} }),
    fn(c, v, st, ci) {
      if (typeof v !== 'string') return v;
      const key = v.trim().toLowerCase().replace(/\s+/g, ' '); if (!key) return v;
      if (st.learn) { const m = st.seen[ci] || (st.seen[ci] = new Map()); let g = m.get(key); if (!g) { if (m.size >= 200000) return v; g = new Map(); m.set(key, g); } g.set(v, (g.get(v) || 0) + 1); return v; }
      const want = c.map[ci] && c.map[ci][key]; return want === undefined || want === v ? v : want;
    },
    more(st) {
      if (!st.learn) return {};
      const map = {}, groups = [];
      Object.keys(st.seen).forEach(ci => { const m = st.seen[ci], o = {}; m.forEach((g, key) => { if (g.size < 2) return; const best = Array.from(g.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0]; o[key] = best; if (groups.length < 50) groups.push({ ci: +ci, to: best, from: Array.from(g.entries()) }); }); map[ci] = o; });
      return { learned: map, groups };
    }
  });
  D.number = valueStep({
    label: 'Make numbers', group: 'Clean values', hint: 'Text like $1,234.50, (12) or 15% becomes a number. Text that isn’t a number becomes empty.', blank: () => ({ cols: [], dec: '.', pct: 'fraction' }),
    kindAfter: () => 'number', state: () => ({ bad: 0, ex: [] }),
    fn(c, v, st, ci, i, b) { if (typeof v === 'number') return v; const x = N.toNumber(v, c); if (x === undefined) { st.bad++; if (st.ex.length < EXN) st.ex.push({ row: b.rowNos[i], v }); return null; } return x; },
    more: st => ({ bad: st.bad, badEx: st.ex })
  });
  D.number.schema = function (c, cols) { if (!c.cols.length) throw new Error('Pick the columns to make numbers.'); c.cols.forEach(n => at(cols, n)); return cols.map(x => (c.cols.indexOf(x.name) >= 0 ? { name: x.name, kind: 'number' } : Object.assign({}, x))); };
  D.date = valueStep({
    label: 'Make dates', group: 'Clean values', hint: 'Dates in any of the usual formats become yyyy-mm-dd. Text that isn’t a real date becomes empty.', blank: () => ({ cols: [], amb: 'mdy', time: 'keep' }),
    state: () => ({ bad: 0, ex: [] }),
    fn(c, v, st, ci, i, b) { const d = N.toDate(v, c); if (d === undefined) { st.bad++; if (st.ex.length < EXN) st.ex.push({ row: b.rowNos[i], v }); return null; } return d; },
    more: st => ({ bad: st.bad, badEx: st.ex })
  });
  D.date.schema = function (c, cols) { if (!c.cols.length) throw new Error('Pick the columns to make dates.'); c.cols.forEach(n => at(cols, n)); return cols.map(x => (c.cols.indexOf(x.name) >= 0 ? { name: x.name, kind: c.time === 'drop' ? 'date' : 'datetime' } : Object.assign({}, x))); };
  /* the date kind the profiler gets: values with no time are still dates */

  N.DEFS = D;
  N.ORDER = ['filter', 'dedupe', 'unpivot', 'cols', 'rename', 'split', 'combine', 'add', 'lookup', 'trim', 'clean', 'missing', 'replace', 'same', 'number', 'date', 'filldown'];
  N.isChange = type => !!D[type];
  N.schema = (c, cols) => D[c.type].schema(c, cols);
  N.make = function (c, cols, ctx) { const r = D[c.type].make(c, cols, ctx); if (!r.cols) r.cols = D[c.type].schema(c, cols); return r; };
  /* a whole column list through steps; stops at the first that can't run: { cols, bad: index, err } */
  N.through = function (steps, cols) {
    for (let j = 0; j < steps.length; j++) { if (!D[steps[j].type]) continue; try { cols = D[steps[j].type].schema(steps[j], cols); } catch (e) { return { cols, bad: j, err: e.message }; } }
    return { cols, bad: -1 };
  };

  /* ---- fixes for Check columns findings: { type, col (or '' for the whole table), set (settings) } or null ---- */
  const FIX = {
    'Spaces before or after the value': 'trim', 'Values that are only spaces': 'trim',
    'Placeholder text for a missing value': ['missing', { ph: true }], 'Placeholder dates': ['missing', { ph: false, dates: true }],
    'Hidden control characters': ['clean', { hidden: true, garbled: false, inner: false }], 'Characters that look garbled': ['clean', { hidden: false, garbled: true, inner: false }],
    'Mostly numbers, with some that aren’t': 'number', 'Numbers written with symbols': 'number', 'Numbers stored as text': 'number',
    'Mostly dates, with some that aren’t': 'date', 'Dates in more than one format': 'date', 'Dates that don’t exist': 'date', 'Dates stored as text': 'date',
    'The same value written differently': 'same', 'Always empty': 'drop',
    'Rows that are exact copies': 'dedupe',
    'Column names with spaces at the ends': 'rename', 'Column names used twice': 'rename', 'A column with no name': 'rename', 'Column names Parquet and Delta may refuse': 'rename'
  };
  N.FIX_LABEL = { trim: 'Trim spaces', missing: 'Make empty', clean: 'Clean the text', number: 'Make numbers', date: 'Make dates', same: 'Same spelling', drop: 'Remove the column', dedupe: 'Remove the copies', rename: 'Fix the names' };
  N.fixFor = function (f) {
    const x = FIX[f.title]; if (!x) return null;
    const type = Array.isArray(x) ? x[0] : x, set = Array.isArray(x) ? Object.assign({}, x[1]) : {};
    return { type, col: f.col || '', set, label: N.FIX_LABEL[type] };
  };

  root.DNB_STEPS = N;
  if (typeof module !== 'undefined') module.exports = N;
})(typeof window !== 'undefined' ? window : globalThis);
