"""Medical-store website outreach: Maps queries, lead cleaning, sample pages and a visit list.

Nothing here contacts anyone or writes to the Sheet. It reads a gosom/google-maps-scraper CSV and writes files to out/.
Unlike agencies, stores are matched on phone or Maps place, never on name: every city has several "Gupta Medical Store"s.
"""
from __future__ import annotations

import ast
import csv
import hashlib
import html
import json
import re
from pathlib import Path
from urllib.parse import quote

from .domains import company_domain

TEMPLATE = Path(__file__).parent / "templates" / "pharmacy.html"
COLUMNS = ["priority", "lead_id", "store", "area", "city", "state", "phone", "phone_type", "address", "reviews", "rule_applies",
           "maps_link", "sample_file", "sample_link", "opening_line", "whatsapp_after_yes", "whatsapp_link", "outcome",
           "permission_given_at", "notes"]
QR_BLANK = ('<svg viewBox="0 0 100 100" aria-hidden="true"><rect x="3" y="3" width="94" height="94" fill="none" '
            'stroke="#a32018" stroke-width="2" stroke-dasharray="6 4"/><text x="50" y="48" text-anchor="middle" '
            'font-size="11">Your QR code</text><text x="50" y="62" text-anchor="middle" font-size="11">goes here</text></svg>')


def queries(cfg: dict, city: str = "all") -> list[str]:
    """One query per term x area. Maps returns only the first results for a search, so ask by locality."""
    p = cfg["pharmacy"]
    return [f"{t} in {a}, {c['city']}, {c['state']}" for c in p["cities"]
            if city.lower() in ("all", c["city"].lower()) for a in c["areas"] for t in p["terms"]]


def phone(value: str) -> tuple[str, str]:
    """('+919812345678', 'mobile'), ('+915122345678', 'landline') or ('', '')."""
    d = re.sub(r"\D", "", value or "")
    if len(d) > 10 and d.startswith("0"):
        d = d.lstrip("0")
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    if len(d) != 10:
        return "", ""
    return "+91" + d, "mobile" if d[0] in "6789" else "landline"


def _address(row: dict) -> dict:
    raw = row.get("complete_address") or ""
    for parser in (json.loads, ast.literal_eval):
        try:
            got = parser(raw)
            if isinstance(got, dict):
                return got
        except Exception:
            pass
    return {}


def _place(row: dict, cfg: dict) -> tuple[str, str]:
    """City and state from the address. A result outside the configured cities returns ('', '')."""
    a = _address(row)
    hay = f"{a.get('city', '')}, {row.get('address', '')}".lower()
    for c in cfg["pharmacy"]["cities"]:
        if re.search(rf"\b{re.escape(c['city'].lower())}\b", hay):
            return c["city"], c["state"]
    return "", ""


def _has(words, text: str) -> bool:
    return any(re.search(rf"\b{re.escape(w.lower())}\b", text) for w in words)


def parse(path: str, cfg: dict, blocked=frozenset()) -> tuple[list[dict], dict]:
    """Clean leads, best first, and a count of what was dropped and why. `blocked` holds phones and lead ids."""
    p, seen, leads = cfg["pharmacy"], set(), []
    dropped = dict.fromkeys(["not a store", "chain or government", "closed", "outside area", "has a website",
                             "no phone", "do not contact", "duplicate"], 0)
    with open(path, newline="", encoding="utf-8-sig") as fh:
        rows = list(csv.DictReader(fh))
    for r in rows:
        name = " ".join((r.get("title") or "").split())
        kind = (r.get("category") or "").lower()
        num, ptype = phone(r.get("phone", ""))
        city, state = _place(r, cfg)
        key = r.get("place_id") or r.get("cid") or r.get("data_id") or num
        lid = "P-" + hashlib.sha1(key.encode()).hexdigest()[:8]
        reason = ("not a store" if not name or not _has(p["categories"], kind)
                  else "chain or government" if _has(p["exclude"], name.lower())
                  else "closed" if "closed" in (r.get("status") or "").lower() and "perman" in r["status"].lower()
                  else "outside area" if not city
                  else "has a website" if company_domain(r.get("website", ""))
                  else "no phone" if not num
                  else "do not contact" if num in blocked or lid in blocked
                  else "duplicate" if num in seen or lid in seen else "")
        if reason:
            dropped[reason] += 1
            continue
        seen |= {num, lid}
        reviews = int(float(r.get("review_count") or 0))
        rule = state in p["rule_states"]
        areas = next(c["areas"] for c in p["cities"] if c["city"] == city)
        area = next((a for a in areas if _has([a], (r.get("address") or "").lower())), "")
        leads.append({
            "lead_id": lid, "store": name, "area": area, "city": city, "state": state, "phone": num, "phone_type": ptype,
            "address": " ".join((r.get("address") or city).split()), "reviews": reviews,
            "rule_applies": "yes" if rule else "no", "maps_link": r.get("link", ""),
            # A mobile can receive the sample; a reviewed store is open and busy. Rule states come first.
            "priority": (50 if rule else 0) + (30 if ptype == "mobile" else 0) + min(reviews, 100) // 5,
        })
    leads.sort(key=lambda x: (-x["priority"], x["store"]))      # --limit keeps the best
    return leads, dropped


