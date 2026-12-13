"""每日更新：補齊最近 N 天缺的原始資料，寫進 data 目錄（raw layer）。

    python -m crawler.update --data ./data --days 10            # 每日排程
    python -m crawler.update --data ./data --days 400 --max-requests 700   # 第一次回補

原始層 raw/ 只放「網站回傳、清理過」的資料，一天一個檔（csv.gz），
重跑不會重複抓已經有的日期（冪等），抓不到的日期下次排程自動補。
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import io
import json
import os
import sys
import time
import traceback
from collections import defaultdict

from . import sources as S

TW = dt.timezone(dt.timedelta(hours=8))
DATASETS = {
    # 名稱: (抓取函式, 欄位)
    "price_twse": (S.price_twse, ["id", "name", "mkt", "o", "h", "l", "c", "chg", "v", "val", "tx"]),
    "price_tpex": (S.price_tpex, ["id", "name", "mkt", "o", "h", "l", "c", "chg", "v", "val", "tx"]),
    "inst_twse": (S.inst_twse, ["id", "f", "t", "d", "all"]),
    "inst_tpex": (S.inst_tpex, ["id", "f", "t", "d", "all"]),
    "margin_twse": (S.margin_twse, ["id", "m", "s"]),
    "margin_tpex": (S.margin_tpex, ["id", "m", "s"]),
}
# 官方大約何時公布（台灣時間），太早抓今天的資料只會白白多一次請求
READY_HOUR = {"price": 14.6, "inst": 16.0, "margin": 21.5}


def now_tw() -> dt.datetime:
    return dt.datetime.now(TW)


def fmt_num(x):
    if x is None:
        return ""
    if isinstance(x, float) and x.is_integer():
        return str(int(x))
    return str(x)


def write_csv_gz(path: str, rows, cols) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(cols)
    for r in sorted(rows, key=lambda r: r["id"]):
        w.writerow([fmt_num(r.get(c)) for c in cols])
    with open(path, "wb") as fh:
        # mtime=0 → 內容相同時檔案位元組也相同，git 不會產生無意義的變更
        with gzip.GzipFile(fileobj=fh, mode="wb", mtime=0) as gz:
            gz.write(buf.getvalue().encode("utf-8"))


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return default


def save_json(path, obj) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=0, sort_keys=True)
    os.replace(tmp, path)


class Budget(Exception):
    pass


def update_daily(raw: str, days: int, max_req: int, log: dict) -> None:
    cal_path = os.path.join(raw, "calendar.json")
    cal = load_json(cal_path, {"closed": [], "gave_up": {}})
    closed = set(cal["closed"])
    gave_up = {k: set(v) for k, v in cal.get("gave_up", {}).items()}
    now = now_tw()
    today = now.date()
    hour = now.hour + now.minute / 60
    dates = [today - dt.timedelta(days=i) for i in range(days)]
    dates = [d for d in dates if d.weekday() < 5]  # 新制後週六無交易
    start_req = S.STATS["requests"]
    try:
        for d in dates:  # 新到舊：回補時先讓最近的資料可以用
            ds = d.isoformat()
            if ds in closed:
                continue
            for name, (fn, cols) in DATASETS.items():
                kind = name.split("_")[0]
                path = os.path.join(raw, name, f"{ds}.csv.gz")
                if os.path.exists(path) or ds in gave_up.get(name, set()):
                    continue
                if d == today and hour < READY_HOUR[kind]:
                    continue
                if kind != "price":
                    # 先確定當天有開盤，才抓法人／融資券
                    if not os.path.exists(os.path.join(raw, "price_twse", f"{ds}.csv.gz")):
                        continue
                if S.STATS["requests"] - start_req >= max_req:
                    raise Budget()
                try:
                    rows = fn(ds)
                except S.TemporaryError as e:
                    log["errors"].append(f"{name} {ds}: {e}")
                    continue
                if rows:
                    write_csv_gz(path, rows, cols)
                    log["new_files"].append(f"{name}/{ds}")
                    print(f"  ✓ {name} {ds} {len(rows)} 筆", flush=True)
                    continue
                age = (today - d).days
                if name == "price_twse" and d < today:
                    closed.add(ds)  # 證交所過去日期查無資料 = 休市
                    print(f"  · {ds} 休市", flush=True)
                    break
                if kind != "price" and age >= 4:
                    gave_up.setdefault(name, set()).add(ds)
                    log["errors"].append(f"{name} {ds}: 已開盤但 4 天後仍查無資料，停止重試")
                print(f"  … {name} {ds} 尚無資料", flush=True)
    except Budget:
        log["notes"].append(f"達到單次請求上限 {max_req}，其餘日期下次排程繼續補")
    finally:
        cal["closed"] = sorted(closed)
        cal["gave_up"] = {k: sorted(v) for k, v in gave_up.items()}
        save_json(cal_path, cal)


def update_index(raw: str, log: dict) -> None:
    """加權指數 OHLC + 大盤成交量：每月一次請求。"""
    path = os.path.join(raw, "index", "taiex.json")
    data = load_json(path, {})
    price_dates = sorted(
        f[:10] for f in os.listdir(os.path.join(raw, "price_twse")) if f.endswith(".csv.gz")
    ) if os.path.isdir(os.path.join(raw, "price_twse")) else []
    if not price_dates:
        return
    first = dt.date.fromisoformat(price_dates[0]).replace(day=1)
    today = now_tw().date()
    months = []
    m = first
    while m <= today:
        months.append(m.strftime("%Y-%m"))
        m = (m.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    have = {}
    for k in data:
        have.setdefault(k[:7], 0)
        have[k[:7]] += 1
    recent = {today.strftime("%Y-%m"), (today.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")}
    for ym in months:
        if ym in have and ym not in recent:
            continue
        try:
            ohlc, turn = S.taiex_month(ym)
        except S.TemporaryError as e:
            log["errors"].append(f"taiex {ym}: {e}")
            continue
        for k, v in ohlc.items():
            v.update(turn.get(k, {}))
            data[k] = v
    save_json(path, data)


def update_fundamentals(raw: str, log: dict) -> None:
    """本益比／殖利率／淨值比、月營收、綜合損益表（EPS）、公司基本資料。

    OpenAPI 只提供最新一期，所以這裡把每一期「累積」下來，越跑歷史越長。
    """
    fdir = os.path.join(raw, "fund")
    T, P = S.TWSE_OPENAPI, S.TPEX_OPENAPI

    def safe(url):
        try:
            return S.openapi(url)
        except Exception as e:  # noqa: BLE001
            log["errors"].append(f"openapi {url.rsplit('/', 1)[-1]}: {e}")
            return None

    # 1) 估值（每日）
    val = {}
    rows = safe(f"{T}/exchangeReport/BWIBBU_ALL")
    for r in rows or []:
        val[r["Code"]] = dict(pe=S.num(r.get("PEratio")), dy=S.num(r.get("DividendYield")),
                              pb=S.num(r.get("PBratio")), date=r.get("Date"))
    rows = safe(f"{P}/tpex_mainboard_peratio_analysis")
    for r in rows or []:
        val[r["SecuritiesCompanyCode"]] = dict(
            pe=S.num(r.get("PriceEarningRatio")), dy=S.num(r.get("YieldRatio")),
            pb=S.num(r.get("PriceBookRatio")), date=r.get("Date"))
    if val:
        save_json(os.path.join(fdir, "valuation.json"), val)

    # 2) 月營收（累積）
    rev = load_json(os.path.join(fdir, "revenue.json"), {})
    industry = load_json(os.path.join(fdir, "industry.json"), {})
    for url in (f"{T}/opendata/t187ap05_L", f"{P}/mopsfin_t187ap05_O"):
        for r in safe(url) or []:
            code = r.get("公司代號")
            ym = r.get("資料年月")
            if not code or not ym:
                continue
            yy, mm = int(ym[:-2]) + 1911, ym[-2:]
            rev.setdefault(code, {})[f"{yy}-{mm}"] = [
                S.num(r.get("營業收入-當月營收")),
                S.num(r.get("營業收入-去年同月增減(%)")),
                S.num(r.get("累計營業收入-前期比較增減(%)")),
            ]
            if r.get("產業別"):
                industry[code] = r["產業別"]
    save_json(os.path.join(fdir, "revenue.json"), rev)

    # 3) 綜合損益表 → 本年累計 EPS、營收、稅後淨利（累積每一季）
    eps = load_json(os.path.join(fdir, "income.json"), {})
    kinds = ["ci", "basi", "bd", "fh", "ins", "mim"]
    for k in kinds:
        for url in (f"{T}/opendata/t187ap06_L_{k}", f"{P}/mopsfin_t187ap06_O_{k}"):
            for r in safe(url) or []:
                code = r.get("公司代號") or r.get("SecuritiesCompanyCode")
                y = r.get("年度") or r.get("Year")
                q = r.get("季別") or r.get("Season")
                if not code or not y or not q:
                    continue
                key = f"{int(y) + 1911}Q{q}"
                ni = r.get("淨利（淨損）歸屬於母公司業主") or r.get("本期淨利（淨損）") \
                    or r.get("本期稅後淨利（淨損）")
                # 金融業各表的「收入」定義不同，只保留一般業的營業收入，避免誤導
                revenue = r.get("營業收入") if k == "ci" else None
                eps.setdefault(code, {})[key] = [S.num(r.get("基本每股盈餘（元）")),
                                                 S.num(revenue), S.num(ni)]
    save_json(os.path.join(fdir, "income.json"), eps)

    # 4) 公司基本資料（產業代碼、上市櫃日期、股本 → 估算股數）
    info = load_json(os.path.join(fdir, "company.json"), {})
    for r in safe(f"{T}/opendata/t187ap03_L") or []:
        info[r["公司代號"]] = dict(full=r.get("公司名稱"), ind=r.get("產業別"),
                                listed=r.get("上市日期"), cap=S.num(r.get("實收資本額")),
                                par=S.num((r.get("普通股每股面額") or "").replace("新台幣", "").replace("元", "")))
    for r in safe(f"{P}/mopsfin_t187ap03_O") or []:
        info[r["SecuritiesCompanyCode"]] = dict(
            full=r.get("CompanyName"), ind=r.get("SecuritiesIndustryCode"),
            listed=r.get("DateOfListing"), cap=S.num(r.get("Paidin.Capital.NTDollars")),
            par=S.num((r.get("ParValueOfCommonStock") or "").replace("新台幣", "").replace("元", "")))
    save_json(os.path.join(fdir, "company.json"), info)
    save_json(os.path.join(fdir, "industry.json"), industry)


def update_revenue_history(raw: str, months: int, log: dict) -> None:
    """OpenAPI 只有最新一個月 → 用公開資訊觀測站的月報表補過去 N 個月（只補缺的月份）。"""
    path = os.path.join(raw, "fund", "revenue.json")
    rev = load_json(path, {})
    count = defaultdict(int)
    for code, x in rev.items():
        for ym in x:
            count[ym] += 1
    today = now_tw().date().replace(day=1)
    m = today
    for _ in range(months):
        m = (m - dt.timedelta(days=1)).replace(day=1)
        ym = m.strftime("%Y-%m")
        if count.get(ym, 0) >= 1500:  # 上市＋上櫃約 1,900 家，已經有就不再抓
            continue
        got = 0
        for market in ("sii", "otc"):
            try:
                data = S.revenue_month(ym, market)
            except S.TemporaryError as e:
                log["errors"].append(f"revenue {ym} {market}: {e}")
                continue
            for code, v in data.items():
                rev.setdefault(code, {}).setdefault(ym, v)
            got += len(data)
        print(f"  ✓ 月營收 {ym} {got} 家", flush=True)
    save_json(path, rev)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--days", type=int, default=10, help="往回檢查幾個日曆天")
    ap.add_argument("--max-requests", type=int, default=200)
    ap.add_argument("--skip-fund", action="store_true")
    ap.add_argument("--revenue-months", type=int, default=3, help="月營收往回補幾個月")
    a = ap.parse_args(argv)
    raw = os.path.join(a.data, "raw")
    os.makedirs(raw, exist_ok=True)
    t0 = time.time()
    log = {"start": now_tw().isoformat(timespec="seconds"), "new_files": [], "errors": [],
           "notes": [], "mode": f"days={a.days}"}
    try:
        update_daily(raw, a.days, a.max_requests, log)
        update_index(raw, log)
        if not a.skip_fund:
            update_fundamentals(raw, log)
            update_revenue_history(raw, a.revenue_months, log)
    except S.FormatChanged as e:
        log["errors"].append(f"格式改變（需要人工檢查）：{e}")
        traceback.print_exc()
    log["seconds"] = round(time.time() - t0, 1)
    log.update({k: S.STATS[k] for k in ("requests", "retries", "bytes")})
    runs = load_json(os.path.join(raw, "runs.json"), [])
    runs.append(log)
    save_json(os.path.join(raw, "runs.json"), runs[-90:])
    print(json.dumps({k: (v if not isinstance(v, list) else len(v)) for k, v in log.items()},
                     ensure_ascii=False))
    for e in log["errors"]:
        print("  ! " + e)
    fatal = any("格式改變" in e for e in log["errors"])
    return 1 if fatal else 0


if __name__ == "__main__":
    sys.exit(main())
