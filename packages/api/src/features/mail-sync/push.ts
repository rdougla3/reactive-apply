import type { PushSubscription } from "@block65/webcrypto-web-push";
import { buildPushPayload } from "@block65/webcrypto-web-push";
import { eq } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { webPushSubscription } from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { decryptJsonField } from "@reactive-resume/utils/field-crypto";
import { fetchPublic } from "@reactive-resume/utils/url-security.node";

/** Delivery is best effort: mail events remain visible in Today if a push service is unavailable. */
export async function sendInquiryPush(alert: { userId: string; title: string; url: string }): Promise<void> {
	if (!env.ENCRYPTION_SECRET || !env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY || !env.VAPID_SUBJECT) return;
	const rows = await db
		.select()
		.from(webPushSubscription)
		.where(eq(webPushSubscription.userId, alert.userId))
		.limit(25);
	await Promise.all(
		rows.map(async (row) => {
			try {
				const subscription = await decryptJsonField<PushSubscription>(
					row.encryptedSubscription,
					env.ENCRYPTION_SECRET ?? "",
					`push_subscription:${alert.userId}`,
				);
				const payload = await buildPushPayload(
					{ data: { title: alert.title.slice(0, 200), url: alert.url }, options: { ttl: 3600, urgency: "high" } },
					{ ...subscription, expirationTime: null },
					{
						subject: env.VAPID_SUBJECT,
						publicKey: env.VAPID_PUBLIC_KEY,
						privateKey: env.VAPID_PRIVATE_KEY,
					},
				);
				const response = await fetchPublic(subscription.endpoint, { ...payload, signal: AbortSignal.timeout(10_000) });
				await response.body?.cancel();
				if (response.status === 404 || response.status === 410)
					await db.delete(webPushSubscription).where(eq(webPushSubscription.id, row.id));
				else if (response.ok)
					await db
						.update(webPushSubscription)
						.set({ lastDeliveredAt: new Date() })
						.where(eq(webPushSubscription.id, row.id));
			} catch {
				// Never log mailbox names, subscription endpoints, or notification contents.
				console.warn("[mail-sync] push delivery unavailable");
			}
		}),
	);
}
