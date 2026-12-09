// Browser Web Push Service Worker for Applicant Dashboard inquiry alerts
self.addEventListener("push", (event) => {
	let payload = {
		title: "Applicant Dashboard — Inquiry Received",
		body: "An employer sent an update requiring your attention.",
		url: "/dashboard/applications",
	};
	if (event.data) {
		try {
			const parsed = event.data.json();
			payload = {
				title: parsed.title || payload.title,
				body: parsed.body || payload.body,
				url: parsed.url || payload.url,
			};
		} catch {
			payload.body = event.data.text() || payload.body;
		}
	}
	event.waitUntil(
		self.registration.showNotification(payload.title, {
			body: payload.body,
			icon: "/pwa-192x192.png",
			badge: "/pwa-64x64.png",
			data: { url: payload.url },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const targetUrl = event.notification.data?.url || "/dashboard/applications";
	event.waitUntil(
		self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
			for (const client of windowClients) {
				if ("focus" in client) {
					client.navigate(targetUrl);
					return client.focus();
				}
			}
			return self.clients.openWindow(targetUrl);
		}),
	);
});
