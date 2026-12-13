import { build } from "esbuild";
import { chmod } from "node:fs/promises";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  mainFields: ["module", "main"],
  format: "esm",
  target: "node22",
  sourcemap: true,
  legalComments: "none",
  external: ["node:*"],
  banner: {
    js: "#!/usr/bin/env node",
  },
});

await chmod("dist/index.js", 0o755);
console.log("bundled dist/index.js");
