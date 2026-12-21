// Bundles the 3D viewer (three.js + src/viewer3d) into one script that the
// figure page inlines, so a figure is a single self-contained HTML file.
// Runs before `next dev` and `next build`; pass --watch to rebuild on change.
import * as esbuild from "esbuild";

const opts = {
  entryPoints: ["src/viewer3d/main.ts"],
  bundle: true,
  format: "iife",
  minify: !process.argv.includes("--dev"),
  sourcemap: process.argv.includes("--dev") ? "inline" : false,
  target: ["es2020", "safari15"],
  legalComments: "none",
  outfile: "src/lib/anatomy/viewer3d.gen.js",
  logLevel: "info",
};
if (process.argv.includes("--watch")) {
  const ctx = await esbuild.context(opts);
  await ctx.watch();
} else {
  await esbuild.build(opts);
}
