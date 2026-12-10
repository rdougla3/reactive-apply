"""Bounded stdlib ATS ingestion. Optional JobSpy runs in this separate worker process."""
from __future__ import annotations

import datetime as dt
import codecs
from collections.abc import Iterator
import hashlib
import html
from html.parser import HTMLParser
import importlib.util
import json
import math
import re
import sys
import urllib.parse
import urllib.request
from typing import Any

from hmac_client import WorkerSyncClient, USER_AGENT

MAX_RESPONSE_BYTES = 12 * 1024 * 1024
MAX_POSTINGS = 3000


class _Text(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        if tag in {"script", "style"}:
            self.hidden += 1
        if not self.hidden and tag in {"p", "br", "div", "li", "h1", "h2", "h3"}:
            self.parts.append("\n" + ("• " if tag == "li" else ""))

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)
        if not self.hidden and tag in {"p", "div", "li"}:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)


def plain_text(value: Any) -> str:
    parser = _Text()
    parser.feed(html.unescape(str(value or ""))[:256_000])
    return re.sub(r"\n[ \t]*\n+", "\n\n", "".join(parser.parts)).strip()[:32_000]


def canonical_url(value: Any) -> str:
    try:
        url = urllib.parse.urlsplit(str(value or ""))
        if url.scheme not in {"https", "http"} or not url.hostname or url.username or url.password:
            return ""
        params = [(k, v) for k, v in urllib.parse.parse_qsl(url.query)
                  if not k.lower().startswith("utm_") and k.lower() not in {"source", "ref", "referrer", "trackingid", "gh_src"}]
        return urllib.parse.urlunsplit((url.scheme, url.netloc.lower(), url.path.rstrip("/"), urllib.parse.urlencode(sorted(params)), ""))
    except ValueError:
        return ""


def experience(title: str) -> str | None:
    for pattern, level in [(r"\b(intern|internship)\b", "internship"), (r"\b(chief|vp|vice president|director)\b", "executive"),
                           (r"\b(staff|principal)\b", "staff"), (r"\b(lead|manager)\b", "lead"),
                           (r"\b(senior|sr\.?)\b", "senior"), (r"\b(junior|jr\.?|entry|graduate)\b", "entry"),
                           (r"\b(mid|intermediate)\b", "mid")]:
        if re.search(pattern, title, re.I):
            return level
    return None


def annual_salary(low: Any, high: Any, currency: Any, period: Any) -> tuple[int | None, int | None, str | None]:
    factor = {"year": 1, "yearly": 1, "annual": 1, "annually": 1, "month": 12, "monthly": 12,
              "hour": 2080, "hourly": 2080, "week": 52, "weekly": 52}.get(str(period or "").lower())
    code = str(currency or "").upper()
    if factor is None or not re.fullmatch(r"[A-Z]{3}", code):
        return None, None, None

    def amount(value: Any) -> int | None:
        try:
            n = float(value)
            return round(n * factor) if math.isfinite(n) and 0 <= n * factor <= 2_000_000_000 else None
        except (TypeError, ValueError):
            return None
    lo, hi = amount(low), amount(high)
    if lo is not None and hi is not None and lo > hi:
        return None, None, None
    return lo, hi, code


def iso_date(value: Any, now: dt.datetime) -> str:
    try:
        if isinstance(value, (int, float)):
            parsed = dt.datetime.fromtimestamp(value / 1000, dt.timezone.utc)
        else:
            parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return min(now, parsed).isoformat()
    except (TypeError, ValueError, OverflowError, OSError):
        return now.isoformat()


def normalize(source: str, board: str, raw: dict[str, Any], now: dt.datetime | None = None) -> dict[str, Any] | None:
    now = now or dt.datetime.now(dt.timezone.utc)
    title = plain_text(raw.get("title"))[:500]
    company = plain_text(raw.get("company") or board)[:500]
    url = canonical_url(raw.get("url"))
    if not title or not company or not url:
        return None
    location = plain_text(raw.get("location"))[:500]
    salary = annual_salary(raw.get("salaryMin"), raw.get("salaryMax"), raw.get("currency"), raw.get("period"))
    ident = str(raw.get("id") or hashlib.sha256(url.encode()).hexdigest())
    return {"externalKey": f"{source}:{board}:{ident}"[:250], "source": source, "company": company, "title": title,
            "location": location, "isRemote": (raw.get("remote") is True or bool(re.search(r"\b(fully remote|100% remote|remote)\b", location, re.I))) and not bool(re.search(r"\b(hybrid|not remote)\b", location, re.I)),
            "experienceLevel": experience(title), "salaryMin": salary[0], "salaryMax": salary[1], "currency": salary[2],
            "applyUrl": url, "description": plain_text(raw.get("description")), "postedAt": iso_date(raw.get("postedAt"), now),
            "publicationKnown": raw.get("postedAt") is not None,
            "expiresAt": (now + dt.timedelta(days=45)).isoformat()}


