#!/usr/bin/env python3
"""Headless outbound-only background daemon for Applicant Dashboard (`server-stack`)."""

from __future__ import annotations

import json
import os
import pathlib
import signal
import sys
import subprocess
import time
from typing import Any

from hmac_client import WorkerSyncClient
from mail_sync import sync_gmail_mailbox, sync_imap_mailbox

STATUS_PATH = pathlib.Path(os.environ.get("DAEMON_STATUS_FILE", "/run/applicant-daemon/status.json"))
JOB_INGEST_INTERVAL_SECONDS = max(600, int(os.environ.get("JOB_INGEST_INTERVAL_SECONDS", "14400")))
JOB_INGEST_TIMEOUT_SECONDS = 1800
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


class JobIngestScheduler:
    """Run discovery separately so ATS requests and optional pandas never block mail sync."""
    def __init__(self, status_path: pathlib.Path) -> None:
        self.status_path = status_path
        self.process: subprocess.Popen | None = None
        self.started = 0.0
        self.next_run = 0.0
        self.last_error: str | None = None

    def tick(self) -> None:
        now = time.monotonic()
        if self.process is not None and self.process.poll() is not None:
            if self.process.returncode:
                self.last_error = "worker_failed"
            self.process = None
        if self.process is not None and now - self.started > JOB_INGEST_TIMEOUT_SECONDS:
            self.process.kill()
            self.process.wait()
            self.process = None
            self.last_error = "worker_timed_out"
        if self.process is None and now >= self.next_run:
            self.process = subprocess.Popen([sys.executable, str(pathlib.Path(__file__).with_name("job_ingest.py"))],
                env={**os.environ, "JOB_INGEST_STATUS_FILE": str(self.status_path)})
            self.started = now
            self.next_run = now + JOB_INGEST_INTERVAL_SECONDS
            self.last_error = None

    def status(self) -> dict[str, Any]:
        if self.last_error:
            return {"state": "degraded", "error": self.last_error}
        if self.process is not None:
            return {"state": "running"}
        try:
            return json.loads(self.status_path.read_text())
        except (OSError, ValueError):
            return {"state": "pending"}

    def close(self) -> None:
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()


def main() -> int:
    running = True

    def _handle_stop(_signum: int, _frame: Any) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    discovery = JobIngestScheduler(STATUS_PATH.with_name("job-ingest.json"))
    while running:
        worker_url = os.environ.get("APPLICANT_WORKER_URL", "").strip()
        sync_secret = os.environ.get("INTERNAL_SYNC_SECRET", "").strip()

        if not worker_url or len(sync_secret) < 32:
            write_health_status("idle_unconfigured")
        else:
            try:
                client = WorkerSyncClient(worker_url, sync_secret)
                discovery.tick()
                stats = run_mail_sync_tick(client)
                job_stats = discovery.status()
                detail: dict[str, Any] = {**stats, "job_ingest": job_stats, "jobspy_available": job_stats.get("jobspy_available", False)}
                write_health_status("ok", detail)
            except Exception as exc:
                print(f"[applicant-daemon] sync tick failed: {type(exc).__name__}", file=sys.stderr, flush=True)
                write_health_status("degraded", {"error": type(exc).__name__})

        deadline = time.monotonic() + POLL_INTERVAL_SECONDS
        while running and time.monotonic() < deadline:
            time.sleep(min(5.0, max(0.2, deadline - time.monotonic())))

    discovery.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
