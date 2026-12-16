"""Проверки закрытого релиза на временных базах и тестовой подписи Telegram."""
import asyncio
from contextlib import closing
from io import BytesIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock
from urllib.parse import quote
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from cc import config, db, maintenance, recovery
from cc.api import app
from conftest import headers


def test_preview_only_for_signed_account(monkeypatch):
    monkeypatch.setattr(config, "PREVIEW_USER", "previewuser")
    owner = headers(4587911, username="PreviewUser")
    other = headers(111, username="boss_admin")
    bad = {"X-Init-Data": owner["X-Init-Data"] + "x"}
    with TestClient(app, base_url="https://testserver") as client:
        for path in ["/", "/index.html", "/parser/", "/parser/index.html", "/eval/"]:
            page = client.get(path)
            assert page.status_code == 200 and "Продукт обновляется" in page.text
            assert "no-store" in page.headers["cache-control"]
            assert page.headers["X-CC-Maintenance"] == "1"
            assert "app.js?v=" not in page.text and "previewuser" not in page.text
        for unauth in ({}, bad, other):
            for path in ("/api/bootstrap", "/api/admin/users", "/parser/api/me", "/parser/api/leads",
                         "/uploads/hidden.png", "/api/content/1", "/api/marathon"):
                r = client.get(path + "?username=PreviewUser", headers=unauth)
                assert r.status_code == 503 and r.json()["detail"]["code"] == "maintenance"
            for path in ("/api/checkout", "/parser/api/search", "/api/admin/broadcast"):
                assert client.post(path, headers=unauth).status_code == 503
        assert client.get("/healthz").json()["status"] == "ok"
        assert client.get("/media/updating.mp4", headers={"Range":"bytes=0-31"}).status_code in (200, 206)
        for endpoint in maintenance.WEBHOOKS:
            assert client.post(endpoint, content=b"{}").status_code != 503
        for path in ("/", "/parser/"):
            authorized = client.get(path, headers={"X-Init-Data": quote(owner["X-Init-Data"], safe="")})
            assert authorized.status_code == 200 and authorized.headers.get("X-CC-Preview") == "1"
            assert "app.js?v=" in authorized.text
            assert "Продукт обновляется" not in authorized.text
        assert client.get("/api/bootstrap", headers=other).status_code == 503
        assert client.get("/", headers=other).headers.get("X-CC-Maintenance") == "1"
        boot = client.get("/api/bootstrap", headers=owner).json()
        assert boot["me"]["access"]["resident"] and not boot["me"]["access"]["admin"]
        assert client.get("/api/admin/users", headers=owner).status_code == 403
        assert client.get("/parser/api/me", headers=owner).json()["access"]["plan"] == "member"
        assert client.get("/parser/api/leads", headers=owner).status_code == 200
        assert client.post("/api/access/check", headers=owner).json()["access"]["resident"]
        monkeypatch.setattr(config, "PREVIEW_USER", "")
        assert "app.js?v=" in client.get("/").text
        assert not client.get("/api/bootstrap", headers=owner).json()["me"]["access"]["resident"]
        assert client.get("/parser/api/leads", headers=owner).status_code == 403


def test_id_and_username(monkeypatch):
    monkeypatch.setattr(config, "PREVIEW_USER", "20251")
    assert maintenance.matches(20251, None)
    assert not maintenance.matches(77, "20251")
    monkeypatch.setattr(config, "PREVIEW_USER", "tester")
    assert maintenance.matches(88, "TesTer")
    assert not maintenance.matches(77, None)
    assert not maintenance.matches(77, "Testerr")


def test_preview_replies(monkeypatch):
    from cc.bot import start, fallback
    from test_bot import update
    monkeypatch.setattr(config, "PREVIEW_USER", "tester")
    for action in (start, fallback):
        msg = update(727827, "/start").message
        answer = AsyncMock()
        monkeypatch.setattr(type(msg), "answer", answer)
        asyncio.run(action(msg))
        assert answer.await_args.args[0] == maintenance.MESSAGE
        assert not asyncio.run(db.get_user(727827))


def test_snapshot_integrity_and_restart():
    with TemporaryDirectory() as folder:
        root = Path(folder)
        with pytest.raises(RuntimeError):
            recovery.prepare_snapshot(root)
        (root / "uploads").mkdir()
        (root / "uploads/test.txt").write_text("upload")
        for name in ("family.db", "parser.db", "evaluation.db"):
            with closing(sqlite3.connect(root / name)) as dbfile:
                dbfile.execute("CREATE TABLE entry(val INTEGER)")
        with closing(sqlite3.connect(root / "family.db")) as live:
            live.execute("PRAGMA journal_mode=WAL")
            live.execute("INSERT INTO entry VALUES(42)")
            live.commit()
            archive = recovery.prepare_snapshot(root)
            previous = archive.read_bytes()
            live.execute("INSERT INTO entry VALUES(77)")
            live.commit()
            assert recovery.prepare_snapshot(root).read_bytes() == previous
        with ZipFile(BytesIO(previous)) as bundle:
            assert bundle.read("uploads/test.txt") == b"upload"
            assert {"family.db", "parser.db", "evaluation.db"} <= set(bundle.namelist())
            with closing(sqlite3.connect(bundle.extract("family.db", root / "restore"))) as copy:
                assert copy.execute("SELECT * FROM entry").fetchall() == [(42,)]
