"""Availability, role simulation and lead verification on isolated fixtures."""
import asyncio
import socket
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from cc import config, db, maintenance
from cc.api import app
from conftest import headers
from modules.parser import niches, scripts, places, site_evidence, parser
from modules.parser.api import SearchRequest
from test_prospects import place, search


def test_roles_and_access(monkeypatch):
    monkeypatch.setattr(config, "PREVIEW_USER", "boss_admin")
    owner = headers(111, username="Boss_Admin")
    ordinary = headers(8128333, username="guest885")
    other_admin = headers(111, username="different")
    path = "/api/admin/availability"
    with TestClient(app) as c:
        def change(expected, mode, h=owner):
            return c.put(path, headers=h, json={"mode": mode, "expected": expected})

        assert c.get("/api/availability").json() == {"mode":"update"}
        assert c.get("/cc/bird.js").status_code == 200
        assert c.get("/parser/api/session").status_code == 503
        for role in ["guest", "resident"]:
            h = {**owner, "X-CC-View":role}
            boot = c.get("/api/bootstrap", headers=h).json()
            me = boot["me"]
            assert me["view_as"] == role and not me["access"]["admin"] and not me["owner"]
            assert me["access"]["resident"] == me["parser_access"] == (role == "resident")
            assert any(row["locked"] for row in boot["lessons"]) == (role == "guest")
            assert c.get("/api/admin/users", headers=h).status_code == 403
            assert c.post("/api/checkout", headers=h, json={}).status_code == 403
            assert c.post("/parser/api/search", headers=h, json={}).status_code == 403
            assert change("update", "open", h).status_code == 403
            info = c.get("/parser/api/me", headers=h).json()
            assert not info["is_admin"]
            assert (info["access"]["plan"] == "member") == (role == "resident")
            assert c.get("/parser/api/leads", headers=h).status_code == (200 if role == "resident" else 403)
        me = c.get("/api/bootstrap", headers=owner).json()["me"]
        assert me["owner"] and me["access"]["admin"] and me["availability"]=="update"
        assert change("update", "issues").json()["mode"] == "issues"
        for path_ in ("/", "/parser/"):
            screen = c.get(path_).text
            assert "Технические неполадки" in screen and 'data-mode="issues"' in screen
            assert 'classList.add("checking")' in screen
        assert c.get("/api/bootstrap", headers=ordinary).status_code == 503
        assert change("update","open").status_code == 409
        assert change("issues","open").status_code == 200
        assert c.get("/api/availability").json()["mode"] == "open"
        assert c.get("/parser/api/session").status_code == 200
        assert change("open","issues",other_admin).status_code == 403
        assert change("open","issues",ordinary).status_code == 403
        h = {**ordinary, "X-CC-View":"resident"}
        me = c.get("/api/bootstrap", headers=h).json()["me"]
        assert not me["view_as"] and not me["access"]["resident"] and not me["owner"]
        assert c.get("/parser/api/leads", headers=h).status_code == 403
        assert change("open","issues").status_code == 200
    try:
        with TestClient(app) as c:
            assert c.get("/api/availability").json()["mode"] == "issues"
            assert c.put(path, headers=owner, json={"expected":"issues", "mode":"update"}).status_code == 200
    finally:
        asyncio.run(db.set_setting(maintenance.MODE_KEY, "update"))
        maintenance.mode = "update"


def test_services():
    catalog = niches.public_list()
    assert len(catalog) == len(set(n["id"] for n in catalog)) >= 76
    defaults = scripts.defaults()
    for row in catalog:
        assert len(row["alternatives"]) == 2 and len(set(row["services"])) == 3 and row["fields"] and row["en"]
        if row["id"] >= 36:
            spec = niches.get(row["id"])
            assert places.matches("", spec["google_en"][0], row["id"], "")
            assert "nwr" in parser.build_query((53,-7,54,-6), row["id"], "")
            assert any(d["niche"] == row["id"] and row["services"][0] in d["body"] for d in defaults)


@pytest.mark.parametrize("tag",["operator:website","brand:website","contact:url","url:official","website:en"])
def test_secondary_site_fields(tag):
    assert not search([place(1, "https://instagram.com/demo_shop/", **{tag:"https://shop.example"})])


def test_merge_corroboration():
    assert SearchRequest(country="IE",niche=0,count=5).include_single
    base = place(1, name="Bean & Bread", phone="+353 1 555 0111")
    assert not search([base], require_match=True)
    other = places.candidate("overture","1","Bean & Bread Ltd","Dublin","IE",53.31111,-6.26015)
    other["phone_raw"] = "+353 1 555 0222"
    def results(c):
        with patch.object(parser.config, "OVERTURE_CLOUD", True), patch.object(
                parser.open_places, "search", AsyncMock(return_value=[c.copy()])):
            return search([base], require_match=True)
    assert results(other)[0]["info"]["listing_count"] == 2
    assert not results(dict(other, url_raw="https://bean.example"))
    assert not results(dict(other, emails=["first@gmail.com","contact@bean.example"]))
    assert not results(dict(other, source="geoapify"))
    assert not results(dict(other, name="Unrelated Business"))


def test_exact_domain_risk():
    async def run():
        name = "The Cappuccino Bar"
        assert site_evidence.domain_candidates(name, "IE")==["thecappuccinobar.ie","thecappuccinobar.com"]
        loop = asyncio.get_running_loop()
        with patch.object(loop, "getaddrinfo", AsyncMock(return_value=[1])):
            assert await site_evidence.domain_risk(name, "IE")
        with patch.object(loop, "getaddrinfo", AsyncMock(side_effect=socket.gaierror(socket.EAI_NONAME,"missing"))):
            assert not await site_evidence.domain_risk(name, "IE")
        with patch.object(loop, "getaddrinfo", AsyncMock(side_effect=asyncio.TimeoutError)):
            assert await site_evidence.domain_risk(name, "IE") is None
    asyncio.run(run())
    assert site_evidence.profile_has_site('{"external_url":"https://company.example"}')
    assert not site_evidence.profile_has_site('<img src="https://cdn.example/avatar.jpg">')


def test_transitive_evidence():
    rows = [({"name":str(i)}, {}, "", s) for i,s in enumerate([{"a"},{"b"},{"a","b"}])]
    rows[1][0]["url_raw"]="https://example.test"
    site_evidence.mark_conflicts(rows)
    assert all(r[0].get("site_signal") for r in rows)
