import type { ApplicationSummary } from "../types";
import type { ApplicationStatus } from "@reactive-resume/schema/applications/data";
import type { ReactNode } from "react";
import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { Plural, Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { toast } from "@reactive-resume/ui/components/toast";
import { fitLabel } from "@reactive-resume/utils/string";
import { cn } from "@reactive-resume/utils/style";
import { resolveExportTokens } from "../flow-tokens";
import { computeOutcomes, computeTimeline, countSources } from "../insights";
import { getCategoryLane, getLaneLabel, laneDotColor } from "../lanes";
import { getStageColor } from "../stages";
import { useApplicationLanes } from "../use-application-lanes";
import { List, ListRow } from "@/components/calm/list-row";
import { Columns } from "@/components/calm/page";
import { SectionHeading } from "@/components/calm/section-heading";
import { StageDot } from "@/components/calm/stage-dot";
import { useNow } from "@/features/career/shared";
import { stagger } from "@/libs/motion";
import { orpc } from "@/libs/orpc/client";

// Charts need a few applications to say anything.
const CHARTS_FROM = 3;

/** The page's shape while applications load: the three figures, then the charts. */
export function InsightsSkeleton() {
	return (
		<div className="flex flex-col gap-8 pt-6">
			<Skeleton className="h-[58px] max-w-2xl" />
			<Skeleton className="h-56" />
		</div>
	);
}

type FunnelRow = { status: ApplicationStatus; label: string; color: string | undefined; reached: number };

type ApplicationInsightsProps = {
	/** Every application: the charts never follow the list's filters. */
	applications: ApplicationSummary[];
};

/**
 * How the search is going, in real numbers: three figures, one funnel of the stages applications reached (closed
 * ones included), applications sent per week, where they came from, and whether tailored resumes got more replies.
 * Under three sent applications only the figures show, with a line saying when the charts appear.
 */
export function ApplicationInsights({ applications }: ApplicationInsightsProps) {
	const { data: documents } = useQuery(orpc.documents.list.queryOptions({ input: { trashed: false } }));
	const { lanes } = useApplicationLanes();
	const now = useNow();

	// A resume is tailored for an application when it was made for it (Copy for a job).
	const madeFor = new Map(
		(documents ?? []).flatMap((document) => (document.application ? [[document.id, document.application.id]] : [])),
	);
	const outcomes = computeOutcomes(applications, (application) =>
		Boolean(application.resumeId && madeFor.get(application.resumeId) === application.id),
	);
	const active = applications.filter((application) => application.status !== "closed").length;
	const closed = applications.length - active;

	// Every application was saved first; the rest of the funnel is what each one ever reached.
	const funnel: FunnelRow[] = [{ status: "saved" as const, reached: applications.length }, ...outcomes.funnel].map(
		(row) => {
			const lane = getCategoryLane(lanes, row.status);
			return { ...row, label: getLaneLabel(lane), color: laneDotColor(lane) };
		},
	);
	// Sending history includes applications that later closed, and excludes jobs never sent.
	const timeline = computeTimeline(applications, i18n.locale, 8, now);
	const maxWeek = Math.max(1, ...timeline.map((bucket) => bucket.count));
	const sources = countSources(applications);
	const compared = outcomes.tailored.sent >= CHARTS_FROM && outcomes.base.sent >= CHARTS_FROM;
	const flowRef = useRef<SVGSVGElement>(null);

	return (
		<div>
			<dl className="grid gap-x-12 gap-y-6 pt-6 sm:grid-cols-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px]">
				<Stat value={i18n.number(active)}>
					<Plural value={active} one="active application" other="active applications" />
				</Stat>
				<Stat
					value={
						outcomes.sent > 0 ? (
							<Trans>
								{i18n.number(outcomes.heardBack)} of {i18n.number(outcomes.sent)}
							</Trans>
						) : (
							i18n.number(0)
						)
					}
				>
					<Trans>heard back</Trans>
				</Stat>
				<Stat
					value={
						outcomes.medianDaysToReply === null ? (
							<Trans>No replies yet</Trans>
						) : (
							<Plural value={outcomes.medianDaysToReply} one="# day" other="# days" />
						)
					}
				>
					<Trans>median to first reply</Trans>
				</Stat>
			</dl>

			{outcomes.sent < CHARTS_FROM ? (
				<p className="pt-8 text-[13px]/[18px] text-ink-3">
					<Trans>Charts appear here once you've sent 3 applications.</Trans>
				</p>
			) : (
				<Columns
					aside={
						<>
							<SectionHeading>
								<Trans>Where they come from</Trans>
							</SectionHeading>
							{sources.length === 0 ? (
								<p className="text-[13px]/[18px] text-ink-3">
									<Trans>No source data yet.</Trans>
								</p>
							) : (
								<Meters
									nameWidth="140px"
									rows={sources.map((row) => ({ key: row.source, name: row.source, count: row.count }))}
								/>
							)}

							<List cap className="mt-8">
								<ListRow
									title={<Trans>Tailored vs base resume</Trans>}
									subtitle={compared ? undefined : <Trans>Not enough to compare yet: this needs 3 of each.</Trans>}
									className={cn(compared && "flex-wrap")}
								>
									{compared && (
										<div className="grid w-full gap-y-2 pb-1">
											<dl className="grid grid-cols-2 gap-6">
												<Stat
													value={
														<Trans>
															{i18n.number(outcomes.tailored.replied)} of {i18n.number(outcomes.tailored.sent)}
														</Trans>
													}
												>
													<Trans>tailored applications got a reply</Trans>
												</Stat>
												<Stat
													value={
														<Trans>
															{i18n.number(outcomes.base.replied)} of {i18n.number(outcomes.base.sent)}
														</Trans>
													}
												>
													<Trans>sent with another resume did</Trans>
												</Stat>
											</dl>
											{outcomes.tailored.sent + outcomes.base.sent < 10 && (
												<p className="text-[13px]/[18px] text-ink-3">
													<Trans>Small numbers, but worth noticing.</Trans>
												</p>
											)}
										</div>
									)}
								</ListRow>
							</List>
						</>
					}
				>
					<SectionHeading
						action={
							<Button
								size="sm"
								variant="ghost"
								className="self-center"
								onClick={() => void exportFlow(flowRef.current)}
							>
								<Icon name="download-simple" />
								<Trans>Export as image</Trans>
							</Button>
						}
					>
						<Trans>How far applications get</Trans>
					</SectionHeading>
					<Meters
						nameWidth="120px"
						label={t`Applications that reached each stage`}
						rows={funnel.map((row) => ({
							key: row.status,
							dot: (
								<StageDot status={row.status} color={row.color}>
									{null}
								</StageDot>
							),
							name: row.label,
							count: row.reached,
						}))}
					/>
					<p className="pt-2.5 text-[13px]/[18px] text-ink-3">
						{closed > 0 ? (
							<Plural
								value={closed}
								one="Counts every application that reached each stage, including the # now closed."
								other="Counts every application that reached each stage, including the # now closed."
							/>
						) : (
							<Trans>Counts every application that reached each stage.</Trans>
						)}
					</p>

					<SectionHeading note={<Trans>per week, last 8 weeks</Trans>}>
						<Trans>Applications sent</Trans>
					</SectionHeading>
					<div
						role="img"
						aria-label={t`Applications sent per week for the last 8 weeks: ${timeline
							.map((bucket) => `${bucket.label} ${i18n.number(bucket.count)}`)
							.join(", ")}`}
						className="mt-[22px] flex h-[72px] items-end gap-[47px] border-b border-line px-[23.5px]"
					>
						{timeline.map((bucket, index) =>
							bucket.count ? (
								<i
									key={bucket.label}
									className="relative block flex-1 origin-bottom rounded-t-[3px] bg-ink-3 transition-[scale] delay-(--stagger) duration-emphasized ease-enter motion-reduce:delay-0 starting:scale-y-0"
									style={{ ...stagger(index), height: `${(bucket.count / maxWeek) * 100}%` }}
								>
									<span className="absolute inset-x-0 -top-5 text-center font-mono text-xs/4 font-medium text-ink not-italic">
										{i18n.number(bucket.count)}
									</span>
								</i>
							) : (
								<i key={bucket.label} className="block h-0.5 flex-1 rounded-[1px] bg-line-2" />
							),
						)}
					</div>
					<div aria-hidden="true" className="flex pt-1.5">
						{timeline.map((bucket) => (
							<span
								key={bucket.label}
								className="min-w-0 flex-1 text-center font-mono text-xs/4 font-medium text-ink-3"
							>
								{bucket.label}
							</span>
						))}
					</div>

					<PipelineFlow ref={flowRef} funnel={funnel} active={active} closed={closed} />
				</Columns>
			)}
		</div>
	);
}

/** One figure of the stats row: a serif number over what it counts. */
function Stat({ value, children }: { value: ReactNode; children: ReactNode }) {
	return (
		<div className="flex flex-col-reverse">
			<dt className="text-[13px]/[18px] text-ink-3">
				<span>{children}</span>
			</dt>
			<dd className="font-display text-[34px]/10 text-ink">{value}</dd>
		</div>
	);
}

type MetersProps = {
	rows: { key: string; dot?: ReactNode; name: string; count: number }[];
	nameWidth: string;
	label?: string;
};

/** Flat rows of a name, a bar and a count. The bar is ink, never the stage colour: the name and the count say it. */
function Meters({ rows, nameWidth, label }: MetersProps) {
	const widest = Math.max(1, ...rows.map((row) => row.count));
	return (
		<ul aria-label={label}>
			{rows.map((row, index) => (
				<li
					key={row.key}
					className="grid h-10 items-center gap-4 border-b border-line text-sm last:border-b-0"
					style={{ gridTemplateColumns: `${nameWidth} minmax(0,1fr) 24px` }}
				>
					<span title={row.name} className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap">
						{row.dot}
						{row.name}
					</span>
					<span aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-full bg-sunken">
						<i
							className="block origin-left rounded-full bg-ink-3 transition-[scale] delay-(--stagger) duration-emphasized ease-enter motion-reduce:delay-0 rtl:origin-right starting:scale-x-0"
							style={{ ...stagger(index), width: `${(row.count / widest) * 100}%` }}
						/>
					</span>
					<span className="text-end font-mono text-[13px]/4 font-medium">{i18n.number(row.count)}</span>
				</li>
			))}
		</ul>
	);
}

const FLOW_FONT = "var(--font-ui)";
// RxR mark ~18px wide in the 256-unit icon viewBox (the mark's glyphs span y ≈ 36–220).
const ICON_SCALE = 18 / 256;
const FLOW_LABEL_MAX = 18;

function toBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

// A rasterized SVG (loaded as an <img>) can't reach the page's webfonts, so the exported PNG falls
// back to a system font unless the font is inlined. Find the UI woff2 the app already
// loaded (basic-latin subset covers the chart's English labels), base64 it, and return an
// @font-face the export SVG can embed. Returns null on any failure so export still proceeds.
async function uiFontFace(): Promise<string | null> {
	const uiFamily = getComputedStyle(document.documentElement)
		.getPropertyValue("--font-ui")
		.split(",")[0]
		?.trim()
		.replace(/["']/g, "");
	if (!uiFamily) return null;
	for (const sheet of Array.from(document.styleSheets)) {
		let rules: CSSRuleList | undefined;
		try {
			rules = sheet.cssRules;
		} catch {
			continue; // cross-origin stylesheet — not readable
		}
		for (const rule of Array.from(rules ?? [])) {
			if (!(rule instanceof CSSFontFaceRule)) continue;
			const family = rule.style.getPropertyValue("font-family").replace(/["']/g, "");
			if (family !== uiFamily) continue;
			if ((rule.style.getPropertyValue("font-style") || "normal") !== "normal") continue;
			// Keep only the basic-latin subset (covers the chart's English labels). CSSOM normalizes
			// its range to "U+0-FF" — i.e. "U+" then all-zero start — so match that, not "U+0000".
			const range = rule.style.getPropertyValue("unicode-range");
			if (range && !/U\+0{1,4}-/i.test(range)) continue;
			const url = rule.style.getPropertyValue("src").match(/url\(["']?([^"')]+\.woff2)["']?\)/)?.[1];
			if (!url) continue;
			try {
				const res = await fetch(url);
				if (!res.ok) return null;
				const buffer = await res.arrayBuffer();
				return `@font-face{font-family:"${family}";font-style:normal;font-weight:${rule.style.getPropertyValue("font-weight")};src:url(data:font/woff2;base64,${toBase64(buffer)}) format("woff2");}`;
			} catch {
				return null;
			}
		}
	}
	return null;
}

const FLOW_W = 800;
const FLOW_H = 340;

/** Saves the hidden pipeline picture as a PNG, with the "Tracked using Reactive Apply" mark. */
async function exportFlow(svg: SVGSVGElement | null) {
	if (!svg) return;
	// Reveal the export-only watermark on a clone so the page's own copy stays as it is.
	const clone = svg.cloneNode(true) as SVGSVGElement;
	clone.style.fontFamily = getComputedStyle(svg).fontFamily;
	for (const el of clone.querySelectorAll<SVGElement>("[data-export-only]")) el.style.display = "";
	// The clone is rasterized outside the document, so its tokens need concrete values.
	resolveExportTokens(clone);
	// Inline the UI font so the rasterized PNG uses the same type as the app.
	const fontFace = await uiFontFace();
	if (fontFace) {
		const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");
		styleEl.textContent = fontFace;
		clone.prepend(styleEl);
	}
	const xml = new XMLSerializer().serializeToString(clone);
	const svg64 = `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(xml)))}`;
	const image = new Image();
	image.onload = () => {
		const scale = 3; // high-resolution output
		const canvas = document.createElement("canvas");
		canvas.width = FLOW_W * scale;
		canvas.height = FLOW_H * scale;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
		const link = document.createElement("a");
		link.download = "pipeline-flow.png";
		link.href = canvas.toDataURL("image/png");
		link.click();
		toast.add({ type: "success", description: t`Exported pipeline-flow.png` });
	};
	image.src = svg64;
}

type PipelineFlowProps = { ref: React.Ref<SVGSVGElement>; funnel: FunnelRow[]; active: number; closed: number };

// The picture "Export as image" saves: the same funnel as the page, drawn as a flow on the theme surface. It is never
// shown on the page (the rows above say the same), so it stays out of the layout and of assistive technology.
function PipelineFlow({ ref, funnel, active, closed }: PipelineFlowProps) {
	const W = FLOW_W;
	const H = FLOW_H;
	const padX = 40;
	const midY = 190;
	const maxBarH = 150;
	const barW = 34;
	const slotW = (W - padX * 2) / funnel.length;
	const maxReached = Math.max(1, ...funnel.map((row) => row.reached));

	const bars = funnel.map((row, i) => {
		const h = Math.max((row.reached / maxReached) * maxBarH, 4);
		const x = padX + slotW * i + slotW / 2 - barW / 2;
		return { ...row, color: row.color ?? getStageColor(row.status), x, yTop: midY - h / 2, h, cx: x + barW / 2 };
	});

	return (
		<svg
			ref={ref}
			viewBox={`0 0 ${W} ${H}`}
			width={W}
			height={H}
			aria-hidden="true"
			className="hidden"
			style={{ fontFamily: FLOW_FONT }}
		>
			<rect x={0} y={0} width={W} height={H} rx={6} fill="var(--surface)" />

			<text x={padX} y={40} fontSize={17} fontWeight={700} fill="var(--ink)">
				{t`Job search pipeline`}
			</text>
			<text x={padX} y={60} fontSize={12} fill="var(--ink-3)">
				{plural(active, { one: "# active application", other: "# active applications" })}
			</text>
			{closed > 0 && (
				<g>
					<circle cx={W - padX - 96} cy={54} r={4} fill={getStageColor("closed")} />
					<text x={W - padX - 86} y={58} fontSize={12} fill="var(--ink-2)">
						{t`${i18n.number(closed)} closed`}
					</text>
				</g>
			)}

			{/* connecting bands — drawn center-to-center so they pass *behind* the bars (rendered next, on top),
			    leaving a single continuous flow with no seam at each stage. */}
			{bars.slice(0, -1).map((bar, i) => {
				const next = bars[i + 1];
				if (!next) return null;
				const x1 = bar.cx;
				const x2 = next.cx;
				const cxa = (x1 + x2) / 2;
				return (
					<path
						key={`band-${bar.status}`}
						d={`M${x1},${bar.yTop} C${cxa},${bar.yTop} ${cxa},${next.yTop} ${x2},${next.yTop} L${x2},${next.yTop + next.h} C${cxa},${next.yTop + next.h} ${cxa},${bar.yTop + bar.h} ${x1},${bar.yTop + bar.h} Z`}
						fill="var(--sunken)"
					/>
				);
			})}

			{bars.map((bar) => (
				<g key={`bar-${bar.status}`}>
					<rect x={bar.x} y={bar.yTop} width={barW} height={bar.h} rx={6} fill={bar.color} />
					<text x={bar.cx} y={bar.yTop - 10} textAnchor="middle" fontSize={15} fontWeight={700} fill="var(--ink)">
						{i18n.number(bar.reached)}
					</text>
					<text x={bar.cx} y={H - 34} textAnchor="middle" fontSize={12} fontWeight={500} fill="var(--ink-2)">
						{fitLabel(bar.label, FLOW_LABEL_MAX)}
					</text>
				</g>
			))}

			{/* Export-only watermark uses the owner-supplied artwork without recoloring. */}
			<text
				data-export-only
				style={{ display: "none" }}
				x={W - 34}
				y={H - 12}
				textAnchor="end"
				fontSize={11}
				fill="var(--ink-2)"
			>{t`Tracked using Reactive Apply`}</text>
			<svg
				data-export-only
				style={{ display: "none" }}
				x={W - 8 - 256 * ICON_SCALE}
				y={H - 8 - 256 * ICON_SCALE}
				width={256 * ICON_SCALE}
				height={256 * ICON_SCALE}
				viewBox="0 0 184.14362 184.14362"
			>
				<g transform="translate(-15.410666,-53.866707)">
					<path
						fill="#ffffff"
						d="m 68.30902,211.85656 c -6.292583,-0.73174 -12.828558,-4.04954 -17.517457,-8.89222 -5.103631,-5.27102 -8.58754,-12.66367 -9.24704,-19.62169 -0.107011,-1.12902 -0.141267,-13.29127 -0.108869,-38.65232 l 0.04727,-37.00493 0.334956,-1.46845 c 0.803083,-3.52073 2.433346,-7.474941 4.221342,-10.238898 5.091326,-7.870386 13.083324,-12.932158 21.941946,-13.897041 0.915391,-0.09971 14.698631,-0.165735 40.088682,-0.192049 l 38.69366,-0.0401 1.68872,0.318948 c 12.29802,2.322725 21.90236,11.64769 24.46715,23.75545 0.35653,1.68308 0.37873,2.07507 0.49469,8.73727 0.0668,3.83633 0.14407,21.14935 0.17175,38.47339 0.0476,29.79993 0.0361,31.57347 -0.21316,32.89328 -2.23191,11.81728 -10.62808,21.3854 -21.68984,24.71734 -3.324,1.00123 -3.50053,1.01574 -13.80343,1.13458 -12.84216,0.14813 -68.25708,0.13016 -69.570374,-0.0226 z m 72.36042,-8.93496 c 2.20977,-0.0784 3.87336,-0.21089 4.62562,-0.36849 2.84942,-0.59693 5.84395,-1.88049 8.44296,-3.61895 1.62661,-1.08802 4.21712,-3.53874 5.40246,-5.11094 2.89153,-3.83521 4.60891,-8.28926 5.01599,-13.00902 0.17477,-2.02634 0.18199,-33.72017 0.0127,-55.94794 -0.10599,-13.91927 -0.11582,-14.27744 -0.43119,-15.71241 -0.94825,-4.31456 -2.80734,-7.96148 -5.64972,-11.082893 -2.76869,-3.040488 -6.13551,-5.220468 -10.07661,-6.524505 -3.38534,-1.120148 -0.0995,-1.029324 -39.13419,-1.081698 -23.16587,-0.03108 -35.691746,0.0046 -37.15178,0.105804 -4.424402,0.306715 -7.725568,1.417547 -11.302768,3.803347 -1.683927,1.123088 -4.039564,3.378844 -5.243712,5.021376 -2.364734,3.225639 -3.925286,7.024499 -4.38593,10.676689 -0.116287,0.92198 -0.13437,9.65705 -0.06407,30.94724 0.106122,32.13711 0.21634,40.2546 0.572232,42.14451 0.895705,4.7565 3.193481,9.24966 6.500215,12.71078 3.815883,3.99404 8.808747,6.46876 14.195978,7.03626 1.447074,0.15244 64.398695,0.16237 68.671775,0.0108 z M 62.547908,148.50999 v -25.77298 h 12.985156 c 8.388208,0 13.391804,0.0555 14.13383,0.15674 7.410331,1.01119 12.180656,5.14251 13.722786,11.88455 0.37233,1.62777 0.51521,4.94088 0.28814,6.68144 -0.36874,2.8265 -1.47822,5.83196 -2.96143,8.02217 -0.904749,1.33601 -2.810887,3.18067 -4.13771,4.00426 -1.10858,0.68812 -3.23793,1.69818 -3.587589,1.70179 -0.0957,9.8e-4 -0.341708,0.0656 -0.54669,0.14349 -0.365593,0.139 -0.245371,0.31147 6.310857,9.05355 3.675952,4.90152 6.817472,9.09993 6.981162,9.3298 l 0.2976,0.41795 h -8.063562 -8.063565 l -2.445194,-4.00152 c -1.344857,-2.20084 -3.85206,-6.24826 -5.571562,-8.99426 l -3.126367,-4.99273 -2.23301,-0.0405 -2.23301,-0.0405 -0.03783,9.0715 -0.03783,9.0715 -5.837088,0.0384 -5.837088,0.0384 z m 24.185194,-2.72143 c 1.986225,-0.32235 3.466443,-1.42836 4.272116,-3.19208 0.489254,-1.07105 0.825842,-2.95989 0.684554,-3.84155 -0.45753,-2.85506 -1.573073,-4.52374 -3.561228,-5.32706 -0.824855,-0.33328 -0.935667,-0.33894 -7.481991,-0.38196 l -6.644736,-0.0437 v 6.37024 c 0,3.50363 0.04405,6.41429 0.0979,6.46814 0.1575,0.1575 11.633551,0.11021 12.633388,-0.0521 z m 22.988758,28.38189 -0.47725,-0.0563 v -25.77113 -25.77113 l 11.12351,0.0579 c 11.87146,0.0618 12.17408,0.0786 15.18272,0.84683 9.64246,2.46193 16.56766,10.03655 18.32755,20.04625 0.79536,4.52371 0.27267,9.95861 -1.3723,14.26918 -3.4688,9.0898 -11.367,15.1712 -21.01446,16.18055 -1.37817,0.14419 -20.73359,0.32012 -21.76977,0.19788 z m 20.96212,-11.05704 c 6.4902,-1.02398 10.86619,-6.91258 10.90805,-14.67853 0.0173,-3.20866 -0.48524,-5.48562 -1.75665,-7.95923 -1.80705,-3.51571 -4.51021,-5.72981 -8.25661,-6.76281 -0.99864,-0.27536 -1.61181,-0.31375 -5.87313,-0.36771 l -4.75807,-0.0603 0.0943,9.227 c 0.0519,5.07486 0.095,11.82066 0.0957,14.99068 l 0.001,5.76366 4.29521,-10e-4 c 2.36237,-6.1e-4 4.72474,-0.0689 5.24971,-0.1517 z"
					/>
					<path
						fill="#000000"
						d="M 15.410666,145.93851 V 53.866707 h 92.071804 92.07181 v 92.071803 92.07181 H 107.48247 15.410666 Z m 122.468724,65.94061 c 10.3029,-0.11884 10.47943,-0.13335 13.80343,-1.13458 11.06176,-3.33194 19.45793,-12.90006 21.68984,-24.71734 0.24928,-1.31981 0.26077,-3.09335 0.21316,-32.89328 -0.0277,-17.32404 -0.10497,-34.63706 -0.17175,-38.47339 -0.11596,-6.6622 -0.13816,-7.05419 -0.49469,-8.73727 -1.02582,-4.84265 -3.26627,-9.444662 -6.43413,-13.216054 -4.68072,-5.572479 -10.8617,-9.184952 -18.03302,-10.539398 l -1.68872,-0.318948 -38.69366,0.0401 c -25.390047,0.02631 -39.173287,0.09234 -40.088678,0.192049 -8.858622,0.964883 -16.85062,6.026655 -21.941946,13.897041 -1.787996,2.763957 -3.418259,6.71817 -4.221342,10.2389 l -0.334956,1.46845 -0.04727,37.00493 c -0.0324,25.36105 0.0019,37.5233 0.108869,38.65232 0.6595,6.95802 4.143409,14.35067 9.24704,19.62169 4.688899,4.84268 11.224874,8.16048 17.517457,8.89222 1.313294,0.15272 56.728206,0.17069 69.570366,0.0226 z M 71.997669,202.91076 C 61.7299,201.82913 53.30213,193.78787 51.301476,183.16372 c -0.355892,-1.88991 -0.46611,-10.0074 -0.572232,-42.14451 -0.0703,-21.29019 -0.05222,-30.02526 0.06407,-30.94724 1.026612,-8.13944 6.863129,-15.45902 14.544653,-18.240444 1.826031,-0.661193 4.0398,-1.0982 6.387757,-1.260968 1.460034,-0.101215 13.98591,-0.136887 37.151776,-0.105804 39.03472,0.05237 35.74885,-0.03845 39.13419,1.081698 3.9411,1.304037 7.30792,3.484017 10.07661,6.524505 2.84238,3.121413 4.70147,6.768333 5.64972,11.082893 0.31537,1.43497 0.3252,1.79314 0.43119,15.71241 0.16925,22.22777 0.16203,53.9216 -0.0127,55.94794 -0.40708,4.71976 -2.12446,9.17381 -5.01599,13.00902 -1.18534,1.5722 -3.77585,4.02292 -5.40246,5.11094 -2.59901,1.73846 -5.59354,3.02202 -8.44296,3.61895 -0.75226,0.1576 -2.41585,0.29012 -4.62562,0.36849 -4.27308,0.15153 -67.224693,0.1416 -68.671767,-0.0108 z m 2.262248,-37.77608 0.03783,-9.0715 2.23301,0.0405 2.23301,0.0405 3.126367,4.99273 c 1.719502,2.746 4.226705,6.79342 5.571562,8.99426 l 2.445194,4.00152 h 8.063565 8.063565 l -0.2976,-0.41795 c -0.16369,-0.22987 -3.30521,-4.42828 -6.981165,-9.3298 -6.556228,-8.74208 -6.67645,-8.91455 -6.310857,-9.05355 0.204982,-0.0779 0.450992,-0.14251 0.54669,-0.14349 0.349659,-0.004 2.479009,-1.01367 3.587589,-1.70179 1.326823,-0.82359 3.232961,-2.66825 4.137713,-4.00426 1.48321,-2.19021 2.59269,-5.19567 2.96143,-8.02217 0.22707,-1.74056 0.0842,-5.05367 -0.28814,-6.68144 -1.3589,-5.94099 -5.226171,-9.87649 -11.179087,-11.37633 -2.551791,-0.64292 -3.104639,-0.66496 -16.677532,-0.66496 H 62.547905 v 25.77298 25.77298 l 5.837088,-0.0384 5.837088,-0.0384 z m -0.160203,-19.29406 c -0.05384,-0.0539 -0.0979,-2.96451 -0.0979,-6.46814 v -6.37024 l 6.644736,0.0437 c 6.546324,0.043 6.657136,0.0487 7.481991,0.38196 1.988155,0.80332 3.103698,2.472 3.561228,5.32706 0.141288,0.88166 -0.1953,2.7705 -0.684554,3.84155 -0.805673,1.76372 -2.285891,2.86973 -4.272116,3.19208 -0.999837,0.16227 -12.475888,0.20956 -12.633388,0.0521 z m 57.391916,28.13195 c 9.64746,-1.00935 17.54566,-7.09075 21.01446,-16.18055 1.64497,-4.31057 2.16766,-9.74547 1.3723,-14.26918 -1.75989,-10.0097 -8.68509,-17.58432 -18.32755,-20.04625 -3.00864,-0.76818 -3.31126,-0.78506 -15.18272,-0.84683 l -11.12351,-0.0579 v 25.77113 25.77113 l 0.47725,0.0563 c 1.03618,0.12224 20.3916,-0.0537 21.76977,-0.19788 z m -10.35399,-16.47001 c -7.8e-4,-3.17002 -0.0439,-9.91582 -0.0957,-14.99068 l -0.0943,-9.227 4.75807,0.0603 c 4.26132,0.054 4.87449,0.0923 5.87313,0.36771 3.7464,1.033 6.44956,3.2471 8.25661,6.76281 1.27141,2.47361 1.77395,4.75057 1.75665,7.95923 -0.0419,7.76595 -4.41785,13.65455 -10.90805,14.67853 -0.52497,0.0828 -2.88734,0.15109 -5.24971,0.1517 l -4.29521,0.001 z"
					/>
				</g>
			</svg>
		</svg>
	);
}
