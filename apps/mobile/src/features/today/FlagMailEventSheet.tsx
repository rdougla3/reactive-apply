import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { useDataBackend } from "@/data";
import {
	BottomSheet,
	Button,
	Checkbox,
	FooterBar,
	haptic,
	layout,
	ListRow,
	Radio,
	SectionHeading,
	selectRadio,
	SheetScrollView,
	showToast,
	Text,
	TextField,
} from "@/ui";

export type MobileMailReportReason =
	| "false_positive"
	| "wrong_classification"
	| "wrong_extraction"
	| "wrong_application_match";

export type MobileMailExpectedCategory =
	| "ignore"
	| "application_received"
	| "pre_screen"
	| "coding_challenge"
	| "interview_invite"
	| "rejection"
	| "unmatched_receipt";

export type MobileFlaggableMailEvent = {
	id: string;
	classification: string;
	detectedCompany?: string | null | undefined;
	detectedRole?: string | null | undefined;
	summary?: string | null | undefined;
	inboxUrl?: string | null | undefined;
	canDismiss?: boolean | undefined;
};

export function useIsMobileAdmin(): boolean {
	const { backend } = useDataBackend();
	const scope = getAccountScope();
	const status = useQuery({
		queryKey: ["mail-integration-status", scope],
		queryFn: () => client.mailSync.integrationStatus({}, { context: { scope: scope ?? undefined } }),
		enabled: backend.kind === "real" && Boolean(scope),
		staleTime: 5 * 60_000,
	});
	return status.data?.errorFlaggingAllowed === true;
}

export function formatMobileMailClassification(classification: string): string {
	switch (classification) {
		case "application_received":
			return t`Application receipt`;
		case "unmatched_receipt":
			return t`Unmatched receipt`;
		case "rejection":
			return t`Rejection`;
		case "pre_screen":
			return t`Pre-screen`;
		case "coding_challenge":
			return t`Coding challenge`;
		case "interview_invite":
			return t`Interview invite`;
		case "ignore":
			return t`Ignore (not job-related)`;
		default:
			return classification;
	}
}

export function formatMobileMailReason(reason: MobileMailReportReason): string {
	switch (reason) {
		case "false_positive":
			return t`Not job-related`;
		case "wrong_classification":
			return t`Wrong category`;
		case "wrong_extraction":
			return t`Wrong company, role or date`;
		case "wrong_application_match":
			return t`Wrong application match`;
	}
}

