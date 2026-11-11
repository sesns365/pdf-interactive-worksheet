#!/usr/bin/env python3
"""把 Word（.docx／.doc／.odt／.rtf）轉成 PDF，版面以 Word 為準。

順序：Windows 上的 Microsoft Word → LibreOffice（Windows／Mac／Linux）。
  python scripts/word_to_pdf.py 學習單.docx            → 學習單.pdf
"""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

WORD_SUFFIXES = {".docx", ".doc", ".odt", ".rtf"}
HERE = Path(__file__).resolve().parent
SOFFICE_CANDIDATES = [
    r"C:\Program Files\LibreOffice\program\soffice.exe",
    r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
]


def find_soffice() -> str | None:
    for name in ("soffice", "libreoffice"):
        found = shutil.which(name)
        if found:
            return found
    return next((c for c in SOFFICE_CANDIDATES if Path(c).exists()), None)


def convert(src: Path, out: Path | None = None) -> Path:
    src = src.resolve()
    if src.suffix.lower() not in WORD_SUFFIXES:
        raise ValueError(f"不是 Word 檔：{src.name}")
    out = (out or src.with_suffix(".pdf")).resolve()
    errors = []
    if platform.system() == "Windows":
        ps1 = HERE / "word2pdf.ps1"
        r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps1), str(src), str(out)],
                           capture_output=True, text=True)
        if r.returncode == 0 and out.exists():
            return out
        errors.append(r.stderr.strip() or "Word 轉換失敗")
    soffice = find_soffice()
    if soffice:
        with tempfile.TemporaryDirectory() as tmp:
            r = subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", tmp, str(src)],
                               capture_output=True, text=True, timeout=180)
            gen = Path(tmp) / (src.stem + ".pdf")
            if gen.exists():
                shutil.move(str(gen), out)
                return out
            errors.append(r.stderr.strip() or "LibreOffice 轉換失敗")
    raise RuntimeError("無法把 Word 轉成 PDF（需要 Microsoft Word 或 LibreOffice）。"
                       "請在 Word 用「檔案 → 另存新檔 → PDF」存成 PDF 後再上傳。" + ("\n" + "\n".join(errors) if errors else ""))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("用法：python scripts/word_to_pdf.py 學習單.docx [輸出.pdf]")
    print(convert(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None))
