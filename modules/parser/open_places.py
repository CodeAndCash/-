"""Ограниченное чтение Overture Places. Скачиваем только части таблицы для выбранного города."""
from __future__ import annotations

import asyncio
import io
import json
import struct
import time
from collections import OrderedDict
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp

from . import config, places

INDEX = json.loads(Path(__file__).with_name("places-index.json").read_text("utf-8"))
COLUMNS = ["id", "bbox", "names.primary", "addresses", "basic_category", "taxonomy", "socials",
           "websites", "phones", "emails", "operating_status", "confidence"]
HOST = "overturemaps-us-west-2.s3.us-west-2.amazonaws.com"
# Не записываем контакты на том. Кэшируем сжатые блоки ненадолго в памяти.
_CACHE: OrderedDict[tuple, tuple] = OrderedDict()
_CACHE_SIZE = 24 * 1024 * 1024
_LIMIT = 14 * 1024 * 1024
_guard = asyncio.Lock()


class Block(io.RawIOBase):
    """PyArrow видит исходные смещения, хотя в памяти лишь одна группа строк."""
    def __init__(self, base: int, data: bytes, size: int):
        self.base, self.data, self.size, self.pos = base, data, size, 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        return self.pos

    def read(self, n=-1):
        start = self.pos - self.base
        if n < 0 or start < 0 or start+n > len(self.data):
            raise ValueError("Недостаточно данных в блоке Overture")
        self.pos += n
        return self.data[start:start+n]


class Source:
    def __init__(self, session):
        self.session = session
        self.remaining = _LIMIT

    async def block(self, region, start, end):
        url, size = region["url"], region["length"]
        target = urlsplit(url)
        if target.scheme != "https" or target.hostname != HOST or not (0 <= start < end <= size):
            raise ValueError("Некорректный диапазон")
        key = url, start, end
        now = time.monotonic()
        if key in _CACHE:
            ts, data = _CACHE.pop(key)
            if ts > now:
                _CACHE[key] = (ts, data)
                return data
        n = end-start
        if n > self.remaining:
            raise ValueError("Исчерпан лимит загрузки Overture")
        self.remaining -= n
        headers = {"Range": f"bytes={start}-{end-1}", "User-Agent": config.USER_AGENT, "Accept-Encoding": "identity"}
        async with self.session.get(url, headers=headers, allow_redirects=False,
                                    timeout=aiohttp.ClientTimeout(total=16)) as r:
            if r.status != 206 or r.headers.get("Content-Range") != f"bytes {start}-{end-1}/{size}":
                raise ValueError("Источник не подтвердил частичную загрузку")
            data = await r.content.readexactly(n)
        while _CACHE and sum(len(entry[1]) for entry in _CACHE.values()) + n > _CACHE_SIZE:
            _CACHE.popitem(last=False)
        _CACHE[key] = (now + 1800, data)
        return data


def overlaps(region, bounds):
    x, y, X, Y = region["box"]
    s, w, n, e = bounds
    return x <= e and X >= w and y <= n and Y >= s


def groups_for(footer, box):
    import pyarrow.parquet as pq
    meta = pq.read_metadata(io.BytesIO(b"PAR1" + footer))
    fields = {meta.schema.column(k).path: k for k in range(meta.num_columns)}
    wanted = []
    s, w, n, e = box
    for i in range(meta.num_row_groups):
        g = meta.row_group(i)
        def stat(key):
            return g.column(fields["bbox." + key]).statistics
        x, y, X, Y = stat("xmin").min, stat("ymin").min, stat("xmax").max, stat("ymax").max
        if x > e or X < w or y > n or Y < s:
            continue
        first, last = g.column(0), g.column(g.num_columns-1)
        start = first.dictionary_page_offset or first.data_page_offset
        end = (last.dictionary_page_offset or last.data_page_offset) + last.total_compressed_size
        distance = (x+X-w-e)**2 + (y+Y-n-s)**2
        if g.num_rows <= 50000 and g.total_byte_size < 32*1024*1024:
            wanted.append((distance, i, start, end))
    return meta, sorted(wanted)


