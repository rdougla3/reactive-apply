import type { WorkspaceTab } from "@reactive-resume/schema/career";
import { workspaceTabSchema } from "@reactive-resume/schema/career";

const WORKSPACE_STORAGE_KEY = "reactive_apply_workspace_return_v1";
const DASHBOARD_STORAGE_KEY = "reactive_apply_dashboard_return_v1";

export type WorkspaceReturnState = {
	tab: WorkspaceTab;
	details?: boolean | undefined;
	round?: string | undefined;
};

export type DashboardReturnPath =
	| "/dashboard"
	| "/dashboard/documents"
	| "/dashboard/applications"
	| "/dashboard/roles"
	| "/dashboard/career"
	| "/dashboard/archive"
	| "/dashboard/trash";

export type DashboardReturnState =
	| { kind: "application"; applicationId: string }
	| { kind: "dashboard"; to: DashboardReturnPath };

const DASHBOARD_PREFIXES: readonly DashboardReturnPath[] = [
	"/dashboard/documents",
	"/dashboard/applications",
	"/dashboard/roles",
	"/dashboard/career",
	"/dashboard/archive",
	"/dashboard/trash",
];

function getSessionStorage(): Storage | null {
	if (typeof window === "undefined") return null;
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

export function rememberDashboardPathname(pathname: string): void {
	const storage = getSessionStorage();
	if (!storage) return;
	const appMatch = /^\/dashboard\/applications\/([^/]+)(?:\/|$)/.exec(pathname);
	let next: DashboardReturnState | null = null;
	if (appMatch?.[1]) {
		try {
			next = { kind: "application", applicationId: decodeURIComponent(appMatch[1]) };
		} catch {
			next = { kind: "application", applicationId: appMatch[1] };
		}
	} else if (pathname === "/dashboard" || pathname === "/dashboard/") {
		next = { kind: "dashboard", to: "/dashboard" };
	} else {
		const matched = DASHBOARD_PREFIXES.find((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
		if (matched) next = { kind: "dashboard", to: matched };
	}
	if (!next) return;
	try {
		storage.setItem(DASHBOARD_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// Ignore storage quota errors in restricted browsing modes.
	}
}

export function readDashboardReturn(): DashboardReturnState | null {
	const storage = getSessionStorage();
	if (!storage) return null;
	try {
		const raw = storage.getItem(DASHBOARD_STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<DashboardReturnState>;
		if (parsed.kind === "application" && typeof parsed.applicationId === "string" && parsed.applicationId) {
			return { kind: "application", applicationId: parsed.applicationId };
		}
		if (
			parsed.kind === "dashboard" &&
			typeof parsed.to === "string" &&
			(parsed.to === "/dashboard" || (DASHBOARD_PREFIXES as readonly string[]).includes(parsed.to))
		) {
			return { kind: "dashboard", to: parsed.to as DashboardReturnPath };
		}
		return null;
	} catch {
		return null;
	}
}

function readAllWorkspaceReturns(storage: Storage): Record<string, WorkspaceReturnState> {
	try {
		const raw = storage.getItem(WORKSPACE_STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, WorkspaceReturnState>)
			: {};
	} catch {
		return {};
	}
}

export function rememberApplicationWorkspaceReturn(applicationId: string, state: WorkspaceReturnState): void {
	const storage = getSessionStorage();
	if (!storage || !applicationId) return;
	const entries = readAllWorkspaceReturns(storage);
	entries[applicationId] = {
		tab: state.tab,
		...(state.details ? { details: true } : {}),
		...(state.round ? { round: state.round } : {}),
	};
	try {
		storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(entries));
	} catch {
		// Ignore storage quota errors in restricted browsing modes.
	}
}

export function readApplicationWorkspaceReturn(applicationId: string): WorkspaceReturnState | null {
	const storage = getSessionStorage();
	if (!storage || !applicationId) return null;
	const entry = readAllWorkspaceReturns(storage)[applicationId];
	if (!entry || typeof entry !== "object") return null;
	const parsedTab = workspaceTabSchema.safeParse(entry.tab);
	if (!parsedTab.success) return null;
	return {
		tab: parsedTab.data,
		...(entry.details === true ? { details: true } : {}),
		...(typeof entry.round === "string" && entry.round ? { round: entry.round } : {}),
	};
}

export function clearEditorReturnLocations(): void {
	const storage = getSessionStorage();
	if (!storage) return;
	try {
		storage.removeItem(WORKSPACE_STORAGE_KEY);
		storage.removeItem(DASHBOARD_STORAGE_KEY);
	} catch {
		// Ignore restricted storage errors.
	}
}
