import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { truncateCascade } from "../../test-database";

const fixture = vi.hoisted(() => ({
	db: undefined as ReturnType<typeof drizzle> | undefined,
	fetchPublic: vi.fn(),
}));

vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.example.test",
		ENCRYPTION_SECRET: "isolated-test-encryption-secret-32-characters",
	},
}));

vi.mock("@reactive-resume/utils/url-security.node", async () => {
	const actual = await vi.importActual<typeof import("@reactive-resume/utils/url-security.node")>(
		"@reactive-resume/utils/url-security.node",
	);
	return {
		...actual,
		fetchPublic: fixture.fetchPublic,
	};
});

const { linkHubService } = await import("./service");
const databaseUrl = process.env.INTEGRATIONS_TEST_DATABASE_URL ?? process.env.COVER_LETTER_TEST_DATABASE_URL;

describe.runIf(Boolean(databaseUrl))("linkHubService linkLabel integration", () => {
	let pool: Pool;

	beforeAll(() => {
		pool = new Pool({ connectionString: databaseUrl });
		fixture.db = drizzle({ client: pool });
	});

	afterAll(async () => {
		await pool?.end();
	});

	beforeEach(async () => {
		fixture.fetchPublic.mockReset();
		await truncateCascade(pool, ['"user"']);
		await fixture.db?.insert(tables.user).values({
			id: "user-1",
			name: "Ada Lovelace",
			email: "ada@example.test",
			username: "ada",
			displayUsername: "ada",
		});
		await fixture.db?.insert(tables.application).values({
			id: "app-1",
			userId: "user-1",
			company: "Acme Cloud",
			role: "Systems Engineer",
		});
	});

	it("applies custom pass minter linkLabel on newly minted and already-minted passes, and falls back when cleared", async () => {
		fixture.fetchPublic.mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: true, url: "https://portfolio.example.test/p/k7m9x2p4" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
		);

		const saved = await linkHubService.upsertCustomProvider({
			userId: "user-1",
			enabled: true,
			mintEndpoint: "https://portfolio.example.test/api/passes/mint",
			apiKey: "secret-mint-key-12345678",
			linkLabel: "  Portfolio  ",
			headerMode: "alongside",
		});
		expect(saved.linkLabel).toBe("Portfolio");

		const minted = await linkHubService.ensureApplicationRef({ userId: "user-1", applicationId: "app-1" });
		expect(minted).toMatchObject({
			url: "https://portfolio.example.test/p/k7m9x2p4",
			displayText: "Portfolio",
			headerMode: "alongside",
		});

		// Updating linkLabel updates displayText on subsequent exports even when the pass token was already minted.
		await linkHubService.upsertCustomProvider({
			userId: "user-1",
			enabled: true,
			mintEndpoint: "https://portfolio.example.test/api/passes/mint",
			linkLabel: "Recruiter Pass",
			headerMode: "consolidate",
		});
		const updated = await linkHubService.ensureApplicationRef({ userId: "user-1", applicationId: "app-1" });
		expect(updated).toMatchObject({
			url: "https://portfolio.example.test/p/k7m9x2p4",
			displayText: "Recruiter Pass",
			headerMode: "consolidate",
		});

		// Clearing linkLabel leaves displayText undefined so exports print the address.
		await linkHubService.upsertCustomProvider({
			userId: "user-1",
			enabled: true,
			mintEndpoint: "https://portfolio.example.test/api/passes/mint",
			linkLabel: "   ",
			headerMode: "consolidate",
		});
		const cleared = await linkHubService.ensureApplicationRef({ userId: "user-1", applicationId: "app-1" });
		expect(cleared?.displayText).toBeUndefined();
		expect(fixture.fetchPublic).toHaveBeenCalledTimes(1);
	});

	it("applies Hosted Link Hub linkLabel when custom pass minter is off", async () => {
		const hub = await linkHubService.upsert({
			userId: "user-1",
			handle: "adalovelace",
			displayName: "Ada Lovelace",
			linkLabel: "Portfolio",
			enabled: true,
			headerMode: "alongside",
			items: [{ label: "Site", url: "https://portfolio.example.test" }],
		});
		expect(hub.linkLabel).toBe("Portfolio");

		const ref = await linkHubService.ensureApplicationRef({ userId: "user-1", applicationId: "app-1" });
		expect(ref).toMatchObject({
			url: expect.stringMatching(/^https:\/\/applicant\.example\.test\/u\/adalovelace\//),
			displayText: "Portfolio",
			headerMode: "alongside",
		});
	});
});
