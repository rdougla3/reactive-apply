"""Privacy-preserving Gmail (`gmail.readonly`) and IMAP polling adapters.
Processes email bodies strictly in ephemeral memory and discards raw message payloads immediately.
"""

from __future__ import annotations

import base64
import datetime as dt
import email
import email.header
import email.message
import email.utils
import imaplib
import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from typing import Any
from zoneinfo import ZoneInfo

from classifier import ClassificationResult, classify_recruitment_email
from hmac_client import WorkerSyncClient

WINDOWS_TZ_ALIASES: dict[str, str] = {
    "utc": "UTC",
    "gmt": "UTC",
    "gmtstandardtime": "Europe/London",
    "easternstandardtime": "America/New_York",
    "easterndaylighttime": "America/New_York",
    "centralstandardtime": "America/Chicago",
    "centraldaylighttime": "America/Chicago",
    "mountainstandardtime": "America/Denver",
    "mountaindaylighttime": "America/Denver",
    "usmountainstandardtime": "America/Phoenix",
    "pacificstandardtime": "America/Los_Angeles",
    "pacificdaylighttime": "America/Los_Angeles",
    "w.europestandardtime": "Europe/Berlin",
    "centraleuropeanstandardtime": "Europe/Warsaw",
    "romancestandardtime": "Europe/Paris",
    "indiastandardtime": "Asia/Kolkata",
    "tokyostandardtime": "Asia/Tokyo",
    "auseasternstandardtime": "Australia/Sydney",
}


def normalize_rfc_message_id(raw_value: str | None) -> str | None:
    decoded = _decode_mime_header(raw_value)
    if not decoded:
        return None
    bracket_match = re.search(r"<([^<>\s]+)>", decoded)
    candidate = bracket_match.group(1) if bracket_match else decoded.strip().strip("<>")
    cleaned = re.sub(r"[\x00-\x20\x7f]+", "", candidate)
    if not cleaned or len(cleaned) > 250:
        return None
    return cleaned


def build_gmail_inbox_url(
    mailbox_email: str | None,
    thread_id: str | None,
    message_id: str | None,
    rfc_message_id: str | None = None,
) -> str | None:
    clean_thread = (thread_id or message_id or "").strip()
    if clean_thread and re.fullmatch(r"[A-Za-z0-9_-]+", clean_thread):
        fragment = f"#all/{urllib.parse.quote(clean_thread, safe='')}"
    elif rfc_message_id:
        fragment = f"#search/rfc822msgid%3A{urllib.parse.quote(rfc_message_id, safe='')}"
    else:
        return None

    clean_email = (mailbox_email or "").strip()
    if clean_email:
        return f"https://mail.google.com/mail/?authuser={urllib.parse.quote(clean_email, safe='')}{fragment}"
    return f"https://mail.google.com/mail/u/0/{fragment}"


def build_imap_inbox_url(
    imap_host: str | None,
    mailbox_email: str | None,
    rfc_message_id: str | None,
) -> str | None:
    if not rfc_message_id:
        return None
    host = (imap_host or "").strip().lower()
    encoded_msgid = urllib.parse.quote(rfc_message_id, safe="")
    clean_email = (mailbox_email or "").strip()

    if host == "imap.gmail.com" or host.endswith(".gmail.com") or host.endswith(".googlemail.com"):
        if clean_email:
            return (
                f"https://mail.google.com/mail/?authuser={urllib.parse.quote(clean_email, safe='')}"
                f"#search/rfc822msgid%3A{encoded_msgid}"
            )
        return f"https://mail.google.com/mail/u/0/#search/rfc822msgid%3A{encoded_msgid}"

    if host == "imap.fastmail.com" or host.endswith(".fastmail.com"):
        return f"https://app.fastmail.com/mail/search:msgid%3A{encoded_msgid}"

    return f"message:%3C{encoded_msgid}%3E"


