"""Playwright 檢查：桌機＋iPhone（Chromium 與 WebKit），每頁截圖、收集 console 錯誤、檢查關鍵元素。

    python qa/shots.py <base_url> <out_dir>
"""
import json
import sys
import time

from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip("/") + "/"
OUT = sys.argv[2]
PAGES = [
    ("home", "#/", ["#tx-chart canvas", "#heat a", "#sectors .sec", "#rk tbody tr"]),
    ("stock2330", "#/s/2330", ["#k-chart canvas", "#i-chart canvas", "#m-chart canvas", "#recent tbody tr"]),
    ("stock6488", "#/s/6488", ["#k-chart canvas", "#recent tbody tr"]),
    ("etf0050", "#/s/0050", ["#k-chart canvas"]),
    ("screener", "#/screener", ["#res tbody tr"]),
    ("screener_preset", "#/screener?fsmin=3&vmin=500&etf=stock&sort=foreign_5d", ["#res tbody tr"]),
    ("watch", "#/watch", ["#wt tbody tr"]),
    ("api", "#/api", [".ep"]),
    ("status", "#/status", [".tbl tbody tr"]),
]
results = []
with sync_playwright() as p:
    for engine in ("chromium", "webkit"):
        browser = getattr(p, engine).launch()
        for dev in ("desktop", "iphone"):
            if dev == "iphone":
                ctx = browser.new_context(**{k: v for k, v in p.devices["iPhone 14 Pro"].items()
                                             if k != "default_browser_type"}, locale="zh-TW")
            else:
                ctx = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-TW")
            page = ctx.new_page()
            errs = []
            page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errs.append(str(e)))
            for name, hash_, sels in PAGES:
                errs.clear()
                t0 = time.time()
                page.goto(BASE + hash_, wait_until="networkidle")
                ok = {}
                for s in sels:
                    try:
                        page.wait_for_selector(s, timeout=15000)
                        ok[s] = page.locator(s).count()
                    except Exception:  # noqa: BLE001
                        ok[s] = 0
                page.wait_for_timeout(700)
                # 水平捲動檢查（手機版不能整頁左右滑）
                overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                shot = f"{OUT}/{engine}_{dev}_{name}.png"
                page.screenshot(path=shot, full_page=(name != "screener"))
                results.append(dict(engine=engine, dev=dev, page=name, ms=int((time.time() - t0) * 1000),
                                    found=ok, errors=list(errs), overflow_px=overflow))
            ctx.close()
        browser.close()
json.dump(results, open(f"{OUT}/results.json", "w"), ensure_ascii=False, indent=1)
bad = [r for r in results if r["errors"] or any(v == 0 for v in r["found"].values()) or r["overflow_px"] > 0]
for r in results:
    print(r["engine"], r["dev"], r["page"], r["ms"], "ms", "missing:" + ",".join(k for k, v in r["found"].items() if v == 0) if any(v == 0 for v in r["found"].values()) else "ok",
          "overflow" if r["overflow_px"] > 0 else "", r["errors"][:2])
print(f"TOTAL {len(results)} page-loads, problems {len(bad)}")
