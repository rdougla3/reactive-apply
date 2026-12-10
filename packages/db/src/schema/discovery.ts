import * as pg from "drizzle-orm/pg-core";
import { generateId } from "@reactive-resume/utils/string";
import { jobPosting } from "./applicant";
import { user } from "./auth";

/** Durable public-content cache and cross-process request lease. Private searches cascade with their owner. */
export const discoveryCache = pg.pgTable(
	"discovery_cache",
	{
		key: pg.text("key").primaryKey(),
		userId: pg.text("user_id").references(() => user.id, { onDelete: "cascade" }),
		value: pg.jsonb("value").$type<unknown>(),
		freshUntil: pg.timestamp("fresh_until", { withTimezone: true }).notNull().defaultNow(),
		staleUntil: pg.timestamp("stale_until", { withTimezone: true }).notNull().defaultNow(),
		lease: pg.text("lease"),
		leaseUntil: pg.timestamp("lease_until", { withTimezone: true }),
	},
	(t) => [pg.index().on(t.userId), pg.index().on(t.staleUntil)],
);

/** Global daily/monthly and per-account durable limits. Integer microdollars avoid rounding races. */
export const discoveryBudget = pg.pgTable(
	"discovery_budget",
	{
		key: pg.text("key").primaryKey(),
		userId: pg.text("user_id").references(() => user.id, { onDelete: "cascade" }),
		spent: pg.integer("spent").notNull().default(0),
		expiresAt: pg.timestamp("expires_at", { withTimezone: true }).notNull(),
	},
	(t) => [pg.index().on(t.userId), pg.index().on(t.expiresAt)],
);

export const jobPostingAlias = pg.pgTable(
	"job_posting_alias",
	{
		key: pg.text("key").primaryKey(),
		postingId: pg
			.text("posting_id")
			.notNull()
			.references(() => jobPosting.id, { onDelete: "cascade" }),
	},
	(t) => [pg.index().on(t.postingId)],
);

/** Each conservative reservation is retained for operator reconciliation; never stores URLs, queries or keys. */
export const discoveryUsage = pg.pgTable(
	"discovery_usage",
	{
		id: pg
			.text("id")
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg.text("user_id").references(() => user.id, { onDelete: "set null" }),
		operation: pg.text("operation").notNull(),
		reservedMicrodollars: pg.integer("reserved_microdollars").notNull(),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [pg.index().on(t.userId), pg.index().on(t.createdAt)],
);
