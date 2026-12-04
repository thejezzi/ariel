import fs from "node:fs/promises";
import path from "node:path";

export const CONFIG_FILE = "ariel.config.json";
export const DEFAULT_LOGO_PATH = "/assets/ariel-logo.svg";

export interface ResolvedLogo {
	url: string;
	filePath: string;
}

// Reads <docsDir>/ariel.config.json and resolves a custom `logo` path inside
// docsDir. Returns null when no valid custom logo is configured so callers
// fall back to the bundled Ariel logo.
export async function resolveCustomLogo(docsDir: string): Promise<ResolvedLogo | null> {
	let raw: string;
	try {
		raw = await fs.readFile(path.join(docsDir, CONFIG_FILE), "utf8");
	} catch {
		return null;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}

	const logo =
		typeof (parsed as { logo?: unknown })?.logo === "string"
			? (parsed as { logo: string }).logo.trim()
			: "";
	if (!logo || path.isAbsolute(logo)) return null;

	const root = path.resolve(docsDir);
	const absolute = path.resolve(root, logo);
	if (!absolute.startsWith(root + path.sep)) return null;

	try {
		const [realRoot, realFile] = await Promise.all([
			fs.realpath(root),
			fs.realpath(absolute),
		]);
		if (!realFile.startsWith(realRoot + path.sep)) return null;
		const stat = await fs.stat(realFile);
		if (!stat.isFile()) return null;
	} catch {
		return null;
	}

	const relative = path
		.relative(root, absolute)
		.split(path.sep)
		.map(encodeURIComponent)
		.join("/");
	return { url: `/docs-assets/${relative}`, filePath: absolute };
}
