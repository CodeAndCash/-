"""Rebuild the Overture Places range manifest for an explicit STAC release."""
import argparse
import concurrent.futures
import json
import re
from pathlib import Path
from urllib.parse import urljoin
from urllib.request import urlopen


def fetch(url):
    if not url.startswith("https://stac.overturemaps.org/"):
        raise ValueError("Unexpected STAC host")
    with urlopen(url, timeout=20) as response:
        return json.load(response)


def region(url):
    record = fetch(url)
    asset = record["assets"]["aws"]
    box = record["bbox"]
    length = asset["file:size"]
    href = asset["href"]
    if not href.startswith("https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/"):
        raise ValueError("Unexpected Places asset host")
    if len(box) != 4 or box[0] > box[2] or box[1] > box[3] or not isinstance(length, int) or length <= 8:
        raise ValueError("Invalid STAC metadata")
    return {"box": box, "url": href, "length": length}


def update(release):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", release):
        raise ValueError("Expected YYYY-MM-DD.N")
    source = f"https://stac.overturemaps.org/{release}/places/place/collection.json"
    urls = [urljoin(source, link["href"]) for link in fetch(source)["links"] if link["rel"] == "item"]
    if not urls:
        raise ValueError("No regions found")
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        regions = list(pool.map(region, urls))
    if any(f"/release/{release}/" not in item["url"] for item in regions):
        raise ValueError("Inconsistent release")
    output = Path(__file__).resolve().parents[1] / "modules/parser/places-index.json"
    tmp = output.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"source": source, "regions": regions}, indent=2) + "\n",
                   encoding="utf-8", newline="\n")
    tmp.replace(output)
    print(f"{release} · {len(regions)} regions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release")
    update(parser.parse_args().release)
