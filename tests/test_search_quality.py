"""Search quality, profile verification, and job recovery. No real network calls."""
import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from modules.parser import analysis, contacts, niches, parser, places, site_evidence, db
from modules.parser.api import SearchRequest
from test_prospects import place, search


@pytest.mark.parametrize("i", niches.ORDER)
def test_niche_has_proposals_and_search(i):
    row = next(item for item in niches.public_list() if item["id"] == i)
    assert len(set(row["services"])) >= 3
    assert row["en"] and row["fields"]
    assert row["title"] and row["short"]
    assert places.matches("Demo", niches.ALIASES[i].split("|")[0], i, "")
    assert parser.build_query((53, -7, 54, -6), i, "", compact=True).count("nwr") >= 1


@pytest.mark.parametrize("url,key,contact", [
    ("https://instagram.com/demo.abc/?igsh=abc", "ig", "demo.abc"),
    ("https://facebook.com/profile.php?id=1829201", "fb", "https://www.facebook.com/profile.php?id=1829201"),
    ("https://m.facebook.com/people/Studio/123456/", "fb", "https://www.facebook.com/profile.php?id=123456"),
    ("https://facebook.com/demo.studio/?ref=page", "fb", "https://www.facebook.com/demo.studio"),
    ("https://t.me/s/demo_studio", "tg", "@demo_studio"),
    ("https://vk.ru/demo.studio", "vk", "demo.studio"),
    ("https://www.tiktok.com/@demo_studio", "tt", "demo_studio"),
    ("https://www.linkedin.com/company/demo-studio/", "li", "demo-studio"),
])
def test_social_card_and_map(url,key,contact):
    row = search([place(1, url)], require_profile=True, exists=None)[0]
    assert row["site"] == "none" and not row["site_url"]
    assert row["contacts"][key] == contact
    assert row["info"]["link_states"][key] == "unknown"
    assert row["info"]["lat"] and row["info"]["lon"] and row["contacts"]["map"]
    assert not search([place(1, url)], require_profile=True, exists=False)
    assert not search([place(1, url)], require_social=True, exists=None)
    matched = search([place(1, url)], require_social=True, exists=True)
    assert matched[0]["info"]["link_states"][key] == "open"


@pytest.mark.parametrize("url", [
    "https://facebook.com/share/abc", "https://facebook.com/login.php", "https://facebook.com/groups/123",
    "https://instagram.com/reel/123/", "https://instagram.com/explore/",
    "https://www.instagram.com.evil.test/profile", "https://www.instagram.com/accounts/login",
    "https://t.me/share/url", "https://vk.com/away.php", "https://tiktok.com/@abc/video/123",
    "https://linkedin.com/in/abc", "javascript:alert(1)"
])
def test_reject_non_profile(url):
    assert not contacts.profile(url, "IE")[1]


@pytest.mark.parametrize("tag", ["contact:website","operator:url","website:menu","url:official",
                                 "homepage","contact:web","brand:website","booking:url","website:en"])
def test_hidden_website_even_with_good_social(tag):
    assert not search([place(1, instagram="demo_studio", **{tag:"https://studio.example"})],
                      require_profile=True)


def test_hidden_website_in_profile():
    assert site_evidence.profile_has_site('{"biography":"Book at https://brand.example"}')
    assert not site_evidence.profile_has_site('{"biography":"https://instagram.com/example"}')
    assert site_evidence.telegram_has_site('<div class="tgme_page_description"><a href="https://studio.example">Меню</a></div>')
    assert not site_evidence.telegram_has_site('<div class="tgme_page_description">https://t.me/sample</div><a href="https://telegram.org">Get App</a>')
    async def verify(self, kind, value):
        self.has_site.add((kind,value))
        return True
    with patch.object(parser, "overpass", AsyncMock(return_value=[place(1, instagram="demo.brand")])), \
            patch.object(analysis.SocialChecker, "exists", verify):
        assert not asyncio.run(parser.run_search("IE", "Dublin", 0, "", "none", 1, check_domains=False))


def test_checked_does_not_mean_login_or_a_different_profile():
    check=analysis._profile_result
    url="https://instagram.com/test_studio/"
    assert check("ig","test_studio",url,"<title>@test_studio</title>")
    assert check("ig","test_studio",url,"@test_studio_other") is None
    assert check("ig","test_studio","https://instagram.com/other/","@test_studio") is None
    assert check("ig","test_studio",url+"accounts/login","@test_studio") is None
    assert check("ig","test_studio",url,"page not found") is False
    assert check("vk","salon","https://vk.com/salon","og:title")
    assert check("tg","salon","https://t.me/salon","tgme_page_title")
    assert check("fb","https://www.facebook.com/demo","https://www.facebook.com/demo","<title>log in</title>og:title") is None


def test_read_profile_until_metadata():
    from types import SimpleNamespace
    response=SimpleNamespace(content=SimpleNamespace(read=AsyncMock(side_effect=[b"<html>",b"@Studio",b"</html>"])))
    assert "@studio" in asyncio.run(analysis._profile_html(response))


def test_filters_are_independent():
    for kwargs in ({"telegram":"demo_shop_bot"}, {"email":"info@gmail.com"}, {"instagram":"p"}, {}):
        assert not search([place(1, **kwargs)], require_profile=True)
    assert not search([place(1, phone="", instagram="demo.shop")], require_profile=True, require_phone=True)
    assert not search([place(1, instagram="demo.shop")], require_profile=True, require_match=True)
    assert not search([place(1,"https://demo.example",instagram="demo.shop")],require_profile=True)
    assert SearchRequest(country="IE",city="Dublin",niche=7,count=5,require_profile=True).require_social is False


def test_delayed_open_profile_beats_fast_unknown():
    async def check(self, key, value):
        if value=="confirmed":
            await asyncio.sleep(.025)
            return True
        return None
    rows=[place(1, instagram="unverified"),place(2, instagram="confirmed"),place(3)]
    with patch.object(parser,"overpass",AsyncMock(return_value=rows)), patch.object(analysis.SocialChecker,"exists",check):
        result=asyncio.run(parser.run_search("IE","Dublin",7,"","none",1,check_domains=False))
    assert len(result)==1 and result[0]["contacts"]["ig"]=="confirmed"


def test_invalid_catalogue_record_does_not_hide_the_rest():
    rows=search([None, {"tags":{"name":True}},place(1,"https://shop.example"),place(2)])
    assert [r["name"] for r in rows]==["Studio 2"]


def test_widens_after_shared_deduplication():
    data=AsyncMock(side_effect=[[place(1)],[place(1),place(2)]])
    taken=AsyncMock(return_value={"osm:node/1"})
    with patch.object(parser,"overpass",data):
        result=asyncio.run(parser.run_search("IE","Dublin",0,"","none",1,check_domains=False,exclude_tokens=taken))
    assert data.await_count==2
    assert [r["name"] for r in result]==["Studio 2"]


def test_running_job_is_private():
    async def scenario():
        await db.job_create("resume-demo", 989981, 10, 0, db.today())
        try:
            assert await db.active_search(989982) is None
            assert await db.active_search(989981)=={"job_id":"resume-demo","count":10}
        finally:
            await db.job_update("resume-demo",status="done")
        assert await db.active_search(989981) is None
    asyncio.run(scenario())
