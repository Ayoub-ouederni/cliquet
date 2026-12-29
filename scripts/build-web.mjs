// Bundles the page into web/dist, which is in the repository so that `npm
// start` needs no installation. Another folder can be given, to compare.
import { build } from "esbuild";
import { copyFile, mkdir, rm } from "node:fs/promises";

const out = process.argv[2] ?? "web/dist";
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: { app: "web/src/main.js", style: "web/styles/index.css" },
  outdir: out,
  entryNames: "[name]",
  assetNames: "fonts/[name]",
  bundle: true,
  minify: true,
  format: "esm",
  target: ["chrome120", "safari17", "firefox121"],
  loader: { ".woff2": "file", ".svg": "dataurl" },
  legalComments: "linked",
});
for (const file of ["index.html", "icon.svg"]) await copyFile(`web/${file}`, `${out}/${file}`);
// The fonts are under the SIL Open Font License, which travels with them.
for (const font of ["courier-prime", "zilla-slab"]) {
  await copyFile(`node_modules/@fontsource/${font}/LICENSE`, `${out}/fonts/${font}-license.txt`);
}
