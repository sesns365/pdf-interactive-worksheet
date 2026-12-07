(function () {
  "use strict";

  // 保留一份「乾淨」的頁面原始碼，校正後下載新版 HTML 時使用。
  const PRISTINE = "<!doctype html>\n" + document.documentElement.outerHTML;
  const dataScript = document.getElementById("worksheet-data");
  const ORIGINAL_DATA_TEXT = dataScript ? dataScript.textContent : "{}";
  let data = {};
  try { data = JSON.parse(ORIGINAL_DATA_TEXT || "{}"); } catch (_) { data = {}; }
  if (window.WORKSHEET_DATA) data = window.WORKSHEET_DATA;

  const $ = (id) => document.getElementById(id);
  const app = $("app");
  const viewport = $("viewport");
  const stage = $("pageStage");
  const pageImage = $("pageImage");
  const readLayer = $("readLayer");
  const answerLayer = $("answerLayer");
  const canvas = $("drawingCanvas");
  const toolPanel = $("toolPanel");
  const toolStatus = $("toolStatus");
  const toast = $("toast");
  const pageInput = $("pageInput");
  const choicePop = $("choicePop");
  const pageScore = $("pageScore");
  const pageCount = Number(data.pageCount || (data.pages || []).length || 1);
  const storageKey = String(data.storageKey || "offline-interactive-worksheet");
  const colors = ["#b53332", "#246bb2", "#168461", "#353c45", "#efa920", "#9756b6"];
  const toolNames = { v: "作答", read: "報讀", pen: "畫筆", highlighter: "螢光筆", eraser: "橡皮擦", edit: "校正" };
  const toolIcons = { v: "V", read: "S", pen: "P", highlighter: "H", eraser: "E", edit: "✥" };
  const GRADED_KINDS = ["text", "multiline", "fraction", "check", "circle"];

  data.answers = Array.isArray(data.answers) ? data.answers : [];
  data.reads = Array.isArray(data.reads) ? data.reads : [];
  // 相容：kind 為 read 的項目移到 reads。
  data.answers = data.answers.filter((a) => {
    if (a && a.kind === "read") { data.reads.push(a); return false; }
    return true;
  });

  const pageStates = Array.from({ length: pageCount }, () => newPageState());
  const REVEAL_ONLY = data.revealOnly === true;
  let mode = (REVEAL_ONLY || data.defaultMode === "teacher") ? "teacher" : "student";
  let currentPage = 0;
  let tool = "v";
  let toolbarPosition = "right";
  let toolsOpen = false;
  let hintVisible = false;
  let zoomMode = data.defaultZoom === "fit" ? "fit" : "width";
  const MAX_PAGE_WIDTH = 1000; // 「放大到頁寬」時頁面最寬 1000px，避免大螢幕上字太大、要一直捲動
  let zoomFactor = 1;
  let penColor = "#b53332";
  let highlighterColor = "#efa920";
  let penSize = 4;
  let highlighterSize = 19;
  let eraserSize = 17;
  let toastTimer = null;
  let drawSession = null;
  let records = [];
  let studentName = "";
  let teacherUnlocked = !data.teacherPin;
  let selectedZoneId = null;
  let fontKai = false;
  let answerScaleIndex = 1;
  const answerScales = [0.85, 1, 1.25, 1.5];
  const answerScaleNames = ["小", "中", "大", "特大"];

  function newPageState() {
    return { visible: {}, strokes: [], undo: [], redo: [], responses: {}, results: {}, attempts: {} };
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function safeStorageGet(key) {
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }
  function safeStorageSet(key, value) {
    try { window.localStorage.setItem(key, value); return true; } catch (_) { return false; }
  }

  function saveState() {
    const payload = {
      version: data.version || "v1",
      pageCount,
      pages: pageStates.map((p) => ({ visible: p.visible, strokes: p.strokes, undo: p.undo.slice(-30), redo: p.redo.slice(-30), responses: p.responses, results: p.results, attempts: p.attempts })),
      toolbarPosition, tool: tool === "edit" ? "v" : tool, mode, penColor, highlighterColor, penSize, highlighterSize, eraserSize, fontKai, answerScaleIndex
    };
    if (!safeStorageSet(storageKey, JSON.stringify(payload))) {
      if (!saveState.warned) {
        saveState.warned = true;
        showToast("瀏覽器未允許長期儲存；本次開啟期間仍會保留操作狀態。", 4200);
      }
    }
  }

  function loadState() {
    const raw = safeStorageGet(storageKey);
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        if (saved.pageCount === pageCount && Array.isArray(saved.pages)) {
          saved.pages.forEach((savedPage, index) => {
            if (!savedPage || !pageStates[index]) return;
            const st = pageStates[index];
            st.visible = savedPage.visible || {};
            st.strokes = Array.isArray(savedPage.strokes) ? savedPage.strokes : [];
            st.undo = Array.isArray(savedPage.undo) ? savedPage.undo : [];
            st.redo = Array.isArray(savedPage.redo) ? savedPage.redo : [];
            st.responses = savedPage.responses || {};
            st.results = savedPage.results || {};
            st.attempts = savedPage.attempts || {};
          });
          if (colors.includes(saved.penColor)) penColor = saved.penColor;
          if (colors.includes(saved.highlighterColor)) highlighterColor = saved.highlighterColor;
          if (Number.isFinite(saved.penSize)) penSize = saved.penSize;
          if (Number.isFinite(saved.highlighterSize)) highlighterSize = saved.highlighterSize;
          if (Number.isFinite(saved.eraserSize)) eraserSize = saved.eraserSize;
          if (["right", "left", "top", "bottom"].includes(saved.toolbarPosition)) toolbarPosition = saved.toolbarPosition;
          if (["v", "read", "pen", "highlighter", "eraser"].includes(saved.tool)) tool = saved.tool;
          if (!REVEAL_ONLY && (saved.mode === "student" || (saved.mode === "teacher" && !data.teacherPin))) mode = saved.mode;
          fontKai = Boolean(saved.fontKai);
          if (Number.isFinite(saved.answerScaleIndex)) answerScaleIndex = clamp(saved.answerScaleIndex, 0, answerScales.length - 1);
        }
      } catch (_) {
        showToast("讀取本機狀態失敗，已使用空白操作狀態。", 3800);
      }
    }
    try { records = JSON.parse(safeStorageGet(storageKey + ":records") || "[]"); } catch (_) { records = []; }
    studentName = safeStorageGet(storageKey + ":name") || "";
    const edits = safeStorageGet(storageKey + ":edits");
    if (edits) {
      try {
        const e = JSON.parse(edits);
        if (Array.isArray(e.answers)) data.answers = e.answers;
        if (Array.isArray(e.reads)) data.reads = e.reads;
      } catch (_) { /* 忽略損壞的校正資料 */ }
    }
  }

  function saveEdits() {
    safeStorageSet(storageKey + ":edits", JSON.stringify({ answers: data.answers, reads: data.reads }));
  }

  function showToast(message, duration) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, duration || 2400);
  }

  function getPage() { return (data.pages && data.pages[currentPage]) || { width: 595, height: 842, image: "" }; }
  function pageAnswers(page) { return data.answers.filter((a) => Number(a.page) === page); }
  function pageReads(page) {
    return data.reads.filter((r) => Number(r.page) === page).slice().sort((a, b) => (a.order != null && b.order != null) ? a.order - b.order : (Math.abs(a.y - b.y) > 0.01 ? a.y - b.y : a.x - b.x));
  }

  /* ---------- 版面：工具列、模式、縮放 ---------- */

  function setToolbarPosition(position, remember) {
    if (!["right", "left", "top", "bottom"].includes(position)) return;
    toolbarPosition = position;
    app.dataset.toolbar = position;
    toolPanel.dataset.position = position;
    if (remember !== false) safeStorageSet(storageKey + ":toolbar", position);
    refreshControls();
    window.requestAnimationFrame(applyScale);
  }

  function setToolsOpen(open) {
    toolsOpen = Boolean(open);
    app.dataset.toolsOpen = String(toolsOpen);
    toolPanel.setAttribute("aria-expanded", String(toolsOpen));
    $("toolToggle").setAttribute("aria-expanded", String(toolsOpen));
    $("toolToggle").innerHTML = toolsOpen ? '<span class="ri">✖</span>收合' : '<span class="ri">⚙️</span>設定';
    window.requestAnimationFrame(applyScale);
  }

  function setMode(next) {
    if (next === "teacher" && !teacherUnlocked) {
      const pin = window.prompt("請輸入老師密碼");
      if (pin == null) return;
      if (String(pin) !== String(data.teacherPin)) { showToast("密碼不正確。", 2400); return; }
      teacherUnlocked = true;
    }
    mode = next === "teacher" ? "teacher" : "student";
    app.dataset.mode = mode;
    $("modeStudent").setAttribute("aria-pressed", String(mode === "student"));
    $("modeTeacher").setAttribute("aria-pressed", String(mode === "teacher"));
    $("modeLabel").textContent = mode === "teacher" ? "老師講解模式" : "學生作答";
    closeMenu();
    if (mode === "student" && tool === "edit") tool = "v";
    hideChoicePop();
    setTool(tool);
    renderAnswers();
    renderPageScore();
    saveState();
  }

  function setTool(nextTool) {
    if (!toolNames[nextTool]) return;
    inkPopClosed = false;
    if (nextTool === "edit" && mode !== "teacher") return;
    tool = nextTool;
    const vName = mode === "teacher" ? "點答案" : "作答";
    toolStatus.textContent = toolIcons[tool] + " " + (tool === "v" ? vName : toolNames[tool]);
    document.querySelectorAll(".tool-v-name").forEach((el) => { el.textContent = vName; });
    document.querySelectorAll("[data-tool]").forEach((button) => {
      button.classList.toggle("active", button.dataset.tool === tool);
      button.setAttribute("aria-pressed", button.dataset.tool === tool ? "true" : "false");
    });
    const answerMode = $("answerMode");
    answerMode.classList.toggle("active", tool === "v");
    canvas.classList.toggle("drawing-active", ["pen", "highlighter", "eraser"].includes(tool));
    answerLayer.classList.toggle("answers-interactive", tool === "v" || tool === "edit");
    refreshControls();
    updateReadInteractivity();
    if (tool !== "edit") selectedZoneId = null;
    renderAnswers();
    saveState();
  }

  let readOn = false;
  function setReadOn(on) {
    readOn = Boolean(on);
    const b = $("readToggle");
    b.setAttribute("aria-pressed", String(readOn));
    b.textContent = readOn ? "🔊 報讀：開" : "🔇 報讀：關";
    if (!readOn) stopSpeaking();
    updateReadInteractivity();
    showToast(readOn ? "報讀已開啟：點題目文字就會唸出來。" : "報讀已關閉。", 2200);
  }
  function updateReadInteractivity() {
    const tapRead = $("readOnTap") && $("readOnTap").checked;
    readLayer.classList.toggle("read-interactive", tool === "read" || (mode === "student" && tool === "v" && tapRead) || (REVEAL_ONLY && readOn && tool === "v"));
  }

  function setZoomMode(m) {
    if (!["fit", "width", "custom"].includes(m)) return;
    zoomMode = m;
    $("fitZoom").classList.toggle("active", m === "fit");
    $("widthZoom").classList.toggle("active", m === "width");
    $("topFit").setAttribute("aria-pressed", String(m === "fit"));
    $("topWidth").setAttribute("aria-pressed", String(m === "width"));
    applyScale();
  }

  function changeZoom(direction) {
    const fitScale = calculateScale("fit");
    const currentScale = calculateScale(zoomMode);
    zoomFactor = clamp((currentScale / fitScale) * (direction > 0 ? 1.15 : 1 / 1.15), 0.2, 5);
    zoomMode = "custom";
    $("topFit").setAttribute("aria-pressed", "false");
    $("topWidth").setAttribute("aria-pressed", "false");
    $("fitZoom").classList.remove("active");
    $("widthZoom").classList.remove("active");
    applyScale();
  }

  function calculateScale(m) {
    const page = getPage();
    const availableWidth = Math.max(220, viewport.clientWidth - 32);
    const availableHeight = Math.max(220, viewport.clientHeight - 32);
    const fit = Math.min(availableWidth / page.width, availableHeight / page.height);
    if (m === "width") return Math.min(availableWidth, MAX_PAGE_WIDTH) / page.width;
    if (m === "custom") return fit * zoomFactor;
    return fit;
  }

  function applyScale() {
    const page = getPage();
    const scale = calculateScale(zoomMode);
    const width = Math.max(1, Math.round(page.width * scale));
    const height = Math.max(1, Math.round(page.height * scale));
    stage.style.setProperty("--page-w", width + "px");
    stage.style.setProperty("--page-h", height + "px");
    stage.style.width = width + "px";
    stage.style.height = height + "px";
    $("zoomLabel").textContent = Math.round(scale * 100) + "%";
    resizeCanvas();
  }

  function resizeCanvas() {
    if (canvas.parentNode !== app) app.appendChild(canvas);
    const vr = viewport.getBoundingClientRect();
    canvas.style.left = vr.left + "px";
    canvas.style.top = vr.top + "px";
    canvas.style.width = Math.max(1, viewport.clientWidth) + "px";
    canvas.style.height = Math.max(1, viewport.clientHeight) + "px";
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    renderStrokes();
  }

  function placeZone(el, item) {
    el.style.left = clamp(Number(item.x) || 0, 0, 1) * 100 + "%";
    el.style.top = clamp(Number(item.y) || 0, 0, 1) * 100 + "%";
    el.style.width = clamp(Number(item.w) || 0.05, 0.001, 1) * 100 + "%";
    el.style.height = clamp(Number(item.h) || 0.04, 0.001, 1) * 100 + "%";
    const zh = item.kind === "multiline" ? Math.min(Number(item.h) || 0.04, 0.035) : (Number(item.h) || 0.04);
    el.style.setProperty("--zone-font", "clamp(11px, calc(var(--page-h) * " + zh.toFixed(4) + " * 0.62), 44px)");
  }

  /* ---------- 報讀 ---------- */

  const synth = window.speechSynthesis || null;
  let voice = null;
  let voiceName = safeStorageGet("pdfiw-voice") || "";
  let speakToken = 0;
  const voiceStyles = {
    normal: { rate: 1, pitch: 1 },
    gentle: { rate: 0.82, pitch: 0.95 },
    lively: { rate: 1.08, pitch: 1.25 },
    clear: { rate: 0.75, pitch: 1, pause: true }
  };

  function pickVoice() {
    if (!synth) return;
    const vs = synth.getVoices();
    if (voiceName) { const v = vs.find((x) => x.name === voiceName); if (v) { voice = v; return; } }
    voice = vs.find((v) => /zh[-_]TW/i.test(v.lang)) || vs.find((v) => /zh[-_](HK|Hant)/i.test(v.lang)) || vs.find((v) => /^zh/i.test(v.lang)) || null;
  }

  function fillVoices() {
    if (!synth) return;
    const sel = $("voiceSel");
    const vs = synth.getVoices().filter((v) => /^zh|cmn|yue/i.test(v.lang));
    if (!vs.length) return;
    sel.innerHTML = "";
    const auto = document.createElement("option"); auto.value = ""; auto.textContent = "自動（中文）"; sel.appendChild(auto);
    vs.forEach((v) => { const o = document.createElement("option"); o.value = v.name; o.textContent = v.name + "（" + v.lang + "）"; sel.appendChild(o); });
    sel.value = vs.some((v) => v.name === voiceName) ? voiceName : "";
    pickVoice();
  }

  // 數學符號改成台灣國小課本的唸法（老師寫好的口語文字不受影響）
  const UNI_FRAC = { "½": "2分之1", "⅓": "3分之1", "⅔": "3分之2", "¼": "4分之1", "¾": "4分之3", "⅕": "5分之1", "⅖": "5分之2", "⅗": "5分之3", "⅘": "5分之4", "⅙": "6分之1", "⅚": "6分之5", "⅛": "8分之1", "⅜": "8分之3", "⅝": "8分之5", "⅞": "8分之7" };
  const UNITS = [
    ["km²", "平方公里"], ["cm²", "平方公分"], ["m²", "平方公尺"], ["cm³", "立方公分"], ["m³", "立方公尺"],
    ["km2", "平方公里"], ["cm2", "平方公分"], ["m2", "平方公尺"], ["cm3", "立方公分"], ["m3", "立方公尺"],
    ["mm", "毫米"], ["cm", "公分"], ["km", "公里"], ["kg", "公斤"], ["mg", "毫克"], ["mL", "毫公升"], ["ml", "毫公升"],
    ["m", "公尺"], ["g", "公克"], ["L", "公升"], ["ℓ", "公升"], ["t", "公噸"]
  ];
  const D = "(\\d+(?:\\.\\d+)?)";
  function intToZh(numStr) {
    const DIG = "零一二三四五六七八九";
    const n = String(numStr).replace(/^0+(?=\d)/, "");
    if (n.length > 16) return n.split("").map((d) => DIG[d]).join("");
    const group = (g, lead) => {
      const units = ["千", "百", "十", ""];
      const s4 = g.padStart(4, "0");
      let out = "", zero = false;
      for (let k = 0; k < 4; k += 1) {
        const d = Number(s4[k]);
        if (d === 0) { if (out) zero = true; continue; }
        if (zero) { out += "零"; zero = false; }
        let w = DIG[d];
        if (d === 2 && (k === 0 || k === 1)) w = "兩";
        if (d === 1 && k === 2 && !out && lead) w = "";
        out += w + units[k];
      }
      return out;
    };
    if (/^0+$/.test(n)) return "零";
    const big = ["", "萬", "億", "兆"];
    const groups = [];
    for (let e = n.length; e > 0; e -= 4) groups.unshift(n.slice(Math.max(0, e - 4), e));
    let res = "", needZero = false;
    groups.forEach((g, idx) => {
      const unit = big[groups.length - 1 - idx];
      if (/^0+$/.test(g)) { needZero = res !== ""; return; }
      if (res && (needZero || g[0] === "0")) res += "零";
      let w = group(g, idx === 0);
      if (unit && w === "二") w = "兩";
      res += w + unit;
      needZero = false;
    });
    return res;
  }
  function numToZh(m) {
    const DIG = "零一二三四五六七八九";
    const [ip, dp] = String(m).split(".");
    let out = intToZh(ip);
    if (dp !== undefined) out += "點" + dp.split("").map((d) => DIG[d]).join("");
    return out;
  }
  function mathToSpeech(text) {
    let t = String(text || "").replace(/[０-９．＋－＝％／：＜＞]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    t = t.replace(/[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/g, (c) => UNI_FRAC[c]);
    t = t.replace(/(\d+)\s*又\s*(\d+)\s*\/\s*(\d+)/g, "$1又$3分之$2")          // 2又3/4 → 2又4分之3
      .replace(/(\d+)\s+(\d+)\s*\/\s*(\d+)/g, "$1又$3分之$2")                  // 2 3/4 → 2又4分之3
      .replace(/(\d+)\s*\/\s*(\d+)/g, "$2分之$1");                               // 3/4 → 4分之3
    t = t.replace(new RegExp(D + "\\s*°\\s*C", "g"), "攝氏$1度").replace(new RegExp(D + "\\s*%", "g"), "百分之$1");
    UNITS.forEach(([u, w]) => { t = t.replace(new RegExp(D + "\\s*" + u.replace(/[²³]/g, (c) => c) + "(?![A-Za-z0-9²³])", "g"), "$1" + w); });
    t = t.replace(/(\d)\s*(?:…+|\.{3,})\s*(\d)/g, "$1餘$2")                      // 17÷5＝3…2
      .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*:)/g, (m, h, mi) => /比/.test(t) ? h + "比" + mi : h + "點" + (mi === "00" ? "" : (mi[0] === "0" ? "零" + mi[1] : mi) + "分"))
      .replace(/(\d)\s*:\s*(\d)/g, "$1比$2");
    t = t.replace(/\s*(?:≧|≥)\s*/g, "大於或等於").replace(/\s*(?:≦|≤)\s*/g, "小於或等於").replace(/\s*≠\s*/g, "不等於")
      .replace(/\s*(?:≒|≈)\s*/g, "約等於").replace(/\s*=\s*/g, "等於")
      .replace(/([\d)）□?？])\s*>\s*(?=[\d(（□?？])/g, "$1大於").replace(/([\d)）□?？])\s*<\s*(?=[\d(（□?？])/g, "$1小於")
      .replace(/\s*[×＊]\s*/g, "乘以").replace(/(\d|[)）□])\s*[✕xX*]\s*(?=[\d(（□])/g, "$1乘以")
      .replace(/\s*÷\s*/g, "除以")
      .replace(/\s*\+\s*/g, "加").replace(/([\d)）□?？])\s*[-−–]\s*(?=[\d(（□?？])/g, "$1減")
      .replace(/π/g, "派").replace(/∠/g, "角").replace(/△/g, "三角形").replace(/⊥/g, "垂直於")
      .replace(/(等於|是)\s*[?？]/g, "$1多少")
      .replace(/(\d+)\s*²/g, "$1的平方").replace(/(\d+)\s*³/g, "$1的立方");
    t = t.replace(/(^|[^\d.第])2\s*(?=(?:個|隻|本|支|枝|張|條|顆|位|名|人|元|塊|台|輛|杯|碗|瓶|包|盒|把|件|次|天|週|倍|朵|根|片|頁|堂|組|袋|盒|公|小時|分鐘|點|歲|層|排|列|條))/g, "$1兩");
    // 其餘阿拉伯數字一律轉成台灣唸法：3.14 → 三點一四，105 → 一百零五，200 → 兩百。
    t = t.replace(/\d+(?:\.\d+)?/g, (m) => numToZh(m));
    return t;
  }

  function cleanForSpeech(text) {
    return mathToSpeech(String(text || "")
      .replace(/[（(]\s*[　 ]*\s*[）)]/g, "，空格，")
      .replace(/_{2,}|＿{1,}|〔\s*〕/g, "，空格，"))
      .replace(/□+/g, "，空格，")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitChunks(text, pauseMode) {
    const cleaned = cleanForSpeech(text);
    const parts = cleaned.split(pauseMode ? /(?<=[，,、。！？!?；;：:])/ : /(?<=[。！？!?；;\n])/).map((s) => s.trim()).filter(Boolean);
    const out = [];
    parts.forEach((p) => { while (p.length > 120) { out.push(p.slice(0, 120)); p = p.slice(120); } if (p) out.push(p); });
    return out.length ? out : [cleaned];
  }

  function stopSpeaking() {
    speakToken += 1;
    if (synth) synth.cancel();
    document.querySelectorAll(".read-zone.reading").forEach((el) => el.classList.remove("reading"));
    $("stopRead").hidden = true;
    $("readPage").hidden = false;
  }

  function speak(text, opts) {
    opts = opts || {};
    if (!synth) { showToast("這個瀏覽器不支援語音報讀，建議使用 Chrome 或 Edge。", 3600); if (opts.onDone) opts.onDone(); return; }
    if (!opts.keep) stopSpeaking();
    const token = speakToken;
    const style = voiceStyles[$("voiceStyle").value] || voiceStyles.normal;
    const baseRate = Number($("rateInput").value) || 0.9;
    const chunks = splitChunks(text, style.pause);
    $("stopRead").hidden = false;
    $("readPage").hidden = true;
    let i = 0;
    const next = () => {
      if (token !== speakToken) return;
      if (i >= chunks.length) { if (opts.onDone) opts.onDone(); else stopSpeaking(); return; }
      const u = new SpeechSynthesisUtterance(chunks[i]);
      i += 1;
      u.lang = "zh-TW";
      if (voice) u.voice = voice;
      u.rate = clamp(baseRate * style.rate, 0.3, 2);
      u.pitch = style.pitch;
      u.onend = () => window.setTimeout(next, style.pause ? 350 : 60);
      u.onerror = () => window.setTimeout(next, 60);
      synth.speak(u);
    };
    next();
  }

  function readZone(read, el) {
    stopSpeaking();
    if (el) el.classList.add("reading");
    speak(read.text, { keep: true, onDone: () => { if (el) el.classList.remove("reading"); stopSpeaking(); } });
  }

  function readWholePage() {
    const reads = pageReads(currentPage);
    if (!reads.length) { showToast("這一頁沒有可朗讀的文字。老師可在答案設定加入 reads。", 3600); return; }
    stopSpeaking();
    const token = speakToken;
    let i = 0;
    const step = () => {
      if (token !== speakToken) return;
      document.querySelectorAll(".read-zone.reading").forEach((el) => el.classList.remove("reading"));
      if (i >= reads.length) { stopSpeaking(); return; }
      const r = reads[i];
      i += 1;
      const el = readLayer.querySelector('[data-read-id="' + cssEscape(r.id) + '"]');
      if (el) { el.classList.add("reading"); el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); }
      speak(r.text, { keep: true, onDone: () => window.setTimeout(step, 250) });
    };
    step();
  }

  function cssEscape(s) { return String(s).replace(/["\\]/g, "\\$&"); }

  function renderReads() {
    readLayer.innerHTML = "";
    pageReads(currentPage).forEach((r) => {
      const z = document.createElement("button");
      z.type = "button";
      z.className = "read-zone";
      z.dataset.readId = String(r.id);
      z.setAttribute("aria-label", "朗讀：" + String(r.text || "").slice(0, 40));
      z.tabIndex = -1;
      placeZone(z, r);
      z.addEventListener("click", () => readZone(r, z));
      if (REVEAL_ONLY && data.readIcons) {
        const icon = document.createElement("button");
        icon.type = "button";
        icon.className = "read-icon";
        icon.textContent = "🔊";
        icon.title = "朗讀這一題";
        icon.setAttribute("aria-label", "朗讀：" + String(r.text || "").slice(0, 40));
        icon.addEventListener("click", (ev) => { ev.stopPropagation(); readZone(r, z); });
        const rx = Number(r.x) || 0, ry = Number(r.y) || 0, rw = Number(r.w) || 0, rh = Number(r.h) || 0;
        if (r.icon === "inside") {
          icon.style.left = "calc(" + ((rx + rw) * 100) + "% - var(--read-icon))";
          icon.style.top = "calc(" + ((ry + rh) * 100) + "% - var(--read-icon))";
        } else {
          icon.style.left = "calc(" + (Math.min(1, rx + rw) * 100) + "% + 2px)";
          icon.style.top = (ry * 100) + "%";
        }
        readLayer.appendChild(z);
        readLayer.appendChild(icon);
        return;
      }
      readLayer.appendChild(z);
    });
  }

  /* ---------- 學生作答與批改 ---------- */

  function normalize(value) {
    let s = String(value == null ? "" : value);
    try { s = s.normalize("NFKC"); } catch (_) { /* 舊瀏覽器 */ }
    s = s.replace(/\s+/g, "").toLowerCase();
    s = s.replace(/[oO〇◯Ｏ○]/g, "○").replace(/[xX×✕✗╳Ｘ]/g, "✕").replace(/[✓✔ˇ√]/g, "✓");
    s = s.replace(/[。．.，,、]$/g, "");
    return s;
  }

  function acceptedValues(a) {
    const list = [a.answer].concat(Array.isArray(a.accept) ? a.accept : []);
    return list.filter((v) => v != null && v !== "").map(normalize);
  }

  function isStudentZone(a) {
    if (a.student === false) return false;
    return ["text", "multiline", "fraction", "check", "circle", "option"].includes(a.kind || "text");
  }

  function isOpen(a) {
    return (a.kind === "multiline" && a.grade !== "exact") || a.grade === "open";
  }

  function gradingItems(page) {
    const items = [];
    const groups = {};
    pageAnswers(page).forEach((a) => {
      if (!isStudentZone(a)) return;
      if (a.kind === "option") {
        const g = String(a.group || a.id);
        if (!groups[g]) { groups[g] = { type: "group", id: "group:" + g, group: g, options: [], label: a.groupLabel || g }; items.push(groups[g]); }
        groups[g].options.push(a);
      } else {
        items.push({ type: "single", id: a.id, answer: a, label: a.label || "" });
      }
    });
    return items;
  }

  function gradeItem(item, state) {
    if (item.type === "group") {
      const picked = item.options.filter((o) => state.responses[o.id]).map((o) => o.id).sort();
      const correct = item.options.filter((o) => o.correct).map((o) => o.id).sort();
      if (!picked.length) return "empty";
      return picked.join("|") === correct.join("|") ? "ok" : "bad";
    }
    const a = item.answer;
    const r = state.responses[a.id];
    const kind = a.kind || "text";
    if (kind === "check" || kind === "circle") return r ? "ok" : "empty";
    if (kind === "fraction") {
      if (!r || (!r.n && !r.d)) return "empty";
      const okN = normalize(r.n) === normalize(a.numerator);
      const okD = normalize(r.d) === normalize(a.denominator);
      const alt = (Array.isArray(a.accept) ? a.accept : []).map(normalize).includes(normalize((r.n || "") + "/" + (r.d || "")));
      return (okN && okD) || alt ? "ok" : "bad";
    }
    if (r == null || String(r).trim() === "") return "empty";
    if (isOpen(a)) return "open";
    return acceptedValues(a).includes(normalize(r)) ? "ok" : "bad";
  }

  function correctText(a) {
    if (a.kind === "fraction") return a.numerator + "/" + a.denominator;
    if (a.kind === "check") return "✓";
    if (a.kind === "circle") return "○";
    return String(a.answer == null ? "" : a.answer);
  }

  function responseText(item, state) {
    if (item.type === "group") return item.options.filter((o) => state.responses[o.id]).map((o) => o.text || o.value || o.id).join("、") || "（未作答）";
    const r = state.responses[item.answer.id];
    if (r == null || r === "") return "（未作答）";
    if (typeof r === "object") return (r.n || "") + "/" + (r.d || "");
    if (r === true) return "✓";
    return String(r);
  }

  function checkPage() {
    stopSpeaking();
    hideChoicePop();
    const state = pageStates[currentPage];
    const items = gradingItems(currentPage);
    if (!items.length) { showToast("這一頁沒有可以對答案的題目，可以用畫筆作答。", 3200); return; }
    let ok = 0, bad = 0, open = 0, empty = 0;
    const wrongList = [];
    items.forEach((item) => {
      const res = gradeItem(item, state);
      state.results[item.id] = res;
      if (res === "bad" || res === "empty") state.attempts[item.id] = (state.attempts[item.id] || 0) + 1;
      if (res === "ok") ok += 1;
      else if (res === "open") open += 1;
      else if (res === "empty") { empty += 1; wrongList.push((item.label || "第 " + (items.indexOf(item) + 1) + " 格") + "：未作答"); }
      else { bad += 1; wrongList.push((item.label || "第 " + (items.indexOf(item) + 1) + " 格") + "：" + responseText(item, state)); }
    });
    const closed = items.length - open;
    records.push({ time: new Date().toLocaleString("zh-TW", { hour12: false }), page: currentPage + 1, ok, total: closed, open, empty, wrong: wrongList });
    safeStorageSet(storageKey + ":records", JSON.stringify(records));
    renderAnswers();
    renderPageScore();
    saveState();
    if (bad + empty === 0) speak(closed ? "太棒了，全部答對！" : "寫好了，請老師看看你的答案。");
    else speak("答對 " + ok + " 題。橘色的地方再想一想。");
    pageScore.scrollIntoView({ block: "nearest" });
  }

  function renderPageScore() {
    const state = pageStates[currentPage];
    const items = gradingItems(currentPage);
    const checked = items.filter((i) => state.results[i.id]);
    if (mode !== "student" || !checked.length) { pageScore.hidden = true; return; }
    const ok = checked.filter((i) => state.results[i.id] === "ok").length;
    const open = checked.filter((i) => state.results[i.id] === "open").length;
    const closed = items.length - open;
    const need = checked.filter((i) => ["bad", "empty"].includes(state.results[i.id])).length;
    pageScore.hidden = false;
    pageScore.classList.toggle("need-retry", need > 0);
    let text;
    if (need > 0) text = "答對 " + ok + " 題，還有 " + need + " 題再想想。橘色的地方改好，再按「✔ 對答案」。";
    else if (closed) text = "🎉 太棒了！這一頁全部答對（" + ok + "／" + closed + "）。" + (currentPage < pageCount - 1 ? "按「下一頁 ▶」繼續。" : "整份都寫完了！");
    else text = "寫好了！請老師看看你的答案。";
    if (open && need === 0) text += "　★ 寫想法的題目，請老師批閱。";
    pageScore.textContent = text;
  }

  function retryPage() {
    if (!window.confirm("要清除本頁的作答，重新作答嗎？（筆跡不會清除）")) return;
    const st = pageStates[currentPage];
    st.responses = {}; st.results = {}; st.attempts = {};
    renderAnswers(); renderPageScore(); saveState();
  }

  function setResponse(a, value) {
    const st = pageStates[currentPage];
    st.responses[a.id] = value;
    // 改答案後，清掉這一格的批改結果。
    const itemId = a.kind === "option" ? "group:" + String(a.group || a.id) : a.id;
    delete st.results[itemId];
    saveState();
  }

  function resultFor(a) {
    const st = pageStates[currentPage];
    const itemId = a.kind === "option" ? "group:" + String(a.group || a.id) : a.id;
    return { res: st.results[itemId], attempts: st.attempts[itemId] || 0 };
  }

  function decorateResult(zone, a) {
    const { res, attempts } = resultFor(a);
    if (!res) return;
    if (a.kind === "option") {
      // 選項只在被選的那一格標示結果；答錯兩次後標出正確選項。
      const picked = pageStates[currentPage].responses[a.id];
      if (picked) zone.classList.add(res === "ok" ? "result-ok" : "result-bad");
      if (picked) addBadge(zone, res === "ok" ? "✓" : "再想想");
      if (res === "bad" && attempts >= 2 && a.correct && !picked) { zone.classList.add("result-ok"); addBadge(zone, "✓"); const m = document.createElement("span"); m.className = "option-mark"; m.style.borderStyle = "dashed"; zone.appendChild(m); }
      return;
    }
    if (res === "ok") { zone.classList.add("result-ok"); addBadge(zone, "✓"); }
    else if (res === "open") { zone.classList.add("result-open"); addBadge(zone, "★"); addRef(zone, "參考答案：" + correctText(a)); }
    else if (res === "bad" || res === "empty") {
      zone.classList.add("result-bad"); addBadge(zone, res === "empty" ? "還沒寫" : "再想想");
      if (attempts >= 2 && !(a.kind === "check" || a.kind === "circle")) addRef(zone, "正確答案：" + correctText(a));
    }
  }

  function addBadge(zone, text) { const b = document.createElement("span"); b.className = "result-badge" + (text.length > 1 ? " wide" : ""); b.textContent = text; zone.appendChild(b); }
  function addRef(zone, text) { const r = document.createElement("span"); r.className = "ref-answer"; r.textContent = text; zone.appendChild(r); }

  function renderStudentZone(zone, a) {
    const st = pageStates[currentPage];
    const kind = a.kind || "text";
    const label = a.label || "作答格";
    zone.classList.add("student-zone");
    if (kind === "option") {
      zone.classList.add("option-zone");
      const picked = Boolean(st.responses[a.id]);
      zone.classList.toggle("picked", picked);
      zone.setAttribute("aria-pressed", String(picked));
      zone.setAttribute("aria-label", (a.text ? "選項 " + a.text : label));
      if (picked) { const m = document.createElement("span"); m.className = "option-mark"; zone.appendChild(m); }
      zone.addEventListener("click", () => pickOption(a));
      return;
    }
    if (kind === "check" || kind === "circle") {
      const picked = Boolean(st.responses[a.id]);
      zone.classList.add("option-zone");
      zone.setAttribute("aria-pressed", String(picked));
      zone.setAttribute("aria-label", label);
      if (picked) { const m = document.createElement("span"); if (kind === "check") { m.textContent = "✓"; m.style.color = "var(--student)"; m.style.fontSize = "1.3em"; } else { m.className = "option-mark"; } zone.appendChild(m); }
      zone.addEventListener("click", () => { setResponse(a, !picked); renderAnswers(); });
      return;
    }
    if (Array.isArray(a.choices) && a.choices.length) {
      const btn = document.createElement("span");
      const val = st.responses[a.id];
      btn.className = "student-choice" + (val ? "" : " empty");
      btn.textContent = val || "";
      btn.setAttribute("role", "button");
      btn.tabIndex = 0;
      btn.setAttribute("aria-label", label + (val ? "，已選 " + val : "，請選擇"));
      zone.appendChild(btn);
      const open = (ev) => { ev.stopPropagation(); showChoicePop(a, btn); };
      zone.addEventListener("click", open);
      btn.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(ev); } });
      return;
    }
    if (kind === "fraction") {
      const wrap = document.createElement("span");
      wrap.className = "student-frac";
      const val = st.responses[a.id] || {};
      ["n", "d"].forEach((part) => {
        const inp = document.createElement("input");
        inp.className = "student-input";
        inp.value = val[part] || "";
        inp.inputMode = "numeric";
        inp.setAttribute("aria-label", label + (part === "n" ? " 分子" : " 分母"));
        inp.addEventListener("input", () => { const cur = Object.assign({}, st.responses[a.id] || {}); cur[part] = inp.value; setResponse(a, cur); clearZoneResult(zone); });
        wrap.appendChild(inp);
      });
      zone.appendChild(wrap);
      return;
    }
    const inp = document.createElement(kind === "multiline" ? "textarea" : "input");
    inp.className = "student-input";
    inp.value = st.responses[a.id] || "";
    inp.setAttribute("aria-label", label);
    inp.autocomplete = "off";
    inp.spellcheck = false;
    if (a.inputmode) inp.inputMode = a.inputmode;
    else if (/^[\d.\-+/]+$/.test(String(a.answer || ""))) inp.inputMode = "decimal";
    inp.addEventListener("input", () => { setResponse(a, inp.value); clearZoneResult(zone); });
    zone.appendChild(inp);
  }

  function clearZoneResult(zone) {
    zone.classList.remove("result-ok", "result-bad", "result-open");
    zone.querySelectorAll(".result-badge, .ref-answer").forEach((el) => el.remove());
  }

  function pickOption(a) {
    const st = pageStates[currentPage];
    const g = String(a.group || a.id);
    const groupOpts = pageAnswers(currentPage).filter((o) => o.kind === "option" && String(o.group || o.id) === g);
    const multi = groupOpts.some((o) => o.multi);
    const was = Boolean(st.responses[a.id]);
    if (!multi) groupOpts.forEach((o) => { delete st.responses[o.id]; });
    if (!was || multi) st.responses[a.id] = !was;
    if (!st.responses[a.id]) delete st.responses[a.id];
    delete st.results["group:" + g];
    saveState();
    renderAnswers();
    if (a.text && $("readOnTap").checked && st.responses[a.id]) speak(a.text);
  }

  function showChoicePop(a, anchor) {
    choicePop.innerHTML = "";
    const st = pageStates[currentPage];
    a.choices.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c;
      b.setAttribute("role", "option");
      b.addEventListener("click", () => { setResponse(a, c); hideChoicePop(); renderAnswers(); if ($("readOnTap").checked) speak(c); });
      choicePop.appendChild(b);
    });
    const say = document.createElement("button");
    say.type = "button"; say.className = "speak-chip"; say.textContent = "🔊 唸選項";
    say.addEventListener("click", () => speak(a.choices.join("，")));
    choicePop.appendChild(say);
    if (st.responses[a.id]) {
      const clr = document.createElement("button");
      clr.type = "button"; clr.className = "speak-chip"; clr.textContent = "清除";
      clr.addEventListener("click", () => { setResponse(a, ""); hideChoicePop(); renderAnswers(); });
      choicePop.appendChild(clr);
    }
    choicePop.hidden = false;
    const r = anchor.getBoundingClientRect();
    const pw = choicePop.offsetWidth, ph = choicePop.offsetHeight;
    let left = clamp(r.left, 8, window.innerWidth - pw - 8);
    let top = r.bottom + 6;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
    choicePop.style.left = left + "px";
    choicePop.style.top = top + "px";
    const first = choicePop.querySelector("button");
    if (first) first.focus({ preventScroll: true });
  }

  function hideChoicePop() { choicePop.hidden = true; }

  /* ---------- 老師講解：點答案 ---------- */

  function renderAnswerContent(zone, answer, visible) {
    if (!visible) return;
    if (answer.kind === "note") { zone.textContent = "ⓘ"; return; }
    if (answer.kind === "fraction") {
      const fraction = document.createElement("span");
      fraction.className = "fraction";
      const numerator = document.createElement("span"); numerator.className = "numerator"; numerator.textContent = answer.numerator || "";
      const denominator = document.createElement("span"); denominator.className = "denominator"; denominator.textContent = answer.denominator || "";
      fraction.append(numerator, denominator);
      zone.appendChild(fraction);
      return;
    }
    if (answer.kind === "circle" || answer.kind === "option") {
      const circle = document.createElement("span"); circle.className = "circle-mark"; zone.appendChild(circle); return;
    }
    if (answer.kind === "line") {
      const ns = "http" + "://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.classList.add("line-mark");
      svg.setAttribute("viewBox", "0 0 100 100");
      svg.setAttribute("preserveAspectRatio", "none");
      const line = document.createElementNS(ns, "line");
      const ax = Number(answer.x) || 0, ay = Number(answer.y) || 0, aw = Number(answer.w) || 1, ah = Number(answer.h) || 1;
      line.setAttribute("x1", answer.x1 == null ? "0" : String(((Number(answer.x1) - ax) / aw) * 100));
      line.setAttribute("y1", answer.y1 == null ? "0" : String(((Number(answer.y1) - ay) / ah) * 100));
      line.setAttribute("x2", String(answer.x2 == null ? 100 : ((Number(answer.x2) - ax) / aw) * 100));
      line.setAttribute("y2", String(answer.y2 == null ? 100 : ((Number(answer.y2) - ay) / ah) * 100));
      line.setAttribute("stroke-width", String(answer.strokeWidth || 4));
      svg.appendChild(line);
      zone.appendChild(svg);
      return;
    }
    const text = document.createElement("span");
    text.textContent = String(answer.answer == null ? "" : answer.answer);
    if (answer.kind === "check") text.className = "check-mark";
    if (answer.kind === "multiline") { text.style.whiteSpace = "pre-wrap"; text.style.textAlign = "left"; }
    zone.appendChild(text);
  }

  function toggleAnswer(answer) {
    const state = pageStates[currentPage];
    state.visible[answer.id] = !state.visible[answer.id];
    renderAnswers();
    saveState();
    if (answer.kind === "note" && state.visible[answer.id]) showToast(answer.note || "這一處需要教師確認。", 6000);
  }

  function setAllAnswers(visible) {
    const state = pageStates[currentPage];
    pageAnswers(currentPage).forEach((answer) => { state.visible[answer.id] = visible; });
    renderAnswers();
    saveState();
  }

  function renderAnswers() {
    const active = document.activeElement;
    const focusId = active && active.closest && active.closest(".answer-zone") ? active.closest(".answer-zone").dataset.answerId : null;
    answerLayer.innerHTML = "";
    answerLayer.classList.toggle("editing", tool === "edit");
    if (tool === "edit") { renderEditZones(); return; }
    const state = pageStates[currentPage];
    pageAnswers(currentPage).forEach((answer) => {
      const zone = document.createElement(mode === "student" ? "div" : "button");
      if (mode === "teacher") zone.type = "button";
      zone.className = "answer-zone";
      zone.dataset.answerId = String(answer.id);
      placeZone(zone, answer);
      if (mode === "student") {
        if (!isStudentZone(answer)) return;
        renderStudentZone(zone, answer);
        decorateResult(zone, answer);
      } else {
        if (answer.kind === "option" && !answer.correct) return;
        const visible = Boolean(state.visible[answer.id]);
        zone.classList.add(visible ? "answer-visible" : "answer-hidden");
        if (answer.kind === "note") zone.classList.add("note-zone");
        if (answer.work) zone.classList.add("work-zone");
        zone.dataset.visible = String(visible);
        zone.setAttribute("aria-label", answer.label || "答案位置");
        zone.setAttribute("aria-pressed", String(visible));
        if (hintVisible) zone.classList.add("hint-visible");
        renderAnswerContent(zone, answer, visible);
        zone.addEventListener("click", () => toggleAnswer(answer));
      }
      answerLayer.appendChild(zone);
    });
    if (focusId) {
      const z = answerLayer.querySelector('[data-answer-id="' + cssEscape(focusId) + '"] input, [data-answer-id="' + cssEscape(focusId) + '"] textarea');
      if (z) z.focus({ preventScroll: true });
    }
  }

  /* ---------- 老師：答案位置校正 ---------- */

  function editLabel(item, isRead) {
    if (isRead) return "讀：" + String(item.text || "").slice(0, 10);
    if (item.kind === "option") return (item.correct ? "✓選項 " : "選項 ") + (item.group || "");
    if (item.kind === "fraction") return item.numerator + "/" + item.denominator;
    if (item.kind === "note") return "說明";
    return String(item.answer == null ? item.kind : item.answer).slice(0, 12);
  }

  function renderEditZones() {
    // 朗讀區先畫、答案框後畫，答案框在上層比較好拖曳。
    const items = pageReads(currentPage).map((r) => ({ item: r, isRead: true })).concat(pageAnswers(currentPage).map((a) => ({ item: a, isRead: false })));
    items.forEach(({ item, isRead }) => {
      const zone = document.createElement("div");
      zone.className = "answer-zone" + (isRead ? " read-zone-edit" : "") + (selectedZoneId === item.id ? " selected" : "");
      zone.dataset.answerId = String(item.id);
      placeZone(zone, item);
      const tag = document.createElement("span"); tag.className = "zone-tag"; tag.textContent = editLabel(item, isRead); zone.appendChild(tag);
      const handle = document.createElement("span"); handle.className = "resize-handle"; zone.appendChild(handle);
      zone.addEventListener("pointerdown", (ev) => beginZoneDrag(ev, item, zone, ev.target === handle));
      zone.addEventListener("dblclick", () => editZoneValue(item, isRead));
      answerLayer.appendChild(zone);
    });
  }

  function beginZoneDrag(ev, item, zone, resizing) {
    ev.preventDefault();
    ev.stopPropagation();
    selectedZoneId = item.id;
    answerLayer.querySelectorAll(".selected").forEach((el) => el.classList.remove("selected"));
    zone.classList.add("selected");
    const rect = stage.getBoundingClientRect();
    const start = { x: ev.clientX, y: ev.clientY, ix: item.x, iy: item.y, iw: item.w, ih: item.h };
    // 連線題：記住端點在框內的相對位置，移動或縮放時一起調整。
    const rel = item.kind === "line" ? {
      a: [((item.x1 != null ? item.x1 : item.x) - item.x) / item.w, ((item.y1 != null ? item.y1 : item.y) - item.y) / item.h],
      b: [((item.x2 != null ? item.x2 : item.x + item.w) - item.x) / item.w, ((item.y2 != null ? item.y2 : item.y + item.h) - item.y) / item.h]
    } : null;
    zone.setPointerCapture(ev.pointerId);
    const move = (e) => {
      const dx = (e.clientX - start.x) / rect.width;
      const dy = (e.clientY - start.y) / rect.height;
      if (resizing) {
        item.w = round4(clamp(start.iw + dx, 0.005, 1 - item.x));
        item.h = round4(clamp(start.ih + dy, 0.005, 1 - item.y));
      } else {
        item.x = round4(clamp(start.ix + dx, 0, 1 - item.w));
        item.y = round4(clamp(start.iy + dy, 0, 1 - item.h));
      }
      if (rel) {
        item.x1 = round4(item.x + rel.a[0] * item.w); item.y1 = round4(item.y + rel.a[1] * item.h);
        item.x2 = round4(item.x + rel.b[0] * item.w); item.y2 = round4(item.y + rel.b[1] * item.h);
      }
      placeZone(zone, item);
    };
    const up = () => {
      zone.removeEventListener("pointermove", move);
      zone.removeEventListener("pointerup", up);
      zone.removeEventListener("pointercancel", up);
      saveEdits();
    };
    zone.addEventListener("pointermove", move);
    zone.addEventListener("pointerup", up);
    zone.addEventListener("pointercancel", up);
  }

  function round4(v) { return Math.round(v * 10000) / 10000; }

  function editZoneValue(item, isRead) {
    if (isRead) {
      const t = window.prompt("朗讀文字", item.text || "");
      if (t != null) item.text = t;
    } else if (item.kind === "option") {
      const t = window.prompt("這個選項是正確答案嗎？輸入 1 為正確、0 為錯誤", item.correct ? "1" : "0");
      if (t != null) item.correct = t.trim() === "1";
    } else if (item.kind === "fraction") {
      const t = window.prompt("分數答案（例如 3/4）", item.numerator + "/" + item.denominator);
      if (t != null && t.includes("/")) { const [n, d] = t.split("/"); item.numerator = n.trim(); item.denominator = d.trim(); }
    } else if (item.kind === "note") {
      const t = window.prompt("說明文字", item.note || "");
      if (t != null) item.note = t;
    } else if (item.kind !== "line") {
      const t = window.prompt("答案（可接受的其他寫法用 | 分隔，例如 24|二十四）", [item.answer].concat(item.accept || []).filter((v) => v != null).join("|"));
      if (t != null) { const parts = t.split("|").map((s) => s.trim()).filter(Boolean); item.answer = parts[0] || ""; item.accept = parts.slice(1); }
    }
    saveEdits();
    renderAnswers();
  }

  function addZone() {
    if (mode !== "teacher") return;
    const kind = window.prompt("新增哪一種框？\n1 填空答案　2 選項（點選）　3 朗讀區", "1");
    if (kind == null) return;
    const id = "p" + (currentPage + 1) + "-new-" + Date.now().toString(36);
    if (kind.trim() === "3") {
      const t = window.prompt("朗讀文字", "");
      if (t == null) return;
      data.reads.push({ id, page: currentPage, x: 0.1, y: 0.45, w: 0.8, h: 0.05, text: t });
    } else if (kind.trim() === "2") {
      const g = window.prompt("題號（同一題的選項要用同一個題號）", "q1");
      if (g == null) return;
      const c = window.prompt("這個選項是正確答案嗎？1 正確、0 錯誤", "0");
      data.answers.push({ id, page: currentPage, kind: "option", group: g, correct: String(c).trim() === "1", x: 0.45, y: 0.45, w: 0.05, h: 0.035, label: g + " 選項" });
    } else {
      const t = window.prompt("答案（可接受的其他寫法用 | 分隔）", "");
      if (t == null) return;
      const parts = t.split("|").map((s) => s.trim()).filter(Boolean);
      data.answers.push({ id, page: currentPage, kind: "text", x: 0.42, y: 0.45, w: 0.12, h: 0.04, answer: parts[0] || "", accept: parts.slice(1), label: "新增答案" });
    }
    selectedZoneId = id;
    saveEdits();
    setTool("edit");
    showToast("新框出現在頁面中央，請拖曳到正確位置。", 3200);
  }

  function deleteSelectedZone() {
    if (!selectedZoneId) return;
    const before = data.answers.length + data.reads.length;
    data.answers = data.answers.filter((a) => a.id !== selectedZoneId);
    data.reads = data.reads.filter((r) => r.id !== selectedZoneId);
    if (data.answers.length + data.reads.length !== before) { selectedZoneId = null; saveEdits(); renderAnswers(); showToast("已刪除這個框。", 2000); }
  }

  function manifestJson() {
    return JSON.stringify({ title: data.title, version: data.version, source: data.source, sourceUrl: data.sourceUrl, pages: pageCount, sections: data.sections || [], answers: data.answers, reads: data.reads }, null, 2);
  }

  function copyText(text, okMsg) {
    const done = () => showToast(okMsg || "已複製。", 2400);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch (_) { showToast("無法自動複製，請手動選取。", 3000); }
    ta.remove();
  }

  function saveNewHtml() {
    const newData = Object.assign({}, data, { answers: data.answers, reads: data.reads });
    const json = JSON.stringify(newData).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
    const idx = PRISTINE.indexOf(ORIGINAL_DATA_TEXT);
    if (idx < 0) { showToast("無法產生新版檔案，請改用「複製 JSON」。", 3600); return; }
    const html = PRISTINE.slice(0, idx) + json + PRISTINE.slice(idx + ORIGINAL_DATA_TEXT.length);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    let name = "";
    try { name = decodeURIComponent((location.pathname.split("/").pop() || "").replace(/\.html?$/i, "")); } catch (_) { name = ""; }
    const fileName = (name || data.title || "互動學習單").replace(/_校正版$/, "") + "_校正版.html";
    downloadBlob(blob, fileName, "已存好校正後的新版 HTML。");
  }

  function downloadBlob(blob, fileName, okMsg) {
    // 本機開啟（file://）時瀏覽器常忽略下載檔名，Chrome／Edge 改用「另存新檔」視窗。
    if (location.protocol === "file:" && window.showSaveFilePicker) {
      window.showSaveFilePicker({ suggestedName: fileName, types: [{ description: "網頁", accept: { "text/html": [".html"] } }] })
        .then((handle) => handle.createWritable())
        .then((w) => w.write(blob).then(() => w.close()))
        .then(() => showToast(okMsg, 3200))
        .catch((err) => { if (!err || err.name !== "AbortError") anchorDownload(blob, fileName, okMsg); });
      return;
    }
    anchorDownload(blob, fileName, okMsg);
  }

  function anchorDownload(blob, fileName, okMsg) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    showToast(okMsg + (location.protocol === "file:" ? "如果下載的檔名不是 .html，請改名成「" + fileName + "」。" : ""), 5200);
  }

  /* ---------- 書寫 ---------- */

  function toNormalizedPoint(event) {
    const rect = stage.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width, -4, 5), y: clamp((event.clientY - rect.top) / rect.height, -4, 5) };
  }

  function renderStrokes() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = window.devicePixelRatio || 1;
    const context = canvas.getContext("2d");
    const sr = stage.getBoundingClientRect();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(ratio, 0, 0, ratio, (sr.left - rect.left) * ratio, (sr.top - rect.top) * ratio);
    drawAllStrokes(context, pageStates[currentPage].strokes, sr.width, sr.height);
  }

  function drawAllStrokes(context, strokes, width, height) {
    strokes.filter((s) => s.tool === "highlighter").forEach((s) => drawStroke(context, s, width, height));
    strokes.filter((s) => s.tool !== "highlighter").forEach((s) => drawStroke(context, s, width, height));
  }

  function drawStroke(context, stroke, width, height) {
    if (!stroke.points || !stroke.points.length) return;
    context.save();
    const isHi = stroke.tool === "highlighter";
    context.globalAlpha = isHi ? 0.31 : 1;
    if (isHi) context.globalCompositeOperation = "multiply";
    context.strokeStyle = stroke.color || "#c51f2d";
    context.fillStyle = stroke.color || "#c51f2d";
    context.lineWidth = Math.max(1, Number(stroke.size || 4) * width / 1000);
    context.lineCap = "round";
    context.lineJoin = "round";
    const first = stroke.points[0];
    context.beginPath();
    context.moveTo(first.x * width, first.y * height);
    stroke.points.slice(1).forEach((point) => context.lineTo(point.x * width, point.y * height));
    if (stroke.points.length === 1) {
      context.arc(first.x * width, first.y * height, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.stroke();
    }
    context.restore();
  }

  function distanceToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    if (!dx && !dy) return Math.hypot(px - ax, py - ay);
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function strokeHit(stroke, point, radius) {
    const points = stroke.points || [];
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      if (i === 0 && Math.hypot(point.x - a.x, point.y - a.y) <= radius) return true;
      if (i > 0) { const b = points[i - 1]; if (distanceToSegment(point.x, point.y, b.x, b.y, a.x, a.y) <= radius) return true; }
    }
    return false;
  }

  function currentStroke(points) {
    return { tool, color: tool === "highlighter" ? highlighterColor : penColor, size: tool === "highlighter" ? highlighterSize : penSize, points };
  }

  function finishDrawing() {
    if (!drawSession) return;
    const state = pageStates[currentPage];
    if (drawSession.kind === "draw" && drawSession.points.length) {
      state.undo.push(drawSession.before);
      state.redo = [];
      state.strokes = drawSession.before.concat([currentStroke(drawSession.points)]);
    } else if (drawSession.kind === "erase" && drawSession.changed) {
      state.undo.push(drawSession.before);
      state.redo = [];
    }
    drawSession = null;
    renderStrokes();
    refreshControls();
    saveState();
  }

  function pageAspect() { const p = getPage(); return (Number(p.height) || 842) / (Number(p.width) || 595); }

  // 補點：兩點距離太遠時中間補點，畫線更順、橡皮擦也能只擦掉一段。
  function appendPoint(points, to) {
    const from = points[points.length - 1];
    if (!from) { points.push(to); return; }
    const k = pageAspect();
    const d = Math.hypot(to.x - from.x, (to.y - from.y) * k);
    const n = Math.max(1, Math.ceil(d / 0.0025));
    for (let i = 1; i <= n; i += 1) points.push({ x: from.x + (to.x - from.x) * i / n, y: from.y + (to.y - from.y) * i / n });
  }

  // 橡皮擦：只擦掉碰到的那一段，筆畫其餘部分保留。
  function eraseAt(point) {
    const state = pageStates[currentPage];
    const k = pageAspect();
    const result = [];
    let changed = false;
    state.strokes.forEach((stroke) => {
      const r = (eraserSize / 2 + Number(stroke.size || 4) / 2) / 1000;
      let part = [];
      let hit = false;
      (stroke.points || []).forEach((q) => {
        if (Math.hypot(point.x - q.x, (point.y - q.y) * k) < r) { hit = true; if (part.length > 1) result.push(Object.assign({}, stroke, { points: part })); part = []; }
        else part.push(q);
      });
      if (!hit) { result.push(stroke); return; }
      changed = true;
      if (part.length > 1) result.push(Object.assign({}, stroke, { points: part }));
    });
    if (changed) state.strokes = result;
    return changed;
  }

  function eraseMove(point) {
    const last = drawSession.lastErase;
    if (last) {
      const n = Math.max(1, Math.ceil(Math.hypot(point.x - last.x, (point.y - last.y) * pageAspect()) / 0.003));
      for (let i = 1; i <= n; i += 1) if (eraseAt({ x: last.x + (point.x - last.x) * i / n, y: last.y + (point.y - last.y) * i / n })) drawSession.changed = true;
    } else if (eraseAt(point)) drawSession.changed = true;
    drawSession.lastErase = point;
  }

  function beginPointer(event) {
    if (!["pen", "highlighter", "eraser"].includes(tool)) return;
    if (drawSession || event.button > 0) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    const point = toNormalizedPoint(event);
    const state = pageStates[currentPage];
    if (tool === "eraser") {
      drawSession = { kind: "erase", before: clone(state.strokes), changed: false, lastErase: null, pointerId: event.pointerId };
      eraseMove(point);
    } else {
      drawSession = { kind: "draw", before: clone(state.strokes), points: [point], pointerId: event.pointerId };
      state.strokes = drawSession.before.concat([currentStroke(drawSession.points)]);
    }
    renderStrokes();
  }

  function movePointer(event) {
    if (!drawSession || event.pointerId !== drawSession.pointerId) return;
    event.preventDefault();
    const samples = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
    (samples.length ? samples : [event]).forEach((sample) => {
      const point = toNormalizedPoint(sample);
      if (drawSession.kind === "draw") appendPoint(drawSession.points, point);
      else eraseMove(point);
    });
    const state = pageStates[currentPage];
    if (drawSession.kind === "draw") state.strokes = drawSession.before.concat([currentStroke(drawSession.points)]);
    renderStrokes();
  }

  function undo() {
    const state = pageStates[currentPage];
    if (!state.undo.length) return;
    state.redo.push(clone(state.strokes));
    state.strokes = state.undo.pop();
    renderStrokes(); refreshControls(); saveState();
  }

  function redo() {
    const state = pageStates[currentPage];
    if (!state.redo.length) return;
    state.undo.push(clone(state.strokes));
    state.strokes = state.redo.pop();
    renderStrokes(); refreshControls(); saveState();
  }

  function clearPageInk() {
    const state = pageStates[currentPage];
    if (!state.strokes.length) return;
    state.undo.push(clone(state.strokes));
    state.redo = [];
    state.strokes = [];
    renderStrokes(); refreshControls(); saveState();
    showToast("本頁筆跡已清除，可按復原恢復。", 3000);
  }

  /* ---------- 便利貼：每頁可以貼很多張，可拖曳、縮放、縮小，內容會保存 ---------- */

  const noteLayer = $("noteLayer");
  let noteState = {}; // { 頁碼: [ { id, color, grid, mini, rect, strokes, undo } ] }
  let noteSeq = 0;
  const NOTE_COLORS = ["#fff3bf", "#ffd6e7", "#d6ecff", "#d9f5d6", "#ffe2c4", "#ece0ff"];
  const INK_COLORS = ["#202124", "#c51f2d", "#1d4ed8", "#16803c"];

  function pageNotes() { if (!Array.isArray(noteState[currentPage])) noteState[currentPage] = []; return noteState[currentPage]; }
  function saveNotes() { safeStorageSet(storageKey + ":notes", JSON.stringify(noteState, (k, v) => (k === "undo" ? undefined : v))); updateNoteCount(); }
  function loadNotes() { try { noteState = JSON.parse(safeStorageGet(storageKey + ":notes") || "{}") || {}; } catch (_) { noteState = {}; } }
  function updateNoteCount() {
    const btn = $("padBtn"); let badge = btn.querySelector(".note-count");
    const n = pageNotes().length;
    if (!n) { if (badge) badge.remove(); return; }
    if (!badge) { badge = document.createElement("span"); badge.className = "note-count"; btn.appendChild(badge); }
    badge.textContent = String(n);
  }

  function addNote() {
    const notes = pageNotes();
    const n = notes.length;
    const w = Math.min(360, window.innerWidth * 0.86), h = Math.min(300, window.innerHeight * 0.5);
    const left = clamp(window.innerWidth - w - 110 - (n % 5) * 30, 8, window.innerWidth - w - 8);
    const top = clamp(110 + (n % 5) * 52, 8, window.innerHeight - h - 8);
    const note = { id: "n" + Date.now().toString(36) + (noteSeq++), color: n % NOTE_COLORS.length, ink: "#202124", grid: true, mini: false, rect: { left, top, width: Math.round(w), height: Math.round(h) }, strokes: [] };
    notes.push(note);
    saveNotes();
    renderNotes();
  }

  function renderNotes() {
    noteLayer.innerHTML = "";
    pageNotes().forEach((note) => { const el = buildNote(note); el._note = note; noteLayer.appendChild(el); });
    restackNotes();
    updateNoteCount();
  }

  // 疊合順序＝陣列順序（後面的蓋在上面），用 z-index 表現，不搬動 DOM
  function restackNotes() {
    const notes = pageNotes();
    Array.from(noteLayer.children).forEach((el) => { el.style.zIndex = String(notes.indexOf(el._note) + 1); });
  }
  function moveLayer(note, dir) {
    const notes = pageNotes();
    const i = notes.indexOf(note), j = dir === "top" ? notes.length - 1 : i + dir;
    if (i < 0 || i === j) { if (dir !== "top") showToast(dir > 0 ? "這張已經在最上面了。" : "這張已經在最下面了。", 1800); return; }
    if (j < 0 || j >= notes.length) { showToast(dir > 0 ? "這張已經在最上面了。" : "這張已經在最下面了。", 1800); return; }
    notes.splice(i, 1); notes.splice(j, 0, note);
    restackNotes(); saveNotes();
  }

  function buildNote(note) {
    const el = document.createElement("section");
    el.className = "sticky-note c" + (note.color || 0) + (note.grid !== false ? " grid" : "") + (note.mini ? " mini" : "");
    el.setAttribute("aria-label", "便利貼");
    const r = note.rect;
    el.style.left = clamp(r.left, 0, Math.max(0, window.innerWidth - 120)) + "px";
    el.style.top = clamp(r.top, 0, Math.max(0, window.innerHeight - 60)) + "px";
    el.style.width = r.width + "px"; el.style.height = r.height + "px";
    el.innerHTML = '<header class="pad-head" title="按住這裡可以移動"><span class="pad-title">📝 便利貼</span>' +
      '<button type="button" data-act="up" title="疊在上面（往上移一層）">⬆</button><button type="button" data-act="down" title="壓到下面（往下移一層）">⬇</button>' +
      '<button type="button" data-act="mini" title="縮小／展開">' + (note.mini ? "▢" : "—") + '</button><button type="button" data-act="close" title="撕掉這張">✖</button>' +
      '<span class="pad-tools"><button type="button" data-act="pen" class="active" title="寫">✏️</button><button type="button" data-act="eraser" title="擦">🧽</button>' +
      '<button type="button" data-act="undo" title="復原">↶</button><button type="button" data-act="grid" title="格線">▦</button>' +
      '<button type="button" data-act="color" title="選顏色">🎨</button><button type="button" data-act="clear" title="全部擦掉">🗑</button></span></header>' +
      '<div class="note-palette" hidden><span>紙</span>' + NOTE_COLORS.map((c, i) => '<button type="button" class="pal-dot" data-paper="' + i + '" style="background:' + c + '" title="紙的顏色"></button>').join("") +
      '<span>筆</span>' + INK_COLORS.map((c) => '<button type="button" class="pal-dot" data-ink="' + c + '" style="background:' + c + '" title="筆的顏色"></button>').join("") + '</div>' +
      '<canvas class="pad-canvas" aria-label="便利貼書寫區"></canvas><span class="pad-resize" title="拖曳調整大小"></span>';
    const canvasEl = el.querySelector("canvas");
    let noteTool = "pen", session = null;
    note.undo = note.undo || [];
    const draw = () => drawNote(canvasEl, note);
    // 點到被蓋住的便利貼，就把它拿到最上面（⬆⬇ 按鈕除外）
    el.addEventListener("pointerdown", (ev) => { if (!ev.target.closest('[data-act="up"],[data-act="down"]')) moveLayer(note, "top"); }, true);
    el.querySelector(".pad-head").addEventListener("click", (ev) => {
      const b = ev.target.closest("button"); if (!b) return;
      const act = b.dataset.act;
      if (act === "pen" || act === "eraser") { noteTool = act; el.querySelectorAll('[data-act="pen"],[data-act="eraser"]').forEach((x) => x.classList.toggle("active", x === b)); }
      else if (act === "undo") { if (note.undo.length) { note.strokes = note.undo.pop(); draw(); saveNotes(); } }
      else if (act === "grid") { note.grid = note.grid === false; el.classList.toggle("grid", note.grid); saveNotes(); }
      else if (act === "color") { const pal = el.querySelector(".note-palette"); pal.hidden = !pal.hidden; markPalette(); }
      else if (act === "clear") { if (note.strokes.length) { note.undo.push(clone(note.strokes)); note.strokes = []; draw(); saveNotes(); } }
      else if (act === "mini") { note.mini = !note.mini; el.classList.toggle("mini", note.mini); b.textContent = note.mini ? "▢" : "—"; if (!note.mini) window.requestAnimationFrame(draw); saveNotes(); }
      else if (act === "up" || act === "down") moveLayer(note, act === "up" ? 1 : -1);
      else if (act === "close") {
        noteState[currentPage] = pageNotes().filter((x) => x !== note); el.remove(); saveNotes();
      }
    });
    const markPalette = () => {
      el.querySelectorAll("[data-paper]").forEach((d) => d.classList.toggle("selected", Number(d.dataset.paper) === (note.color || 0)));
      el.querySelectorAll("[data-ink]").forEach((d) => d.classList.toggle("selected", d.dataset.ink === (note.ink || "#202124")));
    };
    el.querySelector(".note-palette").addEventListener("click", (ev) => {
      const d = ev.target.closest(".pal-dot"); if (!d) return;
      if (d.dataset.paper != null) { el.classList.remove("c" + (note.color || 0)); note.color = Number(d.dataset.paper); el.classList.add("c" + note.color); }
      if (d.dataset.ink) { note.ink = d.dataset.ink; noteTool = "pen"; el.querySelectorAll('[data-act="pen"],[data-act="eraser"]').forEach((x) => x.classList.toggle("active", x.dataset.act === "pen")); }
      markPalette(); saveNotes();
    });
    const pt = (ev) => { const rr = canvasEl.getBoundingClientRect(); return { x: Math.round((ev.clientX - rr.left) * 10) / 10, y: Math.round((ev.clientY - rr.top) * 10) / 10 }; };
    const erase = (p) => { const before = note.strokes.length; note.strokes = note.strokes.filter((s) => !s.points.some((q, i) => (i === 0 ? Math.hypot(q.x - p.x, q.y - p.y) : distanceToSegment(p.x, p.y, s.points[i - 1].x, s.points[i - 1].y, q.x, q.y)) < 12)); if (note.strokes.length !== before && session) session.changed = true; };
    canvasEl.addEventListener("pointerdown", (ev) => {
      ev.preventDefault(); canvasEl.setPointerCapture(ev.pointerId);
      session = { before: clone(note.strokes), changed: false };
      if (noteTool === "pen") { note.strokes.push({ color: note.ink || "#202124", size: 3, points: [pt(ev)] }); session.changed = true; }
      else erase(pt(ev));
      draw();
    });
    canvasEl.addEventListener("pointermove", (ev) => { if (!session) return; ev.preventDefault(); if (noteTool === "pen") note.strokes[note.strokes.length - 1].points.push(pt(ev)); else erase(pt(ev)); draw(); });
    const end = () => { if (!session) return; if (session.changed) { note.undo.push(session.before); note.undo = note.undo.slice(-30); } session = null; saveNotes(); };
    canvasEl.addEventListener("pointerup", end); canvasEl.addEventListener("pointercancel", end);
    const drag = (handle, resize) => handle.addEventListener("pointerdown", (ev) => {
      if (!resize && ev.target.closest("button")) return;
      ev.preventDefault(); handle.setPointerCapture(ev.pointerId);
      const rr = el.getBoundingClientRect();
      const st = { x: ev.clientX, y: ev.clientY, l: rr.left, t: rr.top, w: rr.width, h: rr.height };
      const move = (e) => {
        if (resize) { el.style.width = Math.max(200, st.w + e.clientX - st.x) + "px"; el.style.height = Math.max(120, st.h + e.clientY - st.y) + "px"; draw(); }
        else { el.style.left = clamp(st.l + e.clientX - st.x, 0, window.innerWidth - 120) + "px"; el.style.top = clamp(st.t + e.clientY - st.y, 0, window.innerHeight - 50) + "px"; }
      };
      const up = () => {
        handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", up);
        const b2 = el.getBoundingClientRect();
        note.rect = { left: Math.round(b2.left), top: Math.round(b2.top), width: Math.round(resize || !note.mini ? b2.width : note.rect.width), height: note.mini ? note.rect.height : Math.round(b2.height) };
        saveNotes();
      };
      handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", up); handle.addEventListener("pointercancel", up);
    });
    drag(el.querySelector(".pad-head"), false);
    drag(el.querySelector(".pad-resize"), true);
    window.requestAnimationFrame(draw);
    return el;
  }

  function drawNote(canvasEl, note) {
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const ratio = window.devicePixelRatio || 1;
    canvasEl.width = Math.round(rect.width * ratio); canvasEl.height = Math.round(rect.height * ratio);
    const ctx = canvasEl.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    note.strokes.forEach((s) => {
      if (!s.points.length) return;
      ctx.save(); ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = s.size; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath(); ctx.moveTo(s.points[0].x, s.points[0].y);
      s.points.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
      if (s.points.length === 1) { ctx.arc(s.points[0].x, s.points[0].y, s.size / 2, 0, Math.PI * 2); ctx.fill(); } else ctx.stroke();
      ctx.restore();
    });
  }

  function bindPad() {
    loadNotes();
    $("padBtn").addEventListener("click", addNote);
    window.addEventListener("resize", () => renderNotes());
  }

  /* ---------- 翻頁 ---------- */

  function goToPage(pageIndex) {
    const next = clamp(Number(pageIndex) || 0, 0, pageCount - 1);
    stopSpeaking();
    hideChoicePop();
    currentPage = next;
    selectedZoneId = null;
    pageInput.value = String(next + 1);
    pageImage.src = (data.pages[next] && data.pages[next].image) || "";
    applyScale();
    renderReads();
    renderAnswers();
    renderPageScore();
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
    renderNotes();
    refreshControls();
  }

  /* ---------- 作答紀錄 ---------- */

  function recordText() {
    const lines = ["【" + (data.title || "互動學習單") + "】作答紀錄", "姓名：" + (studentName || "＿＿＿＿")];
    records.forEach((r, i) => {
      lines.push((i + 1) + ". " + r.time + "　第 " + r.page + " 頁　答對 " + r.ok + "／" + r.total + (r.open ? "　開放題 " + r.open : ""));
      (r.wrong || []).forEach((w) => lines.push("　　再想想：" + w));
    });
    if (!records.length) lines.push("（還沒有紀錄）");
    return lines.join("\n");
  }

  function openRecord() {
    const body = $("recordBody");
    body.innerHTML = "";
    const nameRow = document.createElement("p");
    const lab = document.createElement("label"); lab.textContent = "姓名：";
    const inp = document.createElement("input"); inp.value = studentName; inp.style.fontSize = "18px"; inp.style.minHeight = "36px";
    inp.addEventListener("input", () => { studentName = inp.value; safeStorageSet(storageKey + ":name", studentName); });
    lab.appendChild(inp); nameRow.appendChild(lab); body.appendChild(nameRow);
    if (!records.length) { const p = document.createElement("p"); p.textContent = "還沒有紀錄。寫完一頁按「✔ 對答案」就會記下來。"; body.appendChild(p); }
    else {
      const table = document.createElement("table");
      table.innerHTML = "<thead><tr><th>時間</th><th>頁</th><th>答對</th><th>需要再想想</th></tr></thead>";
      const tb = document.createElement("tbody");
      records.forEach((r) => {
        const tr = document.createElement("tr");
        [r.time, String(r.page), r.ok + "／" + r.total + (r.open ? "（開放題 " + r.open + "）" : ""), (r.wrong || []).join("；") || "—"].forEach((t) => { const td = document.createElement("td"); td.textContent = t; tr.appendChild(td); });
        tb.appendChild(tr);
      });
      table.appendChild(tb);
      body.appendChild(table);
    }
    const dlg = $("recordDialog");
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
  }

  function printRecord() {
    $("recordDialog").close();
    const area = $("printArea");
    area.innerHTML = "";
    const pre = document.createElement("pre");
    pre.style.cssText = "font-family:var(--font);font-size:16pt;white-space:pre-wrap;padding:18mm;";
    pre.textContent = recordText();
    area.appendChild(pre);
    window.print();
  }

  /* ---------- 列印 ---------- */

  function inkImage(pageIndex) {
    const st = pageStates[pageIndex];
    if (!st.strokes.length) return null;
    const p = data.pages[pageIndex];
    const w = 1200, h = Math.round(1200 * p.height / p.width);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    drawAllStrokes(ctx, st.strokes, w, h);
    return c.toDataURL("image/png");
  }

  function printMark(item, page, cls, content) {
    const p = data.pages[page];
    const m = document.createElement("div");
    m.className = "print-mark " + cls;
    m.style.left = item.x * 100 + "%"; m.style.top = item.y * 100 + "%";
    m.style.width = item.w * 100 + "%"; m.style.height = item.h * 100 + "%";
    const zh = item.kind === "multiline" ? Math.min(item.h, 0.03) : item.h;
    m.style.fontSize = "clamp(7pt, " + (zh * (p.height / p.width) * 100 * 0.62).toFixed(3) + "cqw, 30pt)";
    if (content instanceof Node) m.appendChild(content); else m.textContent = content;
    return m;
  }

  function fractionNode(n, d) {
    const f = document.createElement("span"); f.className = "fraction";
    const a = document.createElement("span"); a.textContent = n || "";
    const b = document.createElement("span"); b.textContent = d || "";
    f.append(a, b); return f;
  }

  function printLine(a) {
    const ns = "http" + "://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 1000 1000");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;overflow:visible;";
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", String((a.x1 != null ? a.x1 : a.x) * 1000));
    line.setAttribute("y1", String((a.y1 != null ? a.y1 : a.y) * 1000));
    line.setAttribute("x2", String((a.x2 != null ? a.x2 : a.x + a.w) * 1000));
    line.setAttribute("y2", String((a.y2 != null ? a.y2 : a.y + a.h) * 1000));
    line.setAttribute("stroke", "#c51f2d");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(line);
    return svg;
  }

  function circleNode() { const c = document.createElement("span"); c.className = "circle"; return c; }

  function doPrint() {
    const kind = (document.querySelector('input[name="printKind"]:checked') || {}).value || "blank";
    const range = (document.querySelector('input[name="printRange"]:checked') || {}).value || "all";
    $("printDialog").close();
    const area = $("printArea");
    area.innerHTML = "";
    const pages = range === "current" ? [currentPage] : Array.from({ length: pageCount }, (_, i) => i);
    pages.forEach((pi) => {
      const p = data.pages[pi];
      const box = document.createElement("div");
      box.className = "print-page";
      box.style.containerType = "inline-size";
      const img = document.createElement("img"); img.src = p.image; img.alt = ""; box.appendChild(img);
      const ov = document.createElement("div"); ov.className = "print-overlay"; box.appendChild(ov);
      const st = pageStates[pi];
      if (kind === "key") {
        pageAnswers(pi).forEach((a) => {
          if (a.kind === "note") return;
          if (a.kind === "line") { ov.appendChild(printLine(a)); return; }
          if (a.kind === "option" && !a.correct) return;
          if (a.kind === "fraction") ov.appendChild(printMark(a, pi, "key", fractionNode(a.numerator, a.denominator)));
          else if (a.kind === "circle" || a.kind === "option") ov.appendChild(printMark(a, pi, "key", circleNode()));
          else ov.appendChild(printMark(a, pi, "key", correctText(a)));
        });
      }
      if (kind === "work") {
        pageAnswers(pi).forEach((a) => {
          const r = st.responses[a.id];
          if (r == null || r === "" || r === false) return;
          if (a.kind === "fraction") ov.appendChild(printMark(a, pi, "work", fractionNode(r.n, r.d)));
          else if (a.kind === "option" || a.kind === "circle") ov.appendChild(printMark(a, pi, "work", circleNode()));
          else if (a.kind === "check") ov.appendChild(printMark(a, pi, "work", "✓"));
          else ov.appendChild(printMark(a, pi, "work", String(r)));
        });
        const ink = inkImage(pi);
        if (ink) { const ii = document.createElement("img"); ii.src = ink; ii.alt = ""; ii.style.cssText = "position:absolute;inset:0;width:100%;height:100%;"; box.appendChild(ii); }
      }
      area.appendChild(box);
    });
    window.setTimeout(() => window.print(), 150);
  }

  /* ---------- 更多選單 ---------- */

  function openMenu() { $("moreMenu").hidden = false; $("moreBtn").setAttribute("aria-expanded", "true"); }
  function closeMenu() { const m = $("moreMenu"); if (m) m.hidden = true; const b = $("moreBtn"); if (b) b.setAttribute("aria-expanded", "false"); }

  /* ---------- 其他設定 ---------- */

  function applyFont() {
    document.body.classList.toggle("kai", fontKai);
    $("fontBtn").textContent = "字型：" + (fontKai ? "標楷體" : "芫荽");
  }

  function applyAnswerScale() {
    document.documentElement.style.setProperty("--answer-scale", String(answerScales[answerScaleIndex]));
    $("answerSize").textContent = "作答字：" + answerScaleNames[answerScaleIndex];
  }

  function toggleFullscreen() {
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else if (el.requestFullscreen) el.requestFullscreen();
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else showToast("這個瀏覽器不支援全螢幕，可按 F11。", 3000);
  }

  let inkPopClosed = false;
  function refreshControls() {
    const pop = $("inkPop");
    if (!pop) return;
    const inkTool = ["pen", "highlighter", "eraser"].includes(tool);
    pop.hidden = !inkTool || inkPopClosed;
    const pos = toolPanel.dataset.position || "right";
    pop.classList.toggle("pos-left", pos === "left");
    pop.classList.toggle("pos-top", pos === "top");
    pop.classList.toggle("pos-bottom", pos === "bottom");
    if (!inkTool) return;
    $("inkPopTitle").textContent = tool === "highlighter" ? "🖍️ 螢光筆" : tool === "eraser" ? "🧽 橡皮擦（只擦筆跡）" : "✏️ 畫筆";
    $("inkSwatches").hidden = tool === "eraser";
    const size = $("inkSize");
    size.min = tool === "pen" ? "1" : "5";
    size.max = tool === "eraser" ? "48" : tool === "highlighter" ? "38" : "14";
    size.value = String(tool === "highlighter" ? highlighterSize : tool === "eraser" ? eraserSize : penSize);
    $("inkSizeValue").textContent = size.value;
    const active = tool === "highlighter" ? highlighterColor : penColor;
    document.querySelectorAll("[data-ink-color]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.inkColor === active)));
    const st = pageStates[currentPage];
    $("popUndo").disabled = !st.undo.length;
    $("popRedo").disabled = !st.redo.length;
    $("popClear").disabled = !st.strokes.length;
    $("popClear").textContent = tool === "eraser" ? "🗑 整頁清除" : "🗑 清除";
  }

  function handleKeydown(event) {
    const target = event.target;
    const editing = target && target.matches && (target.matches("input, textarea, select") || target.isContentEditable);
    const key = String(event.key || "").toLowerCase();
    if (event.isComposing) return;
    if (editing && !(event.ctrlKey || event.metaKey)) return;
    if ((event.ctrlKey || event.metaKey) && key === "z") {
      if (editing) return;
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if (editing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === "v") setTool("v");
    else if (key === "s") setTool("read");
    else if (key === "p") setTool("pen");
    else if (key === "h") setTool("highlighter");
    else if (key === "e") setTool("eraser");
    else if (key === "t") setToolsOpen(!toolsOpen);
    else if (key === "c") addNote();
    else if (key === "escape") { hideChoicePop(); closeMenu(); setToolsOpen(false); stopSpeaking(); }
    else if ((key === "delete" || key === "backspace") && tool === "edit") { event.preventDefault(); deleteSelectedZone(); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); goToPage(currentPage - 1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); goToPage(currentPage + 1); }
  }

  function bind() {
    loadState();
    bindPad();
    if (data.sourceUrl) {
      const s = $("sourceNote");
      s.textContent = "　改編自：" + data.sourceUrl;
    }
    $("pageTotal").textContent = String(pageCount);
    const savedToolbar = safeStorageGet(storageKey + ":toolbar");
    if (["right", "left", "top", "bottom"].includes(savedToolbar)) toolbarPosition = savedToolbar;
    setToolbarPosition(toolbarPosition, false);
    setToolsOpen(false);
    applyFont();
    applyAnswerScale();
    refreshControls();
    app.dataset.mode = mode;
    $("modeStudent").setAttribute("aria-pressed", String(mode === "student"));
    $("modeTeacher").setAttribute("aria-pressed", String(mode === "teacher"));
    setTool(tool);
    goToPage(0);

    $("moreBtn").addEventListener("click", (ev) => { ev.stopPropagation(); if ($("moreMenu").hidden) openMenu(); else closeMenu(); });
    $("moreMenu").addEventListener("click", (ev) => { if (ev.target.closest("button")) window.setTimeout(closeMenu, 0); });
    document.addEventListener("click", (ev) => { if (!ev.target.closest(".more-wrap")) closeMenu(); });
    $("modeLabel").textContent = mode === "teacher" ? "老師講解模式" : "學生作答";
    $("fitZoom").classList.toggle("active", zoomMode === "fit");
    $("widthZoom").classList.toggle("active", zoomMode === "width");
    $("topFit").setAttribute("aria-pressed", String(zoomMode === "fit"));
    $("topWidth").setAttribute("aria-pressed", String(zoomMode === "width"));
    $("prevPage").addEventListener("click", () => goToPage(currentPage - 1));
    $("nextPage").addEventListener("click", () => goToPage(currentPage + 1));
    pageInput.addEventListener("change", () => goToPage(Number(pageInput.value) - 1));
    pageInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); goToPage(Number(pageInput.value) - 1); pageInput.blur(); } });
    $("modeStudent").addEventListener("click", () => setMode("student"));
    $("modeTeacher").addEventListener("click", () => setMode("teacher"));
    $("checkPage").addEventListener("click", checkPage);
    $("retryPage").addEventListener("click", retryPage);
    $("openRecord").addEventListener("click", openRecord);
    $("closeRecord").addEventListener("click", () => $("recordDialog").close());
    $("copyRecord").addEventListener("click", () => copyText(recordText(), "已複製作答紀錄。"));
    $("printRecord").addEventListener("click", printRecord);
    $("clearRecord").addEventListener("click", () => { if (window.confirm("確定要清除全部作答紀錄嗎？")) { records = []; safeStorageSet(storageKey + ":records", "[]"); openRecord(); } });
    $("readPage").addEventListener("click", readWholePage);
    $("readToggle").addEventListener("click", () => setReadOn(!readOn));
    $("stopRead").addEventListener("click", stopSpeaking);
    $("fitZoom").addEventListener("click", () => setZoomMode("fit"));
    $("topFit").addEventListener("click", () => setZoomMode("fit"));
    $("topWidth").addEventListener("click", () => setZoomMode("width"));
    if (REVEAL_ONLY) app.classList.add("reveal-only");
    $("widthZoom").addEventListener("click", () => setZoomMode("width"));
    $("zoomIn").addEventListener("click", () => changeZoom(1));
    $("zoomOut").addEventListener("click", () => changeZoom(-1));
    $("fullscreenBtn").addEventListener("click", toggleFullscreen);
    $("printBtn").addEventListener("click", () => { const d = $("printDialog"); document.querySelector('input[name="printKind"][value="key"]').parentElement.hidden = mode !== "teacher"; if (mode !== "teacher") document.querySelector('input[name="printKind"][value="blank"]').checked = true; if (d.showModal) d.showModal(); else d.setAttribute("open", ""); });
    $("doPrint").addEventListener("click", doPrint);
    $("closePrint").addEventListener("click", () => $("printDialog").close());
    $("showAll").addEventListener("click", () => setAllAnswers(true));
    $("hideAll").addEventListener("click", () => setAllAnswers(false));
    $("hintToggle").addEventListener("click", () => { hintVisible = !hintVisible; $("hintToggle").classList.toggle("active", hintVisible); renderAnswers(); });
    $("answerMode").addEventListener("click", () => setTool("v"));
    $("toolToggle").addEventListener("click", () => setToolsOpen(!toolsOpen));
    $("addZone").addEventListener("click", addZone);
    $("exportJson").addEventListener("click", () => copyText(manifestJson(), "已複製答案設定 JSON。"));
    $("saveHtml").addEventListener("click", saveNewHtml);
    $("fontBtn").addEventListener("click", () => { fontKai = !fontKai; applyFont(); saveState(); });
    $("answerSize").addEventListener("click", () => { answerScaleIndex = (answerScaleIndex + 1) % answerScales.length; applyAnswerScale(); saveState(); });
    $("rateInput").addEventListener("input", () => { $("rateValue").textContent = Number($("rateInput").value).toFixed(1); safeStorageSet("pdfiw-rate", $("rateInput").value); });
    $("voiceStyle").addEventListener("change", () => { safeStorageSet("pdfiw-style", $("voiceStyle").value); speak("你好，這是目前的聲音。"); });
    $("voiceSel").addEventListener("change", () => { voiceName = $("voiceSel").value; safeStorageSet("pdfiw-voice", voiceName); pickVoice(); speak("你好，這是目前的聲音。"); });
    $("readOnTap").addEventListener("change", () => { safeStorageSet("pdfiw-tapread", $("readOnTap").checked ? "1" : "0"); updateReadInteractivity(); });
    const savedRate = safeStorageGet("pdfiw-rate"); if (savedRate) { $("rateInput").value = savedRate; $("rateValue").textContent = Number(savedRate).toFixed(1); }
    const savedStyle = safeStorageGet("pdfiw-style"); if (savedStyle && voiceStyles[savedStyle]) $("voiceStyle").value = savedStyle;
    if (safeStorageGet("pdfiw-tapread") === "0") { $("readOnTap").checked = false; updateReadInteractivity(); }
    if (synth) { fillVoices(); pickVoice(); if (synth.addEventListener) synth.addEventListener("voiceschanged", fillVoices); else synth.onvoiceschanged = fillVoices; }
    document.querySelectorAll("[data-tool]").forEach((button) => button.addEventListener("click", () => setTool(button.dataset.tool)));
    document.querySelectorAll("[data-toolbar-position]").forEach((button) => button.addEventListener("click", () => setToolbarPosition(button.dataset.toolbarPosition)));
    document.querySelectorAll("[data-ink-color]").forEach((button) => button.addEventListener("click", () => {
      if (tool === "highlighter") highlighterColor = button.dataset.inkColor; else penColor = button.dataset.inkColor;
      refreshControls(); saveState();
    }));
    $("inkSize").addEventListener("input", (event) => {
      const v = Number(event.target.value);
      if (tool === "highlighter") highlighterSize = v; else if (tool === "eraser") eraserSize = v; else penSize = v;
      $("inkSizeValue").textContent = String(v); saveState();
    });
    $("inkPopClose").addEventListener("click", () => { inkPopClosed = true; refreshControls(); });
    $("popUndo").addEventListener("click", undo);
    $("popRedo").addEventListener("click", redo);
    $("popClear").addEventListener("click", clearPageInk);
    $("undoInk").addEventListener("click", undo);
    $("redoInk").addEventListener("click", redo);
    $("clearInk").addEventListener("click", clearPageInk);
    canvas.addEventListener("pointerdown", beginPointer);
    canvas.addEventListener("wheel", (ev) => { ev.preventDefault(); viewport.scrollBy({ left: ev.deltaX, top: ev.deltaY }); }, { passive: false });
    viewport.addEventListener("scroll", () => renderStrokes(), { passive: true });
    if (REVEAL_ONLY) document.body.classList.add("reveal-only");
    canvas.addEventListener("pointermove", movePointer);
    canvas.addEventListener("pointerup", finishDrawing);
    canvas.addEventListener("pointercancel", finishDrawing);
    document.addEventListener("pointerdown", (ev) => { if (!choicePop.hidden && !choicePop.contains(ev.target) && !(ev.target.closest && ev.target.closest(".student-zone"))) hideChoicePop(); });
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("resize", () => { hideChoicePop(); applyScale(); });
    if (window.ResizeObserver) new ResizeObserver(applyScale).observe(viewport);
    window.addEventListener("beforeunload", saveState);
    window.addEventListener("afterprint", () => { $("printArea").innerHTML = ""; });
    document.addEventListener("fullscreenchange", () => { $("fullscreenBtn").textContent = document.fullscreenElement ? "⛶ 離開全螢幕" : "⛶ 全螢幕"; window.setTimeout(applyScale, 150); });
  }

  bind();
})();
