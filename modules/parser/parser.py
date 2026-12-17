import asyncio
import html
import ipaddress
import math
import re
import socket
import time
from urllib.parse import unquote, urljoin, urlsplit, urlunsplit

import logging

import aiohttp
from selectolax.parser import HTMLParser

from . import analysis, config, places, open_places
from . import contacts as cn
from . import countries
from . import dgis
from . import geoapify
from . import google_places
from . import niches
from .config import (
    DGIS_API_KEY,
    DGIS_MAX_PAGES,
    DGIS_PAGE_SIZE,
    GEOAPIFY_API_KEY,
    GOOGLE_MAX_PAGES,
    GOOGLE_PLACES_API_KEY,
    NOMINATIM_URL,
    OVERPASS_URL,
    USER_AGENT,
)
from . import site_evidence as evidence
from .lead_identity import LeadIdentityIndex, claim_tokens, normalize_text, same_business

log = logging.getLogger("parser_cc.search")

OVERPASS_FALLBACK_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)
# Сколько раз повторять запрос, если все зеркала перегружены (504/429), и пауза между кругами.
OVERPASS_ROUNDS = 3
OVERPASS_ROUND_PAUSE = 4.0
# Если Google/2ГИС уже дали достаточно бизнесов, OpenStreetMap ждём недолго — только чтобы
# подтвердить и дополнить данные, а не задерживать поиск из-за перегруженных серверов.
OSM_GRACE = 6.0

NICHES = niches.NICHES
FREE_HOSTS = analysis.FREE_HOSTS

_nominatim_lock = asyncio.Lock()
_last_nominatim_request = 0.0
_geocode_cache: dict[tuple[str, str], tuple[float, float, float, float]] = {}


class GeoError(Exception):
    pass


class PublicResolver(aiohttp.abc.AbstractResolver):
    """Resolve only public IP addresses and return those exact answers to aiohttp."""

    def __init__(self):
        self._resolver = aiohttp.resolver.DefaultResolver()

    async def resolve(self, host, port=0, family=socket.AF_INET):
        records = await self._resolver.resolve(host, port, family)
        if not records:
            raise OSError("The host did not resolve to an IP address.")
        for record in records:
            address = ipaddress.ip_address(record["host"])
            if not address.is_global:
                raise OSError("Private or reserved network addresses are blocked.")
        return records

    async def close(self):
        await self._resolver.close()


async def geocode(
    session: aiohttp.ClientSession, city: str, country: str
) -> tuple[float, float, float, float]:
    global _last_nominatim_request
    cache_key = (city.strip().casefold(), country.lower())
    if cache_key in _geocode_cache:
        return _geocode_cache[cache_key]

    # Nominatim asks applications to keep aggregate traffic at or below 1 r/s.
    async with _nominatim_lock:
        if cache_key in _geocode_cache:
            return _geocode_cache[cache_key]
        wait = 1.1 - (time.monotonic() - _last_nominatim_request)
        if wait > 0:
            await asyncio.sleep(wait)
        _last_nominatim_request = time.monotonic()
        try:
            async with session.get(
                NOMINATIM_URL,
                params={
                    "q": city.strip(),
                    "countrycodes": country.lower(),
                    "format": "json",
                    "limit": 1,
                },
                headers={"User-Agent": USER_AGENT},
                timeout=aiohttp.ClientTimeout(total=25),
            ) as response:
                if response.status != 200:
                    raise GeoError(f"Геокодер вернул HTTP {response.status}")
                data = await response.json(content_type=None)
        except asyncio.TimeoutError as exc:
            raise GeoError("Геокодер не ответил вовремя. Попробуйте позже.") from exc
        except aiohttp.ClientError as exc:
            raise GeoError("Не удалось связаться с геокодером.") from exc

    if not data:
        raise GeoError(f"Город «{city}» не найден в стране {country.upper()}.")
    try:
        box = data[0]["boundingbox"]  # south, north, west, east
        result = (float(box[0]), float(box[2]), float(box[1]), float(box[3]))
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise GeoError("Геокодер вернул неполные координаты.") from exc
    _geocode_cache[cache_key] = result
    return result


def custom_term(custom: str) -> str:
    """Своя ниша: оставляем только буквы, цифры и пробелы, чтобы запрос был безопасным."""
    cleaned = re.sub(r"[^\w\s]", " ", custom.strip()[:80], flags=re.U).replace("_", " ")
    return re.sub(r"\s+", " ", cleaned).strip()


def first_letter_both_cases(pattern: str) -> str:
    """Overpass не всегда сравнивает кириллицу без учёта регистра, поэтому каждое слово
    дополнительно пишем как [Бб]арбер — находятся и «Барбершоп», и «барбершоп»."""
    parts = []
    for word in pattern.split("|"):
        head = word[:1]
        if head and head.lower() != head.upper():
            word = f"[{head.upper()}{head.lower()}]" + word[1:]
        parts.append(word)
    return "|".join(parts)


def build_query(
    bbox: tuple[float, float, float, float] | None,
    niche: int,
    custom: str,
    *,
    country: str = "",
    result_limit: int | None = None,
    require_phone: bool = False,
    compact: bool = False,
) -> str:
    country_area = bbox is None
    if country_area:
        country_code = country.upper()
        if not re.fullmatch(r"[A-Z]{2}", country_code):
            raise GeoError("Для поиска по стране нужен двухбуквенный код страны.")
        location = "(area.searchArea)"
        area_prelude = (
            f'area["ISO3166-1"="{country_code}"][admin_level=2]->.searchArea;\n'
        )
    else:
        south, west, north, east = bbox
        location = f"({south},{west},{north},{east})"
        area_prelude = ""
    clauses = []
    business = f'[~"^({niches.BUSINESS_KEYS})$"~"."]'
    # Быстрый режим выдаёт только бизнесы с телефоном — просим у Overpass сразу их,
    # ответ становится в разы меньше и приходит быстрее.
    phone = '[~"^(phone|contact:phone|mobile|contact:mobile)$"~"."]' if require_phone else ""
    if niche == niches.CUSTOM and custom.strip():
        term = custom_term(custom)
        if not term:
            raise GeoError("Слово для поиска должно содержать буквы или цифры.")
        words, tags = niches.custom_terms(custom)
        if not words:
            raise GeoError("Введите название ниши.")
        for flt in tags:
            clauses.append(f"nwr{flt}{phone}{location};")
        pattern = first_letter_both_cases("|".join(words))
        if compact:
            if not clauses:
                clauses.append(f'nwr["name"~"{pattern}",i]{business}{phone}{location};')
        else:
            clauses.append(f'nwr[~"^(name|name:en|name:ru|brand)$"~"{pattern}",i]{business}{phone}{location};')
        category = "|".join(w.replace(" ", "_") for w in words)
        if not compact:
            clauses.append(f'nwr[~"^({niches.BUSINESS_KEYS}|sport|cuisine)$"~"^({category})$",i]{phone}{location};')
    else:
        spec = niches.get(niche)
        for flt in spec["osm"]:
            clauses.append(f"nwr{flt}{phone}{location};")
        if spec.get("name") and not (compact and clauses):
            label = "|".join([spec["name"], *(niches.plain(word) for word in niches.ALIASES.get(niche, "").split("|") if len(word) >= 5)])
            clauses.append(f'nwr["name"~"{first_letter_both_cases(label)}",i]{business}{phone}{location};')
    output = "out center tags;"
    if result_limit:
        output = f"out center tags {max(1, min(int(result_limit), 1500))};"
    return (
        "[out:json][timeout:50];\n"
        + area_prelude
        + "(\n"
        + "\n".join(clauses)
        + "\n);"
        + output
    )


# Кэш ответов Overpass: api.py подставляет сюда функции чтения/записи в базу.
# Одинаковый запрос (город + ниша) в течение нескольких дней отдаётся мгновенно.
CACHE_GET = None
CACHE_SET = None
OVERPASS_TIMEOUT = 55
OVERPASS_STAGGER = 1.2


