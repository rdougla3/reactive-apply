import type { ReactElement } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as TanStackRouter from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Checkbox } from "@reactive-resume/ui/components/checkbox";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@reactive-resume/ui/components/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@reactive-resume/ui/components/dialog";
import { DropdownMenuItem } from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Input } from "@reactive-resume/ui/components/input";
import { NativeSelect } from "@reactive-resume/ui/components/native-select";
import { Textarea } from "@reactive-resume/ui/components/textarea";
import { toast } from "@reactive-resume/ui/components/toast";
import { isolate } from "@reactive-resume/utils/string";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

export type MailReportReason =
	| "false_positive"
	| "wrong_classification"
	| "wrong_extraction"
	| "wrong_application_match";
export type MailExpectedCategory =
	| "ignore"
	| "application_received"
	| "pre_screen"
	| "coding_challenge"
	| "interview_invite"
	| "rejection"
	| "unmatched_receipt";

export type FlaggableMailEvent = {
	id: string;
	classification: string;
	detectedCompany?: string | null | undefined;
	detectedRole?: string | null | undefined;
	summary?: string | null | undefined;
	inboxUrl?: string | null | undefined;
	canDismiss?: boolean | undefined;
};

const useOptionalRouter =
	"useRouter" in TanStackRouter && typeof TanStackRouter.useRouter === "function"
		? TanStackRouter.useRouter
		: () => undefined;

export function useHasRouterContext(): boolean {
	return useOptionalRouter({ warn: false }) !== null;
}

export function useIsAdmin(): boolean {
	const { session } = TanStackRouter.useRouteContext({ strict: false });
	return (session?.user as { role?: string | null } | undefined)?.role === "admin";
}

