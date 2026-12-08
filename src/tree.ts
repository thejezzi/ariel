import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { parseOrderFile, sortNames } from "./order.js";
import type { DocNode, SiteData } from "./types.js";
import {
	IGNORED_DIR_NAMES,
	createExcludeMatcher,
	isDocFile,
	routeFromRelativePath,
	titleFromName,
	toPosixPath,
} from "./utils.js";

interface DirEntryInfo {
	name: string;
	absolutePath: string;
	isDirectory: boolean;
}

async function readDirectoryEntries(dir: string): Promise<DirEntryInfo[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true });
	return entries
		.filter((entry) => !IGNORED_DIR_NAMES.includes(entry.name))
		.filter((entry) => entry.isDirectory() || isDocFile(entry.name))
		.map((entry) => ({
			name: entry.name,
			absolutePath: path.join(dir, entry.name),
			isDirectory: entry.isDirectory(),
		}));
}

function checkGitIgnoredPaths(rootDir: string, paths: string[]): Promise<Set<string>> {
	if (paths.length === 0) return Promise.resolve(new Set());

	return new Promise((resolve, reject) => {
		const child = spawn("git", ["check-ignore", "-z", "--stdin"], {
			cwd: rootDir,
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code !== 0 && code !== 1) {
				reject(new Error(stderr.trim() || `git check-ignore exited with ${code}`));
				return;
			}
			resolve(new Set(stdout.split("\0").filter(Boolean)));
		});
		child.stdin.on("error", reject);
		child.stdin.end(`${paths.join("\0")}\0`);
	});
}

async function readOrder(dir: string): Promise<string[]> {
	try {
		return parseOrderFile(await fs.readFile(path.join(dir, ".order"), "utf8"));
	} catch {
		return [];
	}
}

function moveReadmeFirst(nodes: DocNode[], isRootDir: boolean): DocNode[] {
	if (isRootDir) return nodes;
	const readmeIndex = nodes.findIndex(
		(node) => node.kind === "file" && /^readme\.(md|mdx)$/i.test(node.name),
	);
	if (readmeIndex <= 0) return nodes;
	const [readme] = nodes.splice(readmeIndex, 1);
	nodes.unshift(readme);
	return nodes;
}

async function buildNodes(
	rootDir: string,
	currentDir: string,
	excluded: (relativePath: string) => boolean,
	respectGitIgnore: boolean,
): Promise<DocNode[]> {
	const entries = sortNames(
		await readDirectoryEntries(currentDir),
		await readOrder(currentDir),
	);
	const relativePaths = entries.map((entry) =>
		toPosixPath(path.relative(rootDir, entry.absolutePath)),
	);
	const gitIgnored = respectGitIgnore
		? await checkGitIgnoredPaths(rootDir, relativePaths)
		: new Set<string>();
	const nodes: DocNode[] = [];

	for (const [index, entry] of entries.entries()) {
		const relativePath = relativePaths[index];
		// Skip excluded directories before walking them, so a large excluded
		// folder costs nothing.
		if (excluded(relativePath) || gitIgnored.has(relativePath)) continue;
		if (entry.isDirectory) {
			const children = await buildNodes(
				rootDir,
				entry.absolutePath,
				excluded,
				respectGitIgnore,
			);
			if (children.length === 0) continue;
			nodes.push({
				kind: "directory",
				name: entry.name,
				title: titleFromName(entry.name),
				fullPath: relativePath,
				routePath: routeFromRelativePath(relativePath),
				children,
			});
		} else {
			const extension = path.extname(entry.name).toLowerCase() as
				| ".md"
				| ".mdx";
			nodes.push({
				kind: "file",
				name: entry.name,
				title: titleFromName(entry.name),
				fullPath: relativePath,
				routePath: routeFromRelativePath(relativePath),
				filePath: entry.absolutePath,
				extension,
			});
		}
	}

	return moveReadmeFirst(
		nodes,
		path.resolve(rootDir) === path.resolve(currentDir),
	);
}

function flattenFiles(nodes: DocNode[]): DocNode[] {
	return nodes.flatMap((node) =>
		node.kind === "file" ? [node] : flattenFiles(node.children ?? []),
	);
}