class _Retryable(Exception):
    def __init__(self, status=None, timed_out=False):
        super().__init__(status)
        self.status = status
        self.timed_out = timed_out


async def _overpass_one(session, endpoint, query, delay):
    if delay:
        await asyncio.sleep(delay)
    try:
        async with session.post(
            endpoint,
            data={"data": query},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            timeout=aiohttp.ClientTimeout(total=OVERPASS_TIMEOUT),
        ) as response:
            if response.status != 200:
                if response.status in (406, 429) or response.status >= 500:
                    raise _Retryable(response.status)
                raise GeoError(
                    f"OpenStreetMap Overpass вернул HTTP {response.status}. "
                    "Проверьте параметры поиска."
                )
            try:
                data = await response.json(content_type=None)
            except (aiohttp.ClientError, ValueError) as exc:
                raise _Retryable() from exc
            if isinstance(data, dict) and isinstance(data.get("elements", []), list):
                if data.get("remark") and not data.get("elements"):
                    # «runtime error: timeout» и подобные — пустой ответ не считаем успехом
                    raise _Retryable()
                return data.get("elements", [])
            raise _Retryable()
    except asyncio.TimeoutError as exc:
        raise _Retryable(timed_out=True) from exc
    except aiohttp.ClientError as exc:
        raise _Retryable() from exc


async def overpass(session: aiohttp.ClientSession, query: str) -> list[dict]:
    """Несколько кругов запросов к зеркалам: карты часто перегружены на минуту‑другую,
    поэтому после неудачи ждём и пробуем снова, а не сдаёмся сразу."""
    last_error: GeoError | None = None
    for round_no in range(OVERPASS_ROUNDS):
        try:
            return await _overpass_round(session, query)
        except _HardGeoError as exc:
            raise GeoError(str(exc)) from exc
        except GeoError as exc:
            last_error = exc
            if round_no + 1 < OVERPASS_ROUNDS:
                await asyncio.sleep(OVERPASS_ROUND_PAUSE * (round_no + 1))
    raise last_error or GeoError("OpenStreetMap не ответил.")


class _HardGeoError(GeoError):
    """Ошибка в самом запросе (не перегрузка) — повторять бессмысленно."""


async def _overpass_round(session: aiohttp.ClientSession, query: str) -> list[dict]:
    """Запрос сразу к нескольким зеркалам Overpass (со сдвигом ~1 с): берём первый
    нормальный ответ, остальные отменяем. Раньше зеркала опрашивались по очереди
    с таймаутом 120 с, и один зависший сервер тормозил весь поиск."""
    if CACHE_GET is not None:
        try:
            cached = await CACHE_GET(query)
        except Exception:  # кэш не должен ломать поиск
            cached = None
        if cached is not None:
            return cached

    endpoints = list(dict.fromkeys((OVERPASS_URL, *OVERPASS_FALLBACK_URLS)))
    tasks = [
        asyncio.create_task(_overpass_one(session, url, query, i * OVERPASS_STAGGER))
        for i, url in enumerate(endpoints)
    ]
    last_status = None
    timed_out = False
    hard_error = None
    try:
        for finished in asyncio.as_completed(tasks):
            try:
                elements = await finished
            except _Retryable as exc:
                last_status = exc.status or last_status
                timed_out = timed_out or exc.timed_out
                continue
            except GeoError as exc:
                hard_error = exc
                continue
            if CACHE_SET is not None and elements:
                try:
                    await CACHE_SET(query, elements)
                except Exception:
                    pass
            return elements
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    if hard_error is not None and last_status is None and not timed_out:
        raise _HardGeoError(str(hard_error))
    if last_status is not None:
        raise GeoError(
            "Сервис поиска OpenStreetMap временно недоступен "
            f"(HTTP {last_status}). Попробуйте позже."
        )
    if timed_out:
        raise GeoError("Поиск OpenStreetMap занял слишком много времени. Попробуйте позже.")
    raise GeoError("Не удалось получить корректный ответ от OpenStreetMap Overpass.")


def extract_contacts(tags: dict, country: str = "") -> dict:
    contacts = {}
    for key, tag in (("tt", "tiktok"), ("li", "linkedin")):
        handle = cn.extra_profile(key, tags.get("contact:" + tag) or tags.get(tag))
        if handle:
            contacts[key] = handle
    tg = cn.telegram(tags.get("contact:telegram") or tags.get("telegram"))
    if tg:
        contacts["tg"] = tg
    vk = cn.vk(tags.get("contact:vk") or tags.get("vk"))
    if vk:
        contacts["vkg" if vk.startswith(("club", "public", "event")) else "vk"] = vk
    wa = cn.whatsapp(tags.get("contact:whatsapp") or tags.get("whatsapp"), country)
    if wa:
        contacts["wa"] = wa
    vb = cn.viber(tags.get("contact:viber") or tags.get("viber"), country)
    if vb:
        contacts["vb"] = vb
    mail = cn.email(tags.get("contact:email") or tags.get("email"))
    if mail:
        contacts["email"] = mail
    ig = cn.instagram(tags.get("contact:instagram") or tags.get("instagram"))
    if ig:
        contacts["ig"] = ig
    fb = cn.facebook(tags.get("contact:facebook") or tags.get("facebook"))
    if fb:
        contacts["fb"] = fb

    # Providers sometimes put social URLs in another platform's field.
    for field in ("contact:social_media", "social_media", "contact:social", "contact:facebook",
                  "contact:instagram", "contact:vk", "contact:telegram", "contact:tiktok",
                  "contact:linkedin", "contact:whatsapp", "facebook", "instagram", "telegram", "vk"):
        for link in re.split(r"[;|\s]+", str(tags.get(field) or "")):
            if "." in link and "/" in link:
                kind, value = cn.profile(link, country)
                if kind and value and not (kind == "vk" and "vkg" in contacts):
                    contacts.setdefault(kind, value)
    street = " ".join(
        part for part in (
            tags.get("addr:street", "").strip(),
            tags.get("addr:housenumber", "").strip(),
        ) if part
    )
    locality = tags.get("addr:postcode", "").strip()
    if street:
        contacts["address"] = ", ".join(part for part in (street, locality) if part)
    return contacts


def normalize_url(raw: str) -> str:
    raw = (raw or "").strip()
    if not raw or raw.lower() in ("no", "none", "-"):
        return ""
    if not re.match(r"^https?://", raw, re.I):
        raw = "http://" + raw
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return ""
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or "." not in parsed.hostname
    ):
        return ""
    try:
        if parsed.port not in (None, 80, 443):
            return ""
        ascii_host = parsed.hostname.encode("idna").decode("ascii")
    except ValueError:
        return ""
    except UnicodeError:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9.-]+", ascii_host):
        return ""
    netloc = ascii_host
    if parsed.port:
        netloc += ":" + str(parsed.port)
    return urlunsplit(
        (parsed.scheme.lower(), netloc, parsed.path or "/", parsed.query, parsed.fragment)
    )


class DNSFailure(Exception):
    pass


async def _public_address(hostname: str) -> bool:
    try:
        literal = ipaddress.ip_address(hostname)
        return literal.is_global
    except ValueError:
        pass

    try:
        loop = asyncio.get_running_loop()
        records = await loop.getaddrinfo(
            hostname, None, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP
        )
    except socket.gaierror as exc:
        raise DNSFailure(hostname) from exc
    except (OSError, asyncio.TimeoutError):
        return False
    addresses = set()
    for record in records:
        try:
            addresses.add(ipaddress.ip_address(record[4][0]))
        except ValueError:
            return False
    # Reject a hostname if any DNS answer points to a local/reserved address.
    return bool(addresses) and all(address.is_global for address in addresses)


async def _checked_url(url: str) -> str | None:
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    try:
        if parsed.port not in (None, 80, 443):
            return None
    except ValueError:
        return None
    if not await _public_address(parsed.hostname):
        return None
    return url


