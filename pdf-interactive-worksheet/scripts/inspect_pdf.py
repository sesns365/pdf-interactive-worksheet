#!/usr/bin/env python3
"""檢查 PDF：列出每頁文字行、可能的作答位置（括號、底線、方框），並輸出加格線的頁面圖。

用途：讓 AI 寫答案 manifest 前，先拿到「精確的正規化座標」，不要只靠目測。

  python scripts/inspect_pdf.py 學習單.pdf --out 檢查結果/

輸出：
  檢查結果/inspect.json     每頁 lines（文字行與座標）、blanks（候選作答位置）
  檢查結果/grid_p1.png …    每頁加上 5% 格線與座標刻度的圖片（掃描檔請看這個）
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

try:
    import pymupdf as fitz
except ImportError:
    import fitz  # type: ignore

BLANK_PATTERNS = [
    (re.compile(r"[（(][\s　]{1,}[）)]"), "paren"),
    (re.compile(r"_{2,}|＿{1,}"), "underline-text"),
    (re.compile(r"□+|☐+|〔[\s　]*〕"), "box-text"),
]


def norm(rect, W, H):
    return {"x": round(rect[0] / W, 4), "y": round(rect[1] / H, 4), "w": round((rect[2] - rect[0]) / W, 4), "h": round((rect[3] - rect[1]) / H, 4)}


def inspect_page(page):
    W, H = page.rect.width, page.rect.height
    lines, blanks = [], []
    raw = page.get_text("rawdict")
    for block in raw.get("blocks", []):
        for line in block.get("lines", []):
            chars = [c for span in line.get("spans", []) for c in span.get("chars", [])]
            if not chars:
                continue
            text = "".join(c["c"] for c in chars)
            if not text.strip():
                continue
            x0 = min(c["bbox"][0] for c in chars); y0 = min(c["bbox"][1] for c in chars)
            x1 = max(c["bbox"][2] for c in chars); y1 = max(c["bbox"][3] for c in chars)
            lines.append({"text": text, **norm((x0, y0, x1, y1), W, H)})
            for pattern, kind in BLANK_PATTERNS:
                for m in pattern.finditer(text):
                    seg = chars[m.start():m.end()]
                    bx0 = min(c["bbox"][0] for c in seg); by0 = min(c["bbox"][1] for c in seg)
                    bx1 = max(c["bbox"][2] for c in seg); by1 = max(c["bbox"][3] for c in seg)
                    before = text[max(0, m.start() - 12):m.start()]
                    blanks.append({"kind": kind, "context": before + "▢", **norm((bx0, by0, bx1, by1), W, H)})
    # 畫出來的底線與方框（以每個圖形路徑的外框判斷）
    for d in page.get_drawings():
        r = d.get("rect")
        if r is None:
            continue
        if r.height <= 2.5 and W * 0.03 < r.width < W * 0.9:
            blanks.append({"kind": "underline", **norm((r.x0, r.y1 - H * 0.026, r.x1, r.y1), W, H)})
        elif W * 0.015 < r.width < W * 0.5 and H * 0.01 < r.height < H * 0.15 and r.width > 4:
            blanks.append({"kind": "box", **norm((r.x0, r.y0, r.x1, r.y1), W, H)})
    blanks.sort(key=lambda b: (round(b["y"], 2), b["x"]))
    return {"width": W, "height": H, "hasTextLayer": bool(lines), "lines": lines, "blanks": blanks}


def grid_image(page, target: Path):
    W, H = page.rect.width, page.rect.height
    shape = page.new_shape()
    for i in range(1, 20):
        major = i % 2 == 0
        shape.draw_line(fitz.Point(W * i / 20, 0), fitz.Point(W * i / 20, H))
        shape.draw_line(fitz.Point(0, H * i / 20), fitz.Point(W, H * i / 20))
        shape.finish(color=(0.9, 0.2, 0.2) if major else (0.6, 0.6, 0.9), width=0.4 if major else 0.25, stroke_opacity=0.55)
    shape.commit()
    for i in range(1, 20):
        page.insert_text(fitz.Point(W * i / 20 + 1, 7), f"{i * 5}", fontsize=5, color=(0.8, 0, 0))
        page.insert_text(fitz.Point(1, H * i / 20 - 1), f"{i * 5}", fontsize=5, color=(0.8, 0, 0))
    page.get_pixmap(matrix=fitz.Matrix(1.6, 1.6), alpha=False).save(str(target))


def main():
    ap = argparse.ArgumentParser(description="檢查 PDF 文字層與候選作答位置")
    ap.add_argument("pdf", type=Path)
    ap.add_argument("--out", type=Path, default=Path("inspect"))
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if args.pdf.suffix.lower() in {".docx", ".doc", ".odt", ".rtf"}:
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from word_to_pdf import convert
        args.pdf = convert(args.pdf)
        print(f"已把 Word 轉成 PDF：{args.pdf}（之後建置請用這個 PDF）")
    doc = fitz.open(args.pdf)
    pages = [inspect_page(p) for p in doc]
    doc.close()
    doc = fitz.open(args.pdf)
    for i, p in enumerate(doc):
        grid_image(p, args.out / f"grid_p{i + 1}.png")
    doc.close()
    (args.out / "inspect.json").write_text(json.dumps({"pages": len(pages), "pageInfo": pages}, ensure_ascii=False, indent=1), encoding="utf-8")
    summary = [{"page": i, "hasTextLayer": p["hasTextLayer"], "lines": len(p["lines"]), "blanks": len(p["blanks"])} for i, p in enumerate(pages)]
    print(json.dumps({"out": str(args.out.resolve()), "summary": summary}, ensure_ascii=False, indent=1))
    if not any(p["hasTextLayer"] for p in pages):
        print("提醒：這份 PDF 沒有文字層（可能是掃描檔）。請看 grid_p*.png 判讀座標，朗讀區文字要自己寫進 reads。")


if __name__ == "__main__":
    main()
