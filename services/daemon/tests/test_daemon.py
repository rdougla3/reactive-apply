import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from classifier import classify_recruitment_email
from hmac_client import sign_internal_sync_request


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


if __name__ == "__main__":
    unittest.main()
