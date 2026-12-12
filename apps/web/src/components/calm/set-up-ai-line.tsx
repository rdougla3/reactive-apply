import type { ComponentProps, ReactNode } from "react";
import { Trans } from "@lingui/react/macro";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { cn } from "@reactive-resume/utils/style";

type SetUpAiLineProps = ComponentProps<"div"> & {
	/** What needs AI, as a sentence ("A fit check needs AI."). */
	lead: ReactNode;
	/** Opens the one Set up AI dialog over the page. */
	onSetUp: () => void;
};

/**
 * Calm Set up AI line (`.ailine`): the first row under the title of a screen that needs AI and has none. The lead
 * says what needs AI; the children say what works without it. AI-only buttons are left out of the page, not greyed.
 */
export function SetUpAiLine({ lead, onSetUp, className, children, ...props }: SetUpAiLineProps) {
	return (
		<div
			role="note"
			data-design="ailine"
			className={cn(
				"@container flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-sunken py-2.5 ps-3.5 pe-2.5 text-[13px]/[18px] text-ink-2 sm:flex-nowrap",
				className,
			)}
			{...props}
		>
			<div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center sm:gap-3">
				<Icon name="sparkle" size={18} className="mt-0.5 shrink-0 text-ink-3 sm:mt-0" />
				<p className="min-w-0 flex-1">
					<b className="font-semibold text-ink">{lead}</b> {children}
				</p>
			</div>
			<Button variant="secondary" size="sm" className="shrink-0 max-sm:ms-auto" onClick={onSetUp}>
				<Trans>Set up AI</Trans>
			</Button>
		</div>
	);
}
