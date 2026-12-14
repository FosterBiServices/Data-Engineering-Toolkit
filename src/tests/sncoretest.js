/* Python Snippets: builds every task in pandas and PySpark, RUNS the code on small generic tables (pandas, and local
   Spark when pyspark and Java are installed) and checks the results. Also: problems, the Copilot prompt and reply check.
   Node + Python with pandas; pyspark optional. */
const N = require('../parts/sn_core.js');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snip-'));
let fails = 0; const ok = (l, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + l + (c || x === undefined ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x)))); if (!c) fails++; };

const ORDERS = 'order_id,customer_id,order_date,amount,status,region\n1,101,2026-01-05,"1,250.50",Shipped,East\n2,102,1/7/2026,80,Open,West\n3,999,2026-01-09,$13,Open,East\n4,,2026-01-10,N/A,Open,\n5,101,bad date,20.5,Shipped,East\n6,103,"Jan 12, 2026",(5.00),Cancelled,West\n';
const CUSTOMERS = 'customer_id,name,tier,region\n101,Acme,Gold,North\n" 102",Birch,Silver,South\n103,Cedar,Gold,North\n104,Delta,Bronze,South\n';
fs.writeFileSync(path.join(dir, 'orders.csv'), ORDERS);
fs.writeFileSync(path.join(dir, 'customers.csv'), CUSTOMERS);
fs.writeFileSync(path.join(dir, 'customers_dup.csv'), CUSTOMERS + '101,Acme Two,Gold,North\n');
fs.writeFileSync(path.join(dir, 'regions.csv'), 'region,manager\n"east ",Dana\nWest,Lee\n');

const base = (task, f) => { const c = N.blank(); c.task = task; c.a = { name: 'orders', head: ORDERS.split('\n').slice(0, 4).join('\n') }; c.b = { name: 'customers', head: CUSTOMERS.split('\n')[0] }; f && f(c); return c; };
const cases = { pandas: [], pyspark: [] }, expect = {};
const add = (name, cfg, check, want, libs) => {
  const errs = N.problems(cfg).filter(p => p.sev === 'err');
  ok(name + ': no setup problems', !errs.length, errs);
  (libs || ['pandas', 'pyspark']).forEach(lib => { cases[lib].push({ name, code: N.build(cfg, lib).code, check: check[lib] || check }); expect[lib + ':' + name] = typeof want === 'object' && want && (want.pandas !== undefined || want.pyspark !== undefined) ? want[lib] : want; });
};
// helpers for checks, as Python expressions on either library
const rows = { pandas: x => 'len(' + x + ')', pyspark: x => x + '.count()' };
const colvals = { pandas: (x, c, by) => '[None if pd.isna(v) else str(v) for v in ' + x + '.sort_values(' + JSON.stringify(by) + ', key=lambda s: s.astype(str))[' + JSON.stringify(c) + ']]', pyspark: (x, c, by) => '[None if r[0] is None else str(r[0]) for r in ' + x + '.orderBy(F.col(' + JSON.stringify(by) + ').cast("string")).select(' + JSON.stringify(c) + ').collect()]' };
const both = f => ({ pandas: f('pandas'), pyspark: f('pyspark') });

// merge
add('merge left, loose keys', base('merge', c => { c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.bring = ['name', 'region']; }),
  both(l => '[' + rows[l]('merged') + ', ' + colvals[l]('merged', 'name', 'order_id') + ', ' + colvals[l]('merged', 'region_customers', 'order_id') + ', ' + colvals[l]('merged', '_match', 'order_id') + ']'),
  [6, ['Acme', 'Birch', null, null, 'Acme', 'Cedar'], ['North', 'South', null, null, 'North', 'North'], ['both', 'both', 'only in orders', 'only in orders', 'both', 'both']]);
add('merge inner, no flag', base('merge', c => { c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.how = 'inner'; c.merge.flag = false; c.merge.bring = ['tier']; }),
  both(l => '[' + rows[l]('merged') + ', "_match" in merged.columns, ' + colvals[l]('merged', 'tier', 'order_id') + ']'), [4, false, ['Gold', 'Silver', 'Gold', 'Gold']]);
