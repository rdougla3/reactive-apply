import { lt } from "drizzle-orm";
import {
	claimSourceRun,
	deriveDiscoveryQueries,
	ingestJobPostingsBatch,
	internalJobsBatchSchema,
} from "@reactive-resume/api/features/job-feed";
import { db } from "@reactive-resume/db/client";
import { internalSyncNonce } from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { discoverySyncMessage, verifyInternalSyncRequest } from "@reactive-resume/utils/field-crypto";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function authenticate(request: Request) {
	const secret = env.INTERNAL_SYNC_SECRET?.trim();
	if (!secret) return { response: Response.json({ error: "INTERNAL_SYNC_NOT_CONFIGURED" }, { status: 503, headers }) };
	const body = request.method === "GET" ? "" : await request.text();
	const nonce = request.headers.get("x-sync-nonce") ?? "";
	if (!/^[a-zA-Z0-9_-]{16,100}$/.test(nonce))
		return { response: Response.json({ error: "INVALID_SYNC_SIGNATURE" }, { status: 401, headers }) };
	const url = new URL(request.url);
	const valid = await verifyInternalSyncRequest({
		body: await discoverySyncMessage(request.method, url.pathname + url.search, nonce, body),
		timestampHeader: request.headers.get("x-sync-timestamp"),
		signatureHeader: request.headers.get("x-sync-signature"),
		syncSecret: secret,
	});
	if (!valid) return { response: Response.json({ error: "INVALID_SYNC_SIGNATURE" }, { status: 401, headers }) };
	await db.delete(internalSyncNonce).where(lt(internalSyncNonce.expiresAt, new Date()));
	// Keep nonces through the entire validity window, including future-skewed timestamps.
	const expiresAt = new Date(Number(request.headers.get("x-sync-timestamp")) + 300_001);
	const inserted = await db
		.insert(internalSyncNonce)
		.values({ nonce, expiresAt })
		.onConflictDoNothing()
		.returning({ nonce: internalSyncNonce.nonce });
	if (!inserted.length)
		return { response: Response.json({ error: "REPLAYED_SYNC_REQUEST" }, { status: 409, headers }) };
	return { body };
}

export async function handleInternalJobQueries(request: Request): Promise<Response> {
	const checked = await authenticate(request);
	if (checked.response) return checked.response;
	const run = await claimSourceRun();
	return Response.json({ ...(await deriveDiscoveryQueries()), ...run }, { headers });
}

export async function handleInternalJobBatch(request: Request): Promise<Response> {
	const checked = await authenticate(request);
	if (checked.response) return checked.response;
	let payload;
	try {
		payload = internalJobsBatchSchema.parse(JSON.parse(checked.body ?? ""));
	} catch {
		return Response.json({ error: "INVALID_BATCH_PAYLOAD" }, { status: 400, headers });
	}
	return Response.json(await ingestJobPostingsBatch(payload), { headers });
}
