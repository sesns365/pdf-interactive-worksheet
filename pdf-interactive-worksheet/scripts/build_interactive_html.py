#!/usr/bin/env python3
"""把 PDF 學習單／考卷打包成單檔、可離線開啟的互動 HTML。

保留原版面（每頁轉成高解析圖片當背景），答案與朗讀區以 0–1 正規化座標疊在上面。
輸出的 HTML 內含：學生作答與對答案、老師點答案講解、語音報讀、畫筆、縮放、全螢幕、
列印、作答紀錄、字型切換（芫荽／標楷體）、答案位置校正。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import io
import json
import os
import re
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any, NoReturn

try:
    import pymupdf as fitz  # PyMuPDF 1.24+
except ImportError:
    try:
        import fitz  # 舊版 PyMuPDF
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("需要先安裝 PyMuPDF：python -m pip install -r requirements.txt") from exc


sys.path.insert(0, str(Path(__file__).resolve().parent))
from word_to_pdf import WORD_SUFFIXES, convert as word_to_pdf  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SHELL_PATH = ASSETS / "shell.html"
CSS_PATH = ASSETS / "runtime.css"
JS_PATH = ASSETS / "runtime.js"
LOGO_PATH = ASSETS / "logo.datauri.txt"
SUPPORTED_KINDS = {"text", "multiline", "fraction", "check", "circle", "line", "note", "option", "read"}
IANSUI_CSS_URL = "https://fonts.googleapis.com/css2?family=Iansui"
FONT_CACHE = Path(os.environ.get("PDFIW_CACHE", Path.home() / ".cache" / "pdf-interactive-worksheet"))


def fail(message: str) -> NoReturn:
    raise ValueError(message)


# ---------------------------------------------------------------- manifest

def read_manifest(path: Path | None, page_count: int, source_name: str, version: str | None) -> dict[str, Any]:
    if path is None:
        manifest: dict[str, Any] = {}
    else:
        try:
            manifest = json.loads(path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            fail(f"答案 manifest 不是有效 JSON：{path}（{exc}）")
        if not isinstance(manifest, dict):
            fail("答案 manifest 必須是 JSON 物件。")
    declared_pages = manifest.get("pages", page_count)
    if int(declared_pages) != page_count:
        fail(f"manifest pages={declared_pages}，但來源共有 {page_count} 頁；必須完整保留所有頁面。")
    answers = manifest.get("answers", [])
    reads = manifest.get("reads", [])
    if not isinstance(answers, list) or not isinstance(reads, list):
        fail("manifest 的 answers 與 reads 必須是陣列。")
    # kind: read 寫在 answers 裡也接受。
    reads = list(reads) + [a for a in answers if isinstance(a, dict) and a.get("kind") == "read"]
    answers = [a for a in answers if not (isinstance(a, dict) and a.get("kind") == "read")]
    seen: set[str] = set()
    for index, answer in enumerate(answers, start=1):
        validate_zone(answer, index, page_count, seen, is_read=False)
    for index, read in enumerate(reads, start=1):
        validate_zone(read, index, page_count, seen, is_read=True)
    check_option_groups(answers)
    manifest["title"] = str(manifest.get("title") or Path(source_name).stem)
    manifest["source"] = str(manifest.get("source") or source_name)
    manifest["version"] = version or str(manifest.get("version") or "v1")
    manifest["pages"] = page_count
    manifest["answers"] = answers
    manifest["reads"] = reads
    return manifest


def validate_zone(item: Any, index: int, page_count: int, seen: set[str], is_read: bool) -> None:
    what = "朗讀區" if is_read else "答案"
    if not isinstance(item, dict):
        fail(f"第 {index} 個{what}不是物件。")
    if not item.get("id"):
        item["id"] = f"{'r' if is_read else 'a'}{index}"
    item_id = str(item["id"])
    if item_id in seen:
        fail(f"id 重複：{item_id}")
    seen.add(item_id)
    try:
        page = int(item["page"])
    except (KeyError, TypeError, ValueError):
        fail(f"{what} {item_id} 缺少有效 page（從 0 開始）。")
    if page < 0 or page >= page_count:
        fail(f"{what} {item_id} 的 page={page} 超出頁面範圍（共 {page_count} 頁，從 0 起算）。")
    item["page"] = page
    for field in ("x", "y", "w", "h"):
        try:
            value = float(item[field])
        except (KeyError, TypeError, ValueError):
            fail(f"{what} {item_id} 缺少有效 {field}。")
        if field in {"x", "y"} and not 0 <= value <= 1:
            fail(f"{what} {item_id} 的 {field} 必須在 0–1。")
        if field in {"w", "h"} and not 0 < value <= 1:
            fail(f"{what} {item_id} 的 {field} 必須大於 0 且不超過 1。")
        item[field] = round(value, 4)
    if item["x"] + item["w"] > 1.001 or item["y"] + item["h"] > 1.001:
        fail(f"{what} {item_id} 超出頁面右邊或下緣（x+w 或 y+h 大於 1）。")
    if is_read:
        item["kind"] = "read"
        if not str(item.get("text") or "").strip():
            fail(f"朗讀區 {item_id} 需要 text。")
        return
    kind = str(item.get("kind") or "text")
    item["kind"] = kind
    if kind not in SUPPORTED_KINDS - {"read"}:
        fail(f"答案 {item_id} 的 kind={kind} 不支援；可用：{', '.join(sorted(SUPPORTED_KINDS))}。")
    if kind in {"text", "multiline"} and item.get("answer") in (None, ""):
        fail(f"答案 {item_id}（{kind}）需要 answer；不確定時請改用 kind: note。")
    if kind == "fraction" and ("numerator" not in item or "denominator" not in item):
        fail(f"fraction 答案 {item_id} 需要 numerator 與 denominator。")
    if kind == "note" and not item.get("note"):
        fail(f"note 答案 {item_id} 需要 note 說明。")
    if kind == "option" and not item.get("group"):
        fail(f"option 答案 {item_id} 需要 group（同一題的選項用同一個 group）。")
    if "choices" in item:
        if not isinstance(item["choices"], list) or not item["choices"]:
            fail(f"答案 {item_id} 的 choices 必須是非空陣列。")
        accepted = {str(v) for v in [item.get("answer"), *item.get("accept", [])] if v is not None}
        if not accepted & {str(c) for c in item["choices"]}:
            fail(f"答案 {item_id} 的 choices 裡沒有正確答案「{item.get('answer')}」。")


def check_option_groups(answers: list[dict[str, Any]]) -> None:
    groups: dict[tuple[int, str], list[dict[str, Any]]] = {}
    for a in answers:
        if a.get("kind") == "option":
            groups.setdefault((a["page"], str(a["group"])), []).append(a)
    for (page, group), opts in groups.items():
        if not any(o.get("correct") for o in opts):
            fail(f"第 {page + 1} 頁的選項題 {group} 沒有任何 correct: true 的選項。")
        if len(opts) < 2:
            fail(f"第 {page + 1} 頁的選項題 {group} 只有 1 個選項；選擇題至少要 2 個 option，是非題可改用 text＋choices。")


# ---------------------------------------------------------------- PDF

def render_source(source: Path, dpi: int, image_format: str) -> tuple[list[dict[str, Any]], list[list[dict[str, Any]]]]:
    """回傳 (頁面資料, 每頁文字區塊)。"""
    suffix = source.suffix.lower()
    if suffix == ".pdf":
        document = fitz.open(source)
        pages: list[dict[str, Any]] = []
        blocks: list[list[dict[str, Any]]] = []
        matrix = fitz.Matrix(dpi / 72.0, dpi / 72.0)
        for page in document:
            pixmap = page.get_pixmap(matrix=matrix, alpha=False)
            pages.append({"width": float(page.rect.width), "height": float(page.rect.height), "image": encode_pixmap(pixmap, image_format)})
            blocks.append(text_blocks(page))
        document.close()
        return pages, blocks
    if suffix in {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}:
        pixmap = fitz.Pixmap(str(source))
        if pixmap.alpha:
            pixmap = fitz.Pixmap(pixmap, 0)
        return [{"width": float(pixmap.width), "height": float(pixmap.height), "image": encode_pixmap(pixmap, image_format)}], [[]]
    fail("來源必須是 PDF 或常見頁面影像（PNG/JPG/WEBP/BMP/TIF）。")


def encode_pixmap(pixmap: Any, image_format: str) -> str:
    if image_format == "jpeg":
        return to_data_uri(pixmap.tobytes("jpeg", jpg_quality=88), "image/jpeg")
    return to_data_uri(pixmap.tobytes("png"), "image/png")


def text_blocks(page: Any) -> list[dict[str, Any]]:
    """取出文字層的段落區塊（正規化座標），給自動朗讀區使用。"""
    width, height = float(page.rect.width), float(page.rect.height)
    out = []
    for b in page.get_text("blocks"):
        x0, y0, x1, y1, text = b[0], b[1], b[2], b[3], b[4]
        if len(b) > 6 and b[6] != 0:  # 圖片區塊
            continue
        text = re.sub(r"\s*\n\s*", "", str(text)).strip()
        if len(re.sub(r"[\W_]", "", text)) < 2:
            continue
        out.append({"x": max(0.0, x0 / width - 0.004), "y": max(0.0, y0 / height - 0.003),
                    "w": min(1.0, (x1 - x0) / width + 0.008), "h": min(1.0, (y1 - y0) / height + 0.006), "text": text})
    return out


def add_auto_reads(manifest: dict[str, Any], blocks: list[list[dict[str, Any]]]) -> int:
    pages_with_reads = {int(r["page"]) for r in manifest["reads"]}
    added = 0
    for page_index, page_blocks in enumerate(blocks):
        if page_index in pages_with_reads:
            continue
        for n, b in enumerate(page_blocks, start=1):
            w = min(b["w"], 1 - b["x"])
            h = min(b["h"], 1 - b["y"])
            manifest["reads"].append({"id": f"auto-p{page_index + 1}-{n}", "page": page_index, "x": round(b["x"], 4), "y": round(b["y"], 4), "w": round(w, 4), "h": round(h, 4), "text": b["text"], "auto": True})
            added += 1
    return added


def to_data_uri(content: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(content).decode('ascii')}"


def safe_json(value: Any) -> str:
    # 避免使用者文字提早關閉 <script>。
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def make_storage_key(source: Path, version: str, page_count: int) -> str:
    digest = hashlib.sha256(source.read_bytes()).hexdigest()[:20]
    return f"pdf-interactive-worksheet:{digest}:{version}:{page_count}"


def default_output(source: Path, version: str) -> Path:
    suffix = "_互動學習單.html" if version in {"", "v1", "1"} else f"_互動學習單_{version}.html"
    return source.with_name(source.stem + suffix)


# ---------------------------------------------------------------- 字型

def find_iansui(font_file: Path | None) -> Path | None:
    candidates = [font_file] if font_file else []
    candidates += [FONT_CACHE / "Iansui-Regular.ttf", ASSETS / "fonts" / "Iansui-Regular.ttf"]
    for c in candidates:
        if c and c.exists() and c.stat().st_size > 100_000:
            return c
    try:  # 第一次使用時下載到快取（之後可離線建置）
        css = urllib.request.urlopen(urllib.request.Request(IANSUI_CSS_URL, headers={"User-Agent": "pdf-interactive-worksheet"}), timeout=20).read().decode("utf-8")
        url = re.search(r"url\((https://[^)]+\.ttf)\)", css)
        if not url:
            return None
        FONT_CACHE.mkdir(parents=True, exist_ok=True)
        target = FONT_CACHE / "Iansui-Regular.ttf"
        target.write_bytes(urllib.request.urlopen(url.group(1), timeout=60).read())
        return target
    except Exception:
        return None


def subset_font_face(font_path: Path, text: str) -> str | None:
    try:
        from fontTools import subset
    except ImportError:
        return None
    chars = set(text) | set("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+-×÷=<>()（）［］【】「」，。、！？：；．…—～·／○✕✓ ")
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.notdef_outline = True
    flavor = None
    try:
        import brotli  # noqa: F401
        flavor = "woff2"
    except ImportError:
        flavor = "woff"
    options.flavor = flavor
    font = subset.load_font(str(font_path), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text="".join(sorted(chars)))
    subsetter.subset(font)
    buf = io.BytesIO()
    subset.save_font(font, buf, options)
    mime = "font/woff2" if flavor == "woff2" else "font/woff"
    return f'@font-face{{font-family:"Iansui";src:url({to_data_uri(buf.getvalue(), mime)}) format("{flavor}");font-display:swap;}}'


def collect_text(manifest: dict[str, Any], *sources: str) -> str:
    parts = list(sources)
    parts.append(json.dumps({k: v for k, v in manifest.items() if k != "pagesData"}, ensure_ascii=False))
    return "".join(ch for ch in "".join(parts) if ord(ch) > 127)


# ---------------------------------------------------------------- 組裝

def fill_shell(shell: str, values: dict[str, str]) -> str:
    return re.sub(r"__(TITLE|VERSION|FONT_LINK|FONT_FACE|CSS|LOGO_HTML|DATA|JS)__", lambda m: values[m.group(1)], shell)


def build_document(source: Path, manifest_path: Path | None, output: Path, dpi: int, version: str | None, *,
                   auto_read: bool = True, image_format: str = "png", embed_font: bool = True, font_file: Path | None = None,
                   online_font: bool = False, mode: str | None = None, teacher_pin: str | None = None,
                   source_url: str | None = None, preview_dir: Path | None = None, logo: bool = False,
                   style: str | None = None) -> dict[str, Any]:
    pages, blocks = render_source(source, dpi, image_format)
    manifest = read_manifest(manifest_path, len(pages), source.name, version)
    auto_count = add_auto_reads(manifest, blocks) if auto_read else 0
    storage_key = make_storage_key(source, manifest["version"], len(pages))
    document_data = {
        "title": manifest["title"], "version": manifest["version"], "source": manifest["source"],
        "sourceUrl": source_url or manifest.get("sourceUrl") or "",
        "pageCount": len(pages), "pages": pages, "answers": manifest["answers"], "reads": manifest["reads"],
        "sections": manifest.get("sections", []), "storageKey": storage_key,
        "defaultMode": mode or manifest.get("defaultMode") or "student",
    }
    # 版本樣式：reveal（點答案版，預設）＝老師點空格出答案、整頁顯示、報讀開關；student＝學生作答＋對答案。
    style = style or manifest.get("style") or ("student" if manifest.get("revealOnly") is False else "reveal")
    if style == "reveal":
        document_data["revealOnly"] = True
        document_data["defaultMode"] = "teacher"
        document_data["defaultZoom"] = str(manifest.get("defaultZoom") or "fit")
    elif manifest.get("defaultZoom"):
        document_data["defaultZoom"] = str(manifest["defaultZoom"])
    pin = teacher_pin or manifest.get("teacherPin")
    if pin:
        document_data["teacherPin"] = str(pin)
    shell = SHELL_PATH.read_text(encoding="utf-8")
    css = CSS_PATH.read_text(encoding="utf-8")
    js = JS_PATH.read_text(encoding="utf-8")
    logo_html = ""
    if logo and LOGO_PATH.exists():
        logo_html = f'      <img class="brand-logo" src="{LOGO_PATH.read_text(encoding="utf-8").strip()}" alt="特工365">\n'
    font_face, font_note = "", "未嵌入芫荽（使用電腦已安裝的芫荽或系統字型）"
    if embed_font:
        font_path = find_iansui(font_file)
        if font_path:
            face = subset_font_face(font_path, collect_text(manifest, shell, js))
            if face:
                font_face, font_note = face, "已嵌入芫荽字型子集"
            else:
                font_note = "未安裝 fonttools，無法嵌入芫荽子集"
        else:
            font_note = "找不到芫荽字型檔（離線且未快取）"
    font_link = '  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Iansui&display=swap">' if online_font and not font_face else ""
    html_text = fill_shell(shell, {
        "TITLE": html.escape(manifest["title"], quote=True),
        "VERSION": html.escape(manifest["version"], quote=True),
        "FONT_LINK": font_link, "FONT_FACE": font_face, "CSS": css, "LOGO_HTML": logo_html,
        "DATA": safe_json(document_data), "JS": js,
    })
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(html_text, encoding="utf-8", newline="\n")
    previews = render_previews(source, manifest, preview_dir) if preview_dir else []
    kinds: dict[str, int] = {}
    for a in manifest["answers"]:
        kinds[a["kind"]] = kinds.get(a["kind"], 0) + 1
    return {
        "output": str(output.resolve()), "pages": len(pages), "answers": len(manifest["answers"]), "answerKinds": kinds,
        "reads": len(manifest["reads"]), "autoReads": auto_count, "version": manifest["version"],
        "font": font_note, "sizeMB": round(output.stat().st_size / 1_048_576, 2), "previews": previews,
    }


# ---------------------------------------------------------------- 預覽（給 AI 檢查座標）

def render_previews(source: Path, manifest: dict[str, Any], preview_dir: Path) -> list[str]:
    """把答案框（紅）、正確選項（綠）、其他選項（藍）、朗讀區（黃）畫在頁面上，輸出 PNG。"""
    preview_dir.mkdir(parents=True, exist_ok=True)
    if source.suffix.lower() != ".pdf":
        return []
    doc = fitz.open(source)
    out = []
    for index, page in enumerate(doc):
        W, H = page.rect.width, page.rect.height
        shape = page.new_shape()
        for r in manifest["reads"]:
            if r["page"] != index:
                continue
            rect = fitz.Rect(r["x"] * W, r["y"] * H, (r["x"] + r["w"]) * W, (r["y"] + r["h"]) * H)
            shape.draw_rect(rect)
            shape.finish(color=(0.85, 0.65, 0), fill=(1, 0.9, 0.3), fill_opacity=0.18, width=0.6)
        for a in manifest["answers"]:
            if a["page"] != index:
                continue
            rect = fitz.Rect(a["x"] * W, a["y"] * H, (a["x"] + a["w"]) * W, (a["y"] + a["h"]) * H)
            color = (0.1, 0.6, 0.2) if a["kind"] == "option" and a.get("correct") else (0.15, 0.35, 0.9) if a["kind"] == "option" else (0.85, 0.1, 0.15)
            if a["kind"] == "line":
                x1 = a.get("x1", a["x"]); y1 = a.get("y1", a["y"])
                x2 = a.get("x2", a["x"] + a["w"]); y2 = a.get("y2", a["y"] + a["h"])
                shape.draw_line(fitz.Point(x1 * W, y1 * H), fitz.Point(x2 * W, y2 * H))
                shape.finish(color=color, width=1.4)
                continue
            shape.draw_rect(rect)
            shape.finish(color=color, width=1.2)
        shape.commit()
        for a in manifest["answers"]:
            if a["page"] != index:
                continue
            label = str(a.get("answer") if a["kind"] in {"text", "multiline"} else f"{a.get('numerator')}/{a.get('denominator')}" if a["kind"] == "fraction" else ("✓" if a.get("correct") else "·") if a["kind"] == "option" else a["kind"])
            try:
                page.insert_text(fitz.Point(a["x"] * W, max(7, a["y"] * H - 1.5)), f"{a['id']}:{label}"[:24], fontsize=5.5, color=(0.8, 0, 0.2), fontname="china-t")
            except Exception:
                page.insert_text(fitz.Point(a["x"] * W, max(7, a["y"] * H - 1.5)), str(a["id"])[:24], fontsize=5.5, color=(0.8, 0, 0.2))
        # 10% 格線輔助判讀座標
        grid = page.new_shape()
        for i in range(1, 10):
            grid.draw_line(fitz.Point(W * i / 10, 0), fitz.Point(W * i / 10, H))
            grid.draw_line(fitz.Point(0, H * i / 10), fitz.Point(W, H * i / 10))
        grid.finish(color=(0.6, 0.6, 0.6), width=0.25, dashes="[2] 0", stroke_opacity=0.5)
        grid.commit()
        target = preview_dir / f"preview_p{index + 1}.png"
        page.get_pixmap(matrix=fitz.Matrix(1.6, 1.6), alpha=False).save(str(target))
        out.append(str(target.resolve()))
    doc.close()
    return out


# ---------------------------------------------------------------- 自我測試

def run_self_test() -> int:
    with tempfile.TemporaryDirectory(prefix="pdfiw-self-test-") as temp:
        temp_dir = Path(temp)
        source = temp_dir / "fixture.pdf"
        document = fitz.open()
        for index in range(2):
            page = document.new_page(width=400, height=560)
            page.insert_text((40, 70), f"Page {index + 1}: 3 + 4 = (    )", fontsize=16)
        document.save(source)
        document.close()
        manifest = temp_dir / "fixture.json"
        manifest.write_text(json.dumps({"title": "測試", "version": "v1", "pages": 2, "answers": [
            {"id": "a1", "page": 0, "kind": "text", "x": 0.5, "y": 0.1, "w": 0.15, "h": 0.05, "answer": "7"},
            {"id": "o1", "page": 1, "kind": "option", "group": "q1", "correct": True, "x": 0.1, "y": 0.3, "w": 0.05, "h": 0.04},
            {"id": "o2", "page": 1, "kind": "option", "group": "q1", "x": 0.2, "y": 0.3, "w": 0.05, "h": 0.04},
            {"id": "c1", "page": 1, "kind": "text", "choices": ["○", "✕"], "answer": "○", "x": 0.1, "y": 0.5, "w": 0.06, "h": 0.04},
        ]}, ensure_ascii=False), encoding="utf-8")
        output = temp_dir / "fixture_互動學習單.html"
        result = build_document(source, manifest, output, 100, None, embed_font=False, preview_dir=temp_dir / "preview")
        content = output.read_text(encoding="utf-8")
        assert result["pages"] == 2 and result["answers"] == 4
        assert result["autoReads"] >= 2, result
        assert "data:image/png;base64," in content
        assert "https://" not in content and "http://" not in content, "輸出含網址"
        assert "__DATA__" not in content and "__JS__" not in content
        assert len(result["previews"]) == 2
        print(f"self-test passed: {result['pages']} pages, {result['answers']} answers, {result['reads']} reads")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="將 PDF 或頁面影像包成單檔離線互動學習單 HTML")
    parser.add_argument("--pdf", type=Path, help="來源 PDF、Word（.docx／.doc，會先轉成 PDF）或單頁影像")
    parser.add_argument("--answers", type=Path, help="UTF-8 答案 manifest JSON")
    parser.add_argument("--output", type=Path, help="輸出 HTML；省略時為「原檔名_互動學習單.html」")
    parser.add_argument("--version", default=None, help="版本號，例如 v1、v2")
    parser.add_argument("--dpi", type=int, default=170, help="頁面渲染解析度，預設 170")
    parser.add_argument("--jpeg", action="store_true", help="頁面圖改存 JPEG（檔案較小；照片掃描檔建議使用）")
    parser.add_argument("--no-auto-read", action="store_true", help="不從文字層自動建立朗讀區")
    parser.add_argument("--no-font", action="store_true", help="不嵌入芫荽字型子集")
    parser.add_argument("--font-file", type=Path, help="指定芫荽 TTF 路徑（離線環境使用）")
    parser.add_argument("--online-font", action="store_true", help="無法嵌入字型時，改由 Google Fonts 線上載入芫荽")
    parser.add_argument("--style", choices=["reveal", "student"], help="reveal＝點答案版（預設：點空格出答案、整頁顯示、報讀開關）；student＝學生作答＋對答案版")
    parser.add_argument("--mode", choices=["student", "teacher"], help="（student 版用）開啟時的預設模式，預設 student")
    parser.add_argument("--teacher-pin", help="切換到老師模式要輸入的密碼（防學生誤按，非加密）")
    parser.add_argument("--source-url", help="教材出處網址，顯示為「改編自：網址」")
    parser.add_argument("--logo", action="store_true", help="在頁首右上角加上特工365 logo（預設不加）")
    parser.add_argument("--preview-dir", type=Path, help="輸出每頁答案框預覽 PNG，供檢查座標")
    parser.add_argument("--self-test", action="store_true", help="建立暫存 PDF 並測試輸出")
    args = parser.parse_args()
    if args.self_test:
        return run_self_test()
    if not args.pdf:
        parser.error("請指定 --pdf，或使用 --self-test。")
    source = args.pdf.resolve()
    if not source.exists():
        parser.error(f"找不到來源檔案：{source}")
    if source.suffix.lower() in WORD_SUFFIXES:
        try:
            source = word_to_pdf(source)
            print(f"已把 Word 轉成 PDF：{source}", file=sys.stderr)
        except (RuntimeError, ValueError, OSError) as exc:
            print(f"建置失敗：{exc}", file=sys.stderr)
            return 2
    if args.dpi < 72 or args.dpi > 600:
        parser.error("--dpi 必須介於 72 與 600。")
    output_version = args.version
    if output_version is None and args.answers:
        try:
            raw_manifest = json.loads(args.answers.read_text(encoding="utf-8-sig"))
            if isinstance(raw_manifest, dict) and raw_manifest.get("version"):
                output_version = str(raw_manifest["version"])
        except (OSError, json.JSONDecodeError):
            output_version = None
    output = (args.output or default_output(source, output_version or "v1")).resolve()
    try:
        result = build_document(source, args.answers.resolve() if args.answers else None, output, args.dpi, args.version,
                                auto_read=not args.no_auto_read, image_format="jpeg" if args.jpeg else "png",
                                embed_font=not args.no_font, font_file=args.font_file, online_font=args.online_font,
                                mode=args.mode, teacher_pin=args.teacher_pin, source_url=args.source_url,
                                preview_dir=args.preview_dir.resolve() if args.preview_dir else None, logo=args.logo,
                                style=args.style)
    except (ValueError, OSError) as exc:
        print(f"建置失敗：{exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
