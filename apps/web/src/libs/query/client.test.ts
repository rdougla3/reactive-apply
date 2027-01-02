import { describe, expect, it } from "vite-plus/test";
import { getQueryClient } from "./client";

describe("getQueryClient mutationCache", () => {
	it.each([false, true])(
		"invalidates data queries but excludes auth and flags after settlement (failure: %s)",
		async (fails) => {
			const queryClient = getQueryClient();

			const jobFeedKey = [["jobFeed", "recommended"], { input: { limit: 6 } }] as const;
			queryClient.setQueryData(["auth", "session"], { user: { id: "u-1" } });
			queryClient.setQueryData(["flags"], { disableSignups: false });
			queryClient.setQueryData(["resume", "list"], [{ id: "res-1" }]);
			queryClient.setQueryData(jobFeedKey, [{ id: "job-1" }]);

			const authQuery = queryClient.getQueryCache().find({ queryKey: ["auth", "session"] });
			const flagsQuery = queryClient.getQueryCache().find({ queryKey: ["flags"] });
			const resumeQuery = queryClient.getQueryCache().find({ queryKey: ["resume", "list"] });
			const jobFeedQuery = queryClient.getQueryCache().find({ queryKey: jobFeedKey });

			expect(authQuery?.isStale()).toBe(false);
			expect(flagsQuery?.isStale()).toBe(false);
			expect(resumeQuery?.isStale()).toBe(false);
			expect(jobFeedQuery?.isStale()).toBe(false);

			// Trigger a mutation that settles
			const mutation = queryClient.getMutationCache().build(queryClient, {
				mutationFn: async () => {
					if (fails) throw new Error("Unknown write outcome");
					return "success";
				},
			});
			if (fails) await expect(mutation.execute(undefined)).rejects.toThrow("Unknown write outcome");
			else await mutation.execute(undefined);

			// Resume and jobFeed queries are marked stale (jobFeed lazily via refetchType: "none")
			expect(resumeQuery?.isStale()).toBe(true);
			expect(jobFeedQuery?.isStale()).toBe(true);

			// Auth and flags are preserved (not stale)
			expect(authQuery?.isStale()).toBe(false);
			expect(flagsQuery?.isStale()).toBe(false);
		},
	);
});
