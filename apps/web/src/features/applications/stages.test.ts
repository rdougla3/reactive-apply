import { describe, expect, it } from "vite-plus/test";
import { filterDefaultConsiderationApplications, isUnderConsiderationStatus } from "./stages";

describe("default Under Consideration application filter", () => {
	it("shows only Under Consideration roles by default when active applications exist, hiding unsubmitted saved drafts", () => {
		const sample = [
			{ id: "draft-1", status: "saved" as const },
			{ id: "active-1", status: "applied" as const },
			{ id: "active-2", status: "screening" as const },
			{ id: "closed-1", status: "closed" as const },
		];

		expect(isUnderConsiderationStatus("saved")).toBe(false);
		expect(isUnderConsiderationStatus("closed")).toBe(false);
		expect(isUnderConsiderationStatus("applied")).toBe(true);
		expect(isUnderConsiderationStatus("interview")).toBe(true);

		const defaultVisible = filterDefaultConsiderationApplications(sample, { showDrafts: false });
		expect(defaultVisible.map((a) => a.id)).toEqual(["active-1", "active-2", "closed-1"]);

		const withDrafts = filterDefaultConsiderationApplications(sample, { showDrafts: true });
		expect(withDrafts.map((a) => a.id)).toEqual(["draft-1", "active-1", "active-2", "closed-1"]);
	});

	it("still displays saved drafts when the user has zero submitted applications yet", () => {
		const onlyDrafts = [{ id: "draft-only", status: "saved" as const }];
		expect(filterDefaultConsiderationApplications(onlyDrafts, { showDrafts: false })).toEqual(onlyDrafts);
	});
});
