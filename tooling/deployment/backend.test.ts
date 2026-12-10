import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";

it("gates backend deployments and recovers failed Docker/database releases", () => {
	execFileSync(
		"python3",
		["-m", "unittest", "discover", "-s", fileURLToPath(new URL(".", import.meta.url)), "-p", "test_backend.py", "-v"],
		{
			stdio: "pipe",
		},
	);
});
