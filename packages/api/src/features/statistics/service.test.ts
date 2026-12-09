import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("@reactive-resume/db/client", () => ({ db: {} }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

it("does not claim the upstream project's stars when GitHub is unavailable", async () => {
	const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unavailable"));
	vi.stubGlobal("fetch", request);
	const { statisticsService } = await import("./service");
	expect(await statisticsService.getStarCount()).toBe(0);
	expect(request).toHaveBeenCalledWith("https://api.github.com/repos/rdougla3/reactive-apply", expect.any(Object));
});
