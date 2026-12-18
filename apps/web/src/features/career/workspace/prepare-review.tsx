import type { Application } from "@/features/applications/types";
import type { Proposal, ProposalApplications } from "@reactive-resume/resume/proposals";
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { applicationReviewSchema, type ApplicationReview } from "@reactive-resume/ai/application-review";
import { coverLetterTextToHtml } from "@reactive-resume/resume/cover-letter";
import { appliedApplications, applyResumeProposals, getProposalState } from "@reactive-resume/resume/proposals";
import { Button } from "@reactive-resume/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@reactive-resume/ui/components/dialog";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Label } from "@reactive-resume/ui/components/label";
import { Textarea } from "@reactive-resume/ui/components/textarea";
import { generateId } from "@reactive-resume/utils/string";
import { latest, useDefaultProvider, useGenerate, useSavedItems, useSessionDraft, useWorkspace } from "../hooks";
import { useCareerTime, Working, workingSteps } from "../shared";
import { ChangeSet } from "@/features/resume/editor/proposals/proposal-list";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

type Review = ApplicationReview;
type PrepareReviewProps = { application: Application; disabled: boolean };

/** Inline review uses guarded document updates, without opening or replacing another editor's dirty draft. */
export function PrepareReview({ application, disabled }: PrepareReviewProps) {
	const [open, setOpen] = useState(false);
	const connection = useDefaultProvider();
	if (!connection.provider) return null;
	return (
		<>
			<Button
				variant="link"
				className="h-auto w-fit gap-1.5 p-0 text-sm/5 text-accent-text"
				disabled={disabled}
				onClick={() => setOpen(true)}
			>
				<Icon name="sparkle" size={16} />
				<Trans>Prepare drafts</Trans>
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent closeLabel={t`Close`} className="max-h-[85svh] overflow-y-auto sm:max-w-[560px]">
					<ReviewForm application={application} disabled={disabled} onClose={() => setOpen(false)} />
				</DialogContent>
			</Dialog>
		</>
	);
}