function findStartPage(files: DocNode[]): DocNode {
	const readmes = files.filter((file) => /^readme\.(md|mdx)$/i.test(file.name));
	if (readmes.length > 0) {
		return readmes.sort(
			(a, b) =>
				a.fullPath.split(path.sep).length - b.fullPath.split(path.sep).length,
		)[0];
	}
	return files[0];
}

export interface BuildSiteDataOptions {
	singleFile?: string;
	// Docs-relative globs or names to leave out, e.g. "drafts" or "**/*.tmp.md".
	exclude?: string[];
	respectGitIgnore?: boolean;
}

export async function buildSiteData(
	docsDir: string,
	options: BuildSiteDataOptions = {},
): Promise<SiteData> {
	const resolvedDocsDir = path.resolve(docsDir);
	const stat = await fs.stat(resolvedDocsDir).catch(() => null);
	if (!stat?.isDirectory())
		throw new Error(`Docs directory not found: ${resolvedDocsDir}`);

	if (options.singleFile) {
		const fileNode = await buildSingleFileNode(
			resolvedDocsDir,
			options.singleFile,
		);
		if (options.respectGitIgnore) {
			const ignored = await checkGitIgnoredPaths(resolvedDocsDir, [fileNode.fullPath]);
			if (ignored.has(fileNode.fullPath)) {
				throw new Error(`File is ignored by Git: ${fileNode.fullPath}`);
			}
		}
		return {
			docsDir: resolvedDocsDir,
			startPage: fileNode.routePath,
			tree: [fileNode],
		};
	}

	const tree = await buildNodes(
		resolvedDocsDir,
		resolvedDocsDir,
		createExcludeMatcher(options.exclude),
		options.respectGitIgnore ?? false,
	);
	const files = flattenFiles(tree);
	if (files.length === 0)
		throw new Error(`No .md or .mdx files found in ${resolvedDocsDir}`);

	return {
		docsDir: resolvedDocsDir,
		startPage: findStartPage(files).routePath,
		tree,
	};
}

async function buildSingleFileNode(
	docsDir: string,
	relativeFile: string,
): Promise<DocNode> {
	const absolutePath = path.resolve(docsDir, relativeFile);
	const stat = await fs.stat(absolutePath).catch(() => null);
	if (!stat?.isFile()) throw new Error(`File not found: ${relativeFile}`);
	if (!isDocFile(path.basename(absolutePath)))
		throw new Error(
			`Single-file mode only supports .md or .mdx files: ${relativeFile}`,
		);

	const relativePath = path.relative(docsDir, absolutePath);
	const extension = path.extname(absolutePath).toLowerCase() as ".md" | ".mdx";
	return {
		kind: "file",
		name: path.basename(absolutePath),
		title: titleFromName(path.basename(absolutePath)),
		fullPath: toPosixPath(relativePath),
		routePath: routeFromRelativePath(relativePath),
		filePath: absolutePath,
		extension,
	};
}

export function findNodeByRoute(
	nodes: DocNode[],
	routePath: string,
): DocNode | undefined {
	for (const node of nodes) {
		if (node.kind === "file" && node.routePath === routePath) return node;
		if (node.kind === "directory") {
			const found = findNodeByRoute(node.children ?? [], routePath);
			if (found) return found;
		}
	}
	return undefined;
}

function findFirstFileInDirectory(node: DocNode): DocNode | undefined {
	if (node.kind === "file") return node;
	for (const child of node.children ?? []) {
		if (child.kind === "file") return child;
		const nested = findFirstFileInDirectory(child);
		if (nested) return nested;
	}
	return undefined;
}

export function findPageNodeByRoute(
	nodes: DocNode[],
	routePath: string,
): DocNode | undefined {
	for (const node of nodes) {
		if (node.kind === "file" && node.routePath === routePath) return node;
		if (node.kind === "directory") {
			if (node.routePath === routePath) return findFirstFileInDirectory(node);
			const found = findPageNodeByRoute(node.children ?? [], routePath);
			if (found) return found;
		}
	}
	return undefined;
}
