// Data Notebook in the browser: the example's steps, a row clicked in a result, Filter rows and Choose columns shaping the
// steps below them, a key check, the download of the rows reaching a step, steps kept (and flagged) when another file
// opens, Clear entries, a CSV, and (with Python and pyarrow, see frcoretest.js) Parquet and Delta through the pickers.
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
const { open } = require('./lib');
let fails = 0, cells0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbpage-'));
  const py = [process.env.PYTHON, 'python3', 'python'].filter(Boolean).find(p => { try { return cp.spawnSync(p, ['-c', 'import pyarrow'], { stdio: 'ignore' }).status === 0; } catch (e) { return false; } });
  if (py) cp.spawnSync(py, [path.join(__dirname, 'fr_make.py'), dir]);
  const pyx = [process.env.PYTHON, 'python3', 'python'].filter(Boolean).find(p => { try { return cp.spawnSync(p, ['-c', 'import openpyxl'], { stdio: 'ignore' }).status === 0; } catch (e) { return false; } });
  const xdir = path.join(dir, 'xl'); if (pyx) cp.spawnSync(pyx, [path.join(__dirname, 'xlsx_make.py'), xdir]);
  const csvFile = path.join(dir, 'customers.csv');
  fs.writeFileSync(csvFile, 'customer_id;name;joined\n' + Array.from({ length: 5000 }, (_, i) => (i + 1) + ';Name ' + (i % 300) + ';' + (i % 500 === 0 ? '31/12/2025' : '2025-12-' + String(1 + (i % 28)).padStart(2, '0'))).join('\n') + '\n');

  const { browser, page, errors } = await open('data-notebook.html');
  const idle = async () => { await page.waitForTimeout(650); await page.waitForFunction(() => document.getElementById('progress').hidden && !document.querySelector('.cell.running'), null, { timeout: 60000 }); };
  const cell = i => page.locator('#cells .cell[data-id]').nth(i);
  const outText = async i => (await cell(i).locator('.cell-out').textContent()) || '';
  const titles = () => page.$$eval('#cells .cell[data-id] .cell-title', l => l.map(x => x.textContent));
  const add = async (at, type) => { await page.click('.adder[data-at="' + at + '"] .addbtn'); await page.click('.adder[data-at="' + at + '"] [data-add="' + type + '"]'); await idle(); };
  await idle();

  ok(JSON.stringify(await titles()) === '["Note","Show rows","Summarize"]', 'example opens with its three steps, no Check columns');
  ok((await cell(1).locator('tbody tr').count()) === 10, 'Show rows: 10 rows');
  ok(/13 groups from 242 rows/.test(await outText(2)), 'Summarize: 13 regions');
  ok(!(await page.isVisible('#resultCell')), 'no Result while nothing changes the data');
  await page.click('#tab-prof'); await page.click('#sidePane [data-act=checkstep]'); await idle();
  ok(JSON.stringify(await titles()) === '["Note","Show rows","Summarize","Check columns"]' && !(await page.isVisible('#resultCell')), 'Profiles: Check columns added at the end, still no Result');
  await cell(3).locator('[data-act=del]').click(); await page.click('#tab-schema');

  // the side panel beside the steps on a wide screen: schema, profiles, the file
  ok(await page.isVisible('#side') && !(await page.isVisible('#sideBtn')), 'side panel shown on a wide screen');
  ok((await page.locator('#sidePane .schema li').count()) === 8 && /Order ID\s*whole number/.test(await page.textContent('#sidePane')), 'Schema: 8 columns with types');
  await page.fill('#sideQ', 'order'); ok((await page.locator('#sidePane .schema li').count()) === 2, 'find a column: 2 match "order"');
  await page.click('#tab-prof'); ok((await page.locator('#sidePane .pc').count()) === 2, 'Profiles keep the search');
  await page.fill('#sideQ', ''); ok((await page.locator('#sidePane .pc').count()) === 8 && /242 rows/.test(await page.textContent('#sidePane')), 'Profiles: 8 columns of 242 rows');
  await page.click('#sidePane [data-pc="5"]');
  ok(/Most common values/.test(await page.textContent('#sidePane')) && /North/.test(await page.textContent('#sidePane')), 'a profile opens with its values');
  await page.click('#tab-file'); ok(/Encoding\s*UTF-8/.test(await page.textContent('#sidePane')) && !(await page.isVisible('#sideQ')), 'File: how it was read');
  await page.click('#sidePane [data-act=aboutstep]'); await idle();
  ok((await titles())[0] === 'About the file', 'File: everything as a step, at the top');
  await cell(0).locator('[data-act=del]').click(); await idle();
  await page.click('#sideClose'); ok(!(await page.isVisible('#side')) && await page.isVisible('#sideBtn'), 'panel hidden, its button shown');
  await page.reload(); await idle();
  ok(!(await page.isVisible('#side')) && await page.isVisible('#sideBtn'), 'hidden stays hidden after a reload');
  await page.click('#sideBtn'); ok(await page.isVisible('#side') && /Most common|Show everything|Find a column/.test(await page.textContent('#side')) && (await page.$eval('[data-tab=file]', b => b.getAttribute('aria-selected'))) === 'true', 'shown again on the tab last used');
  await page.click('#tab-schema');
  await page.setViewportSize({ width: 900, height: 800 }); await page.waitForTimeout(100);
  ok(!(await page.isVisible('#side')) && await page.isVisible('#sideBtn'), 'narrow screen: panel closed, button shown');
  await page.click('#sideBtn'); ok(await page.$eval('#side', e => e.classList.contains('drawer') && getComputedStyle(e).position === 'fixed'), 'narrow screen: a drawer over the page');
  await page.mouse.click(880, 400); ok(!(await page.isVisible('#side')), 'a click beside the drawer closes it');
  await page.setViewportSize({ width: 1200, height: 900 }); await page.waitForTimeout(100);

  await add(2, 'check');
  ok(/High 2/.test(await outText(2)) && /Show all 19 findings/.test(await outText(2)), 'Check columns: findings, the first few shown');

  // a row in a finding opens it in a Show rows step right below
  await cell(2).locator('[data-row="183"]').first().click(); await idle();
  ok((await titles())[3] === 'Show rows' && /6181/.test(await cell(3).locator('tr.hit').textContent()), 'row 183 shown below the finding');
  await cell(3).locator('[data-act=del]').click(); await idle();

  // Filter rows: the steps below see only North
  await add(1, 'filter');
  ok((await titles())[1] === 'Filter rows', 'filter added as step 2');
  await cell(1).locator('select[data-f=col]').selectOption('Sales Region');
  await cell(1).locator('select[data-f=op]').selectOption('eq');
  await cell(1).locator('input[data-f=val]').fill('North'); await idle();
  ok(/56 of 242 rows match/.test(await outText(1)), 'filter: 56 of 242 rows');
  const regions = await cell(2).locator('tbody tr td:nth-child(7)').allTextContents();
  ok(regions.length === 10 && regions.every(r => r === 'North'), 'Show rows below sees North only');
  ok(/1 group from 56 rows/.test(await outText(4)), 'Summarize below: one group of 56');
  // any of two conditions
  await cell(1).locator('[data-act=cadd]').click();
  await cell(1).locator('[data-i="1"] select[data-f=col]').selectOption('Status');
  await cell(1).locator('[data-i="1"] select[data-f=op]').selectOption('eq');
  await cell(1).locator('[data-i="1"] input[data-f=val]').fill('Open');
  await cell(1).locator('select[data-f=join]').selectOption('any'); await idle();
  const anyN = +((/([\d,]+) of 242/.exec(await outText(1)) || [0, '0'])[1].replace(/,/g, ''));
  ok(anyN > 56 && anyN < 242, 'North or Open: ' + anyN + ' rows');
  await cell(1).locator('[data-i="1"] [data-act=cdel]').click(); await idle();

  // the Result is the data after every step: download it
  ok(/56 rows, 8 columns after 1 change step/.test(await page.textContent('#resultCell')), 'Result: the 56 North rows');
  const dl = page.waitForEvent('download'); await page.click('#resultCell [data-act=dlres][data-fmt=csv]');
  const lines = fs.readFileSync(await (await dl).path(), 'utf8').replace(/^﻿/, '').trim().split(/\r\n/);
  ok(lines.length === 57 && /^Order ID,/.test(lines[0]), 'download: header and 56 rows');
  const dlx = page.waitForEvent('download'); await page.click('#resultCell [data-act=dlres][data-fmt=xlsx]');
  const xf = path.join(dir, 'north.xlsx'); await (await dlx).saveAs(xf);
  if (pyx) {
    const g = JSON.parse(cp.spawnSync(pyx, [path.join(__dirname, 'xlsx_make.py'), '--read', xf], { encoding: 'utf8' }).stdout).Result;
    ok(g && g.rows.length === 57 && g.rows[0][0] === 'Order ID' && g.bold && g.frozen === 'A2', 'download .xlsx: header and 56 rows, read by openpyxl');
  }

  // Choose columns: the steps below see two columns; Summarize by a column left out says so
  await add(2, 'cols');
  await cell(2).locator('[data-chip=keep][data-name="Order ID"]').click(); await idle();
  await cell(2).locator('[data-chip=keep][data-name="Amount"]').click(); await idle();
  ok(/see 2 of 8 columns/.test(await outText(2)), 'Choose columns: 2 of 8');
  ok((await cell(3).locator('thead th').count()) === 3, 'Show rows below has # and 2 columns');
  ok((await page.locator('#resultCell thead th').count()) === 3 && /56 rows, 2 columns/.test(await page.textContent('#resultCell')), 'Result: the chosen columns only');
  const dl2 = page.waitForEvent('download'); await page.click('#resultCell [data-act=dlres][data-fmt=csv]');
  const l2 = fs.readFileSync(await (await dl2).path(), 'utf8').replace(/^﻿/, '').trim().split(/\r\n/);
  ok(l2.length === 57 && l2[0] === 'Order ID,Amount', 'download: just the two columns');
  ok(/There is no column “Sales Region” here/.test(await outText(5)), 'Summarize below: the missing column is named');
  await cell(2).locator('[data-act=del]').click(); await idle();
  ok(/1 group from 56 rows/.test(await outText(4)), 'Choose columns removed: Summarize runs again');

  // check a key, at the end; moving a step
  await add(5, 'key');
  await cell(1).locator('[data-act=del]').click(); await idle();   // without the filter
  ok(/1 key is used more than once/.test(await outText(4)), 'key check on Order ID: one repeat');
  await cell(4).locator('[data-act=up]').click(); await idle();
  ok(JSON.stringify(await titles()) === '["Note","Show rows","Check columns","Check a key","Summarize"]', 'step moved up');

  // Fix all from Check columns: the steps that fix them go right below it
  await cell(2).locator('[data-act=fixall]').click(); await idle(); await idle();
  const tt = await titles(), at = t => tt.indexOf(t);
  ok(at('Trim spaces') > 2 && at('Same spelling') > 2 && at('Remove duplicate rows') > 2 && at('Make dates') > 2 && at('Rename columns') > 2 && at('Summarize') > at('Rename columns'), 'Fix all added steps below the check: ' + JSON.stringify(tt));
  ok(/5 groups from 241 rows/.test(await outText(at('Summarize'))) && /Sales_Region/.test(await outText(at('Summarize'))), 'Summarize follows the renamed column: 4 regions and the shifted row');
  ok(!/Postal/.test(await cell(at('Make numbers')).locator('.cell-sum').textContent()), 'no Make numbers for a postal code');
  ok(/✓ step/.test(await outText(2)) && !(await cell(2).locator('[data-act=fixall]').count()), 'fixed findings say which step');
  ok(/241 rows, 8 columns/.test(await page.textContent('#resultCell')), 'Result: 241 rows');
  for (let n = (await titles()).length - 1; n >= 3; n--) if (['Check a key', 'Summarize'].indexOf((await titles())[n]) < 0) await cell(n).locator('[data-act=del]').click();
  await idle();
  ok(JSON.stringify(await titles()) === '["Note","Show rows","Check columns","Check a key","Summarize"]', 'fix steps removed');

  // another file starts clean: the steps, fixes and changes made for this one go
  await add(1, 'filter');
  await cell(1).locator('select[data-f=col]').selectOption('Status'); await cell(1).locator('input[data-f=val]').fill('Open'); await idle();
  await page.setInputFiles('#pickFile', csvFile); await idle();
  ok(/customers\.csv/.test(await page.textContent('#fcName')) && /5,000 rows/.test(await page.textContent('#fcMeta')), 'CSV opened: 5,000 rows');
  ok(JSON.stringify(await titles()) === '["Show rows"]' && !(await page.isVisible('#resultCell')), 'a new file starts clean: just Show rows, no Result');

  // clear, then a CSV from nothing gets the plain steps
  await page.click('#clearEntries'); await page.click('#clearYes');
  ok(await page.isVisible('#empty') && (await page.locator('#cells .cell').count()) === 0, 'Clear entries: empty page');
  ok(await page.isVisible('#clearDone'), 'Clear entries: says Cleared');
  await page.setInputFiles('#pickFile', csvFile); await idle();
  ok(!(await page.isVisible('#clearDone')), 'opening a file hides the Cleared message');
  await page.click('#clearEntries'); await page.click('#clearYes');
  await page.reload(); await page.waitForTimeout(300);
  ok(await page.isVisible('#empty'), 'after clearing, a reload stays empty');
  await page.setInputFiles('#pickFile', csvFile); await idle();
  ok(JSON.stringify(await titles()) === '["Show rows"]' && !(await page.isVisible('#resultCell')), 'own CSV: just Show rows, no Result');
  await add(1, 'check');
  ok(/joined.*Dates in more than one format/.test(await outText(1)), 'Check columns on the CSV');
  await add(2, 'sum'); await cell(2).locator('[data-chip=group][data-name="joined"]').click(); await idle();
  ok(/groups? from 5,000 rows/.test(await outText(2)), 'Summarize on the CSV');

  // Look up from another file, matched on a column with the same name
  const lk = path.join(dir, 'tiers.csv'); fs.writeFileSync(lk, 'customer_id,tier\n1,Gold\n2,Silver\n2,Bronze\n');
  await add(3, 'lookup');
  await cell(3).locator('input[data-f=lfile]').setInputFiles(lk); await idle();
  await cell(3).locator('[data-chip=bring][data-name="tier"]').click(); await idle();
  ok(/2<\/b> of 5,000 rows found a match|2 of 5,000 rows found a match/.test(await outText(3)) && /4,998 rows have a key/.test(await outText(3)) && /more than once/.test(await outText(3)), 'lookup: 2 matches, the rest and the repeated key said');
  ok(/tier/.test(await page.locator('#resultCell thead').textContent()) && /Gold/.test(await page.textContent('#resultCell')), 'Result has the looked-up column');

  if (py) {
    await page.setInputFiles('#pickFile', path.join(dir, 'zstd_v2.0.parquet')); await idle();
    ok(/3,000 rows · 18 columns/.test(await page.textContent('#fcMeta')), 'Parquet (Zstandard) opened');
    ok((await page.locator('#sidePane .schema li').count()) === 18 && /(INT64|BYTE_ARRAY|DOUBLE).*(nullable|required)/.test(await page.textContent('#sidePane')), 'Schema: Parquet stored types');
    await page.click('#tab-file'); ok(/From the footer[\s\S]*ZSTD/i.test(await page.textContent('#sidePane')), 'File: the footer, Zstandard'); await page.click('#tab-schema');
    await page.click('#clearEntries'); await page.click('#clearYes');
    await page.setInputFiles('#pickFolder', path.join(dir, 'delta', 'orders_plain')); await idle();
    ok(/Delta table, version \d+.*162 rows/.test(await page.textContent('#fcMeta')), 'Delta latest: 162 rows');
    await add(1, 'about'); await page.waitForFunction(() => /DELETE/.test(document.querySelector('#cells').textContent));
    ok(true, 'About the file: Delta history');
    await page.selectOption('#deltaVersion', '0'); await idle();
    ok(/version 0.*150 rows/.test(await page.textContent('#fcMeta')), 'Delta version 0: 150 rows');
  } else console.log('Parquet and Delta skipped: no Python with pyarrow (set PYTHON)');

  if (pyx) {
    // an Excel workbook: the first sheet, another sheet, the header row, About, findings, the summary as .xlsx
    await page.click('#clearEntries'); await page.click('#clearYes');
    await page.setInputFiles('#pickFile', path.join(xdir, 'orders.xlsx')); await idle();
    ok(/Orders.*43 rows · 10 columns/.test(await page.textContent('#fcMeta')), 'xlsx opened on its first sheet: ' + await page.textContent('#fcMeta'));
    ok(await page.isVisible('#xlSheet') && /Old \(hidden\)/.test(await page.textContent('#xlSheet')), 'sheet list, hidden sheet marked');
    await add(1, 'check');
    ok(/Values outside the named columns/.test(await outText(1)) && /Formulas with no saved result/.test(await outText(1)), 'xlsx findings');
    ok(/Avery Stone/.test(await outText(0)) && /2026-01-02/.test(await outText(0)), 'xlsx rows, dates as text');
    await page.selectOption('#xlSheet', '1'); await idle();
    ok(/Regions.*2 rows · 2 columns/.test(await page.textContent('#fcMeta')), 'other sheet: ' + await page.textContent('#fcMeta'));
    await add(2, 'about'); ok(/Sheets/.test(await outText(2)) && /chart/.test(await outText(2)), 'About: the sheets');
    await page.setInputFiles('#pickFile', path.join(xdir, 'report.xlsx')); await idle();
    if (!(await page.isVisible('[data-k=xrow]'))) await page.click('#optsBtn');
    await page.fill('[data-k=xrow]', '4'); await page.dispatchEvent('[data-k=xrow]', 'change'); await page.click('#optsBtn'); await idle();
    ok(/4 rows · 3 columns/.test(await page.textContent('#fcMeta')) && /Margin %/.test(await outText(0)), 'column names in row 4: ' + await page.textContent('#fcMeta') + JSON.stringify(await titles()) + (await outText(0)).slice(0, 300));
    await add(cells0 = (await titles()).length, 'sum'); 
    const dls = page.waitForEvent('download'); await cell(cells0).locator('[data-act=dlsum][data-fmt=xlsx]').click();
    const sf = path.join(dir, 'sum.xlsx'); await (await dls).saveAs(sf);
    const sg = JSON.parse(cp.spawnSync(pyx, [path.join(__dirname, 'xlsx_make.py'), '--read', sf], { encoding: 'utf8' }).stdout).Summary;
    ok(sg && sg.rows[0][0] === 'Region' && sg.rows.length === 5, 'summary as .xlsx: ' + JSON.stringify(sg && sg.rows));
  } else console.log('Excel skipped: no Python with openpyxl (set PYTHON)');

  const saved = await page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('dnb.') === 0).map(k => k + '=' + localStorage.getItem(k)).join(' '));
  ok(!/Name 1|North|Open|joined/.test(saved), 'only read options saved: ' + saved);
  await page.evaluate(() => localStorage.clear()); await page.setViewportSize({ width: 390, height: 800 }); await page.reload(); await idle();
  ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'no sideways scroll at 390px');
  ok(!errors.length, 'no script errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? fails + ' FAILED' : 'all passed'); process.exitCode = fails ? 1 : 0;
})();
