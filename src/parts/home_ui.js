/* Home page: the tool cards and Clear all pages. */
(function () {
  const S = window.DE_SUITE;
  const TOOLS = [
    { file: 'adf-pipeline-generator.html', name: 'ADF Pipeline Generator', text: 'Describe a load and get the pipeline JSON, datasets, supporting SQL, trigger and build steps: full, watermark incremental, merge, SCD Type 2 or file landing. Or paste any pipeline’s JSON to get it checked, or to change it and review every change.', tags: [['No AI needed', ''], ['Copilot optional', 'ai']] },
    { file: 'python-notebook-generator.html', name: 'Python Notebook Generator', text: 'For Databricks: bronze, silver and gold PySpark notebooks, from your columns, key, quality rules and metrics, with the ADF activity settings and SQL checks to run afterwards.', tags: [['No AI needed', ''], ['Copilot optional', 'ai']] }
    , { file: 'python-script-generator.html', name: 'Python Script Generator', text: 'A pandas script for one file: read CSV, Excel, Parquet or the tables in a PDF export, rename and type the columns, filter, remove duplicates, look up from a second file, check the values, summarize and write the result. As a Jupyter notebook or a .py script that runs on your own computer.', tags: [['No AI needed', ''], ['Copilot optional', 'ai']] }
    , { file: 'data-notebook.html', name: 'Data Notebook', text: 'Open a CSV, an Excel workbook, a Parquet file or a Delta table folder and work through it like a notebook with no code: add steps one under another (show rows, filter, choose columns, check every column, summarize, check a key, notes), each with its result below it. Fix what the checks find on the page (trim, make numbers and dates, remove duplicates, rename, look up from another file and more), then download the result as CSV or Excel. Nothing to install, and the file never leaves your computer.', tags: [['No AI needed', ''], ['Nothing installed', '']] }
    , { file: 'python-snippets.html', name: 'Python Snippets', text: 'Learn the code for common data engineering tasks, in pandas or PySpark: merge two tables, group and aggregate, check referential integrity, validate data types. Each snippet comes in small steps that say what each part does and why, with common mistakes and how to check the result. Try each step yourself first if you like.', tags: [['No AI needed', ''], ['Copilot optional', ''], ['For learning', '']] }
  ];
  S.$('tools').innerHTML = TOOLS.map(t => '<a class="card" href="' + t.file + '"><h3>' + S.esc(t.name) + '</h3><p>' + S.esc(t.text) + '</p><span class="tags">' + t.tags.map(g => '<span class="tag ' + g[1] + '">' + S.esc(g[0]) + '</span>').join('') + '</span></a>').join('');
  let armed = false;
  S.$('clearAllHome').addEventListener('click', e => {
    if (!armed) { armed = true; e.target.textContent = 'Select again to clear every tool'; return; }
    S.clearAll(); armed = false; e.target.textContent = 'Clear all pages'; S.$('homeMsg').innerHTML = S.msg('ok', 'Every tool was cleared.');
  });
})();
