import time
import hmac
import hashlib
import secrets
from collections import deque
from fastapi import Header, HTTPException, Request
import config


def generate_attempt_token() -> tuple[str, str]:
    """Клиентке берілетін ашық токен мен базада сақталатын SHA-256 хэшін қайтарады."""
    raw_token = secrets.token_urlsafe(32)
    token_hash = hash_token(raw_token)
    return raw_token, token_hash


def hash_token(raw_token: str) -> str:
    salted = f"{config.SECRET_KEY}:{raw_token}".encode("utf-8")
    return hashlib.sha256(salted).hexdigest()


def verify_attempt_token(raw_token: str | None, expected_hash: str | None) -> bool:
    if not expected_hash or not raw_token:
        return False
    return hmac.compare_digest(hash_token(raw_token), expected_hash)


def require_admin(x_admin_key: str | None = Header(default=None)) -> None:
    """
    Әкімші панеліне арналған fail-closed қорғаныс.
    Қатысушы маршруттарына БҰЛ ҚОЙЫЛМАЙДЫ (олар тек атымен кіреді).
    """
    if not config.ADMIN_API_KEY:
        if config.IS_PRODUCTION:
            raise HTTPException(status_code=503, detail="Әкімші кілті бапталмаған")
        return
    if not x_admin_key or not hmac.compare_digest(
        x_admin_key.encode("utf-8"), config.ADMIN_API_KEY.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="Әкімші рұқсаты жоқ")


def _extract_client_ip(request: Request) -> str:
    forwarded_for = request.headers.get("x-forwarded-for")
    if forwarded_for:
        first_ip = forwarded_for.split(",")[0].strip()
        if first_ip:
            return first_ip
    return request.client.host if request.client else "unknown"


class SimpleRateLimiter:
    """Бот-спамнан және brute-force шабуылдарынан қорғауға арналған сұраныс шектегіші."""

    def __init__(
        self,
        max_requests: int = 20,
        window_seconds: int = 60,
        max_keys: int = 2000,
    ):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._hits: dict[str, deque[float]] = {}

    def _prune(self, now: float) -> None:
        stale_keys = [
            ip
            for ip, q in self._hits.items()
            if not q or (now - q[-1]) > self.window_seconds
        ]
        for ip in stale_keys:
            self._hits.pop(ip, None)

        while len(self._hits) >= self.max_keys:
            oldest_ip = next(iter(self._hits), None)
            if oldest_ip is None:
                break
            self._hits.pop(oldest_ip, None)

    def __call__(self, request: Request) -> None:
        client_ip = _extract_client_ip(request)
        now = time.monotonic()

        if client_ip not in self._hits and len(self._hits) >= self.max_keys:
            self._prune(now)

        q = self._hits.get(client_ip)
        if q is None:
            q = deque()
            self._hits[client_ip] = q

        while q and now - q[0] > self.window_seconds:
            q.popleft()

        if len(q) >= self.max_requests:
            raise HTTPException(
                status_code=429,
                detail="Сұраныстар тым көп. Бір минуттан кейін қайталап көріңіз.",
            )
        q.append(now)


start_quiz_limiter = SimpleRateLimiter(max_requests=25, window_seconds=60)
admin_limiter = SimpleRateLimiter(max_requests=60, window_seconds=60)
admin_verify_limiter = SimpleRateLimiter(max_requests=10, window_seconds=60)