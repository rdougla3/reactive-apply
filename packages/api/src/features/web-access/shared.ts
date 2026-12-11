import { createHash, randomUUID } from "node:crypto";
import { and, eq, lte, or, isNull } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { discoveryBudget, discoveryCache, discoveryUsage } from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { WebAccessError } from "./contracts";

const DAY = 86_400_000;
export const requestKey = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** One durable lease per request. Shared work has its own bounded signal, independent of waiters. */
export async function cachedRequest<T>(
	parts: unknown,
	userId: string | null,
	signal: AbortSignal,
	load: (signal: AbortSignal) => Promise<T>,
	ttl: number | ((value: T) => number) = DAY,
	retention = 7 * DAY,
): Promise<T> {
	const key = requestKey(parts);
	const lease = randomUUID();
	while (true) {
		signal.throwIfAborted();
		const now = new Date();
		await db
			.insert(discoveryCache)
			.values({ key, userId, freshUntil: new Date(0) })
			.onConflictDoNothing();
		const [row] = await db.select().from(discoveryCache).where(eq(discoveryCache.key, key));
		if (row?.value !== null && row?.value !== undefined && row.freshUntil > now) return row.value as T;
		const claimed = await db
			.update(discoveryCache)
			.set({ lease, leaseUntil: new Date(now.getTime() + 300_000) })
			.where(
				and(
					eq(discoveryCache.key, key),
					lte(discoveryCache.freshUntil, now),
					or(isNull(discoveryCache.leaseUntil), lte(discoveryCache.leaseUntil, now)),
				),
			)
			.returning({ key: discoveryCache.key });
		if (claimed.length) {
			try {
				const value = await load(AbortSignal.timeout(120_000));
				const lifetime = typeof ttl === "function" ? ttl(value) : ttl;
				const written = await db
					.update(discoveryCache)
					.set({
						value: value as object,
						freshUntil: new Date(Date.now() + lifetime),
						staleUntil: new Date(Date.now() + Math.max(lifetime, retention)),
						lease: null,
						leaseUntil: null,
					})
					.where(and(eq(discoveryCache.key, key), eq(discoveryCache.lease, lease)))
					.returning({ key: discoveryCache.key });
				if (!written.length) throw new WebAccessError("unavailable");
				signal.throwIfAborted();
				return value;
			} catch (error) {
				await db
					.update(discoveryCache)
					.set({ lease: null, leaseUntil: new Date(Date.now() + 60_000) })
					.where(and(eq(discoveryCache.key, key), eq(discoveryCache.lease, lease)));
				if (!signal.aborted && row?.value !== null && row?.value !== undefined && row.staleUntil > now)
					return row.value as T;
				throw error;
			}
		}
		if (row?.leaseUntil && row.leaseUntil > now && row.lease === null) {
			if (row.value !== null && row.value !== undefined && row.staleUntil > now) return row.value as T;
			throw new WebAccessError("unavailable");
		}
		await new Promise<void>((resolve, reject) => {
			const abort = () => {
				clearTimeout(timer);
				reject(signal.reason);
			};
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", abort);
				resolve();
			}, 100);
			signal.addEventListener("abort", abort, { once: true });
		});
	}
}

/** Reserve before sending; uncertain outcomes stay charged. No in-memory fallback can bypass spending limits. */
export async function reserveExa(cost: number, userId?: string, operation = "search") {
	if (![1000, 4000, 7000].includes(cost)) throw new WebAccessError("unavailable");
	const now = new Date();
	const month = now.toISOString().slice(0, 7);
	const day = now.toISOString().slice(0, 10);
	const expiry = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
	const rules = [
		{ key: `exa:month:${month}`, limit: env.DISCOVERY_EXA_MONTHLY_MICRODOLLARS, cost },
		{ key: `exa:day:${day}`, limit: env.DISCOVERY_EXA_DAILY_MICRODOLLARS, cost },
		...(userId ? [{ key: `exa:user:${userId}:${day}`, limit: 5, cost: 1 }] : []),
	].sort((a, b) => a.key.localeCompare(b.key));
	await db.transaction(async (tx) => {
		for (const rule of rules) {
			await tx
				.insert(discoveryBudget)
				.values({ key: rule.key, expiresAt: expiry, userId: rule.key.startsWith("exa:user:") ? userId : null })
				.onConflictDoNothing();
			const [row] = await tx.select().from(discoveryBudget).where(eq(discoveryBudget.key, rule.key)).for("update");
			if (!row || row.spent + rule.cost > rule.limit) throw new WebAccessError("quota");
			await tx
				.update(discoveryBudget)
				.set({ spent: row.spent + rule.cost })
				.where(eq(discoveryBudget.key, rule.key));
		}
		await tx.insert(discoveryUsage).values({ userId, operation, reservedMicrodollars: cost });
	});
}

