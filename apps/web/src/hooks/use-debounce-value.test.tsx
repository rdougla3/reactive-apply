// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useDebounceValue } from "./use-debounce-value";

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

function Probe({ value, delay = 300 }: { value: string; delay?: number }) {
	const [debounced, controls] = useDebounceValue(value, delay);
	return (
		<div>
			<span data-testid="debounced">{debounced}</span>
			<button type="button" onClick={() => controls.flush()}>
				Flush
			</button>
		</div>
	);
}

describe("useDebounceValue", () => {
	it("debounces updates, supports immediate flush, and clears pending timers on unmount", () => {
		vi.useFakeTimers();
		const { rerender, unmount } = render(<Probe value="initial" delay={300} />);
		expect(screen.getByTestId("debounced").textContent).toBe("initial");

		rerender(<Probe value="typed" delay={300} />);
		expect(screen.getByTestId("debounced").textContent).toBe("initial");

		act(() => {
			screen.getByRole("button", { name: "Flush" }).click();
		});
		expect(screen.getByTestId("debounced").textContent).toBe("typed");

		rerender(<Probe value="unmounted-change" delay={300} />);
		expect(vi.getTimerCount()).toBe(1);

		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});