async def _fetch_public_page(
    session: aiohttp.ClientSession, start_url: str
) -> tuple[int, str, str, str]:
    url = start_url
    for _ in range(6):
        safe_url = await _checked_url(url)
        if not safe_url:
            raise ValueError("Сайт ведёт на непубличный или недопустимый адрес.")
        async with session.get(
            safe_url,
            headers={"User-Agent": USER_AGENT},
            timeout=aiohttp.ClientTimeout(total=12),
            allow_redirects=False,
        ) as response:
            if response.status in (301, 302, 303, 307, 308):
                location = response.headers.get("Location")
                if not location:
                    return response.status, "", str(response.url), ""
                url = urljoin(str(response.url), location)
                continue
            # A single read(n) may only contain the first network packet.
            raw_body = bytearray()
            while len(raw_body) < 220_000:
                part = await response.content.read(min(32768, 220_000-len(raw_body)))
                if not part:
                    break
                raw_body.extend(part)
                if b"</html>" in part.lower():
                    break
            try:
                encoding = response.charset or "utf-8"
                body = raw_body.decode(encoding, "ignore")
            except LookupError:
                body = raw_body.decode("utf-8", "ignore")
            return (
                response.status,
                body,
                str(response.url),
                response.headers.get("Last-Modified", ""),
            )
    raise ValueError("Слишком много перенаправлений.")


def extract_site_contacts(body: str, page_url: str, country: str = "") -> dict:
    """Collect contact links that a business itself publishes on its home page."""
    result = {}
    tree = HTMLParser(body)

    for anchor in tree.css("a[href]"):
        href = html.unescape((anchor.attributes.get("href") or "").strip())
        lowered = href.lower()
        if lowered.startswith("mailto:"):
            address = cn.email(unquote(href[7:].split("?", 1)[0]))
            if address:
                result.setdefault("email", address)
            continue
        if lowered.startswith("tel:"):
            number = unquote(href[4:]).split(";", 1)[0].strip()
            if cn.phone(number, country)[0]:
                result.setdefault("phone", number)
            continue
        if lowered.startswith("viber://"):
            number = cn.viber(href, country)
            if number:
                result.setdefault("vb", number)
            continue
        if not lowered.startswith(("http://", "https://", "//")):
            continue
        try:
            absolute = urljoin(page_url, href)
            host = (urlsplit(absolute).hostname or "").lower()
        except ValueError:
            continue
        if host.startswith("www."):
            host = host[4:]
        if host in {"linkedin.com", "tiktok.com", "m.tiktok.com"}:
            key, value = cn.profile(absolute, country)
            if value:
                result.setdefault(key, value)
        elif host in {"t.me", "telegram.me", "telegram.dog"}:
            value = cn.telegram(absolute)
            if value:
                result.setdefault("tg", value)
        elif host in {"wa.me", "api.whatsapp.com", "whatsapp.com"}:
            value = cn.whatsapp(absolute, country)
            if value:
                result.setdefault("wa", value)
        elif host in {"vk.com", "m.vk.com", "vk.ru", "m.vk.ru"}:
            value = cn.vk(absolute)
            if value and "vk" not in result and "vkg" not in result:
                result["vkg" if value.startswith(("club", "public", "event")) else "vk"] = value
        elif host in {"instagram.com", "m.instagram.com", "instagr.am"}:
            value = cn.instagram(absolute)
            if value:
                result.setdefault("ig", value)
        elif host in {"facebook.com", "m.facebook.com", "fb.com"}:
            value = cn.facebook(absolute)
            if value:
                result.setdefault("fb", value)

    if "email" not in result:
        text = html.unescape(tree.text()[:50000] if tree.body else "")
        address = cn.email(text)
        if address:
            result["email"] = address
    return result


# HTTP-ответы, которые чаще всего означают защиту от ботов, а не сломанный сайт.
UNVERIFIABLE_STATUSES = {401, 403, 405, 406, 409, 425, 429, 451, 503}


async def analyze_site(session: aiohttp.ClientSession, url: str, country: str = "") -> dict:
    """Открывает сайт и проверяет его. Результат:
    status: ok | weak | broken | unknown (unknown = не удалось проверить честно)."""
    result = {
        "status": "unknown", "final_url": url, "reasons": [], "contacts": {}, "checks": {},
    }
    started = time.perf_counter()
    try:
        status, body, final_url, last_modified = await _fetch_public_page(session, url)
    except DNSFailure:
        result.update(status="broken", final_url="", reasons=["домен сайта не существует или не настроен"])
        return result
    except asyncio.TimeoutError:
        result["reasons"] = ["сайт не ответил вовремя — не удалось проверить"]
        return result
    except ValueError:
        result.update(status="broken", final_url="", reasons=["адрес сайта недоступен"])
        return result
    except aiohttp.ClientSSLError:
        result.update(status="broken", reasons=["ошибка сертификата HTTPS — браузер покажет предупреждение"])
        return result
    except aiohttp.ClientConnectorError:
        result.update(status="broken", reasons=["сайт не открывается (сервер не отвечает)"])
        return result
    except (aiohttp.ClientError, OSError):
        result["reasons"] = ["соединение с сайтом оборвалось — не удалось проверить"]
        return result

    elapsed = time.perf_counter() - started
    result["final_url"] = final_url
    if status in UNVERIFIABLE_STATUSES:
        result["reasons"] = [f"сайт ограничивает автоматическую проверку (HTTP {status})"]
        return result
    if status >= 400:
        result.update(status="broken", reasons=[f"сайт отдаёт ошибку {status}"])
        return result

    checks = analysis.inspect_page(body, final_url, elapsed, last_modified)
    page_contacts = extract_site_contacts(body, final_url, country)
    has_reach = page_contacts.get("phone") or any(
        page_contacts.get(key) for key in ("tg", "wa", "vk", "vkg", "ig")
    )
    if not has_reach or not checks.get("tg_bot"):
        contact_url = analysis.contact_page_url(checks["links"], final_url)
        if contact_url:
            try:
                c_status, c_body, c_final, _ = await _fetch_public_page(session, contact_url)
                if c_status < 400:
                    extra = extract_site_contacts(c_body, c_final, country)
                    for key, value in extra.items():
                        page_contacts.setdefault(key, value)
                    extra_checks = analysis.inspect_page(c_body, c_final, 0)
                    for key in ("tg", "tg_bot", "booking"):
                        if not checks[key] and extra_checks[key]:
                            checks[key] = extra_checks[key]
                    if not checks["form"] and extra_checks["form"]:
                        checks["form"] = True
                    checks["contact_page"] = c_final
            except (DNSFailure, ValueError, asyncio.TimeoutError, aiohttp.ClientError, OSError):
                pass
    problems = [
        problem for problem in checks["problems"]
        if not (problem == "на сайте не видно контактов" and (page_contacts or checks.get("contact_page")))
        and not (problem.startswith("нет онлайн-записи") and checks["booking"])
    ]
    checks.pop("links", None)
    checks["problems"] = problems
    if checks["tg_bot"]:
        page_contacts.setdefault("tg_bot", checks["tg_bot"])
    result.update(
        status="weak" if problems else "ok",
        reasons=problems,
        contacts=page_contacts,
        checks=checks,
    )
    return result


async def check_site(
    session: aiohttp.ClientSession, url: str, country: str = ""
) -> tuple[list[str], str, dict]:
    """Старый формат ответа (причины, итоговый адрес, контакты) — для совместимости."""
    found = await analyze_site(session, url, country)
    contacts = dict(found["contacts"])
    contacts.pop("tg_bot", None)
    reasons = found["reasons"] or ([] if found["status"] == "ok" else ["не удалось проверить"])
    return reasons, found["final_url"], contacts


def hot_score(site: str, reasons: list[str], phone: str, contacts: dict) -> int:
    lead = {"site": site, "reasons": reasons, "phone": phone, "contacts": contacts,
            "need": analysis.classify(site, reasons, False), "info": {}}
    return analysis.priority(lead)[0]


