import path from "node:path";
import { fileURLToPath } from "node:url";

// Source runs must use the compiled CSS too, otherwise tests exercise a
// different layout from the built CLI.
export function getClientDir(): string {
	const here = path.dirname(fileURLToPath(import.meta.url));
	return path.join(
		here,
		path.basename(here) === "src" ? "../dist/client" : "client",
	);
}
