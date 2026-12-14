import { applicationPacketSchema, packetFillPlan } from "@reactive-resume/schema/applications/autofill";
import { postingCaptureSchema } from "@reactive-resume/schema/applications/capture";

const installation = "https://applicant.observalabs.link";
const $ = (id) => document.getElementById(id);
const status = $("status");
let packet = null;
let approvedPacket = null;
let packetGeneration = 0;
function setPacket(value) {
	packet = value;
	approvedPacket = null;
	$("packet-reviewed").checked = false;
	$("fill-packet").disabled = true;
	$("packet-summary").textContent = "";
	$("fill-report").textContent = "";
}
$("open-sidepanel").hidden = !globalThis.chrome?.sidePanel?.open;
$("open-sidepanel")?.addEventListener("click", async () => {
	try {
		const [tab] = await globalThis.chrome.tabs.query({ active: true, currentWindow: true });
		if (tab?.windowId !== undefined && globalThis.chrome?.sidePanel?.open) {
			await globalThis.chrome.sidePanel.open({ windowId: tab.windowId });
			window.close();
		}
	} catch {
		status.textContent = "Side Panel is unavailable in this browser window.";
	}
});
// Reserved for the future packet-fill UI. Keep hidden until that feature is available.
$("packet-file").addEventListener("change", async () => {
	const generation = ++packetGeneration;
	setPacket(null);
	try {
		const file = $("packet-file").files[0];
		if (!file || file.size > 4_000_000) throw new Error("Packet missing or too large.");
		const contents = await file.text();
		if (generation !== packetGeneration) return;
		setPacket(applicationPacketSchema.parse(JSON.parse(contents)));
		$("packet-summary").textContent = JSON.stringify(
			{
				destination: packet.review.selection.targetUrl,
				approvedAt: packet.approvedAt,
				application: packet.review.application,
				contact: packet.review.contact,
				experience: packet.review.experience,
				answers: packet.review.answers,
				documents: packet.documents.map(({ base64: _bytes, ...document }) => document),
			},
			null,
			2,
		);
		$("fill-report").textContent = packetFillPlan(packet)
			? "Review every field and PDF version, then explicitly approve filling the exact page. No credentials or packet data are stored by this helper."
			: "Unsupported form. Use the packet's exact PDFs and copyable answers in Apply; complete this form manually.";
	} catch {
		if (generation !== packetGeneration) return;
		setPacket(null);
		$("fill-report").textContent =
			"Invalid packet. Download a freshly reviewed application packet from Apply. Nothing filled.";
	}
});
$("packet-reviewed").addEventListener("change", () => {
	approvedPacket = $("packet-reviewed").checked ? packet : null;
	$("fill-packet").disabled = !approvedPacket || !packetFillPlan(approvedPacket);
});
$("fill-packet").addEventListener("click", async () => {
	const selectedPacket = approvedPacket;
	const generation = packetGeneration;
	const current = () => generation === packetGeneration && packet === selectedPacket;
	if (!selectedPacket || !current() || !$("packet-reviewed").checked) return;
	approvedPacket = null;
	$("packet-reviewed").checked = false;
	$("fill-packet").disabled = true;
	try {
		const plan = packetFillPlan(selectedPacket);
		if (!plan) throw new Error("Unsupported form. Complete it manually.");
		const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
		if (!current()) return;
		if (!tab?.id || tab.url !== plan.targetUrl)
			throw new Error("Destination changed. Open the exact reviewed form URL; nothing filled.");
		await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "ISOLATED", files: ["form-fill.js"] });
		if (!current()) return;
		const [result] = await chrome.scripting.executeScript({
			target: { tabId: tab.id },
			world: "ISOLATED",
			func: (plan) => globalThis.RRFormFill(plan),
			args: [plan],
		});
		if (!current()) return;
		$("fill-report").textContent = JSON.stringify(
			result?.result ?? { error: "No fill report. Complete the form manually." },
			null,
			2,
		);
	} catch (error) {
		if (!current()) return;
		$("fill-report").textContent =
			error instanceof Error ? error.message : "Filling failed. Attach exact downloads and copy answers manually.";
	}
});
$("capture").addEventListener("click", async () => {
	$("capture").disabled = true;
	$("capture").setAttribute("aria-busy", "true");
	status.textContent = "";
	try {
		const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
		if (!tab?.id || !/^https?:/.test(tab.url ?? "")) throw new Error("unsupported");
		const [injected] = await chrome.scripting.executeScript({
			target: { tabId: tab.id },
			world: "ISOLATED",
			files: ["content.js"],
		});
		const capture = postingCaptureSchema.parse(injected?.result);
		if (!capture.url) {
			status.textContent = "Copy this posting’s URL or text into Reactive Apply.";
			return;
		}
		if (!capture.description) {
			status.textContent = "Select the posting text, then capture again.";
			return;
		}
		// A fragment is never sent in an HTTP request or Referer. The app consumes and erases it before review.
		await chrome.tabs.create({
			active: true,
			url: `${installation}/dashboard/applications/#posting=${encodeURIComponent(JSON.stringify(capture))}`,
		});
		window.close();
	} catch {
		status.textContent = "Couldn’t capture this page. Open a job posting and try again.";
	} finally {
		$("capture").disabled = false;
		$("capture").removeAttribute("aria-busy");
	}
});

// Enable capture after its handler is ready.
$("capture").disabled = false;
