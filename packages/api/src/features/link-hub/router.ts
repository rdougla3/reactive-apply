import z from "zod";
import { LINK_HUB_HEADER_MODES, LINK_HUB_PROVIDER_TEST_STATUSES } from "@reactive-resume/db/schema";
import { protectedProcedure } from "../../context";
import { linkHubService } from "./service";

const linkHubItemInputSchema = z.object({
	id: z.string().min(1).max(64).optional(),
	label: z.string().trim().min(1).max(100),
	url: z.string().trim().min(1).max(2000),
	icon: z.string().trim().max(64).nullish(),
	skillTags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

const linkHubOutputSchema = z
	.object({
		userId: z.string(),
		handle: z.string(),
		displayName: z.string(),
		headline: z.string().nullable(),
		linkLabel: z.string().nullable(),
		headerMode: z.enum(LINK_HUB_HEADER_MODES),
		enabled: z.boolean(),
		publicUrl: z.string(),
		items: z.array(
			z.object({
				id: z.string(),
				userId: z.string(),
				label: z.string(),
				url: z.string(),
				icon: z.string().nullable(),
				skillTags: z.array(z.string()),
				sortOrder: z.number(),
			}),
		),
	})
	.nullable();

const customProviderOutputSchema = z.object({
	enabled: z.boolean(),
	mintEndpoint: z.string(),
	hasApiKey: z.boolean(),
	apiKeyPreview: z.string().nullable(),
	linkLabel: z.string(),
	headerMode: z.enum(LINK_HUB_HEADER_MODES),
	lastTestedAt: z.string().nullable(),
	lastTestStatus: z.enum(LINK_HUB_PROVIDER_TEST_STATUSES).nullable(),
	callbackUrl: z.string(),
	encryptionConfigured: z.boolean(),
});

export const linkHubRouter = {
	getMine: protectedProcedure
		.route({
			method: "GET",
			path: "/link-hub",
			tags: ["Link Hub"],
			operationId: "getMyLinkHub",
			summary: "Get the current user's Hosted Link Hub",
			description: "Returns the user's Hosted Link Hub configuration and ordered links, or null if not configured.",
		})
		.input(z.object({}).optional())
		.output(linkHubOutputSchema)
		.handler(({ context }) => linkHubService.getMine(context.user.id)),

	upsert: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub",
			tags: ["Link Hub"],
			operationId: "upsertMyLinkHub",
			summary: "Create or update the user's Hosted Link Hub",
			description: "Configures the user's `/u/{handle}` Link Hub and replaces its ordered social/portfolio links.",
		})
		.input(
			z.object({
				handle: z.string().trim().min(3).max(30),
				displayName: z.string().trim().min(1).max(120),
				headline: z.string().trim().max(240).nullish(),
				linkLabel: z.string().trim().max(100).nullish(),
				headerMode: z.enum(LINK_HUB_HEADER_MODES).optional(),
				enabled: z.boolean().optional(),
				items: z.array(linkHubItemInputSchema).max(25),
			}),
		)
		.output(linkHubOutputSchema.unwrap())
		.handler(({ context, input }) => linkHubService.upsert({ ...input, userId: context.user.id })),

	getCustomProvider: protectedProcedure
		.route({
			method: "GET",
			path: "/link-hub/provider",
			tags: ["Link Hub"],
			operationId: "getCustomLinkHubProvider",
			summary: "Get the user's custom pass-minting provider configuration",
			description:
				"Returns the custom external pass-minting endpoint configuration, masked API key preview, and OpenAPI callback URL.",
		})
		.input(z.object({}).optional())
		.output(customProviderOutputSchema)
		.handler(({ context }) => linkHubService.getCustomProvider(context.user.id)),

	upsertCustomProvider: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub/provider",
			tags: ["Link Hub"],
			operationId: "upsertCustomLinkHubProvider",
			summary: "Configure a custom external pass-minting endpoint",
			description:
				"Saves the user's external pass-minting endpoint URL, encrypts the API key at rest, and configures PDF header link placement.",
		})
		.input(
			z.object({
				enabled: z.boolean(),
				mintEndpoint: z.string().trim().min(1).max(2000),
				apiKey: z.string().trim().max(512).optional(),
				linkLabel: z.string().trim().max(100).nullish(),
				headerMode: z.enum(LINK_HUB_HEADER_MODES).optional(),
			}),
		)
		.output(customProviderOutputSchema)
		.handler(({ context, input }) =>
			linkHubService.upsertCustomProvider({
				userId: context.user.id,
				enabled: input.enabled,
				mintEndpoint: input.mintEndpoint,
				apiKey: input.apiKey,
				linkLabel: input.linkLabel,
				headerMode: input.headerMode,
			}),
		),

	deleteCustomProvider: protectedProcedure
		.route({
			method: "DELETE",
			path: "/link-hub/provider",
			tags: ["Link Hub"],
			operationId: "deleteCustomLinkHubProvider",
			summary: "Remove the custom pass-minting provider configuration",
			description: "Deletes the user's custom pass-minting endpoint and encrypted API key.",
		})
		.input(z.object({}).optional())
		.output(customProviderOutputSchema)
		.handler(({ context }) => linkHubService.deleteCustomProvider(context.user.id)),

	testCustomProvider: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub/provider/test",
			tags: ["Link Hub"],
			operationId: "testCustomLinkHubProvider",
			summary: "Verify connectivity and credentials for a custom pass-minting endpoint",
			description:
				"Sends a dry-run `{ testOnly: true }` request to the configured or supplied minting endpoint and verifies a valid HTTPS URL response.",
		})
		.input(
			z
				.object({
					mintEndpoint: z.string().trim().max(2000).optional(),
					apiKey: z.string().trim().max(512).optional(),
				})
				.optional(),
		)
		.output(
			z.object({
				ok: z.literal(true),
				sampleUrl: z.string(),
				testedAt: z.string(),
			}),
		)
		.handler(({ context, input }) =>
			linkHubService.testCustomProvider({
				userId: context.user.id,
				mintEndpoint: input?.mintEndpoint,
				apiKey: input?.apiKey,
			}),
		),

	recordCallbackEvent: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub/events",
			tags: ["Link Hub"],
			operationId: "recordLinkHubCallbackEvent",
			summary: "Record a recruiter open or click callback from an external pass minter",
			description:
				"Records a verified recruiter open or click event for an application's minted pass token. Authenticate with `x-api-key` or an OAuth bearer token with `api:write` access.",
		})
		.input(
			z.object({
				token: z
					.string()
					.trim()
					.regex(/^[a-z0-9]{4,24}$/)
					.describe("The opaque application token provided to your minting endpoint."),
				eventType: z
					.enum(["open", "click"])
					.describe(
						"Use `open` when a recruiter opens the portfolio pass URL, and `click` for page or demo interactions.",
					),
				label: z
					.string()
					.trim()
					.min(1)
					.max(120)
					.optional()
					.describe("Human-readable page, project, or link label for `click` events."),
				userAgent: z
					.string()
					.trim()
					.max(512)
					.optional()
					.describe(
						"Optional visitor User-Agent string so Reactive Apply can filter automated bots and link previews.",
					),
				asOrganization: z
					.string()
					.trim()
					.max(200)
					.optional()
					.describe(
						"Optional visitor ASN organization (such as Cloudflare `request.cf.asOrganization`) for email-scanner filtering.",
					),
			}),
		)
		.output(
			z.object({
				recorded: z.boolean(),
				isFirstOpen: z.boolean(),
				applicationId: z.string(),
			}),
		)
		.handler(({ context, input }) =>
			linkHubService.recordCallbackEvent({
				userId: context.user.id,
				token: input.token,
				eventType: input.eventType,
				label: input.label,
				userAgent: input.userAgent,
				asOrganization: input.asOrganization,
			}),
		),

	mintApplicationRef: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub/refs",
			tags: ["Link Hub"],
			operationId: "mintApplicationLinkHubRef",
			summary: "Mint or retrieve an application's tracked Link Hub or pass URL",
			description:
				"Returns the tracked portfolio pass URL (via the custom pass minter when enabled) or `/u/{handle}/{token}` referral URL tied to a specific job application.",
		})
		.input(
			z.object({
				applicationId: z.string().min(1),
				pinnedItemIds: z.array(z.string().min(1)).max(10).optional(),
			}),
		)
		.output(
			z
				.object({
					token: z.string(),
					url: z.string(),
					displayText: z.string().optional(),
					headerMode: z.enum(LINK_HUB_HEADER_MODES),
				})
				.nullable(),
		)
		.handler(({ context, input }) =>
			linkHubService.ensureApplicationRef({
				userId: context.user.id,
				applicationId: input.applicationId,
				pinnedItemIds: input.pinnedItemIds,
			}),
		),

	applicationEngagement: protectedProcedure
		.route({
			method: "GET",
			path: "/link-hub/applications/{applicationId}/engagement",
			tags: ["Link Hub"],
			operationId: "getApplicationLinkHubEngagement",
			summary: "Get verified Link Hub or pass opens and clicks for an application",
			description:
				"Returns human-verified open counts, timestamps, and per-link or per-page click breakdown for an application's tracked token.",
		})
		.input(z.object({ applicationId: z.string().min(1) }))
		.output(
			z
				.object({
					token: z.string(),
					url: z.string(),
					openCount: z.number(),
					clickCount: z.number(),
					firstOpenedAt: z.string().nullable(),
					lastOpenedAt: z.string().nullable(),
					clickedItems: z.array(
						z.object({
							itemId: z.string().nullable(),
							label: z.string(),
							clicks: z.number(),
						}),
					),
				})
				.nullable(),
		)
		.handler(({ context, input }) => linkHubService.getApplicationEngagement(context.user.id, input.applicationId)),
};
