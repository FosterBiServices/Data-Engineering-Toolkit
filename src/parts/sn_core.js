/* Python Snippets: code for common data engineering tasks, in pandas or PySpark, written in small steps that each say
   what they do and why (owner, Dec 2026: for people "without a ton of experience but want to learn it and not always just
   be handed the answer"). No DOM here, so Node can test it: N.build(cfg) -> { title, intro, steps, mistakes, verify, code }.
   Every step has the same id in both libraries, so the page can show "the other way" next to each step. */
(function (root) {
  'use strict';
  const N = {};
  const py = s => JSON.stringify(String(s));
  const pyList = a => '[' + a.map(py).join(', ') + ']';
  const ident = s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s || '') && !/^(and|as|def|del|for|from|if|import|in|is|not|or|pass|return|with|class|lambda|None|True|False|try|while|yield)$/.test(s);
  N.ident = ident;
  N.LIBS = [['pandas', 'pandas (files on your computer, Jupyter)'], ['pyspark', 'PySpark (Databricks)']];
  N.TASKS = [
    ['merge', 'Merge two tables', 'Bring columns from one table into another by matching a key, and see what didn’t match.'],
    ['group', 'Group and aggregate', 'Totals, averages, counts and distinct counts per group, like a pivot table.'],
    ['ri', 'Check referential integrity', 'Find rows whose key points at nothing in the other table (orphans), and parents nothing uses.'],
    ['types', 'Validate data types', 'Check every value can be read as the type you expect, list the ones that can’t, and convert.']
  ];
  N.TYPES = [['text', 'Text'], ['whole', 'Whole number'], ['decimal', 'Decimal number'], ['date', 'Date'], ['datetime', 'Date and time'], ['bool', 'True / false']];
  N.FNS = [['sum', 'Sum'], ['mean', 'Average'], ['min', 'Smallest'], ['max', 'Largest'], ['median', 'Median'], ['count', 'Rows with a value'], ['size', 'Rows'], ['nunique', 'Distinct values'], ['latest', 'Value on the latest row'], ['earliest', 'Value on the earliest row']];
  const NUMERIC_FNS = ['sum', 'mean', 'median'];

  N.blank = () => ({
    lib: 'pandas', task: 'merge', mode: 'show',
    a: { name: 'df', head: '' }, b: { name: 'lookup', head: '' },
    merge: { keys: [{ l: '', r: '' }], how: 'left', bring: [], loose: true, dupes: 'stop', flag: true, out: 'merged' },
    group: { by: [], measures: [{ col: '', fn: 'sum', name: '' }], order: '', keepEmpty: true, having: { name: '', op: '>', value: '' }, sort: { name: '', desc: true }, pct: '', out: 'summary' },
    ri: { keys: [{ l: '', r: '' }], loose: true, missing: 'allow', action: 'report', unused: false },
    types: { cols: [], extra: true, action: 'report', convert: true, dayFirst: false, formats: '' },
    aiReq: '', aiKind: 'change', aiReply: ''
  });

  /* ---------- the pasted header (and optional rows) ---------- */
  const splitLine = function (line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"' && cur.trim() === '') { q = true; cur = ''; } else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur); return out.map(s => s.trim());
  };
  N.parseTable = function (text) {
    const lines = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').filter(l => l.trim() !== '');
    if (!lines.length) return { cols: [], rows: [] };
    const first = lines[0], seps = ['\t', ',', ';', '|'], sep = first.indexOf('\t') >= 0 ? '\t' : seps.slice(1).sort((x, y) => first.split(y).length - first.split(x).length)[0];
    let cols = lines.length === 1 && sep === ',' && first.split(',').length === 1 ? first.split(/\s+/) : splitLine(first, sep);
    cols = cols.map(c => c.replace(/^["']|["']$/g, '').trim()).filter(c => c !== '');
    const seen = {}; cols = cols.map(c => { seen[c] = (seen[c] || 0) + 1; return seen[c] > 1 ? c + '_' + seen[c] : c; });
    return { cols, rows: lines.slice(1, 201).map(l => splitLine(l, sep)) };
  };
  N.cols = t => N.parseTable(t && t.head).cols;
  const ID_NAME = /(^|[^a-z])(id|no|nbr|num|number|code|key|zip|postal|phone|sku|account)($|[^a-z])|(id|code|key|number)$/i;
  N.inferType = function (values, name) {
    const v = values.map(s => String(s == null ? '' : s).trim()).filter(s => s !== '' && !/^(null|nan|n\/a|na|none)$/i.test(s));
    if (!v.length) return 'text';
    const all = re => v.every(s => re.test(s));
    if (all(/^(true|false|yes|no|y|n)$/i)) return 'bool';
    if (all(/^-?\d+$/)) return v.some(s => /^-?0\d/.test(s)) || ID_NAME.test(String(name || '')) ? 'text' : 'whole';
    if (all(/^[-+(]?[$€£]?\s?-?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?\)?%?$/) && v.some(s => /\d/.test(s))) return 'decimal';
    const D = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{1,2}[ -][A-Za-z]{3,9}[ -]\d{2,4}|[A-Za-z]{3,9} \d{1,2},? \d{4})$/;
    const DT = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})[ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?( ?[AP]M)?$/i;
    if (v.every(s => D.test(s) || DT.test(s))) return v.every(s => D.test(s) || /[ T]0?0:00(:00)?$/.test(s)) ? 'date' : 'datetime';
    return 'text';
  };
  /* the types task's column list from the pasted table: keeps what the user already set, adds new columns with a guess */
  N.typeCols = function (cfg) {
    const t = N.parseTable(cfg.a.head), have = {};
    cfg.types.cols.forEach(c => { have[c.name] = c; });
    return t.cols.map((c, i) => have[c] || { name: c, type: t.rows.length ? N.inferType(t.rows.map(r => r[i]), c) : 'text', req: false, on: true });
  };

  /* ---------- problems ---------- */
  N.problems = function (cfg) {
    const R = [], add = (sev, msg) => R.push({ sev, msg });
    const A = N.cols(cfg.a), B = N.cols(cfg.b), two = cfg.task === 'merge' || cfg.task === 'ri';
    const tbl = (t, label) => {
      if (!ident(t.name)) add('err', label + ': the name in your code has to be letters, digits and underscores, not starting with a digit (for example orders).');
      if (!N.cols(t).length) add('err', label + ': paste its header row (the column names) so the page can list them.');
    };
    tbl(cfg.a, two ? (cfg.task === 'merge' ? 'Left table' : 'Table with the reference') : 'Table');
    if (two) { tbl(cfg.b, cfg.task === 'merge' ? 'Right table' : 'Table it points to'); if (cfg.a.name === cfg.b.name) add('err', 'The two tables need different names.'); }
    const inA = c => A.indexOf(c) >= 0, inB = c => B.indexOf(c) >= 0;
    const keys = (ks, lw, rw) => {
      if (!ks.length || ks.some(k => !k.l || !k.r)) add('err', 'Choose the key: which column of ' + lw + ' matches which column of ' + rw + '.');
      ks.forEach(k => { if (k.l && !inA(k.l)) add('err', k.l + ' isn’t a column of ' + lw + '.'); if (k.r && !inB(k.r)) add('err', k.r + ' isn’t a column of ' + rw + '.'); });
    };
    const outName = (n, what) => { if (!ident(n)) add('err', 'The name for ' + what + ' has to be letters, digits and underscores.'); };
    if (cfg.task === 'merge') {
      const m = cfg.merge; keys(m.keys, cfg.a.name, cfg.b.name); outName(m.out, 'the result');
      m.bring.filter(c => !inB(c)).forEach(c => add('err', c + ' isn’t a column of ' + cfg.b.name + '.'));
      if (m.out === cfg.a.name || m.out === cfg.b.name) add('info', 'The result has the same name as a table, so it replaces it. Use a new name if you want to keep the original.');
    }
    if (cfg.task === 'ri') keys(cfg.ri.keys, cfg.a.name, cfg.b.name);
    if (cfg.task === 'group') {
      const g = cfg.group; outName(g.out, 'the summary');
      g.by.filter(c => !inA(c)).forEach(c => add('err', c + ' isn’t a column of ' + cfg.a.name + '.'));
      if (!g.measures.length) add('err', 'Add at least one thing to work out.');
      const names = [];
      g.measures.forEach((m, i) => {
        const n = N.measureName(m);
        if (m.fn !== 'size' && !m.col) add('err', 'Measure ' + (i + 1) + ': choose a column.');
        else if (m.col && !inA(m.col)) add('err', 'Measure ' + (i + 1) + ': ' + m.col + ' isn’t a column of ' + cfg.a.name + '.');
        if (!ident(n)) add('err', 'Measure ' + (i + 1) + ': the name “' + n + '” has to be letters, digits and underscores.');
        if (names.indexOf(n) >= 0 || g.by.indexOf(n) >= 0) add('err', 'Two results are both called ' + n + '. Give one another name.');
        names.push(n);
      });
      if (g.measures.some(m => /latest|earliest/.test(m.fn)) && !g.order) add('err', 'Latest and earliest need a column to tell which row is latest (Order rows by).');
      if (g.order && !inA(g.order)) add('err', g.order + ' isn’t a column of ' + cfg.a.name + '.');
      [['having', g.having.name], ['sort', g.sort.name], ['pct', g.pct]].forEach(([w, n]) => { if (n && names.indexOf(n) < 0) add('err', n + ' isn’t one of the results (it was renamed or removed).'); });
      if (g.having.name && (g.having.value === '' || isNaN(Number(g.having.value)))) add('err', 'Keep only groups where: give a number to compare with.');
      if (g.pct && !/^(sum|count|size|nunique)$/.test((g.measures.find(m => N.measureName(m) === g.pct) || {}).fn)) add('warn', '% of total makes most sense for a sum or a count.');
    }
    if (cfg.task === 'types') {
      const on = N.typeCols(cfg).filter(c => c.on);
      if (!on.length) add('err', 'Tick at least one column to check.');
      if (on.some(c => c.type === 'whole') || on.some(c => c.type === 'decimal')) add('info', 'Numbers may be written with , $ € £ and spaces, and (12.50) means -12.50. Change the cleaning line in the code if your numbers look different.');
    }
    return R;
  };
  N.measureName = m => String(m.name || '').trim() || (m.fn === 'size' ? 'rows' : m.fn === 'nunique' ? 'distinct_' + (m.col || 'x') : m.fn === 'count' ? 'count_' + (m.col || 'x') : m.fn + '_' + (m.col || 'x'));

  /* ---------- shared helpers written into the code ---------- */
  const KEY_PD = ['def key_text(frame, cols, loose=True):',
    '    """The key columns as ONE text value per row, so keys of different types still match (123 and "123").',
    '    loose=True also ignores capitals and spaces around values. A row with any key column empty gets no key (NA)."""',
    '    parts = []', '    for c in cols:', '        s = frame[c]', '        if pd.api.types.is_datetime64_any_dtype(s):', '            t = s.dt.strftime("%Y-%m-%d %H:%M:%S").str.replace(" 00:00:00", "", regex=False)',
    '        else:', '            t = s.astype("string")', '            if pd.api.types.is_float_dtype(s):', '                t = t.str.replace(r"\\.0$", "", regex=True)   # 12.0 -> 12, so it matches the whole number 12',
    '        t = t.str.strip()', '        if loose:', '            t = t.str.casefold()', '        parts.append(t.replace("", pd.NA))', '    key = parts[0]', '    for p in parts[1:]:', '        key = key + "|" + p   # NA anywhere gives NA', '    return key'];
  const KEY_PS = ['def col(c):', '    """A column by its exact name, even with spaces or dots in it."""', '    return F.col("`" + c.replace("`", "``") + "`")', '',
    'def key_text(df, cols, loose=True):', '    """The key columns as ONE text value per row, so keys of different types still match (123 and "123").',
    '    loose=True also ignores capitals and spaces around values. A row with any key column empty gets null."""', '    types = dict(df.dtypes)', '    parts = []', '    for c in cols:',
    '        t = F.trim(col(c).cast("string"))', '        if types[c] in ("double", "float") or types[c].startswith("decimal"):', '            t = F.regexp_replace(t, r"\\.0+$", "")   # 12.0 -> 12, so it matches the whole number 12',
    '        if loose:', '            t = F.lower(t)', '        parts.append(F.when(t == "", None).otherwise(t))', '    joined = [parts[0]]', '    for p in parts[1:]:', '        joined += [F.lit("|"), p]',
    '    return F.concat(*joined)   # concat gives null when any part is null'];

  const step = (id, title, why, hint, code) => ({ id, title, why, hint, code });

  /* ---------- merge ---------- */
  function merge(cfg, lib) {
    const m = cfg.merge, A = cfg.a.name, B = cfg.b.name, L = m.keys.map(k => k.l), R = m.keys.map(k => k.r), out = m.out;
    const bring = m.bring.length ? m.bring.filter(c => R.indexOf(c) < 0) : N.cols(cfg.b).filter(c => R.indexOf(c) < 0);
    const how = m.how, onlyA = 'only in ' + A, onlyB = 'only in ' + B, S = [];
    const howWord = { left: 'every row of ' + A + ' stays, with the columns of ' + B + ' where the key matches', inner: 'only rows whose key is in both tables stay', outer: 'every row of both tables stays; columns are empty where there was no match' }[how];
    if (lib === 'pandas') {
      S.push(step('setup', 'Say what matches what', 'Keys and columns go in lists at the top, so the rest of the code doesn’t change when you point it at other tables. A key can be more than one column: list them in the same order on both sides.', 'Python lists: LEFT_KEYS = ["..."]', ['import pandas as pd', '', 'LEFT_KEYS = ' + pyList(L) + '    # in ' + A, 'RIGHT_KEYS = ' + pyList(R) + '   # in ' + B + ', same order', 'BRING = ' + pyList(bring) + '   # columns to take from ' + B]));
      S.push(step('keys', 'Turn the keys into comparable text', 'The most common reason a merge finds nothing is that the keys look the same but aren’t: 123 (a number) against "123" (text), "abc " with a space, or "ABC" against "abc". Making one text key per row on each side removes that. ' + (m.loose ? 'Capitals and spaces are ignored.' : 'Capitals must match exactly (untick “Ignore capitals and spaces” to keep it so).') + ' Rows with an empty key get no key, so they never match by accident: pandas would otherwise match empty to empty.', 'astype("string"), .str.strip(), .str.casefold()', KEY_PD.concat(['',
        'left = ' + A + '.assign(_key=key_text(' + A + ', LEFT_KEYS, loose=' + (m.loose ? 'True' : 'False') + '))', 'right = ' + B + '[RIGHT_KEYS + BRING].assign(_key=key_text(' + B + ', RIGHT_KEYS, loose=' + (m.loose ? 'True' : 'False') + '))',
        'right = right.rename(columns={c: f"_rk{i}" for i, c in enumerate(RIGHT_KEYS)})   # its keys, kept aside', '',
        '# Empty keys must never match each other: give each one a value no real key has', 'left["_key"] = left["_key"].fillna("\\u0000left " + pd.Series(range(len(left)), index=left.index).astype("string"))', 'right = right[right["_key"].notna()]'])));
      const dup = m.dupes === 'stop' ? ['if len(repeated):', '    raise ValueError(f"' + B + ' has {repeated[\'_key\'].nunique():,} key(s) on more than one row, which would repeat rows of ' + A + '. For example: {repeated[\'_key\'].unique()[:5].tolist()}")']
        : m.dupes === 'first' ? ['if len(repeated):', '    print(f"! {repeated[\'_key\'].nunique():,} key(s) are on more than one row of ' + B + '; the first row of each is used")', 'right = right.drop_duplicates("_key", keep="first")']
          : ['if len(repeated):', '    print(f"! {repeated[\'_key\'].nunique():,} key(s) are on more than one row of ' + B + ': rows of ' + A + ' with these keys will appear more than once")'];
      S.push(step('dupes', 'Check the right table has one row per key', 'If a key is on two rows of ' + B + ', every matching row of ' + A + ' comes out twice, and totals after the merge are wrong without any error. Checking first is the habit that prevents this. ' + { stop: 'Here the code stops and shows examples.', first: 'Here the first row of each key is used.', allow: 'Here repeats are allowed (many-to-many), with a warning.' }[m.dupes], 'duplicated(keep=False)', ['repeated = right[right["_key"].duplicated(keep=False)]'].concat(dup)));
      const fix = how === 'outer' ? ['', '# Rows only in ' + B + ' have no key of ' + A + ': take it from ' + B].concat(L.map((l, i) => out + '[' + py(l) + '] = ' + out + '[' + py(l) + '].where(' + out + '["_match"] != "right_only", ' + out + '["_rk' + i + '"])')) : [];
      S.push(step('merge', 'Merge', 'merge() puts the columns side by side for rows with the same _key: ' + howWord + '. indicator adds _match, which says where each row came from, so you can count the matches instead of guessing. suffixes renames a column of ' + B + ' that has the same name as one in ' + A + '.', 'merge(..., on="_key", how="' + how + '", indicator=...)',
        [out + ' = left.merge(right, on="_key", how=' + py(how) + ', suffixes=("", "_' + B + '"), indicator="_match")'].concat(fix)));
      S.push(step('report', 'Count what matched', 'Always look at these numbers. Rows that didn’t match are not an error to pandas, so this is the only place you find out. The examples show which keys didn’t match: check them for spaces, leading zeros or a different format.', 'value_counts()', [
        out + '["_match"] = ' + out + '["_match"].astype("string").replace({"both": "both", "left_only": ' + py(onlyA) + ', "right_only": ' + py(onlyB) + '})',
        'print(' + out + '["_match"].value_counts().to_string())', 'missed = ' + out + '.loc[' + out + '["_match"] == ' + py(onlyA) + ', LEFT_KEYS].drop_duplicates()', 'if len(missed):', '    print(f"Keys of ' + A + ' with no match in ' + B + ' ({len(missed):,}), for example:")', '    print(missed.head(5).to_string(index=False))']));
      S.push(step('tidy', 'Tidy up', 'The helper columns did their job. ' + (m.flag ? '_match stays, so you can filter on it later.' : 'Drop _match too if you don’t need it.') + ' Then look at the first rows.', 'drop(columns=...)',
        [out + ' = ' + out + '.drop(columns=["_key"] + [c for c in ' + out + '.columns if c.startswith("_rk")]' + (m.flag ? '' : ' + ["_match"]') + ')', 'print(f"' + out + ': {len(' + out + '):,} rows, {' + out + '.shape[1]} columns")', out + '.head()']));
    } else {
      S.push(step('setup', 'Say what matches what', 'Keys and columns go in lists at the top, so the rest of the code doesn’t change when you point it at other tables. A key can be more than one column: list them in the same order on both sides.', 'Python lists: LEFT_KEYS = ["..."]', ['from pyspark.sql import functions as F', '', 'LEFT_KEYS = ' + pyList(L) + '    # in ' + A, 'RIGHT_KEYS = ' + pyList(R) + '   # in ' + B + ', same order', 'BRING = ' + pyList(bring) + '   # columns to take from ' + B]));
      S.push(step('keys', 'Turn the keys into comparable text', 'The most common reason a join finds nothing is that the keys look the same but aren’t: 123 (a number) against "123" (text), "abc " with a space, or "ABC" against "abc". Making one text key per row on each side removes that. ' + (m.loose ? 'Capitals and spaces are ignored.' : 'Capitals must match exactly.') + ' In Spark an empty (null) key never equals anything, so rows without a key simply don’t match.', 'F.trim, F.lower, F.concat', KEY_PS.concat(['',
        'left = ' + A + '.withColumn("_key", key_text(' + A + ', LEFT_KEYS, loose=' + (m.loose ? 'True' : 'False') + ')).withColumn("_in_left", F.lit(True))',
        'right = (' + B + '.select(*[col(c).alias(f"_rk{i}") for i, c in enumerate(RIGHT_KEYS)], *[col(c) for c in BRING], key_text(' + B + ', RIGHT_KEYS, loose=' + (m.loose ? 'True' : 'False') + ').alias("_key"))',
        '         .filter(F.col("_key").isNotNull())', '         .withColumn("_in_right", F.lit(True)))', '',
        '# A column of ' + B + ' with the same name as one in ' + A + ' gets _' + B + ' added', 'right = right.select(*[F.col(c).alias(c + "_' + B + '") if c in left.columns and c != "_key" else F.col(c) for c in right.columns])'])));
      const dup = m.dupes === 'stop' ? ['if n_repeated:', '    raise ValueError(f"' + B + ' has {n_repeated:,} key(s) on more than one row, which would repeat rows of ' + A + '. For example: {[r[\'_key\'] for r in repeated.limit(5).collect()]}")']
        : m.dupes === 'first' ? ['if n_repeated:', '    print(f"! {n_repeated:,} key(s) are on more than one row of ' + B + '; one row of each is kept (Spark doesn\'t keep file order, so which one isn\'t fixed)")', 'right = right.dropDuplicates(["_key"])']
          : ['if n_repeated:', '    print(f"! {n_repeated:,} key(s) are on more than one row of ' + B + ': rows of ' + A + ' with these keys will appear more than once")'];
      S.push(step('dupes', 'Check the right table has one row per key', 'If a key is on two rows of ' + B + ', every matching row of ' + A + ' comes out twice, and totals after the join are wrong without any error. Checking first is the habit that prevents this. count() runs the work on the cluster, so this costs one pass over ' + B + '.', 'groupBy("_key").count()', ['repeated = right.groupBy("_key").count().filter(F.col("count") > 1)', 'n_repeated = repeated.count()'].concat(dup)));
      const fix = how === 'outer' ? L.map((l, i) => '    .withColumn(' + py(l) + ', F.coalesce(col(' + py(l) + '), F.col("_rk' + i + '")))   # rows only in ' + B + ' take its key') : [];
      S.push(step('merge', 'Join', 'join() puts the columns side by side for rows with the same _key: ' + howWord + '. The _in_left and _in_right flags say where each row came from, which becomes _match.', 'join(right, on="_key", how="' + (how === 'outer' ? 'full' : how) + '")',
        [out + ' = (left.join(right, on="_key", how=' + py(how === 'outer' ? 'full' : how) + ')', '    .withColumn("_match", F.when(F.col("_in_left") & F.col("_in_right"), "both").when(F.col("_in_left"), ' + py(onlyA) + ').otherwise(' + py(onlyB) + '))'].concat(fix, ['    )'])));
      S.push(step('report', 'Count what matched', 'Always look at these numbers. Rows that didn’t match are not an error to Spark, so this is the only place you find out. The examples show which keys didn’t match: check them for spaces, leading zeros or a different format.', 'groupBy("_match").count()', [
        out + '.groupBy("_match").count().show()', 'missed = ' + out + '.filter(F.col("_match") == ' + py(onlyA) + ').select(*[col(c) for c in LEFT_KEYS]).distinct()', 'if missed.limit(1).count():', '    print("Keys of ' + A + ' with no match in ' + B + ', for example:")', '    missed.show(5, truncate=False)']));
      S.push(step('tidy', 'Tidy up', 'The helper columns did their job. ' + (m.flag ? '_match stays, so you can filter on it later.' : 'Drop _match too if you don’t need it.') + ' Spark is lazy: nothing runs until you show, count or write, so the last line is what makes it happen.', 'drop(...)',
        [out + ' = ' + out + '.drop("_key", "_in_left", "_in_right"' + (m.flag ? '' : ', "_match"') + ', *[c for c in ' + out + '.columns if c.startswith("_rk")])', out + '.show(5, truncate=False)   # in Databricks: display(' + out + ')']));
    }
    return { title: 'Merge ' + A + ' with ' + B, intro: 'A merge (a join, in SQL and Spark) puts columns of two tables side by side wherever a key matches: like XLOOKUP, but for every column at once. The code makes the keys comparable, checks the right table has one row per key, merges, then counts what matched.', steps: S,
      mistakes: ['Keys that look equal but aren’t: number against text, spaces, capitals, leading zeros (00123 and 123 are different keys here; that’s usually right for codes).', 'A key on more than one row of the right table: rows multiply and every total after it is too big.', 'Not counting what didn’t match: a left merge never fails, it just leaves columns empty.', 'Two columns with the same name: one gets a suffix, and code that used the old name reads the wrong one.'],
      verify: ['The row count: with a left merge and one row per key in ' + B + ', ' + out + ' has exactly as many rows as ' + A + '.', 'The _match counts, and the examples of keys that didn’t match.', 'A few rows by hand: pick one key and look it up in both tables.'] };
  }

  /* ---------- group and aggregate ---------- */
  function group(cfg, lib) {
    const g = cfg.group, A = cfg.a.name, out = g.out, ms = g.measures, by = g.by;
    const numCols = Array.from(new Set(ms.filter(m => NUMERIC_FNS.indexOf(m.fn) >= 0).map(m => m.col)));
    const latest = ms.some(m => /latest|earliest/.test(m.fn)), S = [], label = f => (N.FNS.find(x => x[0] === f) || ['', f])[1].toLowerCase();
    const hv = g.having.name ? g.having : null, sortBy = g.sort.name;
    if (lib === 'pandas') {
      S.push(step('setup', 'Choose the groups', 'Every distinct combination of the GROUP_BY columns becomes one row of the result. ' + (by.length ? 'Here: one row per ' + by.join(' and ') + '.' : 'With no columns, the whole table is one group, so you get one row of totals.') + ' Starting from a copy means the original table isn’t changed.', 'a list of column names', ['import pandas as pd', '', 'GROUP_BY = ' + pyList(by), 'data = ' + A + '.copy()']));
      if (numCols.length) S.push(step('numbers', 'Make sure the numbers are numbers', 'Files often hold numbers as text ("1,250.00", "$13", "(5.00)" for -5). Summing text either fails or joins the text together. to_numeric turns each value into a number; errors="coerce" makes the ones it can’t read empty instead of stopping, so you count them and see examples rather than lose them silently.', 'pd.to_numeric(..., errors="coerce")',
        ['NUMBER_COLS = ' + pyList(numCols), 'for c in NUMBER_COLS:', '    if pd.api.types.is_numeric_dtype(data[c]):', '        continue', '    text = data[c].astype("string").str.strip()',
          '    clean = text.str.replace(r"[,$€£\\s]", "", regex=True).str.replace(r"^\\((.*)\\)$", r"-\\1", regex=True)   # (12.50) = -12.50', '    numbers = pd.to_numeric(clean, errors="coerce")', '    bad = numbers.isna() & text.notna() & (text != "")', '    if bad.any():',
          '        print(f"! {c}: {bad.sum():,} value(s) aren\'t numbers and are left out, for example {text[bad].unique()[:3].tolist()}")', '    data[c] = numbers']));
      if (latest) S.push(step('order', 'Put the rows in order', 'Latest and earliest mean “on the row with the highest / lowest ' + g.order + '”, so the rows are sorted by it first. kind="stable" keeps rows with the same ' + g.order + ' in file order.', 'sort_values(..., kind="stable")', ['data = data.sort_values(' + py(g.order) + ', kind="stable", na_position="first")']));
      const agg = ms.map(m => {
        const n = N.measureName(m), c = m.fn === 'size' ? (m.col || (N.cols(cfg.a)[0] || '')) : m.col;
        const f = m.fn === 'latest' ? 'lambda s: s.iloc[-1]' : m.fn === 'earliest' ? 'lambda s: s.iloc[0]' : py(m.fn);
        return '        ' + py(n) + ': (' + py(c) + ', ' + f + '),   # ' + label(m.fn) + (m.fn === 'size' ? '' : ' of ' + m.col);
      });
      const grp = by.length ? 'data.groupby(GROUP_BY, dropna=' + (g.keepEmpty ? 'False' : 'True') + ')' : 'data.assign(_all=1).groupby("_all")';
      S.push(step('agg', 'Group and work it out', 'groupby() splits the rows into groups; agg() works out each result per group. Each line reads: new column name: (column, what to do). ' + (by.length ? (g.keepEmpty ? 'dropna=False keeps rows whose group value is empty as their own group, so no rows vanish from the totals.' : 'Rows with an empty group value are left out (dropna=True).') : '') + ' reset_index() turns the group columns back into ordinary columns.', 'groupby(...).agg(name=(column, function))',
        [out + ' = (' + grp, '    .agg(**{'].concat(agg, ['    })', '    .reset_index(' + (by.length ? '' : 'drop=True') + '))'])));
      const after = [];
      if (hv) after.push(out + ' = ' + out + '[' + out + '[' + py(hv.name) + '] ' + hv.op + ' ' + Number(hv.value) + ']   # keep only these groups');
      if (g.pct) after.push(out + '[' + py(g.pct + '_pct') + '] = (' + out + '[' + py(g.pct) + '] / ' + out + '[' + py(g.pct) + '].sum() * 100).round(2)');
      if (sortBy) after.push(out + ' = ' + out + '.sort_values(' + py(sortBy) + ', ascending=' + (g.sort.desc ? 'False' : 'True') + ', ignore_index=True)');
      if (after.length) S.push(step('after', 'Filter, share of total, sort', 'These work on the summary, not on the original rows: ' + [hv ? 'a filter on a result (what SQL calls HAVING)' : '', g.pct ? 'each group’s share of the total' : '', sortBy ? 'the biggest first' : ''].filter(Boolean).join(', ') + '.', 'boolean filter, arithmetic on columns, sort_values', after));
      S.push(step('look', 'Check the result', 'Compare one total with the original table: the sum of a sum over all groups must equal the sum over all rows' + (hv ? ' (before the filter)' : '') + '.', 'len(), head()', ['print(f"' + out + ': {len(' + out + '):,} group(s) from {len(data):,} rows")', out + '.head(20)']));
    } else {
      S.push(step('setup', 'Choose the groups', 'Every distinct combination of the GROUP_BY columns becomes one row of the result. ' + (by.length ? 'Here: one row per ' + by.join(' and ') + '.' : 'With no columns, the whole table is one group, so you get one row of totals.'), 'a list of column names', ['from pyspark.sql import functions as F', '', 'def col(c):', '    return F.col("`" + c.replace("`", "``") + "`")   # a column by its exact name', '', 'GROUP_BY = ' + pyList(by), 'data = ' + A]));
      if (numCols.length) S.push(step('numbers', 'Make sure the numbers are numbers', 'Files often hold numbers as text ("1,250.00", "$13", "(5.00)" for -5). try_cast turns each value into a number and gives null when it can’t, instead of failing the job; counting those shows you what was left out.', 'try_cast(... as double)',
        ['NUMBER_COLS = ' + pyList(numCols), 'for c in NUMBER_COLS:', '    if dict(data.dtypes)[c] in ("int", "bigint", "double", "float", "smallint") or dict(data.dtypes)[c].startswith("decimal"):', '        continue',
          '    data = data.withColumn("_text", F.trim(col(c).cast("string"))).withColumn("_clean", F.regexp_replace(F.regexp_replace("_text", r"[,$€£\\s]", ""), r"^\\((.*)\\)$", "-$1"))   # (12.50) = -12.50', '    data = data.withColumn("_num", F.expr("try_cast(_clean as double)"))',
          '    bad = data.filter(F.col("_num").isNull() & F.col("_text").isNotNull() & (F.col("_text") != ""))', '    n_bad = bad.count()', '    if n_bad:',
          '        print(f"! {c}: {n_bad:,} value(s) aren\'t numbers and are left out, for example {[r[\'_text\'] for r in bad.select(\'_text\').limit(3).collect()]}")', '    data = data.withColumn(c, F.col("_num")).drop("_text", "_clean", "_num")']));
      const fx = m => { const c = 'col(' + py(m.col) + ')'; return { sum: 'F.sum(' + c + ')', mean: 'F.avg(' + c + ')', min: 'F.min(' + c + ')', max: 'F.max(' + c + ')', median: 'F.median(' + c + ')', count: 'F.count(' + c + ')', size: 'F.count(F.lit(1))', nunique: 'F.countDistinct(' + c + ')', latest: 'F.max_by(' + c + ', col(' + py(g.order) + '))', earliest: 'F.min_by(' + c + ', col(' + py(g.order) + '))' }[m.fn]; };
      const agg = ms.map((m, i) => '    ' + fx(m) + '.alias(' + py(N.measureName(m)) + ')' + (i < ms.length - 1 ? ',' : '') + '   # ' + label(m.fn) + (m.fn === 'size' ? '' : ' of ' + m.col));
      const head = by.length ? (g.keepEmpty ? [out + ' = data.groupBy(*[col(c) for c in GROUP_BY]).agg('] : [out + ' = (data.filter(' + by.map(c => 'col(' + py(c) + ').isNotNull()').join(' & ') + ')', '    .groupBy(*[col(c) for c in GROUP_BY]).agg(']) : [out + ' = data.agg('];
      S.push(step('agg', 'Group and work it out', 'groupBy() splits the rows into groups; agg() works out each result per group, and alias() names it. ' + (by.length ? (g.keepEmpty ? 'Spark keeps an empty (null) group value as its own group, so no rows vanish from the totals.' : 'Rows with an empty group value are filtered out first.') : '') + (latest ? ' max_by(value, ' + g.order + ') is the value on the row with the latest ' + g.order + '.' : '') + (ms.some(m => m.fn === 'median') ? ' F.median needs Spark 3.4 or later (Databricks Runtime 13+).' : ''), 'groupBy(...).agg(F.sum(...).alias(...))',
        head.concat(agg, [by.length && !g.keepEmpty ? '))' : ')'])));
      const after = [];
      if (hv) after.push(out + ' = ' + out + '.filter(F.col(' + py(hv.name) + ') ' + hv.op + ' ' + Number(hv.value) + ')   # keep only these groups');
      if (g.pct) after.push('total = ' + out + '.agg(F.sum(' + py(g.pct) + ')).first()[0]', out + ' = ' + out + '.withColumn(' + py(g.pct + '_pct') + ', F.round(F.col(' + py(g.pct) + ') / F.lit(total) * 100, 2))');
      if (sortBy) after.push(out + ' = ' + out + '.orderBy(F.col(' + py(sortBy) + ').' + (g.sort.desc ? 'desc' : 'asc') + '())');
      if (after.length) S.push(step('after', 'Filter, share of total, sort', 'These work on the summary, not on the original rows: ' + [hv ? 'a filter on a result (what SQL calls HAVING)' : '', g.pct ? 'each group’s share of the total (first() brings the one total back to Python)' : '', sortBy ? 'the biggest first' : ''].filter(Boolean).join(', ') + '.', 'filter, withColumn, orderBy', after));
      S.push(step('look', 'Check the result', 'Spark is lazy: nothing runs until you show, count or write. Compare one total with the original table: the sum of a sum over all groups must equal the sum over all rows' + (hv ? ' (before the filter)' : '') + '.', 'count(), show()', ['print(f"' + out + ': {' + out + '.count():,} group(s)")', out + '.show(20, truncate=False)   # in Databricks: display(' + out + ')']));
    }
    return { title: 'Group ' + A + (by.length ? ' by ' + by.join(', ') : ''), intro: 'Grouping turns many rows into one row per group, with results worked out from each group’s rows: the same as a pivot table or SQL GROUP BY. Decide two things: what makes a group (the columns) and what to work out (sum, count, distinct count...).', steps: S,
      mistakes: ['Summing numbers stored as text.', 'Counting rows when you meant distinct values (orders vs order lines): Rows counts every row, Distinct values counts each value once.', 'Rows with an empty group value dropping out silently (pandas does this unless dropna=False).', 'Filtering before grouping when you meant after (WHERE vs HAVING).'],
      verify: ['A grand total: the sum of a summed column over all groups equals the sum over the original rows.', 'The number of groups: is it what you expect (the number of regions, months...)?', 'One group by hand: filter the original table to it and work the number out.'] };
  }

  /* ---------- referential integrity ---------- */
  function ri(cfg, lib) {
    const r = cfg.ri, A = cfg.a.name, B = cfg.b.name, L = r.keys.map(k => k.l), R = r.keys.map(k => k.r), S = [], lo = r.loose ? 'True' : 'False';
    const missingIsOrphan = r.missing === 'orphan';
    if (lib === 'pandas') {
      S.push(step('setup', 'Say which key points where', 'Each row of ' + A + ' points at a row of ' + B + ' through ' + L.join(' + ') + ' → ' + R.join(' + ') + ' (a foreign key). Referential integrity means every one of those points at a row that exists.', 'lists of column names', ['import pandas as pd', '', 'CHILD_KEYS = ' + pyList(L) + '    # in ' + A, 'PARENT_KEYS = ' + pyList(R) + '   # in ' + B + ', same order']));
      S.push(step('keys', 'Make the keys comparable', 'The same trick as for a merge: one text key per row on each side, so a number and the same number written as text still match.' + (r.loose ? ' Capitals and spaces are ignored.' : ''), 'astype("string"), .str.strip()', KEY_PD.concat(['', 'child_key = key_text(' + A + ', CHILD_KEYS, loose=' + lo + ')', 'parent_key = key_text(' + B + ', PARENT_KEYS, loose=' + lo + ')'])));
      S.push(step('parent', 'Check the parent key is unique', 'A key in ' + B + ' should be on one row only. If it’s on two, a later merge repeats rows, so it’s worth knowing now.', 'duplicated(keep=False)', ['repeated = parent_key.notna() & parent_key.duplicated(keep=False)', 'if repeated.any():', '    print(f"! ' + B + ': {parent_key[repeated].nunique():,} key(s) are on more than one row, for example {parent_key[repeated].unique()[:5].tolist()}")']));
      S.push(step('orphans', 'Find the orphans', 'isin() asks, for each row, “is my key in this set?”. A set makes that fast even for millions of keys. ' + (missingIsOrphan ? 'Rows with no key at all count as orphans too.' : 'Rows with no key at all are counted separately: an empty reference is often allowed (an order without a salesperson).'), 'isin(set(...))', [
        'no_key = child_key.isna()', 'orphan = ' + (missingIsOrphan ? 'no_key | ~child_key.isin(set(parent_key.dropna()))' : '~no_key & ~child_key.isin(set(parent_key.dropna()))'),
        'print(f"' + A + ': {len(' + A + '):,} rows, {no_key.sum():,} with no key, {orphan.sum():,} orphan(s): key not in ' + B + '")', 'if orphan.any():', '    print("Most common missing keys (rows):")', '    print(' + A + '.loc[orphan, CHILD_KEYS].value_counts(dropna=False).head(10).to_string())']));
      const act = r.action === 'stop' ? ['if orphan.any():', '    raise ValueError(f"{orphan.sum():,} row(s) of ' + A + ' point at keys that aren\'t in ' + B + '")'] : r.action === 'split' ? [A + '_valid = ' + A + '[~orphan]', A + '_orphans = ' + A + '[orphan]', 'print(f"{len(' + A + '_valid):,} valid, {len(' + A + '_orphans):,} set aside")'] : [A + '_orphans = ' + A + '[orphan]   # look at these', A + '_orphans.head(20)'];
      S.push(step('act', { report: 'Look at the orphans', stop: 'Stop when there are orphans', split: 'Set the orphans aside' }[r.action], { report: 'Nothing is removed: you decide what to do once you know why the keys are missing (a late file, a typo, a deleted parent).', stop: 'Use this in a load that must not go on with bad references: the error stops the run with the count.', split: 'The valid rows go on; the orphans are kept in their own table so you can send them back or load them later.' }[r.action], 'boolean indexing with ~', act));
      if (r.unused) S.push(step('unused', 'Parents nothing points at', 'The other direction: rows of ' + B + ' that no row of ' + A + ' uses. Not an error, but useful (customers with no orders, products never sold).', 'isin with ~', ['unused = parent_key.notna() & ~parent_key.isin(set(child_key.dropna()))', B + '_unused = ' + B + '[unused]', 'print(f"' + B + ': {unused.sum():,} of {len(' + B + '):,} row(s) aren\'t used by ' + A + '")']));
    } else {
      S.push(step('setup', 'Say which key points where', 'Each row of ' + A + ' points at a row of ' + B + ' through ' + L.join(' + ') + ' → ' + R.join(' + ') + ' (a foreign key). Referential integrity means every one of those points at a row that exists.', 'lists of column names', ['from pyspark.sql import functions as F', '', 'CHILD_KEYS = ' + pyList(L) + '    # in ' + A, 'PARENT_KEYS = ' + pyList(R) + '   # in ' + B + ', same order']));
      S.push(step('keys', 'Make the keys comparable', 'The same trick as for a join: one text key per row on each side, so a number and the same number written as text still match.' + (r.loose ? ' Capitals and spaces are ignored.' : ''), 'F.trim, F.lower, F.concat', KEY_PS.concat(['', 'child = ' + A + '.withColumn("_key", key_text(' + A + ', CHILD_KEYS, loose=' + lo + '))', 'parents = ' + B + '.select(key_text(' + B + ', PARENT_KEYS, loose=' + lo + ').alias("_key")).filter(F.col("_key").isNotNull())'])));
      S.push(step('parent', 'Check the parent key is unique', 'A key in ' + B + ' should be on one row only. If it’s on two, a later join repeats rows. distinct() afterwards makes sure the check below can’t repeat rows either.', 'groupBy().count(), distinct()', ['repeated = parents.groupBy("_key").count().filter(F.col("count") > 1)', 'n_repeated = repeated.count()', 'if n_repeated:', '    print(f"! ' + B + ': {n_repeated:,} key(s) are on more than one row")', '    repeated.show(5, truncate=False)', 'parents = parents.distinct().withColumn("_found", F.lit(True))']));
      S.push(step('orphans', 'Find the orphans', 'A left join to the distinct parent keys marks each row _found or not, without changing the number of rows. ' + (missingIsOrphan ? 'Rows with no key at all count as orphans too.' : 'Rows with no key at all are counted separately: an empty reference is often allowed.'), 'join(..., how="left")', [
        'checked = child.join(parents, on="_key", how="left").withColumn("_orphan", ' + (missingIsOrphan ? 'F.col("_found").isNull()' : 'F.col("_key").isNotNull() & F.col("_found").isNull()') + ')',
        'counts = checked.agg(F.count(F.lit(1)).alias("rows"), F.sum(F.col("_key").isNull().cast("int")).alias("no_key"), F.sum(F.col("_orphan").cast("int")).alias("orphans")).first()',
        'print(f"' + A + ': {counts[\'rows\']:,} rows, {counts[\'no_key\'] or 0:,} with no key, {counts[\'orphans\'] or 0:,} orphan(s): key not in ' + B + '")', 'if counts["orphans"]:', '    print("Most common missing keys (rows):")', '    checked.filter("_orphan").groupBy(*[F.col("`" + c + "`") for c in CHILD_KEYS]).count().orderBy(F.desc("count")).show(10, truncate=False)']));
      const act = r.action === 'stop' ? ['if counts["orphans"]:', '    raise ValueError(f"{counts[\'orphans\']:,} row(s) of ' + A + ' point at keys that aren\'t in ' + B + '")'] : r.action === 'split' ? [A + '_valid = checked.filter(~F.col("_orphan")).drop("_key", "_found", "_orphan")', A + '_orphans = checked.filter("_orphan").drop("_key", "_found", "_orphan")'] : [A + '_orphans = checked.filter("_orphan").drop("_key", "_found", "_orphan")   # look at these', A + '_orphans.show(20, truncate=False)   # in Databricks: display(' + A + '_orphans)'];
      S.push(step('act', { report: 'Look at the orphans', stop: 'Stop when there are orphans', split: 'Set the orphans aside' }[r.action], { report: 'Nothing is removed: you decide what to do once you know why the keys are missing (a late file, a typo, a deleted parent).', stop: 'Use this in a load that must not go on with bad references: the error stops the job with the count.', split: 'The valid rows go on; the orphans are kept in their own table so you can send them back or load them later.' }[r.action], 'filter on a true/false column', act));
      if (r.unused) S.push(step('unused', 'Parents nothing points at', 'The other direction: keys of ' + B + ' that no row of ' + A + ' uses. A left_anti join keeps the rows on the left that have NO match on the right.', 'join(..., how="left_anti")', ['used = child.select("_key").filter(F.col("_key").isNotNull()).distinct()', 'unused = parents.join(used, on="_key", how="left_anti")', 'print(f"' + B + ': {unused.count():,} key(s) aren\'t used by ' + A + '")']));
    }
    return { title: 'Check ' + A + ' → ' + B, intro: 'Referential integrity: every reference points at something that exists. Here every ' + L.join(' + ') + ' in ' + A + ' should be a ' + R.join(' + ') + ' in ' + B + '. Rows that point at nothing are orphans. Databases can enforce this; files and lake tables don’t, so you check it.', steps: S,
      mistakes: ['Comparing keys of different types (number vs text), so everything looks like an orphan.', 'Treating an empty reference as an orphan when empty is allowed, or the other way round: decide which, on purpose.', 'A parent key that isn’t unique: the check passes but the next merge repeats rows.', 'Checking against an old copy of the parent table: load the parent first.'],
      verify: ['Pick one orphan key and search for it in ' + B + ' by hand (look for spaces and leading zeros).', 'Rows with no key + orphans + matched rows = all rows of ' + A + '.'] };
  }

  /* ---------- data types ---------- */
  N.DATE_FORMATS_PS = ['M/d/yyyy', 'M/d/yyyy H:mm', 'M/d/yyyy h:mm a', 'M/d/yyyy H:mm:ss', 'd-MMM-yyyy', 'MMM d, yyyy', 'MMMM d, yyyy', 'yyyyMMdd'];
  function types(cfg, lib) {
    const t = cfg.types, A = cfg.a.name, cols = N.typeCols(cfg).filter(c => c.on), S = [];
    const NAMES = { text: 'text', whole: 'a whole number', decimal: 'a number', date: 'a date', datetime: 'a date and time', bool: 'true/false' };
    const exp = cols.map(c => '    ' + (py(c.name) + ':').padEnd(Math.max.apply(null, cols.map(x => py(x.name).length)) + 1) + ' (' + py(c.type) + ', ' + (c.req ? 'True' : 'False') + '),');
    const fmts = String(t.formats || '').split(/\n|;/).map(s => s.trim()).filter(Boolean);
    if (lib === 'pandas') {
      S.push(step('setup', 'Write down what you expect', 'A data contract in one place: each column, the type it should be, and whether it may be empty. Types: text, whole, decimal, date, datetime, bool. This list is the part you’ll edit most.', 'a dict: column -> (type, required)', ['import pandas as pd', '', 'EXPECTED = {   # column: (type, required)'].concat(exp, ['}', 'DATE_FORMAT = ' + (fmts[0] ? py(fmts[0]) : 'None') + '   # None reads any common date format; "%m/%d/%Y" accepts only that one', 'DAY_FIRST = ' + (t.dayFirst ? 'True' : 'False') + '      # True: 03/04/2026 is 3 April'])));
      S.push(step('read', 'Read each value as its type', 'Files usually arrive as text, so the question is “can this value be read as a number / date…?”. Each line tries; a value that can’t be read becomes empty (errors="coerce"). Comparing with the original then finds exactly the values that failed, without stopping at the first one.', 'pd.to_numeric, pd.to_datetime(errors="coerce")', [
        'def read_as(s, kind):', '    """The column read as the expected type. A value that can\'t be read becomes missing."""', '    text = s.astype("string").str.strip().replace("", pd.NA)', '    if kind == "text":', '        return text',
        '    if kind in ("whole", "decimal"):', '        if pd.api.types.is_numeric_dtype(s):', '            n = s.astype("Float64")', '        else:', '            clean = text.str.replace(r"[,$€£\\s]", "", regex=True).str.replace(r"^\\((.*)\\)$", r"-\\1", regex=True)   # (12.50) = -12.50',
        '            n = pd.to_numeric(clean, errors="coerce").astype("Float64")', '        if kind == "whole":', '            n = n.where(n.isna() | (n % 1 == 0))   # 2.5 isn\'t a whole number', '            return n.round().astype("Int64")', '        return n',
        '    if kind in ("date", "datetime"):', '        if pd.api.types.is_datetime64_any_dtype(s):', '            d = s', '        else:', '            fmt = DATE_FORMAT or ("mixed" if int(pd.__version__.split(".")[0]) >= 2 else None)   # mixed: each value read on its own',
        '            d = pd.to_datetime(text, errors="coerce", format=fmt, dayfirst=DAY_FIRST)', '        return d.dt.normalize() if kind == "date" else d',
        '    if kind == "bool":', '        words = {"true": True, "yes": True, "y": True, "1": True, "t": True, "false": False, "no": False, "n": False, "0": False, "f": False}', '        return text.str.casefold().map(words).astype("boolean")',
        '    raise ValueError(f"Unknown type {kind!r}")']));
      S.push(step('check', 'Check every column and count the failures', 'For each column: values that are there but couldn’t be read, and empty values where the column is required. The report has one row per column, with examples and their index so you can find them. ' + (t.extra ? 'Columns you didn’t list are named too: a new column in a file is worth knowing about.' : ''), 'boolean masks, pd.DataFrame(list of dicts)', [
        'report, typed = [], {}', 'problems = pd.Series("", index=' + A + '.index)', 'for c, (kind, required) in EXPECTED.items():', '    if c not in ' + A + '.columns:',
        '        report.append({"column": c, "expected": kind, "stored_as": "(missing)", "values": 0, "not_readable": 0, "empty_but_required": 0, "examples": "the column isn\'t there"})', '        continue',
        '    raw = ' + A + '[c].astype("string").str.strip().replace("", pd.NA)', '    value = read_as(' + A + '[c], kind)', '    wrong = raw.notna() & value.isna()', '    empty = raw.isna() if required else pd.Series(False, index=' + A + '.index)',
        '    report.append({"column": c, "expected": kind, "stored_as": str(' + A + '[c].dtype), "values": int(raw.notna().sum()), "not_readable": int(wrong.sum()), "empty_but_required": int(empty.sum()),',
        '                   "examples": ", ".join(f"[{i}] {v}" for i, v in raw[wrong].head(5).items())})', '    problems[wrong] += c + ": not " + {' + Object.keys(NAMES).map(k => py(k) + ': ' + py(NAMES[k])).join(', ') + '}[kind] + "; "',
        '    problems[empty] += c + ": empty; "', '    typed[c] = value', 'report = pd.DataFrame(report)', 'bad_rows = problems != ""', 'print(report.to_string(index=False))', 'print(f"{bad_rows.sum():,} of {len(' + A + '):,} row(s) have a problem")'].concat(t.extra ? ['extra = [c for c in ' + A + '.columns if c not in EXPECTED]', 'if extra:', '    print(f"Columns not in EXPECTED: {extra}")'] : [])));
      const base = t.convert ? A + '.assign(**typed)' : A, act = [];
      if (t.convert) act.push(A + '_typed = ' + base + '   # every checked column as its type; values that couldn\'t be read are empty');
      if (t.action === 'stop') act.push('if bad_rows.any():', '    raise ValueError(f"{bad_rows.sum():,} row(s) don\'t match the expected types; see the report above")');
      if (t.action === 'split') act.push(A + '_good = ' + (t.convert ? A + '_typed' : A) + '[~bad_rows]', A + '_rejects = ' + A + '[bad_rows].assign(_problems=problems[bad_rows].str.rstrip("; "))', 'print(f"{len(' + A + '_good):,} good, {len(' + A + '_rejects):,} set aside with the reason in _problems")');
      if (t.action === 'report') act.push(A + '[bad_rows].assign(_problems=problems[bad_rows].str.rstrip("; ")).head(20)   # the rows with problems');
      S.push(step('act', t.action === 'split' ? 'Keep the good rows, set the rest aside' : t.action === 'stop' ? 'Stop when anything fails' : 'Look at the rows with problems', (t.convert ? 'Converting means later code can do sums and date arithmetic without surprises. ' : '') + { report: 'Nothing is removed: read the report and the examples first.', stop: 'For a load that must not go on with bad data.', split: 'The good rows go on; rejects keep their original text and a _problems column saying why.' }[t.action], 'assign(**dict), boolean indexing', act));
    } else {
      const fm = (fmts.length ? fmts : N.DATE_FORMATS_PS).map(f => t.dayFirst ? f.replace(/^M\/d/, 'd/M') : f);
      S.push(step('setup', 'Write down what you expect', 'A data contract in one place: each column, the type it should be, and whether it may be empty. Types: text, whole, decimal, date, datetime, bool. This list is the part you’ll edit most.', 'a dict: column -> (type, required)', ['from pyspark.sql import functions as F', '', 'def col(c):', '    return F.col("`" + c.replace("`", "``") + "`")   # a column by its exact name', '', 'EXPECTED = {   # column: (type, required)'].concat(exp, ['}', 'DATE_FORMATS = ' + pyList(fm) + '   # tried in order after yyyy-MM-dd' + (t.dayFirst ? ' (day first)' : '')])));
      S.push(step('read', 'Read each value as its type', 'Files usually arrive as text, so the question is “can this value be read as a number / date…?”. try_cast and try_to_timestamp give null instead of failing the job (Databricks Runtime 13.3+), so comparing with the original finds exactly the values that failed. Each check adds two helper columns: _raw<i> (the text) and _val<i> (the value).', 'F.expr("try_cast(... as ...)"), try_to_timestamp', [
        'def read_as(df, i, c, kind):', '    """Adds _raw<i> (the value as trimmed text) and _val<i> (read as the type, null when it can\'t be)."""', '    text = F.trim(col(c).cast("string"))', '    df = df.withColumn(f"_raw{i}", F.when(text == "", None).otherwise(text))', '    raw = F.col(f"_raw{i}")',
        '    if kind == "text":', '        return df.withColumn(f"_val{i}", raw)', '    if kind in ("whole", "decimal"):', '        df = df.withColumn(f"_cl{i}", F.regexp_replace(F.regexp_replace(raw, r"[,$€£\\s]", ""), r"^\\((.*)\\)$", "-$1"))   # (12.50) = -12.50',
        '        num = F.expr(f"try_cast(_cl{i} as decimal(38,10))")', '        value = F.when(num == F.floor(num), num.cast("bigint")) if kind == "whole" else num.cast("double")', '        return df.withColumn(f"_val{i}", value).drop(f"_cl{i}")',
        '    if kind in ("date", "datetime"):', '        ts = F.coalesce(F.expr(f"try_cast(_raw{i} as timestamp)"), *[F.expr(f"try_to_timestamp(_raw{i}, \'{f}\')") for f in DATE_FORMATS])', '        return df.withColumn(f"_val{i}", F.to_date(ts) if kind == "date" else ts)',
        '    if kind == "bool":', '        low = F.lower(raw)', '        return df.withColumn(f"_val{i}", F.when(low.isin("true", "yes", "y", "1", "t"), True).when(low.isin("false", "no", "n", "0", "f"), False))', '    raise ValueError(f"Unknown type {kind!r}")']));
      S.push(step('check', 'Check every column and count the failures', 'All the counts come from ONE pass over the data (one agg), which matters on big tables. For each column: values that are there but couldn’t be read, and empty values where the column is required, with up to 5 examples.' + (t.extra ? ' Columns you didn’t list are named too.' : ''), 'F.sum(condition.cast("int")) in one agg()', [
        'NAMES = {' + Object.keys(NAMES).map(k => py(k) + ': ' + py(NAMES[k])).join(', ') + '}', 'here = [(i, c, kind, req) for i, (c, (kind, req)) in enumerate(EXPECTED.items()) if c in ' + A + '.columns]',
        'for c in EXPECTED:', '    if c not in ' + A + '.columns:', '        print(f"! {c}: the column isn\'t there")', 'checked = ' + A, 'for i, c, kind, req in here:', '    checked = read_as(checked, i, c, kind)',
        'wrong = {i: F.col(f"_raw{i}").isNotNull() & F.col(f"_val{i}").isNull() for i, c, kind, req in here}', 'empty = {i: (F.col(f"_raw{i}").isNull() if req else F.lit(False)) for i, c, kind, req in here}',
        'checked = checked.withColumn("_problems", F.concat_ws("; ", *[F.when(wrong[i], F.lit(f"{c}: not {NAMES[kind]}")) for i, c, kind, req in here], *[F.when(empty[i], F.lit(f"{c}: empty")) for i, c, kind, req in here]))',
        'counts = checked.agg(F.count(F.lit(1)).alias("rows"), F.sum((F.col("_problems") != "").cast("int")).alias("bad"), *[F.sum(wrong[i].cast("int")).alias(f"w{i}") for i, c, kind, req in here], *[F.sum(empty[i].cast("int")).alias(f"e{i}") for i, c, kind, req in here]).first()',
        'for i, c, kind, req in here:', '    examples = [r[0] for r in checked.filter(wrong[i]).select(f"_raw{i}").limit(5).collect()] if counts[f"w{i}"] else []',
        '    print(f"{c:<20} {kind:<9} stored as {dict(' + A + '.dtypes)[c]:<10} not readable: {counts[f\'w{i}\'] or 0:,}  empty but required: {counts[f\'e{i}\'] or 0:,}  {examples}")',
        'print(f"{counts[\'bad\'] or 0:,} of {counts[\'rows\']:,} row(s) have a problem")'].concat(t.extra ? ['extra = [c for c in ' + A + '.columns if c not in EXPECTED]', 'if extra:', '    print(f"Columns not in EXPECTED: {extra}")'] : [])));
      const act = [], helpers = '[c for c in checked.columns if c.startswith(("_raw", "_val"))]';
      if (t.convert) act.push('position = {c: i for i, c, kind, req in here}', A + '_typed = checked.select(*[F.col(f"_val{position[c]}").alias(c) if c in position else col(c) for c in ' + A + '.columns], "_problems")');
      if (t.action === 'stop') act.push('if counts["bad"]:', '    raise ValueError(f"{counts[\'bad\']:,} row(s) don\'t match the expected types; see the counts above")');
      if (t.action === 'split') act.push('source = ' + (t.convert ? A + '_typed' : 'checked.drop(*' + helpers + ')'), A + '_good = source.filter(F.col("_problems") == "").drop("_problems")', A + '_rejects = checked.filter(F.col("_problems") != "").drop(*' + helpers + ')   # original text + _problems');
      if (t.action === 'report') act.push('checked.filter(F.col("_problems") != "").select(*[col(c) for c in ' + A + '.columns], "_problems").show(20, truncate=False)   # the rows with problems');
      if (t.convert && t.action !== 'split') act.push(A + '_typed = ' + A + '_typed.drop("_problems")');
      S.push(step('act', t.action === 'split' ? 'Keep the good rows, set the rest aside' : t.action === 'stop' ? 'Stop when anything fails' : 'Look at the rows with problems', (t.convert ? 'Converting means later code can do sums and date arithmetic without surprises: ' + A + '_typed has the same columns, each as its type. ' : '') + { report: 'Nothing is removed: read the counts and the examples first.', stop: 'For a load that must not go on with bad data.', split: 'The good rows go on; rejects keep their original text and a _problems column saying why.' }[t.action], 'select with alias, filter', act));
    }
    return { title: 'Validate the types in ' + A, intro: 'Checks that each value can be read as the type you expect, before anything relies on it. A column that should be numbers but holds “N/A”, a date written 31/12/2026 in a month-first file, an id with a letter in it: you find them here, with examples, instead of as a wrong total later.', steps: S,
      mistakes: ['Letting the reader guess types: one odd value turns a whole number column into text, or a date column into strings.', 'Converting with errors="raise" (or cast in Spark): the first bad value stops everything, and you never see the rest.', 'Converting without counting: errors="coerce" or try_cast make bad values empty silently unless you compare with the original.', 'Day and month swapped: 03/04/2026 reads fine both ways, so set the order on purpose.', 'Ids as numbers: 00123 becomes 123. Keep codes as text.', lib === 'pandas' ? 'pandas read_csv turns N/A, NA, null and a few other words into empty by itself, so they never show up as “not readable”. Read with keep_default_na=False to see them.' : 'Letting Spark infer the schema (inferSchema=True): it reads the whole file twice and still guesses. Read as text and convert here, or give a schema.'],
      verify: ['The report: every column with not_readable 0, or examples you understand.', 'The typed table’s types (df.dtypes / df.printSchema()).', 'A sum or a date range on the typed table that you can compare with the source.'] };
  }

  const GEN = { merge, group, ri, types };
  N.build = function (cfg, libOverride) {
    const lib = libOverride || cfg.lib, b = GEN[cfg.task](cfg, lib);
    const W = 100, line = s => '# ' + s;
    const wrap = text => { const out = []; let cur = ''; String(text).split(/\s+/).forEach(w => { if ((cur + ' ' + w).trim().length > W - 2) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }); if (cur) out.push(cur); return out; };
    const code = [line(b.title + ' (' + (lib === 'pandas' ? 'pandas' : 'PySpark') + '), from the Foster BI Python Snippets page')].concat(wrap(b.intro).map(line), ['']);
    b.steps.forEach((s, i) => { code.push('# ' + (i + 1) + '. ' + s.title, ...wrap(s.why).map(line), ...s.code, ''); });
    b.code = code.join('\n').replace(/\n+$/, '\n'); b.lib = lib;
    return b;
  };

  /* ---------- Copilot: explain or change the snippet ---------- */
  N.aiPrompt = function (cfg) {
    const b = N.build(cfg), lib = cfg.lib === 'pandas' ? 'pandas' : 'PySpark', two = cfg.task === 'merge' || cfg.task === 'ri';
    const tables = [cfg.a].concat(two ? [cfg.b] : []).map(t => '- ' + t.name + ': ' + N.cols(t).join(', '));
    if (cfg.aiKind === 'explain') return ['TASK', 'Explain the ' + lib + ' code below to someone learning data engineering. Go step by step: what each line does, why it is written that way, and one thing that commonly goes wrong. ' + (cfg.aiReq.trim() ? 'They especially asked: ' + cfg.aiReq.trim() : ''), 'Then give a short exercise they can try on their own data to check they understood, without the answer.', '',
      'CONTEXT', 'Library: ' + lib + '. Tables (name: columns):', ...tables, '', 'STARTING POINT (the code to explain)', b.code, 'RULES', '- Plain words; define any term the first time you use it.', '- Don’t rewrite the code unless asked.', '', 'REPLY FORMAT (template)', '@@@ EXPLANATION @@@', '<step by step>', '@@@ EXERCISE @@@', '<one exercise, no answer>'].join('\n');
    return ['TASK', 'Change the ' + lib + ' code below so that it also does this: ' + (cfg.aiReq.trim() || '<describe the change>'), '', 'CONTEXT', 'Library: ' + lib + '. Tables (name: columns):', ...tables, '', 'STARTING POINT (the code to change)', b.code,
      'RULES', '- Keep the structure: numbered comment steps, each explaining what and why in plain words. Add new steps the same way.', '- Keep the table and variable names.', '- Only ' + (cfg.lib === 'pandas' ? 'pandas, numpy and the Python standard library (re, datetime, math)' : 'pyspark (functions as F, Window, types)') + '. No installs, no reading or writing files, no network.', '- Every column you use must be one of the columns listed above or made earlier in the code.', '',
      'REPLY FORMAT (template)', '@@@ CODE @@@', '<the whole changed code>', '@@@ WHAT CHANGED @@@', '<one line per change, and why>'].join('\n');
  };
  const FORBID = /\b(import\s+(os|sys|subprocess|shutil|socket|requests|urllib|http|pathlib|glob|pickle)\b|from\s+(os|sys|subprocess|shutil|socket|requests|urllib|http|pathlib|glob|pickle)\b|open\s*\(|eval\s*\(|exec\s*\(|__\w+__|pip\s+install|to_csv|to_excel|to_parquet|\.write\b|saveAsTable|dbutils)/;
  N.aiParse = function (reply, cfg, parseBlocks, fields) {
    const blocks = parseBlocks(reply), code = blocks.find(b => b.tag === 'CODE'), what = blocks.find(b => b.tag === 'WHAT CHANGED');
    if (!code || !code.body.trim() || /<the whole changed code>/.test(code.body)) return { err: 'No @@@ CODE @@@ block with code in it was found. Paste Copilot’s whole reply.' };
    const body = code.body.replace(/^\n+|\s+$/g, ''), warn = [];
    body.split('\n').forEach((l, i) => { const m = FORBID.exec(l.replace(/#.*$/, '')); if (m) warn.push('Line ' + (i + 1) + ' uses ' + m[0].trim() + ', which the snippet shouldn’t need. Read it before you run it.'); });
    if (cfg.lib === 'pyspark' && /\bimport pandas\b/.test(body)) warn.push('It imports pandas in PySpark code: that brings the data onto one machine. Check it’s meant.');
    if (/\t/.test(body)) warn.push('It has tab characters: Python mixes them badly with spaces.');
    const known = new Set(N.cols(cfg.a).concat(N.cols(cfg.b))), used = new Set();
    (body.match(/\[\s*"([^"]+)"\s*\]|col\(\s*"([^"]+)"\s*\)/g) || []).forEach(x => used.add(/"([^"]+)"/.exec(x)[1]));
    const esc = c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const made = c => new RegExp('\\[\\s*"' + esc(c) + '"\\s*\\]\\s*=(?!=)|alias\\(\\s*"' + esc(c) + '"|withColumn\\(\\s*"' + esc(c) + '"|"' + esc(c) + '"\\s*:\\s*\\(').test(body);
    const unknown = Array.from(used).filter(c => !known.has(c) && !/^_/.test(c) && !made(c));
    return { code: body + '\n', changed: what ? what.body.trim() : '', warn, unknown: unknown.slice(0, 8) };
  };

  root.SNIP = N;
  if (typeof module !== 'undefined') module.exports = N;
})(typeof window !== 'undefined' ? window : globalThis);
