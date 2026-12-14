"""Runs Python Snippets cases for sncoretest.js. Usage: python sn_run.py cases.json pandas|pyspark
Each case: {name, code, check}. The tables come from the CSV files next to cases.json; the snippet runs in a fresh
namespace, then `check` (a Python expression) is evaluated there and printed as JSON. A raised error is reported."""
import json, os, sys, io, contextlib, traceback
cases_path, lib = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(cases_path))
cases = json.load(open(cases_path, encoding="utf-8"))
TABLES = ["orders", "customers", "customers_dup", "regions"]
if lib == "pandas":
    import pandas as pd
    def load():
        return {t: pd.read_csv(os.path.join(here, t + ".csv"), dtype=str if t != "orders" else None) for t in TABLES}
else:
    from pyspark.sql import SparkSession
    spark = SparkSession.builder.master("local[1]").config("spark.ui.enabled", "false").config("spark.sql.shuffle.partitions", "1").getOrCreate()
    spark.sparkContext.setLogLevel("ERROR")
    frames = {t: spark.read.csv(os.path.join(here, t + ".csv"), header=True, inferSchema=True).cache() for t in TABLES}
    def load():
        return dict(frames)
out = []
for c in cases:
    ns = load()
    if lib == "pyspark":
        ns["spark"] = spark
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            exec(compile(c["code"], c["name"], "exec"), ns)
            ns["_printed"] = buf.getvalue()
            value = eval(c["check"], ns) if c.get("check") else None
        out.append({"name": c["name"], "ok": True, "value": value, "printed": buf.getvalue()[-1500:]})
    except Exception as e:
        out.append({"name": c["name"], "ok": False, "error": type(e).__name__ + ": " + str(e)[:400], "printed": buf.getvalue()[-800:], "trace": traceback.format_exc()[-600:]})
print("@@RESULT@@" + json.dumps(out, default=str))
