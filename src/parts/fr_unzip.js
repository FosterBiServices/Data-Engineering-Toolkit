/* File reader for the Data Notebook: decompression written for this page (no packages, nothing downloaded).
   Snappy, LZ4 (raw and Hadoop framing), Zstandard (RFC 8878) and gzip (the browser's own DecompressionStream). */
(function (root) {
  'use strict';
  const Z = {};

  /* ---- growable output ---- */
  function Out(n) { this.b = new Uint8Array(Math.max(64, n || 0)); this.n = 0; }
  Out.prototype.room = function (k) { if (this.n + k <= this.b.length) return; let m = this.b.length * 2; while (m < this.n + k) m *= 2; const nb = new Uint8Array(m); nb.set(this.b.subarray(0, this.n)); this.b = nb; };
  Out.prototype.push = function (v) { this.room(1); this.b[this.n++] = v; };
  Out.prototype.put = function (src, s, e) { this.room(e - s); this.b.set(src.subarray(s, e), this.n); this.n += e - s; };
  Out.prototype.copy = function (off, len) {     // a match: may overlap itself
    if (off <= 0 || off > this.n) throw new Error('corrupt data: a back-reference points before the start');
    this.room(len); const b = this.b; let p = this.n - off;
    if (off >= len) { b.copyWithin(this.n, p, p + len); this.n += len; return; }
    for (let i = 0; i < len; i++) b[this.n++] = b[p++];
  };
  Out.prototype.done = function () { return this.b.subarray(0, this.n); };

  /* ---- Snappy ---- */
  Z.snappy = function (src) {
    let p = 0, len = 0, sh = 0, c;
    do { c = src[p++]; len += (c & 0x7f) * Math.pow(2, sh); sh += 7; } while (c & 0x80);
    const out = new Out(len);
    while (p < src.length) {
      const tag = src[p++], t = tag & 3;
      if (t === 0) {
        let l = tag >>> 2;
        if (l >= 60) { const k = l - 59; l = 0; for (let i = 0; i < k; i++) l |= src[p++] << (8 * i); l >>>= 0; }
        l += 1; out.put(src, p, p + l); p += l;
      } else if (t === 1) { const l = ((tag >>> 2) & 7) + 4, off = ((tag >>> 5) << 8) | src[p++]; out.copy(off, l); }
      else if (t === 2) { const l = (tag >>> 2) + 1, off = src[p] | (src[p + 1] << 8); p += 2; out.copy(off, l); }
      else { const l = (tag >>> 2) + 1, off = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0; p += 4; out.copy(off, l); }
    }
    if (out.n !== len) throw new Error('corrupt Snappy data');
    return out.done();
  };

  /* ---- LZ4 block ---- */
  function lz4Block(src, s, e, out) {
    let p = s;
    while (p < e) {
      const tok = src[p++]; let l = tok >>> 4;
      if (l === 15) { let b; do { b = src[p++]; l += b; } while (b === 255); }
      out.put(src, p, p + l); p += l;
      if (p >= e) break;
      const off = src[p] | (src[p + 1] << 8); p += 2;
      let m = tok & 15; if (m === 15) { let b; do { b = src[p++]; m += b; } while (b === 255); }
      out.copy(off, m + 4);
    }
  }
  Z.lz4raw = (src, n) => { const o = new Out(n); lz4Block(src, 0, src.length, o); return o.done(); };
  /* parquet's old LZ4 codec: Hadoop frames (4-byte big-endian sizes) around blocks; some writers used plain blocks */
  Z.lz4 = function (src, n) {
    try {
      const o = new Out(n); let p = 0;
      while (p + 8 <= src.length) {
        const total = ((src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3]) >>> 0; p += 4;
        let got = 0;
        while (got < total) { const cl = ((src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3]) >>> 0; p += 4; if (cl > src.length - p) throw 0; const before = o.n; lz4Block(src, p, p + cl, o); p += cl; got += o.n - before; }
      }
      if (p !== src.length || (n && o.n !== n)) throw 0;
      return o.done();
    } catch (e) { return Z.lz4raw(src, n); }
  };

  /* ---- gzip (async, the browser's own) ---- */
  Z.gzip = async function (src) {
    if (typeof DecompressionStream === 'undefined') throw new Error('this browser can’t unzip gzip data (needs Chrome 80+, Edge 80+, Firefox 113+ or Safari 16.4+)');
    const ds = new DecompressionStream('gzip'), w = ds.writable.getWriter(); w.write(src); w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  };

  /* ================= Zstandard ================= */
  const hb = v => 31 - Math.clz32(v);   // highest set bit
  /* bits read little-endian from offset (may be negative: zeros below the start) */
  function bitsAt(src, off, n) {
    if (n === 0) return 0;
    if (off < 0) { if (off + n <= 0) return 0; return bitsAt(src, 0, n + off) * Math.pow(2, -off); }
    const i = off >> 3, sh = off & 7;
    const v = (src[i] || 0) + (src[i + 1] || 0) * 256 + (src[i + 2] || 0) * 65536 + (src[i + 3] || 0) * 16777216 + (src[i + 4] || 0) * 4294967296;
    return Math.floor(v / (1 << sh)) % Math.pow(2, n);
  }
  /* backward stream: read from the end towards the start, most significant bits first */
  function Back(src, s, e) {
    const last = src[e - 1]; if (!last) throw new Error('corrupt Zstandard data (no end mark)');
    this.src = src; this.s = s; this.pos = (e - 1 - s) * 8 + hb(last);
  }
  // bits below the stream start must read as zeros, not as the bytes before it
  function bitsIn(src, s, off, n) { // off relative to s
    if (off >= 0) return bitsAt(src, s * 8 + off, n);
    if (off + n <= 0) return 0;
    return bitsAt(src, s * 8, n + off) * Math.pow(2, -off);
  }
  Back.prototype.read = function (n) { if (!n) return 0; this.pos -= n; return bitsIn(this.src, this.s, this.pos, n); };
  Back.prototype.peek = function (n) { return bitsIn(this.src, this.s, this.pos - n, n); };

  /* FSE table description (forward bits), returns { probs, al, bytes } */
  function readNCount(src, s, maxSym, maxAL) {
    let bit = 0; const get = n => bitsAt(src, s * 8 + bit, n);
    const al = get(4) + 5; bit += 4;
    if (al > maxAL) throw new Error('corrupt Zstandard data (table too large)');
    let remaining = (1 << al) + 1, threshold = 1 << al, nb = al + 1, sym = 0; const probs = [];
    while (remaining > 1 && sym <= maxSym) {
      const max = (2 * threshold - 1) - remaining;
      let v = get(nb);
      if ((v & (threshold - 1)) < max) { v &= threshold - 1; bit += nb - 1; }
      else { v &= 2 * threshold - 1; if (v >= threshold) v -= max; bit += nb; }
      const p = v - 1;
      remaining -= p < 0 ? -p : p;
      probs[sym++] = p;
      if (p === 0) {
        for (;;) { const r = get(2); bit += 2; for (let i = 0; i < r; i++) probs[sym++] = 0; if (r !== 3) break; }
      }
      while (remaining < threshold) { nb--; threshold >>= 1; }
    }
    if (remaining !== 1) throw new Error('corrupt Zstandard data (bad table)');
    return { probs, al, bytes: (bit + 7) >> 3 };
  }
  function buildFse(probs, al) {
    const size = 1 << al, sym = new Uint16Array(size), nbits = new Uint8Array(size), base = new Uint32Array(size), next = [];
    let high = size - 1;
    probs.forEach((p, s) => { if (p === -1) { sym[high--] = s; next[s] = 1; } else next[s] = p; });
    const step = (size >> 1) + (size >> 3) + 3, mask = size - 1; let pos = 0;
    probs.forEach((p, s) => { for (let i = 0; i < p; i++) { sym[pos] = s; do { pos = (pos + step) & mask; } while (pos > high); } });
    if (pos !== 0) throw new Error('corrupt Zstandard data (table spread)');
    for (let i = 0; i < size; i++) { const s = sym[i], n = next[s]++; const b = al - hb(n); nbits[i] = b; base[i] = (n << b) - size; }
    return { sym, nbits, base, al };
  }
  const rleFse = s => ({ sym: Uint16Array.of(s), nbits: Uint8Array.of(0), base: Uint32Array.of(0), al: 0 });

  const LL_DEF = [4,3,2,2,2,2,2,2,2,2,2,2,2,1,1,1,2,2,2,2,2,2,2,2,2,3,2,1,1,1,1,1,-1,-1,-1,-1];
  const ML_DEF = [1,4,3,2,2,2,2,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,-1,-1,-1,-1,-1,-1,-1];
  const OF_DEF = [1,1,1,1,1,1,2,2,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,-1,-1,-1,-1,-1];
  const LL_BASE = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,18,20,22,24,28,32,40,48,64,128,256,512,1024,2048,4096,8192,16384,32768,65536];
  const LL_BITS = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,1,1,2,2,3,3,4,6,7,8,9,10,11,12,13,14,15,16];
  const ML_BASE = [3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,37,39,41,43,47,51,59,67,83,99,131,259,515,1027,2051,4099,8195,16387,32771,65539];
  const ML_BITS = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,1,1,1,2,2,3,3,4,4,5,7,8,9,10,11,12,13,14,15,16];
  let DEF = null;
  const defs = () => DEF || (DEF = { ll: buildFse(LL_DEF, 6), ml: buildFse(ML_DEF, 6), of: buildFse(OF_DEF, 5) });

  /* Huffman table from the tree description at s; returns { table:{sym,nb,maxBits}, bytes } */
  function readHuf(src, s) {
    const h = src[s]; let w = [], used;
    if (h >= 128) {
      const n = h - 127; used = 1 + ((n + 1) >> 1);
      for (let i = 0; i < n; i++) { const b = src[s + 1 + (i >> 1)]; w.push(i & 1 ? b & 15 : b >> 4); }
    } else {
      used = 1 + h;
      const nc = readNCount(src, s + 1, 255, 6), t = buildFse(nc.probs, nc.al);
      const bs = new Back(src, s + 1 + nc.bytes, s + 1 + h);
      let s1 = bs.read(t.al), s2 = bs.read(t.al);
      const step = st => { const sy = t.sym[st]; return { sy, st: t.base[st] + bs.read(t.nbits[st]) }; };
      for (;;) {
        let r = step(s1); w.push(r.sy); s1 = r.st; if (bs.pos < 0) { w.push(t.sym[s2]); break; }
        r = step(s2); w.push(r.sy); s2 = r.st; if (bs.pos < 0) { w.push(t.sym[s1]); break; }
        if (w.length > 255) throw new Error('corrupt Zstandard data (Huffman weights)');
      }
    }
    let sum = 0; w.forEach(x => { if (x) sum += 1 << (x - 1); });
    if (!sum) throw new Error('corrupt Zstandard data (Huffman weights)');
    const maxBits = hb(sum) + 1, left = (1 << maxBits) - sum;
    if (left & (left - 1)) throw new Error('corrupt Zstandard data (Huffman weights)');
    w.push(hb(left) + 1);
    const size = 1 << maxBits, sym = new Uint8Array(size), nb = new Uint8Array(size);
    const rank = new Array(maxBits + 2).fill(0); w.forEach(x => { if (x) rank[x]++; });
    const start = []; let next = 0; for (let x = 1; x <= maxBits; x++) { start[x] = next; next += rank[x] << (x - 1); }
    w.forEach((x, symb) => { if (!x) return; const len = (1 << x) >> 1, bits = maxBits + 1 - x; for (let i = 0; i < len; i++) { sym[start[x] + i] = symb; nb[start[x] + i] = bits; } start[x] += len; });
    return { table: { sym, nb, maxBits }, bytes: used };
  }
  function hufStream(src, s, e, t, out, o, n) {
    const bs = new Back(src, s, e);
    for (let i = 0; i < n; i++) { const v = bs.peek(t.maxBits); out[o + i] = t.sym[v]; bs.pos -= t.nb[v]; }
    if (bs.pos !== 0) throw new Error('corrupt Zstandard data (literals)');
  }

  function decodeLiterals(src, p, st) {
    const b0 = src[p], type = b0 & 3, sf = (b0 >> 2) & 3;
    if (type < 2) {
      let n, h;
      if (sf === 0 || sf === 2) { n = b0 >> 3; h = 1; } else if (sf === 1) { n = (b0 >> 4) + (src[p + 1] << 4); h = 2; } else { n = (b0 >> 4) + (src[p + 1] << 4) + (src[p + 2] << 12); h = 3; }
      if (type === 0) return { lit: src.subarray(p + h, p + h + n), next: p + h + n };
      return { lit: new Uint8Array(n).fill(src[p + h]), next: p + h + 1 };
    }
    let n, c, h, four = sf !== 0;
    if (sf < 2) { n = (b0 >> 4) | ((src[p + 1] & 63) << 4); c = (src[p + 1] >> 6) | (src[p + 2] << 2); h = 3; }
    else if (sf === 2) { n = (b0 >> 4) | (src[p + 1] << 4) | ((src[p + 2] & 3) << 12); c = (src[p + 2] >> 2) | (src[p + 3] << 6); h = 4; }
    else { n = (b0 >> 4) | (src[p + 1] << 4) | ((src[p + 2] & 63) << 12); c = (src[p + 2] >> 6) | (src[p + 3] << 2) | (src[p + 4] << 10); h = 5; }
    let q = p + h; const end = q + c;
    if (type === 2) { const r = readHuf(src, q); st.huf = r.table; q += r.bytes; }
    else if (!st.huf) throw new Error('corrupt Zstandard data (no Huffman table)');
    const lit = new Uint8Array(n);
    if (!four) hufStream(src, q, end, st.huf, lit, 0, n);
    else {
      const s1 = src[q] | (src[q + 1] << 8), s2 = src[q + 2] | (src[q + 3] << 8), s3 = src[q + 4] | (src[q + 5] << 8); q += 6;
      const per = (n + 3) >> 2, a = q, b = a + s1, cc = b + s2, d = cc + s3;
      hufStream(src, a, b, st.huf, lit, 0, per); hufStream(src, b, cc, st.huf, lit, per, per);
      hufStream(src, cc, d, st.huf, lit, 2 * per, per); hufStream(src, d, end, st.huf, lit, 3 * per, n - 3 * per);
    }
    return { lit, next: end };
  }

  function seqTable(src, p, mode, def, maxSym, maxAL, prev) {
    if (mode === 0) return { t: def, p };
    if (mode === 1) return { t: rleFse(src[p]), p: p + 1 };
    if (mode === 2) { const nc = readNCount(src, p, maxSym, maxAL); return { t: buildFse(nc.probs, nc.al), p: p + nc.bytes }; }
    if (!prev) throw new Error('corrupt Zstandard data (no table to repeat)');
    return { t: prev, p };
  }

  function block(src, p, e, out, st) {
    const L = decodeLiterals(src, p, st); p = L.next; const lit = L.lit;
    let nseq = src[p++];
    if (nseq >= 128) { if (nseq < 255) nseq = ((nseq - 128) << 8) + src[p++]; else { nseq = src[p] + (src[p + 1] << 8) + 0x7F00; p += 2; } }
    if (!nseq) { out.put(lit, 0, lit.length); return; }
    const modes = src[p++], D = defs();
    let r = seqTable(src, p, modes >> 6, D.ll, 35, 9, st.ll); st.ll = r.t; p = r.p;
    r = seqTable(src, p, (modes >> 4) & 3, D.of, 31, 8, st.of); st.of = r.t; p = r.p;
    r = seqTable(src, p, (modes >> 2) & 3, D.ml, 52, 9, st.ml); st.ml = r.t; p = r.p;
    const LL = st.ll, OF = st.of, ML = st.ml, bs = new Back(src, p, e), rep = st.rep;
    let sl = bs.read(LL.al), so = bs.read(OF.al), sm = bs.read(ML.al), lp = 0;
    for (let i = 0; i < nseq; i++) {
      const oc = OF.sym[so], lc = LL.sym[sl], mc = ML.sym[sm];
      let ov = Math.pow(2, oc) + bs.read(oc);
      const ml = ML_BASE[mc] + bs.read(ML_BITS[mc]), ll = LL_BASE[lc] + bs.read(LL_BITS[lc]);
      let off;
      if (ov > 3) { off = ov - 3; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; }
      else {
        let idx = ov - 1; if (ll === 0) idx++;
        if (idx === 0) off = rep[0];
        else {
          off = idx === 3 ? rep[0] - 1 : rep[idx];
          if (idx !== 1) rep[2] = rep[1];
          rep[1] = rep[0]; rep[0] = off;
        }
      }
      if (lp + ll > lit.length) throw new Error('corrupt Zstandard data (literal length)');
      out.put(lit, lp, lp + ll); lp += ll; out.copy(off, ml);
      if (i < nseq - 1) {
        sl = LL.base[sl] + bs.read(LL.nbits[sl]);
        sm = ML.base[sm] + bs.read(ML.nbits[sm]);
        so = OF.base[so] + bs.read(OF.nbits[so]);
      }
    }
    out.put(lit, lp, lit.length);
  }

  Z.zstd = function (src, n) {
    const out = new Out(n || src.length * 4); let p = 0;
    while (p < src.length) {
      const magic = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0; p += 4;
      if ((magic & 0xFFFFFFF0) >>> 0 === 0x184D2A50) { const sz = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0; p += 4 + sz; continue; }
      if (magic !== 0xFD2FB528) throw new Error('not Zstandard data');
      const d = src[p++], fcsFlag = d >> 6, single = (d >> 5) & 1, check = (d >> 2) & 1, did = d & 3;
      if (!single) p++;
      p += [0, 1, 2, 4][did];
      p += [single ? 1 : 0, 2, 4, 8][fcsFlag];
      const st = { rep: [1, 4, 8], huf: null, ll: null, of: null, ml: null };
      for (;;) {
        const h = src[p] | (src[p + 1] << 8) | (src[p + 2] << 16); p += 3;
        const last = h & 1, type = (h >> 1) & 3, size = h >>> 3;
        if (type === 0) { out.put(src, p, p + size); p += size; }
        else if (type === 1) { out.room(size); for (let i = 0; i < size; i++) out.b[out.n++] = src[p]; p += 1; }
        else if (type === 2) { block(src, p, p + size, out, st); p += size; }
        else throw new Error('corrupt Zstandard data (block type)');
        if (last) break;
      }
      if (check) p += 4;
    }
    return out.done();
  };

  /* codec numbers as parquet writes them */
  Z.CODECS = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'LZO', 'BROTLI', 'LZ4', 'ZSTD', 'LZ4_RAW'];
  Z.unzip = async function (codec, src, n) {
    switch (codec) {
      case 0: return src;
      case 1: return Z.snappy(src);
      case 2: return Z.gzip(src);
      case 5: return Z.lz4(src, n);
      case 6: return Z.zstd(src, n);
      case 7: return Z.lz4raw(src, n);
      default: throw new Error('this file is compressed with ' + (Z.CODECS[codec] || 'codec ' + codec) + ', which the page can’t read yet. Snappy, gzip, Zstandard and LZ4 work.');
    }
  };

  root.DFR_ZIP = Z;
  if (typeof module !== 'undefined') module.exports = Z;
})(typeof window !== 'undefined' ? window : globalThis);
