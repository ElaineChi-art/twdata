"""抽查資料正確性：線上 API 的數字 vs 官方「另一支」端點（逐檔月報、OpenAPI）。

    python qa/verify.py https://elainechi-art.github.io/twdata/
"""
import json
import sys
import time
import urllib.request

BASE = sys.argv[1].rstrip("/") + "/api/v1/"
UA = {"User-Agent": "Mozilla/5.0"}


def get(url):
    time.sleep(3)
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60))


def n(s):
    return float(str(s).replace(",", ""))


checks, fails = 0, []


def cmp(label, ours, official, tol=1e-6):
    global checks
    checks += 1
    ok = ours is not None and abs(ours - official) <= tol
    print(("✓" if ok else "✗"), label, "ours=", ours, "official=", official)
    if not ok:
        fails.append(label)


# 1) 上市：證交所逐檔月報 STOCK_DAY（與爬蟲用的 MI_INDEX 不同端點）
for sid in ["2330", "2317", "0050", "2881"]:
    d = json.load(urllib.request.urlopen(BASE + f"stock/{sid}.json"))
    month = d["dates"][-1][:7].replace("-", "") + "01"
    off = get(f"https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date={month}&stockNo={sid}&response=json")
    for row in off["data"][-3:]:
        y, m, dd = row[0].split("/")
        iso = f"{int(y) + 1911}-{m}-{dd}"
        if iso not in d["dates"]:
            print("✗ 缺日期", sid, iso)
            fails.append(f"{sid} {iso} missing")
            continue
        i = d["dates"].index(iso)
        cmp(f"上市 {sid} {iso} 收盤", d["close"][i], n(row[6]))
        cmp(f"上市 {sid} {iso} 開盤", d["open"][i], n(row[3]))
        cmp(f"上市 {sid} {iso} 成交量(張)", d["volume"][i], round(n(row[1]) / 1000), tol=1)

# 2) 上櫃：櫃買 OpenAPI 最新收盤（與爬蟲用的 dailyQuotes 不同端點）
otc = {r["SecuritiesCompanyCode"]: r for r in get("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes")}
for sid in ["6488", "8069", "5347", "3105"]:
    d = json.load(urllib.request.urlopen(BASE + f"stock/{sid}.json"))
    r = otc.get(sid)
    if not r:
        print("? 官方 OpenAPI 無", sid)
        continue
    roc = r["Date"]
    iso = f"{int(roc[:3]) + 1911}-{roc[3:5]}-{roc[5:7]}"
    i = d["dates"].index(iso)
    cmp(f"上櫃 {sid} {iso} 收盤", d["close"][i], n(r["Close"]))
    cmp(f"上櫃 {sid} {iso} 成交量(張)", d["volume"][i], round(n(r["TradingShares"]) / 1000), tol=1)

# 3) 三大法人：證交所 T86 依產業別查詢（selectType=24 半導體，不同查詢參數）
s = json.load(urllib.request.urlopen(BASE + "stocks.json"))
F = {k: i for i, k in enumerate(s["fields"])}
day = s["date"].replace("-", "")
t86 = get(f"https://www.twse.com.tw/rwd/zh/fund/T86?date={day}&selectType=24&response=json")
f = t86["fields"]
rows = {r[0].strip(): r for r in t86["data"]}
for sid in ["2330", "2303", "2454"]:
    r = rows[sid]
    fo = n(r[f.index("外陸資買賣超股數(不含外資自營商)")]) + n(r[f.index("外資自營商買賣超股數")])
    row = next(x for x in s["rows"] if x[0] == sid)
    cmp(f"法人 {sid} {s['date']} 外資(張)", row[F["foreign"]], round(fo / 1000), tol=1)
    cmp(f"法人 {sid} {s['date']} 投信(張)", row[F["trust"]], round(n(r[f.index("投信買賣超股數")]) / 1000), tol=1)

# 4) 加權指數：證交所 OpenAPI 每日收盤行情（FMTQIK 本月）
m = json.load(urllib.request.urlopen(BASE + "market.json"))
fm = get(f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date={day[:6]}01&response=json")
for row in fm["data"][-2:]:
    y, mm, dd = row[0].split("/")
    iso = f"{int(y) + 1911}-{mm}-{dd}"
    i = m["taiex"]["dates"].index(iso)
    cmp(f"加權指數 {iso} 收盤", m["taiex"]["close"][i], n(row[4]), tol=0.005)

print(f"\n共 {checks} 項比對，失敗 {len(fails)}：{fails}")