CLOSED_KEY_PREFIXES = ("disused:", "abandoned:", "was:", "demolished:", "removed:")


def _osm_is_closed(tags: dict) -> bool:
    if any(key.startswith(CLOSED_KEY_PREFIXES) for key in tags):
        return True
    if tags.get("shop") == "vacant" or tags.get("end_date"):
        return True
    hours = str(tags.get("opening_hours") or "").strip().lower()
    return hours in ("closed", "off")


def _osm_phone_raw(tags: dict) -> str:
    return (
        tags.get("phone")
        or tags.get("contact:phone")
        or tags.get("contact:mobile")
        or tags.get("mobile")
        or ""
    )


def osm_candidate(element: dict, country: str, city: str) -> dict | None:
    tags = element.get("tags") or {}
    name = (tags.get("name") or tags.get("name:en") or tags.get("name:ru") or tags.get("brand") or "").strip()
    if not name or _osm_is_closed(tags):
        return None
    lat = element.get("lat", (element.get("center") or {}).get("lat"))
    lon = element.get("lon", (element.get("center") or {}).get("lon"))
    found = extract_contacts(tags, country)
    address = found.pop("address", "")
    key = f"{element.get('type', 'node')}/{element.get('id', '')}"
    return {
        "key": key,
        "source": "osm",
        "source_url": f"https://www.openstreetmap.org/{key}",
        "name": name,
        # При расширении поиска показываем реальный населённый пункт из адреса.
        "city": tags.get("addr:city") or city or "",
        "phone_raw": _osm_phone_raw(tags),
        "url_raw": tags.get("website") or tags.get("contact:website") or tags.get("url") or "",
        "address": address,
        "map": cn.map_link(lat, lon, name, country),
        "lat": lat,
        "lon": lon,
        "tags": tags,
        "contacts": found,
        "country": country.upper(),
        "hours": str(tags.get("opening_hours") or "").strip()[:200],
    }


def _richness(candidate: dict) -> int:
    score = 0
    if candidate.get("phone_raw"):
        score += 10
    score += 4 * len(candidate.get("contacts") or {})
    if candidate.get("url_raw"):
        score += 3
    return score


async def _google_candidates(
    session: aiohttp.ClientSession,
    country: str,
    city: str,
    niche: int,
    custom: str,
    budget,
    bbox=None,
    want: int | None = None,
    seen_keys: set[str] | None = None,
) -> list[dict]:
    where = city or google_places.COUNTRY_NAMES.get(country.upper(), country.upper())
    found: list[dict] = []
    seen: set[str] = set(seen_keys or ())
    for query in google_places.queries_for(country, niche, custom):
        if want and len(found) >= want:
            break
        places = await google_places.text_search(
            session,
            GOOGLE_PLACES_API_KEY,
            f"{query} {where}".strip(),
            country,
            max_pages=GOOGLE_MAX_PAGES,
            on_request=budget,
            bbox=bbox,
            want=(want - len(found)) if want else None,
        )
        for place in places:
            candidate = google_places.to_candidate(place, country)
            if candidate and candidate["key"] not in seen:
                seen.add(candidate["key"])
                candidate["contacts"] = {}
                if not candidate["city"]:
                    candidate["city"] = city
                found.append(candidate)
    return found


async def _geoapify_candidates(session, country, city, niche, custom, bbox, limit, budget) -> list[dict]:
    if niche == niches.CUSTOM:
        return []  # Geoapify ищет по категориям, своя ниша идёт через OpenStreetMap.
    spec = niches.get(niche)
    if not spec.get("geoapify"):
        return []
    features = await geoapify.search(
        session, GEOAPIFY_API_KEY, spec["geoapify"], bbox, limit=limit, budget=budget
    )
    result = []
    for feature in features:
        candidate = geoapify.to_candidate(feature, country, city, spec.get("name_filter", ""))
        if not candidate:
            continue
        found = extract_contacts(candidate["tags"], country)
        found.pop("address", None)
        candidate["contacts"] = found
        result.append(candidate)
    return result


async def _dgis_candidates(session, country, city, niche, custom, bbox, budget, want=None) -> list[dict]:
    if not bbox or not dgis.covers(country):
        return []
    cis = country.upper() in google_places.CIS
    found: list[dict] = []
    seen: set[str] = set()
    for query in google_places.queries_for(country, niche, custom):
        if want and len(found) >= want:
            break
        items = await dgis.search(
            session, DGIS_API_KEY, query, bbox,
            max_pages=DGIS_MAX_PAGES, page_size=DGIS_PAGE_SIZE,
            want=(want - len(found)) if want else None,
            on_request=budget, locale="ru_RU" if cis else "en_AE",
        )
        for item in items:
            candidate = dgis.to_candidate(item, country, city)
            if candidate and candidate["key"] not in seen:
                seen.add(candidate["key"])
                if city:
                    candidate["city"] = city
                found.append(candidate)
    return found


def _source_title(source: str) -> str:
    return {"wikidata":"Wikidata", "overture":"Overture Maps", "vk":"ВКонтакте",
            "osm": "OpenStreetMap", "geoapify": "Geoapify (данные OpenStreetMap)",
            "google": "Google Maps", "dgis": "2ГИС"}.get(source, source)


SOURCE_BONUS = {"google": 4, "dgis": 4, "osm": 0, "geoapify": 0}


def _quality(candidate: dict) -> float:
    """Насколько полная карточка: телефон, рейтинг и отзывы, адрес, часы, сайт.
    Из одинаковых бизнесов в разных базах в выдачу идёт самый полный вариант."""
    score = float(_richness(candidate))
    if candidate.get("rating"):
        score += 4
    score += min(int(candidate.get("reviews") or 0), 300) / 30
    if candidate.get("address"):
        score += 4
    if candidate.get("hours"):
        score += 2
    score += SOURCE_BONUS.get(candidate.get("source", ""), 0)
    score += 6 * (len(candidate.get("also") or ()))
    return score


def _merge_into(winner: dict, other: dict) -> None:
    """Дополняет лучшую карточку данными той же организации из другой базы."""
    if other.get("phone_raw"):
        phones = [part for part in (winner.get("phone_raw") or "").split(";") if part]
        for part in str(other["phone_raw"]).split(";"):
            if part and part not in phones:
                phones.append(part)
        winner["phone_raw"] = ";".join(phones)
    for field in ("url_raw", "address", "hours", "map", "lat", "lon", "unclear_site", "own_domain", "site_signal", "bot_link", "excluded"):
        if not winner.get(field) and other.get(field):
            winner[field] = other[field]
    if other.get("rating") and (other.get("reviews") or 0) > (winner.get("reviews") or 0):
        winner["rating"], winner["reviews"] = other["rating"], other.get("reviews")
    contacts = dict(winner.get("contacts") or {})
    for key, value in (other.get("contacts") or {}).items():
        contacts.setdefault(key, value)
    winner["contacts"] = contacts
    also = winner.setdefault("also", [])
    if other.get("source") != winner.get("source") and all(item["source"] != other.get("source") for item in also):
        also.append({"source": other.get("source", ""),
                     "url": other.get("source_url") or other.get("map") or ""})


def _distance_m(a: dict, b: dict) -> float | None:
    try:
        lat1, lon1, lat2, lon2 = (float(a["lat"]), float(a["lon"]), float(b["lat"]), float(b["lon"]))
    except (KeyError, TypeError, ValueError):
        return None
    dy = (lat2 - lat1) * 111_320
    dx = (lon2 - lon1) * 111_320 * math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot(dx, dy)


def _same_place(group: list, candidate: dict, identity: dict) -> bool:
    """Та же организация в другой базе: совпадает по признакам или стоит в той же точке
    (до 300 м) с тем же телефоном или похожим названием."""
    if same_business(group[1], identity):
        return True
    distance = _distance_m(group[0], candidate)
    if distance is None or distance > 300:
        return False
    if identity.get("phone") and identity["phone"] == group[1].get("phone"):
        return True
    left, right = normalize_text(group[0].get("name")), normalize_text(candidate.get("name"))
    return bool(left and right and (left in right or right in left))


