import fs from "node:fs/promises";
import path from "node:path";
import * as esbuild from "esbuild";
import { getClientDir } from "./client-assets.js";
import { DEFAULT_LOGO_PATH, resolveCustomLogo } from "./config.js";
import { annotateBrokenLinks } from "./links.js";
import { renderDocument } from "./render.js";
import { buildSearchDocuments } from "./search.js";
import { buildSiteData } from "./tree.js";
import type { DocNode, PageData, SiteData } from "./types.js";

export interface ExportStaticOptions {
	docsDir: string;
	outputFile: string;
	singleFile?: string;
	exclude?: string[];
	// Tests pass a stub so they never hit the network.
	mermaid?: string;
}

export interface ExportStaticResult {
	outputFile: string;
	pages: number;
	assets: number;
}

// Data URLs are the only way to import Mermaid from a page opened via file://,
// which blocks a relative module import with a CORS error.
const MERMAID_URL = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";

// Serialised into <script>; "</script" would end the tag early.
function toInlineJson(value: unknown): string {
	return JSON.stringify(value).replace(/</g, "\\u003c");
}

function flattenFiles(nodes: DocNode[]): DocNode[] {
	return nodes.flatMap((node) =>
		node.kind === "file" ? [node] : flattenFiles(node.children ?? []),
	);
}

const ASSET_MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
};

async function fileToDataUrl(filePath: string): Promise<string> {
	const data = await fs.readFile(filePath);
	const mime = ASSET_MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
	return `data:${mime};base64,${data.toString("base64")}`;
}

// Images and other local assets become data URLs so the export stays a single
// file. Remote, absolute and already-inline sources are left alone.
async function inlineAssets(html: string, docsDir: string): Promise<{ html: string; count: number }> {
	let count = 0;
	const pattern = /src="\/docs-assets\/([^"]+)"/g;
	const replacements = new Map<string, string>();

	for (const [, rawPath] of html.matchAll(pattern)) {
		if (replacements.has(rawPath)) continue;
		const [filePart] = rawPath.split("#");
		const absolute = path.resolve(docsDir, decodeURIComponent(filePart));
		// Never read outside the docs folder.
		if (!absolute.startsWith(path.resolve(docsDir) + path.sep)) continue;
		try {
			replacements.set(rawPath, await fileToDataUrl(absolute));
			count += 1;
		} catch {
			// A missing asset should not fail the export; keep the path.
		}
	}

	const rewritten = html.replace(pattern, (match, rawPath: string) => {
		const dataUrl = replacements.get(rawPath);
		return dataUrl ? `src="${dataUrl}"` : match;
	});
	return { html: rewritten, count };
}

function escapeInlineScript(source: string): string {
	// Classic inline scripts end at the first "</script", and the HTML parser
	// also treats "<!--" specially.
	return source.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}

export async function exportStatic(
	options: ExportStaticOptions,
): Promise<ExportStaticResult> {
	const site = await buildSiteData(options.docsDir, {
		singleFile: options.singleFile,
		exclude: options.exclude,
	});
	const files = flattenFiles(site.tree);
	const pages: PageData[] = [];
	// A parse error from one page is useless without knowing which one it was.
	for (const node of files) {
		try {
			pages.push(await renderDocument(node.filePath!, node.routePath, options.docsDir));
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`Could not render ${node.routePath}: ${reason}`);
		}
	}

	let assetCount = 0;
	const inlinedPages: PageData[] = [];
	for (const page of pages) {
		const { html, count } = await inlineAssets(page.html, options.docsDir);
		assetCount += count;
		inlinedPages.push({ ...page, html });
	}

	const annotated = inlinedPages.map((page) => annotateBrokenLinks(page, inlinedPages));
	// Source paths point at the authoring machine; they carry no meaning offline.
	const exportPages = annotated.map(({ sourcePath: _sourcePath, ...page }) => page);
	const exportSite: SiteData = {
		docsDir: "",
		startPage: site.startPage,
		tree: stripFilePaths(site.tree),
	};

	const clientPath = getClientDir();
	const [indexHtml, css, appJs, customLogo] = await Promise.all([
		fs.readFile(path.join(clientPath, "index.html"), "utf8"),
		fs.readFile(path.join(clientPath, "styles.css"), "utf8"),
		fs.readFile(path.join(clientPath, "app.js"), "utf8"),
		resolveCustomLogo(options.docsDir),
	]);
	const logoDataUrl = await fileToDataUrl(
		customLogo?.filePath ?? path.join(clientPath, "ariel-logo.svg"),
	);

	const mermaid = options.mermaid ?? (await loadMermaid());
	const elementsModule = await elementsDataUrl(options.docsDir);

	const html = injectExport(indexHtml, {
		css,
		appJs,
		mermaid,
		logoDataUrl,
		elementsModule,
		data: toInlineJson({
			site: exportSite,
			startPage: site.startPage,
			pages: exportPages,
			search: buildSearchDocuments(exportSite, exportPages),
		}),
	});

	await fs.mkdir(path.dirname(path.resolve(options.outputFile)), { recursive: true });
	await fs.writeFile(path.resolve(options.outputFile), html, "utf8");
	return { outputFile: path.resolve(options.outputFile), pages: exportPages.length, assets: assetCount };
}