add('merge outer fills the key from the right', base('merge', c => { c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.how = 'outer'; c.merge.bring = ['name']; c.merge.out = 'everything'; }),
  both(l => '[' + rows[l]('everything') + ', ' + (l === 'pandas' ? 'everything.loc[everything["name"] == "Delta", "customer_id"].astype(str).tolist()' : '[str(r[0]).removesuffix(".0") for r in everything.filter(F.col("name") == "Delta").select("customer_id").collect()]') + ']'), [7, ['104']]);
add('merge stops on a repeated right key', base('merge', c => { c.b.name = 'customers_dup'; c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; }), 'None', 'ValueError');
add('merge keeps the first of a repeated key', base('merge', c => { c.b.name = 'customers_dup'; c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.dupes = 'first'; c.merge.bring = ['name']; }),
  both(l => '[' + rows[l]('merged') + ', "more than one row" in _printed]'), [6, true]);
add('merge many-to-many warns and repeats', base('merge', c => { c.b.name = 'customers_dup'; c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.dupes = 'allow'; c.merge.bring = ['name']; }),
  both(l => rows[l]('merged')), 8);
add('merge text keys: loose finds "east "', base('merge', c => { c.b = { name: 'regions', head: 'region,manager' }; c.merge.keys = [{ l: 'region', r: 'region' }]; }),
  both(l => colvals[l]('merged', 'manager', 'order_id')), ['Dana', 'Lee', 'Dana', null, 'Dana', 'Lee']);
add('merge text keys: strict misses "east "', base('merge', c => { c.b = { name: 'regions', head: 'region,manager' }; c.merge.keys = [{ l: 'region', r: 'region' }]; c.merge.loose = false; }),
  both(l => colvals[l]('merged', 'manager', 'order_id')), [null, 'Lee', null, null, null, 'Lee']);

// group
add('group by region: sum (text numbers), distinct, rows', base('group', c => { c.group.by = ['region']; c.group.measures = [{ col: 'amount', fn: 'sum', name: 'total' }, { col: 'customer_id', fn: 'nunique', name: '' }, { col: '', fn: 'size', name: '' }]; }),
  both(l => '[' + rows[l]('summary') + ', ' + colvals[l]('summary', 'total', 'region') + ', ' + colvals[l]('summary', 'distinct_customer_id', 'region') + ', ' + colvals[l]('summary', 'rows', 'region') + ', "aren\'t numbers" in _printed]'),
  { pandas: [3, ['1284.0', '75.0', '0.0'], ['2', '2', '0'], ['3', '2', '1'], false], pyspark: [3, [null, '1284.0', '75.0'], ['0', '2', '2'], ['1', '3', '2'], true] });   // pandas reads N/A as empty itself
add('group, empty groups left out, having, % and sort', base('group', c => { c.group.by = ['region']; c.group.keepEmpty = false; c.group.measures = [{ col: 'amount', fn: 'sum', name: 'total' }]; c.group.having = { name: 'total', op: '>', value: '50' }; c.group.pct = 'total'; c.group.sort = { name: 'total', desc: true }; }),
  both(l => l === 'pandas' ? '[summary["region"].tolist(), summary["total_pct"].tolist()]' : '[[r[0] for r in summary.select("region").collect()], [r[0] for r in summary.select("total_pct").collect()]]'), [['East', 'West'], [94.48, 5.52]]);
add('group whole table, average, median, latest', base('group', c => { c.group.measures = [{ col: 'amount', fn: 'mean', name: 'avg' }, { col: 'amount', fn: 'median', name: 'med' }, { col: 'status', fn: 'latest', name: 'last_status' }, { col: 'amount', fn: 'max', name: 'top' }]; c.group.order = 'order_id'; }),
  both(l => l === 'pandas' ? '[len(summary), round(float(summary["avg"][0]), 2), float(summary["med"][0]), summary["last_status"][0], float(summary["top"][0])]' : '[summary.count(), round(summary.first()["avg"], 2), summary.first()["med"], summary.first()["last_status"], summary.first()["top"]]'), [1, 271.8, 20.5, 'Cancelled', 1250.5]);

