import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classifier import ClassificationResult, classify_recruitment_email, extract_registrable_domain_root
from hmac_client import WorkerSyncClient, sign_internal_sync_request
from mail_sync import (
    _extract_gmail_calendar_event,
    _resolve_with_optional_tiebreak,
    _should_skip_gmail_labels,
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

    def test_classifier_rejects_non_job_false_positives_and_resolves_receipt_vs_prescreen(self) -> None:
        non_job_cases = [
            # Auto service promotion with "schedule" + "availability"
            {
                "from_header": '"Auto Care Shop" <promo@satsemail.com>',
                "subject": "Road trip this week? $69.99 full synthetic + FREE safety check",
                "body_text": "SCHEDULE AN APPOINTMENT CALL YOUR LOCAL SHOP. Limited holiday availability.",
            },
            # Rent payment reminder mentioning fee "assessment"
            {
                "from_header": '"Flex Billing" <notify@updates.getflex.com>',
                "subject": "Reminder: Rent is coming due soon",
                "body_text": "Act quickly for a new option to pay rent before late fee assessment. Unsubscribe.",
            },
            # Car rental discount promo with "availability"
            {
                "from_header": "SIXT <info@e.sixt.com>",
                "subject": "2027. Up to 27% off. Fresh year, fresh ride?",
                "body_text": "Unlock savings and exclusive rewards. Subject to vehicle availability.",
            },
            # Customer support / survey reply with "availability"
            {
                "from_header": "Web Experience <web.experience@mouser.com>",
                "subject": "Re: Customer Akamai Form",
                "body_text": "Thank you for taking the time to complete our survey regarding site availability.",
            },
            # Credit card "invited to apply" solicitation
            {
                "from_header": "PayPal <noreply@news.paypal.com>",
                "subject": "Confirmed: You’ve been Invited to apply for a Cashback Mastercard®",
                "body_text": "Earn up to 3% cash back. By applying, your credit application has no score impact if declined.",
            },
            # Membership newsletter containing grant application / thank you for your interest copy
            {
                "from_header": "AMA Publications <ama-publications@modelaircraft.org>",
                "subject": "Flying Site Improvement Grants and Seasonal Updates",
                "body_text": (
                    "Your weekly newsletter about model aviation. View this message as a webpage. "
                    "Thank you for your interest! Grant application submitted before Friday will be considered."
                ),
            },
            # Account security alert with "You received this email..." footer
            {
                "from_header": "Google <no-reply@accounts.google.com>",
                "subject": "Security alert",
                "body_text": (
                    "A new sign-in on Linux. We noticed a new sign-in to your Google Account. "
                    "You received this email to let you know about important changes."
                ),
            },
            # Apartment maintenance work order with "received" + "team will review"
            {
                "from_header": "Property Management <no-reply@rentcafe.com>",
                "subject": "Work Order Pending Review",
                "body_text": "We want to confirm that we received your work order request. Our maintenance team will review it.",
            },
            # Apartment maintenance submission & completion with "received" + "submitted"
            {
                "from_header": "<cdr@yardi.com>",
                "subject": "We Received your Maintenance Request",
                "body_text": "Thank you for contacting the maintenance team. We received the maintenance request you submitted.",
            },
            {
                "from_header": "<office@cwsapartments.com>",
                "subject": "Maintenance Request Complete",
                "body_text": "A member of our maintenance team addressed the maintenance request you submitted. Closing request.",
            },
            # Autopay setup confirmation with "received", "submitted", "schedule"
            {
                "from_header": "Resident Portal <no-reply@rentcafe.com>",
                "subject": "Auto-payment Confirmation",
                "body_text": "Thank you for setting up AutoPay and establishing an automatic monthly payment schedule.",
            },
        ]
        for case in non_job_cases:
            res = classify_recruitment_email(
                from_header=case["from_header"],
                subject=case["subject"],
                body_text=case["body_text"],
                known_companies=["Cloudflare", "Cisco", "Google"],
            )
            self.assertEqual(res.classification, "ignore", f"Expected ignore for {case['subject']!r}, got {res}")

        # Cisco receipt with "Next Steps for Your Application" subject must be application_received, not pre_screen
        cisco_receipt = classify_recruitment_email(
            from_header="Cisco <hiring@jobalerts.cisco.com>",
            subject="Your Cisco Journey Begins Here – Next Steps for Your Application",
            body_text=(
                "Thank you for taking the first step towards a career at Cisco by applying! "
                "Our recruiting team is reviewing your application and will reach out if there is a match."
            ),
            known_companies=["Cisco"],
        )
        self.assertEqual(cisco_receipt.classification, "application_received")
        self.assertEqual(cisco_receipt.detected_company, "Cisco")
        self.assertEqual(cisco_receipt.stage, "ats_rule")

        # Cloudflare receipts extract exact role from subject/body and stay application_received even if hiring stages are described
        cf_receipt = classify_recruitment_email(
            from_header="no-reply@cloudflare.com",
            subject="Cloudflare Recruiting | Application Received - Vulnerability Defense Software Engineer, Cloudforce One",
            body_text=(
                "Thank you for applying to Cloudflare, we wanted to let you know that we have received your application "
                "for the Vulnerability Defense Software Engineer, Cloudforce One position! "
                "Our hiring team will review your application and share next steps in your application, such as a recruiter screen."
            ),
            known_companies=["Cloudflare"],
        )
        self.assertEqual(cf_receipt.classification, "application_received")
        self.assertEqual(cf_receipt.detected_company, "Cloudflare")
        self.assertEqual(cf_receipt.detected_role, "Vulnerability Defense Software Engineer, Cloudforce One")
        self.assertEqual(cf_receipt.stage, "ats_rule")

        # Registrable domain helper strips mail subdomains instead of returning "E", "News", "Updates", "Accounts", "Jobalerts"
        self.assertEqual(extract_registrable_domain_root("jobalerts.cisco.com"), "cisco")
        self.assertEqual(extract_registrable_domain_root("e.sixt.com"), "sixt")
        self.assertEqual(extract_registrable_domain_root("news.paypal.com"), "paypal")
        self.assertEqual(extract_registrable_domain_root("updates.getflex.com"), "getflex")
        self.assertEqual(extract_registrable_domain_root("accounts.google.com"), "google")
        self.assertEqual(extract_registrable_domain_root("careers.deliveroo.co.uk"), "deliveroo")

    def test_gmail_label_skip_and_unavailable_tiebreak_fallback(self) -> None:
        from unittest.mock import MagicMock

        self.assertTrue(_should_skip_gmail_labels(["INBOX", "CATEGORY_PROMOTIONS"]))
        self.assertTrue(_should_skip_gmail_labels(["INBOX", "CATEGORY_SOCIAL"]))
        self.assertTrue(_should_skip_gmail_labels(["INBOX", "CATEGORY_FORUMS"]))
        self.assertTrue(_should_skip_gmail_labels(["SPAM"]))
        self.assertTrue(_should_skip_gmail_labels(["TRASH"]))
        self.assertFalse(_should_skip_gmail_labels(["INBOX", "CATEGORY_UPDATES"]))
        self.assertFalse(_should_skip_gmail_labels(["INBOX", "CATEGORY_PERSONAL"]))

        uncertain = ClassificationResult(
            classification="application_received",
            detected_company="Acme",
            detected_role=None,
            sender_domain="acme.example",
            summary="Application confirmation received — Acme",
            confidence=64,
            needs_tiebreak=True,
            stage="heuristic",
            rule_id="stage2_logodds_application_received",
        )
        worker = MagicMock(spec=WorkerSyncClient)
        worker.classify_tiebreak.return_value = {
            "classification": "ignore",
            "company": None,
            "role": None,
            "summary": None,
            "confidence": 0,
            "available": False,
        }
        resolved = _resolve_with_optional_tiebreak(
            uncertain,
            subject="Acme",
            snippet="Your application",
            known_companies=[],
            worker_client=worker,
        )
        self.assertEqual(resolved.classification, "ignore")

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