function stripFilePaths(nodes: DocNode[]): DocNode[] {
	return nodes.map(({ filePath: _filePath, ...node }) => ({
		...node,
		children: node.children ? stripFilePaths(node.children) : undefined,
	}));
}

// Offline is the point: read the pinned Mermaid build from a cache if present,
// download it once otherwise, and skip diagrams if the machine has no network.
async function loadMermaid(): Promise<string> {
	const cacheDir = path.join(
		process.env.XDG_CACHE_HOME || path.join(process.env.HOME || ".", ".cache"),
		"docs-renderer",
	);
	const cacheFile = path.join(cacheDir, path.basename(MERMAID_URL));
	try {
		return await fs.readFile(cacheFile, "utf8");
	} catch {
		// not cached yet
	}

	try {
		const response = await fetch(MERMAID_URL.replace(/\.esm\.min\.mjs$/, ".min.js"));
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const source = await response.text();
		await fs.mkdir(cacheDir, { recursive: true }).catch(() => {});
		await fs.writeFile(cacheFile, source, "utf8").catch(() => {});
		return source;
	} catch (error) {
		console.warn(
			`Mermaid could not be downloaded (${error instanceof Error ? error.message : String(error)}); diagrams will show their source.`,
		);
		return "";
	}
}

// elements.js registers custom elements for MDX pages on the server. An export
// has no /docs-assets route, so the client imports the source as a data URL
// instead (allowed from file://, unlike a relative module import).
//
// The file itself may import siblings (`import "./red-warn.js"`), which a data
// URL cannot resolve — its base is the data URL, not the docs folder. So the
// module graph is bundled first; every import ends up inside the one string.
async function elementsDataUrl(docsDir: string): Promise<string> {
	const entry = path.join(docsDir, "elements.js");
	try {
		await fs.access(entry);
	} catch {
		return "";
	}
	let code: string;
	try {
		const built = await esbuild.build({
			entryPoints: [entry],
			bundle: true,
			write: false,
			format: "esm",
			platform: "browser",
			target: "es2020",
			logLevel: "silent",
		});
		code = built.outputFiles[0].text;
	} catch (error) {
		// A broken elements.js must not fail the whole export; the fallback
		// source still runs anything that needs no resolution.
		console.warn(
			`elements.js could not be bundled (${
				error instanceof Error ? error.message.split("\n")[0] : String(error)
			}); importing it unbundled.`,
		);
		code = await fs.readFile(entry, "utf8");
	}
	return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

function injectExport(
	indexHtml: string,
	parts: {
		css: string;
		appJs: string;
		mermaid: string;
		logoDataUrl: string;
		elementsModule: string;
		data: string;
	},
): string {
	// Replacement functions, not strings: CSS and JS contain "$" patterns that
	// String.replace would otherwise expand.
	return indexHtml
		.replace("<body>", () =>
			parts.elementsModule
				? `<body data-elements="${parts.elementsModule}">`
				: "<body>",
		)
		.replace(
			'<link rel="stylesheet" href="/assets/styles.css" />',
			() => `<style>\n${parts.css}\n</style>`,
		)
		.replace(
			`src="${DEFAULT_LOGO_PATH}"`,
			() => `src="${parts.logoDataUrl}"`,
		)
		.replace(
			'<script type="module" src="/assets/app.js"></script>',
			() =>
				[
					`<script>window.__DOCS_DATA__ = ${parts.data};</script>`,
					parts.mermaid ? `<script>${escapeInlineScript(parts.mermaid)}</script>` : "",
					// The app runs as a classic script: module scripts are blocked
					// on file://, where this export is opened.
					`<script>${escapeInlineScript(parts.appJs)}</script>`,
				]
					.filter(Boolean)
					.join("\n"),
		)
		.replace("<title>Docs Renderer</title>", () => "<title>Docs</title>");
}
