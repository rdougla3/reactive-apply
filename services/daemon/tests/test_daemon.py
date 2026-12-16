import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classifier import classify_recruitment_email
from hmac_client import WorkerSyncClient, sign_internal_sync_request
from mail_sync import (
    _extract_gmail_calendar_event,
    build_gmail_inbox_url,
    build_imap_inbox_url,
    normalize_rfc_message_id,
    parse_ics_vevent,
    sync_gmail_mailbox,
)


class TestApplicantDaemon(unittest.TestCase):
    def test_hkdf_hmac_matches_typescript_webcrypto_vector(self) -> None:
        # Cross-verified against `@reactive-resume/utils/field-crypto` signInternalSyncRequest
        secret = "0123456789abcdef0123456789abcdef-master-key-a"
        body = '{"events":[{"applicationId":"app-1","toStatus":"applied"}]}'
        ts, sig = sign_internal_sync_request(body, secret, 1_796_750_000_000)
        self.assertEqual(ts, "1796750000000")
        self.assertEqual(sig, "68f2554436de0593fbdfca76aba1c5fe2abff618f0a2ffe97d2e57025a53930b")

    def test_classifier_detects_receipts_rejections_challenges_and_ignores_noise(self) -> None:
        receipt = classify_recruitment_email(
            from_header="Cloudflare Careers <no-reply@greenhouse.io>",
            subject="Thank you for applying to Cloudflare!",
            body_text="Hi Doug, We have received your application for the Systems Engineer position.",
            known_companies=["Cloudflare"],
        )
        self.assertEqual(receipt.classification, "application_received")
        self.assertEqual(receipt.detected_company, "Cloudflare")
        self.assertFalse(receipt.needs_tiebreak)

        rejection = classify_recruitment_email(
            from_header="Stripe Recruiting <no-reply@ashbyhq.com>",
            subject="Update on your Stripe application",
            body_text="Thank you for your time. Unfortunately, we have decided to move forward with other candidates.",
            known_companies=["Stripe"],
        )
        self.assertEqual(rejection.classification, "rejection")
        self.assertEqual(rejection.detected_company, "Stripe")

        challenge = classify_recruitment_email(
            from_header="Assessments <candidates@hackerrankforwork.com>",
            subject="Application for Distributed Systems Engineer at Oxide Computer",
            body_text="Please complete our online coding challenge within the next 5 days.",
            known_companies=["Oxide Computer"],
        )
        self.assertEqual(challenge.classification, "coding_challenge")
        self.assertEqual(challenge.detected_company, "Oxide Computer")

        prescreen = classify_recruitment_email(
            from_header="Dana Recruiter <dana@linear.app>",
            subject="Next steps for your application",
            body_text="We loved your background and would like to schedule a 30-minute recruiter screen this week.",
            known_companies=["Linear"],
        )
        self.assertEqual(prescreen.classification, "pre_screen")
        self.assertEqual(prescreen.detected_company, "Linear")

        noise = classify_recruitment_email(
            from_header="LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
            subject="15 new jobs matching Systems Engineer — Daily Job Alert",
            body_text="Unsubscribe from job alerts anytime.",
            known_companies=["Cloudflare"],
        )
        self.assertEqual(noise.classification, "ignore")

    def test_inbox_deep_links_for_gmail_and_imap_never_expose_body(self) -> None:
        msgid = normalize_rfc_message_id("  <CABc123+xyz@mail.gmail.com> (added comment) ")
        self.assertEqual(msgid, "CABc123+xyz@mail.gmail.com")

        gmail_thread = build_gmail_inbox_url("applicant@gmail.com", "193b4f0a12c", "193b4f0a999", msgid)
        self.assertEqual(
            gmail_thread,
            "https://mail.google.com/mail/?authuser=applicant%40gmail.com#all/193b4f0a12c",
        )

        gmail_msgid = build_gmail_inbox_url("applicant@gmail.com", None, None, msgid)
        self.assertEqual(
            gmail_msgid,
            "https://mail.google.com/mail/?authuser=applicant%40gmail.com#search/rfc822msgid%3ACABc123%2Bxyz%40mail.gmail.com",
        )

        imap_gmail = build_imap_inbox_url("imap.gmail.com", "applicant@gmail.com", msgid)
        self.assertEqual(
            imap_gmail,
            "https://mail.google.com/mail/?authuser=applicant%40gmail.com#search/rfc822msgid%3ACABc123%2Bxyz%40mail.gmail.com",
        )

        imap_fastmail = build_imap_inbox_url("imap.fastmail.com", "me@fastmail.com", "abc@fastmail.com")
        self.assertEqual(
            imap_fastmail,
            "https://app.fastmail.com/mail/search:msgid%3Aabc%40fastmail.com",
        )

        imap_generic = build_imap_inbox_url("mail.private-domain.test", "me@private-domain.test", "msg-42@private-domain.test")
        self.assertEqual(imap_generic, "message:%3Cmsg-42%40private-domain.test%3E")

    def test_parse_ics_vevent_handles_utc_tzid_windows_zones_and_cancellations(self) -> None:
        import base64

        utc_ics = "\r\n".join(
            [
                "BEGIN:VCALENDAR",
                "METHOD:REQUEST",
                "BEGIN:VEVENT",
                "SUMMARY:Technical Interview - Cloudflare",
                "DTSTART:20261215T183000Z",
                "DTEND:20261215T191500Z",
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        parsed_utc = parse_ics_vevent(utc_ics)
        assert parsed_utc is not None
        self.assertEqual(parsed_utc["scheduledAtIso"], "2026-12-15T18:30:00+00:00")
        self.assertEqual(parsed_utc["durationMinutes"], 45)
        self.assertEqual(parsed_utc["summaryText"], "Technical Interview - Cloudflare")

        # Folded TZID line with Windows timezone name ("Eastern Standard Time" -> UTC-5 in December)
        win_ics = "\r\n".join(
            [
                "BEGIN:VCALENDAR",
                "BEGIN:VEVENT",
                "DTSTART;TZID=Eastern Standard",
                " Time:20261216T100000",
                "DURATION:PT1H30M",
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        parsed_win = parse_ics_vevent(win_ics)
        assert parsed_win is not None
        self.assertEqual(parsed_win["scheduledAtIso"], "2026-12-16T15:00:00+00:00")
        self.assertEqual(parsed_win["durationMinutes"], 90)

        cancelled = utc_ics.replace("METHOD:REQUEST", "METHOD:CANCEL")
        self.assertIsNone(parse_ics_vevent(cancelled))

        all_day = "\r\n".join(
            [
                "BEGIN:VCALENDAR",
                "BEGIN:VEVENT",
                "DTSTART;VALUE=DATE:20261220",
                "END:VEVENT",
                "END:VCALENDAR",
            ]
        )
        self.assertIsNone(parse_ics_vevent(all_day))

        b64 = base64.urlsafe_b64encode(utc_ics.encode("utf-8")).decode("ascii").rstrip("=")
        gmail_payload = {
            "mimeType": "multipart/mixed",
            "parts": [
                {"mimeType": "text/calendar; method=REQUEST", "body": {"data": b64}},
            ],
        }
        extracted = _extract_gmail_calendar_event(gmail_payload)
        assert extracted is not None
        self.assertEqual(extracted["scheduledAtIso"], "2026-12-15T18:30:00+00:00")

    def test_gmail_initial_sync_keeps_monotonic_tip_history_id(self) -> None:
        import base64
        import io
        import json
        from unittest.mock import patch

        body_b64 = base64.urlsafe_b64encode(
            b"Thank you for applying to Cloudflare for the Systems Engineer position."
        ).decode("ascii")

        def fake_urlopen(req, timeout=15):  # noqa: ANN001, ARG001
            url = req.full_url
            if url == "https://oauth2.googleapis.com/token":
                payload = {"access_token": "synthetic-access-token"}
            elif url == "https://gmail.googleapis.com/gmail/v1/users/me/profile":
                payload = {"emailAddress": "applicant@gmail.com", "historyId": "25000"}
            elif url.startswith("https://gmail.googleapis.com/gmail/v1/users/me/messages?"):
                # Gmail returns newest first, oldest last
                payload = {"messages": [{"id": "msg-newest"}, {"id": "msg-oldest"}]}
            elif "/messages/msg-newest" in url:
                payload = {
                    "id": "msg-newest",
                    "threadId": "thr-new",
                    "historyId": "24900",
                    "labelIds": ["INBOX"],
                    "internalDate": "1797350000000",
                    "payload": {
                        "mimeType": "text/plain",
                        "headers": [
                            {"name": "From", "value": "Cloudflare Careers <no-reply@greenhouse.io>"},
                            {"name": "Subject", "value": "Thank you for applying to Cloudflare!"},
                        ],
                        "body": {"data": body_b64},
                    },
                }
            elif "/messages/msg-oldest" in url:
                payload = {
                    "id": "msg-oldest",
                    "threadId": "thr-old",
                    "historyId": "9500",
                    "labelIds": ["INBOX"],
                    "internalDate": "1796000000000",
                    "payload": {
                        "mimeType": "text/plain",
                        "headers": [
                            {"name": "From", "value": "News <digest@example.com>"},
                            {"name": "Subject", "value": "Weekly update"},
                        ],
                        "body": {"data": ""},
                    },
                }
            else:
                raise AssertionError(f"Unexpected URL: {url}")

            resp = io.BytesIO(json.dumps(payload).encode("utf-8"))
            resp. __enter__ = lambda s=resp: s  # type: ignore[attr-defined]
            resp.__exit__ = lambda *args: False  # type: ignore[attr-defined]
            return resp

        worker = WorkerSyncClient("https://applicant.example.test", "0123456789abcdef0123456789abcdef-secret")
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            batch = sync_gmail_mailbox(
                {
                    "connectionId": "conn-1",
                    "email": "applicant@gmail.com",
                    "credentials": {"refreshToken": "synthetic-refresh"},
                    "googleClientId": "synthetic-client-id",
                    "googleClientSecret": "synthetic-client-secret",
                    "syncCursor": None,
                    "lookbackDays": 30,
                    "isBackfill": True,
                    "knownTargets": [{"company": "Cloudflare"}],
                },
                worker,
            )

        self.assertEqual(batch["newSyncCursor"], "25000")
        self.assertTrue(batch["backfillCompleted"])
        self.assertEqual(len(batch["events"]), 1)
        self.assertEqual(batch["events"][0]["detectedCompany"], "Cloudflare")

    def test_gmail_history_sync_paginates_skips_drafts_and_ignores_deleted_404_messages(self) -> None:
        import base64
        import email.message
        import io
        import json
        import urllib.error
        from unittest.mock import patch

        body_b64 = base64.urlsafe_b64encode(
            b"We received your application to Linear for the Product Engineer role."
        ).decode("ascii")

        def fake_urlopen(req, timeout=15):  # noqa: ANN001, ARG001
            url = req.full_url
            if url == "https://oauth2.googleapis.com/token":
                payload = {"access_token": "synthetic-access-token"}
            elif url.startswith("https://gmail.googleapis.com/gmail/v1/users/me/history?"):
                if "pageToken=page-2" in url:
                    payload = {
                        "historyId": "25100",
                        "history": [
                            {"messagesAdded": [{"message": {"id": "msg-valid", "labelIds": ["INBOX"]}}]},
                        ],
                    }
                else:
                    payload = {
                        "historyId": "25100",
                        "nextPageToken": "page-2",
                        "history": [
                            {
                                "messagesAdded": [
                                    {"message": {"id": "msg-draft", "labelIds": ["DRAFT"]}},
                                    {"message": {"id": "msg-deleted", "labelIds": ["INBOX"]}},
                                ]
                            }
                        ],
                    }
            elif "/messages/msg-deleted" in url:
                raise urllib.error.HTTPError(
                    url, 404, "Not Found", email.message.Message(), io.BytesIO(b'{"error":{"code":404}}')
                )
            elif "/messages/msg-valid" in url:
                payload = {
                    "id": "msg-valid",
                    "threadId": "thr-linear",
                    "historyId": "25099",
                    "labelIds": ["INBOX"],
                    "internalDate": "1797360000000",
                    "payload": {
                        "mimeType": "text/plain",
                        "headers": [
                            {"name": "From", "value": "Linear <no-reply@ashbyhq.com>"},
                            {"name": "Subject", "value": "Application received - Linear"},
                        ],
                        "body": {"data": body_b64},
                    },
                }
            else:
                raise AssertionError(f"Unexpected URL: {url}")

            resp = io.BytesIO(json.dumps(payload).encode("utf-8"))
            resp.__enter__ = lambda s=resp: s  # type: ignore[attr-defined]
            resp.__exit__ = lambda *args: False  # type: ignore[attr-defined]
            return resp

        worker = WorkerSyncClient("https://applicant.example.test", "0123456789abcdef0123456789abcdef-secret")
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            batch = sync_gmail_mailbox(
                {
                    "connectionId": "conn-1",
                    "email": "applicant@gmail.com",
                    "credentials": {"refreshToken": "synthetic-refresh"},
                    "googleClientId": "synthetic-client-id",
                    "googleClientSecret": "synthetic-client-secret",
                    "syncCursor": "25000",
                    "lookbackDays": 7,
                    "isBackfill": False,
                    "knownTargets": [{"company": "Linear"}],
                },
                worker,
            )

        self.assertEqual(batch["newSyncCursor"], "25100")
        self.assertNotIn("syncError", batch)
        self.assertEqual(len(batch["events"]), 1)
        self.assertEqual(batch["events"][0]["providerMessageId"], "msg-valid")

    def test_gmail_oauth_refresh_distinguishes_invalid_grant_from_transient_503(self) -> None:
        import email.message
        import io
        import urllib.error
        from unittest.mock import patch

        worker = WorkerSyncClient("https://applicant.example.test", "0123456789abcdef0123456789abcdef-secret")
        mailbox = {
            "connectionId": "conn-1",
            "credentials": {"refreshToken": "synthetic-refresh"},
            "googleClientId": "synthetic-client-id",
            "googleClientSecret": "synthetic-client-secret",
        }

        def fail_invalid_grant(req, timeout=15):  # noqa: ANN001, ARG001
            raise urllib.error.HTTPError(
                req.full_url,
                400,
                "Bad Request",
                email.message.Message(),
                io.BytesIO(b'{"error":"invalid_grant","error_description":"Token has been expired or revoked."}'),
            )

        with patch("urllib.request.urlopen", side_effect=fail_invalid_grant):
            revoked = sync_gmail_mailbox(mailbox, worker)
        self.assertTrue(revoked["reauthRequired"])
        self.assertEqual(revoked["syncError"], "Gmail token refresh failed (HTTP 400: invalid_grant)")

        def fail_503(req, timeout=15):  # noqa: ANN001, ARG001
            raise urllib.error.HTTPError(
                req.full_url, 503, "Service Unavailable", email.message.Message(), io.BytesIO(b"unavailable")
            )

        with patch("urllib.request.urlopen", side_effect=fail_503):
            transient = sync_gmail_mailbox(mailbox, worker)
        self.assertFalse(transient["reauthRequired"])
        self.assertEqual(transient["syncError"], "Gmail token refresh failed (HTTP 503)")


if __name__ == "__main__":
    unittest.main()
