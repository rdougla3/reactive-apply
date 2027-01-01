import type { LinkHubHeaderMode, LinkHubProviderTestStatus } from "@reactive-resume/db/schema";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { decryptField, encryptField } from "@reactive-resume/utils/field-crypto";
import { isLikelyAutomatedScanner } from "@reactive-resume/utils/link-hub-guard";
import { generateId } from "@reactive-resume/utils/string";
import { fetchPublic, isPrivateOrLoopbackHost } from "@reactive-resume/utils/url-security.node";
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
const MINT_TIMEOUT_MS = 5000;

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

export function validateMintEndpointUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ORPCError("BAD_REQUEST", {
			message: "Enter a valid HTTPS minting endpoint URL.",
		});
	}
	if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Minting endpoint must use https:// without embedded credentials.",
		});
	}
	if (isPrivateOrLoopbackHost(parsed.hostname)) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Minting endpoint must point to a public address.",
		});
	}
	return parsed.toString();
}

export function validateMintedPassUrl(rawUrl: unknown): string {
	if (typeof rawUrl !== "string" || !rawUrl.trim()) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "The minting endpoint didn't return a valid pass URL. Check the endpoint response and try again.",
		});
	}
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "The minting endpoint returned an invalid URL. Return a full https:// address.",
		});
	}
	if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "The minting endpoint must return an https:// pass URL.",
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

export function buildLinkHubCallbackUrl(): string {
	const base = env.APP_URL.replace(/\/$/, "");
	return `${base}/api/openapi/link-hub/events`;
}

function requireProviderEncryptionSecret(): string {
	const secret = env.ENCRYPTION_SECRET?.trim();
	if (!secret || secret.length < 32) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Credential encryption isn't configured on this server. Set ENCRYPTION_SECRET and try again.",
		});
	}
	return secret;
}

function makeApiKeyPreview(apiKey: string): string {
	const trimmed = apiKey.trim();
	if (trimmed.length <= 8) return "••••";
	return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function providerAad(userId: string): string {
	return `link_hub_provider:${userId}`;
}

async function decryptProviderApiKey(userId: string, encryptedApiKey: string): Promise<string> {
	try {
		return await decryptField(encryptedApiKey, requireProviderEncryptionSecret(), providerAad(userId));
	} catch {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "The saved minting API key can't be decrypted. Enter the key again in Settings → Link Hub.",
		});
	}
}

async function requestExternalMint(options: {
	mintEndpoint: string;
	apiKey: string;
	payload: Record<string, unknown>;
}): Promise<{ url: string; displayText?: string | undefined }> {
	let response: Response;
	try {
		response = await fetchPublic(options.mintEndpoint, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json",
				authorization: `Bearer ${options.apiKey}`,
				"x-api-key": options.apiKey,
			},
			body: JSON.stringify(options.payload),
			signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
		});
	} catch {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Couldn't reach the minting endpoint. Check the endpoint URL and try again.",
		});
	}

	if (response.status === 401 || response.status === 403) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "The minting endpoint rejected the API key. Check the key in Settings → Link Hub and try again.",
		});
	}
	if (!response.ok) {
		let upstreamDetail = "";
		try {
			const errBody = (await response.json()) as { error?: unknown; message?: unknown };
			const rawDetail =
				typeof errBody.error === "string" ? errBody.error : typeof errBody.message === "string" ? errBody.message : "";
			if (rawDetail.trim()) upstreamDetail = ` (${rawDetail.trim().slice(0, 140)})`;
		} catch {
			// Ignore non-JSON upstream error body
		}
		throw new ORPCError("PRECONDITION_FAILED", {
			message: `The minting endpoint returned HTTP ${response.status}${upstreamDetail}. Check your Worker configuration and try again.`,
		});
	}

	let parsed: { url?: unknown; displayText?: unknown; ok?: unknown };
	try {
		parsed = (await response.json()) as { url?: unknown; displayText?: unknown; ok?: unknown };
	} catch {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: 'The minting endpoint didn\'t return JSON. Return { "url": "https://..." } and try again.',
		});
	}

	const url = validateMintedPassUrl(parsed.url);
	const displayText =
		typeof parsed.displayText === "string" && parsed.displayText.trim()
			? parsed.displayText.trim().slice(0, 200)
			: undefined;
	return { url, displayText };
}

