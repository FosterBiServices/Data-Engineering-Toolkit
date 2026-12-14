/* Python Snippets page: wiring only. Everything the code says comes from sn_core.js (SNIP). */
(function () {
  'use strict';
  const S = window.DE_SUITE, N = window.SNIP, $ = S.$, esc = S.esc;
  const store = S.store('dsn.');
  let cfg, st = { example: false }, seen = { reveal: new Set(), other: new Set(), all: false }, built = null, aiOut = null;

  /* saved settings can be anything: keep what has the right shape, the rest comes from a blank */
  function fit(blank, s) {
    if (Array.isArray(blank)) return Array.isArray(s) ? s.filter(x => x != null && typeof x === typeof (blank[0] === undefined ? x : blank[0])).map(x => (blank[0] && typeof blank[0] === 'object' ? fit(blank[0], x) : x)) : blank;
    if (blank && typeof blank === 'object') { const o = {}; Object.keys(blank).forEach(k => { o[k] = s && typeof s === 'object' ? fit(blank[k], s[k]) : blank[k]; }); return o; }
    return typeof s === typeof blank ? s : blank;
  }
  function restore(s) {
    const b = N.blank(), c = fit(b, s);
    c.types.cols = (Array.isArray(s && s.types && s.types.cols) ? s.types.cols : []).filter(x => x && typeof x.name === 'string').map(x => ({ name: x.name, type: N.TYPES.some(t => t[0] === x.type) ? x.type : 'text', req: !!x.req, on: x.on !== false }));
    if (!N.TASKS.some(t => t[0] === c.task)) c.task = 'merge';
    if (!/^(pandas|pyspark)$/.test(c.lib)) c.lib = 'pandas';
    if (!/^(show|try)$/.test(c.mode)) c.mode = 'show';
    return c;
  }
  const firstLine = t => String(t || '').replace(/\r\n?/g, '\n').split('\n').find(l => l.trim() !== '') || '';
  function save() {
    const c = JSON.parse(JSON.stringify(cfg));
    c.a.head = firstLine(c.a.head); c.b.head = firstLine(c.b.head);   // the rows are only for suggesting types; they're never kept
    store.set('cfg', c); store.set('st', st);
  }
  const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
  const set = (o, p, v) => { const ks = p.split('.'), last = ks.pop(); ks.reduce((x, k) => x[k], o)[last] = v; };

  function fill() {
    document.querySelectorAll('[data-k]').forEach(el => {
      const v = get(cfg, el.dataset.k);
      if (el.type === 'radio') el.checked = el.value === v; else if (el.type === 'checkbox') el.checked = !!v; else if (document.activeElement !== el) el.value = v == null ? '' : v;
    });
    $('exampleBanner').hidden = !st.example;
  }

  /* ---------- the settings form for the chosen task ---------- */
  const opts = (list, v, empty) => (empty != null ? '<option value="">' + esc(empty) + '</option>' : '') + list.map(o => { const [k, l] = Array.isArray(o) ? o : [o, o]; return '<option value="' + esc(k) + '"' + (k === v ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('')
    + (v && !list.some(o => (Array.isArray(o) ? o[0] : o) === v) ? '<option value="' + esc(v) + '" selected>' + esc(v) + ' (not a column)</option>' : '');
  const sel = (path, list, v, empty, label) => '<select data-k="' + path + '" aria-label="' + esc(label || path) + '">' + opts(list, v, empty) + '</select>';
  const chk = (path, v, text) => '<label class="chk"><input type="checkbox" data-k="' + path + '"' + (v ? ' checked' : '') + '> <span>' + text + '</span></label>';
  const txt = (path, v, ph, label) => '<input type="text" class="plain" data-k="' + path + '" value="' + esc(v) + '" placeholder="' + esc(ph || '') + '" spellcheck="false" autocomplete="off" aria-label="' + esc(label || path) + '">';
  const lab = (text, hint, inner, wide) => '<label class="lab"' + (wide ? ' style="grid-column:1/-1"' : '') + '>' + text + (hint ? ' <span class="hint">' + hint + '</span>' : '') + inner + '</label>';
  const chips = (path, list, chosen, ordered) => '<div class="chips">' + (list.length ? list.map(c => { const at = chosen.indexOf(c); return '<button type="button" class="chip" data-chip="' + path + '" data-v="' + esc(c) + '" aria-pressed="' + (at >= 0) + '">' + esc(c) + (ordered && at >= 0 ? '<small>' + (at + 1) + '</small>' : '') + '</button>'; }).join('') : '<span class="note small">Paste the columns in Step 2 first.</span>') + '</div>';
  function keyRows(path, keys, A, B, an, bn) {
    return '<div class="rlist">' + keys.map((k, i) => '<div class="rrow snkey" data-list="' + path + '" data-i="' + i + '">'
      + '<select data-f="l" aria-label="Column of ' + esc(an) + '">' + opts(A, k.l, 'Column of ' + an) + '</select><span class="eq" aria-hidden="true">=</span>'
      + '<select data-f="r" aria-label="Column of ' + esc(bn) + '">' + opts(B, k.r, 'Column of ' + bn) + '</select>'
      + (keys.length > 1 ? '<button type="button" class="x" data-del aria-label="Remove this key column">&times;</button>' : '<span></span>') + '</div>').join('')
      + '</div><div><button type="button" class="btn" data-add="' + path + '">Add a key column</button> <span class="hint">for a key made of two or more columns</span></div>';
  }
  function drawForm() {
    const A = N.cols(cfg.a), B = N.cols(cfg.b), an = cfg.a.name || 'table', bn = cfg.b.name || 'second table', T = cfg.task;
    let h = '';
    if (T === 'merge') {
      const m = cfg.merge;
      $('formLede').textContent = 'Which columns match, which rows to keep, and which columns to bring in.';
      h = '<div class="picker"><div class="picker-head"><h3>Match on</h3><span class="hint">' + esc(an) + ' column = ' + esc(bn) + ' column</span></div>' + keyRows('merge.keys', m.keys, A, B, an, bn) + '</div>'
        + '<div class="qgrid">' + lab('Rows to keep', '', sel('merge.how', [['left', 'Every row of ' + an + ' (left join)'], ['inner', 'Only rows that match (inner join)'], ['outer', 'Every row of both (full outer join)']], m.how, null, 'Rows to keep'))
        + lab('When a key is on two rows of ' + esc(bn), '', sel('merge.dupes', [['stop', 'Stop and show them (safest)'], ['first', 'Use the first row'], ['allow', 'Allow it: rows repeat']], m.dupes, null, 'Repeated keys'))
        + lab('Name of the result', '', txt('merge.out', m.out, 'merged', 'Name of the result')) + '</div>'
        + '<div class="picker"><div class="picker-head"><h3>Columns to bring from ' + esc(bn) + '</h3><span class="hint">none chosen = all of them</span></div>' + chips('merge.bring', B.filter(c => m.keys.every(k => k.r !== c)), m.bring) + '</div>'
        + chk('merge.loose', m.loose, 'Ignore capitals and spaces around the key (ABC = abc )') + chk('merge.flag', m.flag, 'Keep a _match column saying where each row came from');
    }
    if (T === 'group') {
      const g = cfg.group, names = g.measures.map(N.measureName);
      $('formLede').textContent = 'What makes a group, and what to work out for each group.';
      h = '<div class="picker"><div class="picker-head"><h3>One row per</h3><span class="hint">none chosen = one row for the whole table</span></div>' + chips('group.by', A, g.by) + '</div>'
        + '<div class="picker"><div class="picker-head"><h3>Work out</h3></div><div class="rlist">' + g.measures.map((m, i) => '<div class="rrow snmeasure" data-list="group.measures" data-i="' + i + '">'
          + '<select data-f="fn" aria-label="What to work out">' + opts(N.FNS, m.fn) + '</select>'
          + (m.fn === 'size' ? '<span class="muted small" style="align-self:center">every row</span>' : '<select data-f="col" aria-label="Of which column">' + opts(A, m.col, 'Of column') + '</select>')
          + '<input type="text" class="plain" data-f="name" value="' + esc(m.name) + '" placeholder="' + esc(N.measureName(Object.assign({}, m, { name: '' }))) + '" spellcheck="false" aria-label="Name of the result">'
          + (g.measures.length > 1 ? '<button type="button" class="x" data-del aria-label="Remove">&times;</button>' : '<span></span>') + '</div>').join('') + '</div>'
        + '<div><button type="button" class="btn" data-add="group.measures">Add another</button></div></div>'
        + '<div class="qgrid">' + (g.measures.some(m => /latest|earliest/.test(m.fn)) ? lab('Order rows by', 'for latest and earliest', sel('group.order', A, g.order, 'Choose a column', 'Order rows by')) : '')
        + lab('Keep only groups where', 'optional', '<span class="snhaving">' + sel('group.having.name', names, g.having.name, '(all groups)', 'Result to filter on') + (g.having.name ? sel('group.having.op', ['>', '>=', '<', '<=', '==', '!='], g.having.op, null, 'Compare') + txt('group.having.value', g.having.value, '100', 'Value') : '') + '</span>')
        + lab('Add % of total for', 'optional', sel('group.pct', names, g.pct, '(none)', '% of total'))
        + lab('Sort by', 'optional', sel('group.sort.name', names, g.sort.name, '(group order)', 'Sort by'))
        + lab('Name of the result', '', txt('group.out', g.out, 'summary', 'Name of the result')) + '</div>'
        + (g.sort.name ? chk('group.sort.desc', g.sort.desc, 'Biggest first') : '') + (g.by.length ? chk('group.keepEmpty', g.keepEmpty, 'Keep rows with an empty group value as their own group') : '');
    }
    if (T === 'ri') {
      const r = cfg.ri;
      $('formLede').textContent = 'Which column of ' + an + ' points at which column of ' + bn + ', and what to do with rows that point at nothing.';
      h = '<div class="picker"><div class="picker-head"><h3>Reference</h3><span class="hint">' + esc(an) + ' column → ' + esc(bn) + ' column</span></div>' + keyRows('ri.keys', r.keys, A, B, an, bn) + '</div>'
        + '<div class="qgrid">' + lab('A row with no key at all', '', sel('ri.missing', [['allow', 'Is allowed (counted apart)'], ['orphan', 'Counts as an orphan']], r.missing, null, 'Rows with no key'))
        + lab('Rows that point at nothing', '', sel('ri.action', [['report', 'Show them'], ['split', 'Set them aside in their own table'], ['stop', 'Stop with an error']], r.action, null, 'Action')) + '</div>'
        + chk('ri.loose', r.loose, 'Ignore capitals and spaces around the key') + chk('ri.unused', r.unused, 'Also list rows of ' + esc(bn) + ' that nothing points at');
    }
    if (T === 'types') {
      const t = cfg.types, list = N.typeCols(cfg);
      $('formLede').textContent = 'The type each column should have, and whether it may be empty. Untick a column to leave it out of the check.';
      h = '<div class="tablewrap"><table class="maptable sntypes"><thead><tr><th scope="col">Check</th><th scope="col">Column</th><th scope="col">Should be</th><th scope="col">Required</th></tr></thead><tbody>'
        + (list.length ? list.map((c, i) => '<tr data-list="types.cols" data-i="' + i + '"><td><input type="checkbox" data-f="on"' + (c.on ? ' checked' : '') + ' aria-label="Check ' + esc(c.name) + '"></td><td class="nm">' + esc(c.name) + '</td><td><select data-f="type" aria-label="Type of ' + esc(c.name) + '">' + opts(N.TYPES, c.type) + '</select></td><td><input type="checkbox" data-f="req"' + (c.req ? ' checked' : '') + ' aria-label="' + esc(c.name) + ' is required"></td></tr>').join('') : '<tr><td colspan="4" class="note small">Paste the columns in Step 2 first.</td></tr>')
        + '</tbody></table></div>'
        + '<div class="qgrid">' + lab('Rows with a problem', '', sel('types.action', [['report', 'Show them'], ['split', 'Set them aside, with the reason'], ['stop', 'Stop with an error']], t.action, null, 'Rows with a problem'))
        + lab('Date format', cfg.lib === 'pandas' ? 'optional: only this one, e.g. %m/%d/%Y' : 'optional, one per line: tried after yyyy-MM-dd', cfg.lib === 'pandas' ? txt('types.formats', t.formats, '%m/%d/%Y', 'Date format') : '<textarea data-k="types.formats" rows="2" spellcheck="false" placeholder="M/d/yyyy" aria-label="Date formats">' + esc(t.formats) + '</textarea>') + '</div>'
        + chk('types.convert', t.convert, 'Also make a copy with every checked column converted to its type') + chk('types.dayFirst', t.dayFirst, 'Dates are written day first (31/12/2026)') + chk('types.extra', t.extra, 'Name columns that aren’t in the list');
    }
    $('taskForm').innerHTML = h;
  }

  /* ---------- the steps ---------- */
  const KW = 'def|return|if|elif|else|for|while|in|not|and|or|import|from|as|raise|True|False|None|lambda|is|continue|break|with|try|except|pass';
  const hl = code => code.replace(new RegExp('("""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\')|(#[^\\n]*)|([rfbRFB]{0,2}"(?:\\\\.|[^"\\\\\\n])*"|[rfbRFB]{0,2}\'(?:\\\\.|[^\'\\\\\\n])*\')|\\b(' + KW + ')\\b|([^#"\'\\w]+|\\w+)', 'g'),
    (m, doc, com, str, kw, other) => doc || str ? '<span class="tok-str">' + esc(m) + '</span>' : com ? '<span class="tok-com">' + esc(m) + '</span>' : kw ? '<span class="tok-kw">' + esc(m) + '</span>' : esc(m));
  N.highlight = hl;
  function renderLearn(errs) {
    $('learn').hidden = !!errs.length;
    if (errs.length) { built = null; return; }
    const other = cfg.lib === 'pandas' ? 'pyspark' : 'pandas', otherName = other === 'pandas' ? 'pandas' : 'PySpark', b = N.build(cfg), o = N.build(cfg, other), tryIt = cfg.mode === 'try';
    built = b;
    $('snIntro').innerHTML = '<h3>' + esc(b.title) + '</h3><p>' + esc(b.intro) + '</p>';
    $('snSteps').innerHTML = b.steps.map((s, i) => {
      const shown = !tryIt || seen.reveal.has(s.id) || seen.all, os = o.steps.find(x => x.id === s.id);
      return '<li class="snstep" data-step="' + s.id + '"><div class="snhead"><span class="snnum">' + (i + 1) + '</span><h3>' + esc(s.title) + '</h3></div><p>' + esc(s.why) + '</p>'
        + (tryIt ? '<p class="snhint"><b>Try it:</b> ' + esc(s.hint) + '</p>' : '')
        + (shown ? '<pre class="stepcode">' + hl(s.code.join('\n')) + '</pre>' : '<button type="button" class="btn" data-reveal="' + s.id + '">Show the code for this step</button>')
        + (os && shown ? '<button type="button" class="linkbtn snother" data-other="' + s.id + '" aria-expanded="' + seen.other.has(s.id) + '">' + (seen.other.has(s.id) ? 'Hide the ' + otherName + ' version' : 'See it in ' + otherName) + '</button>'
          + (seen.other.has(s.id) ? '<p class="snaltcap">The same step in ' + otherName + ':</p><pre class="stepcode snalt" aria-label="The same step in ' + otherName + '">' + hl(os.code.join('\n')) + '</pre>' : '') : '') + '</li>';
    }).join('');
    $('snMistakes').innerHTML = b.mistakes.map(m => '<li>' + esc(m) + '</li>').join('');
    $('snVerify').innerHTML = b.verify.map(m => '<li>' + esc(m) + '</li>').join('');
    const all = !tryIt || seen.all || b.steps.every(s => seen.reveal.has(s.id));
    $('codeView').innerHTML = all ? hl(b.code) : '<span class="tok-com"># Hidden while you try each step. Show the steps one by one above, or the whole snippet here.</span>';
    $('showAll').hidden = all;
    $('codeTitle').textContent = 'Whole snippet (' + (cfg.lib === 'pandas' ? 'pandas' : 'PySpark') + ')';
  }

  function renderAi(errs) {
    const explain = cfg.aiKind === 'explain';
    $('aiReqLabel').textContent = explain ? 'Anything you’d like explained in particular? (optional)' : 'What should it also do? (in plain words)';
    $('aiReq').placeholder = explain ? 'why the keys are turned into text' : 'also keep only Gold customers, and add the order month';
    $('promptView').textContent = errs.length ? 'Fix the items in Step 3 first.' : S.fullPrompt(N.aiPrompt(cfg));
    $('replyBox').hidden = explain;
    aiOut = null; $('replyOut').hidden = true; $('replyMsg').innerHTML = '';
    if (explain || !cfg.aiReply.trim() || errs.length) return;
    const r = N.aiParse(cfg.aiReply, cfg, S.parseBlocks, S.fields);
    if (r.err) { $('replyMsg').innerHTML = S.msg('err', esc(r.err)); return; }
    aiOut = r;
    $('replyMsg').innerHTML = (r.changed ? S.msg('ok', '<b>What changed, according to Copilot:</b><br>' + esc(r.changed).replace(/\n/g, '<br>')) : '')
      + r.warn.map(w => S.msg('warn', esc(w))).join('') + (r.unknown.length ? S.msg('warn', 'These column names aren’t in your tables and the code doesn’t seem to make them: ' + r.unknown.map(esc).join(', ') + '. Check the spelling.') : '')
      + S.msg('info', 'Read it step by step before you run it, and run it on a copy first. Compare the counts it prints with the page’s version.');
    $('aiView').innerHTML = hl(r.code); $('replyOut').hidden = false;
  }

  function render() {
    const T = cfg.task, two = T === 'merge' || T === 'ri';
    $('taskPick').innerHTML = N.TASKS.map(t => '<button type="button" class="sntask" role="radio" aria-checked="' + (t[0] === T) + '" data-task="' + t[0] + '"><b>' + esc(t[1]) + '</b><span>' + esc(t[2]) + '</span></button>').join('');
    $('modeHint').textContent = cfg.mode === 'try' ? 'Each step says what to do and gives a hint. Write it yourself, then open the code to compare.' : 'Each step’s code sits under its explanation.';
    $('bBox').hidden = !two;
    $('aTitle').textContent = T === 'merge' ? 'Left table (keeps its rows)' : T === 'ri' ? 'Table with the reference' : 'Table';
    $('bTitle').textContent = T === 'merge' ? 'Right table (columns come from it)' : 'Table it points to';
    const A = N.parseTable(cfg.a.head), B = N.cols(cfg.b);
    $('aCols').textContent = A.cols.length ? A.cols.length + ' column' + (A.cols.length > 1 ? 's' : '') + (A.rows.length ? ', ' + A.rows.length + ' sample row' + (A.rows.length > 1 ? 's' : '') + ' (used to suggest types, not kept)' : '') : '';
    $('bCols').textContent = B.length ? B.length + ' column' + (B.length > 1 ? 's' : '') : '';
    drawForm(); renderOut(); fill();
  }
  function renderOut() {
    const P = N.problems(cfg), errs = P.filter(p => p.sev === 'err');
    $('setupMsg').innerHTML = P.map(p => S.msg(p.sev === 'err' ? 'err' : p.sev === 'warn' ? 'warn' : 'info', esc(p.msg))).join('')
      + (errs.length ? '' : '');
    renderLearn(errs); renderAi(errs); save();
  }

  function toBlank(keep) {
    const keepPath = keep && keep.dataset && keep.dataset.k, keepVal = keepPath ? keep.value : null;
    const b = N.blank(); b.task = cfg.task; b.lib = cfg.lib; b.mode = cfg.mode;
    cfg = b; st.example = false;
    if (keepPath) set(cfg, keepPath, keepVal);
    seen = { reveal: new Set(), other: new Set(), all: false };
    render();
  }

  function init() {
    S.nav();
    const saved = store.get('cfg', null);
    if (saved) { cfg = restore(saved); st = Object.assign({ example: false }, store.get('st', {})); }
    else if (store.get('blank', false)) cfg = N.blank();
    else { cfg = window.SNIP_EX(N); st.example = true; }
    render();

    document.addEventListener('input', e => {
      const el = e.target, row = el.closest('[data-list]');
      if (row && el.dataset.f && (el.tagName === 'TEXTAREA' || el.type === 'text')) {
        const item = get(cfg, row.dataset.list)[Number(row.dataset.i)], was = row.dataset.list === 'group.measures' ? N.measureName(item) : null;
        item[el.dataset.f] = el.value;
        if (was != null) {
          const now = N.measureName(item), g = cfg.group; if (g.having.name === was) g.having.name = now; if (g.sort.name === was) g.sort.name = now; if (g.pct === was) g.pct = now;   // a renamed result stays chosen
          const names = g.measures.map(N.measureName);   // refresh the lists that offer the results, without redrawing the box being typed in
          [['group.having.name', '(all groups)'], ['group.pct', '(none)'], ['group.sort.name', '(group order)']].forEach(([k, empty]) => { const el2 = document.querySelector('select[data-k="' + k + '"]'); if (el2) el2.innerHTML = opts(names, get(cfg, k), empty); });
        }
        renderOut(); return;
      }
      if (!el.dataset.k || el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT') return;
      set(cfg, el.dataset.k, el.value);
      if (/^(a|b)\.(head|name)$/.test(el.dataset.k)) {
        if (el.dataset.k === 'a.head' && N.parseTable(el.value).rows.length) cfg.types.cols = N.typeCols(cfg);   // keep the guesses from the rows
        const t = document.activeElement; render(); if (t && t.focus) t.focus();
        return;
      }
      renderOut();
    });
    document.addEventListener('change', e => {
      const el = e.target, row = el.closest('[data-list]');
      if (el.type === 'text' || el.tagName === 'TEXTAREA') return;   // typed text was taken on input; redrawing here would move the focus the person just gave another box
      if (row && el.dataset.f) {
        if (row.dataset.list === 'types.cols') cfg.types.cols = N.typeCols(cfg);   // the list shown is the guessed one: keep it
        get(cfg, row.dataset.list)[Number(row.dataset.i)][el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
        render(); return;
      }
      if (!el.dataset.k) return;
      if (el.type === 'radio') { if (!el.checked) return; set(cfg, el.dataset.k, el.value); }
      else set(cfg, el.dataset.k, el.type === 'checkbox' ? el.checked : el.value);
      if (el.dataset.k === 'mode' || el.dataset.k === 'lib') seen = { reveal: new Set(), other: new Set(), all: false };
      if (el.dataset.k === 'group.having.name' && el.value === '') cfg.group.having = { name: '', op: '>', value: '' };
      render();
    });
    document.addEventListener('click', e => {
      const t = e.target.closest('[data-task]'), chip = e.target.closest('[data-chip]'), addB = e.target.closest('[data-add]'), del = e.target.closest('[data-del]');
      const rev = e.target.closest('[data-reveal]'), oth = e.target.closest('[data-other]');
      if (t) { cfg.task = t.dataset.task; seen = { reveal: new Set(), other: new Set(), all: false }; render(); const b = document.querySelector('[data-task="' + cfg.task + '"]'); if (b) b.focus(); return; }
      if (chip) { const a = get(cfg, chip.dataset.chip), i = a.indexOf(chip.dataset.v); if (i >= 0) a.splice(i, 1); else a.push(chip.dataset.v); render(); return; }
      if (addB) { const p = addB.dataset.add; get(cfg, p).push(p === 'group.measures' ? { col: '', fn: 'sum', name: '' } : { l: '', r: '' }); render(); return; }
      if (del) { const row = del.closest('[data-list]'); get(cfg, row.dataset.list).splice(Number(row.dataset.i), 1); render(); return; }
      if (rev) { seen.reveal.add(rev.dataset.reveal); renderLearn([]); const b = document.querySelector('[data-step="' + rev.dataset.reveal + '"] pre'); if (b) b.setAttribute('tabindex', '-1'), b.focus(); return; }
      if (oth) { const id = oth.dataset.other; if (seen.other.has(id)) seen.other.delete(id); else seen.other.add(id); renderLearn([]); const b = document.querySelector('[data-other="' + id + '"]'); if (b) b.focus(); return; }
    });
    $('taskPick').addEventListener('keydown', e => {
      if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
      const ids = N.TASKS.map(x => x[0]), i = ids.indexOf(cfg.task), d = /Right|Down/.test(e.key) ? 1 : -1;
      cfg.task = ids[(i + d + ids.length) % ids.length]; seen = { reveal: new Set(), other: new Set(), all: false }; render(); document.querySelector('[data-task="' + cfg.task + '"]').focus(); e.preventDefault();
    });
    $('showAll').addEventListener('click', () => { seen.all = true; renderLearn([]); });
    $('startOwn').addEventListener('click', () => toBlank(null));
    S.ownEntry({ isExample: () => st.example, toBlank });
    S.clearSetup({ onClear: () => { store.clear(); store.set('blank', true); st = { example: false }; cfg = N.blank(); seen = { reveal: new Set(), other: new Set(), all: false }; render(); } });
    const fileBase = () => (cfg.task === 'merge' ? 'merge_' + cfg.a.name + '_' + cfg.b.name : cfg.task === 'ri' ? 'check_' + cfg.a.name + '_' + cfg.b.name : cfg.task === 'group' ? 'group_' + cfg.a.name : 'types_' + cfg.a.name) + (cfg.lib === 'pandas' ? '' : '_pyspark');
    S.wireCopy({
      code: () => built && built.code, py: () => built && ({ name: fileBase() + '.py', text: built.code }),
      prompt: () => $('promptView').textContent, ai: () => aiOut && ({ name: fileBase() + '_copilot.py', text: aiOut.code })
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