export function FlagMailEventSheet({ event, onClose }: { event: MobileFlaggableMailEvent; onClose: () => void }) {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const canDismiss = event.canDismiss !== false;
	const [reason, setReason] = useState<MobileMailReportReason>("false_positive");
	const [expected, setExpected] = useState<MobileMailExpectedCategory>("application_received");
	const [correctedCompany, setCorrectedCompany] = useState(event.detectedCompany ?? "");
	const [correctedRole, setCorrectedRole] = useState(event.detectedRole ?? "");
	const [note, setNote] = useState("");
	const [dismissEvent, setDismissEvent] = useState(canDismiss);

	const submit = useMutation({
		mutationFn: () =>
			client.mailSync.reportMisclassification(
				{
					eventId: event.id,
					reason,
					expectedClassification:
						reason === "false_positive" ? "ignore" : reason === "wrong_classification" ? expected : null,
					correctedCompany: reason === "wrong_extraction" ? correctedCompany.trim() || null : null,
					correctedRole: reason === "wrong_extraction" ? correctedRole.trim() || null : null,
					note: note.trim(),
					dismissEvent: canDismiss ? dismissEvent : false,
				},
				{ context: { scope: scope ?? undefined } },
			),
		onSuccess: async (result) => {
			haptic("success");
			await cache.invalidateQueries();
			showToast({
				message: result.diagnosticCaptured
					? t`Flagged with header and snippet preview.`
					: t`Flagged for review in Settings → AI and developer.`,
			});
			onClose();
		},
		onError: () => {
			haptic("error");
			showToast({ message: t`Couldn't save this flag. Try again.` });
		},
	});

	const reasons: { key: MobileMailReportReason; title: string }[] = [
		{ key: "false_positive", title: t`Not job-related (false positive)` },
		{ key: "wrong_classification", title: t`Wrong email category` },
		{ key: "wrong_extraction", title: t`Wrong company, role or date` },
		{ key: "wrong_application_match", title: t`Matched to the wrong application` },
	];

	const expectedOptions: { key: MobileMailExpectedCategory; title: string }[] = [
		{ key: "application_received", title: t`Application receipt` },
		{ key: "pre_screen", title: t`Pre-screen` },
		{ key: "coding_challenge", title: t`Coding challenge` },
		{ key: "interview_invite", title: t`Interview invite` },
		{ key: "rejection", title: t`Rejection` },
		{ key: "ignore", title: t`Ignore (not actionable)` },
	];

	const summaryLine = [formatMobileMailClassification(event.classification), event.detectedCompany, event.detectedRole]
		.filter(Boolean)
		.join(" · ");

	return (
		<BottomSheet
			title={t`Flag email classification`}
			height={580}
			keyboard
			onClose={onClose}
			footer={
				<FooterBar>
					<Button label={t`Cancel`} tone="secondary" size="lg" grow onPress={onClose} />
					<Button
						label={t`Save flag`}
						tone="primary"
						size="lg"
						grow
						disabled={submit.isPending}
						onPress={() => submit.mutate()}
					/>
				</FooterBar>
			}
		>
			<SheetScrollView>
				<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 4, paddingBottom: 8 }}>
					<Text variant="ui" color="ink3">
						{summaryLine}
					</Text>
				</View>

				<SectionHeading title={t`What went wrong`} first />
				{reasons.map((item, idx) => (
					<ListRow
						key={item.key}
						title={item.title}
						leading={<Radio selected={reason === item.key} interactive={false} />}
						accessibilityRole="radio"
						accessibilityState={{ selected: reason === item.key }}
						last={idx === reasons.length - 1}
						onPress={() =>
							selectRadio(reason === item.key, () => {
								setReason(item.key);
								setDismissEvent(item.key === "false_positive" && canDismiss);
							})
						}
					/>
				))}

				{reason === "wrong_classification" ? (
					<>
						<SectionHeading title={t`Expected category`} />
						{expectedOptions.map((item, idx) => (
							<ListRow
								key={item.key}
								title={item.title}
								leading={<Radio selected={expected === item.key} interactive={false} />}
								accessibilityRole="radio"
								accessibilityState={{ selected: expected === item.key }}
								last={idx === expectedOptions.length - 1}
								onPress={() => selectRadio(expected === item.key, () => setExpected(item.key))}
							/>
						))}
					</>
				) : null}

				{reason === "wrong_extraction" ? (
					<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 16, gap: 16 }}>
						<TextField
							label={t`Correct company`}
							value={correctedCompany}
							onChangeText={setCorrectedCompany}
							placeholder={t`Company name`}
						/>
						<TextField
							label={t`Correct role`}
							value={correctedRole}
							onChangeText={setCorrectedRole}
							placeholder={t`Role title`}
						/>
					</View>
				) : null}

				<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 16, paddingBottom: 12 }}>
					<TextField
						label={t`Why is this wrong?`}
						value={note}
						onChangeText={setNote}
						multiline
						minHeight={84}
						placeholder={t`Short explanation for batch review`}
					/>
				</View>

				{canDismiss ? (
					<ListRow
						title={t`Also hide this item from Today`}
						leading={<Checkbox value={dismissEvent} interactive={false} />}
						accessibilityRole="checkbox"
						accessibilityState={{ checked: dismissEvent }}
						last
						onPress={() => {
							haptic(dismissEvent ? "toggleOff" : "toggleOn");
							setDismissEvent(!dismissEvent);
						}}
					/>
				) : null}
			</SheetScrollView>
		</BottomSheet>
	);
}