def _identity(candidate: dict, country: str, city: str = "") -> dict:
    """Признаки бизнеса для склейки и закрепления — те же, что потом проверит claim_leads:
    все телефоны карточки, сайт, соцсети, адрес и координаты."""
    found_phones = cn.phones(candidate.get("phone_raw"), country)
    found_contacts = dict(candidate.get("contacts") or {})
    if candidate.get("address"):
        found_contacts["address"] = candidate["address"]
    return {
        "osm_key": candidate["key"],
        "name": candidate["name"],
        "country": country,
        "city": candidate.get("city") or city,
        "phone": found_phones[0][0] if found_phones else "",
        "site_url": normalize_url(candidate.get("url_raw") or ""),
        "lat": candidate.get("lat"),
        "lon": candidate.get("lon"),
        "contacts": found_contacts,
        "info": {"phones_e164": [e164 for e164, _pretty in found_phones]},
    }


def _sources_info(candidate: dict) -> list[dict]:
    items = [{"t": _source_title(candidate["source"]),
              "u": candidate.get("source_url") or candidate.get("map") or ""}]
    for extra in candidate.get("also") or ():
        items.append({"t": _source_title(extra["source"]), "u": extra.get("url") or ""})
    return [item for item in items if item["u"]]


MODE_SITES = {
    "none": {"none"},
    "weak": {"weak", "broken"},
    "both": {"none"},
    "bot": {"ok", "weak", "none"},
}


def _prepare_links(item: dict, country: str) -> None:
    tags = item.get("tags") or {}
    fields = list(evidence.links(item))
    if evidence.custom_email((item.get("contacts") or {}).get("email"), item.get("emails"),
                             tags.get("contact:email"), tags.get("email")):
        item["own_domain"] = True
    contacts = cn.clean_contacts(item.get("contacts"), country)
    site = ""
    for raw in (tags.get("contact:telegram"), tags.get("telegram"), tags.get("telegram:bot")):
        name = cn.telegram(raw)
        if name and analysis.is_bot_name(name):
            item["bot_link"] = name
    for field in fields:
        for link in re.split(r"[;\n|]|,\s*(?=https?://)", str(field or "")):
            link = link.strip()
            if link.lower() in ("", "no", "none", "-"):
                continue
            key, value = cn.profile(link, country)
            if key and value:
                contacts.setdefault(key, value)
                if key == "tg" and analysis.is_bot_name(value):
                    item["bot_link"] = value
            elif not key:
                normalized = normalize_url(link)
                site = site or normalized
                if not normalized:
                    item["unclear_site"] = True
            else:
                item["unclear_site"] = True
    if contacts.get("tg") and analysis.is_bot_name(contacts["tg"]):
        item["bot_link"] = contacts["tg"]
    item.update(contacts=contacts, url_raw=site)


def _possible(item: dict, mode: str) -> bool:
    if item.get("unclear_site"):
        return False
    if mode == "bot":
        return not item.get("bot_link")
    if mode in ("none", "both"):
        return not (item.get("url_raw") or item.get("site_signal") or item.get("own_domain"))
    return mode != "weak" or bool(item.get("url_raw"))


async def _report(callback, *args) -> None:
    if callback is None:
        return
    try:
        await callback(*args)
    except Exception:
        log.exception("Search callback failed")


PROFILE_KEYS = ("tg", "ig", "vk", "vkg", "fb", "tt", "li")


def has_profile(contacts):
    return any(contacts.get(k) and not (k == "tg" and analysis.is_bot_name(contacts[k])) for k in PROFILE_KEYS)


def _profile_priority(row, country):
    profiles = row.get("contacts") or {}
    if not has_profile(profiles):
        return 2
    if profiles.get("tg") or (country in cn.CIS_MAPS and (profiles.get("vk") or profiles.get("vkg"))):
        return 0
    return 1


def empty_reason(stats, require_phone=False, require_social=False, require_profile=False):
    if stats.get("limited") and not require_social:
        return "Часть проверок не завершилась вовремя. Повторите поиск позже или укажите конкретный город."
    if not stats.get("pool"):
        return "В этой области нет карточек по запросу. Попробуйте другое название ниши или поиск по стране."
    if not stats.get("eligible"):
        if stats.get("single"):
            return "Нашлись карточки из одного источника. Отключите «Только два источника и больше»."
        if stats.get("taken"):
            return "Подходящие компании уже выданы или исключены. Проверьте раздел «Клиенты» и архив."
    if require_social:
        return "Открытых профилей подтвердить не удалось. Выберите «С профилем», чтобы проверить ссылки из каталогов вручную."
    if require_profile:
        return "Подходящих компаний с профилем не нашлось. Выберите «Все контакты», чтобы увидеть и компании с телефоном или почтой."
    if require_phone:
        return "Попробуйте снять фильтр «С телефоном», чтобы увидеть другие способы связи."
    if stats.get("mode") == "none":
        return "Карточки есть, но у них обнаружены признаки сайта или нет контакта. Попробуйте другую нишу."
    return "По этому фильтру новых компаний с контактами нет. Попробуйте другую нишу или другой город."


