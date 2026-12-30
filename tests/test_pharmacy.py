import csv
import json
import re

import pytest
import yaml

from bd.config import ROOT, load_config
from bd.pharmacy import build, messages, parse, phone, queries, render, slug

CFG = load_config()
SECRET = "test-secret-1234567"


def write(tmp_path, rows):
    p = tmp_path / "r.csv"
    base = {"title": "Gupta Medical Store", "category": "Pharmacy", "address": "12 Main Rd, Kakadeo, Kanpur, Uttar Pradesh",
            "phone": "", "website": "", "review_count": "5", "status": "", "place_id": "", "link": "", "complete_address": ""}
    with open(p, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(base))
        w.writeheader()
        for i, r in enumerate(rows):
            w.writerow({**base, "place_id": f"pl{i}", "phone": f"098123 4500{i}", **r})
    return str(p)


def test_queries_cover_every_area_once():
    q = queries(CFG)
    assert "medical store in Kakadeo, Kanpur, Uttar Pradesh" in q and len(q) == len(set(q)) == 40
    assert len(queries(CFG, "Kanpur")) == 20 and all("Kanpur" in x for x in queries(CFG, "Kanpur"))


def test_workflow_offers_every_city_and_refuses_a_public_repo():
    text = (ROOT / ".github" / "workflows" / "pharmacies.yml").read_text(encoding="utf-8")
    job = yaml.safe_load(text)
    options = job[True]["workflow_dispatch"]["inputs"]["city"]["options"]      # YAML reads the key `on` as True
    assert options == [c["city"] for c in CFG["pharmacy"]["cities"]] + ["all"]
    assert "exit 1" in job["jobs"]["pharmacies"]["steps"][0]["run"]


@pytest.mark.parametrize("raw,want", [("098123 45678", ("+919812345678", "mobile")), ("+91 512 234 5678", ("+915122345678", "landline")),
                                      ("9198765432", ("+919198765432", "mobile")), ("123", ("", "")), ("", ("", ""))])
def test_phone(raw, want):
    assert phone(raw) == want


def test_same_name_different_shops_are_kept(tmp_path):
    leads, _ = parse(write(tmp_path, [{}, {}]), CFG)
    assert len(leads) == 2 and leads[0]["lead_id"] != leads[1]["lead_id"]


def test_drops(tmp_path):
    rows = [{}, {"place_id": "pl0"}, {"phone": "98123 45000"}, {"title": "Apollo Pharmacy"}, {"title": "Jan Aushadhi Kendra"},
            {"category": "Hospital"}, {"status": "Permanently closed"}, {"address": "MG Road, Pune, Maharashtra"},
            {"website": "https://guptamedical.in"}, {"website": "https://www.facebook.com/x"}, {"phone": ""},
            {"phone": "9800000001"}]
    leads, d = parse(write(tmp_path, rows), CFG, {"+919800000001"})
    assert len(leads) == 2      # the first store, and the one with only a Facebook page
    assert d == {"not a store": 1, "chain or government": 2, "closed": 1, "outside area": 1, "has a website": 1,
                 "no phone": 1, "do not contact": 1, "duplicate": 2}


def test_page_treats_store_name_as_text():
    lead = {"store": "</script><img src=x onerror=alert(1)>{{QR}}", "city": "Kanpur", "address": "A", "phone": "+919812345678"}
    page = render(lead)
    assert "<img src=x" not in page and page.count("Your QR code") == 1
    assert json.loads(re.search(r'id="data">(.*?)</script>', page, re.S)[1])["name"] == lead["store"]
    assert "noindex" in page and "not the store's official website" in page


def test_rule_only_where_it_applies():
    lead = {"store": "S", "rule_applies": "no"}
    assert "FSDA" not in messages(lead, "", "A")[0]
    call, text = messages(dict(lead, rule_applies="yes"), "", "A")
    assert "FSDA" in call and "निजी कंपनी" in call and "STOP" in text


def test_build(tmp_path):
    leads, _ = parse(write(tmp_path, [{}, {"title": "=HYPERLINK(1)"}]), CFG)
    with pytest.raises(ValueError):
        build(leads, tmp_path / "o", "A", "https://s.example", "")
    path = build(leads, tmp_path / "o", "A", "https://s.example/", SECRET)
    rows = list(csv.DictReader(open(path, encoding="utf-8-sig")))
    assert {r["store"][0] for r in rows} == {"G", "'"} and rows[0]["whatsapp_link"].startswith("https://wa.me/9198")
    assert {r["phone"] for r in rows} == {"098123 45000", "098123 45001"}
    assert all(r["notes"] == r["maps_link"] == "" for r in rows)
    assert len(list((tmp_path / "o" / "samples").iterdir())) == 2
    build(leads[:1], tmp_path / "o", "A", "https://s.example/", SECRET)      # an opted-out store's page goes away
    assert [f.stem for f in (tmp_path / "o" / "samples").iterdir()] == [slug(leads[0], SECRET)]