def slug(lead: dict, secret: str) -> str:
    """Readable name plus a keyed code, so one store's link does not reveal another's."""
    base = re.sub(r"[^a-z0-9]+", "-", f"{lead['store']} {lead['city']}".lower()).strip("-")[:50].strip("-") or "store"
    return f"{base}-{hashlib.sha256((secret + lead['lead_id']).encode()).hexdigest()[:10]}"


def render(lead: dict, link: str = "", lang: str = "hi") -> str:
    """One sample page. Store details come from Maps, so they are escaped and only ever shown as text."""
    data = {"name": lead["store"], "address": lead["address"], "phone": lead["phone"], "lang": lang,
            "kind": lead.get("kind", "store")}
    qr = QR_BLANK
    if link:
        import segno
        qr = segno.make(link, micro=False).svg_inline(scale=4, border=1, omitsize=True)
    values = {"TITLE": html.escape(f"{lead['store']}, {lead['city']}: sample website"), "QR": qr,
              "DATA": json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")}
    # One pass, so a store called "{{QR}}" cannot inject a second replacement.
    return re.sub(r"\{\{(TITLE|QR|DATA)\}\}", lambda m: values[m[1]], TEMPLATE.read_text(encoding="utf-8"))


def messages(lead: dict, link: str, sender: str) -> tuple[str, str]:
    """(what to say at the counter, what to send only after they say yes), in Hindi."""
    rule = ("खबरों के अनुसार 1 नवंबर 2026 से यूपी FSDA ने मेडिकल स्टोर को लाइसेंस, फार्मासिस्ट और साप्ताहिक स्टॉक वाली "
            "वेबसाइट रखने को कहा है। ") if lead["rule_applies"] == "yes" else ""
    call = (f"नमस्ते, क्या आप {lead['store']} के मालिक हैं? मैं Tevrix AI से {sender} हूँ। हम एक निजी कंपनी हैं, "
            f"सरकारी नहीं। {rule}हमने आपके स्टोर के लिए वेबसाइट का एक नमूना बनाया है। क्या मैं उसका लिंक आपके WhatsApp पर भेज दूँ?")
    text = (f"नमस्ते, अभी आपसे बात हुई थी। {lead['store']} की वेबसाइट का नमूना यह है:\n{link or '[sample link]'}\n\n"
            "यह केवल नमूना है। पसंद आए तो जवाब दें, हम आपकी असली जानकारी भर देंगे। आगे संदेश नहीं चाहिए तो STOP लिखें, "
            f"हम नमूना भी हटा देंगे।\n\n{sender}, Tevrix AI (निजी कंपनी)")
    return call, text


def build(leads: list[dict], out: Path, sender: str, base_url: str = "", secret: str = "") -> Path:
    """Write out/pharmacy/<slug>.html for each lead and visit-list.csv. Pages of dropped leads are removed."""
    if base_url and len(secret) < 16:
        raise ValueError("set PHARMACY_SLUG_SECRET (16+ characters) before making public sample links")
    pages = out / "samples"
    pages.mkdir(parents=True, exist_ok=True)
    keep = set()
    for lead in leads:
        name = slug(lead, secret) + ".html"
        link = f"{base_url.rstrip('/')}/{name}" if base_url else ""
        (pages / name).write_text(render(lead, link), encoding="utf-8")
        keep.add(name)
        call, text = messages(lead, link, sender)
        wa = f"https://wa.me/{lead['phone'][1:]}?text={quote(text)}" if link and lead["phone_type"] == "mobile" else ""
        lead.update(sample_file=f"samples/{name}", sample_link=link, opening_line=call, whatsapp_after_yes=text,
                    whatsapp_link=wa)
    for old in pages.glob("*-??????????.html"):
        if old.name not in keep:
            old.unlink()
    path = out / "visit-list.csv"
    with open(path, "w", newline="", encoding="utf-8-sig") as fh:   # BOM: Excel then shows the Hindi correctly
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        # Grouped by area, so one person can walk it.
        for lead in sorted(leads, key=lambda x: (x["city"], x["area"] or "~", -x["priority"])):
            # Excel runs a cell that starts with = + - @ as a formula; Maps names are not trusted.
            row = {k: "'" + v if isinstance(v, str) and v.startswith(tuple("=+-@\t\r")) else v for k, v in lead.items()}
            n = lead["phone"][3:]
            w.writerow({**row, "phone": f"0{n[:5]} {n[5:]}"})   # stays text in Excel and can be dialled as is
    return path


def read_blocked(path: str | None) -> set[str]:
    """Phones (any format) or lead ids, one per line."""
    if not path:
        return set()
    lines = [x.strip() for x in Path(path).read_text(encoding="utf-8").splitlines() if x.strip()]
    return {phone(x)[0] or x for x in lines}
