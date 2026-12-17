// Bundles our TypeScript into dist/*.js (npm packages stay external and load from node_modules at run time).
import { build } from "esbuild";
import { existsSync } from "node:fs";

const entryPoints = { server: "src/main.ts", ops: "src/ops.ts" };
if (existsSync("../../scripts/e2e.ts")) entryPoints.e2e = "../../scripts/e2e.ts";
if (existsSync("../../scripts/e2e-external.ts")) entryPoints["e2e-external"] = "../../scripts/e2e-external.ts";
if (existsSync("../../scripts/e2e-pass.ts")) entryPoints["e2e-pass"] = "../../scripts/e2e-pass.ts";

await build({
  entryPoints,
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  sourcemap: true,
  logLevel: "info",
});
