import { env } from "@reactive-resume/env/server";

export type GmailGateActor = {
	email: string;
	role?: string | null;
};

export type GmailGateDecision =
	| { allowed: true }
	| { allowed: false; reason: "GMAIL_CONNECT_RESTRICTED"; message: string };

/**
 * Protects the 100-user cumulative cap on unverified "In Production" Google OAuth
 * (`gmail.readonly`) independently of general account registration (`FLAG_DISABLE_SIGNUPS`).
 *
 * - Admins (`role === "admin"`) are always allowed.
 * - When `FLAG_DISABLE_GMAIL_CONNECT` is false (default), any signed-in user may connect Gmail.
 * - When `FLAG_DISABLE_GMAIL_CONNECT` is true, only admins and addresses listed in
 *   `GMAIL_ALLOWED_EMAILS` may initiate a new Gmail inbox connection.
 */
export function evaluateGmailConnectGate(actor: GmailGateActor): GmailGateDecision {
	if (actor.role === "admin") {
		return { allowed: true };
	}
	if (!env.FLAG_DISABLE_GMAIL_CONNECT) {
		return { allowed: true };
	}
	const normalizedEmail = actor.email.trim().toLowerCase();
	if (normalizedEmail && env.GMAIL_ALLOWED_EMAILS.includes(normalizedEmail)) {
		return { allowed: true };
	}
	return {
		allowed: false,
		reason: "GMAIL_CONNECT_RESTRICTED",
		message:
			"Direct Gmail connection is currently invite-only to preserve OAuth quota. Use IMAP or ask the administrator to allowlist your account.",
	};
}
