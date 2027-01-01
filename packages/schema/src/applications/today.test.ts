import { describe, expect, it } from "vite-plus/test";
import { selectRecentSavedApplications, summarizeApplicationPipeline } from "./today";

describe("Today application pipeline & saved pickup selectors", () => {
	it("counts active stages excluding closed applications and orders recent saved drafts by updatedAt desc", () => {
		const apps = [
			{
				id: "saved-older",
				status: "saved" as const,
				createdAt: "2026-12-20T10:00:00Z",
				updatedAt: "2026-12-21T10:00:00Z",
			},
			{
				id: "applied-1",
				status: "applied" as const,
				createdAt: "2026-12-22T10:00:00Z",
				updatedAt: "2026-12-29T10:00:00Z",
			},
			{
				id: "saved-newest",
				status: "saved" as const,
				createdAt: "2026-12-25T10:00:00Z",
				updatedAt: "2026-12-30T10:00:00Z",
			},
			{
				id: "closed-1",
				status: "closed" as const,
				createdAt: "2026-12-10T10:00:00Z",
				updatedAt: "2026-12-31T10:00:00Z",
			},
			{
				id: "saved-mid",
				status: "saved" as const,
				createdAt: "2026-12-24T10:00:00Z",
				updatedAt: "2026-12-26T10:00:00Z",
			},
			{
				id: "saved-fourth",
				status: "saved" as const,
				createdAt: "2026-12-18T10:00:00Z",
				updatedAt: "2026-12-19T10:00:00Z",
			},
		];

		expect(summarizeApplicationPipeline(apps)).toEqual({
			activeTotal: 5,
			counts: {
				saved: 4,
				applied: 1,
				screening: 0,
				interview: 0,
				offer: 0,
			},
		});

		const picked = selectRecentSavedApplications(apps, 3);
		expect(picked.totalSaved).toBe(4);
		expect(picked.items.map((item) => item.id)).toEqual(["saved-newest", "saved-mid", "saved-older"]);
	});
});
