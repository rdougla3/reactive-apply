import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type DebouncedControls = {
	cancel: () => void;
	flush: () => void;
};

/**
 * Debounces `value` by `delayMs` and cancels any pending timeout on unmount so late timer callbacks
 * never dispatch React state updates after teardown.
 */
export function useDebounceValue<T>(value: T, delayMs: number): [T, DebouncedControls] {
	const [debounced, setDebounced] = useState<T>(value);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const cancel = useCallback(() => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);

	const flush = useCallback(() => {
		cancel();
		setDebounced((current) => (Object.is(current, value) ? current : value));
	}, [cancel, value]);

	useEffect(() => {
		if (Object.is(debounced, value)) {
			cancel();
			return;
		}
		if (timerRef.current !== null) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			setDebounced(value);
		}, delayMs);
		return cancel;
	}, [value, debounced, delayMs, cancel]);

	const controls = useMemo<DebouncedControls>(() => ({ cancel, flush }), [cancel, flush]);

	return [debounced, controls];
}
