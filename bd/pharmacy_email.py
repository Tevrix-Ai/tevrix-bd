"""Hospital-pharmacy email outreach: find an address on each hospital's own website and draft one email. Never sends.

An address is used only when it is published on the hospital's own site and the site mentions a pharmacy.
Guessed addresses, staff addresses and addresses on some other company's domain are left out.
"""
from __future__ import annotations

import csv
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .contacts import Crawler, extract_emails, page_text
from .domains import normalise_domain
from .pharmacy import render, slug

COLUMNS = ["decision", "hospital", "city", "email", "email_found_on", "pharmacy_wording", "pharmacy_found_on", "website",
           "subject", "body", "sample_file", "skip_reason"]
FREE = {"gmail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "rediffmail.com", "hotmail.com", "outlook.com"}
DESKS = ("info", "contact", "care", "enquiry", "help", "support", "admin", "mail", "office", "corporate", "reception")
WRONG_DESK = re.compile(r"^(hr|career|job|it|record|account|billing|webmaster|noreply|no-reply|president|director)|itdept", re.I)


def choose(found: list[tuple[str, str]], site: str, name: str) -> tuple[str, str]:
    """Best (email, page) for a first message: a shared desk on their own domain, then their shared free mailbox."""
    own, words = normalise_domain(site), [w for w in re.findall(r"[a-z]{4,}", name.lower()) if w != "hospital"]
    ranked = []
    for email, page in found:
        local, host = email.split("@")
        named = any(w in local for w in words) or "hosp" in local
        if WRONG_DESK.search(local):
            continue
        if normalise_domain(host) == own and (local.startswith(DESKS) or named):
            desk = next((i for i, d in enumerate(DESKS) if local.startswith(d)), len(DESKS))
            ranked.append((desk, email, page))
        elif host in FREE and named:
            ranked.append((99, email, page))
    return min(ranked)[1:] if ranked else ("", "")


def draft(name: str, sender: str, title: str, address: str) -> tuple[str, str]:
    subject = f"PTR and PTC price page for {name}"
    body = f"""Hello {name} team,

Your website mentions a pharmacy at the hospital, so this may concern you.

News reports say the UP FSDA has asked hospital pharmacies to make the purchase price (PTR) and patient price (PTC) of medicines visible to the public, and set 31 December 2026 for those remaining. A separate reported direction asks pharmacies to keep a public website with licence, pharmacist and weekly stock details.

I have made a sample page showing how this could look for {name}. The prices and stock on it are only examples. May I send it to you? Just reply "yes".

Tevrix AI is a private company, not a government body. Please confirm what applies to you with your drug inspector.

Regards,
{sender}
{title}
tevrixai.com

Not relevant? Reply "no thanks" and I will not write again.
{address}"""
    return subject, body


def find(row: dict, crawler) -> dict:
    """One hospital: crawl a few pages, then return the address and where it and the pharmacy were seen."""
    out = {"hospital": row["name"], "city": row["city"], "website": row["website"]}
    texts = [(url, page_text(html)) for url, html in crawler.crawl(row["website"])]
    found = [(e, url) for url, text in texts for e in extract_emails(text)]
    for url, text in texts:
        m = re.search(r"[^\n]{0,60}\bpharmacy\b[^\n]{0,60}", text, re.I)
        if m:
            out["pharmacy_wording"], out["pharmacy_found_on"] = " ".join(m[0].split()), url
            break
    out["email"], out["email_found_on"] = choose(found, row["website"], row["name"])
    out["skip_reason"] = ("website did not open" if not texts else "no pharmacy on website" if not out.get("pharmacy_wording")
                          else "no usable email on website" if not out["email"] else "")
    return out


def run(path: str, cfg: dict, out: Path, sender: str, title: str, address: str, blocked=frozenset(), crawler=None) -> list[dict]:
    """Read name,city,website rows; write email-drafts.csv and a sample page for each usable one."""
    if crawler is None:
        # Its own user agent: the shared one names HireMind AI, which has nothing to do with these hospitals.
        crawler = Crawler({"contacts": {**cfg["contacts"], "user_agent": "Mozilla/5.0 (compatible; ContactFinder/1.0)", "max_pages": 5, "timeout_seconds": 8,
                                        "page_keywords": ["contact", "pharmac", "about"]}})
    with open(path, newline="", encoding="utf-8-sig") as fh:
        rows = list(csv.DictReader(fh))
    with ThreadPoolExecutor(12) as pool:
        results = list(pool.map(lambda r: find(r, crawler), rows))
    (out / "email-samples").mkdir(parents=True, exist_ok=True)
    seen = set(blocked)
    for r in results:
        if not r["skip_reason"] and (r["email"] in seen or "@" + r["email"].split("@")[1] in seen):
            r["skip_reason"] = "duplicate or do not contact"
        if r["skip_reason"]:
            continue
        seen.add(r["email"])
        r["subject"], r["body"] = draft(r["hospital"], sender, title, address)
        lead = {"store": f"{r['hospital']} Pharmacy", "city": r["city"], "address": r["city"], "phone": "",
                "lead_id": r["email"], "kind": "hospital"}
        r["sample_file"] = f"email-samples/{slug(lead, '')}.html"
        (out / r["sample_file"]).write_text(render(lead, lang="en"), encoding="utf-8")
    with open(out / "email-drafts.csv", "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=COLUMNS)
        w.writeheader()
        for r in sorted(results, key=lambda x: bool(x["skip_reason"])):
            w.writerow({k: "'" + v if v.startswith(tuple("=+-@")) else v for k, v in r.items()})
    return results
