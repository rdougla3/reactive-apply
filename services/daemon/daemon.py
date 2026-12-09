#!/usr/bin/env python3
"""Headless outbound-only background daemon for Applicant Dashboard (`server-stack`)."""

from __future__ import annotations

import json
import os
import pathlib
import signal
import sys
import time
from typing import Any

from hmac_client import WorkerSyncClient
from mail_sync import sync_gmail_mailbox, sync_imap_mailbox

STATUS_PATH = pathlib.Path(os.environ.get("DAEMON_STATUS_FILE", "/run/applicant-daemon/status.json"))
POLL_INTERVAL_SECONDS = max(60, int(os.environ.get("MAIL_SYNC_INTERVAL_SECONDS", "600")))


def write_health_status(state: str, detail: dict[str, Any] | None = None) -> None:
    try:
        STATUS_PATH.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATUS_PATH.with_suffix(".tmp")
        payload = {"state": state, "checked_at": time.time(), **(detail or {})}
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        tmp.replace(STATUS_PATH)
    except OSError:
        pass


def run_mail_sync_tick(client: WorkerSyncClient) -> dict[str, int]:
    mailboxes = client.fetch_due_mailboxes()
    synced = 0
    events_sent = 0
    for mailbox in mailboxes:
        conn_id = str(mailbox.get("connectionId") or "")
        provider = mailbox.get("provider")
        try:
            if provider == "gmail":
                batch = sync_gmail_mailbox(mailbox, client)
            elif provider == "imap":
                batch = sync_imap_mailbox(mailbox, client)
            else:
                continue
        except Exception as exc:
            batch = {
                "connectionId": conn_id,
                "syncError": f"{type(exc).__name__}: {str(exc)[:200]}",
                "events": [],
            }
        client.submit_mail_events(batch)
        synced += 1
        events_sent += len(batch.get("events") or [])
    return {"mailboxes": synced, "events": events_sent}


def main() -> int:
    running = True

    def _handle_stop(_signum: int, _frame: Any) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    while running:
        worker_url = os.environ.get("APPLICANT_WORKER_URL", "").strip()
        sync_secret = os.environ.get("INTERNAL_SYNC_SECRET", "").strip()

        if not worker_url or len(sync_secret) < 32:
            write_health_status("idle_unconfigured")
        else:
            try:
                client = WorkerSyncClient(worker_url, sync_secret)
                stats = run_mail_sync_tick(client)
                write_health_status("ok", stats)
            except Exception as exc:
                print(f"[applicant-daemon] sync tick failed: {type(exc).__name__}", file=sys.stderr, flush=True)
                write_health_status("degraded", {"error": type(exc).__name__})

        deadline = time.monotonic() + POLL_INTERVAL_SECONDS
        while running and time.monotonic() < deadline:
            time.sleep(min(5.0, max(0.2, deadline - time.monotonic())))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
