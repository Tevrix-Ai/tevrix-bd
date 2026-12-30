import csv

from bd.pharmacy_email import choose, run


def test_choose():
    site = "https://citycare.in"
    pick = lambda *emails: choose([(e, "p") for e in emails], site, "City Care Hospital")[0]
    assert pick("hr@citycare.in", "citycare@gmail.com", "info@citycare.in") == "info@citycare.in"
    assert pick("helpdesk@citycare.in", "info@citycare.in") == "info@citycare.in"
    assert pick("ravi.k@gmail.com", "citycare@gmail.com") == "citycare@gmail.com"
    assert pick("ravi.k@gmail.com", "info@webagency.com", "hr.citycare@gmail.com", "records@citycare.in") == ""


class Fake:
    pages = {"a": "<p>24x7 Pharmacy</p><p>info@a.in</p>", "b": "<p>info@b.in</p>", "c": "<p>Pharmacy</p>",
             "e": "<p>Pharmacy info@e.in</p>"}

    def crawl(self, url):
        k = url.split("//")[1][0]
        return [(url, self.pages[k])] if k in self.pages else []


def test_run_drafts_only_confirmed_addresses(tmp_path):
    src = tmp_path / "h.csv"
    src.write_text("name,city,website\n" + "".join(f"{k.upper()} Hospital,Kanpur,https://{k}.in\n" for k in "aabcde"))
    res = run(str(src), {}, tmp_path, "S", "Founder, Tevrix AI", "Addr", {"@e.in"}, Fake())
    assert [r["skip_reason"] for r in res] == ["", "duplicate or do not contact", "no pharmacy on website",
                                              "no usable email on website", "website did not open", "duplicate or do not contact"]
    row = next(csv.DictReader(open(tmp_path / "email-drafts.csv", encoding="utf-8-sig")))
    assert row["email"] == "info@a.in" and row["decision"] == "" and "no thanks" in row["body"]
    assert "private company" in row["body"] and "Addr" in row["body"]
    assert '"kind": "hospital"' in (tmp_path / row["sample_file"]).read_text(encoding="utf-8")
