import type { ApplicationStatus } from "./data";

export const TODAY_ACTIVE_STAGES = [
	"saved",
	"applied",
	"screening",
	"interview",
	"offer",
] as const satisfies readonly Exclude<ApplicationStatus, "closed">[];

export type TodayActiveStage = (typeof TODAY_ACTIVE_STAGES)[number];

export function summarizeApplicationPipeline(applications: readonly { status: ApplicationStatus }[]): {
	activeTotal: number;
	counts: Record<TodayActiveStage, number>;
} {
	const counts: Record<TodayActiveStage, number> = {
		saved: 0,
		applied: 0,
		screening: 0,
		interview: 0,
		offer: 0,
	};
	for (const app of applications) {
		if (app.status !== "closed") {
			counts[app.status] += 1;
		}
	}
	const activeTotal = TODAY_ACTIVE_STAGES.reduce((sum, stage) => sum + counts[stage], 0);
	return { activeTotal, counts };
}

export function selectRecentSavedApplications<
	T extends {
		id: string;
		status: ApplicationStatus;
		updatedAt: Date | string;
		createdAt: Date | string;
	},
>(applications: readonly T[], limit = 3): { items: T[]; totalSaved: number } {
	const saved = applications
		.filter((app) => app.status === "saved")
		.sort(
			(a, b) =>
				new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
				a.id.localeCompare(b.id),
		);
	return {
		items: saved.slice(0, limit),
		totalSaved: saved.length,
	};
}
