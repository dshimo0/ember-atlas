"""Build a compact world overview from the reconciled regional point extracts."""
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPATIAL = ROOT / "web" / "data" / "spatial"
CELLS_PER_DEGREE = 4


def build():
    inventory_bytes = (SPATIAL / "index.json").read_bytes()
    inventory = json.loads(inventory_bytes)
    months = defaultdict(lambda: defaultdict(set))
    sources = defaultdict(lambda: defaultdict(set))
    for entry in inventory.values():
        if entry["reconciliation"]["status"] != "matched":
            continue
        month = entry["month"]
        for shard in entry.get("shards", [entry]):
            raw = (SPATIAL / shard["file"]).read_bytes()
            if hashlib.sha256(raw).hexdigest() != shard["sha256"]:
                raise ValueError(f"Integrity mismatch: {shard['file']}")
            data = json.loads(gzip.decompress(raw))
            if entry.get("kind") == "grid":
                if entry["cellDegrees"] != 1 / CELLS_PER_DEGREE:
                    raise ValueError(f"Unexpected grid resolution: {entry['file']}")
                for key, cells in data["cells"].items():
                    product = key.rsplit(":", 1)[1]
                    months[month][product].update((x, y) for x, y, *_ in cells)
                    if cells:
                        sources[month][product].add(entry["region"])
                continue
            columns = data["manifest"]["columns"]
            lon, lat, quality = (columns.index(key) for key in ("longitude", "latitude", "quality"))
            for point in data["points"]:
                product = point[quality]
                cell = (math.floor(point[lon] * CELLS_PER_DEGREE), math.floor(point[lat] * CELLS_PER_DEGREE))
                months[month][product].add(cell)
                sources[month][product].add(entry["region"])
    payload = {
        "cellDegrees": 1 / CELLS_PER_DEGREE,
        "sourceInventorySha256": hashlib.sha256(inventory_bytes).hexdigest(),
        "months": {
            month: {
                product: {"cells": sorted(cells),
                          "regions": sorted(sources[month][product])}
                for product, cells in products.items()
            }
            for month, products in sorted(months.items())
        },
    }
    (SPATIAL / "world-overview.json").write_text(json.dumps(payload, separators=(",", ":"))+"\n", encoding="utf-8")
    for month, products in payload["months"].items():
        print(month, [(product, len(info["regions"]), len(info["cells"])) for product,info in products.items()])


if __name__ == "__main__":
    build()
