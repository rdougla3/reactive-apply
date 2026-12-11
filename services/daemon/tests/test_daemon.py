import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classifier import classify_recruitment_email
from hmac_client import sign_internal_sync_request
from mail_sync import (
    _extract_gmail_calendar_event,
    build_gmail_inbox_url,
    build_imap_inbox_url,
    normalize_rfc_message_id,
    parse_ics_vevent,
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


if __name__ == "__main__":
    unittest.main()
