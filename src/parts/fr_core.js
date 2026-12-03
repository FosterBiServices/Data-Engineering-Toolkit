/* File reader for the Data Notebook: column checks. No DOM, so Node can test it.
   F.profiler(names, kinds, info) -> { add(batch), finish() -> result }. Every value is looked at once, as it streams past. */
(function (root) {
  'use strict';
  const F = {};
  F.DISTINCT_MAX = 100000;      // distinct values counted exactly per column; past this "more than"
  F.SAMPLE = 5000;              // numbers kept per column for percentiles and outliers
  F.EX = 5;                     // examples kept per finding

  F.KIND_LABEL = { integer: 'Whole number', number: 'Decimal number', decimal: 'Decimal (exact)', text: 'Text', date: 'Date', datetime: 'Date and time', time: 'Time', boolean: 'True / false', binary: 'Binary', nested: 'List, map or struct' };
  const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  const RE = {
    int: /^[+-]?\d+$/,
    dec: /^[+-]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?$/,
    sym: /^(?:[+-]?[$€£¥]\s?[+-]?\d[\d,]*(?:\.\d+)?|[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[+-]?\d+(?:[.,]\d+)?\s?%|\(\d[\d,]*(?:\.\d+)?\)|[+-]?\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP))$/i,
    bool: /^(?:true|false|yes|no|y|n|t|f)$/i,
    ymd: /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:([ T])(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:[AaPp][Mm])?(?:Z|[+-]\d{2}:?\d{2})?)?$/,
    dmy: /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})(?:([ T])(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:[AaPp][Mm])?)?$/,
    named: new RegExp('^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?(?:(\\d{1,2})[ -](' + MONTHS + ')\\.?[ ,-]*(\\d{4})|(' + MONTHS + ')\\.?[ -](\\d{1,2}),?[ -](\\d{4}))(?:[ T](\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*(?:[AaPp][Mm])?)?$', 'i'),
    time: /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[AaPp][Mm])?$/,
    ctrl: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\uFEFF]/,
    bad: /\uFFFD|\u00C3[\u0080-\u00BF]|\u00E2\u20AC|\u00C2[\u00A0-\u00BF]/,
    placeholder: /^(?:null|n\/a|na|none|nil|nan|-|--|\?|#n\/a|undefined|missing|blank|empty|\\n)$/i,
    lead0: /^0\d+$/
  };
  F.RE = RE;
  F.RE = RE;
  F.RE = RE;
  const realDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
  const iso = (y, m, d) => String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');

  /* what a piece of text looks like: { k: kind, f: format, iso, num, bad (not a real date) } */
  F.classify = function (s) {
    const t = s.trim(); if (!t) return { k: 'empty' };
    const c = t.charCodeAt(0);
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      if (RE.int.test(t)) return { k: 'int', num: Number(t) };
      if (RE.dec.test(t)) return { k: 'dec', num: Number(t) };
      let m = RE.ymd.exec(t);
      if (m) { const y = +m[1], mo = +m[3], d = +m[4], f = 'yyyy' + m[2] + 'mm' + m[2] + 'dd' + (m[6] != null ? (m[5] === 'T' ? 'Thh:mm' : ' hh:mm') : ''); return realDate(y, mo, d) ? { k: m[6] != null ? 'datetime' : 'date', f, iso: iso(y, mo, d) } : { k: 'date', f, bad: true }; }
      m = RE.dmy.exec(t);
      if (m) {
        const a = +m[1], b = +m[3], sep = m[2], yr = m[4].length === 2 ? 2000 + +m[4] : +m[4], yy = m[4].length === 2 ? 'yy' : 'yyyy', tm = m[6] != null ? ' hh:mm' : '';
        const k = m[6] != null ? 'datetime' : 'date';
        if (a > 12 && b <= 12) return realDate(yr, b, a) ? { k, f: 'dd' + sep + 'mm' + sep + yy + tm, iso: iso(yr, b, a) } : { k, f: 'dd' + sep + 'mm' + sep + yy + tm, bad: true };
        if (b > 12 && a <= 12) return realDate(yr, a, b) ? { k, f: 'mm' + sep + 'dd' + sep + yy + tm, iso: iso(yr, a, b) } : { k, f: 'mm' + sep + 'dd' + sep + yy + tm, bad: true };
        if (a <= 12 && b <= 12) return { k, f: '?' + sep + '?' + sep + yy + tm, amb: true, iso: iso(yr, a, b) };
        return { k, f: 'dd' + sep + 'mm' + sep + yy, bad: true };
      }
      if (RE.time.test(t)) return { k: 'time' };
      if (RE.sym.test(t)) return { k: 'sym' };
      m = RE.named.exec(t);
      if (m) { const d = +(m[1] || m[5]), mo = MON[(m[2] || m[4]).slice(0, 3).toLowerCase()], y = +(m[3] || m[6]); return realDate(y, mo, d) ? { k: m[7] ? 'datetime' : 'date', f: m[1] ? 'd Mon yyyy' : 'Mon d, yyyy', iso: iso(y, mo, d) } : { k: 'date', f: 'd Mon yyyy', bad: true }; }
      return { k: 'text' };
    }
    if (RE.sym.test(t)) return { k: 'sym' };
    if (RE.bool.test(t)) return { k: 'bool' };
    const m = RE.named.exec(t);
    if (m) { const d = +(m[1] || m[5]), mo = MON[(m[2] || m[4]).slice(0, 3).toLowerCase()], y = +(m[3] || m[6]); return realDate(y, mo, d) ? { k: m[7] ? 'datetime' : 'date', f: m[1] ? 'd Mon yyyy' : 'Mon d, yyyy', iso: iso(y, mo, d) } : { k: 'date', f: 'Mon d, yyyy', bad: true }; }
    return { k: 'text' };
  };

  /* a fast 53-bit hash of a row, for exact duplicates */
  function hashRow(cols, i) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let c = 0; c < cols.length; c++) {
      const v = cols[c][i], s = v === null || v === undefined ? '\u0000' : typeof v === 'string' ? v : String(v);
      for (let k = 0; k < s.length; k++) { const x = s.charCodeAt(k); h1 = Math.imul(h1 ^ x, 16777619); h2 = Math.imul(h2 ^ x, 2246822519); }
      h1 = Math.imul(h1 ^ 31, 16777619); h2 = Math.imul(h2 ^ 31, 2246822519);
    }
    return (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 2097151);
  }

  function Col(name, kind) {
    this.name = name; this.kind = kind; this.n = 0; this.nulls = 0; this.empty = 0; this.blank = 0; this.ph = 0; this.spaces = 0; this.ctrl = 0; this.badch = 0; this.lead0 = 0;
    this.kinds = {}; this.fmts = {}; this.badDates = 0; this.amb = 0;
    this.distinct = new Map(); this.capped = false;
    this.num = { n: 0, min: Infinity, max: -Infinity, mean: 0, m2: 0, zeros: 0, neg: 0, sample: [], seen: 0, dp: 0 };
    this.dmin = null; this.dmax = null; this.future = 0; this.old = 0; this.phDate = 0;
    this.lmin = Infinity; this.lmax = 0; this.lsum = 0; this.ln = 0;
    this.t = 0; this.f = 0;
    this.ex = {};
  }
  Col.prototype.example = function (k, row, v) { const a = this.ex[k] || (this.ex[k] = []); if (a.length < F.EX) a.push({ row, v }); };
  Col.prototype.number = function (x, row) {
    if (!isFinite(x)) return; const N = this.num; N.n++;
    if (x < N.min) N.min = x; if (x > N.max) N.max = x; if (x === 0) N.zeros++; if (x < 0) N.neg++;
    const d = x - N.mean; N.mean += d / N.n; N.m2 += d * (x - N.mean);
    N.seen++; if (N.sample.length < F.SAMPLE) N.sample.push([x, row]); else { const j = Math.floor(Math.random() * N.seen); if (j < F.SAMPLE) N.sample[j] = [x, row]; }
  };
  Col.prototype.date = function (isoS, row, v) {
    const d = isoS.slice(0, 10);
    if (this.dmin === null || d < this.dmin) this.dmin = d; if (this.dmax === null || d > this.dmax) this.dmax = d;
    if (d > F.today) { this.future++; this.example('future', row, v); }
    if (d === '1900-01-01' || d === '1899-12-30' || d === '1899-12-31' || d === '9999-12-31' || d === '0001-01-01' || d === '1753-01-01' || d === '1970-01-01') { this.phDate++; this.example('phDate', row, v); }
    else if (d < '1900-01-01') { this.old++; this.example('old', row, v); }
  };
  Col.prototype.text = function (s, row) {
    const L = s.length; this.lsum += L; this.ln++; if (L < this.lmin) this.lmin = L; if (L > this.lmax) this.lmax = L;
    if (L === 0) { this.empty++; this.example('empty', row, s); return; }
    const t = s.trim();
    if (!t) { this.blank++; this.example('blank', row, s); return; }
    if (t.length !== L) { this.spaces++; this.example('spaces', row, s); }
    if (RE.ctrl.test(s)) { this.ctrl++; this.example('ctrl', row, s); }
    if (RE.bad.test(s)) { this.badch++; this.example('badch', row, s); }
    if (RE.placeholder.test(t)) { this.ph++; this.example('ph', row, s); return; }
    const c = F.classify(t);
    this.kinds[c.k] = (this.kinds[c.k] || 0) + 1;
    if (this.kinds[c.k] <= F.EX) this.example('k_' + c.k, row, s);
    if (c.k === 'int' || c.k === 'dec') {
      this.number(c.num, row);
      if (RE.lead0.test(t)) { this.lead0++; this.example('lead0', row, s); }
      if (c.k === 'dec') { const p = t.indexOf('.'); if (p >= 0 && !/e/i.test(t)) this.num.dp = Math.max(this.num.dp, t.length - p - 1); }
    } else if (c.k === 'date' || c.k === 'datetime') {
      this.fmts[c.f] = (this.fmts[c.f] || 0) + 1; if (this.fmts[c.f] <= 2) this.example('f_' + c.f, row, s);
      if (c.bad) { this.badDates++; this.example('badDate', row, s); } else { if (c.amb) this.amb++; this.date(c.iso, row, s); }
    } else if (c.k === 'bool') { if (/^(?:true|yes|y|t)$/i.test(t)) this.t++; else this.f++; }
  };
  Col.prototype.add = function (v, row) {
    this.n++;
    if (v === null || v === undefined) { this.nulls++; return; }
    if (!this.capped) {
      const c = this.distinct.get(v);
      if (c !== undefined) this.distinct.set(v, c + 1); else if (this.distinct.size < F.DISTINCT_MAX) this.distinct.set(v, 1); else this.capped = true;
    } else { const c = this.distinct.get(v); if (c !== undefined) this.distinct.set(v, c + 1); }
    switch (this.kind) {
      case 'text': this.text(v, row); break;
      case 'integer': case 'number': case 'decimal': {
        const x = typeof v === 'number' ? v : Number(v); this.number(x, row);
        if (typeof v === 'number' && !isFinite(v)) { this.example('nonfinite', row, v); }
        if (this.kind === 'decimal') { const p = String(v).indexOf('.'); if (p >= 0) this.num.dp = Math.max(this.num.dp, String(v).replace(/0+$/, '').length - p - 1); }
        break;
      }
      case 'date': case 'datetime': this.date(String(v), row, v); break;
      case 'boolean': if (v) this.t++; else this.f++; break;
      default: { const s = String(v); this.lsum += s.length; this.ln++; if (s.length < this.lmin) this.lmin = s.length; if (s.length > this.lmax) this.lmax = s.length; }
    }
  };

  F.profiler = function (names, kinds, info) {
    F.today = new Date().toISOString().slice(0, 10);
    const cols = names.map((n, i) => new Col(n, kinds[i] || 'text'));
    const rows = new Map(); let n = 0, dupRows = 0; const dupEx = [];
    const keepRows = (info && info.preview) || 0, preview = [];
    return {
      cols,
      add(batch) {
        const rn = batch.rowNos;   // the rows' numbers in the file, when the batch is a filtered part of it
        for (let i = 0; i < batch.n; i++) {
          n++; const at = rn ? rn[i] : n;
          for (let c = 0; c < cols.length; c++) cols[c].add(batch.cols[c][i], at);
          const h = hashRow(batch.cols, i), first = rows.get(h);
          if (first === undefined) rows.set(h, at); else { dupRows++; if (dupEx.length < 20) dupEx.push({ row: at, first }); }
          if (preview.length < keepRows) preview.push(batch.cols.map(cc => cc[i]));
        }
      },
      rows: () => n,
      finish: extra => F.result(cols, n, dupRows, dupEx, preview, Object.assign({}, info || {}, extra || {}))
    };
  };

  /* ---- result: per-column stats, findings, suggested type ---- */
  const pct = (a, b) => (b ? a / b : 0);
  const fmtPct = x => (x >= 0.995 || x === 0 ? Math.round(x * 100) : x < 0.001 ? '<0.1' : (Math.round(x * 1000) / 10)) + '%';
  F.pct = fmtPct;
  function quant(sorted, q) { if (!sorted.length) return null; const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p); return sorted[lo][0] + (sorted[hi][0] - sorted[lo][0]) * (p - lo); }
  function suggest(c, filled) {
    if (c.kind !== 'text') return F.KIND_LABEL[c.kind] || c.kind;
    const k = c.kinds, real = filled - c.ph; if (!real) return 'Text (always empty)';
    const share = x => (k[x] || 0) / real;
    if (share('int') >= 0.999 && !c.lead0) return 'Whole number';
    if (share('int') + share('dec') >= 0.999 && !c.lead0) return 'Decimal number';
    if (share('date') >= 0.999 && Object.keys(c.fmts).length) return 'Date';
    if (share('date') + share('datetime') >= 0.999 && Object.keys(c.fmts).length) return 'Date and time';
    if (share('bool') >= 0.999) return 'True / false';
    if (share('time') >= 0.999) return 'Time';
    return 'Text';
  }
  const ADF_BAD = /[ ,;{}()\n\t=]/;
  F.result = function (cols, n, dupRows, dupEx, preview, info) {
    const find = []; const add = (level, col, title, detail, ex) => find.push({ level, col, title, detail: detail || '', ex: ex || [] });
    const out = cols.map((c, i) => {
      const filled = c.n - c.nulls - c.empty - c.blank, N = c.num, sorted = N.sample.slice().sort((a, b) => a[0] - b[0]);
      const r = {
        i, name: c.name, kind: c.kind, rows: c.n, nulls: c.nulls, empty: c.empty, blank: c.blank, ph: c.ph, filled, missing: c.nulls + c.empty + c.blank + c.ph,
        distinct: c.distinct.size, capped: c.capped, unique: !c.capped && c.distinct.size === c.n && c.n > 1,
        top: Array.from(c.distinct.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10),
        kinds: c.kinds, fmts: c.fmts, spaces: c.spaces, lead0: c.lead0, ctrl: c.ctrl, badch: c.badch,
        min: null, max: null, mean: null, sd: null, p: null, zeros: N.zeros, neg: N.neg, dp: N.dp, numN: N.n,
        dmin: c.dmin, dmax: c.dmax, t: c.t, f: c.f, lmin: c.ln ? c.lmin : null, lmax: c.ln ? c.lmax : null, lavg: c.ln ? c.lsum / c.ln : null,
        ex: c.ex, suggest: suggest(c, filled + c.ph), findings: []
      };
      if (N.n) { r.min = N.min; r.max = N.max; r.mean = N.mean; r.sd = N.n > 1 ? Math.sqrt(N.m2 / (N.n - 1)) : 0; r.p = [0.01, 0.25, 0.5, 0.75, 0.99].map(q => quant(sorted, q)); }
      const A = (level, title, detail, ex) => { add(level, c.name, title, detail, ex); r.findings.push(find[find.length - 1]); };
      const real = filled - c.ph;
      // empty and constant
      if (c.n && r.missing === c.n) A('medium', 'Always empty', 'Every one of the ' + c.n.toLocaleString('en-US') + ' rows is empty' + (c.ph ? ' or a placeholder such as NULL' : '') + '.');
      else if (c.n && r.missing / c.n > 0.5) A('info', 'Mostly empty', fmtPct(r.missing / c.n) + ' of rows have no value.');
      if (c.n > 1 && r.missing < c.n && r.distinct === 1 && !c.capped && !c.nulls && !c.empty) A('info', 'The same value in every row', 'Always ' + JSON.stringify(r.top[0][0]) + '.');
      if (c.ph) A('medium', 'Placeholder text for a missing value', c.ph.toLocaleString('en-US') + ' value' + (c.ph > 1 ? 's are' : ' is') + ' text such as NULL or N/A. Loaded as-is, they are text, not missing.', c.ex.ph);
      if (c.kind === 'text' && c.nulls && c.empty && info.typed) A('info', 'Empty text and missing values both', c.empty.toLocaleString('en-US') + ' empty text and ' + c.nulls.toLocaleString('en-US') + ' missing (null). A filter for one misses the other.', c.ex.empty);
      if (c.blank) A('medium', 'Values that are only spaces', c.blank.toLocaleString('en-US') + ' value' + (c.blank > 1 ? 's look' : ' looks') + ' empty but hold spaces.', c.ex.blank);
      if (c.spaces) A('medium', 'Spaces before or after the value', c.spaces.toLocaleString('en-US') + ' value' + (c.spaces > 1 ? 's' : '') + ' (' + fmtPct(c.spaces / c.n) + '). Joins and filters on this column can miss them.', c.ex.spaces);
      if (c.badch) A('high', 'Characters that look garbled', c.badch.toLocaleString('en-US') + ' value' + (c.badch > 1 ? 's hold' : ' holds') + ' characters like ' + '\uFFFD' + ' or Ã© , usually a file saved in one encoding and read in another.', c.ex.badch);
      if (c.ctrl) A('medium', 'Hidden control characters', c.ctrl.toLocaleString('en-US') + ' value' + (c.ctrl > 1 ? 's hold' : ' holds') + ' invisible characters (zero-width space, byte order mark or a control code).', c.ex.ctrl);
      if (c.kind === 'text' && real > 0) {
        const k = c.kinds, nums = (k.int || 0) + (k.dec || 0), dates = (k.date || 0) + (k.datetime || 0), other = real - nums;
        if (nums / real >= 0.8 && other > 0) {
          const odd = []; Object.keys(k).filter(x => x !== 'int' && x !== 'dec').forEach(x => (c.ex['k_' + x] || []).forEach(e => odd.push(e)));
          A('medium', 'Mostly numbers, with some that aren’t', other.toLocaleString('en-US') + ' of ' + real.toLocaleString('en-US') + ' values won’t convert to a number' + (k.sym ? ' (' + k.sym.toLocaleString('en-US') + ' with currency signs, thousands commas, % or brackets)' : '') + '.', odd.slice(0, F.EX));
        } else if (k.sym && k.sym / real >= 0.5) A('medium', 'Numbers written with symbols', k.sym.toLocaleString('en-US') + ' values carry currency signs, thousands commas, % or brackets, so they load as text.', c.ex.k_sym);
        if (dates / real >= 0.8 && dates < real) {
          const odd = []; Object.keys(k).filter(x => x !== 'date' && x !== 'datetime').forEach(x => (c.ex['k_' + x] || []).forEach(e => odd.push(e)));
          A('medium', 'Mostly dates, with some that aren’t', (real - dates).toLocaleString('en-US') + ' value' + (real - dates > 1 ? 's' : '') + ' won’t convert to a date.', odd.slice(0, F.EX));
        }
        const fm = Object.keys(c.fmts).filter(f => f[0] !== '?');
        if (fm.length > 1) A('medium', 'Dates in more than one format', fm.map(f => f + ' (' + c.fmts[f].toLocaleString('en-US') + ')').join(', ') + '.', fm.map(f => (c.ex['f_' + f] || [])[0]).filter(Boolean));
        if (c.amb && dates && c.amb === dates - c.badDates) A('info', 'Can’t tell day-first from month-first', 'Every date has a day of 12 or less, e.g. 03/04. Check with whoever made the file which comes first.', (c.ex.k_date || []).slice(0, 3));
        if (c.badDates) A('high', 'Dates that don’t exist', c.badDates.toLocaleString('en-US') + ' value' + (c.badDates > 1 ? 's look' : ' looks') + ' like a date that isn’t real (e.g. 31 June).', c.ex.badDate);
        if (c.lead0 && nums / real >= 0.5) A('medium', 'Leading zeros', c.lead0.toLocaleString('en-US') + ' value' + (c.lead0 > 1 ? 's start' : ' starts') + ' with 0. Read as a number, the zeros are lost: keep this column as text.', c.ex.lead0);
        if (info.typed && nums / real >= 0.95 && !c.lead0 && real > 5) A('info', 'Numbers stored as text', 'The file says text, but ' + fmtPct(nums / real) + ' of values are numbers.');
        if (info.typed && dates / real >= 0.95 && real > 5) A('info', 'Dates stored as text', 'The file says text, but ' + fmtPct(dates / real) + ' of values are dates.');
        if (r.lmax > 4000) A('info', 'Very long text', 'The longest value has ' + r.lmax.toLocaleString('en-US') + ' characters. A SQL column of nvarchar(4000) or less would cut it.');
        /* the same value written differently */
        if (!c.capped && c.distinct.size > 1) {
          const g = new Map(); c.distinct.forEach((cnt, v) => { const key = String(v).trim().toLowerCase().replace(/\s+/g, ' '); if (!key) return; const a = g.get(key); if (a) a.push([v, cnt]); else g.set(key, [[v, cnt]]); });
          const groups = Array.from(g.values()).filter(a => a.length > 1);
          if (groups.length && nums / real < 0.5) A('medium', 'The same value written differently', groups.length.toLocaleString('en-US') + ' value' + (groups.length > 1 ? 's appear' : ' appears') + ' with different capitals or spaces, e.g. ' + groups.slice(0, 3).map(a => a.map(x => JSON.stringify(x[0]) + ' (' + x[1] + ')').join(' / ')).join('; ') + '.');
        }
      }
      if (N.n >= 20 && r.p) {
        const q1 = r.p[1], q3 = r.p[3], iqr = q3 - q1;
        if (iqr > 0) {
          const lo = q1 - 3 * iqr, hi = q3 + 3 * iqr, far = sorted.filter(x => x[0] < lo || x[0] > hi);
          if (far.length) A('info', 'Values far from the rest', 'In a sample of ' + sorted.length.toLocaleString('en-US') + ' values, ' + far.length + (far.length > 1 ? ' lie' : ' lies') + ' outside ' + fmt(lo) + ' to ' + fmt(hi) + ' (3 × the middle half beyond the quartiles). Worth a look; they may be right.', far.sort((a, b) => Math.abs(b[0] - r.p[2]) - Math.abs(a[0] - r.p[2])).slice(0, F.EX).map(x => ({ row: x[1], v: x[0] })));
        }
      }
      if (c.kind === 'number' && (c.ex.nonfinite || []).length) A('medium', 'Not-a-number or infinite values', 'Some values are NaN or Infinity.', c.ex.nonfinite);
      if (c.future) A('info', 'Dates in the future', c.future.toLocaleString('en-US') + ' date' + (c.future > 1 ? 's are' : ' is') + ' after today.', c.ex.future);
      if (c.phDate) A('medium', 'Placeholder dates', c.phDate.toLocaleString('en-US') + ' date' + (c.phDate > 1 ? 's look' : ' looks') + ' like a stand-in for “no date” (1900-01-01, 1970-01-01, 9999-12-31…).', c.ex.phDate);
      if (c.old) A('info', 'Dates before 1900', c.old.toLocaleString('en-US') + ' date' + (c.old > 1 ? 's' : '') + '.', c.ex.old);
      return r;
    });
    /* table-level */
    const names = cols.map(c => c.name);
    if (!n) add('high', '', 'No rows', 'The file has a header but no data rows.');
    if (dupRows) add('medium', '', 'Rows that are exact copies', dupRows.toLocaleString('en-US') + ' row' + (dupRows > 1 ? 's repeat' : ' repeats') + ' an earlier row in every column.', dupEx.slice(0, F.EX).map(d => ({ row: d.row, v: 'same as row ' + d.first.toLocaleString('en-US') })));
    names.forEach((nm, i) => { if (!String(nm).trim()) add('high', '', 'A column with no name', 'Column ' + (i + 1) + ' has no name.'); });
    const seen = {}; names.forEach(nm => { const k = String(nm).trim().toLowerCase(); seen[k] = (seen[k] || 0) + 1; });
    const dupN = Object.keys(seen).filter(k => k && seen[k] > 1);
    if (dupN.length) add('high', '', 'Column names used twice', dupN.map(k => names.filter(x => String(x).trim().toLowerCase() === k).map(x => JSON.stringify(x)).join(' and ')).join('; ') + '. Most tools refuse this or rename one silently.');
    const sp = names.filter(nm => String(nm) !== String(nm).trim());
    if (sp.length) add('medium', '', 'Column names with spaces at the ends', sp.map(x => JSON.stringify(x)).join(', ') + '.');
    const adf = names.filter(nm => ADF_BAD.test(String(nm).trim()));
    if (adf.length && !info.delta) add('info', '', 'Column names Parquet and Delta may refuse', adf.slice(0, 8).map(x => JSON.stringify(x)).join(', ') + (adf.length > 8 ? ' and ' + (adf.length - 8) + ' more' : '') + ' contain a space or one of , ; { } ( ) =. ADF can’t write them to Parquet, and Delta needs column mapping for them.');
    if (info.csv) {
      const I = info.csv;
      if (I.raggedCount) add('high', '', 'Rows with the wrong number of fields', I.raggedCount.toLocaleString('en-US') + ' row' + (I.raggedCount > 1 ? 's have' : ' has') + ' more or fewer fields than the ' + names.length + ' in the header. Often a separator inside a value that isn’t in quotes.', I.ragged.slice(0, F.EX).map(x => ({ row: x.row, v: x.fields + ' fields' })));
      if (I.unclosed) add('high', '', 'A quote that never closes', 'The file ends inside a quoted value, so the last rows may have run together.');
      if (I.strayQuotes) add('medium', '', 'Quotes inside values that aren’t quoted', I.strayQuotes.toLocaleString('en-US') + ' place' + (I.strayQuotes > 1 ? 's' : '') + '. Some tools read these differently.');
      if (I.multiline) add('info', '', 'Values that run over more than one line', I.multiline.toLocaleString('en-US') + ' row' + (I.multiline > 1 ? 's hold' : ' holds') + ' a line break inside a quoted value. Fine for most tools; some line-by-line tools split them.');
      if (I.blankLines) add('info', '', 'Blank lines', I.blankLines.toLocaleString('en-US') + ' blank line' + (I.blankLines > 1 ? 's were' : ' was') + ' skipped.');
    }
    if (info.xlsx) {
      const I = info.xlsx, many = (n, one, more) => n.toLocaleString('en-US') + (n > 1 ? more : one);
      if (I.extraCells) add('high', '', 'Values outside the named columns', many(I.extraCells, ' cell has', ' cells have') + ' a value left or right of the columns named in the header row, so they aren’t read. Name the column, or check the header row.', I.extraEx.slice(0, F.EX));
      if (I.noValue) add('medium', '', 'Formulas with no saved result', many(I.noValue, ' formula has', ' formulas have') + ' no value saved in the file, so they read as empty. Open the workbook in Excel and save it to store the results.', I.noValueEx.slice(0, F.EX));
      if (I.merged) add('info', '', 'Merged cells', many(I.merged, ' merged area', ' merged areas') + '. Only the top-left cell of each holds the value; the others read as empty.');
      if (I.aboveHeader) add('info', '', 'Rows above the column names', many(I.aboveHeader, ' row', ' rows') + ' with values sit above the header row and were skipped (often a title). Set “Column names in row” in Read options if the wrong row was used.');
    }
    const order = { high: 0, medium: 1, info: 2 };
    find.sort((a, b) => order[a.level] - order[b.level]);
    return { rows: n, cols: out, findings: find, dupRows, preview, info };
  };
  function fmt(x) { if (x == null || !isFinite(x)) return String(x); const a = Math.abs(x); return a !== 0 && (a >= 1e15 || a < 1e-4) ? x.toExponential(3) : (Math.round(x * 1e4) / 1e4).toLocaleString('en-US', { maximumFractionDigits: 4 }); }
  F.fmt = fmt;

  /* ---- key check: values per key, duplicates with their rows ---- */
  F.keyCheck = function (idx) {
    const m = new Map(); let n = 0, nullKeys = 0; const nullEx = [];
    return {
      add(batch) {
        const rn = batch.rowNos;
        for (let i = 0; i < batch.n; i++) {
          n++; const at = rn ? rn[i] : n; let k = '', hasNull = false;
          for (const c of idx) { const v = batch.cols[c][i]; if (v === null || v === undefined || v === '') hasNull = true; k += (v === null || v === undefined ? '\u0000' : String(v)) + '\u0001'; }
          if (hasNull) { nullKeys++; if (nullEx.length < F.EX) nullEx.push(at); }
          const e = m.get(k); if (e) { e.c++; if (e.rows.length < 5) e.rows.push(at); } else m.set(k, { c: 1, rows: [at] });
        }
      },
      finish() {
        const dups = []; let dupRows = 0;
        m.forEach((e, k) => { if (e.c > 1) { dupRows += e.c; dups.push({ key: k.split('\u0001').slice(0, -1).map(x => (x === '\u0000' ? null : x)), c: e.c, rows: e.rows }); } });
        dups.sort((a, b) => b.c - a.c);
        return { rows: n, keys: m.size, dupKeys: dups.length, dupRows, top: dups.slice(0, 50), nullKeys, nullEx };
      }
    };
  };

  /* ---- summarize: group by columns, measures per group (what most everyday SQL GROUP BY does) ---- */
  F.MEASURES = [['count', 'Number of rows'], ['filled', 'Rows with a value'], ['distinct', 'Distinct values'], ['sum', 'Sum'], ['avg', 'Average'], ['min', 'Smallest'], ['max', 'Largest']];
  F.GROUP_MAX = 200000;
  const NUMERIC = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;
  F.toNum = v => (typeof v === 'number' ? v : typeof v === 'string' && NUMERIC.test(v) ? Number(v) : typeof v === 'boolean' ? (v ? 1 : 0) : null);
  const isEmpty = v => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  /* min / max: numbers as numbers when both are, else as text (ISO dates sort as text) */
  const less = (a, b) => { const x = F.toNum(a), y = F.toNum(b); return x !== null && y !== null ? x < y : String(a) < String(b); };
  F.summarize = function (groupIdx, measures) {
    const groups = new Map(); let rows = 0, capped = false, skipped = 0;
    const blank = () => measures.map(m => (m.fn === 'distinct' ? new Set() : m.fn === 'avg' ? { s: 0, n: 0 } : m.fn === 'sum' ? { s: 0, n: 0, bad: 0 } : m.fn === 'min' || m.fn === 'max' ? { v: null } : { n: 0 }));
    return {
      add(batch) {
        for (let i = 0; i < batch.n; i++) {
          rows++;
          let key = ''; const kv = [];
          for (const c of groupIdx) { const v = batch.cols[c][i]; kv.push(v === undefined ? null : v); key += (v === null || v === undefined ? '\u0000' : typeof v + ':' + String(v)) + '\u0001'; }
          let g = groups.get(key);
          if (!g) { if (groups.size >= F.GROUP_MAX) { capped = true; skipped++; continue; } g = { key: kv, acc: blank() }; groups.set(key, g); }
          for (let k = 0; k < measures.length; k++) {
            const m = measures[k], a = g.acc[k], v = m.col == null ? null : batch.cols[m.col][i];
            switch (m.fn) {
              case 'count': a.n++; break;
              case 'filled': if (!isEmpty(v)) a.n++; break;
              case 'distinct': if (!isEmpty(v) && a.size < 100000) a.add(typeof v + ':' + String(v)); break;
              case 'sum': case 'avg': { if (isEmpty(v)) break; const x = F.toNum(v); if (x === null || !isFinite(x)) { if (a.bad !== undefined) a.bad++; break; } a.s += x; a.n++; break; }
              case 'min': if (!isEmpty(v) && (a.v === null || less(v, a.v))) a.v = v; break;
              case 'max': if (!isEmpty(v) && (a.v === null || less(a.v, v))) a.v = v; break;
            }
          }
        }
      },
      finish() {
        let notNum = 0;
        const out = Array.from(groups.values()).map(g => ({ key: g.key, vals: g.acc.map((a, k) => {
          const fn = measures[k].fn;
          if (fn === 'distinct') return a.size;
          if (fn === 'sum') { notNum += a.bad; return a.n ? Math.round(a.s * 1e9) / 1e9 : null; }
          if (fn === 'avg') return a.n ? a.s / a.n : null;
          if (fn === 'min' || fn === 'max') return a.v;
          return a.n;
        }) }));
        if (!groupIdx.length && !out.length) out.push({ key: [], vals: measures.map(m => (m.fn === 'count' || m.fn === 'filled' || m.fn === 'distinct' ? 0 : null)) });
        return { rows, groups: out, capped, skipped, notNum };
      }
    };
  };

  /* ---- exports ---- */
  const csvCell = v => { const s = v == null ? '' : typeof v === 'string' ? v : String(v); return /[",\n\r]/.test(s) || /^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  F.csvLine = vals => vals.map(csvCell).join(',') + '\r\n';
  F.columnsCsv = function (res) {
    const head = ['column', 'type', 'looks_like', 'rows', 'missing', 'missing_pct', 'distinct', 'unique', 'min', 'max', 'mean', 'min_length', 'max_length', 'top_value', 'top_count', 'findings'];
    const rows = res.cols.map(c => [c.name, F.KIND_LABEL[c.kind] || c.kind, c.suggest, c.rows, c.missing, c.rows ? (c.missing / c.rows * 100).toFixed(1) : '0', c.capped ? '>' + c.distinct : c.distinct, c.unique ? 'yes' : '',
      c.dmin != null ? c.dmin : c.min != null ? c.min : '', c.dmax != null ? c.dmax : c.max != null ? c.max : '', c.mean != null ? fmt(c.mean) : '', c.lmin != null ? c.lmin : '', c.lmax != null ? c.lmax : '',
      c.top[0] ? c.top[0][0] : '', c.top[0] ? c.top[0][1] : '', c.findings.map(f => f.title).join('; ')]);
    return [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  };
  F.summaryText = function (res, file) {
    const L = ['DATA CHECK: ' + file.name, file.what + ' · ' + res.rows.toLocaleString('en-US') + ' rows · ' + res.cols.length + ' columns' + (res.dupRows ? ' · ' + res.dupRows.toLocaleString('en-US') + ' exact duplicate rows' : ''), ''];
    if (res.findings.length) { L.push('FINDINGS'); res.findings.forEach(f => { L.push('- [' + f.level + '] ' + (f.col ? f.col + ': ' : '') + f.title + '. ' + f.detail + (f.ex.length ? ' e.g. ' + f.ex.slice(0, 3).map(e => 'row ' + e.row + ' ' + JSON.stringify(e.v)).join(', ') : '')); }); L.push(''); }
    L.push('COLUMNS');
    res.cols.forEach(c => L.push('- ' + c.name + ' (' + (c.kind === 'text' ? 'text, looks like ' + c.suggest.toLowerCase() : F.KIND_LABEL[c.kind]) + '): ' + fmtPct(c.rows ? c.missing / c.rows : 0) + ' missing, ' + (c.capped ? 'over ' : '') + c.distinct.toLocaleString('en-US') + ' distinct' + (c.unique ? ' (unique)' : '') + (c.dmin ? ', ' + c.dmin + ' to ' + c.dmax : c.min != null ? ', ' + fmt(c.min) + ' to ' + fmt(c.max) : '')));
    return L.join('\n');
  };

  root.DFR = F;
  if (typeof module !== 'undefined') module.exports = F;
})(typeof window !== 'undefined' ? window : globalThis);
