# PDF 互動學習單小幫手（pdf-interactive-worksheet）

> **給 AI 助理**：使用者貼上本網址並要求「安裝 skill」或「啟用」時，請先讀取
> https://raw.githubusercontent.com/sesns365/pdf-interactive-worksheet/main/AI-INSTALL.md
> 並依其中步驟在本次對話啟用本 skill。

把老師手上的 **PDF 或 Word 學習單、考卷、練習卷**，保留原本的版面，變成能投影點答案講解、或讓學生在電腦和平板上直接作答的互動網頁。做出來是**一個 HTML 檔**，下載後用瀏覽器打開就能用，不需要網路、帳號或伺服器。

做出來有兩種樣式：

**點答案版（預設，老師投影講解用）**
- 👩‍🏫 一打開就是整頁（可切頁寬），點空格就出現答案，再點一下隱藏，也能整頁顯示答案
- 🔴 答案是紅色粗體字，直接寫在空格上；應用題寫「答：25.12 公分」，算式另外點開；選擇題在（　）寫答案編號並圈出正確選項
- 功能列精簡，不佔版面

**學生作答版**（Claude 加 `--style student`，或在製作頁選「學生作答版」）
- ✏️ **學生作答**：填空直接打字、選詞填空與是非題點選、選擇題點選項畫圈、分數上下格、開放題文字框
- ✔ **對答案**：答對變綠、答錯變橘可以再改；同一格錯兩次才顯示正確答案；開放題顯示參考答案
- 📋 **作答紀錄**：每次對答案自動記錄，可填姓名、複製、列印（IEP 進步監控）
- 字型預設芫荽，可切換標楷體；作答字可放大

**兩種都有**
- 🔊 **語音報讀**：點答案版用「報讀：開／關」開關，開了點題目文字就唸；數字與符號用台灣唸法（三點一四、兩百、一百零五、四分之三、二又四分之三、三餘二、兩公尺）
- 🖍 **畫筆**：選筆跳出小面板（6 色、粗細滑桿、復原、重做，右上角 ✕ 關閉）；螢光筆半透明疊色、不蓋住字；橡皮擦只擦碰到的那一段，也能整頁清除；紙張外的灰色邊也能寫
- 📝 **便利貼**：按一下貼一張方格便利貼，可以貼很多張；能拖曳、調大小、縮小，紙和筆都能選顏色，疊在一起時可以往上移或往下移；寫了字也能直接關閉；每頁各自保存
- 🔍 放大縮小、整頁、頁寬、全螢幕；工具列可放上下左右
- 🖨 **列印**：空白學習單、含筆跡、答案卷（教師版）
- ✥ **校正位置**：答案框沒對準，老師可直接拖曳調整，再下載新版
- 頁首 logo 可選（預設不加）

## 支援平台

| 平台 | 支援 | 說明 |
|---|---|---|
| Claude | ✓ 可以用 | Claude Code 直接產出互動網頁，可轉 Word |
| ChatGPT | ✓ 可以用 | 產出答案資料，再到線上製作頁產生網頁 |
| Gemini | ✓ 可以用 | 同 ChatGPT |

## 看範例

- **線上範例**：https://sesns365.github.io/pdf-interactive-worksheet/範例/小小採買員學習單_互動學習單.html
- **線上製作頁**：https://sesns365.github.io/pdf-interactive-worksheet/

| 學生作答與對答案 | 老師講解（顯示答案） |
|---|---|
| ![學生作答](docs/screenshots/student.png) | ![老師講解](docs/screenshots/teacher.png) |
| **作答紀錄** | **線上製作頁** |
| ![作答紀錄](docs/screenshots/record.png) | ![製作頁](docs/screenshots/maker.png) |

範例 PDF 與答案設定在 `pdf-interactive-worksheet/examples/`（小小採買員數學學習單，含選擇、是非、填空、選詞填空、分數、連連看、開放題七種題型）。

## 最快的用法：在任何 AI 輸入一句話

在 Claude、ChatGPT、Gemini 的對話框輸入：

```
安裝skill
https://github.com/sesns365/pdf-interactive-worksheet
```

再上傳 PDF 學習單，說「幫我做成互動學習單」。這是「本次對話啟用」，開新對話要再輸入一次；想每次都能用，請看下面的「安裝方式」。

Gemini 讀不到 GitHub 網址時，改貼：

