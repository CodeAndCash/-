"""Дополнительные источники предприятий. Ключи и контакты не попадают в журнал."""
from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import time
from functools import lru_cache
from pathlib import Path

import aiohttp

from . import config, contacts, niches

# Дополнения к названиям категорий из справочника ниш.
TERMS = {
    0: ("barber", "barbershop"), 1: ("hairdresser", "beauty salon"),
    2: ("automotive repair", "auto repair shop"), 3: ("dental office", "dental practice"),
    4: ("fitness center", "gymnasium"), 7: ("café", "coffeehouse", "coffee shop"),
    8: ("restaurant",), 9: ("veterinarian", "animal hospital"), 18: ("guest house", "hotel", "hostel"),
    19: ("pastry shop", "bakery"), 21: ("florist",), 23: ("law firm",), 29: ("driving school",)
}


@lru_cache(maxsize=256)
def _category_matcher(niche, custom):
    if niche == niches.CUSTOM:
        terms = niches.custom_terms(custom)[0]
    else:
        terms = [*niches.labels(niche), *TERMS.get(niche, ())]
    words = "|".join(re.escape(niches.plain(t)) for t in terms if niches.plain(t))
    return re.compile(r"(?<!\w)(?:" + (words or r"(?!)") + r")(?!\w)")


def matches(name: str, categories: str, niche: int, custom: str) -> bool:
    if niche != niches.CUSTOM:
        pattern = niches.get(niche).get("name")
        if pattern and re.search(pattern, name, re.I):
            return True
    elif niches.plain(custom) and niches.plain(custom) in niches.plain(name):
        return True
    return bool(_category_matcher(niche, custom).search(niches.plain(name+" "+categories)))


def candidate(source, uid, name, city, country, lat, lon, *, phones=(), websites=(), socials=(),
              email="", address="", source_url=""):
    found = contacts.clean_contacts({"email": email}, country)
    links = list(websites)
    for url in socials:
        kind, value = contacts.profile(url, country)
        if kind and value:
            found.setdefault(kind, value)
        if url:
            links.append(url)  # Unknown domains in social fields may be a website.
    return dict(key=source + ":" + uid, source=source, source_url=source_url, name=name[:200],
                country=country.upper(), city=city, lat=lat, lon=lon, tags={}, hours="", contacts=found,
                address=address[:240], map=contacts.map_link(lat, lon, name, country),
                phone_raw=";".join(phones), url_raw=";".join(links))


def overture_record(feature):
    props = feature["properties"]
    if props.get("operating_status") in {"permanently_closed", "temporarily_closed", "closed"}:
        return
    uid = props["id"]
    name = props["names"]["primary"].strip()
    lon, lat = map(float, feature["geometry"]["coordinates"][:2])
    if not name or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return
    place = (props.get("addresses") or [{}])[0]
    taxonomy = props.get("categories") or props.get("taxonomy") or {}
    categories = " ".join([taxonomy.get("primary") or "", *(taxonomy.get("alternates") or taxonomy.get("alternate") or [])])
    return (uid, lat, lon, name, categories, (place.get("country") or "").upper(),
            place.get("locality") or "", place.get("freeform") or "",
            json.dumps([props.get(k) or [] for k in ("phones", "websites", "socials", "emails")]))


def index_places(source: Path, target: Path):
    """Импорт выгрузки Overture Places отдельно от баз пользователей. Только новый файл."""
    if target.exists():
        raise FileExistsError(target)
    count = 0
    with source.open(encoding="utf-8-sig") as src:
        items = json.load(src)["features"] if source.suffix.lower() in (".json", ".geojson") else (
            json.loads(line.lstrip("\x1e")) for line in src if line.strip()
        )
        with target.open("xb"):
            pass
        db = sqlite3.connect(target)
        try:
            with db:
                db.execute("CREATE TABLE places(id TEXT PRIMARY KEY,lat REAL,lon REAL,name TEXT,category TEXT,"
                           "country TEXT,city TEXT,address TEXT,info TEXT)")
                for item in items:
                    try:
                        row = overture_record(item)
                    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
                        continue
                    if row:
                        db.execute("INSERT OR REPLACE INTO places VALUES(?,?,?,?,?,?,?,?,?)", row)
                        count += 1
                db.execute("CREATE INDEX coords ON places(lat,lon)")
        finally:
            db.close()
    return count


def local_search(path, country, city, bbox, niche, custom):
    if not bbox or not path.is_file():
        return []
    s, w, n, e = bbox
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)
    result = []
    try:
        for uid, lat, lon, name, category, code, locality, address, data in db.execute(
            "SELECT * FROM places WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND country IN (?, '')",
            (s, n, w, e, country.upper())
        ):
            if not matches(name, category, niche, custom):
                continue
            phones, websites, socials, emails = json.loads(data)
            row = candidate("overture", uid, name, locality or city, country, lat, lon, phones=phones,
                            websites=websites, socials=socials, email=next(iter(emails), ""), address=address)
            row["emails"] = emails
            result.append(row)
            if len(result) >= 1500:
                break
    finally:
        db.close()
    return result