def iter_json_jobs(url: str, key: str | None = "jobs") -> Iterator[dict[str, Any]]:
    """Decode one array entry at a time rather than keeping a whole ATS board in RAM."""
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
    decoder = json.JSONDecoder()
    utf8 = codecs.getincrementaldecoder("utf-8")()
    buffer = ""
    total = 0
    state = "open_array" if key is None else "open_obj"
    current_key = ""
    with urllib.request.urlopen(request, timeout=25) as response:
        while True:
            progressed = True
            while progressed:
                progressed = False
                if state == "open_array":
                    buffer = buffer.lstrip()
                    if buffer:
                        if not buffer.startswith("["):
                            raise ValueError("Expected a top-level JSON array")
                        buffer = buffer[1:]
                        state = "array_items"
                        progressed = True
                elif state == "open_obj":
                    buffer = buffer.lstrip()
                    if buffer:
                        if not buffer.startswith("{"):
                            raise ValueError("Expected a top-level JSON object")
                        buffer = buffer[1:]
                        state = "obj_key"
                        progressed = True
                elif state == "obj_key":
                    buffer = buffer.lstrip()
                    if buffer.startswith(","):
                        buffer = buffer[1:].lstrip()
                    if buffer.startswith("}"):
                        return
                    if buffer:
                        try:
                            parsed_key, end = decoder.raw_decode(buffer)
                        except json.JSONDecodeError:
                            pass
                        else:
                            if not isinstance(parsed_key, str):
                                raise ValueError("Expected a JSON object key")
                            current_key = parsed_key
                            buffer = buffer[end:]
                            state = "obj_colon"
                            progressed = True
                elif state == "obj_colon":
                    buffer = buffer.lstrip()
                    if buffer:
                        if not buffer.startswith(":"):
                            raise ValueError("Expected ':' after JSON object key")
                        buffer = buffer[1:]
                        state = "target_val" if current_key == key else "skip_val"
                        progressed = True
                elif state == "skip_val":
                    buffer = buffer.lstrip()
                    if buffer:
                        try:
                            _ignored, end = decoder.raw_decode(buffer)
                        except json.JSONDecodeError:
                            pass
                        else:
                            if buffer[0] in {'"', "{", "["} or end < len(buffer):
                                buffer = buffer[end:]
                                state = "obj_key"
                                progressed = True
                elif state == "target_val":
                    buffer = buffer.lstrip()
                    if buffer.startswith("["):
                        buffer = buffer[1:]
                        state = "array_items"
                        progressed = True
                    elif buffer.startswith("null") and len(buffer) > 4 and buffer[4] in " \t\r\n,}":
                        return
                    elif buffer and not "null".startswith(buffer[:4]):
                        raise ValueError("Expected ATS jobs array")
                elif state == "array_items":
                    buffer = buffer.lstrip(" \t\r\n,")
                    if buffer.startswith("]"):
                        return
                    if buffer:
                        try:
                            record, end = decoder.raw_decode(buffer)
                        except json.JSONDecodeError:
                            pass
                        else:
                            if not isinstance(record, dict):
                                raise ValueError("Expected a job object")
                            buffer = buffer[end:]
                            yield record
                            progressed = True
            if len(buffer) > 1_048_576:
                raise ValueError("ATS job exceeds item size limit")
            chunk = response.read(16_384)
            total += len(chunk)
            if total > MAX_RESPONSE_BYTES:
                raise ValueError("ATS response exceeds size limit")
            if not chunk:
                raise ValueError("Incomplete ATS job array")
            buffer += utf8.decode(chunk)


def parse_greenhouse(data: dict[str, Any], slug: str) -> list[dict[str, Any]]:
    jobs = []
    for j in data.get("jobs", [])[:MAX_POSTINGS]:
        p = normalize("greenhouse", slug, {"id": j.get("id"), "title": j.get("title"), "url": j.get("absolute_url"),
            "company": j.get("company_name") or slug, "location": (j.get("location") or {}).get("name"),
            "description": j.get("content"), "postedAt": j.get("first_published")})
        if p:
            jobs.append(p)
    return jobs


def fetch_greenhouse_board(slug: str) -> Iterator[dict[str, Any]]:
    for job in iter_json_jobs(f"https://boards-api.greenhouse.io/v1/boards/{urllib.parse.quote(slug, safe='')}/jobs?content=true"):
        yield from parse_greenhouse({"jobs": [job]}, slug)


