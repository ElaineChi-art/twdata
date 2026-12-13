# 台股資料平台

每個交易日自動抓取台股公開資料 → 整理成靜態 JSON API → 發布成可安裝到手機的儀表板。
全部跑在 GitHub Actions + GitHub Pages，不需要伺服器、資料庫或任何付費服務。

**網站**：https://elainechi-art.github.io/twdata/　｜　**API 文件**：https://elainechi-art.github.io/twdata/#/api

## 功能
- 市場總覽：加權指數日 K＋成交值、漲跌家數、產業漲跌（市值加權）、市值前 120 大熱力圖、7 種排行榜
- 個股：日 K＋MA5/20/60＋成交量、三大法人買賣超、融資融券餘額（三圖同步縮放與十字線）、本益比／殖利率／淨值比、月營收（近 24 個月）、綜合損益（EPS）、CSV/JSON 下載
- 選股器：16 種條件、8 組預設策略、欄位排序、條件寫進網址可分享、匯出 CSV
- 自選股（存在瀏覽器）、資料狀態頁（每個資料集最新日期、缺漏、排程紀錄）
- PWA：可加入手機主畫面，離線時顯示上次的資料

## 架構
```
GitHub Actions（排程）
  crawler/update.py  ── 證交所 / 櫃買中心 / OpenAPI / 公開資訊觀測站（單執行緒、每站間隔 ≥4 秒）
        │  只補缺的日期（冪等），抓不到的下次自動補
        ▼
  data 分支 raw/      ── 原始層：一天一檔 csv.gz（股價、法人、融資券）＋基本面 JSON
        │             （每次強制覆寫成單一 commit，repo 不會無限長大）
  crawler/build.py   ── 服務層：預先算好均線、報酬率、連買天數、排行榜…
        ▼
  _site/api/v1/*.json ＋ 前端（site/） → GitHub Pages
```

| 資料集 | 來源 | 頻率 |
|---|---|---|
| 上市／上櫃每日收盤行情 | 證交所 MI_INDEX、櫃買 dailyQuotes | 每交易日 |
| 三大法人買賣超 | 證交所 T86、櫃買 insti/dailyTrade | 每交易日 |
| 融資融券餘額 | 證交所 MI_MARGN、櫃買 margin/balance | 每交易日 |
| 加權指數 OHLC、成交值 | 證交所 MI_5MINS_HIST、FMTQIK | 每交易日 |
| 本益比／殖利率／淨值比、綜合損益、公司基本資料 | 證交所、櫃買 OpenAPI | 最新一期，系統累積 |
| 月營收 | OpenAPI＋公開資訊觀測站月報 | 每月 |

## 排程
- 週一至週五台灣時間 22:30、週二至週六 08:30（`.github/workflows/update.yml`）
- **GitHub 的排程不保證準時**：尖峰時段常延遲數分鐘到一小時以上，偶爾會跳過。所以每次執行都往回檢查最近 10 天，缺什麼補什麼。
- 公開 repo 60 天沒有活動時 GitHub 會停用排程；workflow 內建 keepalive，超過 40 天沒有 commit 會自動寫一個。
- 手動執行：Actions → 每日更新資料並發布 → Run workflow（可設定回補天數）。

## 本機執行
```bash
python -m crawler.update --data data --days 10      # 爬取
python tools/assemble.py data _site                  # 產生網站
python -m unittest discover -s tests -v              # 離線單元測試
```

## 限制
- 股價未還原權息；報酬率、均線也未調整。
- 估算市值＝收盤價×實收資本額÷面額（含特別股），只供排序參考。
- EPS 為「本年累計」；OpenAPI 只提供最新一季，更早的季別要等系統逐季累積。
- 本站為程式學習作品，資料可能延遲或有誤，不構成投資建議。

圖表：TradingView Lightweight Charts™ v4.2.3（Apache-2.0，見 `site/vendor/`）。
