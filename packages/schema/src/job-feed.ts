import z from "zod";
import { canonicalOpportunityUrl } from "./applications/posting-url";
import { experienceLevelSchema, careerProfileUpdateSchema } from "./career";

export const jobFeedFiltersSchema = z.object({
	query: z.string().trim().max(300).optional(),
	remoteOnly: z.boolean().optional(),
	experienceLevel: experienceLevelSchema.optional(),
	limit: z.number().int().min(1).max(50).default(20),
});

/** All compensation amounts in discovery are annual base pay, in the stated currency. */
export const normalizedJobPostingSchema = z
	.object({
		externalKey: z.string().trim().min(1).max(250),
		source: z.enum([
			"greenhouse",
			"lever",
			"ashby",
			"remotive",
			"indeed",
			"linkedin",
			"glassdoor",
			"zip_recruiter",
			"web",
		]),
		company: z.string().trim().min(1).max(500),
		title: z.string().trim().min(1).max(500),
		location: z.string().trim().max(500).default(""),
		isRemote: z.boolean().default(false),
		experienceLevel: experienceLevelSchema.nullish().transform((v) => v ?? null),
		salaryMin: z
			.number()
			.int()
			.nonnegative()
			.max(2_000_000_000)
			.nullish()
			.transform((v) => v ?? null),
		salaryMax: z
			.number()
			.int()
			.nonnegative()
			.max(2_000_000_000)
			.nullish()
			.transform((v) => v ?? null),
		currency: z
			.string()
			.regex(/^[A-Z]{3}$/)
			.nullable()
			.default(null),
		applyUrl: z
			.url({ protocol: /^https?$/ })
			.max(2048)
			.transform((value, ctx) => {
				const clean = canonicalOpportunityUrl(value);
				if (!clean) {
					ctx.addIssue({ code: "custom", message: "Use a public job posting URL." });
					return z.NEVER;
				}
				return clean;
			}),
		description: z.string().max(32_000),
		postedAt: z.coerce.date(),
		publicationKnown: z.boolean().default(false),
		expiresAt: z.coerce.date(),
	})
	.refine((v) => v.salaryMin === null || v.salaryMax === null || v.salaryMin <= v.salaryMax, {
		message: "Minimum salary must not exceed maximum salary.",
		path: ["salaryMin"],
	});

export const internalJobsBatchSchema = z.object({
	postings: z.array(normalizedJobPostingSchema).max(200),
	runLease: z.string().uuid().optional(),
	completeRun: z.boolean().optional(),
	scan: z
		.object({ prefix: z.string().max(200), complete: z.boolean(), keys: z.array(z.string().max(250)).max(3000) })
		.optional(),
});
export type JobFeedFilters = z.infer<typeof jobFeedFiltersSchema>;

const careerDiscoverySettingsSchema = careerProfileUpdateSchema
	.pick({ excludedKeywords: true, experienceLevels: true, trackedAtsBoards: true })
	.required();

/** Shared by the web and native settings forms. Boards use one provider:slug per line. */
export function parseDiscoverySettings(excluded: string, levels: string[], boards: string) {
	return careerDiscoverySettingsSchema.parse({
		excludedKeywords: excluded
			.split(/[,\n]/)
			.map((v) => v.trim())
			.filter(Boolean),
		experienceLevels: levels,
		trackedAtsBoards: boards
			.split("\n")
			.map((v) => v.trim())
			.filter(Boolean)
			.map((line) => {
				const [provider, slug, ...extra] = line.split(":");
				return { provider, slug: extra.length ? "" : slug };
			}),
	});
}