def decode(block, meta, index, box, country, city, niche, custom):
    import pyarrow.parquet as pq
    s, w, n, e = box
    f = pq.ParquetFile(block, metadata=meta, pre_buffer=False)
    result = []
    import pyarrow.compute as pc
    for batch in f.iter_batches(row_groups=[index], columns=COLUMNS, use_threads=False, batch_size=1024):
        # Exclude distant records before converting addresses and links into Python objects.
        bounds = batch.column("bbox")
        x, y = bounds.field("xmin"), bounds.field("ymin")
        inside = pc.and_(pc.and_(pc.greater_equal(x, w), pc.less_equal(x, e)),
                         pc.and_(pc.greater_equal(y, s), pc.less_equal(y, n)))
        if not pc.any(inside).as_py():
            continue
        for row in batch.filter(inside).to_pylist():
            xy = row.get("bbox") or {}
            x, y = xy.get("xmin"), xy.get("ymin")
            if x is None or y is None or not (w <= x <= e and s <= y <= n):
                continue
            if row.get("operating_status") in ("permanently_closed", "temporarily_closed", "closed"):
                continue
            if row.get("confidence") is not None and row["confidence"] < 0.55:
                continue
            address = (row.get("addresses") or [{}])[0] or {}
            if (address.get("country") or "").upper() != country.upper():
                continue
            name = (row.get("names") or {}).get("primary") or ""
            tax = row.get("taxonomy") or {}
            category = " ".join([row.get("basic_category") or "", tax.get("primary") or "",
                                 *(tax.get("alternates") or [])])
            if not name or not places.matches(name, category, niche, custom):
                continue
            result.append(places.candidate("overture", row["id"], name, address.get("locality") or city,
                          country, y, x, phones=row.get("phones") or [], websites=row.get("websites") or [],
                          socials=row.get("socials") or [], email=(row.get("emails") or [""])[0],
                          address=address.get("freeform") or ""))
            result[-1]["emails"] = row.get("emails") or []
            if len(result) >= 800:
                return result
    return result


async def search(session, country, city, box, niche, custom):
    result = []
    try:
        # Keep complete groups already decoded if the next region is slow.
        async with asyncio.timeout(32):
            await _collect(session, country, city, box, niche, custom, result)
    except (TimeoutError, aiohttp.ClientError, OSError, asyncio.IncompleteReadError, ValueError):
        if not result:
            raise
    return result


async def _collect(session, country, city, box, niche, custom, result):
    # Один декодер на процесс, остальным поискам по-прежнему доступны другие карты.
    source = Source(session)
    # Network I/O is independent for different cities. Serialize only the decoder.
    regions = [r for r in INDEX["regions"] if overlaps(r, box)]
    errors = []
    groups_left = 4
    for region in regions[:3]:
        try:
            if groups_left == 0:
                break
            size = region["length"]
            tail = await source.block(region, size-8, size)
            length, magic = struct.unpack("<I4s", tail)
            if magic != b"PAR1" or not 1 <= length <= 7_000_000:
                raise ValueError("Неподдерживаемый каталог Overture")
            if length > source.remaining and result:
                break
            footer = await source.block(region, size-8-length, size-8)
            meta, groups = await asyncio.to_thread(groups_for, footer + tail, box)
            for _, index, start, end in groups[:groups_left]:
                cached = _CACHE.get((region["url"], start, end))
                if end-start > source.remaining and not (cached and cached[0] > time.monotonic()):
                    errors.append(ValueError("Исчерпан лимит загрузки Overture"))
                    continue
                try:
                    data = await source.block(region, start, end)
                    async with _guard:
                        part = await asyncio.to_thread(decode, Block(start, data, size), meta, index, box,
                                                       country, city, niche, custom)
                except (aiohttp.ClientError, OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, ValueError) as exc:
                    errors.append(exc)
                    continue
                result.extend(part)
                groups_left -= 1
            del meta
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, ValueError) as exc:
            errors.append(exc)
    if errors and not result and groups_left == 4:
        raise errors[-1]
    return result
