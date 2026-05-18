import { defineConfig } from "tsup";

export default defineConfig({
  // List one entry per stdio binary your package exposes. Each becomes
  // a self-contained dist/<name>.js file you can `node dist/<name>.js` to run.
  entry: ["src/server-hello.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  splitting: false,
  sourcemap: true,
  banner: { js: "#!/usr/bin/env node" },
});
