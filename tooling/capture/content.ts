import { readJobPostingScripts } from "@reactive-resume/import/job-posting";
import { capturePostingUrl, postingCaptureSchema } from "@reactive-resume/schema/applications/capture";

type BoardSelectorSpec = {
	hostSuffixes: readonly string[];
	description: readonly string[];
	role?: readonly string[];
	company?: readonly string[];
	location?: readonly string[];
};

const KNOWN_SPA_BOARDS: readonly BoardSelectorSpec[] = [
	{
		hostSuffixes: ["linkedin.com"],
		description: [
			"#job-details",
			".jobs-description__content",
			".jobs-box__html-content",
			".show-more-less-html__markup",
		],
		role: [".job-details-jobs-unified-top-card__job-title", ".top-card-layout__title", "h1"],
		company: [".job-details-jobs-unified-top-card__company-name", ".topcard__org-name-link"],
		location: [".job-details-jobs-unified-top-card__primary-description-container", ".topcard__flavor--bullet"],
	},
	{
		hostSuffixes: ["indeed.com"],
		description: ["#jobDescriptionText"],
		role: ['[data-testid="jobsearch-JobInfoHeader-title"]', ".jobsearch-JobInfoHeader-title"],
		company: ['[data-testid="inlineHeader-companyName"]'],
		location: ['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]'],
	},
	{
		hostSuffixes: ["myworkdayjobs.com"],
		description: ['[data-automation-id="jobPostingDescription"]'],
		role: ['[data-automation-id="jobPostingHeader"]'],
		location: ['[data-automation-id="locations"]'],
	},
	{
		hostSuffixes: ["greenhouse.io"],
		description: [".job__description", "#content"],
		role: [".job__title h1", ".app-title", "h1"],
		company: [".company-name"],
		location: [".job__location", ".location"],
	},
	{
		hostSuffixes: ["lever.co"],
		description: ['[data-qa="job-description"]', ".section-wrapper.page-full-width"],
		role: [".posting-headline h2", "h2"],
		location: [".posting-categories .location"],
	},
	{
		hostSuffixes: ["ashbyhq.com"],
		description: ['[data-testid="job-description"]', ".ashby-job-posting-brief-description"],
		role: ["h1"],
	},
];

function firstCleanText(
	doc: Document,
	selectors: readonly string[] | undefined,
	sanitize: (html: string) => string,
): string {
	if (!selectors) return "";
	for (const selector of selectors) {
		const nodes = Array.from(doc.querySelectorAll(selector));
		if (nodes.length === 0) continue;
		const combined = nodes
			.map((node) => sanitize(node.innerHTML))
			.filter(Boolean)
			.join("\n\n")
			.trim();
		if (combined) return combined;
	}
	return "";
}

function readKnownSpaBoard(
	doc: Document,
	address: string,
	sanitize: (html: string) => string,
): { role: string; company: string; location: string; description: string } | null {
	let host = "";
	try {
		host = new URL(address).hostname.toLowerCase();
	} catch {
		return null;
	}
	const board = KNOWN_SPA_BOARDS.find((entry) =>
		entry.hostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)),
	);
	if (!board) return null;
	const description = firstCleanText(doc, board.description, sanitize);
	if (!description) return null;
	return {
		role: firstCleanText(doc, board.role, sanitize),
		company: firstCleanText(doc, board.company, sanitize),
		location: firstCleanText(doc, board.location, sanitize),
		description,
	};
}

/** Runs only in the extension's isolated world, for the active top-level tab. No page code or credentials are read. */
export function captureDocument(doc: Document, address: string) {
	const text = (html: string) => {
		const template = doc.createElement("template");
		template.innerHTML = html.replace(/<\/(?:p|div|li|h[1-6]|section)>|<br\s*\/?>/gi, "\n");
		template.content
			.querySelectorAll("script,style,noscript,template,input,textarea,select,button,form,nav,footer,aside,[hidden]")
			.forEach((node) => node.remove());
		return template.content.textContent?.trim() ?? "";
	};
	const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))
		.slice(0, 20)
		.map((node) => node.textContent ?? "")
		.filter((json) => json.length <= 200_000);
	const page = readJobPostingScripts(scripts, text);
	const selection = doc.getSelection();
	const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	const sensitive =
		'script,style,noscript,template,input,textarea,select,button,form,nav,footer,aside,[hidden],[inert],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"])';
	const selected: string[] = [];
	const summaries = new Map<Element, Element | null>();
	const visit = (node: Node) => {
		if (!range || !range.intersectsNode(node)) return;
		const parent = node.nodeType === 1 ? (node as Element) : node.parentElement;
		if (!parent || parent.closest(sensitive)) return;
		// Inspect the original DOM: cloning loses stylesheet visibility and editable ancestry.
		const view = doc.defaultView;
		if (!view) return;
		for (let element: Element | null = parent; element; element = element.parentElement) {
			const style = view.getComputedStyle(element);
			if (style.display === "none" || style.opacity === "0" || style.contentVisibility === "hidden") return;
			// Closed disclosure bodies can have ordinary computed styles despite not being rendered.
			if (element.matches("details:not([open])") && node !== element) {
				if (!summaries.has(element)) summaries.set(element, element.querySelector(":scope > summary"));
				if (!summaries.get(element)?.contains(parent)) return;
			}
		}
		if (node.nodeType === 3) {
			const style = view.getComputedStyle(parent);
			// A child may explicitly restore visibility or font size inside a hidden ancestor.
			if (["hidden", "collapse"].includes(style.visibility) || Number.parseFloat(style.fontSize) === 0) return;
			const bounds = doc.createRange();
			bounds.selectNodeContents(node);
			if (!bounds.getClientRects().length) return;
			selected.push(
				(node.textContent ?? "").slice(
					range.startContainer === node ? range.startOffset : 0,
					range.endContainer === node ? range.endOffset : undefined,
				),
			);
			return;
		}
		const block = parent.matches("p,div,li,h1,h2,h3,h4,h5,h6,section,br");
		if (block) selected.push("\n");
		for (const child of node.childNodes) visit(child);
		if (block) selected.push("\n");
	};
	if (range && !range.collapsed) visit(range.commonAncestorContainer);
	const spaBoard = page ? null : readKnownSpaBoard(doc, address, text);
	// No whole-page fallback on arbitrary sites: navigation, chat, account panels and form fields are outside the posting.
	const description = page?.description || spaBoard?.description || selected.join("").trim();
	return postingCaptureSchema.parse({
		url: capturePostingUrl(address),
		role: (page?.role || spaBoard?.role || doc.title).slice(0, 500),
		company: (page?.company || spaBoard?.company || "").slice(0, 500),
		location: (page?.location || spaBoard?.location || "").slice(0, 500),
		description: description.slice(0, 20_000),
		truncated: description.length > 20_000,
	});
}
