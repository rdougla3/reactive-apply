import type { Application } from "@/features/applications/types";
import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { nextPreparationStep } from "@reactive-resume/schema/applications/preparation";
import { Button, buttonVariants } from "@reactive-resume/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Label } from "@reactive-resume/ui/components/label";
import { Textarea } from "@reactive-resume/ui/components/textarea";
import { cn } from "@reactive-resume/utils/style";
import { useDefaultProvider, useWorkspace } from "../hooks";
import { useCareerTime, useNow } from "../shared";
import { PrepareReview } from "./prepare-review";
import { DocumentThumb } from "@/components/calm/document-thumb";
import { SectionHeading } from "@/components/calm/section-heading";
import { Combobox } from "@/components/ui/combobox";
import { useDialogStore } from "@/dialogs/store";
import { FileAttachmentField } from "@/features/applications/components/file-attachment-field";
import { useInvalidateApplications } from "@/features/applications/use-application-actions";
import { useDocumentDownload } from "@/features/applications/use-document-download";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

type PreparationProps = { application: Application; disabled: boolean };

/**
 * One application's preparation: the current step as the heading with its own action, then the posting and the two
 * selected documents as rows. It uses the existing document selection, editors and review checks and never submits.
 */
export function Preparation({ application, disabled }: PreparationProps) {
	const navigate = useNavigate();
	const time = useCareerTime();
	const now = useNow();
	const openDialog = useDialogStore((state) => state.openDialog);
	const queryClient = useQueryClient();
	const invalidate = useInvalidateApplications();
	const documents = useQuery(orpc.documents.list.queryOptions({ input: { trashed: false } }));
	const connection = useDefaultProvider();
	const workspace = useWorkspace(application.id);
	const [posting, setPosting] = useState<string | null>(null);
	const [postingOpen, setPostingOpen] = useState(false);
	const { download, downloadCombined, downloading } = useDocumentDownload();
	const id = useId();
	const letterFile = useRef<HTMLInputElement>(null);
	const update = useMutation({
		...orpc.applications.update.mutationOptions(),
		onSuccess: () => invalidate(application.id),
		onError: (error) => toastError(error, t`Couldn't save that change. Try again.`),
	});
	const makeJobCopy = useMutation({
		...(orpc.documents.copyForJob?.mutationOptions?.() ?? {
			mutationFn: (input: { resumeId: string; applicationId: string }) => client.documents.copyForJob(input),
		}),
		onSuccess: async () => {
			invalidate(application.id);
			await Promise.all([
				...(orpc.documents?.key ? [queryClient.invalidateQueries({ queryKey: orpc.documents.key() })] : []),
				...(orpc.resume?.key ? [queryClient.invalidateQueries({ queryKey: orpc.resume.key() })] : []),
				...(orpc.linkHub?.key ? [queryClient.invalidateQueries({ queryKey: orpc.linkHub.key() })] : []),
			]);
		},
		onError: (error) => toastError(error, t`Couldn't copy the resume. Try again.`),
	});
	const next = nextPreparationStep(application, workspace.data, documents.data);
	const editing = application.status === "saved" && next !== "submitted";
	const busy = disabled || update.isPending || makeJobCopy.isPending;
	const copyResume = () =>
		openDialog("document.new", {
			...(documents.data?.some((document) => document.type === "resume") ? { step: "copy" as const } : {}),
			applicationId: application.id,
			...(application.resumeId ? { sourceResumeId: application.resumeId } : {}),
		});
	const writeLetter = () =>
		openDialog("document.new", {
			context: "letters",
			applicationId: application.id,
			...(application.resumeId ? { sourceResumeId: application.resumeId } : {}),
		});
	const copyLetter = () =>
		openDialog("document.new", {
			context: "letters",
			applicationId: application.id,
			...(application.resumeId ? { sourceResumeId: application.resumeId } : {}),
			...(documents.data?.some((document) => document.type === "letter") ? { letterFrom: "letter" as const } : {}),
			...(application.coverLetterId ? { sourceLetterId: application.coverLetterId } : {}),
		});
	const savePosting = () =>
		update.mutate(
			{ id: application.id, jobDescription: posting?.trim() || null },
			{
				onSuccess: () => {
					setPosting(null);
					setPostingOpen(false);
				},
			},
		);

	const postingEditorOpen = editing && (postingOpen || next === "posting");
	const postingText = application.jobDescription?.trim() ?? "";

	return (
		<section aria-label={t`Application preparation`} className="grid gap-0">
			<SectionHeading
				className="pt-6"
				action={editing && <PrepareReview application={application} disabled={disabled} />}
			>
				{editing ? t`What you'll send` : t`Current drafts`}
			</SectionHeading>

			<div className="grid">
				{editing && postingEditorOpen && (
					<Row label={t`Posting`} className={cn(postingEditorOpen && "pb-3")}>
						<span className={cn("min-w-0 truncate text-sm", postingText ? "text-ink" : "text-ink-3")}>
							{postingText || <Trans>Not saved yet</Trans>}
						</span>
						{next === "posting" ? (
							<span />
						) : (
							<Button
								variant="ghost"
								aria-expanded={postingEditorOpen}
								aria-controls={`${id}-posting-editor`}
								disabled={busy}
								onClick={() => setPostingOpen((open) => !open)}
							>
								{postingText ? <Trans>Edit posting</Trans> : <Trans>Add posting</Trans>}
							</Button>
						)}
						{postingEditorOpen && (
							<div id={`${id}-posting-editor`} className="col-span-full grid gap-2">
								<Label htmlFor={`${id}-posting`}>
									<Trans>Job description</Trans>
								</Label>
								<Textarea
									id={`${id}-posting`}
									value={posting ?? application.jobDescription ?? ""}
									maxLength={20_000}
									disabled={busy}
									className="min-h-28"
									onChange={(event) => setPosting(event.target.value)}
								/>
								<div className="flex gap-1.5">
									<Button size="sm" variant="secondary" disabled={busy || posting === null} onClick={savePosting}>
										<Trans>Save posting</Trans>
									</Button>
									{next !== "posting" && (
										<Button
											size="sm"
											variant="ghost"
											onClick={() => {
												setPosting(null);
												setPostingOpen(false);
											}}
										>
											<Trans>Cancel</Trans>
										</Button>
									)}
								</div>
							</div>
						)}
					</Row>
				)}
				{documents.isError ? (
					<div role="alert" className="flex flex-wrap items-center gap-3 py-3 text-sm">
						<Trans>Linked documents couldn't be loaded.</Trans>
						<Button size="sm" variant="secondary" onClick={() => void documents.refetch()}>
							<Trans>Try again</Trans>
						</Button>
					</div>
				) : documents.isPending ? (
					<p role="status" className="py-3 text-sm text-ink-3">
						<Trans>Loading linked documents…</Trans>
					</p>
				) : (
					(["resume", "letter"] as const).map((kind) => {
						const selected = kind === "resume" ? application.resumeId : application.coverLetterId;
						const choices = documents.data.filter((document) => document.type === kind);
						// With no resume of its own, the job shows the default base resume; Prepare copies it for the job.
						const fallback =
							kind === "resume" && editing && !selected ? choices.find((item) => item.isDefault) : undefined;
						const shown = selected ?? fallback?.id ?? null;
						const document = choices.find((item) => item.id === shown);
						const combinedPair =
							application.resumeId &&
							application.coverLetterId &&
							documents.data.some((item) => item.type === "resume" && item.id === application.resumeId) &&
							documents.data.some((item) => item.type === "letter" && item.id === application.coverLetterId)
								? { resumeId: application.resumeId, coverLetterId: application.coverLetterId }
								: null;
						const label = kind === "resume" ? t`Resume` : t`Cover letter`;
						const fieldId = `${id}-${kind}`;
						const select = (value: string | null) =>
							update.mutate({
								id: application.id,
								...(kind === "resume" ? { resumeId: value } : { coverLetterId: value }),
							});
						return (
							<Row
								key={kind}
								inlineLabel
								label={
									<>
										<DocumentThumb kind={kind === "letter" ? "letter" : "resume"} />
										<Label htmlFor={fieldId} className="sr-only">
											{label}
										</Label>
									</>
								}
							>
								<div className="min-w-0">
									{editing ? (
										<Combobox
											id={fieldId}
											value={shown}
											options={choices.map((item) => ({ value: item.id, label: item.name }))}
											placeholder={kind === "letter" ? t`None selected` : t`None selected`}
											caret="up-down"
											disabled={busy}
											aria-label={label}
											className="h-auto min-h-[22px] w-full min-w-0 justify-start gap-1.5 border-transparent bg-transparent p-0 text-[15px]/[22px] font-medium shadow-none hover:bg-transparent hover:text-accent-text [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-ink-3"
											onValueChange={select}
										/>
									) : (
										<span className={cn("min-w-0 truncate text-sm", !document && "text-ink-3")}>
											{document?.name ?? (selected ? t`Linked document unavailable` : t`None selected`)}
										</span>
									)}
									<p className="truncate text-[13px]/[18px] text-ink-3">
										{fallback ? (
											<>
												{label} · <Trans>default · tailored as a copy for this job</Trans>
											</>
										) : document ? (
											<>
												{label} · {document.isLocked ? t`locked` : t`draft`} ·{" "}
												{time.date(document.editedAt) === time.date(now)
													? t`edited today`
													: time.date(document.editedAt) === time.date(new Date(+new Date(now) - 86_400_000))
														? t`edited yesterday`
														: t`edited ${time.date(document.editedAt)}`}
											</>
										) : kind === "letter" ? (
											<>
												{label} · <Trans>Optional</Trans>
											</>
										) : (
											label
										)}
									</p>
								</div>
								<div className="flex items-center gap-3">
									{fallback && !selected && (
										<Button
											variant="link"
											disabled={busy}
											className="touch-target relative h-auto p-0 text-sm/5 text-accent-text"
											onClick={() => makeJobCopy.mutate({ resumeId: fallback.id, applicationId: application.id })}
										>
											<Trans>Make a copy</Trans>
										</Button>
									)}
									{selected &&
										document &&
										(kind === "resume" ? (
											<Link
												to="/builder/$resumeId"
												params={{ resumeId: selected }}
												search={{ applicationId: application.id }}
												aria-label={t`Edit resume`}
												className={buttonVariants({
													variant: "link",
													className: "touch-target relative h-auto p-0 text-sm/5 text-accent-text",
												})}
											>
												<Trans>Edit</Trans>
											</Link>
										) : (
											<Link
												to="/builder/letter/$coverLetterId"
												params={{ coverLetterId: selected }}
												search={{ applicationId: application.id }}
												aria-label={t`Edit cover letter`}
												className={buttonVariants({
													variant: "link",
													className: "touch-target relative h-auto p-0 text-sm/5 text-accent-text",
												})}
											>
												<Trans>Edit</Trans>
											</Link>
										))}
									<DropdownMenu>
										<DropdownMenuTrigger
											render={
												<IconButton
													icon="dots-three"
													label={kind === "resume" ? t`Resume options` : t`Cover letter options`}
													size="icon-sm"
													iconSize={16}
													disabled={busy}
													className="touch-target relative text-ink-2"
												/>
											}
										/>
										<DropdownMenuContent align="end">
											{selected && (
												<DropdownMenuItem
													disabled={downloading !== null || !document}
													onClick={() => void download(kind, selected, application.id)}
												>
													<Icon name="download-simple" size={18} />
													{downloading === selected ? <Trans>Generating PDF…</Trans> : <Trans>Download PDF</Trans>}
												</DropdownMenuItem>
											)}
											{combinedPair && (
												<DropdownMenuItem
													disabled={downloading !== null}
													onClick={() =>
														void downloadCombined(combinedPair.resumeId, combinedPair.coverLetterId, application.id)
													}
												>
													<Icon name="files" size={18} />
													{downloading === "combined" ? (
														<Trans>Generating PDF…</Trans>
													) : (
														<Trans>Download cover letter + resume PDF</Trans>
													)}
												</DropdownMenuItem>
											)}
											{editing && kind === "resume" && (
												<DropdownMenuItem onClick={copyResume}>
													<Icon name="copy" size={18} />
													<Trans>Copy a base resume for this job</Trans>
												</DropdownMenuItem>
											)}
											{editing && kind === "letter" && (
												<DropdownMenuItem onClick={writeLetter}>
													<Icon name="envelope-simple" size={18} />
													<Trans>Write a new letter</Trans>
												</DropdownMenuItem>
											)}
											{editing && kind === "letter" && choices.length > 0 && (
												<DropdownMenuItem onClick={copyLetter}>
													<Icon name="copy" size={18} />
													<Trans>Copy a base letter for this job</Trans>
												</DropdownMenuItem>
											)}
											{editing && kind === "letter" && !application.coverLetterUrl && (
												<DropdownMenuItem onClick={() => letterFile.current?.click()}>
													<Icon name="paperclip" size={18} />
													<Trans>Attach a PDF file</Trans>
												</DropdownMenuItem>
											)}
											{editing && kind === "resume" && connection.provider && selected && (
												<DropdownMenuItem
													onClick={() =>
														void navigate({
															to: "/builder/$resumeId",
															params: { resumeId: selected },
															search: { applicationId: application.id, assistant: "new" },
														})
													}
												>
													<Icon name="sparkle" size={18} />
													<Trans>Review with assistant</Trans>
												</DropdownMenuItem>
											)}
											{editing && selected && (
												<DropdownMenuItem onClick={() => select(null)}>
													<Icon name="x" size={18} />
													{kind === "resume" ? <Trans>Clear resume</Trans> : <Trans>Clear cover letter</Trans>}
												</DropdownMenuItem>
											)}
										</DropdownMenuContent>
									</DropdownMenu>
								</div>
								{editing && kind === "letter" && (
									<>
										<input
											ref={letterFile}
											type="file"
											accept="application/pdf"
											className="hidden"
											onChange={(event) => {
												const file = event.target.files?.[0];
												event.target.value = "";
												if (file) update.mutate({ id: application.id, coverLetterFile: file });
											}}
										/>
										{application.coverLetterUrl && (
											<div className="col-span-full pt-1.5">
												<FileAttachmentField
													value={{
														url: application.coverLetterUrl,
														name: application.coverLetterName || t`Cover letter file`,
													}}
													attachLabel={t`Attach a file`}
													disabled={busy}
													onChange={(file) =>
														update.mutate({
															id: application.id,
															...(file ? { coverLetterFile: file } : { coverLetterUrl: null, coverLetterName: null }),
														})
													}
												/>
											</div>
										)}
									</>
								)}
								{selected && !document && (
									<p role="alert" className="col-span-full text-xs text-ink-2">
										<Trans>Linked document unavailable. Choose another document or restore it from Trash.</Trans>
									</p>
								)}
							</Row>
						);
					})
				)}
			</div>
		</section>
	);
}

type RowProps = { label: ReactNode; inlineLabel?: boolean; className?: string; children: ReactNode };

/** One preparation row: a label column, the row's control or value, then its actions at the right edge. */
function Row({ label, inlineLabel = false, className, children }: RowProps) {
	return (
		<div
			className={cn(
				inlineLabel
					? "grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1.5 border-b border-line py-2.5 last:border-b-0"
					: "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1.5 border-b border-line py-2.5 last:border-b-0 @md:grid-cols-[32px_minmax(0,1fr)_auto]",
				className,
			)}
		>
			<div className={cn("text-[13px] text-ink-2", !inlineLabel && "col-span-full @md:col-span-1")}>{label}</div>
			{children}
		</div>
	);
}
