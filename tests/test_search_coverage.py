"""Search the available catalogues, rank corroborated records first, keep real exclusions."""
import asyncio
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from cc import config
from cc.api import app
from conftest import headers
from modules.parser import config as cfg, niches, parser, places
from modules.parser.api import SearchRequest
from test_prospects import place, search


def test_default_accepts_single_but_never_confirmed_website():
    settings = SearchRequest(country="IE", city="Dublin", niche=0, count=3)
    records = [place(1), place(2, "https://studio.example"), place(3, email="sales@studio.example")]
    with patch.object(cfg,"OVERTURE_CLOUD",True), patch.object(
            parser.open_places,"search",AsyncMock(side_effect=asyncio.TimeoutError)):
        found = search(records, require_match=not settings.include_single)
    assert [r["name"] for r in found] == ["Studio 1"]
    assert found[0]["info"]["manual_check"] and found[0]["info"]["listing_count"] == 1


def test_priority_and_dedupe():
    first = place(1, name="Quick Cuts",instagram="quickcuts")
    second = place(2, name="Hidden Barbers")
    other = places.candidate("overture","20","Hidden Barbers","Dublin","IE",53.312,-6.26,
                             phones=["+353 1 555 0002"])
    with patch.object(cfg, "OVERTURE_CLOUD", True), patch.object(
            parser.open_places, "search", AsyncMock(return_value=[other])):
        result = search([first,second])
    assert [r["info"]["listing_count"] for r in result] == [2,1]
    stats = {}
    assert not search([first],exclude_keys={"node/1"},diagnostics=stats)
    assert stats["taken"] == 1 and "уже выданы" in parser.empty_reason(stats)


def test_failed_catalogue_retries_smaller_query():
    replies = AsyncMock(side_effect=[asyncio.TimeoutError(),[place(1)]])
    with patch.object(parser.countries, "city_bbox", return_value=(53.28,-6.4,53.42,-6.1)), \
            patch.object(parser, "overpass", replies), patch.object(parser.config, "WIKIDATA_ENABLED", False):
        rows = asyncio.run(parser.run_search("IE","Dublin",0,"","none",1,check_domains=False))
    assert len(rows)==1 and replies.await_count == 2
    assert replies.await_args_list[0].args[1] != replies.await_args_list[1].args[1]


def test_catalogue_and_custom_terms():
    assert set(niches.ALIASES)==set(niches.ORDER)
    for i in niches.ORDER:
        word=niches.ALIASES[i].split("|")[0]
        assert places.matches("Studio", word.replace(" ","_"), i,"")
        assert places.matches("Studio", word, niches.CUSTOM, word)
        assert "nwr" in parser.build_query((50,8,51,9), i,"")
    query=parser.build_query((50,8,51,9),niches.CUSTOM,"клининг, уборка")
    assert "cleaning" in query and '["office"="cleaning"]' in query
    assert places.matches("A","cleaning_service",niches.CUSTOM,"клининг")
    assert places.matches("B","nail_salon",niches.CUSTOM,"маникюр")
    assert places.matches("C","coffee_shop",niches.CUSTOM,"кофейня")
    assert places.matches("Example Atelier","other",niches.CUSTOM,"rare term;atelier")
    assert not places.matches("Unrelated","other",niches.CUSTOM,"клининг")
    assert not places.matches("A","other",niches.CUSTOM,"!!!")


def test_no_search_credentials_in_map(monkeypatch):
    monkeypatch.setattr(config, "PREVIEW_USER", "boss_admin")
    monkeypatch.setattr(cfg, "DGIS_API_KEY", "not-a-browser-key")
    monkeypatch.setattr(cfg, "PUBLIC_TILE_KEY", "demo-only-browser-key")
    with TestClient(app) as c:
        for path in ["vendor/leaflet.js","vendor/leaflet.css","client-map.css","client-map.js"]:
            assert c.get("/parser/"+path).status_code==200
        assert c.get("/parser/api/leads").status_code==503
        h=headers(111,username="boss_admin")
        me=c.get("/parser/api/me",headers=h)
        assert "not-a-browser-key" not in me.text
        assert me.json()["raster_key"]=="demo-only-browser-key"
        assert not c.get("/parser/api/me",headers={**h,"X-CC-View":"guest"}).json()["raster_key"]

def test_job_to_map_and_repeat(monkeypatch):
    import time
    from modules.parser import api
    monkeypatch.setattr(config, "PREVIEW_USER", "boss_admin")
    monkeypatch.setattr(api, "_notify", AsyncMock())
    records = [place(619, name="Test Shop"), place(620, "https://shop.example")]
    monkeypatch.setattr(parser, "analyze_site", AsyncMock(return_value={"status":"weak"}))
    for item in records:
        item["lat"] = 53.312
    monkeypatch.setattr(parser, "overpass", AsyncMock(return_value=records))
    monkeypatch.setattr(parser, "geocode", AsyncMock(return_value=(53.2, -6.4, 53.4, -6.1)))
    monkeypatch.setattr(parser.evidence, "domain_risk", AsyncMock(return_value=False))
    h = headers(111, username="boss_admin")
    def run(c):
        response = c.post("/parser/api/search", headers=h,
                          json=dict(country="IE", city="Dublin", niche=0, flt="none", count=5))
        assert response.status_code == 200, response.text
        key = response.json()["job_id"]
        for _ in range(80):
            state = c.get("/parser/api/jobs/" + key, headers=h).json()
            assert state["status"] != "error", state
            if state["status"] == "done":
                return key, state
            time.sleep(.075)
        raise AssertionError("Search timed out")
    with TestClient(app) as c:
        key, state = run(c)
        assert state["found"] == 1, state
        report = state["report"]
        assert report["pool"] == 2 and report["found"] == 1
        assert report["actions"] == ["weak", "city"]
        assert "с замечаниями 1" in report["notes"][0]
        assert "shop.example" not in str(report)
        assert not c.get("/parser/api/jobs/" + key, headers=headers(222)).is_success
        leads = c.get("/parser/api/leads", headers=h).json()["leads"]
        fresh = [x for x in leads if x["info"].get("search_id") == key]
        assert len(fresh) == 1 and fresh[0]["phone"] and not fresh[0]["url"]
        assert fresh[0]["info"]["lat"] == 53.312 and fresh[0]["info"]["lon"] == -6.26
        before = c.get("/parser/api/me", headers=h).json()
        _, repeat = run(c)
        assert not repeat["found"] and repeat["note"]
        assert c.get("/parser/api/me", headers=h).json()["used"] == before["used"]

def test_city_coords_without_network():
    from modules.parser import countries
    assert len(countries.cities("IE")) >= 30
    assert all(countries.city_bbox("IE", city) for city in countries.cities("IE"))
    assert countries.city_bbox("US", "New York") == countries.city_bbox("US", "New York City")
    assert countries.city_bbox("FR", "Paris")
    assert countries.city_bbox("BR", "São Paulo")
    assert not countries.city_bbox("BR", "Dublin")
    assert sum(bool(countries.cities(code)) for code in countries.ORDER) > 200
