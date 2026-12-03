"""Test files for the Data Notebook's reader: Parquet in every compression, encoding and type, and Delta tables
(plain, column mapping, checkpoint with deletion vectors). Generic sales data only. Needs pyarrow.
Usage: python fr_make.py <folder>"""
import pyarrow as pa, pyarrow.parquet as pq, datetime as dt, decimal, json, sys, os, random, struct, uuid, shutil
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
random.seed(1)
n = 3000
def maybe(v, i, k=7): return None if i % k == 0 else v
rows = {
 'id': pa.array([i for i in range(n)], pa.int64()),
 'i32': pa.array([maybe(i * 37 - 5000, i) for i in range(n)], pa.int32()),
 'u32': pa.array([maybe(4000000000 + i, i) for i in range(n)], pa.uint32()),
 'big': pa.array([maybe(2**60 + i, i, 5) for i in range(n)], pa.int64()),
 'f32': pa.array([maybe(i / 4.0, i) for i in range(n)], pa.float32()),
 'f64': pa.array([maybe(i * 1.5 - 7, i, 3) for i in range(n)], pa.float64()),
 'flag': pa.array([maybe(i % 2 == 0, i) for i in range(n)], pa.bool_()),
 'name': pa.array([maybe(random.choice(['North', 'South', 'Café', 'Zoë', '']) + str(i % 50), i) for i in range(n)], pa.string()),
 'dec': pa.array([maybe(decimal.Decimal(i * 7 - 1000) / 100, i) for i in range(n)], pa.decimal128(12, 2)),
 'dec38': pa.array([maybe(decimal.Decimal('12345678901234567890123.456') * (1 if i % 2 else -1), i) for i in range(n)], pa.decimal128(38, 3)),
 'd': pa.array([maybe(dt.date(2020, 1, 1) + dt.timedelta(days=i), i) for i in range(n)], pa.date32()),
 'tms': pa.array([maybe(dt.datetime(2024, 3, 1, 12, 0, 0) + dt.timedelta(milliseconds=i * 1234), i) for i in range(n)], pa.timestamp('ms')),
 'tus': pa.array([maybe(dt.datetime(2024, 3, 1) + dt.timedelta(microseconds=i * 1000001), i) for i in range(n)], pa.timestamp('us', tz='UTC')),
 'tns': pa.array([maybe(1700000000123456789 + i, i) for i in range(n)], pa.timestamp('ns')),
 'lst': pa.array([None if i % 11 == 0 else ([] if i % 13 == 0 else [i, None, i + 1]) for i in range(n)], pa.list_(pa.int32())),
 'mp': pa.array([None if i % 9 == 0 else [('a', i), ('b', None)] for i in range(n)], pa.map_(pa.string(), pa.int64())),
 'st': pa.array([None if i % 6 == 0 else {'x': i, 'y': maybe('s' + str(i), i, 4)} for i in range(n)], pa.struct([('x', pa.int32()), ('y', pa.string())])),
}
t = pa.table(rows)
# expected values as strings the page shows
def show(col, typ):
    vals = t.column(col).to_pylist()
    o = []
    for v in vals:
        if v is None: o.append(None); continue
        if pa.types.is_decimal(typ): o.append(str(v)); continue
        if pa.types.is_date(typ): o.append(v.isoformat()); continue
        if pa.types.is_timestamp(typ):
            if typ.unit == 'ns':
                o.append('ns'); continue
            s = v.strftime('%Y-%m-%d %H:%M:%S'); f = ('%06d' % v.microsecond).rstrip('0')
            o.append(s + ('.' + f if f else '')); continue
        if pa.types.is_floating(typ): o.append(float(v)); continue
        if isinstance(v, bool): o.append(v); continue
        if isinstance(v, int): o.append(v if abs(v) < 2**53 else str(v)); continue
        if pa.types.is_list(typ): o.append(json.dumps(v, separators=(',', ':'))); continue
        if pa.types.is_map(typ): o.append(json.dumps(dict(v), separators=(',', ':'))); continue
        o.append(v)
    return o
exp = {c: show(c, t.schema.field(c).type) for c in t.column_names if c != 'st'}
exp['st.x'] = [None if r is None else r['x'] for r in t.column('st').to_pylist()]
exp['st.y'] = [None if r is None else r['y'] for r in t.column('st').to_pylist()]
json.dump(exp, open(os.path.join(out, 'expected.json'), 'w'))
cases = []
for comp in ['none', 'snappy', 'gzip', 'zstd', 'lz4', 'brotli']:
    for ver in ['1.0', '2.0']:
        f = os.path.join(out, f'{comp}_v{ver}.parquet'); cases.append(f)
        pq.write_table(t, f, compression=comp, data_page_version=ver, row_group_size=1000, data_page_size=8000)
