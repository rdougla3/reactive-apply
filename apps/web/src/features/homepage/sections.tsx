import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@reactive-resume/ui/components/icon";
import { getLanguageName, isRTL, supportedLocales } from "@reactive-resume/utils/locale";
import { cn } from "@reactive-resume/utils/style";
import { Doodle, labelClass } from "./ui";
import { LocaleCombobox } from "@/features/locale/combobox";
import { localeMap } from "@/libs/locale";

const crowdinUrl = "https://crowdin.com/project/reactive-resume";

/** The word for "résumé" in sixteen languages, each in its own script and direction, whatever the page's locale. */
const words = [
	{ word: "Résumé", language: "Français", lang: "fr" },
	{ word: "Lebenslauf", language: "Deutsch", lang: "de" },
	{ word: "Currículum", language: "Español", lang: "es" },
	{ word: "履歴書", language: "日本語", lang: "ja" },
	{ word: "Życiorys", language: "Polski", lang: "pl" },
	{ word: "السيرة الذاتية", language: "العربية", lang: "ar", dir: "rtl" },
	{ word: "Currículo", language: "Português", lang: "pt" },
	{ word: "简历", language: "中文", lang: "zh" },
	{ word: "Özgeçmiş", language: "Türkçe", lang: "tr" },
	{ word: "Резюме", language: "Русский", lang: "ru" },
	{ word: "이력서", language: "한국어", lang: "ko" },
	{ word: "קורות חיים", language: "עברית", lang: "he", dir: "rtl" },
	{ word: "Životopis", language: "Čeština", lang: "cs" },
	{ word: "Βιογραφικό", language: "Ελληνικά", lang: "el" },
	{ word: "बायोडाटा", language: "हिन्दी", lang: "hi" },
	{ word: "Curriculum", language: "Italiano", lang: "it" },
];

