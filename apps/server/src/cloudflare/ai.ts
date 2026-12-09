import type { Ai } from "@cloudflare/workers-types";

// The HTTP app also runs in Node. Keep the Worker entry point and its WASM out of that import graph.
let readBinding: () => Ai | undefined = () => undefined;
export const getCloudflareWorkersAi = () => readBinding();
export function configureCloudflareWorkersAi(reader: () => Ai | undefined): void {
	readBinding = reader;
}
