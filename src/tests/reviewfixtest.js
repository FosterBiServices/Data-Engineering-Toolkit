// The three wrong-data issues from the junior-engineer review (Dec 2026), checked without a browser:
// 1. the bronze notebook keeps every file of a batch (ADF runs it once per file with the same batch_id)
// 2. a date in the file name can be cut from the object name: preview (JS) and pipeline (ADF expression, adfeval.py) agree
// 3. silver quarantines text that doesn't convert to its type, instead of turning it into null
// Python: PYTHON=... (default python3) for ast.parse and adfeval.py.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const A = require('../parts/adf_core.js'); require('../parts/adf_med.js'); const AEX = require('../parts/adf_ex.js');
const P = require('../parts/py_core.js'), PEX = require('../parts/py_ex.js');
const PY = process.env.PYTHON || 'python3';
let bad = 0; const ok = (cond, label, extra) => { if (!cond) bad++; console.log((cond ? 'ok   ' : 'FAIL ') + label + (extra !== undefined ? ' ' + JSON.stringify(extra) : '')); };
const parses = code => { const f = path.join(os.tmpdir(), 'rf_' + Date.now() + Math.random() + '.py'); fs.writeFileSync(f, code); const r = cp.spawnSync(PY, ['-I', '-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', f], { encoding: 'utf8' }); fs.unlinkSync(f); return r.status === 0 || console.log(r.stderr); };