function prefersReducedMotion() {
	return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Languages directory. The word turns over every 1.9s while the section is in view; it can be paused. */
export function Languages() {
	const { i18n } = useLingui();
	const languageCount = i18n.number(supportedLocales.length);
	const sectionRef = useRef<HTMLElement>(null);
	const [inView, setInView] = useState(false);
	const [index, setIndex] = useState(0);
	const [paused, setPaused] = useState(false);
	const current = words[index % words.length] ?? words[0];
	const previous = words[(index - 1) % words.length];

	useEffect(() => {
		const element = sectionRef.current;
		if (!element || typeof IntersectionObserver === "undefined") {
			setInView(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries[0]) setInView(entries[0].isIntersecting);
			},
			{ rootMargin: "200px 0px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		if (!inView || paused || prefersReducedMotion()) return;
		const timer = window.setInterval(() => setIndex((value) => value + 1), 1900);
		return () => window.clearInterval(timer);
	}, [inView, paused]);

	return (
		<section
			ref={sectionRef}
			id="languages"
			aria-labelledby="languages-title"
			className="relative flex flex-col items-center gap-5 overflow-hidden border-t border-line bg-bg px-5 py-16 text-center sm:px-8 sm:py-20"
		>
			<Doodle name="globe" sizes="10vw" className="start-[6vw] top-12 w-[9vw] -rotate-6 max-[900px]:hidden" />
			<h2 id="languages-title" className={cn(labelClass, "text-ink-3")}>
				{t`Speaks your language`}
			</h2>
			<div
				aria-hidden="true"
				className="h-[1.25em] w-full overflow-hidden font-display text-[clamp(44px,6.5vw,112px)] leading-[1.25] font-normal tracking-[-0.02em] text-ink"
			>
				<div
					key={index}
					className={cn(index > 0 && "motion-safe:animate-language-turn [transform:translateY(-1.25em)]")}
				>
					{previous && (
						<div lang={previous.lang} dir={previous.dir} className="h-[1.25em] whitespace-nowrap">
							{previous.word}
						</div>
					)}
					<div lang={current?.lang} dir={current?.dir} className="h-[1.25em] whitespace-nowrap">
						{current?.word}
					</div>
				</div>
			</div>
			<div className="flex items-center gap-2">
				<span lang={current?.lang} className="font-ui text-xs leading-[1.4] font-medium text-accent-text">
					{current?.language}
				</span>
				<button
					type="button"
					onClick={() => setPaused((value) => !value)}
					aria-label={paused ? t`Play the list of languages` : t`Pause the list of languages`}
					className="touch-target relative grid size-6 place-items-center rounded-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink motion-reduce:hidden"
				>
					<Icon name={paused ? "play" : "pause"} size={16} filled />
				</button>
			</div>
			<p className="mt-1 flex max-w-[30em] flex-col font-display text-[clamp(17px,1.4vw,21px)] leading-normal text-pretty text-ink-2">
				<span>{t`Translated into ${languageCount} languages.`}</span>{" "}
				<a
					href={crowdinUrl}
					className="text-accent-text italic underline underline-offset-[3px] transition-colors hover:text-accent-hover"
				>
					{t`Help translate it into yours.`}
				</a>
			</p>
			<LanguageIndex />
		</section>
	);
}

/**
 * The homepage in `locale`, back at the Languages section, keeping the rest of the address. English is named too, so
 * it overrides a saved choice; the server points its canonical address at the plain one.
 */
function languageHref(locale: string) {
	const url = new URL(typeof window === "undefined" ? "/" : window.location.href, "https://localhost");
	url.searchParams.set("locale", locale);
	return `/?${url.searchParams}#languages`;
}

type LanguageDoorwayProps = { className?: string; nameClassName?: string; story?: boolean };

/** Home uses its Languages section; standalone pages can change language even when a resume replaces the home. */
export function LanguageDoorway({ className, nameClassName, story = true }: LanguageDoorwayProps) {
	const { i18n } = useLingui();
	const name = getLanguageName(i18n.locale, i18n.locale, false);
	const content = (
		<>
			<Icon name="translate" size={16} />
			<span lang={i18n.locale} className={nameClassName}>
				{name}
			</span>
		</>
	);
	if (!story)
		return (
			<LocaleCombobox
				render={(props) => (
					<button
						{...props}
						type="button"
						aria-label={t`Change language`}
						title={t`Change language`}
						className={cn("touch-target relative flex items-center", props.className, className)}
					>
						{content}
					</button>
				)}
			/>
		);
	return (
		<a href="#languages" title={t`Change language`} className={cn("flex items-center", className)}>
			{content}
		</a>
	);
}

/**
 * Every language the app speaks, each in its own name and script, as plain links to the page in that language. They
 * work before the app's script runs, and the server stores the choice (`?locale=`) for sign-up and the app.
 */
function LanguageIndex() {
	const { i18n } = useLingui();

	return (
		<nav aria-labelledby="languages-title" className="max-w-[46em] min-[1280px]:max-w-[64em]">
			<ul className="font-display text-[clamp(17px,1.4vw,21px)] leading-normal text-balance text-ink-2">
				{supportedLocales.map((locale, index) => {
					const name = getLanguageName(locale);
					const dir = isRTL(locale) ? "rtl" : undefined;
					return (
						<li key={locale} className="inline">
							{/* Each name keeps its separator, so a line never starts with one; lines break between names. */}
							<span className="whitespace-nowrap">
								{locale === i18n.locale ? (
									<span lang={locale} dir={dir} aria-current="page" className="text-accent-text italic">
										{name}
									</span>
								) : (
									<a
										href={languageHref(locale)}
										hrefLang={locale}
										lang={locale}
										dir={dir}
										title={i18n._(localeMap[locale])}
										className="touch-target relative inline-block py-1.5 underline-offset-[3px] transition-colors duration-quick hover:text-ink hover:underline focus-visible:text-ink focus-visible:underline"
									>
										{name}
									</a>
								)}
								{index < supportedLocales.length - 1 && (
									<span aria-hidden="true" className="px-1.5 text-ink-3">
										·
									</span>
								)}
							</span>{" "}
						</li>
					);
				})}
			</ul>
		</nav>
	);
}