function ReviewForm({ application, disabled, onClose }: PrepareReviewProps & { onClose: () => void }) {
	const workspace = useWorkspace(application.id);
	const { provider: connection } = useDefaultProvider();
	const questions = useSessionDraft(`prepare-questions:${application.id}`, "", (value) =>
		typeof value === "string" ? value : undefined,
	);
	const reviewDraft = useSessionDraft<Review | null>(`prepare-review:${application.id}`, null, (value) => {
		const parsed = applicationReviewSchema.nullable().safeParse(value);
		return parsed.success ? parsed.data : undefined;
	});
	const review = reviewDraft.value;
	const setReview = reviewDraft.setValue;
	const [decisions, setDecisions] = useState<ProposalApplications>({});
	const [keptAnswers, setKeptAnswers] = useState<{ item: Review["answers"][number]; undo: () => Promise<void> }[]>([]);
	const [busy, setBusy] = useState(false);
	const [stoppable, setStoppable] = useState(false);
	const [undo, setUndo] = useState<(() => Promise<void>) | null>(null);
	const controller = useRef<AbortController | null>(null);
	const queryClient = useQueryClient();
	const refreshLinkedDocuments = () => {
		if (orpc.applications?.key) void queryClient.invalidateQueries({ queryKey: orpc.applications.key() });
		if (orpc.applications?.getById?.queryKey)
			void queryClient.invalidateQueries({
				queryKey: orpc.applications.getById.queryKey({ input: { id: application.id } }),
			});
		if (orpc.documents?.key) void queryClient.invalidateQueries({ queryKey: orpc.documents.key() });
		if (orpc.resume?.key) void queryClient.invalidateQueries({ queryKey: orpc.resume.key() });
		if (orpc.coverLetters?.key) void queryClient.invalidateQueries({ queryKey: orpc.coverLetters.key() });
	};
	const time = useCareerTime();
	const saved = useSavedItems(application.id);
	const fit = latest(saved.data, "fit");
	const checkFit = useGenerate(application.id);
	const [fitJustChecked, setFitJustChecked] = useState(false);
	const evidence = useQuery(orpc.career.fitEvidence.queryOptions({ input: { applicationId: application.id } }));
	const profile = useQuery(orpc.career.profile.queryOptions());
	const documents = useQuery(orpc.documents.list.queryOptions({ input: { trashed: false } }));
	const defaultResume = application.resumeId
		? undefined
		: documents.data?.find((item) => item.type === "resume" && item.id === profile.data?.defaultResumeId);
	const hasResume = Boolean(application.resumeId || defaultResume);
	const hasPosting = Boolean(application.jobDescription || application.requirements.length);
	const needsFitStep = !fit && evidence.data?.usable === true && !saved.isPending;
	const countFit = (status: "supported" | "partial" | "missing") =>
		fit?.data.requirements.filter((requirement) => requirement.status === status).length ?? 0;
	const fitCounts = fit
		? { supported: countFit("supported"), partial: countFit("partial"), missing: countFit("missing") }
		: null;
	const generation = getAccountGeneration();
	useEffect(
		() => () => {
			controller.current?.abort();
		},
		[application.id, generation],
	);
	const current = () => generation === getAccountGeneration();
	const run = async (action: (signal: AbortSignal) => Promise<void>, stop = false) => {
		if (controller.current || !current() || disabled) return false;
		const abort = new AbortController();
		controller.current = abort;
		setBusy(true);
		setStoppable(stop);
		try {
			await action(abort.signal);
			return true;
		} catch (error) {
			if (!abort.signal.aborted && current()) toastError(error, t`Couldn't complete this action. Try again.`);
			return false;
		} finally {
			if (controller.current === abort) {
				controller.current = null;
				if (current()) setBusy(false);
			}
		}
	};
	const pasted = questions.value
		.split(/\n\s*\n/)
		.map((question) => question.trim())
		.filter(Boolean);
	const valid = pasted.length <= 5 && pasted.every((question) => question.length <= 2000);
	const prepare = () =>
		run(async (signal) => {
			await workspace.settled();
			const result = await client.applications.ai.prepare({ id: application.id, questions: pasted }, { signal });
			if (!current() || controller.current?.signal.aborted) return;
			refreshLinkedDocuments();
			setReview(result);
			setDecisions({});
			setKeptAnswers([]);
			setUndo(null);
		}, true);
	const accept = (chosen: readonly Proposal[]) =>
		run(async () => {
			if (!review) return;
			const before = review.resume;
			const data = structuredClone(before.data);
			const result = applyResumeProposals(data, chosen, decisions);
			if (!result.applied.length) return;
			const applied = appliedApplications(result.applied);
			const saved = await client.resume.update({
				id: before.id,
				data,
				expectedUpdatedAt: before.updatedAt,
				proposalApplications: applied,
				proposalSafety: "v1",
			});
			if (!current()) return;
			refreshLinkedDocuments();
			setReview({ ...review, resume: { ...before, ...saved } });
			setDecisions({ ...decisions, ...applied });
			setUndo(() => async () => {
				const restored = await client.resume.update({
					id: before.id,
					data: before.data,
					aiOperationIds: before.aiOperationIds ?? [],
					expectedUpdatedAt: saved.updatedAt,
					proposalApplications: Object.fromEntries(result.applied.map((proposal) => [proposal.id, false])),
					proposalSafety: "v1",
				});
				if (current()) {
					refreshLinkedDocuments();
					setReview((value) => (value ? { ...value, resume: { ...before, ...restored } } : value));
					setDecisions(decisions);
					setUndo(null);
				}
			});
		});
	const decide = (
		set: Review["sets"][number],
		changed: readonly Proposal[],
		status: "pending" | "rejected",
		text?: string,
	) =>
		run(async () => {
			if (!review?.threadId) return;
			await client.agent.messages.setEditStatus({
				threadId: review.threadId,
				messageId: set.messageId,
				toolCallId: set.toolCallId,
				edits: changed.map((proposal) => ({
					id: proposal.id,
					status,
					...(text === undefined ? {} : { text, after: proposal.after }),
				})),
			});
			const conversation = await client.agent.threads.get({ id: review.threadId });
			if (!current()) return;
			// A fresh full review is needed after rewording, so this surface cannot accept obsolete wording.
			const edited = conversation.messages
				.flatMap((message) => message.parts)
				.find(
					(part) => part.type === "tool-propose_edits" && "toolCallId" in part && part.toolCallId === set.toolCallId,
				) as { output?: { edits: typeof set.edits } } | undefined;
			setReview({
				...review,
				sets: review.sets.map((item) =>
					item === set && edited?.output ? { ...item, edits: edited.output.edits } : item,
				),
			});
			setDecisions(
				Object.fromEntries(Object.entries(decisions).filter(([id]) => !changed.some((proposal) => proposal.id === id))),
			);
		});
	const keepLetter = () =>
		run(async () => {
			if (!review?.letter) return;
			const draft = review.letter;
			const before = draft.document;
			const saved = await client.coverLetters.update({
				id: before.id,
				expectedRevision: before.revision,
				content: coverLetterTextToHtml(review.letter.text),
				aiOperationIds: review.letter.aiOperationIds,
				proposalSafety: "v1",
				...(application.status === "saved" && application.coverLetterId !== before.id
					? { applicationId: application.id }
					: {}),
			});
			if (!current()) return;
			refreshLinkedDocuments();
			setReview({ ...review, letter: null });
			setUndo(() => async () => {
				const restored = await client.coverLetters.update({
					id: before.id,
					expectedRevision: saved.revision,
					content: before.content,
					aiOperationIds: before.aiOperationIds ?? [],
					proposalSafety: "v1",
				});
				if (current()) {
					refreshLinkedDocuments();
					setReview((value) =>
						value ? { ...value, letter: { ...draft, document: { ...before, revision: restored.revision } } } : value,
					);
					setUndo(null);
				}
			});
		});
	const keepAnswer = (index: number) =>
		run(async () => {
			if (!review) return;
			const item = review.answers[index];
			if (!item) return;
			const before = (await workspace.settled()).answers;
			const answer = { id: generateId(), question: item.question, ...item.answer };
			if (!(await workspace.save({ answers: [...before, answer] }, { answers: before }))) return;
			if (!current()) return;
			setReview({ ...review, answers: review.answers.filter((_, position) => position !== index) });
			const undoAnswer = async () => {
				const latest = (await workspace.settled()).answers;
				if (JSON.stringify(latest.find((value) => value.id === answer.id)) !== JSON.stringify(answer))
					throw new Error(t`The answer changed since, so it wasn't restored.`);
				if (await workspace.save({ answers: latest.filter((value) => value.id !== answer.id) }, { answers: latest })) {
					if (current()) {
						setReview((value) => (value ? { ...value, answers: [...value.answers, item] } : value));
						setKeptAnswers((kept) => kept.filter((value) => value.item !== item));
					}
				}
			};
			setKeptAnswers((kept) => [...kept, { item, undo: undoAnswer }]);
		});
	return (
		<section aria-label={t`Prepare application`} className="grid gap-4">
			<DialogHeader>
				<DialogTitle>{review ? t`Prepare application` : t`Prepare drafts`}</DialogTitle>
			</DialogHeader>
			{!review && (
				<>
					<Label htmlFor={`prepare-questions-${application.id}`} className="justify-between">
						<Trans>Questions from the employer's form</Trans>
						<span className="font-normal text-ink-3">
							<Trans>optional</Trans>
						</span>
					</Label>
					<Textarea
						id={`prepare-questions-${application.id}`}
						className="resize-none"
						placeholder={t`For example: Why do you want this role?`}
						value={questions.value}
						onChange={(event) => questions.setValue(event.target.value)}
						disabled={busy}
					/>
					{!valid && (
						<p role="alert">
							<Trans>Separate questions with a blank line. Up to five questions, 2,000 characters each.</Trans>
						</p>
					)}
					{(!hasResume || !hasPosting) && (
						<div role="alert" className="grid gap-1 rounded-lg bg-warn-soft px-3 py-2.5 text-sm text-warn-text">
							<p className="font-medium">
								<Trans>Before drafts can be prepared:</Trans>
							</p>
							<ul className="list-disc ps-5">
								{!hasResume && (
									<li>
										<Trans>
											Select a resume under What you'll send, or set a{" "}
											<Link to="/dashboard/career/knowledge/preferences" className="font-medium underline">
												default base resume
											</Link>
											. Drafts tailor a copy of it.
										</Trans>
									</li>
								)}
								{!hasPosting && (
									<li>
										<Trans>Add the job posting, so drafts know what the role asks for.</Trans>
									</li>
								)}
							</ul>
						</div>
					)}
					{defaultResume && (
						<p className="t-small text-ink-2">
							<Trans>
								No resume is selected, so drafts start from a copy of your default base resume, “{defaultResume.name}”.
							</Trans>
						</p>
					)}
					<section aria-label={t`Fit check`} className="grid gap-1.5 border-y border-line py-3 text-sm">
						{checkFit.isPending ? (
							<p role="status" className="text-ink-2">
								<Working steps={workingSteps("fit")} />
							</p>
						) : fit && fitCounts ? (
							<>
								<p className="font-medium">{fit.data.headline}</p>
								<p className="t-small text-ink-3">
									{t`Fit check from ${time.date(fit.createdAt)}: ${fitCounts.supported} supported · ${fitCounts.partial} partial · ${fitCounts.missing} not shown yet`}
									{fit.outdated ? ` · ${t`Knowledge or the posting changed since`}` : ""}
								</p>
								{fitJustChecked && (
									<ul className="grid gap-1 pt-1">
										{fit.data.requirements.map((requirement) => (
											<li key={requirement.text} className="flex gap-2 t-small">
												<Icon
													name={
														requirement.status === "supported"
															? "check-circle"
															: requirement.status === "partial"
																? "circle-half"
																: "circle-dashed"
													}
													size={16}
													className="mt-0.5 shrink-0 text-ink-3"
												/>
												<span>{requirement.text}</span>
											</li>
										))}
									</ul>
								)}
								<Link
									to="/dashboard/applications/$applicationId/{-$tab}"
									params={{ applicationId: application.id, tab: "fit" }}
									className="w-fit t-small font-medium text-accent-text hover:underline"
								>
									<Trans>Review or add evidence in Fit</Trans>
								</Link>
							</>
						) : needsFitStep ? (
							<p className="text-ink-2">
								<Trans>
									Drafts are stronger with a Fit check first: each requirement matched to your facts. You can review it
									before drafts are written, or skip it.
								</Trans>
							</p>
						) : (
							<p className="text-ink-3">
								<Trans>
									No facts or stories in{" "}
									<Link to="/dashboard/career/knowledge" className="font-medium text-accent-text hover:underline">
										Knowledge
									</Link>{" "}
									yet, so drafts use only your resume and the posting.
								</Trans>
							</p>
						)}
						{checkFit.failure && (
							<p role="alert" className="t-small text-danger-text">
								{checkFit.failure}
							</p>
						)}
					</section>
					{connection && (
						<p className="t-small text-ink-3">
							<Trans>
								Sends the posting, your resume and all Knowledge that's switched on to {connection.label}. Your provider
								may charge.
							</Trans>
						</p>
					)}
					<DialogFooter>
						<Button variant="ghost" onClick={onClose}>
							<Trans>Cancel</Trans>
						</Button>
						{needsFitStep && !busy && (
							<Button
								variant="secondary"
								disabled={disabled || checkFit.isPending || !valid || !hasResume || !hasPosting}
								onClick={() => void prepare()}
							>
								<Trans>Skip fit check</Trans>
							</Button>
						)}
						{needsFitStep && !busy ? (
							<Button
								disabled={disabled || checkFit.isPending || !hasPosting}
								onClick={() =>
									void checkFit
										.run({ task: "fit" })
										.then(() => setFitJustChecked(true))
										.catch(() => undefined)
								}
							>
								<Icon name="list-checks" size={18} />
								<Trans>Check fit first</Trans>
							</Button>
						) : (
							<Button
								disabled={
									busy
										? !stoppable
										: disabled || checkFit.isPending || review !== null || !valid || !hasResume || !hasPosting
								}
								onClick={() => (busy && stoppable ? controller.current?.abort() : void prepare())}
							>
								{!busy && <Icon name="sparkle" size={18} />}
								{busy && stoppable ? t`Stop` : busy ? t`Preparing…` : t`Prepare drafts`}
							</Button>
						)}
						{undo && (
							<Button variant="secondary" disabled={busy} onClick={() => void run(undo)}>
								<Trans>Undo</Trans>
							</Button>
						)}
					</DialogFooter>
				</>
			)}
			{review && (
				<>
					<p className="t-small text-ink-2">{t`Drafts for ${application.company} · ${application.role}, made by ${[connection?.label, connection?.model].filter(Boolean).join(" · ")}. Nothing is sent to the employer.`}</p>
					{review.knowledge && (
						<p className="t-small text-ink-3">
							{review.knowledge.fitCheckedAt
								? t`Drew on ${plural(review.knowledge.factCount, { one: "# fact", other: "# facts" })} and ${plural(review.knowledge.storyCount, { one: "# story", other: "# stories" })} from Knowledge, guided by your Fit check.`
								: t`Drew on ${plural(review.knowledge.factCount, { one: "# fact", other: "# facts" })} and ${plural(review.knowledge.storyCount, { one: "# story", other: "# stories" })} from Knowledge.`}
						</p>
					)}
					{review.failed.length > 0 && (
						<p role="status">
							<Trans>Some drafts couldn't finish. Keep completed drafts before trying again.</Trans>{" "}
							{[
								...new Set(
									review.failed.map((failure) =>
										failure === "tailoring"
											? t`Resume proposals`
											: failure === "letter"
												? t`Letter draft`
												: t`Form questions (optional)`,
									),
								),
							].join(", ")}
						</p>
					)}
					<details className="border-y border-line py-3">
						<summary className="flex cursor-pointer items-center gap-3">
							<Icon name="file-text" />
							<span className="flex-1">
								{plural(
									review.sets.reduce((count, set) => count + set.edits.length, 0),
									{ one: "Resume · # proposed edit", other: "Resume · # proposed edits" },
								)}
							</span>
							{review.threadId && (
								<Link
									to="/builder/$resumeId"
									params={{ resumeId: review.resume.id }}
									search={{ assistant: review.threadId, applicationId: application.id }}
									className="t-small text-accent-text"
								>
									<Trans>Review edits</Trans>
								</Link>
							)}
						</summary>

						{review.assistantText && <p className="text-sm whitespace-pre-line">{review.assistantText}</p>}
						{review.threadId && (
							<Link
								to="/builder/$resumeId"
								params={{ resumeId: review.resume.id }}
								search={{ assistant: review.threadId, applicationId: application.id }}
							>
								<Trans>Open AI assistant</Trans>
							</Link>
						)}
						{review.sets.length === 0 && (
							<p>
								<Trans>No edits proposed.</Trans>
							</p>
						)}
						{review.sets.map((set) => {
							const proposals: Proposal[] = set.edits.map((edit) => ({
								...edit,
								source: "assistant",
								aiOperationIds: set.aiOperationIds,
							}));
							return (
								<ChangeSet
									key={set.toolCallId}
									compact
									resumeId={review.resume.id}
									title={set.title}
									proposals={proposals}
									states={proposals.map((proposal) => getProposalState(review.resume.data, proposal, decisions))}
									locked={
										busy ||
										disabled ||
										review.resume.isLocked ||
										set.revoked === true ||
										set.tailoredFor !== application.id
									}
									onAccept={(chosen) => void accept(chosen)}
									onReject={(chosen) => void decide(set, chosen, "rejected")}
									onRestore={(chosen) => void decide(set, chosen, "pending")}
									onEdit={async (proposal, text) => {
										if (!(await decide(set, [proposal], "pending", text)))
											throw new Error(t`Couldn't save that change. Try again.`);
									}}
									requirements={set.requirements ?? []}
								/>
							);
						})}
					</details>
					{review.letter && (
						<div className="relative grid gap-1.5 border-b border-line py-3 ps-[38px]">
							<Icon name="envelope-simple" size={20} className="absolute start-2.5 top-3 text-ink-3" />
							<h3 className="font-medium">
								<Trans>Letter draft</Trans>
							</h3>
							<Textarea
								aria-label={t`Letter draft`}
								className="h-[78px] min-h-[78px] resize-none border-transparent bg-sunken text-[13px]/[18px] shadow-none"
								value={review.letter.text}
								disabled={busy}
								onChange={(event) =>
									setReview({
										...review,
										letter: review.letter ? { ...review.letter, text: event.target.value } : null,
									})
								}
							/>
							<div className="flex items-center gap-3">
								<Button
									variant="secondary"
									size="sm"
									disabled={busy || disabled || !review.letter.text.trim()}
									onClick={() => void keepLetter()}
								>
									<Trans>Keep letter</Trans>
								</Button>
								<Button
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() => setReview({ ...review, letter: null })}
								>
									<Trans>Discard</Trans>
								</Button>
								<span className="ms-auto t-small text-ink-3">
									{plural(review.letter.text.trim().split(/\s+/).filter(Boolean).length, {
										one: "# word",
										other: "# words",
									})}
								</span>
							</div>
						</div>
					)}
					{review.answers.map((item, index) => (
						<div
							key={`${index}:${item.question}`}
							className="relative grid gap-1.5 border-b border-line py-3 ps-[38px]"
						>
							<Icon name="pencil-line" size={20} className="absolute start-2.5 top-3 text-ink-3" />
							<h3 className="font-medium">{item.question}</h3>
							<Textarea
								aria-label={item.question}
								className="h-[78px] min-h-[78px] resize-none border-transparent bg-sunken text-[13px]/[18px] shadow-none"
								value={item.answer.answer}
								maxLength={6000}
								disabled={busy}
								onChange={(event) =>
									setReview({
										...review,
										answers: review.answers.map((answer, position) =>
											position === index
												? { ...answer, answer: { ...answer.answer, answer: event.target.value } }
												: answer,
										),
									})
								}
							/>
							{item.note && <p role="note">{item.note}</p>}
							<div className="flex items-center gap-3">
								<Button
									variant="secondary"
									size="sm"
									disabled={busy || disabled || !item.answer.answer.trim()}
									onClick={() => void keepAnswer(index)}
								>
									<Trans>Keep answer</Trans>
								</Button>
								<Button
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() =>
										setReview({ ...review, answers: review.answers.filter((_, position) => position !== index) })
									}
								>
									<Trans>Discard</Trans>
								</Button>
								<span className="ms-auto t-small text-ink-3">
									{plural(item.answer.factIds.length, { one: "Backed by # fact", other: "Backed by # facts" })}
								</span>
							</div>
						</div>
					))}

					{keptAnswers.map(({ item, undo: undoAnswer }, index) => (
						<div key={`kept:${index}`} className="relative grid gap-1.5 border-b border-line py-3 ps-[38px]">
							<Icon name="pencil-line" size={20} className="absolute start-2.5 top-3 text-ink-3" />
							<h3 className="font-medium">{item.question}</h3>
							<p className="rounded-lg bg-sunken px-3 py-2 text-[13px]/[18px]">{item.answer.answer}</p>
							<div className="flex items-center gap-1.5 t-small">
								<span className="flex items-center gap-1.5 text-ink-3">
									<Icon name="check" size={16} />
									<Trans>Kept</Trans>
								</span>
								<Button
									variant="ghost"
									size="sm"
									className="text-accent-text"
									disabled={busy}
									onClick={() => void run(undoAnswer)}
								>
									<Trans>Undo</Trans>
								</Button>
								<span className="ms-auto text-ink-3">
									{plural(item.answer.factIds.length, { one: "Backed by # fact", other: "Backed by # facts" })}
								</span>
							</div>
						</div>
					))}
					<DialogFooter className="justify-between sm:justify-between">
						<Button
							variant="ghost"
							disabled={busy}
							onClick={() => {
								setReview(null);
								setUndo(null);
							}}
						>
							<Icon name="arrow-clockwise" />
							<Trans>Prepare again</Trans>
						</Button>
						{undo && (
							<Button variant="secondary" disabled={busy} onClick={() => void run(undo)}>
								<Trans>Undo</Trans>
							</Button>
						)}
						<Button disabled={busy} onClick={onClose}>
							<Trans>Done</Trans>
						</Button>
					</DialogFooter>
				</>
			)}
		</section>
	);
}
