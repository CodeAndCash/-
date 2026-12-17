"""Presentation, quota settlement and fallback behaviour for incomplete searches."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from aiogram.exceptions import TelegramNetworkError
from aiogram.methods import GetChatMember

from cc import bot, access
from modules.parser import db, parser, search_report
from modules.parser.api import SearchRequest
from test_prospects import place, search


def req(**kwargs):
    return SearchRequest(country="IE", city="Galway", count=8, niche=21, **kwargs)


@pytest.mark.parametrize("reason,params,action", [
    ("no_phone", {"require_phone":True}, "phone"),
    ("no_profile", {"require_profile":True}, "contacts"),
    ("unverified", {"require_social":True}, "listed"),
    ("single", {"include_single":False}, "single"),
    ("website", {}, "weak"),
    ("no_site", {"flt":"weak"}, "none"),
    ("has_bot", {"flt":"bot"}, "none"),
    ("unknown", {}, "retry"),
    ("taken", {}, "clients"),
    ("signal", {}, "city"),
    ("healthy", {"flt":"weak"}, "niche"),
    ("no_contact", {}, "niche"),
])
def test_action_matches_filter(reason, params, action):
    for found in (0, 3):
        data = search_report.build(req(**params), {"pool":12, reason:7}, found)
        assert data["facts"][0][1] == 7
        assert data["actions"][0] == action and "city" in data["actions"]
        assert data["found"] == found and data["requested"] == 8
        assert data["filters"]["city"] == "Galway"


def test_full_search_has_no_warning_and_empty_search_has_options():
    assert search_report.build(req(), {"pool":120, "taken":15}, 8) == {}
    report = search_report.build(req(), {"pool":0}, 0)
    assert report["actions"] == ["niche", "city"]
    assert report["facts"] == []
    partial = search_report.build(req(), {"pool":8, "failures":["osm"], "widened":True}, 2)
    assert len(partial["notes"]) == 2
    assert "не ответила" in partial["notes"][0]
    assert search_report.build(req(), {}, 0, error="Город не найден")["actions"][0] == "city"
    assert search_report.build(req(), {}, 0, error="Сервис недоступен")["actions"][0] == "retry"
    assert search_report.build(req(), {"pool":2}, 0, contested=2)["actions"][0]=="clients"


def test_signals_are_separate_from_known_sites_and_actual_checks():
    stats = {}
    rows = search([place(1, "https://brand.example"), place(2, email="a@separate.example"),
                   place(3, phone=""), place(4, telegram="@studioname")], diagnostics=stats)
    assert len(rows)==1
    assert stats["website"] == stats["signal"] == stats["no_contact"] == 1
    assert stats["sampled"] == 0
    report = search_report.build(req(), stats, 1)
    assert "В выборке" not in report["message"]
    assert not any("с замечаниями" in n for n in report["notes"])


def test_sample_is_bounded_and_errors_do_not_become_weak():
    records = [place(i, f"https://brand{i}.example") for i in range(1, 8)]
    stats = {}
    inspect = AsyncMock(side_effect=[{"status":"weak"},{"status":"broken"},asyncio.TimeoutError()])
    with patch.object(parser, "overpass", AsyncMock(return_value=records)), patch.object(parser, "analyze_site", inspect):
        rows = asyncio.run(parser.run_search("IE", "Dublin", 0, "", "none", 10,
                           sample_sites=True, diagnostics=stats, check_domains=False))
    assert not rows and inspect.await_count == 3 and stats["website"]==7
    assert stats["weak"] == stats["broken"] == stats["sample_unknown"] == 1
    report=search_report.build(req(), stats, 0)
    assert "с замечаниями 1" in report["notes"][0] and "brand" not in str(report)


def test_no_extra_requests_when_quota_is_filled():
    data = [place(1),place(2, "https://brand.example")]
    with patch.object(parser,"overpass", AsyncMock(return_value=data)), patch.object(parser,"analyze_site",AsyncMock()) as audit:
        assert len(asyncio.run(parser.run_search("IE", "Dublin", 0, "", "none", 1,
                              sample_sites=True,check_domains=False))) == 1
        audit.assert_not_called()


def test_job_settlement_is_atomic_and_idempotent():
    async def run():
        uid=998844
        ok, day=await db.reserve_usage(uid,8,30)
        assert ok
        await db.job_create("finish-v6",uid,8,8,day)
        item=dict(osm_key="node/9988776",name="Test Voucher",city="Dublin",country="IE",
                  phone="+35315559777",site="none",contacts={},info={})
        def fail(n):
            raise ValueError("report unavailable")
        with pytest.raises(ValueError):
            await db.claim_leads(uid,[item],job_id="finish-v6",make_report=fail)
        assert not await db.list_leads(uid) and await db.used_today(uid)==8
        assert (await db.job_get("finish-v6",uid))["status"]=="running"
        assert len(await db.claim_leads(uid,[item],job_id="finish-v6",
                         make_report=lambda n: search_report.build(req(),{"pool":5},n)))==1
        await db.claim_leads(uid,[],job_id="finish-v6",error="late")
        assert await db.used_today(uid)==1
        assert (await db.job_get("finish-v6",uid))["status"]=="done"
        ok, day=await db.reserve_usage(uid,6,30)
        assert ok
        await db.job_create("error-v6",uid,6,6,day)
        await db.claim_leads(uid,[],job_id="error-v6",error="offline")
        assert await db.used_today(uid)==1
        assert (await db.job_get("error-v6",uid))["status"]=="error"
    asyncio.run(run())


def test_telegram_failure_preserves_gate_and_retries_read_only():
    async def run():
        failure=TelegramNetworkError(method=GetChatMember(chat_id=1,user_id=2),message="offline")
        message=SimpleNamespace(from_user=None,answer=AsyncMock(side_effect=failure))
        with patch.object(bot.maintenance,"enabled",return_value=True):
            assert await bot.maintenance_reply(message)
            message.answer.assert_awaited_once()
        read=AsyncMock(side_effect=[failure,SimpleNamespace(status="member")])
        with patch.object(access.config,"GROUP_ID",1),patch.object(access.bot,"get_chat_member",read), \
                patch.object(access.asyncio,"sleep",AsyncMock()):
            assert await access.group_status(998845) is True
            assert read.await_count==2
    asyncio.run(run())


def test_catalogue_outage_cannot_masquerade_as_empty_or_charge_quota():
    from fastapi.testclient import TestClient
    from cc.api import app
    from conftest import headers
    from modules.parser import api
    import time
    h=headers(111,username="boss_admin")
    with TestClient(app) as c, patch.object(api,"run_search",AsyncMock(
            side_effect=parser.GeoError("Источники сейчас недоступны."))), patch.object(api,"_notify",AsyncMock()):
        before=c.get("/parser/api/me",headers=h).json()["used"]
        response=c.post("/parser/api/search",headers=h,json=req().model_dump())
        assert response.status_code==200
        path="/parser/api/jobs/"+response.json()["job_id"]
        for _ in range(60):
            job=c.get(path,headers=h).json()
            if job["status"]!="running":
                break
            time.sleep(.05)
        assert job["status"]=="error" and job["found"]==0
        assert job["report"]["actions"][0]=="retry"
        assert job["report"]["message"]==job["error"]
        assert c.get("/parser/api/me",headers=h).json()["used"]==before


def test_partial_results_survive_optional_sample_failure():
    records = [place(1, "https://brand1.example"),place(2)]
    stats={}
    with patch.object(parser, "overpass", AsyncMock(return_value=records)), \
            patch.object(parser, "analyze_site", AsyncMock(side_effect=RuntimeError("test"))):
        rows=asyncio.run(parser.run_search("IE", "Dublin", 0, "", "none", 10,
                         sample_sites=True, diagnostics=stats, check_domains=False))
    assert len(rows)==1 and stats["weak"]==0 and stats["sample_unknown"]==1
    assert stats["checked"]==1