export function formatMailClassificationLabel(classification: string): string {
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

export function formatMailReportReasonLabel(reason: MailReportReason): string {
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

type FlagMailEventDialogProps = {
	event: FlaggableMailEvent;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onFlagged?: ((result: { dismissed: boolean }) => void) | undefined;
};

export function FlagMailEventDialog({ event, open, onOpenChange, onFlagged }: FlagMailEventDialogProps) {
	const queryClient = useQueryClient();
	const formId = useId();
	const [reason, setReason] = useState<MailReportReason>("false_positive");
	const [expectedClassification, setExpectedClassification] = useState<MailExpectedCategory>("ignore");
	const [correctedCompany, setCorrectedCompany] = useState(event.detectedCompany ?? "");
	const [correctedRole, setCorrectedRole] = useState(event.detectedRole ?? "");
	const [note, setNote] = useState("");
	const canDismiss = event.canDismiss !== false;
	const [dismissEvent, setDismissEvent] = useState(canDismiss);

	const submitReport = useMutation({
		...(orpc.mailSync?.reportMisclassification?.mutationOptions() ?? {
			mutationFn: (input: Parameters<typeof client.mailSync.reportMisclassification>[0]) =>
				client.mailSync.reportMisclassification(input),
		}),
		onSuccess: async (result) => {
			await queryClient.invalidateQueries({ queryKey: orpc.mailSync?.key?.() ?? ["mailSync"] });
			onFlagged?.({ dismissed: result.dismissed });
			onOpenChange(false);
			toast.add({
				type: "success",
				description: result.diagnosticCaptured
					? t`Flagged with header and snippet preview for review.`
					: t`Flagged for review in Settings → Developer.`,
			});
		},
		onError: (error) => toastError(error, t`Couldn't save this flag. Try again.`),
	});

	const predictedLabel = formatMailClassificationLabel(event.classification);
	const detectedSummary = [
		predictedLabel,
		event.detectedCompany ? isolate(event.detectedCompany) : null,
		event.detectedRole ? isolate(event.detectedRole) : null,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent closeLabel={t`Close`}>
				<DialogHeader>
					<DialogTitle>
						<Trans>Flag email classification</Trans>
					</DialogTitle>
					<DialogDescription>{detectedSummary}</DialogDescription>
				</DialogHeader>

				<form
					className="grid gap-4"
					onSubmit={(formEvent) => {
						formEvent.preventDefault();
						if (submitReport.isPending) return;
						submitReport.mutate({
							eventId: event.id,
							reason,
							expectedClassification:
								reason === "false_positive"
									? "ignore"
									: reason === "wrong_classification"
										? expectedClassification
										: null,
							correctedCompany: reason === "wrong_extraction" ? correctedCompany.trim() || null : null,
							correctedRole: reason === "wrong_extraction" ? correctedRole.trim() || null : null,
							note: note.trim(),
							dismissEvent: canDismiss ? dismissEvent : false,
						});
					}}
				>
					<div className="grid gap-1.5">
						<label htmlFor={`${formId}-reason`} className="text-[13px]/[18px] font-medium text-ink-2">
							<Trans>What went wrong</Trans>
						</label>
						<NativeSelect
							id={`${formId}-reason`}
							value={reason}
							onChange={(changeEvent) => {
								const nextReason = changeEvent.target.value as MailReportReason;
								setReason(nextReason);
								if (nextReason === "false_positive" && canDismiss) {
									setDismissEvent(true);
								} else if (nextReason !== "false_positive") {
									setDismissEvent(false);
								}
								if (nextReason === "wrong_classification" && expectedClassification === "ignore") {
									setExpectedClassification("application_received");
								}
							}}
						>
							<option value="false_positive">{t`Not job-related (false positive)`}</option>
							<option value="wrong_classification">{t`Wrong email category`}</option>
							<option value="wrong_extraction">{t`Wrong company, role or date`}</option>
							<option value="wrong_application_match">{t`Matched to the wrong application`}</option>
						</NativeSelect>
					</div>

					{reason === "wrong_classification" && (
						<div className="grid gap-1.5">
							<label htmlFor={`${formId}-expected`} className="text-[13px]/[18px] font-medium text-ink-2">
								<Trans>Expected category</Trans>
							</label>
							<NativeSelect
								id={`${formId}-expected`}
								value={expectedClassification}
								onChange={(changeEvent) => setExpectedClassification(changeEvent.target.value as MailExpectedCategory)}
							>
								<option value="application_received">{t`Application receipt`}</option>
								<option value="pre_screen">{t`Pre-screen`}</option>
								<option value="coding_challenge">{t`Coding challenge`}</option>
								<option value="interview_invite">{t`Interview invite`}</option>
								<option value="rejection">{t`Rejection`}</option>
								<option value="ignore">{t`Ignore (not actionable)`}</option>
							</NativeSelect>
						</div>
					)}

					{reason === "wrong_extraction" && (
						<div className="grid gap-3 sm:grid-cols-2">
							<div className="grid gap-1.5">
								<label htmlFor={`${formId}-company`} className="text-[13px]/[18px] font-medium text-ink-2">
									<Trans>Correct company</Trans>
								</label>
								<Input
									id={`${formId}-company`}
									value={correctedCompany}
									onChange={(changeEvent) => setCorrectedCompany(changeEvent.target.value)}
									placeholder={t`Company name`}
								/>
							</div>
							<div className="grid gap-1.5">
								<label htmlFor={`${formId}-role`} className="text-[13px]/[18px] font-medium text-ink-2">
									<Trans>Correct role</Trans>
								</label>
								<Input
									id={`${formId}-role`}
									value={correctedRole}
									onChange={(changeEvent) => setCorrectedRole(changeEvent.target.value)}
									placeholder={t`Role title`}
								/>
							</div>
						</div>
					)}

					<div className="grid gap-1.5">
						<label htmlFor={`${formId}-note`} className="text-[13px]/[18px] font-medium text-ink-2">
							<Trans>Why is this wrong?</Trans>
						</label>
						<Textarea
							id={`${formId}-note`}
							rows={3}
							value={note}
							onChange={(changeEvent) => setNote(changeEvent.target.value)}
							placeholder={t`Short explanation for batch review (for example, newsletter digest or cold marketing email)…`}
						/>
					</div>

					{canDismiss && (
						<label
							htmlFor={`${formId}-dismiss`}
							className="flex cursor-pointer items-center gap-2.5 text-sm text-ink-2"
						>
							<Checkbox
								id={`${formId}-dismiss`}
								checked={dismissEvent}
								onCheckedChange={(checked) => setDismissEvent(Boolean(checked))}
							/>
							<span>
								<Trans>Also hide this item from Today</Trans>
							</span>
						</label>
					)}

					<DialogFooter showCloseButton closeLabel={t`Cancel`}>
						<Button type="submit" loading={submitReport.isPending}>
							<Trans>Save flag</Trans>
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

type MailEventContextMenuProps = {
	event: FlaggableMailEvent | null | undefined;
	onFlagged?: ((result: { dismissed: boolean }) => void) | undefined;
	children: ReactElement;
};

function MailEventContextMenuInner({
	event,
	onFlagged,
	children,
}: {
	event: FlaggableMailEvent;
	onFlagged?: ((result: { dismissed: boolean }) => void) | undefined;
	children: ReactElement;
}) {
	const isAdmin = useIsAdmin();
	const [dialogOpen, setDialogOpen] = useState(false);

	if (!isAdmin) return children;

	return (
		<>
			<ContextMenu>
				<ContextMenuTrigger className="select-auto" render={children} />
				<ContextMenuContent>
					{event.inboxUrl && (
						<>
							<ContextMenuItem render={<a href={event.inboxUrl} target="_blank" rel="noopener noreferrer" />}>
								<Icon name="envelope-simple" />
								<Trans>Open email</Trans>
							</ContextMenuItem>
							<ContextMenuSeparator />
						</>
					)}
					<ContextMenuItem onClick={() => setDialogOpen(true)}>
						<Icon name="bug" />
						<Trans>Flag misclassification…</Trans>
					</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
			{dialogOpen && (
				<FlagMailEventDialog
					key={event.id}
					event={event}
					open={dialogOpen}
					onOpenChange={setDialogOpen}
					onFlagged={onFlagged}
				/>
			)}
		</>
	);
}

/**
 * Wraps a classified email UI surface with an admin-only right-click context menu
 * (`Flag misclassification…`). Renders `children` directly for regular accounts or outside a router.
 */
export function MailEventContextMenu({ event, onFlagged, children }: MailEventContextMenuProps) {
	const hasRouter = useHasRouterContext();
	if (!hasRouter || !event) return children;
	return (
		<MailEventContextMenuInner event={event} onFlagged={onFlagged}>
			{children}
		</MailEventContextMenuInner>
	);
}

function AdminMailFlagDropdownItemInner({
	event,
	onSelect,
}: {
	event: FlaggableMailEvent;
	onSelect: (event: FlaggableMailEvent) => void;
}) {
	const isAdmin = useIsAdmin();
	if (!isAdmin) return null;
	return (
		<DropdownMenuItem onClick={() => onSelect(event)}>
			<Icon name="bug" />
			<Trans>Flag misclassification…</Trans>
		</DropdownMenuItem>
	);
}

export function AdminMailFlagDropdownItem({
	event,
	onSelect,
}: {
	event: FlaggableMailEvent | null | undefined;
	onSelect: (event: FlaggableMailEvent) => void;
}) {
	const hasRouter = useHasRouterContext();
	if (!hasRouter || !event) return null;
	return <AdminMailFlagDropdownItemInner event={event} onSelect={onSelect} />;
}