// referential integrity
add('ri report, empty key allowed, unused parents', base('ri', c => { c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.ri.unused = true; }),
  both(l => '[' + rows[l]('orders_orphans') + ', "1 orphan" in _printed, "1 with no key" in _printed, ' + (l === 'pandas' ? 'len(customers_unused)' : '"1 key(s) aren\'t used" in _printed and 1') + ']'), [1, true, true, 1]);
add('ri split, empty key is an orphan', base('ri', c => { c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.ri.missing = 'orphan'; c.ri.action = 'split'; }),
  both(l => '[' + rows[l]('orders_valid') + ', ' + rows[l]('orders_orphans') + ']'), [4, 2]);
add('ri stops', base('ri', c => { c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.ri.action = 'stop'; }), 'None', 'ValueError');
add('ri warns about a repeated parent key', base('ri', c => { c.b.name = 'customers_dup'; c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; }), both(() => '"more than one row" in _printed'), true);

// data types
const typeCfg = (f) => base('types', c => {
  c.types.cols = [{ name: 'order_id', type: 'whole', req: true, on: true }, { name: 'customer_id', type: 'text', req: false, on: true }, { name: 'order_date', type: 'date', req: false, on: true }, { name: 'amount', type: 'decimal', req: false, on: true }, { name: 'status', type: 'text', req: true, on: true }, { name: 'region', type: 'text', req: true, on: true }];
  f && f(c);
});
add('types report, converted', typeCfg(),
  both(l => l === 'pandas' ? '[int((orders_typed["order_date"].notna()).sum()), float(orders_typed["amount"].sum()), "2 of 6 row(s) have a problem" in _printed, str(orders_typed["order_id"].dtype)]' : '[orders_typed.filter(F.col("order_date").isNotNull()).count(), orders_typed.agg(F.sum("amount")).first()[0], "2 of 6 row(s) have a problem" in _printed, dict(orders_typed.dtypes)["order_id"]]'),
  { pandas: [5, 1359, true, 'Int64'], pyspark: [5, 1359, true, 'bigint'] });
add('types split rejects with reasons', typeCfg(c => { c.types.action = 'split'; }),
  both(l => l === 'pandas' ? '[len(orders_good), sorted(orders_rejects["_problems"].tolist())]' : '[orders_good.count(), sorted(r[0] for r in orders_rejects.select("_problems").collect())]'), { pandas: [4, ['order_date: not a date', 'region: empty']], pyspark: [4, ['amount: not a number; region: empty', 'order_date: not a date']] });
add('types stop', typeCfg(c => { c.types.action = 'stop'; }), 'None', 'ValueError');
add('types: a missing column and true/false', typeCfg(c => { c.a.head = ORDERS.split('\n')[0] + ',is_gift'; c.types.cols.push({ name: 'is_gift', type: 'bool', req: false, on: true }); c.types.cols[4].type = 'bool'; c.types.convert = false; }),
  both(() => '["is_gift" in _printed, "not true/false" in _printed or "status" in _printed]'), [true, true]);

// run everything
const results = {};
const runLib = lib => {
  if (!cases[lib].length) return;
  if (lib === 'pyspark') { try { execFileSync('python3', ['-c', 'import pyspark']); } catch (e) { console.log('skip PySpark: pyspark is not installed'); return; } }
  fs.writeFileSync(path.join(dir, 'cases_' + lib + '.json'), JSON.stringify(cases[lib].map(c => Object.assign({}, c, { code: (lib === 'pyspark' ? 'from pyspark.sql import functions as F\n' : 'import pandas as pd\n') + c.code }))));
  const outp = execFileSync('python3', [path.join(__dirname, 'sn_run.py'), path.join(dir, 'cases_' + lib + '.json'), lib], { encoding: 'utf8', maxBuffer: 50e6, stdio: ['ignore', 'pipe', 'pipe'] });
  JSON.parse(outp.split('@@RESULT@@')[1]).forEach(r => { results[lib + ':' + r.name] = r; });
};
runLib('pandas'); runLib('pyspark');
Object.keys(expect).forEach(k => {
  const r = results[k]; if (!r) return;
  const want = expect[k];
  if (want === 'ValueError') ok(k + ' raises', !r.ok && /^ValueError/.test(r.error), r.error || r.value);
  else ok(k, r.ok && JSON.stringify(r.value) === JSON.stringify(want), r.ok ? { got: r.value, want, printed: r.printed.slice(-300) } : r.error + '\n' + r.trace);
});

