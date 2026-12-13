#!/usr/bin/env python3
"""Import the September 2026 BTS domestic marketing-carrier archive.

Validates the ZIP SHA-256, streams the CSV member (never extracts the raw
CSV into the web root), reconciles schedule exposure, and fits the
time-of-day model exactly as specified:

- Predict P(Depart >=15 min late | operated): exclude cancelled rows and
  rows missing DepDel15 or CRSDepTime.
- Train 1-20 Sep 2026, test 21-30 Sep 2026. Groups: Marketing_Airline_Network
  + Origin (AA/DFW, WN/DAL).
- Bucket = integer(HHMM of CRSDepTime) // 400 (scheduled local 4-hour buckets).
  Bucket mean if >=30 training samples, else group mean fallback.
- Report Brier scores (mean squared probability error) for the group-mean
  baseline and the time-of-day model on the untouched test window.

Usage:
  python3 scripts/import_bts.py [--zip PATH] [--out PATH]
Default ZIP: $BTS_ZIP or /tmp/holdshort-audit.6e3bJm/bts.zip
Output: data/bts-summary.json (raw files stay outside the web root).
"""
import argparse
import csv
import hashlib
import io
import json
import os
import zipfile

EXPECTED_SHA256 = "50c9121a8334e4bd83d8470418fc9c0f621471ff15385d3e86e028a00eae3d2f"
SOURCE_URL = (
    "https://www.transtats.bts.gov/PREZIP/"
    "On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_2026_9.zip"
)
GROUPS = [("AA", "DFW"), ("WN", "DAL")]


def to_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def bucket_of(hhmm):
    return int(hhmm) // 400


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", default=os.environ.get("BTS_ZIP", "/tmp/holdshort-audit.6e3bJm/bts.zip"))
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "data", "bts-summary.json"))
    args = ap.parse_args()

    digest = hashlib.sha256()
    with open(args.zip, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    sha256 = digest.hexdigest()
    sha256_match = sha256 == EXPECTED_SHA256
    print(f"sha256={sha256} match_expected={sha256_match}")
    if not sha256_match:
        print("WARNING: archive version differs from the audited release; recording actual hash.")

    with zipfile.ZipFile(args.zip) as zf:
        member = [n for n in zf.namelist() if n.endswith(".csv")][0]
        print(f"member={member}")
        total = 0
        dates = set()
        network_total = {}
        groups = {
            g: {
                "rows": 0, "cancelled": 0, "operated": 0, "dep_del15": 0,
                "train_n": 0, "train_sum": 0, "buckets": {},
                "test_n": 0, "test_rows": [],
            }
            for g in GROUPS
        }
        with zf.open(member) as raw:
            reader = csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", errors="replace"))
            required = {"Marketing_Airline_Network", "Origin", "FlightDate", "DepDel15", "CRSDepTime", "Cancelled"}
            missing = required - set(reader.fieldnames or [])
            if missing:
                raise SystemExit(f"schema mismatch, missing columns: {sorted(missing)}")
            for row in reader:
                total += 1
                dates.add(row.get("FlightDate"))
                network = row.get("Marketing_Airline_Network")
                network_total[network] = network_total.get(network, 0) + 1
                key = (network, row.get("Origin"))
                if key not in groups:
                    continue
                g = groups[key]
                g["rows"] += 1
                if to_float(row.get("Cancelled")) == 1.0:
                    g["cancelled"] += 1
                    continue
                g["operated"] += 1
                delay = to_float(row.get("DepDel15"))
                if delay is not None and delay == 1.0:
                    g["dep_del15"] += 1
                # Prediction set: operated, DepDel15 and CRSDepTime present.
                if delay is None:
                    continue
                crs = (row.get("CRSDepTime") or "").strip()
                if not crs:
                    continue
                try:
                    bucket = bucket_of(crs)
                    day = int(row["FlightDate"][8:10])
                except (ValueError, TypeError, IndexError):
                    continue
                y = int(delay)
                if 1 <= day <= 20:
                    g["train_n"] += 1
                    g["train_sum"] += y
                    cell = g["buckets"].setdefault(bucket, [0, 0])
                    cell[0] += 1
                    cell[1] += y
                elif 21 <= day <= 30:
                    g["test_n"] += 1
                    g["test_rows"].append((bucket, y))

    out_groups = {}
    for (network, origin), g in groups.items():
        base = g["train_sum"] / g["train_n"] if g["train_n"] else 0.0

        def predict(bucket, _g=g, _base=base):
            cell = _g["buckets"].get(bucket)
            if not cell or cell[0] < 30:
                return _base
            return cell[1] / cell[0]

        brier_base = sum((base - y) ** 2 for _, y in g["test_rows"]) / g["test_n"] if g["test_n"] else None
        brier_time = sum((predict(b) - y) ** 2 for b, y in g["test_rows"]) / g["test_n"] if g["test_n"] else None
        net_total = network_total.get(network, 0)
        out_groups[f"{network}/{origin}"] = {
            "network": network,
            "origin": origin,
            "networkScheduleRows": net_total,
            "originRows": g["rows"],
            "originShare": (g["rows"] / net_total) if net_total else None,
            "cancelled": g["cancelled"],
            "operated": g["operated"],
            "depDel15Operated": g["dep_del15"],
            "trainN": g["train_n"],
            "testN": g["test_n"],
            "trainBaseRate": base,
            "brierBaseline": brier_base,
            "brierTimeModel": brier_time,
            "buckets": [
                {
                    "bucket": b,
                    "label": f"{(b * 4) % 24:02d}:00-{(b * 4 + 4) % 24:02d}:00",
                    "trainN": cell[0],
                    "trainRate": cell[1] / cell[0],
                    "used": cell[0] >= 30,
                }
                for b, cell in sorted(g["buckets"].items())
            ],
        }
        g.pop("test_rows", None)

    summary = {
        "sourceUrl": SOURCE_URL,
        "archiveSha256": sha256,
        "archiveSha256MatchesAuditedRelease": sha256_match,
        "totalRecords": total,
        "distinctDates": len(dates),
        "dateRange": [min(dates), max(dates)],
        "model": {
            "target": "P(CRSDepTime-scheduled departure >=15 min late | operated)",
            "trainWindow": "2026-09-01..2026-09-20",
            "testWindow": "2026-09-21..2026-09-30",
            "bucketRule": "int(HHMM)//400 scheduled local 4-hour buckets; bucket mean if trainN>=30 else group mean",
            "limitations": "Single month feasibility check. Historical September 2026 rates only; not a validated December forecast, not a current disruption rate, not revenue or stock impact. Cancellation history is reported separately and is not part of the probability.",
        },
        "groups": out_groups,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
