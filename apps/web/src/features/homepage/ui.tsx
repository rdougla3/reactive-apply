import type { CSSProperties } from "react";
import { Trans } from "@lingui/react/macro";
import { Link, useRouterState } from "@tanstack/react-router";
import { Icon } from "@reactive-resume/ui/components/icon";
import { cn } from "@reactive-resume/utils/style";
import { useOptionalTheme } from "@/features/theme/provider";
import { systemDarkQuery } from "@/libs/theme";

/** Section label style in sentence case (Calm: Figtree 13px medium, no all-caps). */
export const labelClass = "font-ui text-[13px] leading-[1.4] font-medium";

type CtaLinkProps = { size: "header" | "hero" | "closing"; className?: string };

// Build-time prerender has no route matches; live routes carry the existing root session.
const useSignedIn = () => useRouterState({ select: (state) => Boolean(state.matches.at(-1)?.context.session) });

/** Primary action in the header, hero, and closing section: create an account or return to the dashboard. */
export function CtaLink({ size, className }: CtaLinkProps) {
	const signedIn = useSignedIn();
	return (
		<Link
			to={signedIn ? "/dashboard" : "/auth/register"}
			className={cn(
				"inline-flex shrink-0 items-center rounded-lg bg-accent font-ui font-semibold text-on-accent transition-[background-color,transform] duration-quick ease-enter hover:bg-accent-hover motion-safe:active:scale-[0.98]",
				size === "header" &&
					"min-h-10 px-3.5 text-sm max-[479px]:max-w-28 max-[479px]:px-2.5 max-[479px]:text-center max-[479px]:text-xs max-[479px]:whitespace-normal",
				size === "hero" && "h-12 gap-2.5 px-6 text-[15px] shadow-e1",
				size === "closing" && "h-12 gap-2.5 px-6 text-[15px] shadow-e1",
				className,
			)}
		>
			{signedIn ? <Trans>Go to dashboard</Trans> : <Trans>Start your job search</Trans>}
			{size !== "header" && <Icon name="arrow-right" size={18} />}
		</Link>
	);
}

export function SignInLink() {
	const signedIn = useSignedIn();
	if (signedIn) return null;
	return (
		<Link
			to="/auth/login"
			className="touch-target relative inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2.5 font-ui text-sm font-medium text-ink-2 underline-offset-3 transition-colors duration-quick hover:bg-hover hover:text-ink max-[479px]:px-1.5 max-[479px]:text-xs"
		>
			<Trans>Sign in</Trans>
		</Link>
	);
}

/**
 * Two-state theme toggle for public pages. Both theme branches render in HTML and follow `html.dark` in CSS, so
 * prerendered HTML matches first paint before hydration; toggling back to the OS scheme restores `"system"`.
 */
export function PublicThemeToggle({ className }: { className?: string }) {
	const themeContext = useOptionalTheme();
	if (!themeContext) return null;

	const onToggle = () => {
		const isDark =
			typeof document !== "undefined"
				? document.documentElement.classList.contains("dark")
				: themeContext.resolvedTheme === "dark";
		const next = isDark ? "light" : "dark";
		const systemPrefersDark = typeof window !== "undefined" && window.matchMedia(systemDarkQuery).matches;
		const matchesSystem = (next === "dark" && systemPrefersDark) || (next === "light" && !systemPrefersDark);
		themeContext.setTheme(matchesSystem ? "system" : next, { playSound: false });
	};

	return (
		<button
			type="button"
			onClick={onToggle}
			className={cn(
				"touch-target relative inline-flex size-9 items-center justify-center rounded-md text-ink-2 transition-colors duration-quick hover:bg-hover hover:text-ink",
				className,
			)}
		>
			<span className="inline-flex items-center dark:hidden">
				<Icon name="moon" size={18} />
				<span className="sr-only">
					<Trans>Switch to dark theme</Trans>
				</span>
			</span>
			<span className="hidden items-center dark:inline-flex">
				<Icon name="sun" size={18} />
				<span className="sr-only">
					<Trans>Switch to light theme</Trans>
				</span>
			</span>
		</button>
	);
}

const doodleSizes = {
	globe: [575, 800],
} as const;

type DoodleProps = {
	name: keyof typeof doodleSizes;
	className?: string;
	style?: CSSProperties;
	sizes?: string;
};

/** Decorative watercolour doodle, hidden from assistive tech. */
export function Doodle({ name, className, style, sizes = "(min-width: 900px) 10vw, 30vw" }: DoodleProps) {
	const [width, height] = doodleSizes[name];
	return (
		<img
			src={`/doodles/${name}.webp`}
			srcSet={`/doodles/${name}-tiny.webp ${Math.round(width / 4)}w, /doodles/${name}-small.webp ${Math.round(width / 2)}w, /doodles/${name}.webp ${width}w`}
			sizes={sizes}
			alt=""
			aria-hidden="true"
			width={width}
			height={height}
			loading="lazy"
			decoding="async"
			draggable={false}
			className={cn("doodle", className)}
			style={style}
		/>
	);
}
