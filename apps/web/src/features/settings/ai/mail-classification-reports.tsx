import type { MailReportReason } from "@/features/career/mail-classification-flag";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@reactive-resume/ui/components/badge";
import { Button } from "@reactive-resume/ui/components/button";
import { EmptyState } from "@reactive-resume/ui/components/empty-state";
import { Icon } from "@reactive-resume/ui/components/icon";
import { NativeSelect } from "@reactive-resume/ui/components/native-select";
import { SegmentedControl, SegmentedControlItem } from "@reactive-resume/ui/components/segmented-control";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { isolate } from "@reactive-resume/utils/string";
import { SettingsSection, TextAction } from "../section";
import { List, ListRow } from "@/components/calm/list-row";
import {
	formatMailClassificationLabel,
	formatMailReportReasonLabel,
	useHasRouterContext,
	useIsAdmin,
} from "@/features/career/mail-classification-flag";
import { useCareerTime } from "@/features/career/shared";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

type ReportStatusFilter = "open" | "resolved" | "all";
type ReportReasonFilter = "all" | MailReportReason;

function downloadJsonFile(filename: string, payload: unknown) {
	const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = filename;
	anchor.click();
	URL.revokeObjectURL(url);
}

/**
 * Admin-only review queue and benchmark JSON exporter for flagged email classification errors.
 * Hidden completely for non-admin accounts.
 */
export function MailClassificationReportsSection() {
	const hasRouter = useHasRouterContext();
	if (!hasRouter) return null;
	return <MailClassificationReportsSectionInner />;
}