// the generated Python parses for every option combination (no data needed)
const combos = [];
['pandas', 'pyspark'].forEach(lib => ['left', 'inner', 'outer'].forEach(how => ['stop', 'first', 'allow'].forEach(d => combos.push(N.build(base('merge', c => { c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }, { l: 'region', r: 'region' }]; c.merge.how = how; c.merge.dupes = d; }), lib).code))));
['pandas', 'pyspark'].forEach(lib => ['report', 'stop', 'split'].forEach(a => { combos.push(N.build(base('ri', c => { c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.ri.action = a; c.ri.unused = true; }), lib).code); combos.push(N.build(typeCfg(c => { c.types.action = a; c.types.convert = a !== 'stop'; c.types.dayFirst = true; }), lib).code); }));
fs.writeFileSync(path.join(dir, 'combos.json'), JSON.stringify(combos));
const parsed = execFileSync('python3', ['-c', 'import json,ast,sys\nbad=[]\nfor i,c in enumerate(json.load(open(sys.argv[1]))):\n    try: ast.parse(c)\n    except SyntaxError as e: bad.append((i,str(e)))\nprint(json.dumps(bad))', path.join(dir, 'combos.json')], { encoding: 'utf8' });
ok('every option combination is valid Python (' + combos.length + ')', parsed.trim() === '[]', parsed);

// problems
const p = N.problems(base('group', c => { c.a.name = '2orders'; c.group.measures = [{ col: 'nope', fn: 'sum', name: '' }, { col: 'amount', fn: 'latest', name: 'sum_nope' }]; })).map(x => x.msg).join(' | ');
ok('problems: bad name, unknown column, duplicate result, latest needs an order', /letters, digits/.test(p) && /nope isn’t a column/.test(p) && /both called sum_nope/.test(p) && /Order rows by/.test(p), p);
ok('problems: merge needs a key', N.problems(base('merge')).some(x => /Choose the key/.test(x.msg)));
// type guesses from pasted rows
const tc = N.typeCols(base('types'));
ok('types guessed from the pasted rows', tc.map(c => c.type).join() === 'text,text,date,decimal,text,text'   /* order_id: an id stays text */, tc.map(c => c.type).join());

// every step has the same ids in both libraries (the page shows "the other way" per step)
['merge', 'group', 'ri', 'types'].forEach(t => { const c = base(t, c => { c.merge.keys = c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.group.measures = [{ col: 'amount', fn: 'sum', name: '' }]; c.group.order = 'order_id'; });
  ok('same steps in both libraries: ' + t, N.build(c, 'pandas').steps.map(s => s.id).join() === N.build(c, 'pyspark').steps.map(s => s.id).join()); });

// Copilot
const ch = base('merge', c => { c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.aiReq = 'also keep only Gold customers'; });
const pr = N.aiPrompt(ch);
ok('prompt: change has the sections and the code', /^TASK/.test(pr) && /CONTEXT/.test(pr) && /STARTING POINT/.test(pr) && /RULES/.test(pr) && /@@@ CODE @@@/.test(pr) && /only Gold customers/.test(pr) && /LEFT_KEYS/.test(pr));
ch.aiKind = 'explain'; ok('prompt: explain asks for an exercise without the answer', /@@@ EXERCISE @@@/.test(N.aiPrompt(ch)) && /without the answer/.test(N.aiPrompt(ch)));
const S = require('../parts/suite.js');
const rp = N.aiParse('```\n@@@ CODE @@@\nimport os\nmerged = orders.merge(customers)\nmerged = merged[merged["tier"] == "Gold"]\nmerged["bonus"] = merged["amount"] * 2\nx = merged["nope"]\n@@@ WHAT CHANGED @@@\nFiltered\n```', ch, S.parseBlocks, S.fields);
ok('reply: code taken, import os flagged, unknown column listed, made columns not', rp.code && rp.warn.some(w => /import os/.test(w)) && rp.unknown.join() === 'nope' && rp.changed === 'Filtered', rp);
ok('reply: template only is refused', !!N.aiParse('@@@ CODE @@@\n<the whole changed code>', ch, S.parseBlocks, S.fields).err);

console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
