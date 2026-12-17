import type { SavedItemData } from "@reactive-resume/schema/career";
import { dataBlock } from "../ai/data-block";
import { careerService } from "../career/service";

type CareerContext = Awaited<ReturnType<typeof careerService.context>>;
type FitData = Extract<SavedItemData, { kind: "fit" }>;

const MAX_STORY_FIELD = 1200;
const clip = (text: string) => (text.length > MAX_STORY_FIELD ? `${text.slice(0, MAX_STORY_FIELD)}…` : text);

/**
 * Every switched-on fact and usable story in full, so drafts never depend on a keyword search. When a Fit check
 * exists, its requirement-to-fact mapping comes along as a guide to which facts answer which requirement.
 */
export function buildPrepareKnowledge(context: Pick<CareerContext, "facts" | "stories">, fit: FitData | null) {
	if (!context.facts.length && !context.stories.length) return null;
	const facts = context.facts.map((fact) => `- [${fact.id}] (${fact.category}) ${fact.text}`);
	const stories = context.stories.map((story) => {
		const data = story.data;
		const parts = [
			`Situation: ${clip(data.situation)}`,
			`Task: ${clip(data.task)}`,
			`Action: ${clip(data.action)}`,
			data.result ? `Result: ${clip(data.result)}` : "",
			data.factIds.length ? `Facts: ${data.factIds.join(", ")}` : "",
		].filter(Boolean);
		return `- [${story.id}] ${data.title}\n  ${parts.join("\n  ")}`;
	});
	const known = new Set(context.facts.map((fact) => fact.id));
	const requirements = (fit?.requirements ?? []).map((requirement) => {
		const ids = requirement.factIds.filter((id) => known.has(id));
		return `- ${requirement.text} (${requirement.status})${ids.length ? `: ${ids.join(", ")}` : ""}`;
	});
	const sections = [
		facts.length ? `Confirmed facts:\n${facts.join("\n")}` : "",
		stories.length ? `STARR stories:\n${stories.join("\n")}` : "",
		requirements.length
			? `Fit check (posting requirement, status, and the facts that support it):\n${requirements.join("\n")}`
			: "",
	].filter(Boolean);
	return dataBlock("KNOWLEDGE", sections.join("\n\n"));
}

/** The application's Knowledge context and its newest Fit check, if any. */
export async function loadPrepareKnowledge(userId: string, applicationId: string) {
	const context = await careerService.context({ userId, applicationId });
	const fits = await careerService.savedItems({ userId, applicationId, kind: "fit" }, undefined, context);
	const latest = fits.find((item) => item.data.kind === "fit");
	const fit = latest?.data.kind === "fit" ? latest.data : null;
	return {
		context,
		block: buildPrepareKnowledge(context, fit),
		summary: {
			factCount: context.facts.length,
			storyCount: context.stories.length,
			fitCheckedAt: latest ? latest.createdAt.toISOString() : null,
		},
	};
}
