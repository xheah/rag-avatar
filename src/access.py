import hmac
import os
from collections import OrderedDict
from secrets import token_urlsafe
from time import monotonic, time

from fastapi import HTTPException

from src import practice_store

COOKIE = "sales_tutor_guest"
RECOVERY_COOKIE = "sales_tutor_recovered"
GUEST_LIFETIME = 8 * 60 * 60
_limits: OrderedDict = OrderedDict()


def guest_secret() -> str:
    return os.getenv("TUTOR_SESSION_SECRET", "")


def sign_guest(secret: str) -> str:
    payload = f"{token_urlsafe(24)}.{int(time())}"
    signature = hmac.digest(secret.encode(), payload.encode(), "sha256").hex()
    return f"{payload}.{signature}"


def read_guest(token: str, secret: str) -> str | None:
    try:
        guest, created, signature = token.split(".")
        age = time() - int(created)
    except ValueError:
        return None
    if not guest or not 0 <= age <= GUEST_LIFETIME:
        return None
    expected = hmac.digest(secret.encode(), f"{guest}.{created}".encode(), "sha256").hex()
    return guest if signature.isascii() and hmac.compare_digest(signature, expected) else None


def session_key(connection, session_id: str) -> str:
    secret = guest_secret()
    if not secret:
        return session_id
    # Existing browser cookies remain valid for their original lifetime.
    digest = read_guest(connection.cookies.get(RECOVERY_COOKIE, ""), recovery_secret(secret))
    if digest and (owner := practice_store.recovery_owner(digest)) and owner.rsplit(":", 1)[-1] == session_id:
        return owner
    guest = read_guest(connection.cookies.get(COOKIE, ""), secret)
    if not guest:
        raise HTTPException(401, "Refresh Sales Tutor to start a secure session.")
    return f"{guest}:{session_id}"


def recovery_secret(secret):
    return hmac.digest(secret.encode(), b"sales-tutor-practice-recovery", "sha256").hex()


def limit_requests(connection, category: str, per_minute: int):
    if not guest_secret():
        return
    now = monotonic()
    address = connection.client.host if connection.client else "unknown"
    key = (address, category)
    deadline, count = _limits.get(key, (now + 60, 0))
    if now >= deadline:
        deadline, count = now + 60, 0
    if count >= per_minute:
        raise HTTPException(429, "Too many requests. Try again shortly.")
    _limits[key] = (deadline, count + 1)
    _limits.move_to_end(key)
    if len(_limits) > 2048:
        _limits.popitem(last=False)
