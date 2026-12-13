"""PWA 檢查：manifest、Service Worker、離線重新整理、noindex。  python qa/pwa.py <url>"""
import json
import sys

from playwright.sync_api import sync_playwright

URL = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context()
    pg = ctx.new_page()
    pg.goto(URL, wait_until="networkidle")
    robots = pg.locator('meta[name=robots]').get_attribute("content")
    man_href = pg.locator('link[rel=manifest]').get_attribute("href")
    man = pg.evaluate(f"fetch('{man_href}').then(r=>r.json())")
    sw = pg.evaluate("navigator.serviceWorker.ready.then(r=>!!r.active)")
    pg.reload(wait_until="networkidle")
    pg.goto(URL + "#/s/2330", wait_until="networkidle")
    pg.wait_for_selector("#k-chart canvas")
    controlled = pg.evaluate("!!navigator.serviceWorker.controller")
    ctx.set_offline(True)
    pg.goto(URL + "#/", wait_until="load")
    try:
        pg.wait_for_selector("#tx-chart canvas", timeout=8000)
        offline_home = True
    except Exception:  # noqa: BLE001
        offline_home = False
    pg.goto(URL + "#/s/2330", wait_until="load")
    try:
        pg.wait_for_selector("#k-chart canvas", timeout=8000)
        offline_stock = True
    except Exception:  # noqa: BLE001
        offline_stock = False
    icons = [i["sizes"] for i in man.get("icons", [])]
    print(json.dumps(dict(robots=robots, name=man.get("name"), display=man.get("display"), icons=icons,
                          sw_active=sw, controlled=controlled, offline_home=offline_home,
                          offline_stock_visited=offline_stock), ensure_ascii=False))
    b.close()
