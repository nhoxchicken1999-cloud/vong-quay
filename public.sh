#!/bin/sh
# Mở lại server + Cloudflare Tunnel (URL HTTPS công khai miễn phí).
# Dùng: ./public.sh
# URL sẽ được in ra và lưu vào data/.public-url.

cd "$(dirname "$0")" || exit 1

TOKEN="$(cat data/.admin-token 2>/dev/null || true)"
if [ -z "$TOKEN" ]; then
  echo "Chưa có data/.admin-token — chạy python3 start.py một lần để tự sinh."
  exit 1
fi

# 1. Server local (cổng 8080) — tunnel cần nó để link công khai hoạt động.
if ! lsof -ti :8080 >/dev/null 2>&1; then
  echo "[vq] khởi động server trên cổng 8080…"
  VQ_NO_BROWSER=1 VQ_ADMIN_TOKEN="$TOKEN" nohup python3 start.py > /tmp/vq-server.log 2>&1 &
  sleep 2
fi
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8080/health)"
if [ "$code" != "200" ]; then
  echo "[vq] server chưa sẵn sàng (health=$code). Xem /tmp/vq-server.log"
  exit 1
fi

# 2. Cloudflare Tunnel — nếu đã chạy thì dùng lại URL cũ.
URL=""
if pgrep -f "cloudflared tunnel --url http://127.0.0.1:8080" >/dev/null 2>&1; then
  URL="$(cat data/.public-url 2>/dev/null || true)"
  if curl -s -o /dev/null --max-time 10 "$URL/" 2>/dev/null; then :; else URL=""; fi
fi

if [ -z "$URL" ]; then
  pkill -f "cloudflared tunnel --url http://127.0.0.1:8080" >/dev/null 2>&1
  rm -f /tmp/cf.log
  echo "[vq] mở Cloudflare Tunnel…"
  nohup cloudflared tunnel --url http://127.0.0.1:8080 --no-autoupdate > /tmp/cf.log 2>&1 &
  i=0
  while [ $i -lt 30 ]; do
    sleep 1
    i=$((i + 1))
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cf.log | head -1)"
    [ -n "$URL" ] && break
  done
  [ -z "$URL" ] && { echo "[vq] không lấy được URL tunnel. Xem /tmp/cf.log"; exit 1; }
  printf '%s\n' "$URL" > data/.public-url
  chmod 600 data/.public-url
fi

echo ""
echo "TRÌNH CHIẾU : $URL"
echo "ADMIN       : $URL/admin?t=$TOKEN"
echo "LOCAL       : http://127.0.0.1:8080"
echo ""
echo "Lưu URL vào data/.public-url. Tắt hẳn: pkill -f 'cloudflared tunnel' && pkill -f 'python3 start.py'"