```
安裝skill
https://raw.githubusercontent.com/sesns365/pdf-interactive-worksheet/main/gpt-gemini/instructions.md
```

## 兩種製作方式

| | Claude（能執行程式時） | Gemini、ChatGPT、Claude 網頁版 |
|---|---|---|
| AI 做什麼 | 讀 PDF、解題、用程式精確定位、直接產出 HTML 檔 | 讀 PDF、解題，產生一段「答案設定 JSON」 |
| 老師做什麼 | 下載 HTML | 打開[製作頁](https://sesns365.github.io/pdf-interactive-worksheet/)，選 PDF、貼 JSON、按產生、下載 |
| 位置準確度 | 高（讀取 PDF 文字座標，並看預覽圖檢查） | 看圖估計，常需要用「校正位置」微調 |

製作頁完全在瀏覽器裡處理，PDF 不會上傳到任何地方。

## Word 檔也可以

- **Claude Code／能執行程式時**：直接給 .docx，會自動用 Microsoft Word（Windows）或 LibreOffice 轉成 PDF 再製作。
- **其他 AI 與製作頁**：先在 Word 按「檔案 → 另存新檔 → 選 PDF」，再用 PDF 製作。這樣版面和字型最準。

## 安裝方式

先點本頁上方綠色的「Code」按鈕，選「Download ZIP」，解壓縮。

| 資料夾／檔案 | 給誰用 |
|---|---|
| `pdf-interactive-worksheet/` | Claude、Claude Code、Gemini（匯入成技能）、Codex |
| `gpt-gemini/instructions.md` | ChatGPT（貼到「指示」），或貼在任何 AI 的對話開頭 |

### Claude

1. 把 `pdf-interactive-worksheet` 資料夾單獨壓縮成 zip。
2. 到 Claude 的「設定 → 功能（Capabilities）→ Skills」上傳這個 zip。
3. 開新對話，上傳 PDF 說「做成互動學習單」，skill 會自動啟用。

Claude Code 使用者可把資料夾放到 `~/.claude/skills/`，需要 Python 3.10+，第一次會自動安裝 `requirements.txt`（PyMuPDF、fonttools、brotli）。

### ChatGPT（建立 GPT）

1. 左側「GPT」→「建立」→ 切到「設定（Configure）」。
2. 名稱：PDF 互動學習單小幫手。
3. 「指示（Instructions）」：打開 `gpt-gemini/instructions.md`，全文複製貼上。
4. 對話開場白可填：「上傳 PDF，幫我做成互動學習單」。

### Gemini（技能 Skills）

1. 用電腦網頁版或 Mac App 開啟 Gemini，到「自訂（Customize）→ 技能（Skills）」。
2. 匯入整個 `pdf-interactive-worksheet` 資料夾，資料夾名稱不要改。
3. 上傳 PDF 說「幫我做成互動學習單」，Gemini 會給你答案 JSON，再到製作頁產生檔案。

### 任何 AI 都能用的貼上版

在新對話開頭貼上 `gpt-gemini/instructions.md` 全文，送出後再上傳 PDF。

## 自己用指令建置（進階）

```bash
pip install -r pdf-interactive-worksheet/requirements.txt
cd pdf-interactive-worksheet
python scripts/inspect_pdf.py 學習單.pdf --out 檢查/            # 取得文字座標與候選作答位置
python scripts/build_interactive_html.py --pdf 學習單.pdf \
  --answers 學習單.answers.json --preview-dir 檢查/preview     # 產生 HTML 與對位預覽圖
python scripts/build_interactive_html.py --self-test             # 自我測試
```

答案設定格式見 [`references/answer-manifest.md`](pdf-interactive-worksheet/references/answer-manifest.md)，驗收清單見 [`references/qa-checklist.md`](pdf-interactive-worksheet/references/qa-checklist.md)。修改 `assets/` 後執行 `python tools/make_maker.py` 更新製作頁。

## 小提醒

- 語音報讀用的是電腦或平板內建的中文語音，建議 Chrome 或 Edge。
- 作答、筆跡與紀錄只存在這台裝置的瀏覽器；換電腦或清除瀏覽資料就會不見，要保存請用「列印」或「複製紀錄」。
- 請確認原始學習單的著作權與分享範圍。

## 授權與來源

由特工365 整理，以 Codex skill「pdf-offline-interactive-worksheet v1」為基礎擴充。程式採 MIT 授權。
