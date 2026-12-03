// Data File Explorer in the browser: the example's findings, a CSV and (with Python and pyarrow, see frcoretest.js) a
// Parquet file and Delta folders opened through the page's own pickers, version choice, filters, go to row, key check,
// Clear entries, nothing of the file in localStorage, and no sideways scroll at 390px.
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const { open } = require('./lib');
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const waitDone = page => page.waitForFunction(() => document.getElementById('progress').hidden && !document.getElementById('secRows').hidden, null, { timeout: 60000 });
const stat = (page, name) => page.evaluate(n => { const s = Array.from(document.querySelectorAll('#fileStats .stat')).find(x => x.textContent.indexOf(n) === 0); return s ? s.querySelector('b').textContent : null; }, name);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frpage-'));
  const py = [process.env.PYTHON, 'python3', 'python'].filter(Boolean).find(p => { try { return cp.spawnSync(p, ['-c', 'import pyarrow'], { stdio: 'ignore' }).status === 0; } catch (e) { return false; } });
  if (py) cp.spawnSync(py, [path.join(__dirname, 'fr_make.py'), dir]);
  const csvFile = path.join(dir, 'customers.csv');
  fs.writeFileSync(csvFile, 'customer_id;name;joined\n' + Array.from({ length: 5000 }, (_, i) => (i + 1) + ';' + (i % 97 === 0 ? ' Name ' + i : 'Name ' + i) + ';' + (i % 500 === 0 ? '31/12/2025' : '2025-12-' + String(1 + (i % 28)).padStart(2, '0'))).join('\n') + '\n');

  const { browser, page, errors } = await open('data-file-explorer.html');
  await waitDone(page);
  ok(await page.evaluate(() => !document.getElementById('exampleBanner').hidden), 'example loads with its banner');
  const nf = await page.$$eval('#finds li', l => l.length); ok(nf >= 12, 'example findings: ' + nf);
  ok((await stat(page, 'Rows')) === '242', 'example rows');
  await page.click('#finds [data-row="183"]'); await page.waitForSelector('#hitRow'); ok(/6181/.test(await page.textContent('#hitRow')), 'go to row 183');
  await page.click('#colTable tr.c[data-col="6"]'); ok(/Leading zeros/.test(await page.textContent('#colTable tr.d')), 'column detail opens');
  await page.click('#keyRun'); await page.waitForFunction(() => /used/.test(document.getElementById('keyOut').textContent)); ok(/1 key is used more than once/.test(await page.textContent('#keyOut')), 'key check on Order ID');

  // a CSV through the picker
  await page.setInputFiles('#pickFile', csvFile); await page.waitForFunction(() => /customers/.test(document.getElementById('fileStats').textContent)); await waitDone(page);
  ok((await stat(page, 'Rows')) === '5,000' && await page.evaluate(() => document.getElementById('exampleBanner').hidden), 'CSV opened, semicolons found, example gone');
  const titles = await page.$$eval('#finds li', l => l.map(x => x.textContent));
  ok(titles.some(t => /joined.*Dates in more than one format/.test(t)) && titles.some(t => /name.*Spaces before or after/.test(t)), 'CSV findings');
  await page.selectOption('#fCol', { label: 'joined' }); await page.fill('#fVal', '31/12'); await page.waitForFunction(() => /matching/.test(document.getElementById('rowNote').textContent));
  ok((await page.$$eval('#grid tbody tr', r => r.length)) === 10, 'filter over the whole file finds the 10 rows');
  await page.selectOption('#fCol', ''); await page.fill('#showN', '25'); await page.dispatchEvent('#showN', 'change');
  ok((await page.$$eval('#grid tbody tr', r => r.length)) === 25, 'show the first 25 rows');

  if (py) {
    await page.setInputFiles('#pickFile', path.join(dir, 'zstd_v2.0.parquet')); await page.waitForFunction(() => /zstd_v2/.test(document.getElementById('fileStats').textContent)); await waitDone(page);
    ok((await stat(page, 'Rows')) === '3,000' && (await stat(page, 'Columns')) === '18', 'Parquet (Zstandard) opened');
    ok(/Written by/.test(await page.textContent('#about')) && /ZSTD/.test(await page.textContent('#about')), 'About the file shows the footer');
    await page.setInputFiles('#pickFile', path.join(dir, 'brotli_v1.0.parquet')); await page.waitForFunction(() => /BROTLI/.test(document.getElementById('status').textContent));
    ok(true, 'Brotli refused with a message');
    await page.setInputFiles('#pickFolder', path.join(dir, 'delta', 'orders_plain')); await page.waitForFunction(() => /Delta/.test(document.getElementById('fileStats').textContent)); await waitDone(page);
    ok((await stat(page, 'Rows')) === '162', 'Delta table latest: 162 rows (deletion vectors applied)');
    await page.waitForFunction(() => document.querySelectorAll('#about table').length > 0 && /DELETE/.test(document.getElementById('about').textContent));
    ok(true, 'Delta history listed');
    await page.selectOption('#deltaVersion', '0'); await page.waitForFunction(() => /version 0/.test(document.getElementById('fileStats').textContent)); await waitDone(page);
    ok((await stat(page, 'Rows')) === '150', 'Delta version 0: 150 rows');
    await page.setInputFiles('#pickFolder', path.join(dir, 'delta', 'orders_ckpt')); await page.waitForFunction(() => /orders_ckpt/.test(document.getElementById('fileStats').textContent)); await waitDone(page);
    ok((await stat(page, 'Rows')) === '172', 'Delta from a checkpoint: 172 rows');
  } else console.log('Parquet and Delta in the page skipped: no Python with pyarrow (set PYTHON)');

  const saved = await page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('dex.') === 0).map(k => k + '=' + localStorage.getItem(k)).join(' '));
  ok(!/Name 1|order_id|Cust /.test(saved), 'only settings saved: ' + saved);
  await page.click('#clearEntries'); await page.click('#clearYes');
  ok(await page.evaluate(() => document.getElementById('secRows').hidden), 'Clear entries closes the file');
  await page.reload(); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.getElementById('secRows').hidden && document.getElementById('exampleBanner').hidden), 'after clearing, a reload stays empty');
  await page.evaluate(() => localStorage.clear()); await page.setViewportSize({ width: 390, height: 800 }); await page.reload(); await waitDone(page);
  ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'no sideways scroll at 390px');
  ok(!errors.length, 'no script errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? fails + ' FAILED' : 'all passed'); process.exitCode = fails ? 1 : 0;
})();
