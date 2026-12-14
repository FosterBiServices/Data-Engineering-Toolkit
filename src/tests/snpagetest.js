/* Python Snippets page: the example, each task, try-first mode, the other library per step, the type guesses from
   pasted rows, own entry replaces the example, reload, Copilot reply, 390px, no errors. Needs Playwright. */
const { open } = require('./lib');
let fails = 0; const ok = (l, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + l + (c || x === undefined ? '' : '  ' + JSON.stringify(x))); if (!c) fails++; };
const seg = (page, name, v) => page.click('label:has(input[name=' + name + '][value=' + v + '])');
(async () => {
  const { browser, page, errors } = await open('python-snippets.html', { viewport: { width: 1400, height: 1000 } });
  const steps = () => page.$$eval('.snstep h3', a => a.map(x => x.textContent));
  ok('example: a merge of orders and customers, 6 steps, no problems', (await steps()).length === 6 && !(await page.$('#setupMsg .err')) && /orders_customers = left\.merge/.test(await page.textContent('#codeView')));
  ok('example banner shows', await page.isVisible('#exampleBanner'));
  // each task
  for (const [t, want] of [['group', /groupby\(GROUP_BY, dropna=False\)/], ['ri', /orders_orphans = orders\[orphan\]/], ['types', /EXPECTED = \{/], ['merge', /left\.merge/]]) {
    await page.click('[data-task=' + t + ']');
    ok('task ' + t + ': code written', want.test(await page.textContent('#codeView')) && (await page.getAttribute('[data-task=' + t + ']', 'aria-checked')) === 'true');
  }
  ok('the second table shows only for merge and referential integrity', await page.isVisible('#bBox'));
  await page.click('[data-task=group]'); ok('… and not for group', !(await page.isVisible('#bBox')));
  // PySpark
  await seg(page, 'lib', 'pyspark');
  ok('PySpark: the same steps in Spark', /data\.groupBy/.test(await page.textContent('#codeView')) && /Whole snippet \(PySpark\)/.test(await page.textContent('#codeTitle')));
  // the other library, per step
  await page.click('[data-other=agg]');
  ok('see it in pandas: the same step in the other library', /groupby\(GROUP_BY/.test(await page.textContent('[data-step=agg] .snalt')));
  // try first
  await seg(page, 'mode', 'try');
  ok('try first: code hidden, hints shown', (await page.$$('.snstep pre')).length === 0 && (await page.$$('.snhint')).length === (await steps()).length && /Hidden while you try/.test(await page.textContent('#codeView')));
  await page.click('[data-reveal=agg]');
  ok('try first: one step opened', (await page.$$('.snstep pre')).length === 1);
  await page.click('#showAll');
  ok('try first: the whole snippet on request', /groupBy/.test(await page.textContent('#codeView')) && await page.isHidden('#showAll'));
  await seg(page, 'mode', 'show'); await seg(page, 'lib', 'pandas');
  // a measure added and renamed, a filter on it
  await page.click('[data-add="group.measures"]');
  const last = '.snmeasure:last-child';
  await page.selectOption(last + ' [data-f=fn]', 'mean'); await page.selectOption(last + ' [data-f=col]', 'amount'); await page.fill(last + ' [data-f=name]', 'avg_amount'); await page.press(last + ' [data-f=name]', 'Tab');
  await page.selectOption('[data-k="group.having.name"]', 'avg_amount'); await page.fill('[data-k="group.having.value"]', '50');
  await page.fill(last + ' [data-f=name]', 'mean_amount'); await page.press(last + ' [data-f=name]', 'Tab');
  ok('group: a measure, its name and a filter on it (renaming keeps the filter)', /"mean_amount": \("amount", "mean"\)/.test(await page.textContent('#codeView')) && /summary\["mean_amount"\] > 50/.test(await page.textContent('#codeView')));
  // types: pasting rows replaces the example and suggests types
  await page.click('[data-task=types]');
  await page.fill('[data-k="a.head"]', 'Order ID,Amount,Order Date,Gift\nA1,"1,250.50",2026-01-05,yes\nA2,80,1/7/2026,no');
  await page.waitForTimeout(100);
  ok('own entry replaces the example', !(await page.isVisible('#exampleBanner')) && (await page.inputValue('[data-k="b.head"]')) === '');
  ok('types suggested from the rows', (await page.$$eval('.sntypes tbody tr', a => a.map(r => r.querySelector('select').value))).join() === 'text,decimal,date,bool');
  await page.fill('[data-k="a.name"]', 'sales');
  await page.check('.sntypes tbody tr:nth-child(1) [data-f=req]'); await page.selectOption('.sntypes tbody tr:nth-child(2) [data-f=type]', 'whole');
  ok('types: own settings reach the code', /"Order ID": +\("text", True\)/.test(await page.textContent('#codeView')) && /"Amount": +\("whole", False\)/.test(await page.textContent('#codeView')) && /sales\.index/.test(await page.textContent('#codeView')));
  await page.reload();
  ok('kept after reload, the rows are not', (await page.inputValue('[data-k="a.head"]')) === 'Order ID,Amount,Order Date,Gift' && (await page.$$eval('.sntypes tbody tr', a => a.map(r => r.querySelector('select').value))).join() === 'text,whole,date,bool');
  // a problem blocks the code
  await page.fill('[data-k="a.name"]', '2sales');
  ok('a bad name: the problem is said and the code waits', /letters, digits/.test(await page.textContent('#setupMsg')) && await page.isHidden('#learn'));
  await page.fill('[data-k="a.name"]', 'sales');
  // Copilot
  await seg(page, 'aiKind', 'explain');
  ok('Copilot explain: prompt with the code and an exercise, no reply box', /@@@ EXERCISE @@@/.test(await page.textContent('#promptView')) && /EXPECTED = \{/.test(await page.textContent('#promptView')) && await page.isHidden('#replyBox'));
  await seg(page, 'aiKind', 'change'); await page.fill('[data-k=aiReq]', 'also flag amounts over 1000');
  ok('Copilot change: the request is in the prompt', /also flag amounts over 1000/.test(await page.textContent('#promptView')) && /=== END OF PROMPT ===/.test(await page.textContent('#promptView')));
  await page.fill('[data-k=aiReply]', '@@@ CODE @@@\nimport subprocess\nsales["big"] = sales["Amount"] > 1000\nx = sales["Nope"]\n@@@ WHAT CHANGED @@@\nAdded big');
  ok('Copilot reply: shown, with the warnings', await page.isVisible('#replyOut') && /subprocess/.test(await page.textContent('#replyMsg')) && /Nope/.test(await page.textContent('#replyMsg')) && /Added big/.test(await page.textContent('#replyMsg')));
  // keyboard on the task picker
  await page.focus('[data-task=types]'); await page.keyboard.press('ArrowLeft');
  ok('arrow keys move between tasks', (await page.getAttribute('[data-task=ri]', 'aria-checked')) === 'true');
  // 390px
  await page.setViewportSize({ width: 390, height: 800 });
  for (const t of ['merge', 'group', 'ri', 'types']) { await page.click('[data-task=' + t + ']'); ok('390px, ' + t + ': no sideways scroll', await page.evaluate(() => document.documentElement.scrollWidth <= 391), await page.evaluate(() => document.documentElement.scrollWidth)); }
  await page.screenshot({ path: '/tmp/sn390.png', fullPage: false });
  ok('no script errors', !errors.length, errors);
  await browser.close();
  console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
})();
