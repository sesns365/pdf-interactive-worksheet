#!/usr/bin/env python3
"""把 skill 的 assets（shell、CSS、JS、logo）嵌進線上製作頁，輸出 repo 根目錄的 index.html。

修改 pdf-interactive-worksheet/assets/ 之後要重新執行：python tools/make_maker.py
"""
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ASSETS = REPO / "pdf-interactive-worksheet" / "assets"
tpl = {
    "shell": (ASSETS / "shell.html").read_text(encoding="utf-8"),
    "css": (ASSETS / "runtime.css").read_text(encoding="utf-8"),
    "js": (ASSETS / "runtime.js").read_text(encoding="utf-8"),
    "logo": (ASSETS / "logo.datauri.txt").read_text(encoding="utf-8").strip(),
}
src = (Path(__file__).parent / "maker.src.html").read_text(encoding="utf-8")
blob = json.dumps(tpl, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
out = src.replace("__LOGO__", tpl["logo"]).replace("__TEMPLATE_JSON__", blob)
(REPO / "index.html").write_text(out, encoding="utf-8", newline="\n")
print("wrote", REPO / "index.html", round(len(out) / 1024), "KB")
