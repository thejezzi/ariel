import path from "node:path";

const NON_DOC_SCHEME_RE = /^[a-z][a-z\d+.-]*:/i;

export const IGNORED_DIR_NAMES = [
	"node_modules",
	".git",
	".a5c",
	".ariel",
	"dist",
	"coverage",
];

export function toPosixPath(value: string): string {
	return value.split(path.sep).join("/");
}

export function stripExtension(name: string): string {
	return name.replace(/\.(md|mdx)$/i, "");
}

export function titleFromName(name: string): string {
	const base = stripExtension(name);
	if (/^readme$/i.test(base)) return "README";
	return base
		.replace(/[-_]+/g, " ")
		.replace(/\b\w/g, (char) => char.toUpperCase())
		.replace(/\b(api|cli|ui|ux|url|html|css|json|mdx|faq|sdk|http|sql)\b/gi, (word) => word.toUpperCase());
}

export function isDocFile(
	name: string,
): name is `${string}.md` | `${string}.mdx` {
	return /\.(md|mdx)$/i.test(name);
}

export function routeFromRelativePath(relativePath: string): string {
	const posix = toPosixPath(relativePath);
	return posix.replace(/\.(md|mdx)$/i, "");
}

// Small glob to regex conversion, kept here instead of path.matchesGlob so the
// CLI does not depend on a Node version that only newer releases ship.
// Single pass: a second regex over the output would rewrite the groups it
// just inserted ("(?:.*/)?" contains both ? and *).
function globToRegExp(pattern: string): RegExp {
	let source = "";
	for (let index = 0; index < pattern.length; index += 1) {
		const char = pattern[index];
		if (char === "*") {
			if (pattern[index + 1] === "*") {
				index += 1;
				if (pattern[index + 1] === "/") {
					index += 1;
					source += "(?:.*/)?";
				} else {
					source += ".*";
				}
			} else {
				source += "[^/]*";
			}
			continue;
		}
		if (char === "?") {
			source += "[^/]";
			continue;
		}
		source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	return new RegExp(`^${source}$`);
}

// Matches a docs-relative path against --exclude patterns. A plain name such
// as "drafts" matches that file or directory at any depth; anything with a
// slash or glob character is matched against the whole relative path, so
// "*.md" only hits top-level files and does not silently empty the site.
export function createExcludeMatcher(
	patterns: string[] = [],
): (relativePath: string) => boolean {
	const plain: string[] = [];
	const globs: RegExp[] = [];

	for (const raw of patterns) {
		const pattern = toPosixPath(raw.trim())
			.replace(/^\.\//, "")
			.replace(/\/+$/, "");
		if (!pattern) continue;
		if (/[*?]/.test(pattern) || pattern.includes("/")) {
			globs.push(globToRegExp(pattern));
		} else {
			plain.push(pattern);
		}
	}

	if (plain.length === 0 && globs.length === 0) return () => false;

	return (relativePath: string) => {
		const posix = toPosixPath(relativePath);
		const segments = posix.split("/");
		return (
			segments.some((segment) => plain.includes(segment)) ||
			globs.some((glob) => glob.test(posix))
		);
	};
}

function resolveRouteRelativePath(
	targetPath: string,
	currentRoutePath: string,
): string {
	if (targetPath.startsWith("/")) return targetPath.replace(/^\/+/, "");
	const currentDir = path.posix.dirname(toPosixPath(currentRoutePath));
	return path.posix.normalize(
		path.posix.join(currentDir === "." ? "" : currentDir, targetPath),
	);
}

export function normalizeDocHref(
	href: string,
	currentRoutePath: string,
): string {
	const trimmed = href.trim();
	if (!trimmed || NON_DOC_SCHEME_RE.test(trimmed) || trimmed.startsWith("//"))
		return href;
	if (trimmed.startsWith("#")) return trimmed;

	const [pathPart, hash = ""] = trimmed.split("#");
	const hashSuffix = hash ? `#${hash}` : "";

	if (/\.(md|mdx)$/i.test(pathPart)) {
		const resolved = resolveRouteRelativePath(pathPart, currentRoutePath);
		return `/${routeFromRelativePath(resolved)}${hashSuffix}`;
	}

	return href;
}

// Frontmatter nav links ("next: guides/install.md" or "next: guides/install")
// resolve like doc links, but a bare route without extension also works.
export function normalizeRouteRef(
	reference: string,
	currentRoutePath: string,
): string {
	const trimmed = reference.trim();
	if (!trimmed || NON_DOC_SCHEME_RE.test(trimmed) || trimmed.startsWith("//"))
		return trimmed;
	const [pathPart, hash = ""] = trimmed.split("#");
	const resolved = resolveRouteRelativePath(
		pathPart.replace(/\.(md|mdx)$/i, ""),
		currentRoutePath,
	);
	return `${routeFromRelativePath(resolved)}${hash ? `#${hash}` : ""}`;
}

export function normalizeAssetSrc(
	src: string,
	currentRoutePath: string,
): string {
	const trimmed = src.trim();
	if (
		!trimmed ||
		NON_DOC_SCHEME_RE.test(trimmed) ||
		trimmed.startsWith("//") ||
		trimmed.startsWith("#")
	)
		return src;

	const [pathPart, hash = ""] = trimmed.split("#");
	const resolved = resolveRouteRelativePath(pathPart, currentRoutePath);
	const hashSuffix = hash ? `#${hash}` : "";
	return `/docs-assets/${resolved}${hashSuffix}`;
}
