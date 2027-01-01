import type { CandidateApplicationForMatch } from "./internal-sync";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.observalabs.link",
		AUTH_SECRET: "0123456789abcdef0123456789abcdef-auth-secret",
		ENCRYPTION_SECRET: "fedcba9876543210fedcba9876543210-enc-secret",
		GOOGLE_CLIENT_ID: "173706437502-qmfqv95el0qduobpus4eclq5vfni9t2s.apps.googleusercontent.com",
		GOOGLE_CLIENT_SECRET: "synthetic-google-secret",
		FLAG_DISABLE_GMAIL_CONNECT: false,
		GMAIL_ALLOWED_EMAILS: [],
	},
}));

import {
	computeApplicationTransition,
	extractRegistrableDomainRoot,
	matchEmailToApplication,
	normalizeCompanySlug,
	sanitizeInboxUrl,
	sanitizeRfcMessageId,
} from "./internal-sync";
import { decodeGmailOAuthState, encodeGmailOAuthState, mailSyncService } from "./service";

describe("mailSyncService & Draft->Applied transition engine", () => {
	it("creates signed incremental gmail.readonly OAuth URLs and verifies anti-CSRF state round-trip", async () => {
		const { url } = await mailSyncService.createGmailConnectUrl({
			userId: "user-1",
			userEmail: "doug@observalabs.link",
			lookbackDays: 30,
		});

		const parsed = new URL(url);
		expect(parsed.origin).toBe("https://accounts.google.com");
		expect(parsed.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/gmail.readonly");
		expect(parsed.searchParams.get("access_type")).toBe("offline");
		expect(parsed.searchParams.get("redirect_uri")).toBe("https://applicant.observalabs.link/api/mail/gmail/callback");

		const state = parsed.searchParams.get("state") ?? "";
		const decoded = await decodeGmailOAuthState(state);
		expect(decoded.userId).toBe("user-1");
		expect(decoded.lookbackDays).toBe(30);

		const expiredState = await encodeGmailOAuthState({ userId: "user-1", lookbackDays: 7, nonce: "n1" }, 1_000_000);
		await expect(decodeGmailOAuthState(expiredState, 1_000_000 + 20 * 60 * 1000)).rejects.toThrow(
			/expired or invalid/i,
		);
	});

	it("rejects OAuth state created for a different browser account before exchanging credentials", async () => {
		const state = await encodeGmailOAuthState({ userId: "alice", lookbackDays: 7, nonce: "synthetic" });
		const fetchImpl = vi.fn<typeof fetch>();
		await expect(
			mailSyncService.completeGmailOAuthCallback({ code: "synthetic", state, expectedUserId: "bob", fetchImpl }),
		).rejects.toThrow(/Account changed/);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("promotes Studio Draft ('saved') to 'applied' on receipt email and surfaces unmatched quick-applies", () => {
		expect(normalizeCompanySlug("Cloudflare, Inc.")).toBe("cloudflare");

		const candidates: CandidateApplicationForMatch[] = [
			{
				id: "draft-cf",
				company: "Cloudflare, Inc.",
				role: "Systems Engineer",
				status: "saved",
				sourceUrl: "https://boards.greenhouse.io/cloudflare/jobs/1",
				updatedAt: new Date("2026-12-08T12:00:00Z"),
			},
			{
				id: "applied-stripe",
				company: "Stripe",
				role: "Backend Engineer",
				status: "applied",
				sourceUrl: null,
				updatedAt: new Date("2026-12-07T12:00:00Z"),
			},
		];

		// 1. Receipt email matching a Draft -> promotes saved -> applied
		const matchedDraft = matchEmailToApplication(candidates, {
			classification: "application_received",
			detectedCompany: "Cloudflare",
			detectedRole: "Systems Engineer",
			senderDomain: "greenhouse.io",
		});
		expect(matchedDraft?.id).toBe("draft-cf");
		const draftPromotion = computeApplicationTransition(matchedDraft, {
			classification: "application_received",
			detectedCompany: "Cloudflare",
			summary: "Thank you for applying to Cloudflare",
		});
		expect(draftPromotion).toMatchObject({
			kind: "update_application",
			nextStatus: "applied",
			setSubmittedAt: true,
			isInquiryAlert: false,
		});

		// 2. Unmatched receipt email (quick-apply with no Studio Draft) -> unmatched_receipt confirmation prompt
		const unmatched = matchEmailToApplication(candidates, {
			classification: "application_received",
			detectedCompany: "Linear",
			detectedRole: "Product Engineer",
			senderDomain: "ashbyhq.com",
		});
		expect(unmatched).toBeNull();
		expect(
			computeApplicationTransition(unmatched, {
				classification: "application_received",
				detectedCompany: "Linear",
				summary: "Application received",
			}),
		).toEqual({ kind: "unmatched_receipt" });

		// 3. Coding challenge inquiry -> moves Stripe to screening and triggers inquiry alert
		const matchedStripe = matchEmailToApplication(candidates, {
			classification: "coding_challenge",
			detectedCompany: "Stripe",
			detectedRole: "Backend Engineer",
			senderDomain: "hackerrank.com",
		});
		expect(matchedStripe?.id).toBe("applied-stripe");
		expect(
			computeApplicationTransition(matchedStripe, {
				classification: "coding_challenge",
				detectedCompany: "Stripe",
				summary: "Complete HackerRank challenge within 5 days",
			}),
		).toMatchObject({
			kind: "update_application",
			nextStatus: "screening",
			isInquiryAlert: true,
		});

		// 4. Rejection email -> closes as not-selected without inquiry alert
		expect(
			computeApplicationTransition(matchedStripe, {
				classification: "rejection",
				detectedCompany: "Stripe",
				summary: "Decided not to move forward",
			}),
		).toMatchObject({
			kind: "update_application",
			nextStatus: "closed",
			closedReason: "not-selected",
			isInquiryAlert: false,
		});
	});

	it("separates distinct roles at the same employer and strips mail subdomains when matching", () => {
		expect(extractRegistrableDomainRoot("jobalerts.cisco.com")).toBe("cisco");
		expect(extractRegistrableDomainRoot("news.paypal.com")).toBe("paypal");
		expect(extractRegistrableDomainRoot("e.sixt.com")).toBe("sixt");
		expect(extractRegistrableDomainRoot("careers.deliveroo.co.uk")).toBe("deliveroo");

		const candidates: CandidateApplicationForMatch[] = [
			{
				id: "cf-systems-applied",
				company: "Cloudflare",
				role: "Systems Engineer",
				status: "applied",
				sourceUrl: null,
				updatedAt: new Date("2026-12-14T12:00:00Z"),
			},
			{
				id: "cisco-ai-draft",
				company: "Cisco",
				role: "Software Engineer - AI Platform",
				status: "saved",
				sourceUrl: null,
				updatedAt: new Date("2026-12-18T12:00:00Z"),
			},
		];

		// Disjoint role at Cloudflare ("Network Engineer" vs "Systems Engineer") must not collide with Systems Engineer
		const networkReceipt = matchEmailToApplication(candidates, {
			classification: "application_received",
			detectedCompany: "Cloudflare",
			detectedRole: "Network Engineer",
			senderDomain: "cloudflare.com",
		});
		expect(networkReceipt).toBeNull();
		expect(
			computeApplicationTransition(networkReceipt, {
				classification: "application_received",
				detectedCompany: "Cloudflare",
				summary: "Application Received - Network Engineer",
			}),
		).toEqual({ kind: "unmatched_receipt" });

		// Distinct scoped specialty receipt ("Senior Systems Engineer, AI Gateway") when "Systems Engineer" is already applied
		// surfaces as a new unmatched receipt instead of silently swallowing onto Systems Engineer
		const aiGatewayReceipt = matchEmailToApplication(candidates, {
			classification: "application_received",
			detectedCompany: "Cloudflare",
			detectedRole: "Senior Systems Engineer, AI Gateway",
			senderDomain: "cloudflare.com",
		});
		expect(aiGatewayReceipt).toBeNull();

		// Subdomain sender `jobalerts.cisco.com` matches Cisco draft cleanly even if detectedCompany is omitted
		const ciscoMatch = matchEmailToApplication(candidates, {
			classification: "application_received",
			detectedCompany: null,
			detectedRole: "Software Engineer - AI Platform",
			senderDomain: "jobalerts.cisco.com",
		});
		expect(ciscoMatch?.id).toBe("cisco-ai-draft");
	});

	it("accepts only HTTPS and RFC-2392 message: inbox links and strips unsafe schemes", () => {
		expect(sanitizeRfcMessageId(" <CAB123+xyz@mail.gmail.com> ")).toBe("CAB123+xyz@mail.gmail.com");
		expect(sanitizeInboxUrl("https://mail.google.com/mail/?authuser=me%40gmail.com#all/193b4f")).toBe(
			"https://mail.google.com/mail/?authuser=me%40gmail.com#all/193b4f",
		);
		expect(sanitizeInboxUrl("message:%3Cmsg-42%40private-domain.test%3E")).toBe(
			"message:%3Cmsg-42%40private-domain.test%3E",
		);
		expect(sanitizeInboxUrl("javascript:alert(1)")).toBeNull();
		expect(sanitizeInboxUrl("http://mail.example.com/msg/1")).toBeNull();
		expect(sanitizeInboxUrl("https://user:pass@mail.example.com/msg/1")).toBeNull();
	});
});
