"""把原始層（raw/）整理成靜態 JSON API（serving layer），輸出到 _site/api/v1/。

    python -m crawler.build --data ./data --out ./_site

等同書中「爬蟲 → MySQL → FastAPI」的後半段，只是把 API 事先算好放成檔案，
GitHub Pages 就能免費、免伺服器地提供查詢。
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import json
import os
import shutil
from collections import defaultdict

from .update import load_json, now_tw

KEEP_DAYS = 500  # 每檔個股輸出的最多交易日數

IND_CODE = {
    "01": "水泥工業", "02": "食品工業", "03": "塑膠工業", "04": "紡織纖維", "05": "電機機械",
    "06": "電器電纜", "08": "玻璃陶瓷", "09": "造紙工業", "10": "鋼鐵工業", "11": "橡膠工業",
    "12": "汽車工業", "14": "建材營造業", "15": "航運業", "16": "觀光餐旅", "17": "金融保險業",
    "18": "貿易百貨業", "19": "綜合", "20": "其他業", "21": "化學工業", "22": "生技醫療業",
    "23": "油電燃氣業", "24": "半導體業", "25": "電腦及週邊設備業", "26": "光電業",
    "27": "通信網路業", "28": "電子零組件業", "29": "電子通路業", "30": "資訊服務業",
    "31": "其他電子業", "32": "文化創意業", "33": "農業科技業", "34": "電子商務",
    "35": "綠能環保", "36": "數位雲端", "37": "運動休閒", "38": "居家生活", "80": "管理股票",
    "91": "存託憑證",
}


def read_csv_gz(path):
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def f(x):
    if x in (None, ""):
        return None
    try:
        return float(x)
    except ValueError:
        return None


def r2(x, n=2):
    return None if x is None else round(x, n)


def lots(x):
    return None if x is None else int(round(x / 1000))


def dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))


def list_dates(raw, name):
    p = os.path.join(raw, name)
    if not os.path.isdir(p):
        return []
    return sorted(x[:10] for x in os.listdir(p) if x.endswith(".csv.gz"))


def build(data_dir: str, out: str) -> dict:
    raw = os.path.join(data_dir, "raw")
    api = os.path.join(out, "api", "v1")
    if os.path.isdir(api):
        shutil.rmtree(api)
    os.makedirs(os.path.join(api, "stock"), exist_ok=True)

    days = sorted(set(list_dates(raw, "price_twse")) | set(list_dates(raw, "price_tpex")))
    days = days[-KEEP_DAYS:]
    if not days:
        raise SystemExit("沒有任何股價資料")

    # ---- 讀原始層 ----
    px = defaultdict(dict)       # id -> date -> row
    inst = defaultdict(dict)     # id -> date -> (f,t,d)
    marg = defaultdict(dict)     # id -> date -> (m,s)
    names, mkts = {}, {}
    breadth = []
    have = {k: set(list_dates(raw, k)) for k in
            ["price_twse", "price_tpex", "inst_twse", "inst_tpex", "margin_twse", "margin_tpex"]}
    for d in days:
        up = down = flat = 0
        for m in ("twse", "tpex"):
            if d in have[f"price_{m}"]:
                for r in read_csv_gz(os.path.join(raw, f"price_{m}", f"{d}.csv.gz")):
                    c = f(r["c"])
                    px[r["id"]][d] = (f(r["o"]), f(r["h"]), f(r["l"]), c, f(r["chg"]) or 0.0,
                                      f(r["v"]) or 0.0, f(r["val"]) or 0.0)
                    names[r["id"]] = r["name"]
                    mkts[r["id"]] = r["mkt"]
                    if c is not None and not r["id"].startswith("00"):
                        chg = f(r["chg"]) or 0
                        up += chg > 0
                        down += chg < 0
                        flat += chg == 0
            if d in have[f"inst_{m}"]:
                for r in read_csv_gz(os.path.join(raw, f"inst_{m}", f"{d}.csv.gz")):
                    inst[r["id"]][d] = (lots(f(r["f"])), lots(f(r["t"])), lots(f(r["d"])))
            if d in have[f"margin_{m}"]:
                for r in read_csv_gz(os.path.join(raw, f"margin_{m}", f"{d}.csv.gz")):
                    marg[r["id"]][d] = (int(f(r["m"]) or 0), int(f(r["s"]) or 0))
        breadth.append([d, up, down, flat])

    fund = os.path.join(raw, "fund")
    valuation = load_json(os.path.join(fund, "valuation.json"), {})
    revenue = load_json(os.path.join(fund, "revenue.json"), {})
    income = load_json(os.path.join(fund, "income.json"), {})
    company = load_json(os.path.join(fund, "company.json"), {})
    industry = load_json(os.path.join(fund, "industry.json"), {})
    last_day = days[-1]

    def ind_of(sid):
        if sid.startswith("00"):
            return "ETF"
        if sid in industry:
            return industry[sid]
        code = (company.get(sid) or {}).get("ind")
        return IND_CODE.get(code, "其他")

    # ---- 個股檔 + 選股表 ----
    rows = []
    for sid in sorted(px):
        series = px[sid]
        ds = [d for d in days if d in series and series[d][3] is not None]
        if not ds:
            continue
        # 最後一個交易日沒有這檔（下市／暫停交易）就不列入選股表
        o = [series[d][0] if series[d][0] is not None else series[d][3] for d in ds]
        h = [series[d][1] if series[d][1] is not None else series[d][3] for d in ds]
        lo = [series[d][2] if series[d][2] is not None else series[d][3] for d in ds]
        c = [series[d][3] for d in ds]
        v = [lots(series[d][5]) for d in ds]
        val = [series[d][6] for d in ds]
        fi = [inst[sid].get(d, (None, None, None)) for d in ds]
        mg = [marg[sid].get(d, (None, None)) for d in ds]
        info = company.get(sid) or {}
        rev = sorted((revenue.get(sid) or {}).items())
        inc = sorted((income.get(sid) or {}).items())
        vv = valuation.get(sid) or {}
        doc = {
            "id": sid, "name": names[sid], "market": mkts[sid], "industry": ind_of(sid),
            "full_name": info.get("full"), "listed": info.get("listed"),
            "unit": {"price": "元", "volume": "張", "institutional": "張（買賣超）",
                     "margin": "張（餘額）", "revenue": "千元", "income": "千元"},
            "dates": ds, "open": o, "high": h, "low": lo, "close": c, "volume": v,
            "foreign": [x[0] for x in fi], "trust": [x[1] for x in fi], "dealer": [x[2] for x in fi],
            "margin": [x[0] for x in mg], "short": [x[1] for x in mg],
            "valuation": {"pe": vv.get("pe"), "dividend_yield": vv.get("dy"), "pb": vv.get("pb")},
            "revenue": [[k, x[0], r2(x[1]), r2(x[2])] for k, x in rev],
            "income": [[k, x[0], x[1], x[2]] for k, x in inc],
        }
        dump(os.path.join(api, "stock", f"{sid}.json"), doc)
        # CSV 版本（試算表直接開）
        with open(os.path.join(api, "stock", f"{sid}.csv"), "w", encoding="utf-8-sig", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["日期", "開盤", "最高", "最低", "收盤", "成交量(張)", "外資(張)", "投信(張)",
                        "自營商(張)", "融資餘額(張)", "融券餘額(張)"])
            for i, d in enumerate(ds):
                w.writerow([d, o[i], h[i], lo[i], c[i], v[i], fi[i][0], fi[i][1], fi[i][2],
                            mg[i][0], mg[i][1]])

        if ds[-1] != last_day:
            continue
        last = series[last_day]
        chg = last[4]
        prev = last[3] - chg if last[3] is not None else None
        pct = r2(chg / prev * 100) if prev else None

        def ma(n):
            return r2(sum(c[-n:]) / n) if len(c) >= n else None

        def ret(n):
            return r2((c[-1] / c[-1 - n] - 1) * 100) if len(c) > n and c[-1 - n] else None

        def ssum(arr, n):
            xs = [x for x in arr[-n:] if x is not None]
            return sum(xs) if xs else None

        def streak(arr):
            s = 0
            for x in reversed(arr):
                if x is None:
                    break
                if x > 0 and s >= 0:
                    s += 1
                elif x < 0 and s <= 0:
                    s -= 1
                else:
                    break
            return s

        fo = [x[0] for x in fi]
        tr = [x[1] for x in fi]
        mm = [x[0] for x in mg]
        w52 = c[-250:]
        shares = None
        if info.get("cap") and info.get("par"):
            shares = info["cap"] / info["par"]
        mcap = r2(c[-1] * shares / 1e8, 1) if shares else None
        rv = rev[-1] if rev else None
        ic = inc[-1] if inc else None
        rows.append([
            sid, names[sid], mkts[sid], ind_of(sid), c[-1], chg, pct, v[-1],
            r2(val[-1] / 1e8, 2), ma(5), ma(20), ma(60), ret(5), ret(20), ret(60), ret(240),
            max(w52), min(w52), fo[-1], tr[-1], fi[-1][2], ssum(fo, 5), ssum(tr, 5), ssum(fo, 20),
            ssum(tr, 20), streak(fo), streak(tr), mm[-1],
            (mm[-1] - mm[-6]) if len(mm) > 5 and mm[-1] is not None and mm[-6] is not None else None,
            mg[-1][1], vv.get("pe"), vv.get("dy"), vv.get("pb"),
            rv[0] if rv else None, r2(rv[1][1]) if rv else None,
            ic[0] if ic else None, ic[1][0] if ic else None, mcap,
            int(sum(x or 0 for x in v[-20:]) / min(20, len(v))), len(c),
        ])

    fields = ["id", "name", "market", "industry", "close", "change", "change_pct", "volume",
              "value_e8", "ma5", "ma20", "ma60", "ret5", "ret20", "ret60", "ret240",
              "high_250", "low_250", "foreign", "trust", "dealer", "foreign_5d", "trust_5d",
              "foreign_20d", "trust_20d", "foreign_streak", "trust_streak", "margin",
              "margin_chg_5d", "short", "pe", "dividend_yield", "pb", "revenue_month",
              "revenue_yoy", "eps_period", "eps_ytd", "mcap_e8", "volume_avg20", "days"]
    dump(os.path.join(api, "stocks.json"), {"date": last_day, "fields": fields, "rows": rows})

    # ---- 市場總覽 ----
    taiex = load_json(os.path.join(raw, "index", "taiex.json"), {})
    tx = sorted(taiex.items())
    F = {k: i for i, k in enumerate(fields)}
    stocks_only = [r for r in rows if not r[0].startswith("00")]

    def top(key, n=15, rev_=True, pool=None):
        pool = pool if pool is not None else rows
        xs = [r for r in pool if r[F[key]] is not None]
        xs.sort(key=lambda r: r[F[key]], reverse=rev_)
        return [[r[0], r[1], r[F["close"]], r[F["change_pct"]], r[F[key]]] for r in xs[:n]]

    liquid = [r for r in stocks_only if (r[F["volume"]] or 0) >= 500]
    by_ind = defaultdict(lambda: [0.0, 0.0, 0, 0.0])
    for r in stocks_only:
        if r[F["change_pct"]] is None:
            continue
        wgt = r[F["mcap_e8"]] or 0
        g = by_ind[r[F["industry"]]]
        g[0] += r[F["change_pct"]] * wgt
        g[1] += wgt
        g[2] += 1
        g[3] += r[F["value_e8"]] or 0
    sectors = sorted(
        ([k, r2(g[0] / g[1]) if g[1] else None, g[2], r2(g[3], 1)] for k, g in by_ind.items()),
        key=lambda x: -(x[3] or 0))
    heat = sorted((r for r in stocks_only if r[F["mcap_e8"]]), key=lambda r: -r[F["mcap_e8"]])[:120]
    tot_val = sum((r[F["value_e8"]] or 0) for r in rows if r[F["market"]] == "上市")
    market = {
        "date": last_day,
        "taiex": {"dates": [k for k, _ in tx], "open": [x.get("o") for _, x in tx],
                  "high": [x.get("h") for _, x in tx], "low": [x.get("l") for _, x in tx],
                  "close": [x.get("c") for _, x in tx],
                  "value_e8": [r2((x.get("val") or 0) / 1e8, 1) for _, x in tx]},
        "breadth": breadth[-120:],
        "sectors": sectors,
        "heatmap": [[r[0], r[1], r[F["industry"]], r[F["mcap_e8"]], r[F["change_pct"]], r[F["close"]]]
                    for r in heat],
        "top": {
            "gainers": top("change_pct", pool=liquid),
            "losers": top("change_pct", rev_=False, pool=liquid),
            "value": top("value_e8"),
            "foreign_buy": top("foreign", pool=stocks_only),
            "foreign_sell": top("foreign", rev_=False, pool=stocks_only),
            "trust_buy": top("trust", pool=stocks_only),
            "trust_sell": top("trust", rev_=False, pool=stocks_only),
        },
        "fields_top": ["id", "name", "close", "change_pct", "value"],
        "listed_value_e8": r2(tot_val, 1),
    }
    dump(os.path.join(api, "market.json"), market)

    # ---- 搜尋索引（輕量） ----
    dump(os.path.join(api, "search.json"),
         [[r[0], r[1], r[2], r[3]] for r in rows])

    # ---- 資料狀態 ----
    runs = load_json(os.path.join(raw, "runs.json"), [])
    cal = load_json(os.path.join(raw, "calendar.json"), {})
    trading = sorted(have["price_twse"])
    ds_status = {}
    for k, s in have.items():
        recent = [d for d in trading[-20:]]
        ds_status[k] = {"latest": max(s) if s else None, "days": len(s),
                        "missing_recent": [d for d in recent if d not in s]}
    fund_dates = {k: v.get("date") for k, v in list(valuation.items())[:1]}
    rev_latest = max((m for x in revenue.values() for m in x), default=None)
    inc_latest = max((q for x in income.values() for q in x), default=None)
    status = {
        "generated_at": now_tw().isoformat(timespec="seconds"),
        "latest_trading_day": last_day,
        "first_day": days[0],
        "trading_days": len(days),
        "stocks": len(rows),
        "datasets": ds_status,
        "fundamentals": {"valuation_date": next(iter(fund_dates.values()), None),
                         "revenue_latest_month": rev_latest, "income_latest_period": inc_latest,
                         "companies": len(company)},
        "taiex_latest": tx[-1][0] if tx else None,
        "closed_days_recent": [d for d in cal.get("closed", []) if d >= days[max(0, len(days) - 60)]],
        "runs": [{k: r.get(k) for k in ("start", "seconds", "requests", "retries", "new_files",
                                        "errors", "notes", "mode")} | {
                     "new_files": len(r.get("new_files", [])), "errors": r.get("errors", [])[:5]}
                 for r in runs[-30:]][::-1],
    }
    dump(os.path.join(api, "status.json"), status)
    dump(os.path.join(api, "index.json"), {
        "name": "台股資料平台 靜態 API", "version": "v1", "base": "./api/v1/",
        "endpoints": {
            "status.json": "資料新鮮度、各資料集最新日期、最近 30 次排程紀錄",
            "stocks.json": "全部上市櫃股票與 ETF 最新一日的指標（選股器用），fields + rows 表格格式",
            "search.json": "[代號, 名稱, 市場, 產業] 搜尋用輕量清單",
            "market.json": "加權指數 OHLC、漲跌家數、產業漲跌、市值熱力圖、排行榜",
            "stock/{代號}.json": "個股日 K、成交量、三大法人、融資融券、估值、月營收、損益",
            "stock/{代號}.csv": "同上（日資料），UTF-8 BOM，可直接用 Excel 開",
        },
    })
    return status


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    s = build(a.data, a.out)
    print(json.dumps({k: s[k] for k in ("latest_trading_day", "trading_days", "stocks")},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
