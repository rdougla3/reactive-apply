import { plural, t } from "@lingui/core/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { AccountAvatar, CollectionState } from "../documents/shared";
import { DiscoveryFeed } from "./feed";
import { useSession } from "@/auth/session";
import { useCareerPreferences, useCareerSchedules, useDataBackend, usePlatformActions, useToday } from "@/data";
import {
	Badge,
	Button,
	Card,
	Icon,
	IconButton,
	ListRow,
	Monogram,
	SectionHeading,
	TabScreen,
	Text,
	TextField,
} from "@/ui";

const monogram = (company: string) => {
	const words = company.split(/\s+/).filter(Boolean);
	return (words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : company.slice(0, 2)).toUpperCase();
};

export function DiscoverScreen() {
	const { job } = useLocalSearchParams<{ job?: string }>();
	const router = useRouter();
	const session = useSession();
	const { backend } = useDataBackend();
	const fake = backend.kind === "fake";
	const preferences = useCareerPreferences();
	const schedules = useCareerSchedules();
	const today = useToday();
	const actions = usePlatformActions();
	const [fakeSearch, setFakeSearch] = useState("");

	const profile = preferences.data;
	const roles = profile?.targetRoles ?? [];
	const locations = profile?.locations ?? [];
	const maxOfficeDays = profile?.maxOfficeDays ?? null;
	const minBase = profile?.minBase ?? { amount: null, currency: "USD", period: "year" as const };
	const discoverySchedule = schedules.data?.find((item) => item.kind === "discovery");

	const hasAnyCriteria = roles.length > 0 || locations.length > 0 || maxOfficeDays !== null || minBase.amount !== null;

	const workplaceLabel =
		maxOfficeDays === 0
			? t`Remote only`
			: maxOfficeDays !== null
				? plural(maxOfficeDays, { one: "Up to # day in office", other: "Up to # days in office" })
				: null;

	const salaryLabel = minBase.amount !== null ? `${minBase.currency} ${minBase.amount.toLocaleString()}+` : null;

	const fakeRoles = (today.opportunities.data ?? []).filter((item) => {
		const term = fakeSearch.trim().toLowerCase();
		if (!term) return true;
		return (
			item.role.toLowerCase().includes(term) ||
			item.company.toLowerCase().includes(term) ||
			item.location.toLowerCase().includes(term)
		);
	});

	return (
		<TabScreen
			title={t`Discover`}
			subtitle={t`Curated roles matched to your preferences`}
			avatar={<AccountAvatar />}
			actions={
				<IconButton
					icon="target"
					label={t`Role preferences`}
					onPress={() => router.push("/career/knowledge/preferences")}
				/>
			}
		>
			<Card style={{ marginHorizontal: 24, marginTop: 16 }} gap={10}>
				<View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
					<Icon name="target" size={18} color="accentText" />
					<Text variant="label">{t`What you're looking for`}</Text>
				</View>

				{hasAnyCriteria ? (
					<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
						{roles.map((role) => (
							<Badge key={`role:${role}`} label={role} tone="accent" />
						))}
						{workplaceLabel ? <Badge label={workplaceLabel} tone="outline" /> : null}
						{locations.map((place) => (
							<Badge key={`loc:${place}`} label={place} tone="outline" />
						))}
						{salaryLabel ? <Badge label={salaryLabel} tone="outline" /> : null}
					</View>
				) : (
					<Text variant="small" color="ink2">
						{t`Add target roles, locations, workplace limits, and minimum pay in Career preferences so Discover ranks the best roles first.`}
					</Text>
				)}

				<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 }}>
					<Button
						label={hasAnyCriteria ? t`Edit preferences` : t`Set preferences`}
						size="sm"
						tone={hasAnyCriteria ? "secondary" : "primary"}
						onPress={() => router.push("/career/knowledge/preferences")}
					/>
					<Button
						label={t`Discovery filters`}
						size="sm"
						tone="ghost"
						onPress={() => router.push("/settings/applicant")}
					/>
					<Button
						label={discoverySchedule?.enabled ? t`Schedule active` : t`Schedules`}
						size="sm"
						tone="ghost"
						onPress={() => router.push(discoverySchedule ? `/career/schedules/${discoverySchedule.id}` : "/career")}
					/>
				</View>
			</Card>

			{fake ? (
				<>
					<SectionHeading title={t`Matched jobs`} count={fakeRoles.length ? String(fakeRoles.length) : undefined} />
					<View style={{ paddingHorizontal: 24, paddingBottom: 12 }}>
						<TextField label={t`Search jobs`} value={fakeSearch} onChangeText={setFakeSearch} />
					</View>
					{fakeRoles.length === 0 ? (
						<CollectionState message={t`No matching roles for this filter.`} />
					) : (
						fakeRoles.map((role, index) => (
							<ListRow
								key={role.id}
								wrapTitle
								wrapSecondary
								title={role.role}
								secondary={[role.company, role.location, role.snippet].filter(Boolean).join(" · ")}
								leading={<Monogram letters={monogram(role.company)} />}
								trailing="caret"
								last={index === fakeRoles.length - 1}
								onPress={() => router.push(`/applications/new?opportunityId=${role.id}`)}
								onLongPress={() => {
									void actions.write("stories-and-facts", "career.dismissOpportunity", { id: role.id });
								}}
							/>
						))
					)}
				</>
			) : session.status === "signed-in" ? (
				<DiscoveryFeed focusedJobId={job} defaultExpanded />
			) : (
				<CollectionState
					message={t`Sign in to sync matched roles from tracked boards and scheduled web discovery.`}
					action={t`Sign in`}
					onPress={() => router.push("/sign-in")}
				/>
			)}
		</TabScreen>
	);
}