f = os.path.join(out, 'nodict.parquet'); pq.write_table(t, f, use_dictionary=False, compression='snappy', row_group_size=1700)
f = os.path.join(out, 'delta_enc.parquet')
pq.write_table(t.select(['id', 'i32', 'big', 'name', 'f64', 'f32']), f, use_dictionary=False, compression='zstd',
  column_encoding={'id': 'DELTA_BINARY_PACKED', 'i32': 'DELTA_BINARY_PACKED', 'big': 'DELTA_BINARY_PACKED', 'name': 'DELTA_BYTE_ARRAY', 'f64': 'BYTE_STREAM_SPLIT', 'f32': 'BYTE_STREAM_SPLIT'}, data_page_version='2.0')
f = os.path.join(out, 'dlba.parquet')
pq.write_table(t.select(['name']), f, use_dictionary=False, column_encoding={'name': 'DELTA_LENGTH_BYTE_ARRAY'})
f = os.path.join(out, 'int96.parquet')
pq.write_table(t.select(['tus']), f, use_deprecated_int96_timestamps=True)
f = os.path.join(out, 'spark.parquet')
pq.write_table(t, f, flavor='spark', compression='snappy')

Z85 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#'
def z85(b):
    b = b + b'\0' * (-len(b) % 4); s = ''
    for i in range(0, len(b), 4):
        v = struct.unpack('>I', b[i:i+4])[0]; c = ''
        for _ in range(5): c = Z85[v % 85] + c; v //= 85
        s += c
    return s
def roaring(rows):
    rows = sorted(rows); out = struct.pack('<i', 1681511377) + struct.pack('<q', 1) + struct.pack('<I', 0)
    conts = {}
    for r in rows: conts.setdefault(r >> 16, []).append(r & 0xffff)
    keys = sorted(conts)
    bm = struct.pack('<I', 12346) + struct.pack('<I', len(keys))
    for k in keys: bm += struct.pack('<HH', k, len(conts[k]) - 1)
    off = 8 + 4 * len(keys) * 2
    for k in keys: bm += struct.pack('<I', off); off += 2 * len(conts[k])
    for k in keys: bm += b''.join(struct.pack('<H', v) for v in conts[k])
    return out + bm
def schema_json(mapping):
    def f(name, typ, i):
        m = {'delta.columnMapping.id': i, 'delta.columnMapping.physicalName': 'col-' + name} if mapping else {}
        return {'name': name, 'type': typ, 'nullable': True, 'metadata': m}
    return json.dumps({'type': 'struct', 'fields': [f('order_id', 'long', 1), f('customer', 'string', 2), f('amount', 'decimal(10,2)', 3), f('order_date', 'date', 4), f('region', 'string', 5)]})
import decimal, datetime as dt
def data(start, n, mapping):
    p = (lambda c: 'col-' + c) if mapping else (lambda c: c)
    return pa.table({p('order_id'): pa.array(range(start, start + n), pa.int64()),
                     p('customer'): pa.array(['Cust ' + str(i % 17) for i in range(start, start + n)]),
                     p('amount'): pa.array([decimal.Decimal(i) / 4 for i in range(start, start + n)], pa.decimal128(10, 2)),
                     p('order_date'): pa.array([dt.date(2026, 1, 1) + dt.timedelta(days=i % 60) for i in range(start, start + n)])})
