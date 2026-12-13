"""把 site/ 前端複製到 _site/，替換快取版本號，再產生 API。"""
import os
import shutil
import subprocess
import sys
import time

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
data, out = sys.argv[1], sys.argv[2]
if os.path.isdir(out):
    shutil.rmtree(out)
shutil.copytree(os.path.join(root, "site"), out)
ver = os.environ.get("GITHUB_SHA", "")[:8] or time.strftime("%Y%m%d%H%M")
ver = ver + "-" + time.strftime("%m%d%H%M")
for name in ("index.html", "sw.js"):
    p = os.path.join(out, name)
    s = open(p, encoding="utf-8").read().replace("__V__", ver)
    open(p, "w", encoding="utf-8").write(s)
sys.path.insert(0, root)
from crawler.build import build  # noqa: E402

st = build(data, out)
print("site ok", ver, st["latest_trading_day"], st["trading_days"], st["stocks"])