export type UpsertLinkHubInput = {
	userId: string;
	handle: string;
	displayName: string;
	headline?: string | null | undefined;
	linkLabel?: string | null | undefined;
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

export type CustomLinkProviderOutput = {
	enabled: boolean;
	mintEndpoint: string;
	hasApiKey: boolean;
	apiKeyPreview: string | null;
	linkLabel: string;
	headerMode: LinkHubHeaderMode;
	lastTestedAt: string | null;
	lastTestStatus: LinkHubProviderTestStatus | null;
	callbackUrl: string;
	encryptionConfigured: boolean;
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

	async getCustomProvider(userId: string): Promise<CustomLinkProviderOutput> {
		const encryptionConfigured = Boolean(env.ENCRYPTION_SECRET && env.ENCRYPTION_SECRET.trim().length >= 32);
		const callbackUrl = buildLinkHubCallbackUrl();
		const [provider] = await db
			.select()
			.from(tables.linkHubProvider)
			.where(eq(tables.linkHubProvider.userId, userId))
			.limit(1);

		if (!provider) {
			return {
				enabled: false,
				mintEndpoint: "",
				hasApiKey: false,
				apiKeyPreview: null,
				linkLabel: "",
				headerMode: "alongside",
				lastTestedAt: null,
				lastTestStatus: null,
				callbackUrl,
				encryptionConfigured,
			};
		}

		return {
			enabled: provider.enabled,
			mintEndpoint: provider.mintEndpoint,
			hasApiKey: Boolean(provider.encryptedApiKey),
			apiKeyPreview: provider.apiKeyPreview,
			linkLabel: provider.linkLabel ?? "",
			headerMode: provider.headerMode,
			lastTestedAt: provider.lastTestedAt?.toISOString() ?? null,
			lastTestStatus: provider.lastTestStatus ?? null,
			callbackUrl,
			encryptionConfigured,
		};
	},

	async upsertCustomProvider(input: {
		userId: string;
		enabled: boolean;
		mintEndpoint: string;
		apiKey?: string | undefined;
		linkLabel?: string | null | undefined;
		headerMode?: LinkHubHeaderMode | undefined;
	}): Promise<CustomLinkProviderOutput> {
		const mintEndpoint = validateMintEndpointUrl(input.mintEndpoint);
		const headerMode = input.headerMode ?? "alongside";
		const linkLabel = input.linkLabel?.trim() ? input.linkLabel.trim().slice(0, 100) : null;
		const [existing] = await db
			.select()
			.from(tables.linkHubProvider)
			.where(eq(tables.linkHubProvider.userId, input.userId))
			.limit(1);

		const trimmedKey = input.apiKey?.trim() ?? "";
		if (!trimmedKey && !existing) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Enter the minting API key before saving.",
			});
		}

		let encryptedApiKey = existing?.encryptedApiKey ?? "";
		let apiKeyPreview = existing?.apiKeyPreview ?? "";
		if (trimmedKey) {
			const secret = requireProviderEncryptionSecret();
			encryptedApiKey = await encryptField(trimmedKey, secret, providerAad(input.userId));
			apiKeyPreview = makeApiKeyPreview(trimmedKey);
		}

		const endpointChanged = existing && existing.mintEndpoint !== mintEndpoint;
		const keyChanged = Boolean(trimmedKey);
		const resetTestState = Boolean(endpointChanged || keyChanged);

		await db
			.insert(tables.linkHubProvider)
			.values({
				userId: input.userId,
				enabled: input.enabled,
				mintEndpoint,
				encryptedApiKey,
				apiKeyPreview,
				linkLabel,
				headerMode,
				lastTestedAt: null,
				lastTestStatus: null,
			})
			.onConflictDoUpdate({
				target: tables.linkHubProvider.userId,
				set: {
					enabled: input.enabled,
					mintEndpoint,
					encryptedApiKey,
					apiKeyPreview,
					...(input.linkLabel !== undefined ? { linkLabel } : {}),
					headerMode,
					...(resetTestState ? { lastTestedAt: null, lastTestStatus: null } : {}),
					updatedAt: new Date(),
				},
			});

		return this.getCustomProvider(input.userId);
	},

	async deleteCustomProvider(userId: string): Promise<CustomLinkProviderOutput> {
		await db.delete(tables.linkHubProvider).where(eq(tables.linkHubProvider.userId, userId));
		return this.getCustomProvider(userId);
	},

	async testCustomProvider(input: {
		userId: string;
		mintEndpoint?: string | undefined;
		apiKey?: string | undefined;
	}): Promise<{ ok: true; sampleUrl: string; testedAt: string }> {
		const [saved] = await db
			.select()
			.from(tables.linkHubProvider)
			.where(eq(tables.linkHubProvider.userId, input.userId))
			.limit(1);

		const rawEndpoint = input.mintEndpoint?.trim() || saved?.mintEndpoint || "";
		if (!rawEndpoint) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Enter a minting endpoint URL before testing.",
			});
		}
		const mintEndpoint = validateMintEndpointUrl(rawEndpoint);

		const providedKey = input.apiKey?.trim() || "";
		let apiKey = providedKey;
		if (!apiKey) {
			if (!saved?.encryptedApiKey) {
				throw new ORPCError("BAD_REQUEST", {
					message: "Enter a minting API key before testing.",
				});
			}
			apiKey = await decryptProviderApiKey(input.userId, saved.encryptedApiKey);
		}

		const now = new Date();
		const testingSavedRow = Boolean(saved && saved.mintEndpoint === mintEndpoint && !providedKey);
		try {
			const minted = await requestExternalMint({
				mintEndpoint,
				apiKey,
				payload: {
					testOnly: true,
					callbackUrl: buildLinkHubCallbackUrl(),
				},
			});
			if (testingSavedRow) {
				await db
					.update(tables.linkHubProvider)
					.set({ lastTestedAt: now, lastTestStatus: "success", updatedAt: now })
					.where(eq(tables.linkHubProvider.userId, input.userId));
			}
			return {
				ok: true,
				sampleUrl: minted.url,
				testedAt: now.toISOString(),
			};
		} catch (error) {
			if (testingSavedRow) {
				await db
					.update(tables.linkHubProvider)
					.set({ lastTestedAt: now, lastTestStatus: "failure", updatedAt: now })
					.where(eq(tables.linkHubProvider.userId, input.userId));
			}
			throw error;
		}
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

		const linkLabel = input.linkLabel?.trim() ? input.linkLabel.trim().slice(0, 100) : null;
		return await db.transaction(async (tx) => {
			const [conflict] = await tx
				.select({ userId: tables.linkHub.userId })
				.from(tables.linkHub)
				.where(sql`lower(${tables.linkHub.handle}) = ${handle}`)
				.limit(1);
			if (conflict && conflict.userId !== input.userId) {
				throw new ORPCError("CONFLICT", { message: "That Link Hub handle is already taken." });
			}

			const [savedHub] = await tx
				.insert(tables.linkHub)
				.values({
					userId: input.userId,
					handle,
					displayName,
					headline: input.headline?.trim() || null,
					linkLabel,
					headerMode: input.headerMode ?? "alongside",
					enabled: input.enabled ?? true,
				})
				.onConflictDoUpdate({
					target: tables.linkHub.userId,
					set: {
						handle,
						displayName,
						headline: input.headline?.trim() || null,
						...(input.linkLabel !== undefined ? { linkLabel } : {}),
						headerMode: input.headerMode ?? "alongside",
						enabled: input.enabled ?? true,
						updatedAt: new Date(),
					},
				})
				.returning({ linkLabel: tables.linkHub.linkLabel });

			await tx.delete(tables.linkHubItem).where(eq(tables.linkHubItem.userId, input.userId));
			if (validatedItems.length > 0) {
				await tx.insert(tables.linkHubItem).values(validatedItems);
			}

			return {
				userId: input.userId,
				handle,
				displayName,
				headline: input.headline?.trim() || null,
				linkLabel: savedHub?.linkLabel ?? linkLabel,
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
	}): Promise<{
		token: string;
		url: string;
		displayText?: string | undefined;
		headerMode: LinkHubHeaderMode;
	} | null> {
		const [ownedApp] = await db
			.select({
				id: tables.application.id,
				company: tables.application.company,
				role: tables.application.role,
			})
			.from(tables.application)
			.where(and(eq(tables.application.id, options.applicationId), activeApplications(options.userId)))
			.limit(1);
		if (!ownedApp) {
			throw new ORPCError("NOT_FOUND", { message: "Application not found." });
		}

		const [[provider], [hub], [existing]] = await Promise.all([
			db.select().from(tables.linkHubProvider).where(eq(tables.linkHubProvider.userId, options.userId)).limit(1),
			db.select().from(tables.linkHub).where(eq(tables.linkHub.userId, options.userId)).limit(1),
			db
				.select()
				.from(tables.applicationRef)
				.where(
					and(
						eq(tables.applicationRef.userId, options.userId),
						eq(tables.applicationRef.applicationId, options.applicationId),
					),
				)
				.limit(1),
		]);

		if (provider?.enabled) {
			const configuredLabel = provider.linkLabel?.trim() || undefined;
			if (existing?.externalUrl) {
				if (options.pinnedItemIds !== undefined) {
					await db
						.update(tables.applicationRef)
						.set({ pinnedItemIds: options.pinnedItemIds })
						.where(eq(tables.applicationRef.token, existing.token));
				}
				return {
					token: existing.token,
					url: existing.externalUrl,
					displayText: configuredLabel ?? existing.externalDisplayText ?? undefined,
					headerMode: provider.headerMode,
				};
			}

			const token = existing?.token ?? mintOpaqueRefToken(8);
			const apiKey = await decryptProviderApiKey(options.userId, provider.encryptedApiKey);
			const minted = await requestExternalMint({
				mintEndpoint: provider.mintEndpoint,
				apiKey,
				payload: {
					token,
					applicationId: ownedApp.id,
					company: ownedApp.company,
					role: ownedApp.role,
					callbackUrl: buildLinkHubCallbackUrl(),
				},
			});

			if (existing) {
				await db
					.update(tables.applicationRef)
					.set({
						externalUrl: minted.url,
						externalDisplayText: minted.displayText ?? null,
						...(options.pinnedItemIds !== undefined ? { pinnedItemIds: options.pinnedItemIds } : {}),
					})
					.where(eq(tables.applicationRef.token, existing.token));
			} else {
				const [inserted] = await db
					.insert(tables.applicationRef)
					.values({
						token,
						userId: options.userId,
						applicationId: options.applicationId,
						externalUrl: minted.url,
						externalDisplayText: minted.displayText ?? null,
						pinnedItemIds: options.pinnedItemIds ?? [],
					})
					.onConflictDoNothing({ target: [tables.applicationRef.userId, tables.applicationRef.applicationId] })
					.returning({ token: tables.applicationRef.token });
				if (!inserted) {
					const [winner] = await db
						.select()
						.from(tables.applicationRef)
						.where(
							and(
								eq(tables.applicationRef.userId, options.userId),
								eq(tables.applicationRef.applicationId, options.applicationId),
							),
						)
						.limit(1);
					if (winner?.externalUrl) {
						return {
							token: winner.token,
							url: winner.externalUrl,
							displayText: configuredLabel ?? winner.externalDisplayText ?? undefined,
							headerMode: provider.headerMode,
						};
					}
				}
			}

			return {
				token,
				url: minted.url,
				displayText: configuredLabel ?? minted.displayText,
				headerMode: provider.headerMode,
			};
		}

		if (!hub || !hub.enabled) return null;
		const hubLabel = hub.linkLabel?.trim() || undefined;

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
				...(hubLabel ? { displayText: hubLabel } : {}),
				headerMode: hub.headerMode,
			};
		}

		const token = mintOpaqueRefToken(8);
		const [inserted] = await db
			.insert(tables.applicationRef)
			.values({
				token,
				userId: options.userId,
				applicationId: options.applicationId,
				pinnedItemIds: options.pinnedItemIds ?? [],
			})
			.onConflictDoNothing({ target: [tables.applicationRef.userId, tables.applicationRef.applicationId] })
			.returning({ token: tables.applicationRef.token });
		const resolvedToken =
			inserted?.token ??
			(
				await db
					.select({ token: tables.applicationRef.token })
					.from(tables.applicationRef)
					.where(
						and(
							eq(tables.applicationRef.userId, options.userId),
							eq(tables.applicationRef.applicationId, options.applicationId),
						),
					)
					.limit(1)
			)[0]?.token ??
			token;
		return {
			token: resolvedToken,
			url: buildLinkHubUrl(hub.handle, resolvedToken),
			...(hubLabel ? { displayText: hubLabel } : {}),
			headerMode: hub.headerMode,
		};
	},

	async getApplicationEngagement(userId: string, applicationId: string) {
		const [[provider], [hub], [ref]] = await Promise.all([
			db.select().from(tables.linkHubProvider).where(eq(tables.linkHubProvider.userId, userId)).limit(1),
			db.select().from(tables.linkHub).where(eq(tables.linkHub.userId, userId)).limit(1),
			db
				.select()
				.from(tables.applicationRef)
				.where(and(eq(tables.applicationRef.userId, userId), eq(tables.applicationRef.applicationId, applicationId)))
				.limit(1),
		]);
		if (!ref) return null;

		const resolvedUrl =
			provider?.enabled && ref.externalUrl
				? ref.externalUrl
				: hub?.enabled
					? buildLinkHubUrl(hub.handle, ref.token)
					: (ref.externalUrl ?? (hub ? buildLinkHubUrl(hub.handle, ref.token) : null));
		if (!resolvedUrl) return null;

		const clickedRows = await db
			.select({
				itemId: tables.linkHubEvent.itemId,
				label: sql<string | null>`coalesce(${tables.linkHubItem.label}, ${tables.linkHubEvent.externalLabel})`,
				clicks: sql<number>`count(*)::int`,
			})
			.from(tables.linkHubEvent)
			.leftJoin(tables.linkHubItem, eq(tables.linkHubItem.id, tables.linkHubEvent.itemId))
			.where(and(eq(tables.linkHubEvent.token, ref.token), eq(tables.linkHubEvent.eventType, "click")))
			.groupBy(tables.linkHubEvent.itemId, tables.linkHubItem.label, tables.linkHubEvent.externalLabel);

		return {
			token: ref.token,
			url: resolvedUrl,
			openCount: ref.openCount,
			clickCount: ref.clickCount,
			firstOpenedAt: ref.firstOpenedAt?.toISOString() ?? null,
			lastOpenedAt: ref.lastOpenedAt?.toISOString() ?? null,
			clickedItems: clickedRows.map((row) => ({
				itemId: row.itemId,
				label: row.label ?? "Visited link",
				clicks: row.clicks,
			})),
		};
	},

	async recordCallbackEvent(options: {
		userId: string;
		token: string;
		eventType: "open" | "click";
		label?: string | undefined;
		userAgent?: string | undefined;
		asOrganization?: string | undefined;
	}): Promise<{ recorded: boolean; isFirstOpen: boolean; applicationId: string }> {
		const normalizedToken = options.token.trim().toLowerCase();
		const [ref] = await db
			.select()
			.from(tables.applicationRef)
			.where(and(eq(tables.applicationRef.token, normalizedToken), eq(tables.applicationRef.userId, options.userId)))
			.limit(1);

		if (!ref) {
			throw new ORPCError("NOT_FOUND", {
				message: "Application link token not found for this account.",
			});
		}

		if (options.userAgent !== undefined || options.asOrganization !== undefined) {
			const effectiveUserAgent = options.userAgent ?? "Mozilla/5.0";
			if (
				isLikelyAutomatedScanner({
					method: "POST",
					userAgent: effectiveUserAgent,
					asOrganization: options.asOrganization ?? null,
				})
			) {
				return { recorded: false, isFirstOpen: false, applicationId: ref.applicationId };
			}
		}

		const now = new Date();
		const isFirstOpen = options.eventType === "open" && ref.firstOpenedAt === null;
		const cleanLabel = options.label?.trim() || null;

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
				itemId: null,
				externalLabel: cleanLabel,
				createdAt: now,
			});
		});

		return {
			recorded: true,
			isFirstOpen,
			applicationId: ref.applicationId,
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
