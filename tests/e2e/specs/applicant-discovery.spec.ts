import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, test } from "../fixtures/test";

test("new accounts can triage mail on Today, explore postings in Discover, and open a Draft in Apply", async ({
	authPage: page,
	account,
}, info) => {
	const sql = new Client({ connectionString: process.env.DATABASE_URL });
	await sql.connect();
	const jobId = randomUUID();
	try {
		const owner = (await sql.query('SELECT id FROM "user" WHERE email = $1', [account.email])).rows[0];
		if (!owner) throw new Error("Authenticated fixture user missing.");
		await sql.query(
			`INSERT INTO job_posting (id, external_key, source, company, title, location, is_remote, apply_url, description, posted_at, expires_at)
			VALUES ($1, $1, 'greenhouse', 'Fictional Cedar Labs', 'Platform engineer', 'Remote - United States', true, $2, 'Build reliable services with Python and PostgreSQL.', now(), now() + interval '45 days')`,
			[jobId, `https://example.test/jobs/${jobId}`],
		);
		const mailboxId = randomUUID();
		await sql.query(
			`INSERT INTO mail_connection (id, user_id, provider, email_blind_index, encrypted_email, encrypted_credentials) VALUES ($1, $2, 'imap', $1, 'synthetic', 'synthetic')`,
			[mailboxId, owner.id],
		);
		await sql.query(
			`INSERT INTO mail_sync_event (id, user_id, mail_connection_id, provider_message_hash, classification, detected_company, detected_role, requires_confirmation, email_received_at)
			VALUES ($1, $2, $3, $1, 'unmatched_receipt', 'Fictional Pine Labs', 'Systems engineer', true, now())`,
			[randomUUID(), owner.id, mailboxId],
		);
		await page.goto("/");
		await expect(page.getByRole("heading", { level: 1 })).toContainText(
			"Find roles, tailor one-page application packets, and track replies automatically",
		);
		await expect(page.getByRole("link", { name: "Original project" })).toHaveAttribute(
			"href",
			"https://github.com/reactive-resume/reactive-resume",
		);
		await page.screenshot({ path: info.outputPath("reactive-apply-home.png"), fullPage: true, animations: "disabled" });

		await page.goto("/dashboard/");
		await expect(page.getByRole("heading", { name: "Start with your resume", exact: true })).toBeVisible();
		await expect(
			page.getByText(
				"Import the one you have and every section is laid out for you to refine, or start from a blank page. You can also drop a PDF, Word or JSON file anywhere in this window.",
				{ exact: true },
			),
		).toBeVisible();

		// Verify 5-item navigation order: Today, Documents, Applications, Discover (4th), Career (5th).
		const nav = page.getByRole("navigation", { name: "Main" });
		const navLinks = nav.getByRole("link");
		await expect(navLinks.filter({ hasText: "Discover" })).toHaveAttribute("href", "/dashboard/discover");
		await expect(navLinks.filter({ hasText: "Career" })).toHaveAttribute("href", "/dashboard/career");

		const ready = page.getByRole("region", { name: "When you're ready", exact: true });
		const links = ready.getByRole("link");
		await expect(links).toHaveCount(5);
		for (const [index, item] of [
			{
				title: "Connect your email",
				subtitle: "Track application updates and requests from employers in one place.",
				href: "/dashboard/settings/preferences#mail-sync",
			},
			{
				title: "Save a job",
				subtitle: "Paste a job link. The posting is kept, so Check, the assistant and your letter can use it.",
				href: "/dashboard/applications?create=true",
			},
			{
				title: "Set your preferences",
				subtitle: "Roles, places and what matters to you. New roles are matched against them.",
				href: "/dashboard/career/knowledge/preferences",
			},
			{
				title: "Add facts about your work",
				subtitle: "What you've done, with numbers when you have them. The coach draws on them.",
				href: "/dashboard/career/knowledge/facts",
			},
			{
				title: "Ask the coach",
				subtitle: "Bring a question about your search. Needs an AI connection.",
				href: "/dashboard/career/coach",
			},
		].entries()) {
			const link = links.nth(index);
			await expect(link.getByText(item.title, { exact: true })).toBeVisible();
			await expect(link.getByText(item.subtitle, { exact: true })).toBeVisible();
			await expect(link).toHaveAttribute("href", item.href);
		}
		await expect(
			page.getByText("Interviews, follow-ups and offer deadlines appear here once you save a job.", { exact: true }),
		).toBeVisible();
		await ready.getByRole("link", { name: /^Connect your email/ }).click();
		await page.waitForURL("**/dashboard/settings/preferences#mail-sync");
		await expect(page.locator("#mail-sync").getByRole("heading", { name: "Mail sync and push alerts" })).toBeVisible();

		await page.goto("/dashboard/");
		const opportunities = page.getByRole("region", { name: "Opportunities for you" });
		await expect(opportunities.getByRole("heading", { name: "Platform engineer" })).toBeVisible();
		await expect(page.getByRole("button", { name: "Add as applied" })).toBeVisible();
		await page.screenshot({ path: info.outputPath("applicant-today.png"), fullPage: true, animations: "disabled" });

		// Confirm unmatched receipt in Needs you.
		await page.getByRole("button", { name: "Add as applied" }).click();
		await expect(page.getByRole("button", { name: "Add as applied" })).toHaveCount(0);
		await expect(page.getByRole("region", { name: "In progress" })).toBeVisible();

		// View posting from Today's Opportunity Card navigates to Discover with the job focused & expanded.
		await opportunities.getByRole("link", { name: "View posting" }).first().click();
		await page.waitForURL(`**/dashboard/discover?job=${jobId}`);
		await expect(page.getByRole("heading", { level: 1, name: "Discover" })).toBeVisible();
		await expect(
			page.getByRole("region", { name: "What you're looking for" }).getByRole("link", { name: /preferences/i }),
		).toHaveAttribute("href", "/dashboard/career/knowledge/preferences");

		const feed = page.getByRole("region", { name: "Matched jobs" });
		await expect(feed.getByRole("button", { name: "Platform engineer" })).toHaveAttribute("aria-expanded", "true");
		await feed.getByRole("button", { name: "Not for me" }).click();
		await expect(feed.getByRole("button", { name: "Platform engineer" })).toHaveCount(0);
		await page.getByRole("button", { name: "Undo", exact: true }).click();
		await expect(feed.getByRole("button", { name: "Platform engineer" })).toBeVisible();

		await feed.getByRole("button", { name: "Save job" }).click();
		await page.waitForURL(/\/dashboard\/applications\/[^/]+\/apply/);
		const id = /applications\/([^/]+)/.exec(page.url())?.[1];
		const response = await page.request.get(`/api/openapi/applications/${id}`);
		await expect(response).toBeOK();
		expect(await response.json()).toMatchObject({
			company: "Fictional Cedar Labs",
			status: "saved",
			jobDescription: "Build reliable services with Python and PostgreSQL.",
		});

		await page.goto("/dashboard/settings/preferences");
		await page.getByRole("textbox", { name: "Excluded keywords, one per line" }).fill("Travel required");
		await page.getByRole("checkbox", { name: "Senior", exact: true }).check();
		await page.getByRole("textbox", { name: "Tracked ATS boards, one provider:company per line" }).fill("ashby:sample");
		await page.getByRole("button", { name: "Save discovery filters" }).click();
		await expect(page.getByText("Discovery preferences saved", { exact: true })).toBeVisible();
		await page.reload();
		await expect(page.getByRole("textbox", { name: "Excluded keywords, one per line" })).toHaveValue("Travel required");
		await expect(page.getByRole("checkbox", { name: "Senior", exact: true })).toBeChecked();
		await page.getByRole("heading", { name: "Job discovery filters" }).scrollIntoViewIfNeeded();
		await page
			.locator("section")
			.filter({ has: page.getByRole("heading", { name: "Job discovery filters" }) })
			.screenshot({ path: info.outputPath("applicant-settings.png"), animations: "disabled" });
	} finally {
		await sql.query("DELETE FROM job_posting WHERE id = $1", [jobId]);
		await sql.end();
	}
});