function MailClassificationReportsSectionInner() {
	const isAdmin = useIsAdmin();
	const queryClient = useQueryClient();
	const { when } = useCareerTime();
	const [status, setStatus] = useState<ReportStatusFilter>("open");
	const [reason, setReason] = useState<ReportReasonFilter>("all");

	const queryInput = {
		status,
		...(reason !== "all" ? { reason } : {}),
	};

	const reportsQuery = useQuery({
		...(orpc.mailSync?.listMisclassificationReports?.queryOptions({ input: queryInput }) ?? {
			queryKey: ["mailSync", "listMisclassificationReports", queryInput],
			queryFn: () => client.mailSync.listMisclassificationReports(queryInput),
		}),
		enabled: isAdmin,
	});

	const setResolved = useMutation({
		...(orpc.mailSync?.resolveMisclassificationReport?.mutationOptions() ?? {
			mutationFn: (input: { reportId: string; resolved: boolean }) =>
				client.mailSync.resolveMisclassificationReport(input),
		}),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.mailSync?.key?.() ?? ["mailSync"] }),
		onError: (error) => toastError(error, t`Couldn't update this flag. Try again.`),
	});

	const deleteReport = useMutation({
		...(orpc.mailSync?.deleteMisclassificationReport?.mutationOptions() ?? {
			mutationFn: (input: { reportId: string }) => client.mailSync.deleteMisclassificationReport(input),
		}),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.mailSync?.key?.() ?? ["mailSync"] }),
		onError: (error) => toastError(error, t`Couldn't delete this flag. Try again.`),
	});

	if (!isAdmin) return null;

	const reports = reportsQuery.data ?? [];

	const exportJson = () => {
		const dateStamp = new Date().toISOString().slice(0, 10);
		downloadJsonFile(`mail-classification-flags-${dateStamp}.json`, {
			exportedAt: new Date().toISOString(),
			filter: { status, reason },
			count: reports.length,
			reports,
		});
	};

	return (
		<SettingsSection
			id="mail-classification-reports"
			title={<Trans>Email classification flags</Trans>}
			description={reports.length > 0 ? i18n.number(reports.length) : undefined}
			action={
				reports.length > 0 ? (
					<TextAction onClick={exportJson}>
						<Trans>Export JSON</Trans>
					</TextAction>
				) : undefined
			}
		>
			<div className="flex flex-wrap items-center justify-between gap-2.5 pb-3">
				<SegmentedControl
					aria-label={t`Filter flags by status`}
					value={status}
					onValueChange={(next) => setStatus(next as ReportStatusFilter)}
				>
					<SegmentedControlItem value="open">
						<Trans>Open</Trans>
					</SegmentedControlItem>
					<SegmentedControlItem value="resolved">
						<Trans>Resolved</Trans>
					</SegmentedControlItem>
					<SegmentedControlItem value="all">
						<Trans>All</Trans>
					</SegmentedControlItem>
				</SegmentedControl>

				<div className="w-full sm:w-56">
					<NativeSelect
						aria-label={t`Filter flags by issue`}
						value={reason}
						onChange={(event) => setReason(event.target.value as ReportReasonFilter)}
					>
						<option value="all">{t`All issues`}</option>
						<option value="false_positive">{t`Not job-related`}</option>
						<option value="wrong_classification">{t`Wrong category`}</option>
						<option value="wrong_extraction">{t`Wrong company, role or date`}</option>
						<option value="wrong_application_match">{t`Wrong application match`}</option>
					</NativeSelect>
				</div>
			</div>

			{reportsQuery.isLoading ? (
				<div className="grid gap-2 py-2">
					<Skeleton className="h-14 rounded-md" />
					<Skeleton className="h-14 rounded-md" />
				</div>
			) : reports.length === 0 ? (
				<EmptyState
					variant="compact"
					title={<Trans>No flagged emails match this view</Trans>}
					description={
						<Trans>
							Right-click any classified email on Today or an application timeline to flag errors for batch review.
						</Trans>
					}
				/>
			) : (
				<List>
					{reports.map((report) => {
						const predicted = formatMailClassificationLabel(report.eventSnapshot.classification);
						const expected = report.expectedClassification
							? formatMailClassificationLabel(report.expectedClassification)
							: null;
						const categoryHeading = expected ? `${predicted} → ${expected}` : predicted;
						const companyLine = [
							report.eventSnapshot.detectedCompany ? isolate(report.eventSnapshot.detectedCompany) : null,
							report.correctedCompany ? `→ ${isolate(report.correctedCompany)}` : null,
							report.eventSnapshot.detectedRole ? isolate(report.eventSnapshot.detectedRole) : null,
							report.correctedRole ? `→ ${isolate(report.correctedRole)}` : null,
						]
							.filter(Boolean)
							.join(" · ");

						const trace = report.eventSnapshot.classifierTrace;
						const metaParts = [
							formatMailReportReasonLabel(report.reason),
							`${report.eventSnapshot.confidence}%`,
							trace?.senderDomain ? isolate(trace.senderDomain) : null,
							trace?.stage ?? null,
							trace?.ruleId ?? null,
							when(report.createdAt),
						].filter(Boolean);

						const diagnosticLine = report.diagnostic
							? [
									report.diagnostic.from ? `${t`From`}: ${isolate(report.diagnostic.from)}` : null,
									report.diagnostic.subject ? `${t`Subject`}: ${isolate(report.diagnostic.subject)}` : null,
								]
									.filter(Boolean)
									.join(" · ")
							: null;

						const isResolved = Boolean(report.resolvedAt);

						return (
							<ListRow key={report.id} className="items-start py-3">
								<div className="flex min-w-0 flex-1 flex-col gap-1.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="flex flex-wrap items-center gap-2">
											<span className="t-row-title text-ink">
												{companyLine ? `${categoryHeading} · ${companyLine}` : categoryHeading}
											</span>
											<Badge variant={isResolved ? "outline" : "warn"}>
												{isResolved ? <Trans>Resolved</Trans> : formatMailReportReasonLabel(report.reason)}
											</Badge>
										</div>

										<div className="flex shrink-0 flex-wrap items-center gap-1.5">
											{report.inboxUrl && (
												<Button
													size="sm"
													variant="ghost"
													nativeButton={false}
													render={<a href={report.inboxUrl} target="_blank" rel="noopener noreferrer" />}
												>
													<Icon name="envelope-simple" />
													<Trans>Open email</Trans>
												</Button>
											)}
											<Button
												size="sm"
												variant="secondary"
												disabled={setResolved.isPending}
												onClick={() => setResolved.mutate({ reportId: report.id, resolved: !isResolved })}
											>
												{isResolved ? <Trans>Reopen</Trans> : <Trans>Resolve</Trans>}
											</Button>
											<Button
												size="sm"
												variant="ghost"
												disabled={deleteReport.isPending}
												onClick={() => deleteReport.mutate({ reportId: report.id })}
											>
												<Trans>Delete</Trans>
											</Button>
										</div>
									</div>

									{report.note && <p className="text-[14px]/[20px] [overflow-wrap:anywhere] text-ink">{report.note}</p>}

									{report.summary && (
										<p className="text-[13px]/[18px] [overflow-wrap:anywhere] text-ink-2">{report.summary}</p>
									)}

									{diagnosticLine && (
										<p className="font-mono text-[12px]/[17px] [overflow-wrap:anywhere] text-ink-2">{diagnosticLine}</p>
									)}

									{report.diagnostic?.snippet && (
										<p className="rounded-sm bg-sunken px-2.5 py-1.5 text-[12px]/[17px] [overflow-wrap:anywhere] text-ink-2">
											{report.diagnostic.snippet}
										</p>
									)}

									<p className="text-[12px]/[16px] text-ink-3">{metaParts.join(" · ")}</p>
								</div>
							</ListRow>
						);
					})}
				</List>
			)}
		</SettingsSection>
	);
}
