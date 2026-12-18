// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { DefaultResumeBadge } from "./document-status";

const mount = (isDefault: boolean | undefined) => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	return render(
		<I18nProvider i18n={i18n}>
			<DefaultResumeBadge document={{ isDefault }} />
		</I18nProvider>,
	);
};

it("badges only the default resume", () => {
	const { unmount } = mount(true);
	expect(screen.getByText("Default")).toBeVisible();
	expect(screen.getByTitle("Your default base resume")).toBeVisible();
	unmount();
	mount(false);
	expect(screen.queryByText("Default")).not.toBeInTheDocument();
});

it("shows nothing when an older server omits the flag", () => {
	mount(undefined);
	expect(screen.queryByText("Default")).not.toBeInTheDocument();
});