def parse_lever(data: list[dict[str, Any]], slug: str) -> list[dict[str, Any]]:
    jobs = []
    for j in data[:MAX_POSTINGS]:
        salary = j.get("salaryRange") or {}
        description = "\n".join([j.get("descriptionPlain") or j.get("description") or "", *[
            str(item.get("text") or "") + "\n" + str(item.get("content") or "") for item in j.get("lists", [])],
            j.get("additionalPlain") or ""])
        p = normalize("lever", slug, {"id": j.get("id"), "title": j.get("text"), "url": j.get("hostedUrl") or j.get("applyUrl"),
            "company": slug, "location": (j.get("categories") or {}).get("location"), "description": description,
            "remote": j.get("workplaceType") == "remote", "postedAt": j.get("createdAt"),
            "salaryMin": salary.get("min"), "salaryMax": salary.get("max"), "currency": salary.get("currency"), "period": salary.get("interval")})
        if p:
            jobs.append(p)
    return jobs


def fetch_lever_board(slug: str) -> Iterator[dict[str, Any]]:
    for job in iter_json_jobs(f"https://api.lever.co/v0/postings/{urllib.parse.quote(slug, safe='')}?mode=json", None):
        yield from parse_lever([job], slug)


def parse_ashby(data: dict[str, Any], slug: str) -> list[dict[str, Any]]:
    jobs = []
    for j in data.get("jobs", [])[:MAX_POSTINGS]:
        if not j.get("isListed", True):
            continue
        compensation = j.get("compensation") or {}
        components = compensation.get("summaryComponents") or []
        base = next((c for c in components if c.get("compensationType") == "Salary"), {})
        p = normalize("ashby", slug, {"id": j.get("id"), "title": j.get("title"), "url": j.get("jobUrl") or j.get("applyUrl"),
            "company": slug, "location": j.get("location"), "description": j.get("descriptionPlain") or j.get("descriptionHtml"),
            "remote": j.get("isRemote") is True, "postedAt": j.get("publishedAt"), "salaryMin": base.get("minValue"),
            "salaryMax": base.get("maxValue"), "currency": base.get("currencyCode"), "period": base.get("interval")})
        if p:
            jobs.append(p)
    return jobs


def fetch_ashby_board(slug: str) -> Iterator[dict[str, Any]]:
    for job in iter_json_jobs(f"https://api.ashbyhq.com/posting-api/job-board/{urllib.parse.quote(slug, safe='')}?includeCompensation=true"):
        yield from parse_ashby({"jobs": [job]}, slug)


def parse_remotive(data: dict[str, Any]) -> list[dict[str, Any]]:
    jobs = []
    for j in data.get("jobs", [])[:MAX_POSTINGS]:
        # Remotive's free-text salary has no reliable pay period; preserve unknown compensation.
        p = normalize("remotive", "", {"id": j.get("id"), "title": j.get("title"), "url": j.get("url"),
            "company": j.get("company_name"), "location": j.get("candidate_required_location"), "remote": True,
            "description": j.get("description"), "postedAt": j.get("publication_date")})
        if p:
            jobs.append(p)
    return jobs


def fetch_remotive_jobs(query: str = "") -> Iterator[dict[str, Any]]:
    url = "https://remotive.com/api/remote-jobs?" + urllib.parse.urlencode({"search": query, "limit": 100})
    for job in iter_json_jobs(url):
        yield from parse_remotive({"jobs": [job]})