def make(name, mapping, checkpoint):
    d = os.path.join(root, name); shutil.rmtree(d, ignore_errors=True); os.makedirs(os.path.join(d, '_delta_log'))
    files = []
    def write(start, n, region):
        rel = 'region=' + region.replace(' ', '%20') + '/part-' + str(start) + '.snappy.parquet'
        full = os.path.join(d, 'region=' + region, 'part-' + str(start) + '.snappy.parquet'); os.makedirs(os.path.dirname(full), exist_ok=True)
        pq.write_table(data(start, n, mapping), full); return {'path': rel, 'partitionValues': {'region': region}, 'size': os.path.getsize(full), 'modificationTime': 0, 'dataChange': True}
    def log(v, actions):
        with open(os.path.join(d, '_delta_log', '%020d.json' % v), 'w') as fh:
            for a in actions: fh.write(json.dumps(a) + '\n')
    conf = {'delta.columnMapping.mode': 'name'} if mapping else {}
    proto = {'minReaderVersion': 3, 'minWriterVersion': 7, 'readerFeatures': ['deletionVectors'] + (['columnMapping'] if mapping else []), 'writerFeatures': ['deletionVectors']}
    meta = {'id': str(uuid.uuid4()), 'format': {'provider': 'parquet', 'options': {}}, 'schemaString': schema_json(mapping), 'partitionColumns': ['region'], 'configuration': conf, 'createdTime': 0}
    a0, a1 = write(0, 100, 'North'), write(100, 50, 'South West')
    log(0, [{'commitInfo': {'timestamp': 1764000000000, 'operation': 'CREATE TABLE AS SELECT', 'operationMetrics': {'numOutputRows': '150'}}}, {'protocol': proto}, {'metaData': meta}, {'add': a0}, {'add': a1}])
    a2 = write(150, 30, 'North')
    log(1, [{'commitInfo': {'timestamp': 1764100000000, 'operation': 'WRITE', 'operationParameters': {'mode': 'Append'}}}, {'add': a2}])
    # v2: replace a1 (South West) with a rewritten file: remove + add
    a3 = write(1000, 40, 'South West')
    log(2, [{'commitInfo': {'timestamp': 1764200000000, 'operation': 'MERGE'}}, {'remove': {'path': a1['path'], 'dataChange': True}}, {'add': a3}])
    # v3: delete rows with deletion vectors: inline on a0 (rows 0..4), file-based on a2 (rows 10, 11, 29)
    inline = roaring([0, 1, 2, 3, 4])
    u = uuid.uuid4(); dvdata = roaring([10, 11, 29])
    with open(os.path.join(d, 'deletion_vector_' + str(u) + '.bin'), 'wb') as fh:
        fh.write(b'\x01' + struct.pack('>i', len(dvdata)) + dvdata + b'\0\0\0\0')
    dv0 = {'storageType': 'i', 'pathOrInlineDv': z85(inline), 'sizeInBytes': len(inline), 'cardinality': 5}
    dv2 = {'storageType': 'u', 'pathOrInlineDv': z85(u.bytes), 'offset': 1, 'sizeInBytes': len(dvdata), 'cardinality': 3}
    log(3, [{'commitInfo': {'timestamp': 1764300000000, 'operation': 'DELETE', 'operationMetrics': {'numDeletedRows': '8'}}},
            {'remove': {'path': a0['path'], 'dataChange': True}}, {'add': dict(a0, deletionVector=dv0)},
            {'remove': {'path': a2['path'], 'dataChange': True}}, {'add': dict(a2, deletionVector=dv2)}])
    if checkpoint:
        # checkpoint at v3 holding the whole state, then drop logs 0..2 as Delta's cleanup would
        dvt = pa.struct([('storageType', pa.string()), ('pathOrInlineDv', pa.string()), ('offset', pa.int32()), ('sizeInBytes', pa.int32()), ('cardinality', pa.int64())])
        addt = pa.struct([('path', pa.string()), ('partitionValues', pa.map_(pa.string(), pa.string())), ('size', pa.int64()), ('dataChange', pa.bool_()), ('deletionVector', dvt)])
        remt = pa.struct([('path', pa.string()), ('dataChange', pa.bool_())])
        mt = pa.struct([('id', pa.string()), ('schemaString', pa.string()), ('partitionColumns', pa.list_(pa.string())), ('configuration', pa.map_(pa.string(), pa.string()))])
        pt = pa.struct([('minReaderVersion', pa.int32()), ('minWriterVersion', pa.int32()), ('readerFeatures', pa.list_(pa.string()))])
        def addrow(a, dv): return {'path': a['path'], 'partitionValues': list(a['partitionValues'].items()), 'size': a['size'], 'dataChange': False, 'deletionVector': dv}
        rows = [{'protocol': {'minReaderVersion': 3, 'minWriterVersion': 7, 'readerFeatures': proto['readerFeatures']}},
                {'metaData': {'id': meta['id'], 'schemaString': meta['schemaString'], 'partitionColumns': ['region'], 'configuration': list(conf.items())}},
                {'add': addrow(a0, dv0)}, {'add': addrow(a2, dv2)}, {'add': addrow(a3, None)}, {'remove': {'path': a1['path'], 'dataChange': True}}]
        cols = {'protocol': pt, 'metaData': mt, 'add': addt, 'remove': remt}
        t = pa.table({k: pa.array([r.get(k) for r in rows], typ) for k, typ in cols.items()})
        pq.write_table(t, os.path.join(d, '_delta_log', '%020d.checkpoint.parquet' % 3))
        with open(os.path.join(d, '_delta_log', '_last_checkpoint'), 'w') as fh: fh.write(json.dumps({'version': 3, 'size': 6}))
        for v in range(3): os.remove(os.path.join(d, '_delta_log', '%020d.json' % v))
        log(4, [{'commitInfo': {'timestamp': 1764400000000, 'operation': 'WRITE'}}, {'add': write(5000, 10, 'East')}])
root = os.path.join(out, 'delta'); os.makedirs(root, exist_ok=True)
make('orders_plain', False, False)
make('orders_mapped', True, False)
make('orders_ckpt', False, True)
print('ok')
