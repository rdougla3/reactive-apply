import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ search: vi.fn(), exa: vi.fn(), inspect: vi.fn(), cache: vi.fn(), active: true }));
vi.mock("@reactive-resume/env/server", () => ({
	env: {
		DISCOVERY_ENABLED: true,
		WEB_SEARCH_SEARXNG_URL: "http://private-search:8080",
		WEB_ACCESS_PROVIDER: "exa",
		WEB_ACCESS_API_KEY: "synthetic-key",
		DISCOVERY_EXA_SEARCH_TYPE: "lite",
	},
}));
vi.mock("@reactive-resume/db/client", () => ({
	db: {
		select: () => {
			const chain = {
				from: () => chain,
				innerJoin: () => chain,
				leftJoin: () => chain,
				where: () =>
					Object.assign(Promise.resolve([{ data: { targetRoles: ["Engineer"], locations: [] } }]), {
						limit: async () => (mocks.active ? [{ id: "approved-schedule" }] : []),
					}),
			};
			return chain;
		},
	},
}));
vi.mock("../web-access/shared", () => ({
	requestKey: (value: unknown) => JSON.stringify(value),
	cachedRequest: (...args: unknown[]) => mocks.cache(...args),
	providerRequest: (_provider: string, _signal: AbortSignal, load: () => Promise<unknown>) => load(),
	postingReader: (_signal: AbortSignal, load: () => Promise<unknown>) => load(),
}));
vi.mock("../applications/posting", () => ({
	searchJobPostings: mocks.search,
	inspectPosting: mocks.inspect,
	isListingUrl: (url: string) => url.endsWith("/jobs"),
}));
vi.mock("../web-access/exa", () => ({ searchExa: mocks.exa }));
import { discoveryPosting, discoverySearch } from "./discovery";

const signal = () => AbortSignal.timeout(5000);
const scope = { regions: ["US"], locations: [] };
beforeEach(() => {
	vi.clearAllMocks();
	mocks.active = true;
	mocks.cache.mockImplementation(
		(_parts: unknown, _owner: unknown, sharedSignal: AbortSignal, load: (signal: AbortSignal) => Promise<unknown>) =>
			load(sharedSignal),
	);
	mocks.search.mockResolvedValue([
		{ url: "https://public.example/job/one", title: "Engineer", description: "A public posting" },
	]);
	mocks.exa.mockResolvedValue([{ url: "https://public.example/job/two", title: "Engineer" }]);
});
it("keeps useful SearXNG results without sending a second search to Exa", async () => {
	expect(await discoverySearch("alice", "Engineer", scope, signal())).toMatchObject([{ provider: "searxng" }]);
	expect(mocks.exa).not.toHaveBeenCalled();
	expect(mocks.cache.mock.calls[0]?.[1]).toBeNull();
});
it("uses one Exa fallback for failed or clean-empty search and filters listing pages", async () => {
	mocks.search.mockRejectedValue(new Error("synthetic outage"));
	mocks.exa.mockResolvedValue([
		{ url: "https://public.example/jobs", title: "All jobs" },
		{ url: "https://public.example/job/two", title: "Engineer" },
	]);
	expect(await discoverySearch("alice", "Engineer", scope, signal())).toMatchObject([
		{ provider: "exa", url: "https://public.example/job/two" },
	]);
	expect(mocks.exa).toHaveBeenCalledTimes(1);
	mocks.search.mockResolvedValue([]);
	await discoverySearch("alice", "Engineer", scope, signal());
	expect(mocks.exa).toHaveBeenCalledTimes(2);
});
it("keeps custom query cache entries private and clean-empty results at six hours", async () => {
	mocks.search.mockResolvedValue([]);
	mocks.exa.mockResolvedValue([]);
	await discoverySearch("alice", "A private custom query", scope, signal());
	expect(mocks.cache.mock.calls.every((call) => call[1] === "alice")).toBe(true);
	const ttl = mocks.cache.mock.calls[0]?.[4] as (value: unknown[]) => number;
	expect(ttl([])).toBe(6 * 3_600_000);
	expect(ttl([{}])).toBe(86_400_000);
});
it("checks active account eligibility before any external search", async () => {
	mocks.active = false;
	await expect(discoverySearch("alice", "Engineer", scope, signal())).rejects.toMatchObject({ reason: "unavailable" });
	expect(mocks.search).not.toHaveBeenCalled();
	expect(mocks.exa).not.toHaveBeenCalled();
});
it("does not turn undated provider content into a fresh availability check", async () => {
	mocks.inspect.mockResolvedValue({
		posting: { text: "Public content", page: null, company: "" },
		availability: "unknown",
		checkedAt: null,
	});
	expect(await discoveryPosting("alice", "https://public.example/job/one", signal())).toMatchObject({
		checkedAt: null,
		availability: "unknown",
	});
});
it("coalesces identical structured role-location queries across subscribers with different saved location lists", async () => {
	await discoverySearch("alice", "Engineer · Chicago", { regions: ["US"], locations: ["Chicago", "Remote"] }, signal());
	await discoverySearch("bob", "Engineer · Chicago", { regions: ["US"], locations: ["Chicago", "Austin"] }, signal());
	expect(mocks.cache.mock.calls[0]?.[0]).toEqual(mocks.cache.mock.calls[1]?.[0]);
	expect(mocks.cache.mock.calls[0]?.[1]).toBeNull();
	expect(mocks.cache.mock.calls[1]?.[1]).toBeNull();
});
