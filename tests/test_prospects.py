"""Регрессии выдачи на синтетических карточках. Внешние карты не вызываются."""
import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from conftest import headers
from cc.api import app
from modules.parser import parser as engine, countries, db, contacts


def place(i, url="", **kwargs):
    tags = {"name": f"Studio {i}", "phone": f"+353 1 555 {i:04d}", "website": url}
    tags.update(kwargs)
    return dict(id=i, type="node", lat=53.31+i/1000, lon=-6.26, tags=tags)


def search(rows, mode="none", status="ok", page=None, exists=True, analyze=False, **filters):
    audit = AsyncMock(return_value=dict(status=status, contacts=page or {}, checks={},
                                        final_url="https://studio.test/", reasons=[]))
    with patch.object(engine.config, "WIKIDATA_ENABLED", False), patch.multiple(engine, GOOGLE_PLACES_API_KEY="", DGIS_API_KEY="", GEOAPIFY_API_KEY="",
                        geocode=AsyncMock(return_value=(53.2, -6.4, 53.4, -6.1)),
                        overpass=AsyncMock(return_value=rows), analyze_site=audit), \
            patch.object(engine.analysis.TelegramChecker, "exists", AsyncMock(return_value=exists)), \
            patch.object(engine.analysis.SocialChecker, "exists", AsyncMock(return_value=exists)):
        results = asyncio.run(engine.run_search("IE", "Dublin", 0, "", mode, 5, analyze=analyze, check_domains=False, **filters))
    if mode in ("none", "all"):
        audit.assert_not_called()
    return results


@pytest.mark.parametrize("analyze", [False, True])
@pytest.mark.parametrize("mode", ["none", "all"])
def test_strict_filter(mode, analyze):
    rows = [place(1, "studio.test"), place(2), place(3, "bad address"),
            place(4, "https://studio.test", phone=""), place(5, "https://instagram.com/demo_shop/")]
    found = search(rows, mode, analyze=analyze)
    assert {v["name"] for v in found} == {"Studio 2", "Studio 5"}
    assert all(v["site"] == "none" for v in found)
    assert next(v for v in found if v["name"] == "Studio 5")["contacts"]["ig"] == "demo_shop"


def test_merge_site_evidence_before_filter():
    assert not search([place(1), place(1, "shop.test")])
    assert not search([place(1), place(2, "studio.test", phone="+353 1 555 0001", name="Studio 1")])
    assert not search([place(1, "https://instagram.com/demo_shop", **{"contact:website": "shop.test"})])


def test_contacts_and_unsupported_links():
    rows = [place(2, phone="", instagram="https://www.instagram.com/cc_cafe/?ref=x",
                  facebook="https://www.facebook.com/cc.dublin", telegram="@cc_coffee")]
    assert not search(rows, exists=False)
    item, = search(rows, exists=None)
    assert item["contacts"]["fb"] == "https://www.facebook.com/cc.dublin"
    assert item["info"]["link_states"]["ig"] == "unknown"
    assert item["contacts"]["tg"] == "@cc_coffee"
    assert not contacts.instagram("https://instagram.com/p/post")
    assert not contacts.whatsapp("https://notwhatsapp.com/?phone=35315550001", "IE")
    assert contacts.whatsapp("https://wa.me/35315550001", "IE") == "35315550001"


@pytest.mark.parametrize("status", ["ok", "weak", "broken", "unknown"])
def test_bot_filter(status):
    row = place(5, "acme.test")
    assert not search([row], "bot", status, {"tg_bot": "@coffee_bot"})
    assert not search([place(2, telegram="@coffee_bot")], "bot", status)
    result = search([row], "bot", status)
    assert bool(result) == (status in ("ok", "weak"))
    if result:
        assert result[0]["need"] == "bot"
    assert bool(search([row], "weak", status)) == (status in ("weak", "broken"))


def test_new_regions():
    assert "Dublin" in countries.cities("IE")
    assert "London" in countries.cities("GB")
    assert countries.city_bbox("DE", "Berlin")
    assert len(countries.COUNTRIES) > 200


def test_archive_is_account_scoped_and_reversible():
    with TestClient(app) as c:
        path = "/parser/api/leads"
        for uid in (45211, 45212):
            assert c.get("/parser/api/me", headers=headers(uid)).status_code == 200
            asyncio.run(db.approve(uid))
            lead = dict(name=f"Archive {uid}", osm_key=f"test/{uid}", city="Dublin", country="IE",
                        site="none", contacts={}, phone="+353 1 55" + str(uid))
            assert asyncio.run(db.save_leads(uid, [lead])) == 1
        a, b = headers(45211), headers(45212)
        def rows(h):
            return c.get(path, headers=h).json()["leads"]
        x = rows(a)[0]
        assert c.post(f"{path}/{x['id']}/status", headers=a, json={"status": "written"}).is_success
        assert c.post(path+"/archive", headers=a, json={"expected": 2}).status_code == 409
        assert len(rows(a)) == 1
        assert c.post(path+"/archive", headers=a, json={"expected": 1}).is_success
        assert not rows(a) and len(rows(b)) == 1
        assert c.get("/parser/api/stats", headers=a).json()["archived"] == 1
        assert c.post(path+"/archive", headers=a, json={"restore": True, "expected": 1}).is_success
        assert rows(a)[0]["status"] == "written"


