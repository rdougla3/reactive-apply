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

from classifier import ClassificationResult, classify_recruitment_email
from hmac_client import WorkerSyncClient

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
        if tb.get("available") and tb_class in {
            "application_received",
            "rejection",
            "pre_screen",
            "coding_challenge",
            "interview_invite",
            "ignore",
        }:
            return ClassificationResult(
                classification=tb_class,
                detected_company=tb.get("company") or result.detected_company,
                detected_role=tb.get("role") or result.detected_role,
                sender_domain=result.sender_domain,
                summary=tb.get("summary") or result.summary,
                confidence=int(tb.get("confidence") or result.confidence),
                needs_tiebreak=False,
            )
    except Exception:
        pass
    return result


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
        is_revoked = exc.code in (400, 401)
        return {
            "connectionId": conn_id,
            "reauthRequired": is_revoked,
            "syncError": f"Gmail token refresh failed (HTTP {exc.code})",
            "events": [],
        }

    access_token = token_json.get("access_token")
    if not access_token:
        return {"connectionId": conn_id, "reauthRequired": True, "syncError": "Empty access token", "events": []}

    auth_headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/json"}
    known_companies = [t["company"] for t in (mailbox.get("knownTargets") or []) if t.get("company")]
    lookback_days = int(mailbox.get("lookbackDays") or 7)
    is_backfill = bool(mailbox.get("isBackfill"))
    sync_cursor = mailbox.get("syncCursor")

    message_ids: list[str] = []
    latest_history_id: str | None = sync_cursor

    if sync_cursor and not is_backfill:
        hist_url = (
            "https://gmail.googleapis.com/gmail/v1/users/me/history?"
            + urllib.parse.urlencode({"startHistoryId": sync_cursor, "historyTypes": "messageAdded", "maxResults": "100"})
        )
        try:
            req = urllib.request.Request(hist_url, headers=auth_headers)
            with urllib.request.urlopen(req, timeout=15) as resp:
                hist_data = json.loads(resp.read().decode("utf-8"))
            latest_history_id = str(hist_data.get("historyId") or sync_cursor)
            for record in hist_data.get("history") or []:
                for added in record.get("messagesAdded") or []:
                    msg_id = (added.get("message") or {}).get("id")
                    if msg_id:
                        message_ids.append(msg_id)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                sync_cursor = None  # Expired Gmail historyId -> fall back to bounded date query
            else:
                raise

    if not sync_cursor or is_backfill:
        after_epoch = int((dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=lookback_days)).timestamp())
        query = f"after:{after_epoch} {GMAIL_RECRUITMENT_QUERY}"
        list_url = "https://gmail.googleapis.com/gmail/v1/users/me/messages?" + urllib.parse.urlencode(
            {"q": query, "maxResults": "50"}
        )
        req = urllib.request.Request(list_url, headers=auth_headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            list_data = json.loads(resp.read().decode("utf-8"))
        for item in list_data.get("messages") or []:
            if item.get("id"):
                message_ids.append(item["id"])

    events: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for msg_id in message_ids[:50]:
        if msg_id in seen_ids:
            continue
        seen_ids.add(msg_id)

        msg_url = f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{urllib.parse.quote(msg_id)}?format=full"
        req = urllib.request.Request(msg_url, headers=auth_headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            msg_json = json.loads(resp.read().decode("utf-8"))

        if msg_json.get("historyId"):
            latest_history_id = str(msg_json["historyId"])

        headers_list = (msg_json.get("payload") or {}).get("headers") or []
        header_map = {str(h.get("name", "")).lower(): str(h.get("value", "")) for h in headers_list}
        subject = header_map.get("subject", "")
        from_hdr = header_map.get("from", "")
        internal_ms = int(msg_json.get("internalDate") or int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000))
        received_iso = dt.datetime.fromtimestamp(internal_ms / 1000.0, tz=dt.timezone.utc).isoformat()

        body_text = _extract_gmail_body(msg_json.get("payload") or {}) or str(msg_json.get("snippet") or "")
        classified = classify_recruitment_email(
            from_header=from_hdr,
            subject=subject,
            body_text=body_text,
            known_companies=known_companies,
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
            events.append(
                {
                    "mailConnectionId": conn_id,
                    "providerMessageId": msg_id,
                    "classification": classified.classification,
                    "detectedCompany": classified.detected_company,
                    "detectedRole": classified.detected_role,
                    "senderDomain": classified.sender_domain,
                    "summary": classified.summary,
                    "confidence": classified.confidence,
                    "receivedAtIso": received_iso,
                }
            )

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
            date_tuple = email.utils.parsedate_to_datetime(parsed.get("Date") or "") if parsed.get("Date") else None
            if date_tuple is None:
                received_dt = dt.datetime.now(dt.timezone.utc)
            elif date_tuple.tzinfo is None:
                received_dt = date_tuple.replace(tzinfo=dt.timezone.utc)
            else:
                received_dt = date_tuple.astimezone(dt.timezone.utc)

            body_text = ""
            if parsed.is_multipart():
                for part in parsed.walk():
                    ctype = part.get_content_type()
                    if ctype == "text/plain":
                        payload = part.get_payload(decode=True)
                        if isinstance(payload, bytes):
                            body_text = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
                            break
                    elif ctype == "text/html" and not body_text:
                        payload = part.get_payload(decode=True)
                        if isinstance(payload, bytes):
                            body_text = _strip_html(payload.decode(part.get_content_charset() or "utf-8", errors="replace"))
            else:
                payload = parsed.get_payload(decode=True)
                if isinstance(payload, bytes):
                    raw_str = payload.decode(parsed.get_content_charset() or "utf-8", errors="replace")
                    body_text = _strip_html(raw_str) if parsed.get_content_type() == "text/html" else raw_str

            classified = classify_recruitment_email(
                from_header=from_hdr,
                subject=subject,
                body_text=body_text,
                known_companies=known_companies,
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
                events.append(
                    {
                        "mailConnectionId": conn_id,
                        "providerMessageId": f"imap-uid-{uid}",
                        "classification": classified.classification,
                        "detectedCompany": classified.detected_company,
                        "detectedRole": classified.detected_role,
                        "senderDomain": classified.sender_domain,
                        "summary": classified.summary,
                        "confidence": classified.confidence,
                        "receivedAtIso": received_dt.isoformat(),
                    }
                )

    return {
        "connectionId": conn_id,
        "newSyncCursor": str(max_uid) if max_uid > 0 else mailbox.get("syncCursor"),
        "backfillCompleted": is_backfill,
        "events": events,
    }
