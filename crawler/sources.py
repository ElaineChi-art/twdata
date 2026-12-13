"""公開資料來源：證交所（TWSE）、櫃買中心（TPEx）、兩者的 OpenAPI。

設計原則
- 單執行緒、同一網站兩次請求之間至少間隔 MIN_GAP 秒（證交所／櫃買 4 秒），不並行轟炸。
- 證交所 13:30～約 13:55 會暫停查詢並回「尖峰時間」訊息 → 視為暫時錯誤，稍後重試。
- 解析一律「依欄位名稱」找欄位；欄位名稱重複的表（法人、融資券）才用位置並先驗證欄數，
  網站改版時直接報錯，而不是靜默寫入錯的數字（書中爬蟲曾因此整天抓不到資料）。
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)
MIN_GAP = {
    "www.twse.com.tw": 4.0,
    "www.tpex.org.tw": 4.0,
    "openapi.twse.com.tw": 2.0,
}
_last_hit: dict[str, float] = {}
STATS = {"requests": 0, "retries": 0, "bytes": 0}

# 上市／上櫃普通股（4 碼）與 ETF（00 開頭，例如 0050、00878、00679B、00400A）
CODE_RE = re.compile(r"^(\d{4}|00\d{2,4}[A-Z]?)$")


class TemporaryError(Exception):
    """暫時性錯誤（尖峰暫停、連線失敗），之後的排程會再補抓。"""


class FormatChanged(Exception):
    """網站回傳格式和程式預期不同 → 要人來看，不可以猜。"""


def _polite_wait(host: str) -> None:
    gap = MIN_GAP.get(host, 1.0)
    last = _last_hit.get(host)
    if last is not None:
        delta = time.time() - last
        if delta < gap:
            time.sleep(gap - delta)
    _last_hit[host] = time.time()


def get_json(url: str, tries: int = 4):
    host = urllib.parse.urlparse(url).netloc
    err = None
    for attempt in range(tries):
        _polite_wait(host)
        STATS["requests"] += 1
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": UA,
                    "Accept": "application/json, text/plain, */*",
                    "Accept-Language": "zh-TW,zh;q=0.9",
                },
            )
            with urllib.request.urlopen(req, timeout=90) as res:
                body = res.read()
            STATS["bytes"] += len(body)
            data = json.loads(body.decode("utf-8"))
            stat = data.get("stat", "") if isinstance(data, dict) else ""
            if isinstance(stat, str) and ("尖峰" in stat or "暫停" in stat):
                raise TemporaryError(f"{host} 暫停查詢：{stat}")
            return data
        except (urllib.error.URLError, TimeoutError, ConnectionError,
                json.JSONDecodeError, TemporaryError) as e:  # noqa: PERF203
            err = e
            STATS["retries"] += 1
            time.sleep([8, 25, 60, 90][min(attempt, 3)])
    raise TemporaryError(f"{url} 失敗：{err}")


# ---------- 數字清理 ----------
def num(s):
    """'1,234.50' → 1234.5；'--'、'---'、''、'除息' → None"""
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    s = re.sub(r"<[^>]+>", "", str(s)).replace(",", "").replace("X", "").strip()
    if s in ("", "-", "--", "---", "----", "除權息", "除息", "除權", "N/A"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _roc(d: str) -> str:
    y, m, dd = d.split("-")
    return f"{int(y) - 1911}/{m}/{dd}"


def _idx(fields, name):
    try:
        return fields.index(name)
    except ValueError as e:
        raise FormatChanged(f"找不到欄位「{name}」，目前欄位：{fields}") from e


def _no_data(stat) -> bool:
    return isinstance(stat, str) and ("沒有符合" in stat or "查無" in stat)


# ---------- 每日收盤行情 ----------
def price_twse(date: str):
    """回傳 list[dict]；當天沒有交易（假日）回傳 []。"""
    url = (
        "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?"
        f"date={date.replace('-', '')}&type=ALLBUT0999&response=json"
    )
    d = get_json(url)
    if _no_data(d.get("stat")):
        return []
    tables = [t for t in d.get("tables", []) if "每日收盤行情" in (t.get("title") or "")]
    if not tables:
        if d.get("stat") == "OK":
            raise FormatChanged("證交所回傳 OK 但找不到「每日收盤行情」表")
        return []
    t = tables[0]
    f = t["fields"]
    ix = {k: _idx(f, k) for k in ["證券代號", "證券名稱", "成交股數", "成交筆數", "成交金額",
                                  "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差"]}
    out = []
    for r in t["data"]:
        code = r[ix["證券代號"]].strip()
        if not CODE_RE.match(code):
            continue
        sign = re.sub(r"<[^>]+>", "", r[ix["漲跌(+/-)"]]).strip()
        chg = num(r[ix["漲跌價差"]])
        if chg is not None and sign == "-":
            chg = -chg
        out.append(dict(
            id=code, name=r[ix["證券名稱"]].strip(), mkt="上市",
            o=num(r[ix["開盤價"]]), h=num(r[ix["最高價"]]), l=num(r[ix["最低價"]]),
            c=num(r[ix["收盤價"]]), chg=chg if chg is not None else 0.0,
            v=num(r[ix["成交股數"]]) or 0, val=num(r[ix["成交金額"]]) or 0,
            tx=num(r[ix["成交筆數"]]) or 0,
        ))
    return out


def price_tpex(date: str):
    url = (
        "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?"
        f"date={date.replace('-', '/')}&type=EW&response=json"
    )
    d = get_json(url)
    tables = d.get("tables") or []
    if not tables or not tables[0].get("totalCount"):
        return []
    if d.get("date") and d["date"] != date.replace("-", ""):
        raise FormatChanged(f"櫃買回傳日期 {d['date']} 與查詢日期 {date} 不符")
    t = tables[0]
    f = t["fields"]
    ix = {k: _idx(f, k) for k in ["代號", "名稱", "收盤", "漲跌", "開盤", "最高", "最低",
                                  "成交股數", "成交金額(元)", "成交筆數"]}
    out = []
    for r in t["data"]:
        code = r[ix["代號"]].strip()
        if not CODE_RE.match(code):
            continue
        out.append(dict(
            id=code, name=r[ix["名稱"]].strip(), mkt="上櫃",
            o=num(r[ix["開盤"]]), h=num(r[ix["最高"]]), l=num(r[ix["最低"]]),
            c=num(r[ix["收盤"]]), chg=num(r[ix["漲跌"]]) or 0.0,
            v=num(r[ix["成交股數"]]) or 0, val=num(r[ix["成交金額(元)"]]) or 0,
            tx=num(r[ix["成交筆數"]]) or 0,
        ))
    return out


# ---------- 三大法人買賣超（單位：股） ----------
def inst_twse(date: str):
    url = (
        "https://www.twse.com.tw/rwd/zh/fund/T86?"
        f"date={date.replace('-', '')}&selectType=ALLBUT0999&response=json"
    )
    d = get_json(url)
    if _no_data(d.get("stat")) or "data" not in d:
        return []
    f = d["fields"]
    i_id = _idx(f, "證券代號")
    i_f1 = _idx(f, "外陸資買賣超股數(不含外資自營商)")
    i_f2 = _idx(f, "外資自營商買賣超股數")
    i_t = _idx(f, "投信買賣超股數")
    i_d = _idx(f, "自營商買賣超股數")
    i_all = _idx(f, "三大法人買賣超股數")
    out = []
    for r in d["data"]:
        code = r[i_id].strip()
        if not CODE_RE.match(code):
            continue
        fo = (num(r[i_f1]) or 0) + (num(r[i_f2]) or 0)
        out.append(dict(id=code, f=fo, t=num(r[i_t]) or 0, d=num(r[i_d]) or 0,
                        all=num(r[i_all]) or 0))
    return out


def inst_tpex(date: str):
    url = (
        "https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=AL&"
        f"date={date.replace('-', '/')}&response=json"
    )
    d = get_json(url)
    tables = d.get("tables") or []
    if not tables or not tables[0].get("data"):
        return []
    t = tables[0]
    f = t["fields"]
    # 欄位名稱重複（每組都叫「買進股數/賣出股數/買賣超股數」），只能用位置 → 先驗證
    if len(f) != 24 or f[0] != "代號" or f[23] != "三大法人買賣超股數合計":
        raise FormatChanged(f"櫃買法人欄位改變：{f}")
    out = []
    for r in t["data"]:
        code = r[0].strip()
        if not CODE_RE.match(code):
            continue
        fo, tr, de, al = num(r[10]) or 0, num(r[13]) or 0, num(r[22]) or 0, num(r[23]) or 0
        if abs(fo + tr + de - al) > 1:  # 自我檢查：三者相加要等於合計
            raise FormatChanged(f"櫃買法人 {code} 外資+投信+自營≠合計，欄位可能位移")
        out.append(dict(id=code, f=fo, t=tr, d=de, all=al))
    return out


# ---------- 融資融券餘額（單位：張） ----------
def margin_twse(date: str):
    url = (
        "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?"
        f"date={date.replace('-', '')}&selectType=ALL&response=json"
    )
    d = get_json(url)
    if _no_data(d.get("stat")):
        return []
    tables = [t for t in d.get("tables", []) if "融資融券彙總" in (t.get("title") or "")]
    if not tables or not tables[0].get("data"):
        return []
    f = tables[0]["fields"]
    if len(f) < 13 or f[0] != "代號" or f[6] != "今日餘額" or f[12] != "今日餘額":
        raise FormatChanged(f"證交所融資券欄位改變：{f}")
    out = []
    for r in tables[0]["data"]:
        code = r[0].strip()
        if not CODE_RE.match(code):
            continue
        out.append(dict(id=code, m=num(r[6]) or 0, s=num(r[12]) or 0))
    return out


def margin_tpex(date: str):
    url = (
        "https://www.tpex.org.tw/www/zh-tw/margin/balance?"
        f"date={date.replace('-', '/')}&response=json"
    )
    d = get_json(url)
    tables = d.get("tables") or []
    if not tables or not tables[0].get("data"):
        return []
    f = tables[0]["fields"]
    i_m, i_s = _idx(f, "資餘額"), _idx(f, "券餘額")
    out = []
    for r in tables[0]["data"]:
        code = r[0].strip()
        if not CODE_RE.match(code):
            continue
        out.append(dict(id=code, m=num(r[i_m]) or 0, s=num(r[i_s]) or 0))
    return out


# ---------- 加權指數（一次一個月） ----------
def taiex_month(ym: str):
    """ym='2026-12' → {date: dict(o,h,l,c)} 與 {date: dict(val, vol)}"""
    q = ym.replace("-", "") + "01"
    a = get_json(f"https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date={q}&response=json")
    b = get_json(f"https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date={q}&response=json")
    ohlc, turn = {}, {}

    def iso(roc):
        y, m, d = roc.split("/")
        return f"{int(y) + 1911}-{m}-{d}"

    if a.get("data"):
        f = a["fields"]
        io, ih, il, ic = (_idx(f, k) for k in ["開盤指數", "最高指數", "最低指數", "收盤指數"])
        for r in a["data"]:
            ohlc[iso(r[0])] = dict(o=num(r[io]), h=num(r[ih]), l=num(r[il]), c=num(r[ic]))
    if b.get("data"):
        f = b["fields"]
        iv, ival = _idx(f, "成交股數"), _idx(f, "成交金額")
        for r in b["data"]:
            turn[iso(r[0])] = dict(vol=num(r[iv]), val=num(r[ival]))
    return ohlc, turn


# ---------- 基本面快照（OpenAPI，只有最新一期） ----------
def openapi(url: str):
    d = get_json(url)
    if not isinstance(d, list):
        raise FormatChanged(f"{url} 不是清單")
    return d


TWSE_OPENAPI = "https://openapi.twse.com.tw/v1"
TPEX_OPENAPI = "https://www.tpex.org.tw/openapi/v1"


# ---------- 公開資訊觀測站：歷史月營收（一次一個月、全部公司） ----------
def _get_text(url: str, encoding: str, tries: int = 3) -> str | None:
    host = urllib.parse.urlparse(url).netloc
    err = None
    for attempt in range(tries):
        _polite_wait(host)
        STATS["requests"] += 1
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as res:
                body = res.read()
            STATS["bytes"] += len(body)
            return body.decode(encoding, errors="replace")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            err = e
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            err = e
        STATS["retries"] += 1
        time.sleep([8, 25, 60][min(attempt, 2)])
    raise TemporaryError(f"{url} 失敗：{err}")


MIN_GAP["mopsov.twse.com.tw"] = 5.0
_TR = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S | re.I)
_TD = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)


def revenue_month(ym: str, market: str):
    """ym='2025-10'，market='sii'(上市) 或 'otc'(上櫃) → {代號: [當月營收(千元), 年增%, 累計年增%]}"""
    y, m = ym.split("-")
    out = {}
    for kind in ("0", "1"):  # 0=國內公司、1=外國公司（KY）
        url = f"https://mopsov.twse.com.tw/nas/t21/{market}/t21sc03_{int(y) - 1911}_{int(m)}_{kind}.html"
        html = _get_text(url, "cp950")
        if not html:
            continue
        for tr in _TR.findall(html):
            tds = [re.sub(r"<[^>]+>|&nbsp;", "", x).strip() for x in _TD.findall(tr)]
            if len(tds) >= 10 and CODE_RE.match(tds[0]):
                out[tds[0]] = [num(tds[2]), num(tds[6]), num(tds[9])]
    return out
