import z from "zod";
import {
	ingestDaemonMailEvents,
	internalMailEventsBatchSchema,
	listDueMailboxesForDaemon,
	mailSyncService,
	sendInquiryPush,
} from "@reactive-resume/api/features/mail-sync";
import { auth } from "@reactive-resume/auth/config";
import { env } from "@reactive-resume/env/server";
import { verifyInternalSyncRequest } from "@reactive-resume/utils/field-crypto";
import { getCloudflareWorkersAi } from "../cloudflare/ai";

const NO_STORE_HEADERS = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
};

async function authenticateDaemonRequest(
	request: Request,
): Promise<{ ok: true; bodyText: string } | { ok: false; response: Response }> {
	const secret = env.INTERNAL_SYNC_SECRET?.trim();
	if (!secret) {
		return {
			ok: false,
			response: Response.json({ error: "INTERNAL_SYNC_NOT_CONFIGURED" }, { status: 503, headers: NO_STORE_HEADERS }),
		};
	}
	const bodyText = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
	const verified = await verifyInternalSyncRequest({
		body: bodyText,
		timestampHeader: request.headers.get("x-sync-timestamp"),
		signatureHeader: request.headers.get("x-sync-signature"),
		syncSecret: secret,
	});
	if (!verified) {
		return {
			ok: false,
			response: Response.json({ error: "INVALID_SYNC_SIGNATURE" }, { status: 401, headers: NO_STORE_HEADERS }),
		};
	}
	return { ok: true, bodyText };
}

export async function handleGmailConnectRedirect(request: Request): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session?.user) {
		return new Response("Unauthorized", { status: 401, headers: NO_STORE_HEADERS });
	}
	const reqUrl = new URL(request.url);
	const rawDays = Number(reqUrl.searchParams.get("lookbackDays") ?? "7");
	const lookbackDays: 7 | 30 | 90 = rawDays === 30 ? 30 : rawDays === 90 ? 90 : 7;

	const { url } = await mailSyncService.createGmailConnectUrl({
		userId: session.user.id,
		userEmail: session.user.email,
		userRole: (session.user as { role?: string | null }).role ?? null,
		lookbackDays,
	});

	return new Response(null, {
		status: 302,
		headers: { ...NO_STORE_HEADERS, Location: url },
	});
}

export async function handleGmailOAuthCallback(request: Request): Promise<Response> {
	const reqUrl = new URL(request.url);
	const errorParam = reqUrl.searchParams.get("error");
	const settingsUrl = new URL("/dashboard/settings/preferences", env.APP_URL);

	if (errorParam) {
		settingsUrl.searchParams.set("gmail", "cancelled");
		return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: settingsUrl.toString() } });
	}

	const code = reqUrl.searchParams.get("code");
	const state = reqUrl.searchParams.get("state");
	if (!code || !state) {
		settingsUrl.searchParams.set("gmail", "invalid");
		return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: settingsUrl.toString() } });
	}

	try {
		const session = await auth.api.getSession({ headers: request.headers });
		if (!session?.user) {
			const login = new URL("/auth/login", env.APP_URL);
			login.searchParams.set("callbackURL", "/dashboard/settings/preferences");
			return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: login.toString() } });
		}
		await mailSyncService.completeGmailOAuthCallback({ code, state, expectedUserId: session.user.id });
		settingsUrl.searchParams.set("gmail", "connected");
	} catch {
		settingsUrl.searchParams.set("gmail", "error");
	}
	return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: settingsUrl.toString() } });
}

export async function handleInternalListMailboxes(request: Request): Promise<Response> {
	const authCheck = await authenticateDaemonRequest(request);
	if (!authCheck.ok) return authCheck.response;
	const mailboxes = await listDueMailboxesForDaemon();
	return Response.json({ mailboxes }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function handleInternalIngestMailEvents(request: Request): Promise<Response> {
	const authCheck = await authenticateDaemonRequest(request);
	if (!authCheck.ok) return authCheck.response;

	let payload: z.infer<typeof internalMailEventsBatchSchema>;
	try {
		payload = internalMailEventsBatchSchema.parse(JSON.parse(authCheck.bodyText));
	} catch {
		return Response.json({ error: "INVALID_BATCH_PAYLOAD" }, { status: 400, headers: NO_STORE_HEADERS });
	}

	const result = await ingestDaemonMailEvents(payload);
	await Promise.allSettled(result.alerts.map((alert) => sendInquiryPush(alert)));
	return Response.json(result, { status: 200, headers: NO_STORE_HEADERS });
}

const tieBreakRequestSchema = z.object({
	subject: z.string().max(400),
	fromDomain: z.string().max(200),
	snippet: z.string().max(1200),
	knownCompanies: z.array(z.string().max(120)).max(50).default([]),
});

const tieBreakOutputSchema = z.object({
	classification: z.enum([
		"application_received",
		"rejection",
		"pre_screen",
		"coding_challenge",
		"interview_invite",
		"ignore",
	]),
	company: z.string().max(200).nullable(),
	role: z.string().max(200).nullable(),
	summary: z.string().max(300).nullable(),
	confidence: z.number().int().min(0).max(100),
});

export async function handleInternalClassifyTieBreak(request: Request): Promise<Response> {
	const authCheck = await authenticateDaemonRequest(request);
	if (!authCheck.ok) return authCheck.response;

	let input: z.infer<typeof tieBreakRequestSchema>;
	try {
		input = tieBreakRequestSchema.parse(JSON.parse(authCheck.bodyText));
	} catch {
		return Response.json({ error: "INVALID_TIEBREAK_INPUT" }, { status: 400, headers: NO_STORE_HEADERS });
	}

	const workersAi = getCloudflareWorkersAi();
	if (!workersAi) {
		return Response.json(
			{ classification: "ignore", company: null, role: null, summary: null, confidence: 0, available: false },
			{ status: 200, headers: NO_STORE_HEADERS },
		);
	}

	try {
		const prompt = [
			"Classify this job-application email strictly as JSON with keys: classification (one of application_received, rejection, pre_screen, coding_challenge, interview_invite, ignore), company (string or null), role (string or null), summary (short action phrase <= 120 chars or null), confidence (0-100).",
			`Known tracked companies: ${input.knownCompanies.join(", ") || "none"}`,
			`Sender domain: ${input.fromDomain}`,
			`Subject: ${input.subject}`,
			`Snippet: ${input.snippet}`,
		].join("\n");

		const raw = (await workersAi.run("@cf/meta/llama-3.1-8b-instruct-fast" as Parameters<typeof workersAi.run>[0], {
			messages: [
				{ role: "system", content: "Return valid JSON only. Never include markdown fences." },
				{ role: "user", content: prompt },
			],
			max_tokens: 180,
			temperature: 0,
		})) as { response?: string };

		const jsonText = (raw.response ?? "").trim().replace(/^```json\s*|\s*```$/g, "");
		const parsed = tieBreakOutputSchema.parse(JSON.parse(jsonText));
		return Response.json({ ...parsed, available: true }, { status: 200, headers: NO_STORE_HEADERS });
	} catch {
		return Response.json(
			{ classification: "ignore", company: null, role: null, summary: null, confidence: 0, available: true },
			{ status: 200, headers: NO_STORE_HEADERS },
		);
	}
}
