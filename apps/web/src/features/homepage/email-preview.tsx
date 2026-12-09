import { Trans } from "@lingui/react/macro";
import { Icon } from "@reactive-resume/ui/components/icon";

/** Fictional messages illustrate the workflow without presenting a fabricated live integration. */
export function InboxPreview() {
	return (
		<div className="relative">
			<div className="absolute -inset-5 -z-0 rounded-[40px] bg-accent-soft/70 sm:-rotate-3" />
			<div className="relative overflow-hidden rounded-2xl border border-line bg-raised shadow-e2">
				<div className="flex items-center justify-between border-b border-line px-6 py-5">
					<span className="flex items-center gap-2 font-semibold">
						<Icon name="envelope-simple" size={22} />
						<Trans>From your inbox</Trans>
					</span>
					<span className="rounded-full bg-accent-soft px-2.5 py-1 text-xs text-accent-text">
						<Trans>Example workflow</Trans>
					</span>
				</div>
				<div className="space-y-5 p-6">
					<div>
						<p className="text-xs text-ink-3">
							<Trans>Fictional Cedar Labs · Recruiting</Trans>
						</p>
						<p className="mt-2 text-lg font-semibold">
							<Trans>Thanks for applying, Alex.</Trans>
						</p>
						<p className="mt-2 text-sm leading-6 text-ink-2">
							<Trans>We received your application for Platform Engineer.</Trans>
						</p>
					</div>
					<div className="flex items-center gap-3 py-2 text-accent-text">
						<span className="h-px flex-1 bg-line" />
						<Icon name="arrow-down" size={22} />
						<span className="h-px flex-1 bg-line" />
					</div>
					<div className="rounded-xl border border-line bg-bg p-5">
						<p className="text-xs text-ink-3">
							<Trans>Your application tracker</Trans>
						</p>
						<p className="mt-2 font-semibold">
							<Trans>Platform Engineer</Trans>
						</p>
						<p className="mt-1 text-sm text-ink-2">
							<Trans>Fictional Cedar Labs</Trans>
						</p>
						<div className="mt-5 flex items-center gap-2 text-sm">
							<span className="rounded-full border border-line px-3 py-1 text-ink-3">
								<Trans>Draft</Trans>
							</span>
							<Icon name="arrow-right" />
							<span className="rounded-full bg-accent-soft px-3 py-1 font-medium text-accent-text">
								<Trans>Applied</Trans>
							</span>
						</div>
					</div>
					<p className="flex items-center gap-2 text-xs leading-5 text-ink-3">
						<Icon name="check-circle" className="shrink-0" />
						<Trans>Recognized receipt matched to your draft</Trans>
					</p>
				</div>
			</div>
		</div>
	);
}