@pytest.mark.parametrize("state", [True, False, None])
def test_contact_options(state):
    row = place(5, instagram="demo_cafe")
    assert bool(search([row], exists=state, require_social=True)) == (state is True)
    assert not search([place(1, phone="", instagram="demo_cafe")], require_phone=True)
    assert not search([place(1, phone="", telegram="@coffee_bot")])
    assert search([place(1, phone="", email="testcompany@gmail.com")])
    assert not search([place(1, email="hello@acme.test")])
    assert not search([place(1, telegram="@cc_coffee", **{"telegram:bot": "@cc_coffee_bot"})], "bot")


def test_first_message_follows_selected_offer():
    from modules.parser import scripts
    text = scripts.template_for_lead(dict(name="Owl", country="IE", site="weak", need="bot",
                                           info={"niche": "Кофейни и кафе"}))
    assert "Telegram bot" in text and "Owl" in text and "по-русски" in text
    assert "у вас нет" not in text


def test_social_profiles_and_overture():
    from cc.config import DATA_DIR as tmp_path
    tmp_path.mkdir(exist_ok=True, parents=True)
    import json
    from modules.parser import places
    assert contacts.profile("https://www.linkedin.com/company/cc-studio/", "IE") == ("li", "cc-studio")
    assert contacts.profile("https://www.tiktok.com/@demo_cafe", "IE") == ("tt", "demo_cafe")
    assert not contacts.extra_profile("tt", "https://tiktok.com/@demo/video/222")
    assert not contacts.extra_profile("li", "https://linkedin.com/in/person")
    row = {"properties":{"id":"246", "names":{"primary":"Coffee House"}, "categories":{"primary":"coffee_shop"},
                         "addresses":[{"locality":"Dublin","country":"IE"}],
                         "phones":["+35315550022"], "websites":["https://bean.example"],
                         "socials":["https://www.tiktok.com/@coffee_dublin","https://www.linkedin.com/company/bean"]},
           "geometry":{"coordinates":[-6.25,53.35]}}
    src = tmp_path / "input.geojson"
    out = tmp_path / "places.db"
    src.write_text(json.dumps({"features":[row,{},dict(row, properties=dict(row["properties"],operating_status="permanently_closed"))]}), encoding="utf-8")
    assert places.index_places(src,out)==1
    with pytest.raises(FileExistsError):
        places.index_places(src,out)
    bounds = (53.2,-6.4,53.4,-6.1)
    assert not places.local_search(out,"IE","Dublin",bounds,0,"")
    [c] = places.local_search(out,"IE","Dublin",bounds,7,"")
    engine._prepare_links(c,"IE")
    assert not engine._possible(c,"none")
    assert c["contacts"]["tt"]=="coffee_dublin" and c["contacts"]["li"]=="bean"
    assert not places.local_search(out,"GB","Dublin",bounds,7,"")


def test_wiki_duplicate_website_and_failure():
    from modules.parser import places
    row = {k: {"value":v} for k,v in dict(item="http://www.wikidata.org/entity/Q100",itemLabel="Studio 1",
        categoryLabel="barber shop",point="Point(-6.26 53.311)",phone="+35315550001",site="https://studio.example",
        ig="studio_dublin").items()}
    wiki = places.wiki_places([{},row],"IE","Dublin",(53.2,-6.4,53.4,-6.1),0,"")
    assert len(wiki)==1 and wiki[0]["contacts"]["ig"]=="studio_dublin"
    assert not places.wiki_places([row],"IE","Dublin",(54,-6.4,55,-6.1),0,"")
    with patch.object(engine.config,"WIKIDATA_ENABLED",True), patch.multiple(engine,
          geocode=AsyncMock(return_value=(53.2,-6.4,53.4,-6.1)),overpass=AsyncMock(return_value=[place(1)])):
        with patch.object(places,"wiki_search",AsyncMock(return_value=wiki)):
            assert not asyncio.run(engine.run_search("IE","Dublin",0,"","none",2,check_domains=False))
        with patch.object(places,"wiki_search",AsyncMock(side_effect=asyncio.TimeoutError)):
            assert len(asyncio.run(engine.run_search("IE","Dublin",0,"","none",2,check_domains=False)))==1


