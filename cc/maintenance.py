"""Закрытый просмотр мини-приложения. Права администратора остаются штатными."""
from __future__ import annotations

import asyncio
from contextvars import ContextVar
import hashlib
import hmac
import re
import time

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from . import config
from .auth import verify_init_data

MESSAGE = "Продукт обновляется\nПросим прощения\n(скоро будет сладость)"
WEB = config.ROOT_DIR / "web"
DOCUMENTS = {"/", "/index.html", "/parser/", "/parser/index.html"}
WEBHOOKS = {"/api/pay/crypto", "/api/pay/xrocket", "/api/pay/tribute"}
ASSETS = {"/app.css", "/app.js", "/icons.js", "/i18n.js", "/cc/embed.js", "/cc/bird.js", "/cc/embed.css",
          "/parser/app.js", "/parser/client-map.js", "/parser/client-map.css",
          "/parser/vendor/leaflet.js", "/parser/vendor/leaflet.css", "/parser/vendor/leaflet.LICENSE.txt", "/img/bird.svg", "/fonts/Onest.woff"}
PRIVATE = {"Cache-Control": "private, no-store", "Vary": "X-Init-Data"}


# One ASGI worker shares the mode with polling and scheduled tasks.
MODE_KEY = "family_availability_v1"
mode = "update"
change_lock = asyncio.Lock()
view_as = ContextVar("cc_view_as", default="")


def enabled() -> bool:
    return bool(config.PREVIEW_USER and mode != "open")


def message() -> str:
    if mode == "issues":
        return "Технические неполадки\nПросим прощения\nУже исправляем. Попробуй чуть позже."
    return MESSAGE


def matches(uid: int, username: str | None) -> bool:
    target = config.PREVIEW_USER
    if not target:
        return False
    if target.isdecimal():
        return str(uid) == target
    return bool(username and re.fullmatch(r"[a-z0-9_]{4,32}", target) and username.casefold() == target)


def _file_ticket(expires: int) -> str:
    payload = f"cc-upload:{config.PREVIEW_USER}:{expires}".encode()
    return f"{expires}." + hmac.new(config.BOT_TOKEN.encode(), payload, hashlib.sha256).hexdigest()


def _file_allowed(request: Request) -> bool:
    ticket = request.cookies.get("__Host-cc-files", "")
    if not re.fullmatch(r"[0-9]{10}\.[a-f0-9]{64}", ticket):
        return False
    expires = int(ticket[:10])
    return time.time() < expires and hmac.compare_digest(_file_ticket(expires), ticket)


async def preview(request: Request, call_next):
    path = request.scope["path"]
    read = request.method in ("GET", "HEAD")
    if path in ("/healthz", "/api/availability") or path in WEBHOOKS:
        return await call_next(request)
    if read and path == "/parser":
        return RedirectResponse("/parser/", headers=PRIVATE)
    if read and (path in ASSETS or re.fullmatch(r"/(?:media|img)/[\w/-]+\.(?:mp4|webp|jpg|jpeg|png|svg)", path)):
        return await call_next(request)
    if read and path.startswith("/uploads/") and _file_allowed(request):
        result = await call_next(request)
        result.headers.update(PRIVATE)
        return result

    data = request.headers.getlist("X-Init-Data")
    user = verify_init_data(data[0]) if len(data) == 1 else None
    authorized = user and matches(user["id"], user.get("username"))
    if not authorized:
        if read and (path in DOCUMENTS or path.startswith("/eval/") or path == "/eval"):
            html = (WEB / "updating.html").read_text(encoding="utf-8")
            if mode == "issues":
                html = html.replace("Продукт обновляется", "Технические неполадки").replace(
                    "(скоро будет сладость)", "Уже исправляем. Попробуй чуть позже.").replace(
                    'data-mode="update"', 'data-mode="issues"')
            return HTMLResponse(html,
                                headers={**PRIVATE, "X-CC-Maintenance": "1"})
        return JSONResponse({"detail": {"code": "maintenance", "message": message()}},
                            status_code=503, headers=PRIVATE)

    if not config.EVALUATION_ENABLED and (path == "/eval" or path.startswith("/eval/")):
        return RedirectResponse("/", headers=PRIVATE)
    result = await call_next(request)
    result.headers.update(PRIVATE)
    if path in DOCUMENTS and read and result.status_code == 200:
        # Только для загружаемых изображений. API и HTML всегда требуют подпись Telegram.
        result.headers["X-CC-Preview"] = "1"
        result.set_cookie("__Host-cc-files", _file_ticket(int(time.time()) + 3600),
                          max_age=3600, secure=True, httponly=True, samesite="none")
    return result
