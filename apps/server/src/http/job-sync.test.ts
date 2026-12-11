import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { discoverySyncMessage, signInternalSyncRequest } from "@reactive-resume/utils/field-crypto";

const secret = "synthetic-internal-sync-secret-32-characters";
const mocks = vi.hoisted(() => ({ queries: vi.fn(), ingest: vi.fn(), nonces: new Set<string>() }));
vi.mock("@reactive-resume/env/server", () => ({
	env: { INTERNAL_SYNC_SECRET: "synthetic-internal-sync-secret-32-characters" },
}));
vi.mock("@reactive-resume/api/features/job-feed", async () => {
	const { internalJobsBatchSchema } = await import("@reactive-resume/schema/job-feed");
	return {
		claimSourceRun: () => Promise.resolve({}),
		deriveDiscoveryQueries: mocks.queries,
		ingestJobPostingsBatch: mocks.ingest,
		internalJobsBatchSchema,
	};
});
vi.mock("@reactive-resume/db/client", () => ({
	db: {
		delete: () => ({ where: async () => [] }),
		insert: () => ({
			values: ({ nonce }: { nonce: string }) => ({
				onConflictDoNothing: () => ({
					returning: async () => {
						if (mocks.nonces.has(nonce)) return [];
						mocks.nonces.add(nonce);
						return [{ nonce }];
					},
				}),
			}),
		}),
	},
}));
import { handleInternalJobBatch, handleInternalJobQueries } from "./job-sync";

async function signed(path: string, body?: string, timestampMs = Date.now(), nonce = crypto.randomUUID()) {
	const method = body === undefined ? "GET" : "POST";
	const signature = await signInternalSyncRequest(
		await discoverySyncMessage(method, path, nonce, body ?? ""),
		secret,
		timestampMs,
	);
	return new Request(`https://example.test${path}`, {
		method,
		...(body === undefined ? {} : { body }),
		headers: {
			"x-sync-timestamp": signature.timestamp,
			"x-sync-signature": signature.signature,
			"x-sync-nonce": nonce,
		},
	});
}

describe("discovery sync request authentication", () => {
	beforeEach(() => {
		mocks.nonces.clear();
		mocks.queries.mockReset().mockResolvedValue({ queries: [], atsBoards: [] });
		mocks.ingest.mockReset().mockResolvedValue({ upsertedCount: 0, prunedCount: 1 });
	});
	it("rejects unsigned, stale, tampered, and wrong-path requests before calling services", async () => {
		expect(
			(await handleInternalJobQueries(new Request("https://example.test/api/internal/sync/job-queries"))).status,
		).toBe(401);
		expect(
			(await handleInternalJobQueries(await signed("/api/internal/sync/job-queries", undefined, Date.now() - 600_000)))
				.status,
		).toBe(401);
		const wrongPath = await signed("/api/internal/sync/other");
		expect(
			(
				await handleInternalJobQueries(
					new Request("https://example.test/api/internal/sync/job-queries", { headers: wrongPath.headers }),
				)
			).status,
		).toBe(401);
		const batch = await signed("/api/internal/sync/jobs", '{"postings":[]}');
		expect(
			(
				await handleInternalJobBatch(
					new Request(batch.url, { method: "POST", headers: batch.headers, body: '{"postings":[{}]}' }),
				)
			).status,
		).toBe(401);
		expect(mocks.queries).not.toHaveBeenCalled();
		expect(mocks.ingest).not.toHaveBeenCalled();
	});
	it("consumes valid nonces once and returns the discovery query response without caching", async () => {
		const request = await signed("/api/internal/sync/job-queries");
		const response = await handleInternalJobQueries(request.clone());
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		expect((await handleInternalJobQueries(request)).status).toBe(409);
		expect(mocks.queries).toHaveBeenCalledTimes(1);
	});
	it("validates job batches after authentication and accepts empty batches for pruning", async () => {
		expect((await handleInternalJobBatch(await signed("/api/internal/sync/jobs", '{"postings":[{}]}'))).status).toBe(
			400,
		);
		const response = await handleInternalJobBatch(await signed("/api/internal/sync/jobs", '{"postings":[]}'));
		expect(await response.json()).toEqual({ upsertedCount: 0, prunedCount: 1 });
	});
});
