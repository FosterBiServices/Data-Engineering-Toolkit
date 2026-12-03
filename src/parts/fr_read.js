/* File reader for the Data Notebook: readers for CSV, Parquet and Delta tables, written for this page. No DOM, so Node can test it.
   A source is { name, size, read(start, end) -> Promise<Uint8Array> }. Rows come out in column-major batches:
   { n, cols: [values per column] }. Nothing leaves the browser. */
(function (root) {
  'use strict';
  const Z = root.DFR_ZIP || (typeof require !== 'undefined' ? require('./fr_unzip.js') : null);
  const R = {};
  const UTF8 = new TextDecoder('utf-8'), UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
  const BATCH = 4096;

  /* ================= Thrift compact protocol (parquet's metadata) ================= */
  function Thrift(b, p) { this.b = b; this.p = p || 0; }
  Thrift.prototype.varint = function () { let v = 0, m = 1, c; do { c = this.b[this.p++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return v; };
  Thrift.prototype.zz = function () { const v = this.varint(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  Thrift.prototype.value = function (t) {
    switch (t) {
      case 1: return true; case 2: return false;
      case 3: { const v = this.b[this.p++]; return v > 127 ? v - 256 : v; }
      case 4: case 5: case 6: return this.zz();
      case 7: { const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 8).getFloat64(0, true); this.p += 8; return v; }
      case 8: { const n = this.varint(), v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
      case 9: case 10: {
        const h = this.b[this.p++]; let n = h >> 4; const et = h & 15; if (n === 15) n = this.varint();
        const a = []; for (let i = 0; i < n; i++) a.push(et === 1 || et === 2 ? this.b[this.p++] === 1 : this.value(et)); return a;
      }
      case 11: {
        const n = this.varint(); if (!n) return []; const kv = this.b[this.p++], a = [];
        for (let i = 0; i < n; i++) a.push([this.value(kv >> 4), this.value(kv & 15)]); return a;
      }
      case 12: return this.struct();
      default: throw new Error('the file’s metadata is damaged (thrift type ' + t + ')');
    }
  };
  Thrift.prototype.struct = function () {
    const o = {}; let id = 0;
    for (;;) {
      const h = this.b[this.p++]; if (h === 0) return o;
      const d = h >> 4, t = h & 15; id = d ? id + d : this.zz();
      o[id] = this.value(t);
    }
  };
  const str = b => (b instanceof Uint8Array ? UTF8.decode(b) : b == null ? '' : String(b));

  /* ================= Parquet metadata ================= */
  R.PTYPES = ['BOOLEAN', 'INT32', 'INT64', 'INT96', 'FLOAT', 'DOUBLE', 'BYTE_ARRAY', 'FIXED_LEN_BYTE_ARRAY'];
  R.ENCODINGS = { 0: 'PLAIN', 2: 'PLAIN_DICTIONARY', 3: 'RLE', 4: 'BIT_PACKED', 5: 'DELTA_BINARY_PACKED', 6: 'DELTA_LENGTH_BYTE_ARRAY', 7: 'DELTA_BYTE_ARRAY', 8: 'RLE_DICTIONARY', 9: 'BYTE_STREAM_SPLIT' };
  const CONVERTED = ['UTF8', 'MAP', 'MAP_KEY_VALUE', 'LIST', 'ENUM', 'DECIMAL', 'DATE', 'TIME_MILLIS', 'TIME_MICROS', 'TIMESTAMP_MILLIS', 'TIMESTAMP_MICROS', 'UINT_8', 'UINT_16', 'UINT_32', 'UINT_64', 'INT_8', 'INT_16', 'INT_32', 'INT_64', 'JSON', 'BSON', 'INTERVAL'];

  function logical(e) {   // one plain description of the logical type
    const L = e[10], ct = e[6] != null ? CONVERTED[e[6]] : null;
    const unit = u => (u ? (u[1] ? 'MILLIS' : u[2] ? 'MICROS' : u[3] ? 'NANOS' : 'MICROS') : 'MICROS');
    if (L) {
      if (L[1]) return { t: 'STRING' }; if (L[2]) return { t: 'MAP' }; if (L[3]) return { t: 'LIST' }; if (L[4]) return { t: 'ENUM' };
      if (L[5]) return { t: 'DECIMAL', scale: L[5][1] || 0, precision: L[5][2] };
      if (L[6]) return { t: 'DATE' }; if (L[7]) return { t: 'TIME', unit: unit(L[7][2]) };
      if (L[8]) return { t: 'TIMESTAMP', unit: unit(L[8][2]), utc: !!L[8][1] };
      if (L[10]) return { t: 'INTEGER', bits: L[10][1], signed: L[10][2] !== false };
      if (L[11]) return { t: 'NULL' }; if (L[12]) return { t: 'JSON' }; if (L[13]) return { t: 'BSON' }; if (L[14]) return { t: 'UUID' }; if (L[15]) return { t: 'FLOAT16' };
    }
    if (!ct) return null;
    if (ct === 'UTF8' || ct === 'ENUM' || ct === 'JSON') return { t: 'STRING' };
    if (ct === 'DECIMAL') return { t: 'DECIMAL', scale: e[7] || 0, precision: e[8] };
    if (ct === 'DATE') return { t: 'DATE' };
    if (ct === 'TIME_MILLIS' || ct === 'TIME_MICROS') return { t: 'TIME', unit: ct.slice(5) };
    if (ct === 'TIMESTAMP_MILLIS' || ct === 'TIMESTAMP_MICROS') return { t: 'TIMESTAMP', unit: ct.slice(10), utc: true };
    if (/^U?INT_/.test(ct)) return { t: 'INTEGER', bits: +ct.replace(/\D/g, ''), signed: ct[0] !== 'U' };
    if (ct === 'MAP' || ct === 'MAP_KEY_VALUE') return { t: 'MAP' }; if (ct === 'LIST') return { t: 'LIST' };
    if (ct === 'INTERVAL') return { t: 'INTERVAL' };
    return null;
  }

  R.parquetMeta = async function (src) {
    if (src.size < 12) throw new Error('This file is too small to be Parquet.');
    const tail = await src.read(src.size - 8, src.size);
    if (str(tail.subarray(4)) !== 'PAR1') {
      if (str(tail.subarray(4)) === 'PARE') throw new Error('This Parquet file is encrypted. The page can’t read encrypted files.');
      throw new Error('This isn’t a Parquet file (it doesn’t end with PAR1).');
    }
    const len = tail[0] | (tail[1] << 8) | (tail[2] << 16) | (tail[3] << 24);
    if (len <= 0 || len > src.size - 12) throw new Error('The Parquet footer is damaged.');
    const fm = new Thrift(await src.read(src.size - 8 - len, src.size - 8)).struct();
    /* schema tree */
    const els = fm[2] || []; let i = 0;
    function node(parent, defLvl, repLvl, path) {
      const e = els[i++], name = str(e[4]), rep = e[3] == null ? 0 : e[3];
      const n = { name, rep, path: path.concat(name), type: e[1], tlen: e[2], logical: logical(e), fieldId: e[9], children: null };
      n.def = defLvl + (rep > 0 ? 1 : 0); n.repLvl = repLvl + (rep === 2 ? 1 : 0);
      if (e[5] > 0 || e[1] == null) { n.children = []; for (let k = 0; k < (e[5] || 0); k++) n.children.push(node(n, n.def, n.repLvl, n.path)); }
      return n;
    }
    const rootEl = els[i++]; const top = [];
    for (let k = 0; k < ((rootEl && rootEl[5]) || 0); k++) top.push(node(null, 0, 0, []));
    const leaves = [];
    (function walk(list, firstRep, topOpt) {
      list.forEach(n => {
        const fr = firstRep == null && n.rep === 2 ? n.def : firstRep, to = topOpt == null ? n.rep === 1 : topOpt;
        if (n.children) walk(n.children, fr, to); else { n.topOpt = to; n.maxDef = n.def; n.maxRep = n.repLvl; n.repDef = fr; n.key = n.path.join('.'); n.index = leaves.length; leaves.push(n); }
      });
    })(top, null, null);
    const rowGroups = (fm[4] || []).map(rg => ({
      rows: rg[3], bytes: rg[2],
      cols: (rg[1] || []).map(cc => { const m = cc[3] || {}; return { file: cc[1] ? str(cc[1]) : '', path: (m[3] || []).map(str).join('.'), type: m[1], codec: m[4], values: m[5], usize: m[6], csize: m[7], dataOff: m[9], dictOff: m[11], encodings: m[2] || [], stats: m[12] || null }; })
    }));
    const kv = (fm[5] || []).map(x => [str(x[1]), str(x[2])]);
    return { version: fm[1], rows: fm[3] || 0, createdBy: str(fm[6]), top, leaves, rowGroups, kv, footer: len };
  };

  /* ================= values ================= */
  const pad = (n, w) => String(n).padStart(w, '0');
  function fmtDate(days) {
    const d = new Date(days * 86400000); if (isNaN(d)) return String(days);
    const y = d.getUTCFullYear();
    return (y < 0 ? '-' + pad(-y, 4) : y > 9999 ? '+' + y : pad(y, 4)) + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2);
  }
  /* big: BigInt count of units since 1970 */
  function fmtTs(big, perMs) {
    const P = BigInt(perMs); let ms = big / P, rem = big % P; if (rem < 0n) { rem += P; ms -= 1n; }
    const msn = Number(ms), d = new Date(msn); if (isNaN(d)) return String(big);
    let frac = pad(d.getUTCMilliseconds(), 3) + (perMs > 1 ? pad(Number(rem), String(perMs).length - 1) : '');
    frac = frac.replace(/0+$/, '');
    return fmtDate(Math.floor(msn / 86400000)) + ' ' + pad(d.getUTCHours(), 2) + ':' + pad(d.getUTCMinutes(), 2) + ':' + pad(d.getUTCSeconds(), 2) + (frac ? '.' + frac : '');
  }
  function fmtTime(big, perMs) {
    const P = BigInt(perMs), ms = Number(big / P), rem = Number(big % P), s = Math.floor(ms / 1000);
    let frac = pad(ms % 1000, 3) + (perMs > 1 ? pad(rem, String(perMs).length - 1) : ''); frac = frac.replace(/0+$/, '');
    return pad(Math.floor(s / 3600), 2) + ':' + pad(Math.floor(s / 60) % 60, 2) + ':' + pad(s % 60, 2) + (frac ? '.' + frac : '');
  }
  const PER_MS = { MILLIS: 1, MICROS: 1000, NANOS: 1000000 };
  function decStr(big, scale) {
    let neg = big < 0n, s = (neg ? -big : big).toString();
    if (scale > 0) { s = s.padStart(scale + 1, '0'); s = s.slice(0, -scale) + '.' + s.slice(-scale); }
    return (neg ? '-' : '') + s;
  }
  function beBig(b) {   // big-endian two's complement
    if (!b.length) return 0n; let v = 0n; for (let i = 0; i < b.length; i++) v = (v << 8n) | BigInt(b[i]);
    if (b[0] & 0x80) v -= 1n << BigInt(b.length * 8); return v;
  }
  const hex = b => { let s = '0x'; const n = Math.min(b.length, 32); for (let i = 0; i < n; i++) s += pad(b[i].toString(16), 2); return s + (b.length > 32 ? '…' : ''); };
  const intOut = v => (typeof v === 'bigint' ? (v <= 9007199254740991n && v >= -9007199254740991n ? Number(v) : v.toString()) : v);
  function half(u) { const s = u >> 15 ? -1 : 1, e = (u >> 10) & 31, f = u & 1023; if (e === 0) return s * Math.pow(2, -14) * (f / 1024); if (e === 31) return f ? NaN : s * Infinity; return s * Math.pow(2, e - 15) * (1 + f / 1024); }

  /* the plain kind a leaf shows as, and a function from raw to shown value */
  function converter(leaf) {
    const L = leaf.logical || {}, t = leaf.type;
    if (t === 3) return { kind: 'datetime', f: b => { const dv = new DataView(b.buffer, b.byteOffset, 12); const nanos = dv.getBigUint64(0, true), day = dv.getUint32(8, true); return fmtTs((BigInt(day) - 2440588n) * 86400000000000n + nanos, 1000000); } };
    if (L.t === 'DECIMAL') {
      if (t === 1 || t === 2) return { kind: 'decimal', f: v => decStr(BigInt(v), L.scale) };
      return { kind: 'decimal', f: b => decStr(beBig(b), L.scale) };
    }
    if (L.t === 'DATE') return { kind: 'date', f: v => fmtDate(v) };
    if (L.t === 'TIMESTAMP') return { kind: 'datetime', f: v => fmtTs(BigInt(v), PER_MS[L.unit]) };
    if (L.t === 'TIME') return { kind: 'time', f: v => fmtTime(BigInt(v), PER_MS[L.unit]) };
    if (L.t === 'UUID' && t === 7) return { kind: 'text', f: b => { const h = Array.from(b, x => pad(x.toString(16), 2)).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); } };
    if (L.t === 'FLOAT16' && t === 7) return { kind: 'number', f: b => half(b[0] | (b[1] << 8)) };
    if (L.t === 'INTEGER' && !L.signed) {
      if (t === 1) return { kind: 'integer', f: v => v >>> 0 };
      if (t === 2) return { kind: 'integer', f: v => intOut(BigInt.asUintN(64, v)) };
    }
    if (t === 0) return { kind: 'boolean', f: v => v };
    if (t === 1) return { kind: 'integer', f: v => v };
    if (t === 2) return { kind: 'integer', f: intOut };
    if (t === 4 || t === 5) return { kind: 'number', f: v => v };
    if (t === 6 || t === 7) {
      const textual = L.t === 'STRING' || L.t === 'JSON' || L.t === 'ENUM' || (t === 6 && !L.t);
      if (textual) return { kind: 'text', f: b => { try { return UTF8_STRICT.decode(b); } catch (e) { return L.t ? UTF8.decode(b) : hex(b); } } };
      return { kind: 'binary', f: hex };
    }
    return { kind: 'text', f: v => String(v) };
  }
  R.leafKind = leaf => converter(leaf).kind;

  /* ================= encodings ================= */
  const bw = max => (max ? 32 - Math.clz32(max) : 0);
  function uvar(b, st) { let v = 0, m = 1, c; do { c = b[st.p++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return v; }
  function bigVar(b, st) { let v = 0n, sh = 0n, c; do { c = b[st.p++]; v |= BigInt(c & 0x7f) << sh; sh += 7n; } while (c & 0x80); return v; }
  /* RLE / bit-packed hybrid: n values of width w from b[s..e) */
  function hybrid(b, s, e, w, n, out) {
    const st = { p: s }; let k = 0; const bytes = (w + 7) >> 3;
    while (k < n && st.p < e) {
      const h = uvar(b, st);
      if (h & 1) {
        const cnt = (h >>> 1) * 8; let bit = 0; const base = st.p;
        for (let i = 0; i < cnt; i++) {
          let v = 0;
          for (let j = 0; j < w; j++) { const bb = bit + j; if (b[base + (bb >> 3)] & (1 << (bb & 7))) v |= 1 << j; }
          bit += w; if (k < n) out[k++] = v >>> 0;
        }
        st.p = base + (h >>> 1) * w;
      } else {
        const cnt = h >>> 1; let v = 0; for (let j = 0; j < bytes; j++) v |= b[st.p++] << (8 * j);
        for (let i = 0; i < cnt && k < n; i++) out[k++] = v >>> 0;
      }
    }
    for (; k < n; k++) out[k] = 0;
    return st.p;
  }
  function deltaBinary(b, st, big) {
    const block = uvar(b, st), minis = uvar(b, st), total = uvar(b, st); let last = bigVar(b, st); last = (last >> 1n) ^ -(last & 1n);
    const out = []; if (total > 0) out.push(last);
    const per = block / minis;
    while (out.length < total) {
      let md = bigVar(b, st); md = (md >> 1n) ^ -(md & 1n);
      const widths = b.subarray(st.p, st.p + minis); st.p += minis;
      for (let m = 0; m < minis && out.length < total; m++) {
        const w = widths[m], base = st.p;
        for (let i = 0; i < per; i++) {
          let v = 0n; const bit = i * w;
          if (w) for (let j = 0; j < w; j++) { const bb = bit + j; if (b[base + (bb >> 3)] & (1 << (bb & 7))) v |= 1n << BigInt(j); }
          if (out.length < total) { last = last + md + v; last = big ? BigInt.asIntN(64, last) : BigInt.asIntN(32, last); out.push(last); }
        }
        st.p = base + (per * w) / 8;
      }
    }
    return big ? out : out.map(Number);
  }
  function plain(b, st, type, tlen, n) {
    const out = new Array(n), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let p = st.p;
    switch (type) {
      case 0: for (let i = 0; i < n; i++) out[i] = !!(b[p + (i >> 3)] & (1 << (i & 7))); p += (n + 7) >> 3; break;
      case 1: for (let i = 0; i < n; i++, p += 4) out[i] = dv.getInt32(p, true); break;
      case 2: for (let i = 0; i < n; i++, p += 8) out[i] = dv.getBigInt64(p, true); break;
      case 3: for (let i = 0; i < n; i++, p += 12) out[i] = b.subarray(p, p + 12); break;
      case 4: for (let i = 0; i < n; i++, p += 4) out[i] = dv.getFloat32(p, true); break;
      case 5: for (let i = 0; i < n; i++, p += 8) out[i] = dv.getFloat64(p, true); break;
      case 6: for (let i = 0; i < n; i++) { const l = dv.getUint32(p, true); out[i] = b.subarray(p + 4, p + 4 + l); p += 4 + l; } break;
      case 7: for (let i = 0; i < n; i++, p += tlen) out[i] = b.subarray(p, p + tlen); break;
    }
    st.p = p; return out;
  }
  const SIZE = { 1: 4, 2: 8, 4: 4, 5: 8 };
  function streamSplit(b, st, type, tlen, n) {
    const w = type === 7 ? tlen : SIZE[type], raw = new Uint8Array(n * w);
    for (let i = 0; i < n; i++) for (let k = 0; k < w; k++) raw[i * w + k] = b[st.p + k * n + i];
    st.p += n * w; return plain(raw, { p: 0 }, type, tlen, n);
  }
  function values(enc, b, st, type, tlen, n, dict) {
    if (enc === 0) return plain(b, st, type, tlen, n);
    if (enc === 2 || enc === 8) {
      if (!dict) throw new Error('a dictionary page is missing');
      const w = b[st.p++], idx = new Array(n); hybrid(b, st.p, b.length, w, n, idx);
      return idx.map(i => dict[i]);
    }
    if (enc === 3 && type === 0) { const l = new DataView(b.buffer, b.byteOffset + st.p, 4).getUint32(0, true); const o = new Array(n); hybrid(b, st.p + 4, st.p + 4 + l, 1, n, o); st.p += 4 + l; return o.map(x => x === 1); }
    if (enc === 5) return deltaBinary(b, st, type === 2);
    if (enc === 6) { const lens = deltaBinary(b, st, false); return lens.map(l => { const v = b.subarray(st.p, st.p + l); st.p += l; return v; }); }
    if (enc === 7) {
      const pre = deltaBinary(b, st, false), lens = deltaBinary(b, st, false); let prev = new Uint8Array(0);
      return pre.map((pl, i) => { const suf = b.subarray(st.p, st.p + lens[i]); st.p += lens[i]; const v = new Uint8Array(pl + suf.length); v.set(prev.subarray(0, pl)); v.set(suf, pl); prev = v; return v; });
    }
    if (enc === 9) return streamSplit(b, st, type, tlen, n);
    throw new Error('the file uses the ' + (R.ENCODINGS[enc] || 'encoding ' + enc) + ' encoding, which the page can’t read yet');
  }

  /* one column chunk -> { values per row } (repeated leaves: an array per row, or null) */
  async function readChunk(src, cc, leaf, rows) {
    const conv = converter(leaf);
    const start = cc.dictOff != null && cc.dictOff > 0 && cc.dictOff < cc.dataOff ? cc.dictOff : cc.dataOff;
    const buf = await src.read(start, start + cc.csize);
    let p = 0, dict = null, got = 0; const out = [];
    let cur = null;   // repeated: the row being filled
    while (p < buf.length && got < cc.values) {
      const th = new Thrift(buf, p), h = th.struct(); p = th.p;
      const ptype = h[1], usize = h[2], csize = h[3], body = buf.subarray(p, p + csize); p += csize;
      if (ptype === 2) { const dh = h[7] || {}, raw = await Z.unzip(cc.codec, body, usize); dict = plain(raw, { p: 0 }, leaf.type, leaf.tlen, dh[1] || 0).map(conv.f); continue; }
      if (ptype !== 0 && ptype !== 3) continue;
      let n, enc, rl = null, dl = null, data, st;
      if (ptype === 0) {
        const dh = h[5]; n = dh[1]; enc = dh[2];
        data = await Z.unzip(cc.codec, body, usize); st = { p: 0 };
        const lv = (max) => { const l = new DataView(data.buffer, data.byteOffset + st.p, 4).getUint32(0, true); const o = new Array(n); hybrid(data, st.p + 4, st.p + 4 + l, bw(max), n, o); st.p += 4 + l; return o; };
        if (leaf.maxRep > 0) rl = lv(leaf.maxRep);
        if (leaf.maxDef > 0) dl = lv(leaf.maxDef);
      } else {
        const dh = h[8]; n = dh[1]; enc = dh[4]; const dlen = dh[5] || 0, rlen = dh[6] || 0;
        if (leaf.maxRep > 0) { rl = new Array(n); hybrid(body, 0, rlen, bw(leaf.maxRep), n, rl); }
        if (leaf.maxDef > 0) { dl = new Array(n); hybrid(body, rlen, rlen + dlen, bw(leaf.maxDef), n, dl); }
        const rest = body.subarray(rlen + dlen);
        data = dh[7] === false ? rest : await Z.unzip(cc.codec, rest, usize - rlen - dlen); st = { p: 0 };
      }
      let nn = n; if (dl) { nn = 0; for (let i = 0; i < n; i++) if (dl[i] === leaf.maxDef) nn++; }
      let vals = values(enc, data, st, leaf.type, leaf.tlen, nn, dict);
      if (enc !== 2 && enc !== 8) vals = vals.map(conv.f);
      let k = 0;
      if (!rl) for (let i = 0; i < n; i++) out.push(!dl || dl[i] === leaf.maxDef ? vals[k++] : null);
      else for (let i = 0; i < n; i++) {
        const d = dl ? dl[i] : leaf.maxDef;
        if (rl[i] === 0) { cur = d < leaf.repDef ? (d === 0 && leaf.topOpt ? null : []) : []; out.push(cur); }
        if (d >= leaf.repDef && cur) cur.push(d === leaf.maxDef ? vals[k++] : null);
      }
      got += n;
    }
    while (out.length < rows) out.push(null);
    return { values: out, kind: conv.kind };
  }

  /* the columns a reader shows: flat leaves by their dotted path; anything with repetition is one column per top field */
  R.parquetColumns = function (meta) {
    const cols = [];
    meta.top.forEach(t => {
      const leaves = meta.leaves.filter(l => l.path[0] === t.name);
      if (!leaves.some(l => l.maxRep > 0)) leaves.forEach(l => cols.push({ name: l.key, kind: converter(l).kind, leaves: [l], nested: false, node: t }));
      else cols.push({ name: t.name, kind: 'nested', leaves, nested: true, node: t });
    });
    return cols;
  };
  function nestedValue(col, got, r) {
    const parts = col.leaves.map(l => got[l.index].values[r]);
    const L = col.node.logical || {};
    if (col.leaves.length === 1) return parts[0] == null ? null : JSON.stringify(parts[0]);
    if (L.t === 'MAP' && col.leaves.length === 2) {
      const k = parts[0], v = parts[1]; if (k == null) return null;
      const o = {}; k.forEach((kk, i) => { o[kk] = v ? v[i] : null; }); return JSON.stringify(o);
    }
    if (parts.every(x => x == null)) return null;
    const o = {}; col.leaves.forEach((l, i) => { o[l.path.slice(1).join('.')] = parts[i]; });
    return JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  }

  /* Read rows: o.cols = output columns (from parquetColumns), o.onBatch(batch, info) (may return 'stop'),
     o.limit = rows to read at most, o.skip = Set of row numbers in the file to leave out (Delta deletion vectors) */
  R.parquetRead = async function (src, meta, o) {
    const cols = o.cols || R.parquetColumns(meta);
    let rowBase = 0, sent = 0;
    for (let g = 0; g < meta.rowGroups.length; g++) {
      const rg = meta.rowGroups[g], got = {};
      for (const col of cols) for (const l of col.leaves) {
        if (got[l.index]) continue;
        const cc = rg.cols.find(c => c.path === l.key) || rg.cols[l.index];
        if (!cc) { got[l.index] = { values: [] }; continue; }
        if (cc.file) throw new Error('This Parquet file keeps its data in another file (' + cc.file + '). The page reads single files only.');
        got[l.index] = await readChunk(src, cc, l, rg.rows);
      }
      const all = cols.map(col => (col.nested ? null : got[col.leaves[0].index].values));
      for (let s = 0; s < rg.rows; s += BATCH) {
        const e = Math.min(rg.rows, s + BATCH), keep = [];
        for (let r = s; r < e; r++) if (!o.skip || !o.skip.has(rowBase + r)) keep.push(r);
        let rowsHere = keep; if (o.limit != null && sent + rowsHere.length > o.limit) rowsHere = rowsHere.slice(0, Math.max(0, o.limit - sent));
        if (!rowsHere.length) { if (o.limit != null && sent >= o.limit) return sent; continue; }
        const batch = { n: rowsHere.length, cols: cols.map((col, ci) => (col.nested ? rowsHere.map(r => nestedValue(col, got, r)) : rowsHere.map(r => all[ci][r]))) };
        sent += batch.n;
        if ((await o.onBatch(batch, { group: g, groups: meta.rowGroups.length })) === 'stop') return sent;
        if (o.limit != null && sent >= o.limit) return sent;
      }
      rowBase += rg.rows;
    }
    return sent;
  };
  /* raw leaf values for every row (used for Delta checkpoints) */
  R.parquetLeaves = async function (src, meta, want) {
    const res = {}; meta.leaves.filter(l => want(l.key)).forEach(l => { res[l.key] = []; });
    for (const rg of meta.rowGroups) for (const key of Object.keys(res)) {
      const l = meta.leaves.find(x => x.key === key), cc = rg.cols.find(c => c.path === key) || rg.cols[l.index];
      const v = (await readChunk(src, cc, l, rg.rows)).values; for (let i = 0; i < v.length; i++) res[key].push(v[i]);
    }
    return res;
  };

  /* ================= CSV ================= */
  R.SEPS = [[',', 'Comma'], [';', 'Semicolon'], ['\t', 'Tab'], ['|', 'Pipe |']];
  R.detectEncoding = function (head) {
    if (head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF) return { enc: 'utf-8', bom: 3, label: 'UTF-8 with BOM' };
    if (head[0] === 0xFF && head[1] === 0xFE) return { enc: 'utf-16le', bom: 2, label: 'UTF-16 (little-endian)' };
    if (head[0] === 0xFE && head[1] === 0xFF) return { enc: 'utf-16be', bom: 2, label: 'UTF-16 (big-endian)' };
    try { new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }); return { enc: 'utf-8', bom: 0, label: 'UTF-8' }; }
    catch (e) { return { enc: 'windows-1252', bom: 0, label: 'Windows (cp1252)' }; }
  };
  /* count fields per line for each separator in a sample; the one with the most lines agreeing on >1 field wins */
  R.detectSep = function (text) {
    const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim()).slice(0, 50); let best = [',', -1];
    R.SEPS.forEach(([sep]) => {
      const counts = lines.map(l => { let n = 1, q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) n++; } return n; });
      const freq = {}; counts.forEach(c => { freq[c] = (freq[c] || 0) + 1; });
      let mode = 1, mf = 0; Object.keys(freq).forEach(k => { if (freq[k] > mf || (freq[k] === mf && +k > mode)) { mf = freq[k]; mode = +k; } });
      const score = mode > 1 ? mf * 1000 + mode : 0;
      if (score > best[1]) best = [sep, score];
    });
    return best[0];
  };
  const CHUNK = 4 * 1024 * 1024;
  /* o: { sep ('' = find it), header (bool), encoding ('' = find it), limit, onHeader(names, info), onBatch(batch) }
     returns info: { encoding, sep, lines, rows, ragged: [{row, fields}], raggedCount, multiline, strayQuotes, unclosed, blankLines } */
  R.csvRead = async function (src, o) {
    const head = await src.read(0, Math.min(src.size, 1 << 20));
    const det = o.encoding ? { enc: o.encoding, bom: (o.encoding === 'utf-8' && head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF) ? 3 : (/^utf-16/.test(o.encoding) && (head[0] === 0xFF || head[0] === 0xFE)) ? 2 : 0, label: o.encoding } : R.detectEncoding(head);
    const dec = new TextDecoder(det.enc);
    const sample = new TextDecoder(det.enc).decode(head.subarray(det.bom, Math.min(head.length, 256 * 1024)), { stream: true });
    const sep = o.sep || R.detectSep(sample);
    const info = { encoding: det.label, bom: det.bom > 0, sep, lines: 0, rows: 0, ragged: [], raggedCount: 0, multiline: 0, strayQuotes: 0, unclosed: false, blankLines: 0, lineEnd: /\r\n/.test(sample) ? 'Windows (CRLF)' : /\r/.test(sample) ? 'old Mac (CR)' : 'Unix (LF)' };
    let names = null, ncol = 0, batch = null, stopped = false, sent = 0;
    let row = [], field = '', inQ = false, afterQ = false, fieldStarted = false, rowLines = 0, lastCR = false;
    const newBatch = () => { batch = { n: 0, cols: Array.from({ length: ncol }, () => []) }; };
    const flush = async () => { if (batch && batch.n) { const b = batch; newBatch(); if ((await o.onBatch(b)) === 'stop') stopped = true; } };
    function endRow() {
      row.push(field); field = ''; fieldStarted = false; afterQ = false;
      info.lines += 1 + rowLines; if (rowLines) info.multiline++; rowLines = 0;
      if (row.length === 1 && row[0] === '') { info.blankLines++; row = []; return; }
      if (!names) {
        if (o.header !== false) names = row.slice();
        else { names = row.map((_, i) => 'Column' + (i + 1)); }
        ncol = names.length; o.onHeader && o.onHeader(names, info); newBatch();
        if (o.header !== false) { row = []; return; }
      }
      if (row.length !== ncol) { info.raggedCount++; if (info.ragged.length < 20) info.ragged.push({ row: info.rows + 1, fields: row.length }); }
      for (let c = 0; c < ncol; c++) batch.cols[c].push(c < row.length ? row[c] : null);
      batch.n++; info.rows++; sent++; row = [];
    }
    let pos = det.bom;
    while (pos < src.size && !stopped) {
      const end = Math.min(src.size, pos + CHUNK), bytes = await src.read(pos, end); pos = end; if (o.progress) o.progress(pos / src.size);
      const text = dec.decode(bytes, { stream: pos < src.size });
      let i = 0; const L = text.length;
      while (i < L) {
        const ch = text[i];
        if (inQ) {
          const j = text.indexOf('"', i);
          if (j < 0) { const part = text.slice(i); field += part; for (let k = 0; k < part.length; k++) if (part[k] === '\n' || (part[k] === '\r' && part[k + 1] !== '\n')) rowLines++; i = L; break; }
          const part = text.slice(i, j); field += part; for (let k = 0; k < part.length; k++) if (part[k] === '\n' || (part[k] === '\r' && part[k + 1] !== '\n')) rowLines++;
          i = j + 1; inQ = false; afterQ = true; continue;
        }
        if (lastCR) { lastCR = false; if (ch === '\n') { i++; continue; } }
        if (ch === '"') {
          if (afterQ) { field += '"'; inQ = true; afterQ = false; }    // "" inside quotes
          else if (!fieldStarted) { inQ = true; fieldStarted = true; }
          else { field += '"'; info.strayQuotes++; }
          i++; continue;
        }
        if (ch === sep) { row.push(field); field = ''; fieldStarted = false; afterQ = false; i++; continue; }
        if (ch === '\n' || ch === '\r') {
          endRow(); if (ch === '\r') lastCR = true; i++;
          if (batch && batch.n >= BATCH) { await flush(); if (stopped) break; }
          if (o.limit != null && sent >= o.limit) { stopped = true; break; }
          continue;
        }
        // plain run of characters
        let j = i; while (j < L) { const c = text[j]; if (c === sep || c === '"' || c === '\n' || c === '\r') break; j++; }
        if (afterQ) info.strayQuotes++;
        field += text.slice(i, j); fieldStarted = true; afterQ = false; i = j;
      }
    }
    if (!stopped) {
      if (inQ) info.unclosed = true;
      if (field !== '' || row.length || inQ || fieldStarted) endRow();
      if (!names) { names = []; o.onHeader && o.onHeader(names, info); }
    }
    await flush();
    info.stopped = stopped && pos < src.size;
    return info;
  };

  /* ================= Delta tables ================= */
  const Z85 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#';
  R.z85 = function (s) {
    const out = new Uint8Array(Math.floor(s.length / 5) * 4);
    for (let i = 0, o = 0; i + 5 <= s.length; i += 5) { let v = 0; for (let k = 0; k < 5; k++) v = v * 85 + Z85.indexOf(s[i + k]); out[o++] = (v / 16777216) & 255; out[o++] = (v >>> 16) & 255; out[o++] = (v >>> 8) & 255; out[o++] = v & 255; }
    return out;
  };
  /* deletion vector bytes (magic + RoaringBitmapArray) -> Set of row numbers */
  R.roaring = function (b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength); let p = 0;
    if (dv.getInt32(0, true) !== 1681511377) throw new Error('a deletion vector is damaged (bad magic number)');
    p = 4; const nmaps = Number(dv.getBigInt64(p, true)); p += 8; const out = new Set();
    for (let m = 0; m < nmaps; m++) {
      const high = dv.getUint32(p, true) * 4294967296; p += 4;
      const cookie = dv.getUint32(p, true); p += 4; let size, runs = null;
      if ((cookie & 0xFFFF) === 12347) { size = (cookie >>> 16) + 1; runs = b.subarray(p, p + ((size + 7) >> 3)); p += (size + 7) >> 3; }
      else if (cookie === 12346) { size = dv.getUint32(p, true); p += 4; }
      else throw new Error('a deletion vector is damaged (bad roaring cookie)');
      const keys = [], cards = [];
      for (let i = 0; i < size; i++) { keys.push(dv.getUint16(p, true)); cards.push(dv.getUint16(p + 2, true) + 1); p += 4; }
      if (!runs || size >= 4) p += 4 * size;   // offsets
      for (let i = 0; i < size; i++) {
        const hi = high + keys[i] * 65536;
        if (runs && runs[i >> 3] & (1 << (i & 7))) { const nr = dv.getUint16(p, true); p += 2; for (let r = 0; r < nr; r++) { const st = dv.getUint16(p, true), ln = dv.getUint16(p + 2, true); p += 4; for (let v = st; v <= st + ln; v++) out.add(hi + v); } }
        else if (cards[i] <= 4096) { for (let k = 0; k < cards[i]; k++) { out.add(hi + dv.getUint16(p, true)); p += 2; } }
        else { for (let w = 0; w < 2048; w++) { const word = dv.getUint32(p, true); p += 4; for (let bt = 0; bt < 32; bt++) if (word & (1 << bt)) out.add(hi + w * 32 + bt); } }
      }
    }
    return out;
  };
  const dvUuid = s => { const b = R.z85(s), h = Array.from(b, x => pad(x.toString(16), 2)).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); };
  const decodePath = p => { try { return decodeURIComponent(p); } catch (e) { return p; } };

  /* files: [{ path: 'relative/to/table/root', size, read }] (from a chosen folder) */
  R.deltaOpen = function (files) {
    const byPath = new Map(); files.forEach(f => byPath.set(f.path, f));
    const logs = new Map(), cps = new Map(); let v2cp = false;
    files.forEach(f => {
      let m = /^_delta_log\/(\d{20})\.json$/.exec(f.path); if (m) { logs.set(+m[1], f); return; }
      m = /^_delta_log\/(\d{20})\.checkpoint(?:\.(\d+)\.(\d+))?\.parquet$/.exec(f.path);
      if (m) { const v = +m[1]; if (!cps.has(v)) cps.set(v, []); cps.get(v).push(f); return; }
      if (/^_delta_log\/\d{20}\.checkpoint\.[0-9a-f-]{36}\.(json|parquet)$/.test(f.path)) v2cp = true;
    });
    if (!logs.size && !cps.size) return null;
    const versions = Array.from(new Set([...logs.keys(), ...cps.keys()])).sort((a, b) => a - b);
    return { files: byPath, logs, cps, v2cp, latest: versions[versions.length - 1], earliest: Math.min(...logs.keys()) };
  };
  const readText = async f => UTF8.decode(await f.read(0, f.size));
  const lines = t => t.split('\n').filter(x => x.trim()).map(x => JSON.parse(x));
  R.deltaHistory = async function (d, max) {
    const vs = Array.from(d.logs.keys()).sort((a, b) => b - a).slice(0, max || 100), out = [];
    for (const v of vs) {
      let ci = null; try { ci = lines(await readText(d.logs.get(v))).find(a => a.commitInfo); } catch (e) { }
      const c = ci ? ci.commitInfo : {};
      out.push({ version: v, when: c.timestamp ? new Date(c.timestamp).toISOString().replace('T', ' ').slice(0, 19) : '', operation: c.operation || '', params: c.operationParameters || {}, metrics: c.operationMetrics || {}, who: c.userName || '', engine: c.engineInfo || '' });
    }
    return out;
  };
  /* the table as it was at version v */
  R.deltaSnapshot = async function (d, v) {
    const adds = new Map(); let meta = null, protocol = null, from = -1;
    const cpv = Array.from(d.cps.keys()).filter(c => c <= v).sort((a, b) => b - a).find(c => { for (let k = c + 1; k <= v; k++) if (!d.logs.has(k)) return false; return true; });
    const complete = (() => { for (let k = 0; k <= v; k++) if (!d.logs.has(k)) return false; return true; })();
    if (cpv != null) {
      from = cpv;
      for (const f of d.cps.get(cpv)) {
        const m = await R.parquetMeta(f), want = k => /^(add\.(path|size|partitionValues\.|deletionVector\.)|remove\.path|metaData\.(schemaString|partitionColumns|configuration)|protocol\.)/.test(k);
        const L = await R.parquetLeaves(f, m, want), n = m.rows, get = (k, i) => (L[k] ? L[k][i] : null);
        const findKey = (pre, end) => Object.keys(L).find(k => k.indexOf(pre) === 0 && k.slice(pre.length).split('.').pop() === end);
        const pk = findKey('add.partitionValues.', 'key'), pv = findKey('add.partitionValues.', 'value');
        const ck = findKey('metaData.configuration.', 'key'), cv = findKey('metaData.configuration.', 'value'), pc = Object.keys(L).find(k => k.indexOf('metaData.partitionColumns.') === 0);
        for (let i = 0; i < n; i++) {
          const ap = get('add.path', i);
          if (ap != null) {
            const parts = {}; const ks = pk ? L[pk][i] : null; if (ks) ks.forEach((k, j) => { parts[k] = L[pv][i] ? L[pv][i][j] : null; });
            const dvt = get('add.deletionVector.storageType', i);
            adds.set(decodePath(ap), { path: ap, size: get('add.size', i), partitionValues: parts, deletionVector: dvt ? { storageType: dvt, pathOrInlineDv: get('add.deletionVector.pathOrInlineDv', i), offset: get('add.deletionVector.offset', i), sizeInBytes: get('add.deletionVector.sizeInBytes', i), cardinality: get('add.deletionVector.cardinality', i) } : null });
          }
          const ss = get('metaData.schemaString', i);
          if (ss != null) { const conf = {}; const ks = ck ? L[ck][i] : null; if (ks) ks.forEach((k, j) => { conf[k] = L[cv][i] ? L[cv][i][j] : null; }); meta = { schemaString: ss, partitionColumns: pc ? L[pc][i] || [] : [], configuration: conf }; }
          const mr = get('protocol.minReaderVersion', i);
          if (mr != null) { const rf = Object.keys(L).find(k => k.indexOf('protocol.readerFeatures.') === 0); protocol = { minReaderVersion: mr, minWriterVersion: get('protocol.minWriterVersion', i), readerFeatures: rf ? L[rf][i] || [] : [] }; }
        }
      }
    } else if (!complete) {
      throw new Error('The log files for version ' + v + ' aren’t all in this folder (Delta removes old log files after a while). Choose a later version.' + (d.v2cp ? ' This table also uses V2 checkpoints, which the page can’t read yet.' : ''));
    }
    for (let k = from + 1; k <= v; k++) {
      for (const a of lines(await readText(d.logs.get(k)))) {
        if (a.add) adds.set(decodePath(a.add.path), a.add);
        else if (a.remove) adds.delete(decodePath(a.remove.path));
        else if (a.metaData) meta = a.metaData;
        else if (a.protocol) protocol = a.protocol;
      }
    }
    if (!meta) throw new Error('The table’s log has no schema (metaData) up to version ' + v + '.');
    const schema = JSON.parse(meta.schemaString);
    return { version: v, adds: Array.from(adds.values()), meta, protocol: protocol || {}, schema, partitionColumns: meta.partitionColumns || [], config: meta.configuration || {}, fromCheckpoint: cpv != null ? cpv : null };
  };
  /* rows a deletion vector removes from one data file */
  R.deltaDeleted = async function (d, add) {
    const dv = add.deletionVector; if (!dv) return null;
    let bytes;
    if (dv.storageType === 'i') bytes = R.z85(dv.pathOrInlineDv).subarray(0, dv.sizeInBytes);
    else {
      let path;
      if (dv.storageType === 'u') { const s = dv.pathOrInlineDv, pre = s.slice(0, s.length - 20); path = (pre ? pre + '/' : '') + 'deletion_vector_' + dvUuid(s.slice(-20)) + '.bin'; }
      else path = decodePath(String(dv.pathOrInlineDv)).split('/').pop();
      let f = d.files.get(path);
      if (!f) for (const [k, x] of d.files) if (k.split('/').pop() === path.split('/').pop()) { f = x; break; }
      if (!f) throw new Error('The deletion vector file ' + path + ' isn’t in the folder.');
      const off = dv.offset || 0; const b = await f.read(off, off + 4 + dv.sizeInBytes);
      bytes = b.subarray(4);
    }
    return R.roaring(bytes);
  };
  /* Delta schema -> output columns: structs flattened by dotted names, arrays and maps as one column */
  const DKIND = { string: 'text', long: 'integer', integer: 'integer', short: 'integer', byte: 'integer', float: 'number', double: 'number', boolean: 'boolean', date: 'date', timestamp: 'datetime', timestamp_ntz: 'datetime', binary: 'binary' };
  R.deltaColumns = function (snap) {
    const cols = [], mode = snap.config['delta.columnMapping.mode'] || 'none';
    const phys = f => (mode !== 'none' && f.metadata && f.metadata['delta.columnMapping.physicalName']) || f.name;
    (function walk(fields, logical, physical) {
      fields.forEach(f => {
        const ln = logical.concat(f.name), pn = physical.concat(phys(f)), t = f.type;
        if (t && typeof t === 'object' && t.type === 'struct') walk(t.fields, ln, pn);
        else cols.push({ name: ln.join('.'), phys: pn.join('.'), top: pn[0], kind: typeof t === 'string' ? (DKIND[t] || (/^decimal/.test(t) ? 'decimal' : 'text')) : 'nested', type: typeof t === 'string' ? t : t.type, part: snap.partitionColumns.indexOf(f.name) >= 0 && logical.length === 0 });
      });
    })(snap.schema.fields || [], [], []);
    return cols;
  };
  function partValue(v, kind) {
    if (v == null || v === '') return null;
    if (kind === 'integer') { const n = Number(v); return Number.isSafeInteger(n) ? n : v; }
    if (kind === 'number') return Number(v);
    if (kind === 'boolean') return v === 'true';
    return v;
  }
  /* read the rows of a snapshot: o = { limit, onBatch, onFile(i, n, add) } */
  R.deltaRead = async function (d, snap, o) {
    const cols = R.deltaColumns(snap); let sent = 0, deleted = 0;
    for (let i = 0; i < snap.adds.length; i++) {
      const add = snap.adds[i], path = decodePath(add.path), f = d.files.get(path);
      if (o.onFile) o.onFile(i, snap.adds.length, add);
      if (!f) throw new Error('The data file ' + path + ' is in the log but not in the folder. Choose the whole table folder.');
      const meta = await R.parquetMeta(f), pcols = R.parquetColumns(meta), skip = add.deletionVector ? await R.deltaDeleted(d, add) : null;
      if (skip) deleted += skip.size;
      const map = cols.map(c => (c.part ? -1 : pcols.findIndex(p => p.name === c.phys || (p.nested && p.name === c.top && c.kind === 'nested'))));
      const used = Array.from(new Set(map.filter(x => x >= 0))).map(x => pcols[x]);
      const idx = map.map(x => (x >= 0 ? used.indexOf(pcols[x]) : -1));
      const left = o.limit == null ? null : o.limit - sent; if (left != null && left <= 0) break;
      let stop = false;
      const n = await R.parquetRead(f, meta, {
        cols: used.length ? used : pcols.slice(0, 1), limit: left, skip,
        onBatch: async b => {
          const out = { n: b.n, cols: cols.map((c, ci) => (c.part ? new Array(b.n).fill(partValue(add.partitionValues && add.partitionValues[c.name], c.kind)) : idx[ci] >= 0 ? b.cols[idx[ci]] : new Array(b.n).fill(null))) };
          const r = await o.onBatch(out); if (r === 'stop') { stop = true; return 'stop'; }
        }
      });
      sent += n; if (stop) break;
    }
    return { rows: sent, deleted };
  };

  root.DFR_READ = R;
  if (typeof module !== 'undefined') module.exports = R;
})(typeof window !== 'undefined' ? window : globalThis);
