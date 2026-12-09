import z from "zod";
import { LINK_HUB_HEADER_MODES } from "@reactive-resume/db/schema";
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
				headerMode: z.enum(LINK_HUB_HEADER_MODES).optional(),
				enabled: z.boolean().optional(),
				items: z.array(linkHubItemInputSchema).max(25),
			}),
		)
		.output(linkHubOutputSchema.unwrap())
		.handler(({ context, input }) => linkHubService.upsert({ ...input, userId: context.user.id })),

	mintApplicationRef: protectedProcedure
		.route({
			method: "POST",
			path: "/link-hub/refs",
			tags: ["Link Hub"],
			operationId: "mintApplicationLinkHubRef",
			summary: "Mint or retrieve an application's tracked Link Hub URL",
			description:
				"Returns the opaque `/u/{handle}/{token}` referral URL tied to a specific job application, or null when Link Hub is disabled.",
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
			summary: "Get verified Link Hub opens and clicks for an application",
			description:
				"Returns human-verified open counts, timestamps, and per-link click breakdown for an application's Link Hub token.",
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
