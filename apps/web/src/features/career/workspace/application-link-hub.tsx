import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { toast } from "@reactive-resume/ui/components/toast";
import { IconTile, ListRow } from "@/components/calm/list-row";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

type ApplicationLinkHubRowProps = { applicationId: string };

const shortAddress = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function ApplicationLinkHubRow({ applicationId }: ApplicationLinkHubRowProps) {
	if (!orpc.linkHub) return null;
	return <ApplicationLinkHubRowInner applicationId={applicationId} />;
}

function ApplicationLinkHubRowInner({ applicationId }: ApplicationLinkHubRowProps) {
	const cache = useQueryClient();
	const hub = useQuery(orpc.linkHub.getMine.queryOptions({ input: {} }));
	const provider = useQuery(
		orpc.linkHub.getCustomProvider?.queryOptions?.({ input: {} }) ?? {
			queryKey: ["linkHub", "customProvider"],
			queryFn: () => Promise.resolve(null),
			enabled: false,
		},
	);
	const enabled = Boolean(provider.data?.enabled || hub.data?.enabled);
	const engagement = useQuery({
		...orpc.linkHub.applicationEngagement.queryOptions({ input: { applicationId } }),
		enabled,
	});
	const mint = useMutation({
		...orpc.linkHub.mintApplicationRef.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: async (_result, _input, generation) => {
			if (generation !== getAccountGeneration()) return;
			await cache.invalidateQueries({ queryKey: orpc.linkHub.key() });
			toast.add({ description: t`Tracked Link Hub address created` });
		},
		onError: (error) => toastError(error, t`Couldn't create Link Hub address. Try again.`),
	});

	if (!hub.isSuccess) return null;

	const copyLink = async (url: string) => {
		try {
			await navigator.clipboard.writeText(url);
			toast.add({ description: t`Link copied` });
		} catch {
			toast.add({ type: "error", description: t`Couldn't copy to the clipboard. Try again.` });
		}
	};

	if (!enabled) {
		return (
			<ListRow
				wrap
				title={t`Tracked portfolio link`}
				subtitle={t`Set up your Link Hub to include a unique portfolio link and see when recruiters visit`}
				leading={
					<IconTile>
						<Icon name="link-simple" size={20} />
					</IconTile>
				}
				trailing={
					<Link
						to="/dashboard/settings/link-hub"
						className="touch-target relative text-sm/5 font-medium text-accent-text hover:underline"
					>
						<Trans>Set up Link Hub</Trans>
					</Link>
				}
			/>
		);
	}

	const ref = engagement.data;
	if (!ref) {
		return (
			<ListRow
				wrap
				title={t`Tracked portfolio link`}
				subtitle={t`Link Hub is active—create this application's unique address to track recruiter visits`}
				leading={
					<IconTile>
						<Icon name="link-simple" size={20} />
					</IconTile>
				}
				trailing={
					<div className="flex flex-wrap items-center gap-3">
						<Link
							to="/dashboard/settings/link-hub"
							className="touch-target relative text-[13px] text-ink-3 hover:text-ink hover:underline"
						>
							<Trans>Manage</Trans>
						</Link>
						<Button
							variant="link"
							disabled={mint.isPending || engagement.isPending}
							className="touch-target relative h-auto p-0 text-sm/5 text-accent-text"
							onClick={() => mint.mutate({ applicationId })}
						>
							<Trans>Create link</Trans>
						</Button>
					</div>
				}
			/>
		);
	}

	const visitSummary =
		ref.openCount === 0 && ref.clickCount === 0
			? t`No recruiter visits yet`
			: `${plural(ref.openCount, { one: "# human open", other: "# human opens" })} · ${plural(ref.clickCount, { one: "# link click", other: "# link clicks" })}`;

	return (
		<ListRow
			wrap
			title={t`Tracked portfolio link`}
			subtitle={
				<>
					<span dir="ltr" className="font-mono text-xs text-ink-2">
						{shortAddress(ref.url)}
					</span>{" "}
					· {visitSummary}
				</>
			}
			leading={
				<IconTile>
					<Icon name="link-simple" size={20} />
				</IconTile>
			}
			trailing={
				<div className="flex flex-wrap items-center gap-3">
					<Link
						to="/dashboard/settings/preferences"
						hash="link-hub"
						className="touch-target relative text-[13px] text-ink-3 hover:text-ink hover:underline"
					>
						<Trans>Manage</Trans>
					</Link>
					<Button
						variant="link"
						className="touch-target relative h-auto p-0 text-sm/5 text-accent-text"
						onClick={() => void copyLink(ref.url)}
					>
						<Trans>Copy link</Trans>
					</Button>
				</div>
			}
		/>
	);
}
