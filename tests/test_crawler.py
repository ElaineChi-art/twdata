"""離線單元測試（不連網）：用假的官方回應測解析、自我檢查與 API 產生。

    python -m unittest discover -s tests -v
"""
import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

from crawler import build as B
from crawler import sources as S
from crawler import update as U


def twse_price_resp(rows):
    fields = ["證券代號", "證券名稱", "成交股數", "成交筆數", "成交金額", "開盤價", "最高價", "最低價",
              "收盤價", "漲跌(+/-)", "漲跌價差", "最後揭示買價", "最後揭示買量", "最後揭示賣價",
              "最後揭示賣量", "本益比"]
    return {"stat": "OK", "tables": [{"title": "價格指數", "fields": ["指數"], "data": []},
                                     {"title": "115年12月11日 每日收盤行情(全部)", "fields": fields, "data": rows}]}


class TestNum(unittest.TestCase):
    def test_num(self):
        self.assertEqual(S.num("1,234.50"), 1234.5)
        self.assertIsNone(S.num("--"))
        self.assertIsNone(S.num("除息"))
        self.assertEqual(S.num("<p style= color:red>+</p>"), None)
        self.assertEqual(S.num("-0.37 "), -0.37)
        self.assertEqual(S.num("X0.00"), 0.0)


class TestParse(unittest.TestCase):
    def test_twse_price_sign_and_filter(self):
        rows = [
            ["2330", "台積電", "39,832,879", "321,247", "80,230,835,936", "2,010.00", "2,035.00", "2,000.00",
             "2,010.00", "<p style= color:green>-</p>", "100.00", "", "", "", "", "20.46"],
            ["0050", "元大台灣50", "1,000", "1", "86,150", "86.15", "86.15", "86.15", "86.15",
             "<p style= color:red>+</p>", "1.00", "", "", "", "", ""],
            ["030001", "某權證", "1", "1", "1", "1", "1", "1", "1", " ", "0", "", "", "", "", ""],
            ["9999", "無成交", "0", "0", "0", "--", "--", "--", "--", " ", "0.00", "", "", "", "", ""],
        ]
        with mock.patch.object(S, "get_json", return_value=twse_price_resp(rows)):
            out = S.price_twse("2026-12-11")
        ids = [r["id"] for r in out]
        self.assertEqual(ids, ["2330", "0050", "9999"])  # 權證被排除
        self.assertEqual(out[0]["chg"], -100.0)
        self.assertEqual(out[0]["c"], 2010.0)
        self.assertEqual(out[1]["chg"], 1.0)
        self.assertIsNone(out[2]["c"])

    def test_twse_holiday(self):
        with mock.patch.object(S, "get_json", return_value={"stat": "很抱歉，沒有符合條件的資料!"}):
            self.assertEqual(S.price_twse("2026-12-13"), [])

    def test_twse_ok_without_table_is_format_change(self):
        with mock.patch.object(S, "get_json", return_value={"stat": "OK", "tables": [{"title": "別的表"}]}):
            with self.assertRaises(S.FormatChanged):
                S.price_twse("2026-12-11")

    def test_missing_field_is_format_change(self):
        resp = twse_price_resp([])
        resp["tables"][1]["fields"][8] = "收盤"  # 官方改欄位名稱
        with mock.patch.object(S, "get_json", return_value=resp):
            with self.assertRaises(S.FormatChanged):
                S.price_twse("2026-12-11")

    def test_tpex_inst_self_check(self):
        fields = ["代號", "名稱"] + ["買進股數", "賣出股數", "買賣超股數"] * 7 + ["三大法人買賣超股數合計"]
        good = ["6488", "環球晶"] + ["0"] * 8 + ["1,000"] + ["0", "0", "500"] + ["0"] * 8 + ["-200", "1,300"]
        with mock.patch.object(S, "get_json", return_value={"tables": [{"fields": fields, "data": [good]}]}):
            out = S.inst_tpex("2026-12-11")
        self.assertEqual(out[0], dict(id="6488", f=1000.0, t=500.0, d=-200.0, all=1300.0))
        bad = list(good)
        bad[23] = "9,999"  # 合計對不上 → 欄位位移
        with mock.patch.object(S, "get_json", return_value={"tables": [{"fields": fields, "data": [bad]}]}):
            with self.assertRaises(S.FormatChanged):
                S.inst_tpex("2026-12-11")

    def test_peak_hour_is_temporary(self):
        class R:
            def __init__(self):
                self.body = json.dumps({"stat": "每日1:30PM到1:45PM為網站尖峰時間，暫停使用"}).encode()

            def read(self):
                return self.body

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        with mock.patch("urllib.request.urlopen", return_value=R()), mock.patch("time.sleep"):
            with self.assertRaises(S.TemporaryError):
                S.get_json("https://www.twse.com.tw/x", tries=2)


class TestBuild(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        raw = os.path.join(self.tmp, "data", "raw")
        cols = ["id", "name", "mkt", "o", "h", "l", "c", "chg", "v", "val", "tx"]
        closes = [100, 102, 104, 103, 105, 107]
        days = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"]
        prev = 99
        for i, d in enumerate(days):
            c = closes[i]
            U.write_csv_gz(os.path.join(raw, "price_twse", f"{d}.csv.gz"), [
                dict(id="1234", name="測試", mkt="上市", o=c, h=c + 1, l=c - 1, c=c, chg=c - prev,
                     v=2_000_000, val=c * 2_000_000, tx=100)], cols)
            prev = c
            U.write_csv_gz(os.path.join(raw, "inst_twse", f"{d}.csv.gz"),
                           [dict(id="1234", f=(1000 if i >= 3 else -1000), t=0, d=0, all=0)],
                           ["id", "f", "t", "d", "all"])
        self.data = os.path.join(self.tmp, "data")
        self.out = os.path.join(self.tmp, "site")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_outputs(self):
        st = B.build(self.data, self.out)
        self.assertEqual(st["latest_trading_day"], "2026-12-09")
        api = os.path.join(self.out, "api", "v1")
        s = json.load(open(os.path.join(api, "stocks.json")))
        F = {k: i for i, k in enumerate(s["fields"])}
        r = s["rows"][0]
        self.assertEqual(r[F["close"]], 107)
        self.assertEqual(r[F["change_pct"]], round(2 / 105 * 100, 2))
        self.assertEqual(r[F["volume"]], 2000)              # 股 → 張
        self.assertEqual(r[F["foreign"]], 1)               # 1000 股 = 1 張
        self.assertEqual(r[F["foreign_streak"]], 3)         # 最後 3 天連買
        self.assertEqual(r[F["ma5"]], round(sum([102, 104, 103, 105, 107]) / 5, 2))
        self.assertEqual(r[F["ret5"]], round((107 / 100 - 1) * 100, 2))
        d = json.load(open(os.path.join(api, "stock", "1234.json")))
        self.assertEqual(len(d["dates"]), 6)
        self.assertEqual(d["foreign"][-1], 1)
        self.assertIsNone(d["margin"][-1])                  # 沒抓到的資料是 null，不是 0
        self.assertTrue(os.path.exists(os.path.join(api, "stock", "1234.csv")))
        self.assertTrue(os.path.exists(os.path.join(api, "market.json")))


if __name__ == "__main__":
    unittest.main()
