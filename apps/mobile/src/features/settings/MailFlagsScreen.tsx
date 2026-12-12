import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { View } from "react-native";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import {
	formatMobileMailClassification,
	formatMobileMailReason,
	useIsMobileAdmin,
} from "@/features/today/FlagMailEventSheet";
import { openInboxUrl } from "@/features/today/mail";
import {
	Badge,
	Button,
	haptic,
	IconButton,
	layout,
	ListRow,
	PushScreen,
	Segmented,
	showToast,
	Text,
	TextLink,
} from "@/ui";

type StatusFilter = "open" | "resolved" | "all";

export function MailFlagsScreen() {
	const isAdmin = useIsMobileAdmin();
	const scope = getAccountScope();
	const cache = useQueryClient();
	const [status, setStatus] = useState<StatusFilter>("open");

	const reportsQuery = useQuery({
		queryKey: ["mail-classification-reports", scope, status],
		queryFn: () => client.mailSync.listMisclassificationReports({ status }, { context: { scope: scope ?? undefined } }),
		enabled: isAdmin && Boolean(scope),
	});

	const setResolved = useMutation({
		mutationFn: (input: { reportId: string; resolved: boolean }) =>
			client.mailSync.resolveMisclassificationReport(input, { context: { scope: scope ?? undefined } }),
		onSuccess: async () => {
			haptic("success");
			await cache.invalidateQueries({ queryKey: ["mail-classification-reports"] });
		},
		onError: () => {
			haptic("error");
			showToast({ message: t`Couldn't update this flag. Try again.` });
		},
	});

	const reports = reportsQuery.data ?? [];

	const copyJsonExport = async () => {
		const payload = JSON.stringify(
			{
				exportedAt: new Date().toISOString(),
				filter: { status },
				count: reports.length,
				reports,
			},
			null,
			2,
		);
		await Clipboard.setStringAsync(payload);
		haptic("success");
		showToast({ message: t`Copied JSON export` });
	};

	return (
		<PushScreen
			title={t`Email classification flags`}
			barEnd={
				reports.length > 0 ? (
					<IconButton icon="copy" label={t`Copy JSON export`} onPress={() => void copyJsonExport()} />
				) : undefined
			}
		>
			<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 16, paddingBottom: 8 }}>
				<Segmented
					accessibilityLabel={t`Filter flags by status`}
					value={status}
					onChange={setStatus}
					options={[
						{ key: "open", label: t`Open` },
						{ key: "resolved", label: t`Resolved` },
						{ key: "all", label: t`All` },
					]}
				/>
			</View>

			{!isAdmin ? (
				<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 16 }}>
					<Text variant="body" color="ink3">
						{t`Administrator access is required to view flagged email classifications.`}
					</Text>
				</View>
			) : reports.length === 0 && !reportsQuery.isPending ? (
				<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 16 }}>
					<Text variant="body" color="ink3">
						{t`No flagged emails match this view. Long-press any classified email on Today or Messages to flag an error.`}
					</Text>
				</View>
			) : (
				reports.map((report, index) => {
					const predicted = formatMobileMailClassification(report.eventSnapshot.classification);
					const expected = report.expectedClassification
						? formatMobileMailClassification(report.expectedClassification)
						: null;
					const heading = expected ? `${predicted} → ${expected}` : predicted;
					const company = report.eventSnapshot.detectedCompany;
					const title = company ? `${heading} · ${company}` : heading;
					const secondaryParts = [
						report.note || null,
						report.diagnostic?.subject ? `${t`Subject`}: ${report.diagnostic.subject}` : null,
						report.diagnostic?.from ? `${t`From`}: ${report.diagnostic.from}` : null,
						`${report.eventSnapshot.confidence}%`,
					].filter(Boolean);
					const isResolved = Boolean(report.resolvedAt);

					return (
						<View key={report.id}>
							<ListRow
								wrapTitle
								wrapSecondary
								title={title}
								secondary={secondaryParts.join(" · ")}
								trailing={
									<Badge
										label={isResolved ? t`Resolved` : formatMobileMailReason(report.reason)}
										tone={isResolved ? "neutral" : "warn"}
									/>
								}
								last={index === reports.length - 1 && !report.inboxUrl}
							/>
							<View
								style={{
									flexDirection: "row",
									flexWrap: "wrap",
									alignItems: "center",
									gap: 12,
									paddingHorizontal: layout.screenMargin,
									paddingBottom: 12,
								}}
							>
								<Button
									label={isResolved ? t`Reopen` : t`Resolve`}
									size="sm"
									disabled={setResolved.isPending}
									onPress={() => setResolved.mutate({ reportId: report.id, resolved: !isResolved })}
								/>
								{report.inboxUrl ? (
									<TextLink label={t`Open email`} onPress={() => void openInboxUrl(report.inboxUrl ?? "")} />
								) : null}
							</View>
						</View>
					);
				})
			)}
		</PushScreen>
	);
}
