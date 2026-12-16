"""Conservative screening. Missing website fields alone never prove absence."""
import asyncio
import html
import socket
import re
import unicodedata
from collections import defaultdict
from urllib.parse import unquote

from .lead_identity import normalize_text

MAIL = set("""
gmail.com googlemail.com outlook.com hotmail.com hotmail.co.uk outlook.ie live.com live.ie
yahoo.com yahoo.co.uk yahoo.ie yahoo.fr ymail.com icloud.com me.com mac.com aol.com
mail.com mail.ru inbox.ru bk.ru list.ru internet.ru yandex.ru yandex.com ya.ru rambler.ru
proton.me protonmail.com pm.me gmx.de gmx.com web.de t-online.de hotmail.fr live.co.uk
orange.fr free.fr wanadoo.fr eircom.net iol.ie btinternet.com sky.com ukr.net i.ua tut.by
""".split())


def custom_email(*values):
    return any(d.casefold() not in MAIL for v in values
               for d in re.findall(r"@([\w.-]+\.[\w-]{2,})", str(v or "")))


def links(item):
    tags, contacts = item.get("tags") or {}, item.get("contacts") or {}
    for key in ("url_raw", "site_url", "website", "websites", "site", "homepage"):
        for row in (item, contacts):
            value = row.get(key)
            if value:
                yield from value if isinstance(value, (tuple, list)) else (value,)
    for key, value in tags.items():
        name = str(key).casefold()
        if ("website" in name.split(":") or name in {
            "url", "homepage", "website_url", "site", "contact:url", "contact:web", "contact:homepage",
            "contact:site", "brand:url", "operator:url", "web", "url:official", "contact:website_url",
            "reservation:website", "booking:url", "menu:url", "website:menu"
        }):
            yield value


def telegram_has_site(body):
    from selectolax.parser import HTMLParser
    from .contacts import profile
    bio = HTMLParser(body).css_first(".tgme_page_description")
    if not bio:
        return False
    urls = [a.attributes.get("href") or "" for a in bio.css("a[href]")]
    urls.extend(re.findall(r"(?:https?://|www\.)[^\s<>]+", bio.text(), re.I))
    return any(re.match(r"^(?:https?://|www\.)", url, re.I) and not profile(url, "")[0] for url in urls)


def profile_has_site(body):
    """Only explicit outbound links in profile fields, never assets or page footers."""
    text = html.unescape(body).replace(r"\/", "/").replace(r"\u0026", "&")
    for value in re.findall(r'"(?:external_url|website_url|website|biolink|bio_link|link_url)"\s*:\s*"([^"]+)"', text, re.I):
        from .contacts import profile
        if re.search(r'(?:https?://|www\.|[\w-]+\.[a-z]{2,})', value, re.I) and not profile(value, "")[0]:
            return True
    for bio in re.findall(r'"(?:biography|bio)"\s*:\s*"([^"]{1,1400})"', text, re.I):
        from .contacts import profile
        for url in re.findall(r"(?:https?://|www\.)[^\s<>]+", bio, re.I):
            if not profile(url, "")[0]:
                return True
    for target in re.findall(r'(?:l\.facebook\.com/l\.php\?u=|l\.instagram\.com/\?u=)([^" &]+)', text, re.I):
        if unquote(target).startswith(("https://", "http://")):
            return True
    return False


def canonical(name):
    name = unicodedata.normalize("NFKD", str(name or "").casefold())
    name = re.sub(r"\b(?:ltd|limited|inc|llc|gmbh|ооо|ип|plc|sarl)\b", "", name)
    return normalize_text("".join(c for c in name if not unicodedata.combining(c)))


def same_local_name(a, b, distance):
    left, right = canonical(a["name"]), canonical(b["name"])
    if not left or not right:
        return False
    if left == right:
        return distance < 140
    short, long = sorted((left, right), key=len)
    # A branch number is significant even if the shop names share a prefix.
    return (distance < 55 and len(short) >= 5 and short in long
            and re.findall(r"\d+", left) == re.findall(r"\d+", right))


def source_count(item):
    sources = {item["source"], *(v["source"] for v in item.get("also", []))}
    # Geoapify mirrors OSM. A social profile is not another listing.
    return len({"osm" if s == "geoapify" else s for s in sources
                if s in {"osm", "overture", "wikidata", "google", "dgis", "geoapify"}})


def mark_conflicts(prepared):
    """Propagate site warnings across transitive overlaps, even for discarded records."""
    parent = list(range(len(prepared)))
    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    seen = {}
    for i, (row, _, _, tokens) in enumerate(prepared):
        signals = set(tokens)
        name = canonical(row["name"])
        city = normalize_text(row.get("city"))
        if len(name) >= 5 and city:
            signals.add("name-city:" + name + "/" + city)
        for token in signals:
            parent[root(i)] = root(seen.setdefault(token, i))
    risk = {root(i) for i, (r, *_) in enumerate(prepared)
            if r.get("url_raw") or r.get("unclear_site") or r.get("own_domain")}
    for i, (r, *_) in enumerate(prepared):
        if root(i) in risk:
            r["site_signal"] = True


class Nearby:
    """Small geographic buckets handle coordinate rounding across providers."""
    def __init__(self):
        self.buckets = defaultdict(list)

    def locate(self, row, distance):
        try:
            x, y = int(float(row["lat"]) * 500), int(float(row["lon"]) * 200)
        except (ValueError, KeyError, TypeError, OverflowError):
            return None, None
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for group in self.buckets.get((x+dx, y+dy), ()):
                    other = group[0]
                    if other["source"] == row["source"]:
                        continue
                    d = distance(other, row)
                    if d is not None and d < 140 and same_local_name(other, row, d):
                        return group, (x, y)
        return None, (x, y)


SUFFIX = {"GB": "co.uk", "AU": "com.au", "NZ": "co.nz", "JP": "co.jp",
          "ZA": "co.za", "BR": "com.br", "TR": "com.tr", "IL": "co.il",
          "MX": "com.mx", "AR": "com.ar", "US": "com", "UA": "com.ua"}


def domain_candidates(name, country):
    """Exact brand only. No requests to inferred domains and no attribution."""
    label = canonical(name)
    if not (5 <= len(label) <= 55 and not label.isdecimal() and re.fullmatch("[A-Z]{2}", country)):
        return []
    try:
        label = label.encode("idna").decode("ascii")
    except UnicodeError:
        return []
    suffix = SUFFIX.get(country, country.lower())
    return list(dict.fromkeys([label+"."+suffix, label+".com"]))


async def domain_risk(name, country):
    """Positive answers are warnings. Treat timeout as inconclusive, never as NXDOMAIN."""
    async def lookup(domain):
        try:
            records = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
                domain, None, type=socket.SOCK_STREAM), 2.5)
            return bool(records)
        except socket.gaierror as err:
            if err.errno in (socket.EAI_NONAME, getattr(socket, "EAI_NODATA", -5), 11001, 11004):
                return False
            return None
        except (OSError, asyncio.TimeoutError, UnicodeError):
            return None

    domains = domain_candidates(name, country)
    if not domains:
        return None
    answers = await asyncio.gather(*(lookup(d) for d in domains))
    if any(answers):
        return True
    return None if None in answers else False