def _resolve_ics_tz(tzid: str | None) -> dt.tzinfo:
    if not tzid:
        return dt.timezone.utc
    cleaned = tzid.strip().strip('"')
    compact_key = re.sub(r"\s+", "", cleaned.lower())
    alias = WINDOWS_TZ_ALIASES.get(compact_key, cleaned)
    try:
        return ZoneInfo(alias)
    except Exception:
        return dt.timezone.utc


def _parse_ics_datetime(raw_val: str, params: str) -> dt.datetime | None:
    val = raw_val.strip()
    # Skip date-only all-day values so we never invent an interview clock time.
    match = re.fullmatch(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?", val)
    if not match:
        return None
    year, month, day, hour, minute, second, is_utc = match.groups()
    tzid_match = re.search(r"(?:^|;)TZID=([^;:]+)", params, flags=re.I)
    tz: dt.tzinfo = dt.timezone.utc if is_utc else _resolve_ics_tz(tzid_match.group(1) if tzid_match else None)
    try:
        parsed = dt.datetime(int(year), int(month), int(day), int(hour), int(minute), int(second), tzinfo=tz)
    except ValueError:
        return None
    return parsed.astimezone(dt.timezone.utc)


def _parse_ics_duration_minutes(raw_val: str) -> int | None:
    match = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", raw_val.strip(), flags=re.I)
    if not match:
        return None
    days, hours, minutes, seconds = (int(g or 0) for g in match.groups())
    total = days * 1440 + hours * 60 + minutes + (1 if seconds >= 30 else 0)
    return max(5, min(1440, total)) if total > 0 else None


def parse_ics_vevent(ics_text: str) -> dict[str, Any] | None:
    if not ics_text:
        return None
    unfolded = re.sub(r"\r?\n[ \t]", "", ics_text)
    if re.search(r"^METHOD\s*:\s*CANCEL\s*$", unfolded, flags=re.I | re.M):
        return None
    vevent_match = re.search(r"BEGIN:VEVENT\r?\n(.*?)\r?\nEND:VEVENT", unfolded, flags=re.I | re.S)
    if not vevent_match:
        return None
    block = vevent_match.group(1)

    dtstart: dt.datetime | None = None
    dtend: dt.datetime | None = None
    duration_minutes: int | None = None
    summary_text = ""

    for line in block.splitlines():
        if ":" not in line:
            continue
        left, value = line.split(":", 1)
        prop_parts = left.split(";", 1)
        prop = prop_parts[0].strip().upper()
        params = prop_parts[1] if len(prop_parts) > 1 else ""
        if prop == "STATUS" and value.strip().upper() == "CANCELLED":
            return None
        if prop == "DTSTART" and dtstart is None:
            dtstart = _parse_ics_datetime(value, params)
        elif prop == "DTEND" and dtend is None:
            dtend = _parse_ics_datetime(value, params)
        elif prop == "DURATION" and duration_minutes is None:
            duration_minutes = _parse_ics_duration_minutes(value)
        elif prop == "SUMMARY" and not summary_text:
            summary_text = value.replace("\\,", ",").replace("\\;", ";").replace("\\n", " ").strip()[:200]

    if dtstart is None:
        return None

    if dtend is not None and dtend > dtstart:
        computed = round((dtend - dtstart).total_seconds() / 60)
        duration_minutes = max(5, min(1440, computed))
    elif duration_minutes is None:
        duration_minutes = 60

    return {
        "scheduledAtIso": dtstart.isoformat(),
        "durationMinutes": duration_minutes,
        "summaryText": summary_text,
    }


def _extract_gmail_calendar_event(payload: dict[str, Any]) -> dict[str, Any] | None:
    mime_type = (payload.get("mimeType") or "").lower()
    filename = (payload.get("filename") or "").lower()
    body_data = (payload.get("body") or {}).get("data")
    if isinstance(body_data, str) and body_data and (
        mime_type.startswith("text/calendar")
        or mime_type.startswith("application/ics")
        or filename.endswith(".ics")
    ):
        padded = body_data + "=" * ((4 - len(body_data) % 4) % 4)
        ics_raw = base64.urlsafe_b64decode(padded).decode("utf-8", errors="replace")
        parsed_event = parse_ics_vevent(ics_raw)
        del ics_raw
        if parsed_event:
            return parsed_event

    for part in payload.get("parts") or []:
        found = _extract_gmail_calendar_event(part)
        if found:
            return found
    return None

GMAIL_RECRUITMENT_QUERY = (
    "(application OR applied OR interview OR assessment OR challenge OR candidacy "
    "OR unfortunately OR greenhouse OR lever OR ashbyhq OR workday OR hackerrank OR codesignal) "
    "-category:promotions"
)


def _decode_mime_header(raw_value: str | None) -> str:
    if not raw_value:
        return ""
    parts = email.header.decode_header(raw_value)
    decoded: list[str] = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            decoded.append(chunk.decode(charset or "utf-8", errors="replace"))
        else:
            decoded.append(str(chunk))
    return "".join(decoded).strip()


def _strip_html(html: str) -> str:
    no_scripts = re.sub(r"<(?:script|style)[^>]*>.*?</(?:script|style)>", " ", html, flags=re.I | re.S)
    plain = re.sub(r"<[^>]+>", " ", no_scripts)
    return re.sub(r"\s+", " ", plain).strip()


def _extract_gmail_body(payload: dict[str, Any]) -> str:
    mime_type = payload.get("mimeType", "")
    body_data = (payload.get("body") or {}).get("data")
    if isinstance(body_data, str) and body_data:
        padded = body_data + "=" * ((4 - len(body_data) % 4) % 4)
        raw_text = base64.urlsafe_b64decode(padded).decode("utf-8", errors="replace")
        return _strip_html(raw_text) if "html" in mime_type else raw_text

    parts = payload.get("parts") or []
    # Prefer text/plain over text/html to minimize parsing work
    for preferred in ("text/plain", "text/html"):
        for part in parts:
            if part.get("mimeType", "").startswith(preferred):
                extracted = _extract_gmail_body(part)
                if extracted:
                    return extracted
    for part in parts:
        extracted = _extract_gmail_body(part)
        if extracted:
            return extracted
    return ""


def _resolve_with_optional_tiebreak(
    result: ClassificationResult,
    *,
    subject: str,
    snippet: str,
    known_companies: list[str],
    worker_client: WorkerSyncClient,
) -> ClassificationResult:
    if not result.needs_tiebreak:
        return result
    try:
        tb = worker_client.classify_tiebreak(
            subject=subject,
            from_domain=result.sender_domain,
            snippet=snippet[:900],
            known_companies=known_companies,
        )
        tb_class = tb.get("classification")
        tb_conf = int(tb.get("confidence") or 0)
        if tb.get("available") and tb_class in {
            "application_received",
            "rejection",
            "pre_screen",
            "coding_challenge",
            "interview_invite",
            "ignore",
        }:
            if tb_class == "ignore" or tb_conf < 70:
                return ClassificationResult(
                    classification="ignore",
                    detected_company=None,
                    detected_role=None,
                    sender_domain=result.sender_domain,
                    summary=None,
                    confidence=tb_conf or result.confidence,
                    needs_tiebreak=False,
                )
            return ClassificationResult(
                classification=tb_class,
                detected_company=tb.get("company") or result.detected_company,
                detected_role=tb.get("role") or result.detected_role,
                sender_domain=result.sender_domain,
                summary=tb.get("summary") or result.summary,
                confidence=tb_conf or result.confidence,
                needs_tiebreak=False,
                stage="workers_ai_tiebreak",
                rule_id="workers_ai_tiebreak",
            )
    except Exception:
        pass

    # When Workers AI tie-break is unavailable (e.g. Node/Docker runtime), never emit uncertain Stage-2 guesses.
    if result.classification == "ignore" or result.confidence < 78:
        return ClassificationResult(
            classification="ignore",
            detected_company=None,
            detected_role=None,
            sender_domain=result.sender_domain,
            summary=None,
            confidence=result.confidence,
            needs_tiebreak=False,
        )
    return result


MAX_GMAIL_MESSAGES_PER_TICK = 50
MAX_GMAIL_HISTORY_PAGES = 5
REVOKED_OAUTH_ERRORS = frozenset({"invalid_grant", "invalid_client", "unauthorized_client", "invalid_request"})


def _max_history_id(*values: str | None) -> str | None:
    best_num = -1
    best_raw: str | None = None
    for val in values:
        clean = str(val or "").strip()
        if not clean:
            continue
        if clean.isdigit():
            num = int(clean)
            if num > best_num:
                best_num = num
                best_raw = clean
        elif best_raw is None:
            best_raw = clean
    return best_raw


def _parse_oauth_token_error(exc: urllib.error.HTTPError) -> tuple[bool, str]:
    oauth_error = ""
    try:
        raw_body = exc.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw_body)
        if isinstance(parsed, dict) and isinstance(parsed.get("error"), str):
            oauth_error = re.sub(r"[^a-zA-Z0-9_.-]", "", parsed["error"])[:64]
    except Exception:
        oauth_error = ""

    if exc.code == 401:
        is_revoked = True
    elif exc.code == 400:
        is_revoked = (not oauth_error) or (oauth_error in REVOKED_OAUTH_ERRORS)
    else:
        is_revoked = False

    detail = f"HTTP {exc.code}: {oauth_error}" if oauth_error else f"HTTP {exc.code}"
    return is_revoked, f"Gmail token refresh failed ({detail})"