/* ---- 1. bronze ---- */
{
  const c = PEX(P); c.layer = 'bronze'; c.bronze.format = 'csv';
  const code = P.build(c).code;
  ok(/replaceWhere", f"_batch_id = \{sql_text\(batch_id\)\} AND _source_file IN \(\{file_list\}\)"/.test(code), 'bronze replaces only this batch AND the files it read');
  ok(!/replaceWhere", f"_batch_id = '\{batch_id\}'"\)/.test(code), 'bronze no longer replaces the whole batch');
  ok(/if not files:/.test(code) && /"files": len\(files\)/.test(code), 'bronze: an empty read writes nothing; the exit says how many files');
  ok(parses(code), 'bronze parses as Python');
  /* the quoting helper, run in Python */
  const q = cp.spawnSync(PY, ['-I', '-c', (code.match(/^sql_text = .*$/m) || [''])[0] + '\nprint(sql_text("abfss://raw@x.dfs.core.windows.net/it\'s\\\\a.csv"))'], { encoding: 'utf8' });
  ok(q.stdout.trim() === String.raw`'abfss://raw@x.dfs.core.windows.net/it\'s\\a.csv'`, 'bronze quotes a path for Spark SQL', q.stdout.trim());
  /* with logging that catches failures, the file list sits inside try and the exit stays outside */
  const log = { on: true, load: 'run', line: '/Shared/utilities/nb_logging', call: P.LOG_EXAMPLE, start: true, ok: true, fail: true, params: [] };
  const lc = P.build(c, null, log).code, t = lc.indexOf('try:'), e = lc.lastIndexOf('dbutils.notebook.exit(');
  ok(t > 0 && lc.indexOf('files = [r[0]') > t && e > lc.indexOf('except'), 'bronze with failure logging: the write is inside try, the exit outside');
  ok(parses(lc), 'bronze with logging parses as Python');
}

/* ---- 2. object name without the date ---- */
{
  const evalPy = (pl, file) => JSON.parse(cp.execFileSync(PY, ['-I', '-c', `
import sys, json; sys.path.insert(0, ${JSON.stringify(__dirname)}); import adfeval as e
P = json.loads(sys.argv[1])['properties']; acts = {}
def walk(l):
    for a in l:
        acts[a['name']] = a; tp = a.get('typeProperties', {})
        for k in ('activities', 'ifTrueActivities', 'ifFalseActivities'): walk(tp.get(k, []))
walk(P['activities'])
c = e.Ctx(item={'name': sys.argv[2]}, vars={k: v.get('defaultValue', '') for k, v in P.get('variables', {}).items()})
out = {'object': e.value(acts['sv_file_object_name']['typeProperties']['value'], c)}
cp = acts['cp_file_to_bronze']['outputs'][0]['parameters']
out['bronze'] = e.value(cp['folder_path'], c) + '/' + e.value(cp['file_name'], c)
print(json.dumps(out))`, JSON.stringify(pl), file], { encoding: 'utf8' }));
  const cases = [
    ['', 9, 'sales_20261204.csv', 'sales_20261204'],
    ['last', 9, 'sales_20261204.csv', 'sales'],
    ['last', 9, 'sales-2026-12-04.csv', 'sales_2026_12'],
    ['first', 9, 'sales-2026-12-04.csv', 'sales'],
    ['first', 9, 'customers.csv', 'customers'],
    ['last', 9, 'customers.csv', 'customers'],
    ['chars', 9, 'sales_20261204.csv', 'sales'],
    ['chars', 8, 'sales20261204.csv', 'sales'],
    ['chars', 20, 'sales.csv', 'sales'],
  ];
  cases.forEach(([cut, n, file, want]) => {
    const c = AEX(A.blank); c.med.obj.cut = cut; c.med.obj.cutN = n; c.med.example = file;
    const js = A.objFromFile(c.med, (c.src.ends || '').trim(), file);
    const pv = A.medPreview(c).find(r => r[0] === 'Object name')[1];
    const o = A.build(c, null, null, '2026-12-04'), ev = evalPy(o.pipeline, file);
    ok(js === want && pv === want && ev.object === want && ev.bronze === 'sales/bronze/' + want + '/' + want + '.parquet', 'object name, ' + (cut || 'whole') + (cut === 'chars' ? ' ' + n : '') + ': ' + file + ' -> ' + want, { js, preview: pv, adf: ev });
    const ck = A.check(o.pipeline, null, { off: o.names.noHandler ? ['Failure path'] : [] }).filter(x => x.sev === 'high' || x.sev === 'medium');
    if (ck.length) ok(false, '  checker findings', ck.map(x => x.msg.slice(0, 80)));
  });
  const warn = (cut, file) => { const c = AEX(A.blank); c.med.obj.cut = cut; c.med.example = file; return A.problems(c, A.defaultStandards()).some(p => p.sev === 'warn' && /still ends in the date/.test(p.msg)); };
  ok(warn('', 'sales_20261204.csv') && warn('', 'sales-2026-12-04.csv') && warn('first', 'sales_eu_20261204.csv') === false && !warn('last', 'sales_20261204.csv') && !warn('', 'orders-2026.csv') && !warn('', 'customers.csv'), 'a date left in the object name is a warning, only then');
  const steps = (() => { const c = AEX(A.blank); return A.build(c, null, null, '2026-12-04').steps; })();
  ok(/two files for the same object/.test(steps), 'the test plan runs two files at once');
}

/* ---- 3. silver typing ---- */
{
  const c = PEX(P); c.layer = 'silver'; const code = P.build(c).code;
  ok(!/F\.to_date\(F\.col\(/.test(code) && !/\.cast\("(bigint|int|double|timestamp|boolean|decimal)/i.test(code), 'silver: no plain to_date or cast that turns bad text into null');
  ok(/"_raw_order_date"/.test(code) && /"order_date_not_a_date":/.test(code) && /"amount_not_a_number":/.test(code), 'silver: raw text kept, a not-converted rule per typed column');
  ok(!/is_deleted_not/.test(code), 'silver: the deleted flag has no conversion rule (empty or odd is not deleted)');
  ok(parses(code), 'silver parses as Python');
  /* the number cleanup, done the way Spark's regexp_replace does it (Java regex, $1) */
  const t = (code.match(/t = f"(regexp_replace\(.*)"$/m) || [])[1] || '';
  const rx = [...t.matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1]);
  const clean = v => v.replace(new RegExp(rx[0], 'g'), rx[1]).replace(new RegExp(rx[2]), rx[3]);
  const got = ['$13.50', '1,200', '15%', '(12.50)', '€ 9,5', 'abc'].map(clean);
  ok(JSON.stringify(got) === JSON.stringify(['13.50', '1200', '15', '-12.50', '95', 'abc']), 'silver: number text cleaned before try_cast', got);
  ok(/DATE_FORMATS = \["M\/d\/yyyy"/.test(code) && /try_cast\(\{raw\} AS TIMESTAMP\)/.test(code), 'silver: dates tried as ISO, then each listed format');
  /* every typed column, every type */
  const all = PEX(P); all.layer = 'silver'; all.silver.cols.forEach((x, i) => { x.type = ['int', 'bigint', 'decimal(18,2)', 'double', 'boolean', 'date', 'timestamp', 'string'][i % 8]; });
  ok(parses(P.build(all).code), 'silver with every type parses');
}
console.log(bad ? 'FAILED ' + bad : 'all passed');
process.exit(bad ? 1 : 0);
