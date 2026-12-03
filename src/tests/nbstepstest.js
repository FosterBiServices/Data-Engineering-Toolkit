// Data Notebook, no browser: every step that changes the data (nb_steps.js), on small batches, and the fixes for findings.
const path = require('path');
const P = path.join(__dirname, '..', 'parts');
require(path.join(P, 'fr_core.js')); const N = require(path.join(P, 'nb_steps.js'));
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const J = JSON.stringify;
const C = (...names) => names.map(n => ({ name: n, kind: 'text' }));
const B = (rows) => ({ n: rows.length, cols: rows[0].map((_, j) => rows.map(r => r[j])), rowNos: rows.map((_, i) => i + 2) });
const run = (c, cols, rows, ctx) => { const r = N.make(c, cols, ctx); const o = r.apply(B(rows)); return { cols: r.cols.map(x => x.name), kinds: r.cols.map(x => x.kind), rows: Array.from({ length: o.n }, (_, i) => o.cols.map(x => x[i])), rowNos: o.rowNos, out: r.finish() }; };

/* numbers and dates as people write them */
[['$1,234.50', 1234.5], ['(12)', -12], ['15%', 0.15], ['12-', -12], ['1 234', 1234], ['abc', undefined], ['', null], ['-$5', -5], ['USD 10', 10], ['1e3', 1000], [7, 7]].forEach(([a, b]) => ok(N.toNumber(a, {}) === b, 'toNumber ' + J(a) + ' -> ' + N.toNumber(a, {})));
ok(N.toNumber('1.234,50', { dec: ',' }) === 1234.5 && N.toNumber('15%', { pct: 'number' }) === 15, 'decimal comma, percent as written');
[['2026-03-04', '2026-03-04'], ['03/04/2026', '2026-03-04'], ['13/04/2026', '2026-04-13'], ['4 Mar 2026', '2026-03-04'], ['Mon, March 2, 2026', '2026-03-02'], ['2026-03-04 14:05', '2026-03-04 14:05:00'], ['3/4/2026 2:05 PM', '2026-03-04 14:05:00'], ['31/06/2026', undefined], ['2026-02-30', undefined], ['46000', '2025-12-09'], ['x', undefined], ['', null]].forEach(([a, b]) => ok(N.toDate(a, {}) === b, 'toDate ' + J(a) + ' -> ' + N.toDate(a, {})));
ok(N.toDate('03/04/2026', { amb: 'dmy' }) === '2026-04-03' && N.toDate('2026-03-04 14:05', { time: 'drop' }) === '2026-03-04', 'day first; date only');
ok(N.unGarble('CafÃ©') === 'Café' && N.unGarble('naÃ¯ve â€“ ok') === 'naïve – ok' && N.unGarble('Café') === 'Café' && N.unGarble('Ã') === 'Ã', 'garbled text repaired, good text left');
ok(N.tidyName('Order # ') === 'order_no' && N.tidyName('OrderDate') === 'order_date' && N.tidyName('Margin %') === 'margin_pct', 'tidy names');
ok(J(N.renameAll(['A', 'a', ' ', 'x y '], 'safe')) === J(['A', 'a_2', 'column_3', 'x_y']) && J(N.renameAll([' Amount ', 'Amount'], 'trim')) === J(['Amount', 'Amount_2']), 'renameAll numbers blanks and repeats');

