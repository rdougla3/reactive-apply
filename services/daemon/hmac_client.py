"""HKDF-SHA256 + HMAC-SHA256 client matching `@reactive-resume/utils/field-crypto` byte-for-byte."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import secrets
import urllib.error
import urllib.request
from typing import Any

HKDF_SALT = b"applicant.observalabs.link:hkdf-salt:v1"
INFO_INTERNAL_SYNC = b"applicant:internal-sync-hmac:v1"
USER_AGENT = "ReactiveApplyDaemon/1.0"


def _hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int = 32) -> bytes:
    """RFC 5869 HKDF-SHA256 matching WebCrypto `crypto.subtle.deriveKey`."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    okm = bytearray()
    previous = b""
    counter = 1
    while len(okm) < length:
        previous = hmac.new(prk, previous + info + bytes([counter]), hashlib.sha256).digest()
        okm.extend(previous)
        counter += 1
    return bytes(okm[:length])


def sign_internal_sync_request(
    body: str,
    sync_secret: str,
    timestamp_ms: int | None = None,
) -> tuple[str, str]:
    """Produces `(timestamp_str, hex_signature)` identical to TypeScript `signInternalSyncRequest`."""
    trimmed = sync_secret.strip()
    if len(trimmed) < 32:
        raise ValueError("INTERNAL_SYNC_SECRET must be at least 32 characters")
    ts_str = str(int(time.time() * 1000) if timestamp_ms is None else int(timestamp_ms))
    derived_key = _hkdf_sha256(trimmed.encode("utf-8"), HKDF_SALT, INFO_INTERNAL_SYNC, 32)
    message = f"{ts_str}.{body}".encode("utf-8")
    signature = hmac.new(derived_key, message, hashlib.sha256).hexdigest()
    return ts_str, signature


class WorkerSyncClient:
    """Outbound-only mutual-HMAC HTTPS client for `/api/internal/sync/*`."""

    def __init__(self, worker_base_url: str, sync_secret: str, timeout_seconds: float = 20.0) -> None:
        self.base_url = worker_base_url.rstrip("/")
        self.sync_secret = sync_secret.strip()
        self.timeout_seconds = timeout_seconds

    def _request_json(self, method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        body_str = "" if payload is None else json.dumps(payload, separators=(",", ":"))
        nonce = secrets.token_hex(16) if path in {"/api/internal/sync/job-queries", "/api/internal/sync/jobs"} else None
        signing_body = body_str if nonce is None else f"v2\n{method}\n{path}\n{nonce}\n{hashlib.sha256(body_str.encode('utf-8')).hexdigest()}"
        timestamp, signature = sign_internal_sync_request(signing_body, self.sync_secret)
        headers = {
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
            "X-Sync-Timestamp": timestamp,
            "X-Sync-Signature": signature,
        }
        if nonce is not None:
            headers["X-Sync-Nonce"] = nonce
        data_bytes: bytes | None = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data_bytes = body_str.encode("utf-8")

        req = urllib.request.Request(f"{self.base_url}{path}", data=data_bytes, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}

    def fetch_due_mailboxes(self) -> list[dict[str, Any]]:
        res = self._request_json("GET", "/api/internal/sync/mailboxes")
        mailboxes = res.get("mailboxes")
        return mailboxes if isinstance(mailboxes, list) else []

    def classify_tiebreak(
        self,
        *,
        subject: str,
        from_domain: str,
        snippet: str,
        known_companies: list[str],
    ) -> dict[str, Any]:
        return self._request_json(
            "POST",
            "/api/internal/sync/classify-tiebreak",
            {
                "subject": subject[:400],
                "fromDomain": from_domain[:200],
                "snippet": snippet[:1200],
                "knownCompanies": known_companies[:50],
            },
        )

    def submit_mail_events(self, batch_payload: dict[str, Any]) -> dict[str, Any]:
        return self._request_json("POST", "/api/internal/sync/mail-events", batch_payload)

    def fetch_job_queries(self) -> dict[str, Any]:
        return self._request_json("GET", "/api/internal/sync/job-queries")

    def submit_jobs_batch(self, postings: list[dict[str, Any]], **metadata: Any) -> dict[str, Any]:
        return self._request_json("POST", "/api/internal/sync/jobs", {"postings": postings, **metadata})