SKIPPED_GMAIL_LABELS = frozenset(
    {
        "DRAFT",
        "SPAM",
        "TRASH",
        "CATEGORY_PROMOTIONS",
        "CATEGORY_SOCIAL",
        "CATEGORY_FORUMS",
    }
)


def _should_skip_gmail_labels(label_ids: list[str] | None) -> bool:
    if not label_ids:
        return False
    labels = {str(label).upper() for label in label_ids}
    if labels & SKIPPED_GMAIL_LABELS:
        return True
    if "SENT" in labels and "INBOX" not in labels:
        return True
    return False


def sync_gmail_mailbox(mailbox: dict[str, Any], worker_client: WorkerSyncClient) -> dict[str, Any]:
    creds = mailbox.get("credentials") or {}
    refresh_token = creds.get("refreshToken")
    client_id = mailbox.get("googleClientId")
    client_secret = mailbox.get("googleClientSecret")
    conn_id = mailbox["connectionId"]

    if not refresh_token or not client_id or not client_secret:
        return {"connectionId": conn_id, "reauthRequired": True, "syncError": "Missing Gmail OAuth credentials", "events": []}

    # Exchange refresh_token for ephemeral in-memory access_token
    token_req = urllib.request.Request(
        "https://oauth2.googleapis.com/token",
        data=urllib.parse.urlencode(
            {
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            }
        ).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(token_req, timeout=15) as resp:
            token_json = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        is_revoked, sync_error = _parse_oauth_token_error(exc)
        return {
            "connectionId": conn_id,
            "reauthRequired": is_revoked,
            "syncError": sync_error,
            "events": [],
        }

    access_token = token_json.get("access_token")
    if not access_token:
        return {"connectionId": conn_id, "reauthRequired": True, "syncError": "Empty access token", "events": []}

    auth_headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/json"}
    known_companies = [t["company"] for t in (mailbox.get("knownTargets") or []) if t.get("company")]
    mailbox_email = str(mailbox.get("email") or "").strip() or None
    lookback_days = int(mailbox.get("lookbackDays") or 7)
    is_backfill = bool(mailbox.get("isBackfill"))
    sync_cursor = str(mailbox.get("syncCursor") or "").strip() or None

    message_ids: list[str] = []
    latest_history_id: str | None = sync_cursor

    if sync_cursor and not is_backfill:
        try:
            page_token: str | None = None
            history_ids_found: list[str] = []
            seen_history_msgs: set[str] = set()
            history_tip: str | None = sync_cursor
            overflowed = False

            for _ in range(MAX_GMAIL_HISTORY_PAGES):
                params: dict[str, str] = {
                    "startHistoryId": sync_cursor,
                    "historyTypes": "messageAdded",
                    "maxResults": "100",
                }
                if page_token:
                    params["pageToken"] = page_token
                hist_url = "https://gmail.googleapis.com/gmail/v1/users/me/history?" + urllib.parse.urlencode(params)
                req = urllib.request.Request(hist_url, headers=auth_headers)
                with urllib.request.urlopen(req, timeout=15) as resp:
                    hist_data = json.loads(resp.read().decode("utf-8"))

                history_tip = _max_history_id(history_tip, str(hist_data.get("historyId") or ""))
                for record in hist_data.get("history") or []:
                    for added in record.get("messagesAdded") or []:
                        msg = added.get("message") or {}
                        msg_id = msg.get("id")
                        if not msg_id or msg_id in seen_history_msgs:
                            continue
                        if _should_skip_gmail_labels(msg.get("labelIds")):
                            continue
                        seen_history_msgs.add(msg_id)
                        history_ids_found.append(msg_id)

                raw_next = hist_data.get("nextPageToken")
                page_token = str(raw_next).strip() if raw_next else None
                if not page_token:
                    break
            else:
                overflowed = True

            # Fall back to targeted recruitment query if history overflowed so inbox bursts cannot crowd out recruiter mail.
            if overflowed or len(history_ids_found) > MAX_GMAIL_MESSAGES_PER_TICK:
                sync_cursor = None
            else:
                message_ids.extend(history_ids_found)
                latest_history_id = _max_history_id(latest_history_id, history_tip)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                sync_cursor = None  # Expired Gmail historyId -> fall back to bounded date query
            else:
                raise

    if not sync_cursor or is_backfill:
        # Capture current mailbox tip historyId before listing messages so cursor never regresses to an old message's historyId.
        profile_req = urllib.request.Request(
            "https://gmail.googleapis.com/gmail/v1/users/me/profile", headers=auth_headers
        )
        try:
            with urllib.request.urlopen(profile_req, timeout=15) as resp:
                profile_data = json.loads(resp.read().decode("utf-8"))
            latest_history_id = _max_history_id(latest_history_id, str(profile_data.get("historyId") or ""))
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                raise

        after_epoch = int((dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=lookback_days)).timestamp())
        query = f"after:{after_epoch} {GMAIL_RECRUITMENT_QUERY}"
        list_url = "https://gmail.googleapis.com/gmail/v1/users/me/messages?" + urllib.parse.urlencode(
            {"q": query, "maxResults": str(MAX_GMAIL_MESSAGES_PER_TICK)}
        )
        req = urllib.request.Request(list_url, headers=auth_headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            list_data = json.loads(resp.read().decode("utf-8"))
        for item in list_data.get("messages") or []:
            if item.get("id"):
                message_ids.append(item["id"])

    events: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for msg_id in message_ids[:MAX_GMAIL_MESSAGES_PER_TICK]:
        if msg_id in seen_ids:
            continue
        seen_ids.add(msg_id)

        msg_url = f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{urllib.parse.quote(msg_id)}?format=full"
        req = urllib.request.Request(msg_url, headers=auth_headers)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                msg_json = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                # Superseded Gmail draft revision or message deleted since historyId was recorded.
                continue
            raise

        if msg_json.get("historyId"):
            latest_history_id = _max_history_id(latest_history_id, str(msg_json["historyId"]))

        if _should_skip_gmail_labels(msg_json.get("labelIds")):
            del msg_json
            continue

        headers_list = (msg_json.get("payload") or {}).get("headers") or []
        header_map = {str(h.get("name", "")).lower(): str(h.get("value", "")) for h in headers_list}
        subject = header_map.get("subject", "")
        from_hdr = header_map.get("from", "")
        list_id_hdr = header_map.get("list-id", "")
        rfc_message_id = normalize_rfc_message_id(header_map.get("message-id"))
        thread_id = str(msg_json.get("threadId") or "").strip() or None
        inbox_url = build_gmail_inbox_url(mailbox_email, thread_id, msg_id, rfc_message_id)
        internal_ms = int(msg_json.get("internalDate") or int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000))
        received_iso = dt.datetime.fromtimestamp(internal_ms / 1000.0, tz=dt.timezone.utc).isoformat()

        calendar_event = _extract_gmail_calendar_event(msg_json.get("payload") or {})
        body_text = _extract_gmail_body(msg_json.get("payload") or {}) or str(msg_json.get("snippet") or "")
        if calendar_event and calendar_event.get("summaryText") and calendar_event["summaryText"] not in body_text:
            body_text = f"{body_text}\n{calendar_event['summaryText']}".strip()
        classified = classify_recruitment_email(
            from_header=from_hdr,
            subject=subject,
            body_text=body_text,
            known_companies=known_companies,
            list_id=list_id_hdr,
        )
        classified = _resolve_with_optional_tiebreak(
            classified,
            subject=subject,
            snippet=body_text[:900],
            known_companies=known_companies,
            worker_client=worker_client,
        )
        # Drop raw body text immediately after classification
        del body_text
        del msg_json

        if classified.classification != "ignore":
            event_payload: dict[str, Any] = {
                "mailConnectionId": conn_id,
                "providerMessageId": msg_id,
                "classification": classified.classification,
                "detectedCompany": classified.detected_company,
                "detectedRole": classified.detected_role,
                "senderDomain": classified.sender_domain,
                "classifierStage": classified.stage,
                "classifierRuleId": classified.rule_id,
                "summary": classified.summary,
                "confidence": classified.confidence,
                "receivedAtIso": received_iso,
                "inboxUrl": inbox_url,
                "rfcMessageId": rfc_message_id,
            }
            if calendar_event and classified.classification in ("interview_invite", "pre_screen", "coding_challenge"):
                event_payload["scheduledAtIso"] = calendar_event["scheduledAtIso"]
                event_payload["durationMinutes"] = calendar_event["durationMinutes"]
            events.append(event_payload)
        del calendar_event

    return {
        "connectionId": conn_id,
        "newSyncCursor": latest_history_id,
        "backfillCompleted": is_backfill,
        "events": events,
    }


