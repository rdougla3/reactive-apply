import { describe, expect, it } from "vite-plus/test";
import { parseAtsApiPayload, resolveAtsPublicApiTarget } from "./ats-url-resolver";

const stripTags = (html: string) =>
	html
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll(/<[^>]+>/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

describe("Smart ATS public JSON URL resolver", () => {
	it("maps Greenhouse, Lever, Ashby, and Workday posting URLs to their JSON API endpoints", () => {
		expect(resolveAtsPublicApiTarget("https://boards.greenhouse.io/cloudflare/jobs/6259102")).toEqual({
			provider: "greenhouse",
			boardSlug: "cloudflare",
			jobId: "6259102",
			apiUrl: "https://boards-api.greenhouse.io/v1/boards/cloudflare/jobs/6259102",
		});

		expect(
			resolveAtsPublicApiTarget("https://jobs.lever.co/oxidecomputer/a4f8b901-1122-3344-5566-778899aabbcc"),
		).toEqual({
			provider: "lever",
			siteSlug: "oxidecomputer",
			jobId: "a4f8b901-1122-3344-5566-778899aabbcc",
			apiUrl: "https://api.lever.co/v0/postings/oxidecomputer/a4f8b901-1122-3344-5566-778899aabbcc?mode=json",
		});

		expect(resolveAtsPublicApiTarget("https://jobs.ashbyhq.com/linear/9d4f2a10-2233-4455-8899")).toEqual({
			provider: "ashby",
			boardSlug: "linear",
			jobId: "9d4f2a10-2233-4455-8899",
			apiUrl: "https://api.ashbyhq.com/posting-api/job-board/linear",
		});

		expect(
			resolveAtsPublicApiTarget(
				"https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Systems-Engineer_JR1987654",
			),
		).toEqual({
			provider: "workday",
			tenant: "nvidia",
			site: "NVIDIAExternalCareerSite",
			apiUrl:
				"https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Systems-Engineer_JR1987654",
		});

		expect(resolveAtsPublicApiTarget("http://boards.greenhouse.io/insecure/jobs/123")).toBeNull();
	});

	it("normalizes Greenhouse and Workday JSON payloads into clean PagePosting objects", () => {
		const ghTarget = resolveAtsPublicApiTarget("https://boards.greenhouse.io/cloudflare/jobs/6259102");
		if (!ghTarget) throw new Error("Expected Greenhouse target");
		const ghParsed = parseAtsApiPayload(
			ghTarget,
			{
				title: "Systems Engineer",
				company_name: "Cloudflare",
				location: { name: "Austin, TX (Hybrid)" },
				content: "&lt;p&gt;Build high-reliability edge systems.&lt;/p&gt;",
			},
			stripTags,
		);
		expect(ghParsed).toMatchObject({
			role: "Systems Engineer",
			company: "Cloudflare",
			location: "Austin, TX (Hybrid)",
			description: "Build high-reliability edge systems.",
		});

		const wdTarget = resolveAtsPublicApiTarget(
			"https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Santa-Clara/Engineer_JR1",
		);
		if (!wdTarget) throw new Error("Expected Workday target");
		const wdParsed = parseAtsApiPayload(
			wdTarget,
			{
				jobPostingInfo: {
					title: "Senior Systems Engineer",
					location: "US, CA, Santa Clara",
					jobDescription: "<p>Design GPU cluster software.</p>",
				},
			},
			stripTags,
		);
		expect(wdParsed).toMatchObject({
			role: "Senior Systems Engineer",
			company: "Nvidia",
			location: "US, CA, Santa Clara",
			description: "Design GPU cluster software.",
		});
	});
});
