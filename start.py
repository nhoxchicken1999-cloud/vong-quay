#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
start.py — Điểm khởi động Vòng quay phân khách · V3 Premium.

Chỉ cần:  python3 start.py
  • Tạo thư mục data/ nếu chưa có
  • Khởi động server.py (127.0.0.1:8080) — máy chủ local duy nhất
  • In ra link Trình chiếu và link Quản trị (kèm token)
  • Tự mở trình duyệt (có thể tắt bằng VQ_NO_BROWSER=1)

Biến môi trường:
  VQ_PORT=8080         đổi cổng
  VQ_NO_BROWSER=1      không tự mở trình duyệt
"""
import os
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT))

(ROOT / "data").mkdir(exist_ok=True)


def _open_browser_later(url: str, delay: float = 0.9) -> None:
    """Mở trình duyệt sau khi máy chủ đã bind xong cổng."""
    def run() -> None:
        import time
        time.sleep(delay)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()


def main() -> None:
    try:
        import server
    except Exception as exc:  # pragma: no cover
        print("[vq] Không nạp được server.py:", exc)
        sys.exit(1)

    if os.environ.get("VQ_NO_BROWSER") != "1":
        # server.main() in token sau khi App() khởi tạo; ta mở trang quản trị
        # bằng URL có token đọc từ file token (đã/ sẽ được tạo trong App()).
        token_file = ROOT / "data" / ".admin-token"
        url = "http://localhost:%d/admin" % server.PORT
        if token_file.exists():
            try:
                tok = token_file.read_text(encoding="utf-8").strip()
                if tok:
                    url += "?t=" + tok
            except Exception:
                pass
        _open_browser_later(url)

    try:
        server.main()
    except OSError as exc:
        print("\n[vq] Không mở được cổng %d: %s" % (server.PORT, exc))
        print("[vq] Có thể máy chủ khác đang chạy. Đổi cổng, ví dụ:")
        print("     VQ_PORT=8090 python3 start.py")
        sys.exit(2)


if __name__ == "__main__":
    main()
