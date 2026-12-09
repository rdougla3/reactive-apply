import z from "zod";
import { jobFeedFiltersSchema } from "@reactive-resume/schema/job-feed";
import { protectedProcedure } from "../../context";
import { jobFeedService } from "./service";

const idInput = z.object({ id: z.string().min(1).max(100) });
const jobOutput = z.object({
	id: z.string(),
	externalKey: z.string(),
	source: z.string(),
	company: z.string(),
	title: z.string(),
	location: z.string(),
	isRemote: z.boolean(),
	experienceLevel: z.string().nullable(),
	salaryMin: z.number().nullable(),
	salaryMax: z.number().nullable(),
	currency: z.string().nullable(),
	applyUrl: z.string(),
	description: z.string(),
	postedAt: z.string(),
	ingestedAt: z.string(),
	expiresAt: z.string(),
	matches: z.array(z.string()),
	unknowns: z.array(z.enum(["salary", "office"])),
	keywordOverlap: z.array(z.string()),
});

export const jobFeedRouter = {
	recommended: protectedProcedure
		.route({
			method: "GET",
			path: "/job-feed/recommended",
			tags: ["Job Feed"],
			operationId: "recommendedJobs",
			summary: "Find jobs matching career preferences",
		})
		.input(jobFeedFiltersSchema)
		.output(z.array(jobOutput))
		.handler(({ context, input }) => jobFeedService.recommended(context.user.id, input)),
	tailor: protectedProcedure
		.route({
			method: "POST",
			path: "/job-feed/{id}/tailor",
			tags: ["Job Feed"],
			operationId: "tailorJobPosting",
			summary: "Save a discovered job as an application draft",
		})
		.input(idInput)
		.output(z.object({ applicationId: z.string(), created: z.boolean() }))
		.handler(({ context, input }) => jobFeedService.tailor(context.user.id, input.id)),
	dismiss: protectedProcedure
		.route({
			method: "DELETE",
			path: "/job-feed/{id}",
			tags: ["Job Feed"],
			operationId: "dismissJobPosting",
			summary: "Dismiss a job for this account",
		})
		.input(idInput)
		.output(z.void())
		.handler(({ context, input }) => jobFeedService.dismiss(context.user.id, input.id)),
	undismiss: protectedProcedure
		.route({
			method: "POST",
			path: "/job-feed/{id}/restore",
			tags: ["Job Feed"],
			operationId: "restoreJobPosting",
			summary: "Restore a dismissed job for this account",
		})
		.input(idInput)
		.output(z.void())
		.handler(({ context, input }) => jobFeedService.undismiss(context.user.id, input.id)),
};