/* value steps */
const cols = C('name', 'region', 'amount');
const rows = [[' Avery ', 'North', '$10'], ['Jordan', 'north ', '(5)'], ['Riley', 'NORTH', 'n/a'], ['  ', 'South', '7']];
let r = run({ type: 'trim', cols: [] }, cols, rows);
ok(J(r.rows.map(x => x[0])) === J(['Avery', 'Jordan', 'Riley', null]) && r.out.changed === 3 && r.out.ex[0].row === 2, 'trim: every text column, only spaces become empty ' + J(r.out));
r = run({ type: 'number', cols: ['amount'], dec: '.', pct: 'fraction' }, cols, rows);
ok(J(r.rows.map(x => x[2])) === J([10, -5, null, 7]) && r.kinds[2] === 'number' && r.out.bad === 1 && r.out.badEx[0].v === 'n/a', 'number: text that isn’t one becomes empty, counted');
r = run({ type: 'missing', cols: [], ph: true, dates: true, fill: '' }, C('a', 'd'), [['N/A', '9999-12-31'], ['x', '2026-01-01'], ['-', '']]);
ok(J(r.rows) === J([[null, null], ['x', '2026-01-01'], [null, null]]), 'missing: placeholders and stand-in dates ' + J(r.rows));
r = run({ type: 'missing', cols: ['a'], ph: true, dates: false, fill: 'none given' }, C('a'), [['NULL'], [null], ['ok']]);
ok(J(r.rows) === J([['none given'], ['none given'], ['ok']]), 'missing: fill ' + J(r.rows));
r = run({ type: 'clean', cols: [], hidden: true, garbled: true, inner: true, cap: 'title' }, C('a'), [['​jordan  lee'], ['CAFÃ‰ nord'], ['ok']]);
ok(J(r.rows) === J([['Jordan Lee'], ['Café Nord'], ['Ok']]), 'clean: hidden, garbled, double spaces, title case ' + J(r.rows));
r = run({ type: 'replace', cols: ['region'], pairs: 'north => N\nSOUTH\tS', part: false, caseSens: false }, cols, rows);
ok(J(r.rows.map(x => x[1])) === J(['N', 'N', 'N', 'S']), 'replace whole values, any capitals ' + J(r.rows.map(x => x[1])));
r = run({ type: 'replace', cols: ['name'], pairs: 'an => AN', part: true, caseSens: true }, cols, rows);
ok(r.rows[1][0] === 'JordAN', 'replace part');
r = run({ type: 'filldown', cols: ['a'] }, C('a', 'b'), [['North', '1'], ['', '2'], [null, '3'], ['South', '4'], ['  ', '5']]);
ok(J(r.rows.map(x => x[0])) === J(['North', 'North', 'North', 'South', 'South']), 'fill down');
const m = N.make({ type: 'filldown', cols: ['a'] }, C('a')); m.apply(B([['x']])); ok(m.apply(B([[null]])).cols[0][0] === 'x', 'fill down across batches');
/* same spelling: a counting run, then the spellings */
const s1 = N.make({ type: 'same', cols: ['region'], map: null }, cols); s1.apply(B(rows.concat([['a', 'North', '1']]))); const learned = s1.finish();
r = run({ type: 'same', cols: ['region'], map: learned.learned }, cols, rows);
ok(J(r.rows.map(x => x[1])) === J(['North', 'North', 'North', 'South']) && learned.groups.length === 1, 'same spelling: the most used ' + J(r.rows.map(x => x[1])));
r = run({ type: 'date', cols: ['d'], amb: 'dmy', time: 'drop' }, C('d'), [['03/04/2026'], ['2026-04-05 10:00'], ['nope']]);
ok(J(r.rows.map(x => x[0])) === J(['2026-04-03', '2026-04-05', null]) && r.kinds[0] === 'date' && r.out.bad === 1, 'dates ' + J(r.rows));

/* rows */
r = run({ type: 'dedupe', cols: [] }, C('a', 'b'), [['1', 'x'], ['1', 'x'], ['1', 'y'], ['1', 'x']]);
ok(r.rows.length === 2 && r.out.removed === 2 && r.out.ex[0].v === 'same as row 2' && J(r.rowNos) === J([2, 4]), 'dedupe whole rows, row numbers kept ' + J(r.out));
r = run({ type: 'dedupe', cols: ['a'] }, C('a', 'b'), [['1', 'x'], ['1', 'y'], ['2', 'y']]);
ok(r.rows.length === 2, 'dedupe by a key');
const d2 = N.make({ type: 'dedupe', cols: [] }, C('a')); d2.apply(B([['1']])); ok(d2.apply(B([['1']])).n === 0, 'dedupe across batches');
r = run({ type: 'filter', conds: [{ col: 'b', op: 'eq', val: 'y' }], join: 'all' }, C('a', 'b'), [['1', 'x'], ['1', 'y'], ['2', 'y']]);
ok(r.rows.length === 2 && r.out.rowsIn === 3 && r.out.rowsOut === 2 && r.out.ready, 'filter');
r = run({ type: 'unpivot', cols: ['jan', 'feb'], nameCol: 'month', valCol: 'sales', skip: true }, [{ name: 'id', kind: 'text' }, { name: 'jan', kind: 'integer' }, { name: 'feb', kind: 'integer' }], [['a', 1, 2], ['b', 3, null]]);
ok(J(r.cols) === J(['id', 'month', 'sales']) && J(r.rows) === J([['a', 'jan', 1], ['a', 'feb', 2], ['b', 'jan', 3]]) && r.kinds[2] === 'number' && J(r.rowNos) === J([2, 2, 3]), 'columns to rows ' + J(r.rows));