# В запрос уходят только числа из ограничивающей рамки, без персональных данных и текста пользователя.
def wiki_query(box):
    south, west, north, east = [float(x) for x in box]
    return f'''SELECT ?item ?itemLabel ?point ?categoryLabel ?phone ?site ?ig ?fb ?email WHERE {{
  SERVICE wikibase:box {{
    ?item wdt:P625 ?point .
    bd:serviceParam wikibase:cornerWest "Point({west:.5f} {south:.5f})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerEast "Point({east:.5f} {north:.5f})"^^geo:wktLiteral .
  }}
  ?item wdt:P31 ?category .
  FILTER NOT EXISTS {{ ?item wdt:P576 ?end }}
  FILTER NOT EXISTS {{ ?item wdt:P31 wd:Q5 }}
  OPTIONAL {{ ?item wdt:P1329 ?phone }}
  OPTIONAL {{ ?item wdt:P856 ?site }}
  OPTIONAL {{ ?item wdt:P2003 ?ig }}
  OPTIONAL {{ ?item wdt:P2013 ?fb }}
  OPTIONAL {{ ?item wdt:P968 ?email }}
  FILTER(BOUND(?phone) || BOUND(?site) || BOUND(?ig) || BOUND(?fb) || BOUND(?email))
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en,ru,mul" }}
}} LIMIT 900'''


def wiki_places(rows, country, city, bbox, niche, custom):
    result = []
    s, w, n, e = bbox
    for row in rows:
        try:
            data = {k: v["value"] for k, v in row.items()}
            uid = data["item"].split("/")[-1]
            name = data["itemLabel"]
            if not re.fullmatch(r"Q\d+", uid) or name == uid or not matches(name, data.get("categoryLabel", ""), niche, custom):
                continue
            lon, lat = map(float, data["point"].split("(", 1)[1].rstrip(")").split())
            if not (s <= lat <= n and w <= lon <= e):
                continue
            links = [host+data[k] for k, host in (("ig","https://www.instagram.com/"), ("fb","https://www.facebook.com/")) if data.get(k)]
            result.append(candidate("wikidata", uid, name, city, country, lat, lon,
                                    phones=[data.get("phone","")], websites=[data.get("site","")],
                                    socials=links, email=data.get("email","").removeprefix("mailto:"),
                                    source_url="https://www.wikidata.org/wiki/" + uid))
        except (ValueError, KeyError, TypeError, AttributeError, IndexError):
            continue
    return result


_cache = {}
_next_query = 0.0


async def wiki_search(session, country, city, bbox, niche, custom):
    global _next_query
    key = tuple(round(v, 5) for v in bbox)
    now = time.monotonic()
    if key in _cache and now < _cache[key][0]:
        rows = _cache[key][1]
    else:
        if now < _next_query:
            return []
        _next_query = now + 5
        async with session.get("https://query.wikidata.org/sparql",
                               params={"query": wiki_query(bbox), "format": "json"},
                               headers={"User-Agent": config.USER_AGENT, "Accept": "application/sparql-results+json"},
                               timeout=aiohttp.ClientTimeout(total=10)) as r:
            if r.status != 200:
                _next_query = time.monotonic() + (120 if r.status == 429 else 45)
                raise ValueError(f"HTTP {r.status}")
            rows = (await r.json(content_type=None))["results"]["bindings"]
        if len(_cache) >= 12:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (now + 3600, rows)
    return wiki_places(rows, country, city, bbox, niche, custom)


async def enrich_vk(session, candidates):
    """Проверяем только сообщества по уже указанному адресу. Не подбираем людей по имени."""
    groups = {}
    for c in candidates:
        info = c.get("contacts") or {}
        handle = info.get("vkg") or info.get("vk") or ""
        if handle and not re.fullmatch(r"id\d+", handle):
            groups.setdefault(re.sub(r"^(?:club|public|event)(?=\d+$)", "", handle.lower()), []).append(c)
    if not groups or not config.VK_SERVICE_TOKEN:
        return
    async with session.post("https://api.vk.com/method/groups.getById",
                            data={"group_ids": ",".join(list(groups)[:100]), "fields": "site,links",
                                  "access_token": config.VK_SERVICE_TOKEN, "v": "5.199"},
                            allow_redirects=False, timeout=aiohttp.ClientTimeout(total=7)) as r:
        if r.status != 200:
            raise ValueError(f"HTTP {r.status}")
        payload = await r.json(content_type=None)
    if "error" in payload:
        raise ValueError("VK API")
    for group in payload["response"]["groups"]:
        if group.get("deactivated"):
            continue
        identifiers = {str(group["id"]), str(group.get("screen_name") or "").lower()}
        for handle in identifiers:
            for c in groups.get(handle, []):
                extras = [str(group.get("site") or "")]
                for link in group.get("links") or []:
                    url = str(link.get("url") or "")
                    if contacts.profile(url, c["country"])[1]:
                        extras.append(url)
                c["url_raw"] = ";".join([c.get("url_raw") or "", *extras])
                c.setdefault("also", []).append({"source":"vk", "url":"https://vk.com/club"+str(group["id"])})


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Подготовка локальной базы Overture Maps Places")
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    print(index_places(args.source, args.target))
