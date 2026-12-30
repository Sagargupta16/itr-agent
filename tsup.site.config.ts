import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const pkg = JSON.parse(
  readFileSync(new URL("package.json", import.meta.url), "utf8"),
) as { version: string };

// The website (site/). It bundles the same engine modules the server runs with
// the FY 2025-26 rule pack, so the page computes tax in the visitor's browser.
// site/public/ is copied beside it; the Pages workflow uploads dist-site/.
export default defineConfig({
  entry: { app: "site/app.ts", style: "site/style.css" },
  outDir: "dist-site",
  publicDir: "site/public",
  format: ["iife"],
  platform: "browser",
  target: "es2022",
  minify: true,
  clean: true,
  dts: false,
  outExtension: () => ({ js: ".js" }),
  loader: { ".woff2": "file" },
  define: { __VERSION__: JSON.stringify(pkg.version) },
});