/* columns */
r = run({ type: 'cols', keep: ['amount', 'name'] }, cols, rows);
ok(J(r.cols) === J(['amount', 'name']) && r.rows[0][0] === '$10', 'choose columns in the order picked');
r = run({ type: 'rename', to: { '1:region': 'Sales Region' } }, cols, rows);
ok(J(r.cols) === J(['name', 'Sales Region', 'amount']), 'rename');
let err = ''; try { N.schema({ type: 'rename', to: { '0:name': 'region' } }, cols); } catch (e) { err = e.message; } ok(/Two columns/.test(err), 'rename refuses a name used twice');
r = run({ type: 'split', col: 'name', sep: ' ', names: ['first', ''], keep: false }, C('name', 'x'), [['Avery Stone Jr', '1'], ['Jordan', '2'], [null, '3']]);
ok(J(r.cols) === J(['first', 'name_2', 'x']) && J(r.rows) === J([['Avery', 'Stone Jr', '1'], ['Jordan', null, '2'], [null, null, '3']]) && r.out.short === 1, 'split, the rest in the last part ' + J(r.rows));
r = run({ type: 'combine', cols: ['b', 'a'], sep: ', ', name: 'full', keep: false }, C('a', 'b', 'c'), [['Avery', 'Stone', '1'], ['', 'Lee', '2']]);
ok(J(r.cols) === J(['c', 'full']) && J(r.rows) === J([['1', 'Stone, Avery'], ['2', 'Lee']]), 'combine in click order, empty parts left out ' + J(r.rows));
r = run({ type: 'add', name: 'total', how: 'calc', a: 'q', op: '*', b: 'p', bnum: '' }, C('q', 'p'), [['2', '1.10'], ['x', '1'], ['', '3']]);
ok(J(r.rows.map(x => x[2])) === J([2.2, null, null]) && r.out.bad === 1, 'add: a sum of two columns ' + J(r.rows));
r = run({ type: 'add', name: 'src', how: 'file' }, C('a'), [['1']], { fileName: 'sales.csv' }); ok(r.rows[0][1] === 'sales.csv', 'add: the file name');
r = run({ type: 'add', name: 'row', how: 'rownum' }, C('a'), [['1'], ['2']]); ok(J(r.rows.map(x => x[1])) === J([2, 3]), 'add: the row number in the file');
const look = { name: 'tiers.csv', names: ['ID', 'tier'], kinds: ['text', 'text'], rows: [[' 1 ', 'Gold'], ['2', 'Silver'], ['2', 'Bronze'], ['A7', 'Tin']] };
r = run({ type: 'lookup', key: 'id', lkey: 'ID', bring: ['tier'], nocase: true, look }, [{ name: 'id', kind: 'integer' }, { name: 'tier', kind: 'text' }], [[1, 'old'], [2, 'old'], [3, 'old'], ['a7', 'old']]);
ok(J(r.cols) === J(['id', 'tier', 'tier_lookup']) && J(r.rows.map(x => x[2])) === J(['Gold', 'Silver', null, 'Tin']) && r.out.hit === 3 && r.out.miss === 1 && r.out.dups === 1, 'lookup: number keys, spaces, capitals, repeats ' + J(r.out));

/* a column a step names that isn't there; the columns through several steps */
err = ''; try { N.make({ type: 'trim', cols: ['nope'] }, cols); } catch (e) { err = e.message; } ok(/no column “nope”/.test(err), 'missing column named');
const th = N.through([{ type: 'rename', to: { '0:name': 'who' } }, { type: 'cols', keep: ['who'] }, { type: 'trim', cols: ['name'] }], cols);
ok(th.bad === 2 && J(th.cols.map(x => x.name)) === J(['who']), 'through: stops at the step that can’t run');

/* fixes */
ok(J(N.fixFor({ title: 'Spaces before or after the value', col: 'a' })) === J({ type: 'trim', col: 'a', set: {}, label: 'Trim spaces' }), 'fix for spaces');
ok(N.fixFor({ title: 'Placeholder dates', col: 'd' }).set.dates === true && N.fixFor({ title: 'Rows that are exact copies', col: '' }).type === 'dedupe' && N.fixFor({ title: 'Values far from the rest', col: 'a' }) === null, 'fixes: settings, table-level, none');

console.log(fails ? fails + ' FAILED' : 'nbstepstest: all passed');
process.exit(fails ? 1 : 0);
