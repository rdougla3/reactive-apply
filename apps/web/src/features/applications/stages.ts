import type { ApplicationClosedReason, ApplicationStatus } from "@reactive-resume/schema/applications/data";
import { t } from "@lingui/core/macro";
import { STAGES } from "@reactive-resume/schema/applications/data";

/** The standard stages an application moves through; closed ends it from any of them. Lanes map onto these. */
export const PIPELINE: readonly ApplicationStatus[] = ["saved", "applied", "screening", "interview", "offer"];

/** Active submitted applications currently under employer consideration (excludes unsubmitted `saved` drafts and `closed`). */
export const UNDER_CONSIDERATION_STATUSES: readonly ApplicationStatus[] = [
	"applied",
	"screening",
	"interview",
	"offer",
];

export function isUnderConsiderationStatus(status: ApplicationStatus): boolean {
	return status !== "saved" && status !== "closed";
}

/**
 * Defaults the tracker view to applications Under Consideration (`applied`, `screening`, `interview`, `offer`)
 * while preserving `closed` rows for the existing `showClosed` control and surfacing `saved` drafts automatically
 * if an account only has unsubmitted drafts so far (or when `showDrafts` is toggled on).
 */
export function filterDefaultConsiderationApplications<T extends { status: ApplicationStatus }>(
	items: readonly T[],
	options: { showDrafts: boolean },
): T[] {
	if (options.showDrafts) return [...items];
	const hasUnderConsideration = items.some((item) => isUnderConsiderationStatus(item.status));
	if (!hasUnderConsideration) return [...items];
	return items.filter((item) => item.status !== "saved");
}

export const CLOSED_REASONS: readonly ApplicationClosedReason[] = [
	"accepted",
	"not-selected",
	"withdrew",
	"accepted-other",
	"no-response",
];

export const getStageLabel = (status: ApplicationStatus) =>
	({
		saved: t`Saved`,
		applied: t`Applied`,
		screening: t({
			comment: "Application stage: the first recruiter screen after applying. Not the resume builder's Check mode.",
			message: "Screening",
		}),
		interview: t`Interview`,
		offer: t`Offer`,
		closed: t`Closed`,
	})[status];

export const getStageColor = (status: ApplicationStatus) =>
	STAGES.find((stage) => stage.value === status)?.color ?? "var(--ink-3)";

export const getClosedReasonLabel = (reason: ApplicationClosedReason) =>
	({
		accepted: t`Accepted offer`,
		"not-selected": t`Not selected`,
		withdrew: t`I withdrew`,
		"accepted-other": t`Accepted another offer`,
		"no-response": t`No response`,
	})[reason];
