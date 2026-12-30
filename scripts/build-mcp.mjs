// Bundles the connector into one file, which is in the repository so that it
// starts with Node alone. Another place can be given, to compare.
import { build } from "esbuild";

await build({
  entryPoints: ["mcp/main.js"],
  outfile: process.argv[2] ?? "bin/cliquet-mcp.js",
  bundle: true,
  minify: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: {
    js: `#!/usr/bin/env node
// Built from mcp/main.js by "npm run build:mcp". Read that one instead.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);`,
  },
  legalComments: "linked",
});