def fetch_jobspy_jobs(queries: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    if importlib.util.find_spec("jobspy") is None:
        return [], False
    from jobspy import scrape_jobs
    jobs = []
    for query in queries[:25]:
        try:
            data = scrape_jobs(site_name=["indeed", "linkedin", "glassdoor", "zip_recruiter"],
                               search_term=query["query"], location=query.get("location") or "", is_remote=query.get("remoteOnly", False),
                               results_wanted=20, hours_old=96)
            for _, row in data.iterrows():
                # Pandas missing values become None before serialization, including nullable booleans/dates.
                record = row.where(row.notna(), None).to_dict()
                source = str(record.get("site") or "")
                if source not in {"indeed", "linkedin", "glassdoor", "zip_recruiter"}:
                    continue
                p = normalize(source, "", {"id": record.get("id"), "title": record.get("title"), "url": record.get("job_url"),
                    "company": record.get("company"), "location": record.get("location"), "description": record.get("description"),
                    "remote": bool(record.get("is_remote")), "postedAt": record.get("date_posted"), "salaryMin": record.get("min_amount"),
                    "salaryMax": record.get("max_amount"), "currency": record.get("currency"), "period": record.get("interval")})
                if p:
                    jobs.append(p)
        except Exception as exc:
            print(f"[job-ingest] JobSpy query failed: {type(exc).__name__}", file=sys.stderr)
    return jobs, True


def deduplicate(postings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    keys: set[str] = set()
    identities: set[tuple[str, str, str]] = set()
    result = []
    for p in postings:
        identity = (p["company"].casefold().strip(), p["title"].casefold().strip(), canonical_url(p["applyUrl"]))
        if p["externalKey"] in keys or identity in identities:
            continue
        keys.add(p["externalKey"])
        identities.add(identity)
        result.append(p)
    return result


def run_job_ingest_tick(client: WorkerSyncClient) -> dict[str, Any]:
    config = client.fetch_job_queries()
    if config.get("skip"):
        return {"upserted": 0, "source_failures": 0, "skipped": True, "jobspy_available": importlib.util.find_spec("jobspy") is not None}
    run_metadata = {"runLease": config["runLease"]} if config.get("runLease") else {}
    buffer: list[dict[str, Any]] = []
    buffer_bytes = 0
    keys: set[str] = set()
    identities: set[tuple[str, str, str]] = set()
    failures = 0
    uploaded = 0
    batches = 0

    def flush() -> None:
        nonlocal uploaded, buffer_bytes, batches
        uploaded += client.submit_jobs_batch(buffer, **run_metadata).get("upsertedCount", 0)
        batches += 1
        buffer.clear()
        buffer_bytes = 0

    def consume(source: Any) -> None:
        nonlocal buffer_bytes
        for posting in source:
            identity = (posting["company"].casefold().strip(), posting["title"].casefold().strip(), canonical_url(posting["applyUrl"]))
            if posting["externalKey"] in keys or identity in identities:
                continue
            if len(keys) >= MAX_POSTINGS:
                break
            size = len(json.dumps(posting, separators=(",", ":")).encode("utf-8"))
            if buffer and (len(buffer) >= 100 or buffer_bytes + size > 6 * 1024 * 1024):
                flush()
            keys.add(posting["externalKey"])
            identities.add(identity)
            buffer.append(posting)
            buffer_bytes += size

    def safe_source(provider: str, fetcher: Any, *args: Any) -> Iterator[dict[str, Any]]:
        nonlocal failures
        try:
            yield from fetcher(*args)
        except Exception as exc:
            failures += 1
            print(f"[job-ingest] {provider} failed: {type(exc).__name__}", file=sys.stderr)

    fetchers = {"greenhouse": fetch_greenhouse_board, "lever": fetch_lever_board, "ashby": fetch_ashby_board}
    for board in config.get("atsBoards", [])[:30]:
        provider, slug = board.get("provider"), str(board.get("slug") or "")
        if provider not in fetchers or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", slug):
            continue
        before_keys, before_failures = set(keys), failures
        consume(safe_source(provider, fetchers[provider], slug))
        if run_metadata:
            if buffer:
                flush()
            client.submit_jobs_batch([], **run_metadata, scan={"prefix": f"{provider}:{slug}:", "complete": failures == before_failures and len(keys) < MAX_POSTINGS, "keys": sorted(keys - before_keys)})
        if len(keys) >= MAX_POSTINGS:
            break
    # One Remotive request per run, rather than one per user's search query.
    consume(safe_source("remotive", fetch_remotive_jobs))
    if buffer:
        flush()
    try:
        extra, available = fetch_jobspy_jobs(config.get("queries", []))
    except Exception as exc:
        failures += 1
        extra, available = [], False
        print(f"[job-ingest] JobSpy unavailable: {type(exc).__name__}", file=sys.stderr)
    consume(extra)
    # Empty batches still prune expired records when every upstream source fails.
    if buffer or not batches:
        flush()
    if run_metadata:
        client.submit_jobs_batch([], **run_metadata, completeRun=True)
    return {"upserted": uploaded, "source_failures": failures, "jobspy_available": available}


if __name__ == "__main__":
    import os
    import pathlib
    status_path = pathlib.Path(os.environ.get("JOB_INGEST_STATUS_FILE", "/run/applicant-daemon/job-ingest.json"))
    try:
        stats = run_job_ingest_tick(WorkerSyncClient(os.environ["APPLICANT_WORKER_URL"], os.environ["INTERNAL_SYNC_SECRET"]))
        payload = {"state": "ok", "completed_at": dt.datetime.now(dt.timezone.utc).timestamp(), **stats}
    except Exception as exc:
        payload = {"state": "degraded", "error": type(exc).__name__, "completed_at": dt.datetime.now(dt.timezone.utc).timestamp()}
    tmp = status_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(status_path)
