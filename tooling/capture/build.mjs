import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zipSync } from "fflate";
import { FORM_FILL_SCRIPT } from "@reactive-resume/utils/form-fill";
const here = fileURLToPath(new URL(".", import.meta.url));
const uiRequire = createRequire(new URL("../../packages/ui/package.json", import.meta.url));
const outdir = fileURLToPath(new URL("../../apps/web/public/capture-helper/", import.meta.url));
await mkdir(outdir, { recursive: true });
await build({
	entryPoints: [here + "popup.mjs"],
	bundle: true,
	format: "esm",
	outfile: outdir + "popup.js",
	target: "chrome120",
});
await build({
	entryPoints: [here + "content.ts"],
	bundle: true,
	format: "iife",
	globalName: "RRPosting",
	outfile: outdir + "content.js",
	target: "chrome120",
});
await writeFile(
	outdir + "content.js",
	(await readFile(outdir + "content.js", "utf8")) + "\nRRPosting.captureDocument(document, location.href);\n",
);
await writeFile(outdir + "form-fill.js", FORM_FILL_SCRIPT);
for (const file of ["manifest.json", "popup.html", "popup.css"]) await copyFile(here + file, outdir + file);

await copyFile(new URL("../../apps/web/public/icon/light.svg", import.meta.url), outdir + "brand.svg");
for (const [source, name] of [
	["@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2", "figtree.woff2"],
	["@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2", "instrument-serif.woff2"],
])
	await copyFile(uiRequire.resolve(source), outdir + name);

const files = [
	"manifest.json",
	"popup.html",
	"popup.css",
	"popup.js",
	"content.js",
	"form-fill.js",
	"brand.svg",
	"figtree.woff2",
	"instrument-serif.woff2",
];
await writeFile(
	outdir + "../capture-helper.zip",
	zipSync(
		Object.fromEntries(
			await Promise.all(files.map(async (name) => [name, new Uint8Array(await readFile(outdir + name))])),
		),
		// ZIP timestamps must stay stable so rebuilding the helper preserves the web bundle cache key.
		{ mtime: new Date(1980, 0, 1) },
	),
);
