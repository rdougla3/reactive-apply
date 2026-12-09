import { Trans } from "@lingui/react/macro";
import { Link, Outlet } from "@tanstack/react-router";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";
import { InboxPreview } from "@/features/homepage/email-preview";

/**
 * Every sign-in page is the same left half: the logo where the app sidebar has it, one 380px column, one title size.
 * From 1280 the second half shows what the product makes.
 */
export function AuthLayout() {
	return (
		<div className="flex min-h-svh bg-bg">
			<div className="relative flex min-w-0 flex-1 flex-col items-center justify-center py-15">
				<Link
					to="/"
					className="absolute start-5 top-4 flex h-9 items-center gap-2.5 rounded-md px-2 text-[15px] leading-5 font-semibold [view-transition-name:auth-brand]"
				>
					<BrandIcon variant="icon" alt="" className="size-6 shrink-0" />
					Reactive Apply
				</Link>

				<div className="flex w-full max-w-[412px] flex-col px-4">
					<Outlet />
				</div>
			</div>

			<aside className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-8 border-s border-line bg-sunken p-12 xl:flex">
				<div className="w-full max-w-md">
					<InboxPreview />
				</div>
				<div className="max-w-md text-center">
					<p className="font-display text-3xl">
						<Trans>Your applications, connected to your inbox.</Trans>
					</p>
					<p className="mt-3 text-sm leading-6 text-ink-2">
						<Trans>Discover roles, prepare your materials, and review employer responses in one place.</Trans>
					</p>
				</div>
			</aside>
		</div>
	);
}
