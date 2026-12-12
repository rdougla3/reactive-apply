import { Redirect, useLocalSearchParams } from "expo-router";

export default function DiscoverRedirect() {
	const { job } = useLocalSearchParams<{ job?: string }>();
	return <Redirect href={job ? { pathname: "/roles", params: { job } } : "/roles"} />;
}
