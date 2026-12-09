import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@reactive-resume/ui/components/button";
import { List, ListRow } from "@/components/calm/list-row";
import { SectionHeading } from "@/components/calm/section-heading";
import { CareerLoadError } from "@/features/career/load-state";
import { useCareerTime } from "@/features/career/shared";
import { toastError } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

export function MailTriageBanner() {
	const { when } = useCareerTime();
	const pending = useQuery(orpc.mailSync.pendingConfirmations.queryOptions({ input: {} }));
	const inquiries = useQuery(orpc.mailSync.recentInquiries.queryOptions({ input: {} }));
	const cache = useQueryClient();
	const resolve = useMutation({
		...orpc.mailSync.resolveConfirmation.mutationOptions(),
		onSuccess: async () => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: orpc.mailSync.key() }),
				cache.invalidateQueries({ queryKey: orpc.applications.key() }),
			]);
		},
		onError: (error) => toastError(error, t`Couldn't update this receipt. Refresh the mail list and try again.`),
	});
	if (pending.isError || inquiries.isError)
		return (
			<CareerLoadError
				onRetry={() => {
					void pending.refetch();
					void inquiries.refetch();
				}}
			/>
		);
	if (!pending.data?.length && !inquiries.data?.length) return null;
	return (
		<section aria-label={t`Mail to review`}>
			<SectionHeading>
				<Trans>Mail to review</Trans>
			</SectionHeading>
			<List>
				{pending.data?.map((event) => (
					<ListRow
						key={event.id}
						title={event.detectedCompany ?? t`Unknown employer`}
						subtitle={event.detectedRole ?? t`Application receipt`}
						detail={when(event.emailReceivedAt)}
						trailing={
							<div className="flex flex-wrap gap-2">
								<Button
									size="sm"
									disabled={resolve.isPending}
									onClick={() => resolve.mutate({ eventId: event.id, action: "track" })}
								>
									<Trans>Add as applied</Trans>
								</Button>
								<Button
									size="sm"
									variant="ghost"
									disabled={resolve.isPending}
									onClick={() => resolve.mutate({ eventId: event.id, action: "dismiss" })}
								>
									<Trans>Dismiss</Trans>
								</Button>
							</div>
						}
					/>
				))}
				{inquiries.data?.map((event) => (
					<ListRow
						key={event.id}
						title={event.detectedCompany ?? t`Recruiter inquiry`}
						subtitle={
							event.classification === "pre_screen"
								? t`Pre-screen`
								: event.classification === "coding_challenge"
									? t`Coding challenge`
									: t`Interview invite`
						}
						detail={when(event.emailReceivedAt)}
						trailing={
							event.applicationId && (
								<Button
									size="sm"
									variant="secondary"
									nativeButton={false}
									render={
										<Link
											to="/dashboard/applications/$applicationId/{-$tab}"
											params={{ applicationId: event.applicationId, tab: "messages" }}
										/>
									}
								>
									<Trans>Open application</Trans>
								</Button>
							)
						}
					/>
				))}
			</List>
		</section>
	);
}
