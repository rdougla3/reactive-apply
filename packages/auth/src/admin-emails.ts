import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";

/**
 * Checks whether an account qualifies for automatic promotion to `role = "admin"` via `ADMIN_EMAILS`.
 * Promotion strictly requires `emailVerified === true` so unverified sign-ups cannot claim admin privileges.
 */
export function shouldPromoteVerifiedAdmin(
	actor: {
		email?: string | null | undefined;
		emailVerified?: boolean | null | undefined;
		role?: string | null | undefined;
	},
	adminEmails: readonly string[] = env.ADMIN_EMAILS,
): boolean {
	if (!actor.emailVerified || actor.role === "admin") return false;
	const normalized = actor.email?.trim().toLowerCase();
	return Boolean(normalized && adminEmails.includes(normalized));
}

/**
 * Idempotently promotes verified user accounts matching `ADMIN_EMAILS` to `role = "admin"`.
 */
export async function syncAdminEmails(adminEmails: readonly string[] = env.ADMIN_EMAILS): Promise<number> {
	const normalized = [...new Set(adminEmails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
	if (normalized.length === 0) return 0;

	const promoted = await db
		.update(schema.user)
		.set({ role: "admin" })
		.where(
			and(
				eq(schema.user.emailVerified, true),
				ne(schema.user.role, "admin"),
				inArray(sql`lower(${schema.user.email})`, normalized),
			),
		)
		.returning({ id: schema.user.id });

	return promoted.length;
}
