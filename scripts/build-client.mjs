import { chmod, copyFile, mkdir } from "node:fs/promises";

await Promise.all([
  mkdir("dist/client", { recursive: true }),
  mkdir("internal/client", { recursive: true }),
]);
const sharedAssets = [
  ["src/client/index.html", "index.html"],
  ["src/client/app.js", "app.js"],
  ["assets/ariel-logo.svg", "ariel-logo.svg"],
];
for (const [source, name] of sharedAssets) {
  await Promise.all([
    copyFile(source, `dist/client/${name}`),
    copyFile(source, `internal/client/${name}`),
  ]);
}
await copyFile("dist/client/styles.css", "internal/client/styles.css");
await copyFile("scripts/go-bridge.mjs", "dist/go-bridge.mjs");
await chmod("dist/cli.js", 0o755);