def test_vk_link_expands_only_exact_community():
    from modules.parser import places
    class Session:
        status = 200
        def post(self, url, **kwargs):
            assert url.startswith("https://api.vk.com/") and not kwargs["allow_redirects"]
            return self
        async def __aenter__(self):
            return self
        async def __aexit__(self, *args):
            pass
        async def json(self, **kw):
            return {"response":{"groups":[{"id":123,"screen_name":"barber","site":"https://studio.example",
                                "links":[{"url":"https://t.me/booking_test_bot"}]}]}}
    a, b = [engine.osm_candidate(place(i,vk=name),"IE","Dublin") for i,name in enumerate(("barber","studio_other"),1)]
    with patch.object(places.config,"VK_SERVICE_TOKEN","mock"):
        asyncio.run(places.enrich_vk(Session(), [a,b]))
    engine._prepare_links(a,"IE")
    assert not engine._possible(a,"none") and not engine._possible(a,"bot")
    assert b["url_raw"]==""


def test_init_preserves_legacy_duplicates_and_unknown_fields():
    async def run():
        await db.init()
        conn = await db.conn()
        try:
            await conn.executemany(
                """INSERT INTO leads (user_id, osm_key, name, country, city, phone, site, contacts,
                                      status, archived, created_at)
                   VALUES (778888, ?, 'Studio', 'IE','Dublin', '+35315550197','none', ?, ?, ?, 123)""",
                [('legacy-1', '{"old_field":"keep","ig":"@old.studio"}', 'written', 0),
                 ('legacy-2', '{"notes":"call again"}', 'client', 1)])
            await conn.commit()

            async def snapshot():
                rows = await conn.execute_fetchall("SELECT * FROM leads WHERE user_id=778888 ORDER BY id")
                return [dict(row) for row in rows]

            before = await snapshot()
            assert len(before) == 2
            await db.init()
            await db.init()
            assert await snapshot() == before
        finally:
            await conn.close()
    asyncio.run(run())


def test_export_profile_links_and_safe_excel_values():
    from io import BytesIO
    from openpyxl import load_workbook
    from modules.parser.export import build_xlsx
    data = build_xlsx([dict(name="=1+2", country="IE", phone="+35315550122", site="none",
                            info={"sources": [{"t": "Overture"}]},
                            c={"tg": "@studio_test", "ig": "example.cafe", "li": "demo-llc",
                               "email": "hello@studio.test", "tt": "demo.cafe", "fb": "javascript:alert(1)"})])
    sheet = load_workbook(BytesIO(data)).active
    assert sheet["A2"].data_type == "s" and sheet["F2"].value == "+35315550122"
    assert sheet["H2"].hyperlink.target == "https://t.me/studio_test"
    assert sheet["J2"].hyperlink.target == "https://www.instagram.com/example.cafe/"
    assert sheet["K2"].hyperlink is None
    assert sheet["M2"].hyperlink.target == "https://www.tiktok.com/@demo.cafe"
    assert sheet["N2"].hyperlink.target == "https://www.linkedin.com/company/demo-llc/"
    assert sheet["O2"].hyperlink.target == "mailto:hello@studio.test"
    assert sheet["Q2"].value == "Overture"


def test_overture_range_query_limits_and_city_filter(monkeypatch):
    from io import BytesIO
    import pyarrow as pa
    import pyarrow.parquet as pq
    from modules.parser import open_places as op

    data = BytesIO()
    table = pa.Table.from_pylist([
        dict(id=str(i), names={"primary": "Example Studio"},
             bbox={"xmin": x, "xmax": x, "ymin": 53.3, "ymax": 53.3},
             addresses=[{"country": country}], socials=["https://instagram.com/demo.cafe/"],
             confidence=score, operating_status=status)
        for i, (x, country, score, status) in enumerate([
            (-6.2, "IE", .9, "open"), (-6.2, "GB", .9, "open"), (-6.2, "IE", .1, "open"),
            (-6.2, "IE", .9, "closed"), (2.1, "IE", .9, "open")])])
    pq.write_table(table, data, row_group_size=4)
    raw = data.getvalue()
    region = {"url": "https://" + op.HOST + "/sample", "length": len(raw), "box": [-7, 52, 4, 54]}
    monkeypatch.setattr(op, "INDEX", {"regions": [region]})
    monkeypatch.setattr(op, "_CACHE", op.OrderedDict())

    class Response:
        status = 206

        def get(self, url, headers, **options):
            start, end = map(int, headers["Range"][6:].split("-"))
            self.headers = {"Content-Range": f"bytes {start}-{end}/{len(raw)}"}
            self.content = AsyncMock()
            self.content.readexactly.return_value = raw[start:end+1]
            return self

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            pass

    session = Response()
    rows = asyncio.run(op.search(session, "IE", "Dublin", (53, -7, 54, -6), 5, "Studio"))
    assert [r["key"] for r in rows] == ["overture:0"]
    assert rows[0]["contacts"]["ig"] == "demo.cafe"
    session.status = 200
    with pytest.raises(ValueError):
        asyncio.run(op.Source(session).block(region, 0, 3))
    session.status = 206
    source = op.Source(session)
    source.remaining = 1
    with pytest.raises(ValueError):
        asyncio.run(source.block(region, 0, 3))
