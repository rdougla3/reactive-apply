import type { LinkHubHeaderMode } from "@reactive-resume/db/schema";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { isLikelyAutomatedScanner } from "@reactive-resume/utils/link-hub-guard";
import { generateId } from "@reactive-resume/utils/string";
import { activeApplications } from "../applications/access";

const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])?$/;
const RESERVED_HANDLES = new Set([
	"admin",
	"api",
	"auth",
	"cards",
	"career",
	"dashboard",
	"docs",
	"health",
	"login",
	"mcp",
	"openapi",
	"register",
	"resumes",
	"settings",
	"studio",
	"u",
	"uploads",
]);

const REF_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"; // Unambiguous lowercase base31

export function mintOpaqueRefToken(length = 8): string {
	const random = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(length)));
	let out = "";
	for (const byte of random) {
		out += REF_ALPHABET[byte % REF_ALPHABET.length];
	}
	return out;
}

export function normalizeAndValidateHandle(rawHandle: string): string {
	const handle = rawHandle.trim().toLowerCase();
	if (!HANDLE_PATTERN.test(handle) || handle.includes("--")) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Handle must be 3–30 lowercase letters, numbers, or single hyphens.",
		});
	}
	if (RESERVED_HANDLES.has(handle)) {
		throw new ORPCError("CONFLICT", { message: "That handle is reserved. Choose another handle." });
	}
	return handle;
}

export function validateSafeOutboundUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ORPCError("BAD_REQUEST", { message: `Invalid link URL: ${trimmed}` });
	}
	if (!["https:", "http:", "mailto:"].includes(parsed.protocol)) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Link Hub items must use https://, http://, or mailto: links.",
		});
	}
	return parsed.toString();
}

export function buildLinkHubUrl(handle: string, token?: string): string {
	const base = env.APP_URL.replace(/\/$/, "");
	return token
		? `${base}/u/${encodeURIComponent(handle)}/${encodeURIComponent(token)}`
		: `${base}/u/${encodeURIComponent(handle)}`;
}

export type UpsertLinkHubInput = {
	userId: string;
	handle: string;
	displayName: string;
	headline?: string | null | undefined;
	headerMode?: LinkHubHeaderMode | undefined;
	enabled?: boolean | undefined;
	items: Array<{
		id?: string | undefined;
		label: string;
		url: string;
		icon?: string | null | undefined;
		skillTags?: string[] | undefined;
	}>;
};