async def run_search(
    country: str,
    city: str,
    niche: int,
    custom: str,
    mode: str,
    count: int,
    progress=None,
    exclude_keys: set[str] | None = None,
    exclude_leads: list[dict] | None = None,
    google_budget=None,
    *,
    dgis_budget=None,
    exclude_tokens: set[str] | None = None,
    geo_budget=None,
    on_source_error=None,
    on_analyzed=None,
    analyze: bool | None = None,  # совместимость со старым вызовом, фильтр всегда действует
    require_phone: bool = False,
    require_social: bool = False,
    require_profile: bool = False,
    require_match: bool = False,
    check_domains: bool = True,
    diagnostics: dict | None = None,
    sample_sites: bool = False,
) -> list[dict]:
    """Проверяем тип предложения после объединения всех сведений о компании.

    Для старых версий клиента, отправляющих all, применяем строгий режим.
    Фильтры bot, weak и both сами запрашивают анализ страниц с известным URL.
    """
    country = country.upper()
    if mode == "both" or mode not in MODE_SITES:
        mode = "none"
    stats = diagnostics if diagnostics is not None else {}
    stats.update(mode=mode, taken=0, single=0, unverified=0, website=0, signal=0, no_contact=0,
                 no_phone=0, no_profile=0, has_bot=0, no_site=0, healthy=0, unknown=0,
                 sampled=0, weak=0, broken=0)
    require_profile = require_profile or require_social
    allowed_sites = MODE_SITES[mode]
    taken = set() if callable(exclude_tokens) else set(exclude_tokens or ())
    checked = 0
    connector = aiohttp.TCPConnector(limit=12, resolver=PublicResolver())
    timeout = aiohttp.ClientTimeout(total=150)
    async with aiohttp.ClientSession(connector=connector, timeout=timeout) as session:
        city = city.strip()
        candidates: list[dict] = []
        failures: list[str] = []

        need_more = count * 3
        # Без города обходим несколько городов и набираем запас побольше.
        target = need_more if city else need_more * 2
        known_keys: dict[str, dict] = {}

        def add(items: list[dict]) -> None:
            for item in items:
                _prepare_links(item, country)
                if exclude_keys and item["key"] in exclude_keys:
                    item["excluded"] = True
                if item["key"] in known_keys:
                    _merge_into(known_keys[item["key"]], item)
                else:
                    known_keys[item["key"]] = item
                    candidates.append(item)

        def useful_count() -> int:
            return sum(
                1 for item in candidates
                if _possible(item, mode) and not (exclude_keys and item["key"] in exclude_keys)
                and (not require_phone or item.get("phone_raw"))
                and (not require_profile or has_profile(item.get("contacts") or {}))
                and (item.get("phone_raw") or item.get("contacts"))
            )

        async def optional_source(name, request):
            try:
                add(await request)
            except (asyncio.TimeoutError, aiohttp.ClientError, OSError, ValueError, KeyError,
                    TypeError, AttributeError, IndexError, places.sqlite3.Error, ImportError, asyncio.IncompleteReadError) as exc:
                failures.append(name)
                # Не логируем URL, тело, ключи или строки базы данных.
                await _report(on_source_error, name, "Источник недоступен: " + type(exc).__name__)

        # Country search checks the first centres as well, even with no paid providers.
        extra_cities = 0

        async def collect_area(area_city: str, bbox, *, widened=False) -> None:
            """Собирает организации одного города (или всей страны, если bbox=None) сразу
            из всех подключённых баз: Google Places и 2ГИС (если есть ключи) и OpenStreetMap.
            Одинаковые бизнесы потом склеиваются, и в выдачу идёт самая полная карточка."""

            async def from_google() -> None:
                if not (GOOGLE_PLACES_API_KEY and useful_count() < target):
                    return
                try:
                    add(
                        await _google_candidates(
                            session, country, area_city, niche, custom, google_budget,
                            bbox=bbox, want=max(10, target - useful_count()),
                            seen_keys=set(known_keys),
                        )
                    )
                except google_places.GoogleError as exc:
                    failures.append("google")
                    log.warning("Google Places: %s", exc)
                    await _report(on_source_error, "google", str(exc))

            async def from_dgis() -> None:
                if not (DGIS_API_KEY and useful_count() < target):
                    return
                try:
                    add(
                        await _dgis_candidates(
                            session, country, area_city, niche, custom, bbox, dgis_budget,
                            want=max(10, target - useful_count()),
                        )
                    )
                except dgis.DgisError as exc:
                    failures.append("dgis")
                    log.warning("2ГИС: %s", exc)
                    await _report(on_source_error, "dgis", str(exc))

            async def from_osm() -> None:
                result_limit = min(1500, max(500, count * 10 + 100))
                try:
                    query = build_query(
                        bbox, niche, custom, country=country, result_limit=result_limit,
                        require_phone=False,
                        compact=bool(bbox and bbox[2] - bbox[0] > .16 and not widened),
                    )
                    try:
                        elements = await asyncio.wait_for(overpass(session, query), timeout=24)
                    except (GeoError, asyncio.TimeoutError):
                        if not bbox:
                            raise
                        # Retry with a smaller, tag-first query when a large city times out.
                        south, west, north, east = bbox
                        dx, dy = (east - west) * .22, (north - south) * .22
                        inner = (south + dy, west + dx, north - dy, east - dx)
                        retry = build_query(inner, niche, custom, country=country,
                                            result_limit=result_limit, compact=True)
                        elements = await asyncio.wait_for(overpass(session, retry), timeout=16)
                    osm = []
                    for element in elements:
                        try:
                            candidate = osm_candidate(element, country, area_city)
                            if candidate:
                                osm.append(candidate)
                        except (TypeError, ValueError, AttributeError, KeyError, IndexError):
                            continue
                    osm.sort(key=lambda item: (-_richness(item), -len(item["tags"])))
                    add(osm)
                except asyncio.TimeoutError:
                    failures.append("osm")
                    await _report(on_source_error, "osm", "OpenStreetMap не успел ответить.")
                except GeoError as exc:
                    if niche == niches.CUSTOM and "буквы или цифры" in str(exc):
                        raise
                    failures.append("osm")
                    log.warning("Overpass (%s): %s", area_city or country, exc)
                    await _report(on_source_error, "osm", f"{area_city or country}: {exc}")

            nonlocal extra_cities
            check_maps = bool(bbox and (city or (not widened and extra_cities < 3)))
            if check_maps:
                extra_cities += 1
            osm_task = asyncio.create_task(from_osm())
            try:
                extra = []
                if config.OVERTURE_DB.is_file() and bbox:
                    extra.append(optional_source("overture", asyncio.to_thread(
                        places.local_search, config.OVERTURE_DB, country, area_city, bbox, niche, custom)))
                elif config.OVERTURE_CLOUD and check_maps:
                    extra.append(optional_source("overture", asyncio.wait_for(
                        open_places.search(session, country, area_city, bbox, niche, custom), timeout=36)))
                if config.WIKIDATA_ENABLED and check_maps and not widened:
                    extra.append(optional_source("wikidata", places.wiki_search(
                        session, country, area_city, bbox, niche, custom)))
                if GOOGLE_PLACES_API_KEY or DGIS_API_KEY or extra:
                    await asyncio.gather(from_google(), from_dgis(), *extra)
                    if mode != "none" and not osm_task.done() and useful_count() >= count:
                        # Google/2ГИС хватило — OpenStreetMap не ждём дольше нескольких секунд.
                        await asyncio.wait({osm_task}, timeout=OSM_GRACE)
                        if not osm_task.done():
                            osm_task.cancel()
                if not osm_task.done():
                    await asyncio.wait({osm_task}, timeout=18 if candidates and mode != "none" else 36)
                    if not osm_task.done():
                        failures.append("osm")
                        await _report(on_source_error,"osm","OpenStreetMap не успел ответить.")
                        osm_task.cancel()
                (osm_result,) = await asyncio.gather(osm_task, return_exceptions=True)
            finally:
                if not osm_task.done():
                    osm_task.cancel()
            if isinstance(osm_result, (ValueError, KeyError, TypeError, AttributeError, IndexError, aiohttp.ClientError, OSError)):
                failures.append("osm")
                await _report(on_source_error, "osm", "Ошибка ответа: " + type(osm_result).__name__)
            elif isinstance(osm_result, Exception):
                raise osm_result
            if GEOAPIFY_API_KEY and bbox and useful_count() < target:
                try:
                    add(
                        await _geoapify_candidates(
                            session, country, area_city, niche, custom, bbox,
                            min(500, max(200, count * 8)), geo_budget,
                        )
                    )
                except geoapify.SourceError as exc:
                    failures.append("geoapify")
                    log.warning("Geoapify: %s", exc)
                    await _report(on_source_error, "geoapify", str(exc))

        async def area_bbox(area_city: str):
            """Координаты известных городов лежат в cities.json — без геокодера и ожидания.
            Неизвестное название (старые клиенты, свой ввод) ищем через Nominatim."""
            box = countries.city_bbox(country, area_city, scale=1.25)
            if box:
                return box, True
            return await geocode(session, area_city, country), False

        async def collect_with_widen(area_city: str) -> None:
            box, from_point = await area_bbox(area_city)
            before = useful_count()
            await collect_area(area_city, box)
            available = useful_count() - before
            if city and from_point and available >= count and callable(exclude_tokens):
                # The shared exclusion list can exhaust the centre even for a first search.
                pool = [claim_tokens(_identity(r, country, city)) for r in candidates
                        if _possible(r, mode) and not r.get("excluded")
                        and (not require_profile or has_profile(r.get("contacts") or {}))
                        and (not require_phone or r.get("phone_raw"))]
                used = await exclude_tokens(set().union(*pool)) if pool else set()
                available = sum(bool(t) and not (t & used) for t in pool)
            if from_point and available < count and (city or not before):
                # мало бизнесов в центре — один раз расширяем район (пригороды, агломерация)
                wide = countries.city_bbox(country, area_city, scale=2.2)
                if wide:
                    stats["widened"] = True
                    await collect_area(area_city, wide, widened=True)

        if city:
            if useful_count() < need_more:
                await collect_with_widen(city)  # город не найден → понятная ошибка
        else:
            # Без города: обходим крупные города страны парами (параллельно), пока не наберём запас.
            order = countries.search_order(country)
            visited = 0
            index = 0
            while index < len(order):
                if useful_count() >= need_more * 2 or visited >= countries.MAX_CITIES_PER_SEARCH:
                    break
                batch = order[index:index + 2]
                index += len(batch)
                results = await asyncio.gather(
                    *(collect_with_widen(area_city) for area_city in batch),
                    return_exceptions=True,
                )
                for area_city, result in zip(batch, results):
                    if isinstance(result, GeoError):
                        failures.append("geocoder")
                        await _report(on_source_error, "geocoder", f"{area_city}: {result}")
                    elif isinstance(result, BaseException):
                        raise result
                    else:
                        visited += 1
            if not order:
                await collect_area("", None)

        stats["pool"] = len(candidates)
        stats["failures"] = sorted(set(failures))
        if not candidates and failures:
            raise GeoError(
                "Источники данных сейчас недоступны. Попробуйте через несколько минут."
            )

        if config.VK_SERVICE_TOKEN:
            try:
                await places.enrich_vk(session, candidates)
            except (asyncio.TimeoutError, aiohttp.ClientError, OSError, ValueError,
                    TypeError, KeyError, AttributeError, IndexError) as exc:
                await _report(on_source_error, "vk", "Источник недоступен: " + type(exc).__name__)
            for item in candidates:
                _prepare_links(item, country)

        prepared = []
        for candidate in candidates:
            site_url = normalize_url(candidate["url_raw"])
            e164, pretty = cn.phone(candidate["phone_raw"], country)
            found_contacts = dict(candidate.get("contacts") or {})
            if not (e164 or site_url or candidate.get("own_domain") or candidate.get("unclear_site") or cn.has_reachable_contact("", found_contacts)):
                stats["no_contact"] += 1
                continue
            identity = _identity(candidate, country, city)
            prepared.append((candidate, identity, pretty, claim_tokens(identity)))

        # Бизнесы, которые уже выданы кому-то или в чёрном списке, сразу отбрасываем.
        if callable(exclude_tokens):
            all_tokens = set().union(*(item[3] for item in prepared)) if prepared else set()
            taken = await exclude_tokens(all_tokens)

        # Один и тот же бизнес часто есть сразу в нескольких базах. Склеиваем такие карточки
        # (общий телефон, сайт, название с адресом или координатами) и оставляем самую полную,
        # дополнив её телефонами, рейтингом и адресом из остальных баз.
        own_index = LeadIdentityIndex(exclude_leads or [])
        prepared.sort(key=lambda item: -_quality(item[0]))
        if mode == "none":
            evidence.mark_conflicts(prepared)
        nearby = evidence.Nearby()
        groups: list[list] = []
        token_group: dict[str, list] = {}
        for candidate, identity, pretty, tokens in prepared:
            # Даже занятые карточки несут информацию о сайте и боте.
            # Сначала объединяем данные, потом проверяем права на всю группу.
            local, cell = nearby.locate(candidate, _distance_m)
            group = local or next((token_group[token] for token in sorted(tokens) if token in token_group), None)
            if group is None:
                group = [candidate, identity, pretty, set(tokens)]
                groups.append(group)
                if cell:
                    nearby.buckets[cell].append(group)
            elif local is not None or _same_place(group, candidate, identity):
                _merge_into(group[0], candidate)
                group[3] |= tokens
            else:
                # Общий телефон или сайт у разных точек (филиалы сети): такой бизнес всё равно
                # закрепляется за одним участником, поэтому берём только лучшую карточку.
                if candidate.get("url_raw") or candidate.get("unclear_site"):
                    group[0]["unclear_site"] = True
                if candidate.get("bot_link"):
                    group[0]["bot_link"] = candidate["bot_link"]
                group[3] |= tokens
            for token in tokens:
                token_group.setdefault(token, group)

        groups.sort(key=lambda group: -_quality(group[0]))
        unique_candidates = []
        candidate_limit = count * 6 + 40
        # Отсев до лимита, иначе первые карточки с сайтами вытесняют подходящие.
        eligible = []
        alternatives = {}
        stats["duplicates"] = len(prepared) - len(groups)
        for g in groups:
            row = g[0]
            if not _possible(row, mode):
                if mode == "none" and row.get("url_raw"):
                    stats["website"] += 1
                    address = normalize_url(row["url_raw"])
                    if (sample_sites and address and not row.get("unclear_site")
                            and not row.get("excluded") and not (taken and g[3] & taken)
                            and not own_index.find_duplicate(_identity(row, country, city))):
                        alternatives.setdefault(urlsplit(address).hostname, address)
                elif mode == "bot" and row.get("bot_link"):
                    stats["has_bot"] += 1
                elif mode == "weak" and not row.get("unclear_site"):
                    stats["no_site"] += 1
                else:
                    stats["signal"] += 1
                continue
            if row.get("excluded") or (taken and g[3] & taken) or own_index.find_duplicate(_identity(row, country, city)):
                stats["taken"] += 1
                continue
            if mode == "none":
                if require_match and evidence.source_count(row) < 2:
                    stats["single"] += 1
                    continue
                if require_phone and not cn.phones(row.get("phone_raw"), country):
                    stats["no_phone"] += 1
                    continue
                if require_profile and not has_profile(row.get("contacts") or {}):
                    stats["no_profile"] += 1
                    continue
            eligible.append(g)
        if mode == "none":
            eligible.sort(key=lambda g: (
                evidence.source_count(g[0]) < 2, _profile_priority(g[0], country)
            ))
        stats["eligible"] = len(eligible)
        for candidate, _identity_old, pretty, _tokens in eligible[:candidate_limit]:
            # После склейки признаки пересчитываем: добавились телефоны, адрес и контакты.
            merged_phones = cn.phones(candidate["phone_raw"], country)
            if merged_phones:
                pretty = merged_phones[0][1]
            unique_candidates.append((candidate, _identity(candidate, country, city), pretty))

        semaphore = asyncio.Semaphore(8)
        lookups = asyncio.Semaphore(5)
        telegram = analysis.TelegramChecker(session)
        social = analysis.SocialChecker(session)
        results = []
        result_lock = asyncio.Lock()
        result_index = LeadIdentityIndex(exclude_leads or [])
        issued_tokens: set[str] = set()

        def claimable(lead: dict) -> bool:
            """Тот же контроль, что в claim_leads: лид не должен делить телефон, сайт или
            соцсеть с уже выбранными или чужими лидами — иначе он потеряется при сохранении."""
            tokens = claim_tokens(lead)
            if not tokens or tokens & issued_tokens or (taken and tokens & taken):
                return False
            issued_tokens.update(tokens)
            return True

        niche_title = niches.title(niche, custom)

        async def handle(candidate, identity, pretty):
            url = identity["site_url"]
            lead_contacts = dict(identity["contacts"])
            phone_e164, phone_pretty = identity["phone"], pretty

            domain_checked = False
            if mode == "none" and check_domains:
                async with lookups:
                    risk = await evidence.domain_risk(candidate["name"], country)
                if risk or (risk is None and require_match):
                    stats["signal" if risk else "unknown"] += 1
                    return
                domain_checked = risk is False
            async with semaphore:
                if not url:
                    site_info = {"status": "none", "final_url": "", "reasons": ["сайт не указан в найденных источниках"],
                                 "contacts": {}, "checks": {}}
                else:
                    site_info = await analyze_site(session, url, country)
            site = site_info["status"]
            if site == "unknown":
                stats["unknown"] += 1
                return
            if mode == "weak" and site == "ok":
                stats["healthy"] += 1
                return
            if mode == "bot" and site == "broken":
                stats["unknown"] += 1
                return
            page_contacts = dict(site_info["contacts"])
            if not phone_e164 and page_contacts.get("phone"):
                phone_e164, phone_pretty = cn.phone(page_contacts["phone"], country)
            page_contacts.pop("phone", None)
            tg_bot = page_contacts.pop("tg_bot", "") or candidate.get("bot_link", "")
            states = {}
            if analysis.is_bot_name(page_contacts.get("tg") or ""):
                tg_bot = tg_bot or page_contacts.pop("tg")
            for key, value in page_contacts.items():
                if key in ("vk", "vkg") and (lead_contacts.get("vk") or lead_contacts.get("vkg")):
                    continue
                lead_contacts.setdefault(key, value)
            if lead_contacts.get("tg") and analysis.is_bot_name(lead_contacts["tg"]):
                tg_bot = tg_bot or lead_contacts["tg"]
            if mode == "bot" and tg_bot:
                stats["has_bot"] += 1
                return
            if require_phone and not phone_e164:
                stats["no_phone"] += 1
                return

            async def check_link(key, value):
                if key == "tg":
                    return await telegram.exists(value)
                return await social.exists("vk" if key == "vkg" else key, value)

            keys = [k for k in PROFILE_KEYS if lead_contacts.get(k)]
            checks_done = await asyncio.gather(*(check_link(k, lead_contacts[k]) for k in keys))
            if mode == "none" and lead_contacts.get("tg", "").lstrip("@").lower() in telegram.has_site:
                stats["signal"] += 1
                return
            if mode == "none" and any(
                ("vk" if k == "vkg" else k, lead_contacts[k].lstrip("@").lower()) in social.has_site for k in keys
            ):
                stats["signal"] += 1
                return
            for key, exists in zip(keys, checks_done):
                if exists is False:
                    lead_contacts.pop(key)
                else:
                    states[key] = "open" if exists else "unknown"
            if tg_bot:
                if tg_bot != lead_contacts.get("tg") and await telegram.exists(tg_bot) is False:
                    tg_bot = ""
                if tg_bot == lead_contacts.get("tg"):
                    lead_contacts.pop("tg")  # бот не является контактом владельца
            if candidate.get("address"):
                lead_contacts["address"] = candidate["address"]
            if candidate.get("map") or candidate.get("source_url"):
                lead_contacts["map"] = candidate.get("map") or candidate["source_url"]

            identity.update(
                {"phone": phone_e164, "site_url": site_info["final_url"] or url, "contacts": lead_contacts}
            )
            checks = site_info.get("checks") or {}
            info = {
                "niche": niche_title,
                "niche_id": niche,
                "listing_count": evidence.source_count(candidate),
                "domain_checked": domain_checked,
                "manual_check": mode == "none" and (not domain_checked or evidence.source_count(candidate) < 2),
                "mode": mode,
                "link_states": states,
                "phones": [v for _, v in cn.phones(candidate["phone_raw"], country)],
                "phones_e164": identity["info"]["phones_e164"],
                "address": candidate.get("address") or "",
                "hours": candidate.get("hours") or "",
                "rating": candidate.get("rating"),
                "reviews": candidate.get("reviews"),
                "tg_bot": tg_bot,
                "booking": checks.get("booking", ""),
                "form": checks.get("form"),
                "https": checks.get("https"),
                "mobile": checks.get("mobile"),
                "speed": checks.get("speed"),
                "actual": checks.get("actual"),
                "year": checks.get("year"),
                "reservation": checks.get("reservation"),
                "unknown": sum(v == "unknown" for v in states.values()),
                "lat": candidate.get("lat"),
                "lon": candidate.get("lon"),
                "sources": _sources_info(candidate),
            }
            need = "bot" if mode == "bot" else analysis.classify(site, site_info["reasons"], bool(tg_bot))
            reachable = cn.has_reachable_contact(phone_e164, lead_contacts)
            if require_profile and not has_profile(lead_contacts):
                stats["no_profile"] += 1
                return
            if require_social and not any(states.get(k) == "open" and lead_contacts.get(k) for k in PROFILE_KEYS):
                stats["unverified"] += 1
                return
            lead = {
                "osm_key": candidate["key"],
                "name": candidate["name"],
                "country": country,
                "city": candidate["city"] or city or "Не указан",
                "phone": phone_pretty,
                "phone_e164": phone_e164,
                "site": site,
                "site_url": site_info["final_url"] if site in ("weak", "ok", "broken") else "",
                "reasons": site_info["reasons"],
                "contacts": lead_contacts,
                "need": need,
                "info": info,
                "source": candidate["source"],
                "lat": candidate.get("lat"),
                "lon": candidate.get("lon"),
            }
            if site in ("weak", "ok") and site_info["final_url"]:
                lead_contacts["site"] = site_info["final_url"]
            lead["hot"], lead["explain"] = analysis.priority(lead)
            if mode == "bot":
                lead["explain"] = "В проверенных источниках нет ссылки на Telegram-бота."
            elif site == "none":
                lead["explain"] = "В найденных карточках не указан собственный сайт."

            async with result_lock:
                if reachable:
                    await _report(on_analyzed, lead)
                duplicate = result_index.find_duplicate(identity)
                if duplicate is None:
                    result_index.add(identity)
                keep = site in allowed_sites and bool(need)
                if not reachable:
                    stats["no_contact"] += 1
                elif keep:
                    if duplicate is None and claimable(lead):
                        results.append(lead)
                    else:
                        stats["taken"] += 1

        async def track(candidate, identity, pretty):
            nonlocal checked
            try:
                await handle(candidate, identity, pretty)
            except (asyncio.TimeoutError, aiohttp.ClientError, OSError, UnicodeError):
                stats["incomplete"] = stats.get("incomplete", 0) + 1
            async with result_lock:
                checked += 1
                if progress:
                    await progress(min(count, len(results)), checked)

        # Fill from corroborated records first. A fast single-source result must
        # never take the last place while a better match is still being checked.
        stages = [unique_candidates]
        if mode == "none" and not require_match:
            stages = [[r for r in unique_candidates if evidence.source_count(r[0]) >= 2],
                      [r for r in unique_candidates if evidence.source_count(r[0]) < 2]]
        # Do not let fast phone-only rows consume the entire batch while profiles load.
        if mode == "none" and not require_profile:
            stages = [subset for group in stages for subset in (
                [r for r in group if has_profile(r[1]["contacts"])],
                [r for r in group if not has_profile(r[1]["contacts"])]
            ) if subset]
        # Small batches let a slower verified profile compete with a quick
        # inconclusive response. Never enqueue hundreds of profile requests.
        deadline = time.monotonic() + (82 if mode == "none" else 140)
        for stage in stages:
            if len(results) >= count:
                break
            pos = 0
            while pos < len(stage) and len(results) < count:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    stats["limited"] = True
                    break
                batch = stage[pos:pos + min(20, max(6, count - len(results) + 3))]
                pos += len(batch)
                tasks = [asyncio.create_task(track(*candidate)) for candidate in batch]
                try:
                    done, pending = await asyncio.wait(tasks, timeout=remaining)
                    for task in done:
                        task.result()
                    if pending:
                        stats["limited"] = True
                finally:
                    for task in tasks:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)

        stats["checked"] = checked
        if len(results) < count and alternatives and not stats.get("limited"):
            # Only inspect a small sample of public pages. No contacts or URLs
            # from excluded records leave the worker or count toward usage.
            async def assess(address):
                try:
                    page = await asyncio.wait_for(analyze_site(session, address, country), 4.5)
                    return page["status"]
                except (TimeoutError, aiohttp.ClientError, OSError, ValueError, KeyError, TypeError):
                    return "unknown"
                except Exception as exc:
                    # Optional diagnosis must never cancel an otherwise valid search.
                    log.warning("Site sample skipped: %s", type(exc).__name__)
                    return "unknown"

            states = await asyncio.gather(*(assess(url) for url in list(alternatives.values())[:3]))
            stats["sampled"] = len(states)
            stats["weak"] = states.count("weak")
            stats["broken"] = states.count("broken")
            stats["sample_unknown"] = states.count("unknown")
        if len(eligible) > candidate_limit and len(results) < count:
            stats["truncated"] = True
        output = sorted(results, key=lambda item: (
            item["info"]["manual_check"], -item["info"]["listing_count"],
            "open" not in item["info"]["link_states"].values(),
            not has_profile(item["contacts"]), -item["hot"]
        ))[:count]
    return output