def sync_imap_mailbox(mailbox: dict[str, Any], worker_client: WorkerSyncClient) -> dict[str, Any]:
    creds = mailbox.get("credentials") or {}
    conn_id = mailbox["connectionId"]
    host = str(creds.get("host") or "")
    port = int(creds.get("port") or 993)
    username = str(creds.get("username") or "")
    password = str(creds.get("password") or "")
    mailbox_email = str(mailbox.get("email") or "").strip() or None
    known_companies = [t["company"] for t in (mailbox.get("knownTargets") or []) if t.get("company")]
    lookback_days = int(mailbox.get("lookbackDays") or 7)
    is_backfill = bool(mailbox.get("isBackfill"))
    last_uid = int(mailbox["syncCursor"]) if str(mailbox.get("syncCursor") or "").isdigit() and not is_backfill else 0

    ctx = ssl.create_default_context()
    events: list[dict[str, Any]] = []
    max_uid = last_uid

    with imaplib.IMAP4_SSL(host, port, ssl_context=ctx, timeout=20) as client:
        client.login(username, password)
        # readonly=True ensures we NEVER mark unread emails as seen or mutate the user's mailbox.
        client.select("INBOX", readonly=True)

        if last_uid > 0:
            status, data = client.uid("search", None, f"UID {last_uid + 1}:*")
        else:
            since_str = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=lookback_days)).strftime("%d-%b-%Y")
            status, data = client.uid("search", None, f"(SINCE {since_str})")

        raw_uids = (data[0].decode("ascii", errors="ignore").split() if status == "OK" and data and data[0] else [])
        uids = [int(u) for u in raw_uids if u.isdigit() and int(u) > last_uid][-50:]

        for uid in uids:
            max_uid = max(max_uid, uid)
            f_status, msg_parts = client.uid("fetch", str(uid), "(BODY.PEEK[])")
            if f_status != "OK" or not msg_parts or not isinstance(msg_parts[0], tuple):
                continue
            raw_bytes = msg_parts[0][1]
            parsed = email.message_from_bytes(raw_bytes)
            subject = _decode_mime_header(parsed.get("Subject"))
            from_hdr = _decode_mime_header(parsed.get("From"))
            list_id_hdr = _decode_mime_header(parsed.get("List-Id"))
            rfc_message_id = normalize_rfc_message_id(parsed.get("Message-ID"))
            inbox_url = build_imap_inbox_url(host, mailbox_email, rfc_message_id)
            date_tuple = email.utils.parsedate_to_datetime(parsed.get("Date") or "") if parsed.get("Date") else None
            if date_tuple is None:
                received_dt = dt.datetime.now(dt.timezone.utc)
            elif date_tuple.tzinfo is None:
                received_dt = date_tuple.replace(tzinfo=dt.timezone.utc)
            else:
                received_dt = date_tuple.astimezone(dt.timezone.utc)

            body_text = ""
            calendar_event: dict[str, Any] | None = None
            if parsed.is_multipart():
                for part in parsed.walk():
                    ctype = part.get_content_type().lower()
                    fname = (part.get_filename() or "").lower()
                    if (ctype in ("text/calendar", "application/ics") or fname.endswith(".ics")) and calendar_event is None:
                        ics_payload = part.get_payload(decode=True)
                        if isinstance(ics_payload, bytes):
                            ics_str = ics_payload.decode(part.get_content_charset() or "utf-8", errors="replace")
                            calendar_event = parse_ics_vevent(ics_str)
                            del ics_str
                    elif ctype == "text/plain" and not body_text:
                        payload = part.get_payload(decode=True)
                        if isinstance(payload, bytes):
                            body_text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
                    elif ctype == "text/html" and not body_text:
                        payload = part.get_payload(decode=True)
                        if isinstance(payload, bytes):
                            body_text = _strip_html(payload.decode(part.get_content_charset() or "utf-8", errors="replace"))
            else:
                ctype = parsed.get_content_type().lower()
                payload = parsed.get_payload(decode=True)
                if isinstance(payload, bytes):
                    raw_str = payload.decode(parsed.get_content_charset() or "utf-8", errors="replace")
                    if ctype in ("text/calendar", "application/ics"):
                        calendar_event = parse_ics_vevent(raw_str)
                    else:
                        body_text = _strip_html(raw_str) if ctype == "text/html" else raw_str
                    del raw_str

            if calendar_event and calendar_event.get("summaryText") and calendar_event["summaryText"] not in body_text:
                body_text = f"{body_text}\n{calendar_event['summaryText']}".strip()

            classified = classify_recruitment_email(
                from_header=from_hdr,
                subject=subject,
                body_text=body_text,
                known_companies=known_companies,
                list_id=list_id_hdr,
            )
            classified = _resolve_with_optional_tiebreak(
                classified,
                subject=subject,
                snippet=body_text[:900],
                known_companies=known_companies,
                worker_client=worker_client,
            )
            del body_text
            del raw_bytes
            del parsed

            if classified.classification != "ignore":
                event_payload = {
                    "mailConnectionId": conn_id,
                    "providerMessageId": f"imap-uid-{uid}",
                    "classification": classified.classification,
                    "detectedCompany": classified.detected_company,
                    "detectedRole": classified.detected_role,
                    "senderDomain": classified.sender_domain,
                    "classifierStage": classified.stage,
                    "classifierRuleId": classified.rule_id,
                    "summary": classified.summary,
                    "confidence": classified.confidence,
                    "receivedAtIso": received_dt.isoformat(),
                    "inboxUrl": inbox_url,
                    "rfcMessageId": rfc_message_id,
                }
                if calendar_event and classified.classification in ("interview_invite", "pre_screen", "coding_challenge"):
                    event_payload["scheduledAtIso"] = calendar_event["scheduledAtIso"]
                    event_payload["durationMinutes"] = calendar_event["durationMinutes"]
                events.append(event_payload)
            del calendar_event

    return {
        "connectionId": conn_id,
        "newSyncCursor": str(max_uid) if max_uid > 0 else mailbox.get("syncCursor"),
        "backfillCompleted": is_backfill,
        "events": events,
    }