export const linkHubService = {
	async getMine(userId: string) {
		const [hub] = await db.select().from(tables.linkHub).where(eq(tables.linkHub.userId, userId)).limit(1);
		if (!hub) return null;
		const items = await db
			.select()
			.from(tables.linkHubItem)
			.where(eq(tables.linkHubItem.userId, userId))
			.orderBy(asc(tables.linkHubItem.sortOrder));
		return {
			...hub,
			publicUrl: buildLinkHubUrl(hub.handle),
			items,
		};
	},

	async upsert(input: UpsertLinkHubInput) {
		const handle = normalizeAndValidateHandle(input.handle);
		const displayName = input.displayName.trim();
		if (!displayName) {
			throw new ORPCError("BAD_REQUEST", { message: "Display name is required." });
		}
		const validatedItems = input.items.map((item, index) => ({
			id: item.id?.trim() || generateId(),
			userId: input.userId,
			label: item.label.trim(),
			url: validateSafeOutboundUrl(item.url),
			icon: item.icon?.trim() || null,
			skillTags: (item.skillTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
			sortOrder: index,
		}));

		return await db.transaction(async (tx) => {
			const [conflict] = await tx
				.select({ userId: tables.linkHub.userId })
				.from(tables.linkHub)
				.where(sql`lower(${tables.linkHub.handle}) = ${handle}`)
				.limit(1);
			if (conflict && conflict.userId !== input.userId) {
				throw new ORPCError("CONFLICT", { message: "That Link Hub handle is already taken." });
			}

			await tx
				.insert(tables.linkHub)
				.values({
					userId: input.userId,
					handle,
					displayName,
					headline: input.headline?.trim() || null,
					headerMode: input.headerMode ?? "alongside",
					enabled: input.enabled ?? true,
				})
				.onConflictDoUpdate({
					target: tables.linkHub.userId,
					set: {
						handle,
						displayName,
						headline: input.headline?.trim() || null,
						headerMode: input.headerMode ?? "alongside",
						enabled: input.enabled ?? true,
						updatedAt: new Date(),
					},
				});

			await tx.delete(tables.linkHubItem).where(eq(tables.linkHubItem.userId, input.userId));
			if (validatedItems.length > 0) {
				await tx.insert(tables.linkHubItem).values(validatedItems);
			}

			return {
				userId: input.userId,
				handle,
				displayName,
				headline: input.headline?.trim() || null,
				headerMode: input.headerMode ?? "alongside",
				enabled: input.enabled ?? true,
				publicUrl: buildLinkHubUrl(handle),
				items: validatedItems,
			};
		});
	},

	async ensureApplicationRef(options: {
		userId: string;
		applicationId: string;
		pinnedItemIds?: string[] | undefined;
	}): Promise<{ token: string; url: string; headerMode: LinkHubHeaderMode } | null> {
		const [ownedApp] = await db
			.select({ id: tables.application.id })
			.from(tables.application)
			.where(and(eq(tables.application.id, options.applicationId), activeApplications(options.userId)))
			.limit(1);
		if (!ownedApp) {
			throw new ORPCError("NOT_FOUND", { message: "Application not found." });
		}

		const [hub] = await db.select().from(tables.linkHub).where(eq(tables.linkHub.userId, options.userId)).limit(1);
		if (!hub || !hub.enabled) return null;

		const [existing] = await db
			.select()
			.from(tables.applicationRef)
			.where(
				and(
					eq(tables.applicationRef.userId, options.userId),
					eq(tables.applicationRef.applicationId, options.applicationId),
				),
			)
			.limit(1);

		if (existing) {
			if (options.pinnedItemIds !== undefined) {
				await db
					.update(tables.applicationRef)
					.set({ pinnedItemIds: options.pinnedItemIds })
					.where(eq(tables.applicationRef.token, existing.token));
			}
			return {
				token: existing.token,
				url: buildLinkHubUrl(hub.handle, existing.token),
				headerMode: hub.headerMode,
			};
		}

		const token = mintOpaqueRefToken(8);
		await db.insert(tables.applicationRef).values({
			token,
			userId: options.userId,
			applicationId: options.applicationId,
			pinnedItemIds: options.pinnedItemIds ?? [],
		});
		return {
			token,
			url: buildLinkHubUrl(hub.handle, token),
			headerMode: hub.headerMode,
		};
	},

	async getApplicationEngagement(userId: string, applicationId: string) {
		const [hub] = await db.select().from(tables.linkHub).where(eq(tables.linkHub.userId, userId)).limit(1);
		if (!hub) return null;

		const [ref] = await db
			.select()
			.from(tables.applicationRef)
			.where(and(eq(tables.applicationRef.userId, userId), eq(tables.applicationRef.applicationId, applicationId)))
			.limit(1);
		if (!ref) return null;

		const clickedRows = await db
			.select({
				itemId: tables.linkHubEvent.itemId,
				label: tables.linkHubItem.label,
				clicks: sql<number>`count(*)::int`,
			})
			.from(tables.linkHubEvent)
			.leftJoin(tables.linkHubItem, eq(tables.linkHubItem.id, tables.linkHubEvent.itemId))
			.where(and(eq(tables.linkHubEvent.token, ref.token), eq(tables.linkHubEvent.eventType, "click")))
			.groupBy(tables.linkHubEvent.itemId, tables.linkHubItem.label);

		return {
			token: ref.token,
			url: buildLinkHubUrl(hub.handle, ref.token),
			openCount: ref.openCount,
			clickCount: ref.clickCount,
			firstOpenedAt: ref.firstOpenedAt?.toISOString() ?? null,
			lastOpenedAt: ref.lastOpenedAt?.toISOString() ?? null,
			clickedItems: clickedRows.map((row) => ({
				itemId: row.itemId,
				label: row.label ?? "Deleted link",
				clicks: row.clicks,
			})),
		};
	},

	async getPublicHubPage(rawHandle: string, rawToken?: string) {
		const normalized = rawHandle.trim().toLowerCase();
		if (!HANDLE_PATTERN.test(normalized)) return null;

		const [hub] = await db
			.select()
			.from(tables.linkHub)
			.where(and(sql`lower(${tables.linkHub.handle}) = ${normalized}`, eq(tables.linkHub.enabled, true)))
			.limit(1);
		if (!hub) return null;

		const items = await db
			.select()
			.from(tables.linkHubItem)
			.where(eq(tables.linkHubItem.userId, hub.userId))
			.orderBy(asc(tables.linkHubItem.sortOrder));

		let validToken: string | null = null;
		const pinnedSet = new Set<string>();
		if (rawToken && /^[a-z0-9]{4,24}$/.test(rawToken)) {
			const [ref] = await db
				.select()
				.from(tables.applicationRef)
				.where(and(eq(tables.applicationRef.token, rawToken), eq(tables.applicationRef.userId, hub.userId)))
				.limit(1);
			if (ref) {
				validToken = ref.token;
				for (const id of ref.pinnedItemIds) pinnedSet.add(id);
			}
		}

		const orderedItems = [
			...items.filter((item) => pinnedSet.has(item.id)).map((item) => ({ ...item, pinned: true })),
			...items.filter((item) => !pinnedSet.has(item.id)).map((item) => ({ ...item, pinned: false })),
		];

		return {
			userId: hub.userId,
			handle: hub.handle,
			displayName: hub.displayName,
			headline: hub.headline,
			validToken,
			items: orderedItems,
		};
	},

	async recordPublicEvent(options: {
		token: string;
		eventType: "open" | "click";
		itemId?: string | null | undefined;
		method: string;
		userAgent: string | null | undefined;
		asOrganization?: string | null | undefined;
		viewerUserId?: string | null | undefined;
	}): Promise<{ recorded: boolean; isFirstOpen: boolean; applicationId: string | null }> {
		if (!/^[a-z0-9]{4,24}$/.test(options.token)) {
			return { recorded: false, isFirstOpen: false, applicationId: null };
		}

		const [ref] = await db
			.select()
			.from(tables.applicationRef)
			.where(eq(tables.applicationRef.token, options.token))
			.limit(1);
		if (!ref) {
			return { recorded: false, isFirstOpen: false, applicationId: null };
		}

		if (
			isLikelyAutomatedScanner({
				method: options.method,
				userAgent: options.userAgent,
				asOrganization: options.asOrganization ?? null,
				isOwnerPreview: Boolean(options.viewerUserId && options.viewerUserId === ref.userId),
			})
		) {
			return { recorded: false, isFirstOpen: false, applicationId: ref.applicationId };
		}

		const now = new Date();
		const isFirstOpen = options.eventType === "open" && ref.firstOpenedAt === null;

		await db.transaction(async (tx) => {
			if (options.eventType === "open") {
				await tx
					.update(tables.applicationRef)
					.set({
						openCount: sql`${tables.applicationRef.openCount} + 1`,
						firstOpenedAt: sql`coalesce(${tables.applicationRef.firstOpenedAt}, ${now})`,
						lastOpenedAt: now,
					})
					.where(eq(tables.applicationRef.token, ref.token));
			} else {
				await tx
					.update(tables.applicationRef)
					.set({
						clickCount: sql`${tables.applicationRef.clickCount} + 1`,
						firstOpenedAt: sql`coalesce(${tables.applicationRef.firstOpenedAt}, ${now})`,
						lastOpenedAt: now,
					})
					.where(eq(tables.applicationRef.token, ref.token));
			}

			await tx.insert(tables.linkHubEvent).values({
				token: ref.token,
				eventType: options.eventType,
				itemId: options.itemId ?? null,
				createdAt: now,
			});
		});

		return {
			recorded: true,
			isFirstOpen,
			applicationId: ref.applicationId,
		};
	},
};