export function sharedExa(apiKey?: string) {
	return env.WEB_ACCESS_PROVIDER === "exa" && Boolean(apiKey) && apiKey === env.WEB_ACCESS_API_KEY;
}

/** Cross-process source concurrency, spacing and outage protection; no network runs in the claim transaction. */
export async function providerRequest<T>(provider: "searxng" | "exa", signal: AbortSignal, load: () => Promise<T>) {
	const key = `discovery-provider-v1:${provider}:${requestKey(provider === "searxng" ? env.WEB_SEARCH_SEARXNG_URL : env.WEB_ACCESS_API_KEY)}`;
	const token = randomUUID();
	while (true) {
		signal.throwIfAborted();
		const now = new Date();
		await db.insert(discoveryCache).values({ key }).onConflictDoNothing();
		const [row] = await db.select().from(discoveryCache).where(eq(discoveryCache.key, key));
		const state = row?.value as { failures?: number; blockedUntil?: number } | null;
		if ((state?.blockedUntil ?? 0) > now.getTime()) throw new WebAccessError("unavailable");
		const claimed = await db
			.update(discoveryCache)
			.set({ lease: token, leaseUntil: new Date(now.getTime() + 180_000) })
			.where(
				and(eq(discoveryCache.key, key), or(isNull(discoveryCache.leaseUntil), lte(discoveryCache.leaseUntil, now))),
			)
			.returning({ key: discoveryCache.key });
		if (claimed.length) {
			const startedAt = Date.now();
			try {
				signal.throwIfAborted();
				const result = await load();
				await db
					.update(discoveryCache)
					.set({
						value: { failures: 0, lastLatencyMs: Date.now() - startedAt, lastSuccessAt: new Date().toISOString() },
						lease: null,
						leaseUntil: new Date(Date.now() + 1000),
						staleUntil: new Date(Date.now() + 7 * DAY),
					})
					.where(and(eq(discoveryCache.key, key), eq(discoveryCache.lease, token)));
				return result;
			} catch (error) {
				const failures = (state?.failures ?? 0) + 1;
				const reason = error instanceof WebAccessError ? error.reason : undefined;
				const blockedUntil =
					Date.now() +
					Math.max(
						error instanceof WebAccessError ? (error.retryAfterMs ?? 0) : 0,
						provider === "exa" && (reason === "auth" || reason === "quota") ? DAY : failures >= 3 ? 10 * 60_000 : 1000,
					);
				await db
					.update(discoveryCache)
					.set({
						value: {
							failures,
							blockedUntil,
							lastLatencyMs: Date.now() - startedAt,
							lastError: reason ?? "unreachable",
						},
						lease: null,
						leaseUntil: new Date(blockedUntil),
						staleUntil: new Date(Date.now() + 7 * DAY),
					})
					.where(and(eq(discoveryCache.key, key), eq(discoveryCache.lease, token)));
				throw error;
			}
		}
		await new Promise<void>((resolve, reject) => {
			const abort = () => {
				clearTimeout(timer);
				reject(signal.reason);
			};
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", abort);
				resolve();
			}, 100);
			signal.addEventListener("abort", abort, { once: true });
		});
	}
}

/** Two public posting readers across all backend instances. Abandoned slots recover after three minutes. */
export async function postingReader<T>(signal: AbortSignal, load: () => Promise<T>) {
	const token = randomUUID();
	while (true) {
		signal.throwIfAborted();
		for (let slot = 0; slot < 2; slot++) {
			const key = `discovery-reader-v1:${slot}`;
			const now = new Date();
			await db.insert(discoveryCache).values({ key }).onConflictDoNothing();
			const claimed = await db
				.update(discoveryCache)
				.set({ lease: token, leaseUntil: new Date(now.getTime() + 180_000) })
				.where(
					and(eq(discoveryCache.key, key), or(isNull(discoveryCache.leaseUntil), lte(discoveryCache.leaseUntil, now))),
				)
				.returning({ key: discoveryCache.key });
			if (!claimed.length) continue;
			try {
				signal.throwIfAborted();
				return await load();
			} finally {
				await db
					.update(discoveryCache)
					.set({ lease: null, leaseUntil: null })
					.where(and(eq(discoveryCache.key, key), eq(discoveryCache.lease, token)));
			}
		}
		await new Promise<void>((resolve, reject) => {
			const abort = () => {
				clearTimeout(timer);
				reject(signal.reason);
			};
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", abort);
				resolve();
			}, 100);
			signal.addEventListener("abort", abort, { once: true });
		});
	}
}
