import fs from "node:fs/promises";
import path from "node:path";

export interface ReviewComment {
	id: string;
	number: number;
	routePath: string;
	filePath: string;
	line: number;
	lineEnd: number;
	// Normalized rendered-text offsets keep annotations on the exact selection.
	textStart?: number;
	textEnd?: number;
	quote: string;
	kind?: "text" | "table" | "image" | "code" | "mermaid";
	text: string;
	// Path inside the review dir, e.g. "shots/<uuid>.png".
	screenshot?: string;
	createdAt: string;
}

export interface ReviewStore {
	version: 1;
	docsDir: string;
	comments: ReviewComment[];
}

const STORE_FILE = "review.json";
const MARKDOWN_FILE = "review.md";
export const SHOTS_DIR = "shots";

// Review artefacts live next to the docs folder, never inside it: a review.md
// inside docs would show up in the sidebar as a page.
export function reviewDirFor(docsDir: string): string {
	const base =
		path.basename(docsDir).toLowerCase() === "docs"
			? path.dirname(docsDir)
			: docsDir;
	return path.join(base, ".ariel");
}

export function shotsDirFor(reviewDir: string): string {
	return path.join(reviewDir, SHOTS_DIR);
}

export function reviewMarkdownFile(reviewDir: string): string {
	return path.join(reviewDir, MARKDOWN_FILE);
}

export function toPosixRelative(root: string, target: string): string {
	return path.relative(root, target).split(path.sep).join("/");
}

export async function loadReview(
	reviewDir: string,
	docsDir: string,
): Promise<ReviewStore> {
	try {
		const parsed = JSON.parse(
			await fs.readFile(path.join(reviewDir, STORE_FILE), "utf8"),
		) as ReviewStore;
		if (!Array.isArray(parsed.comments)) throw new Error("invalid review store");
		return { version: 1, docsDir, comments: parsed.comments };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { version: 1, docsDir, comments: [] };
		}
		throw error;
	}
}

export function nextCommentNumber(store: ReviewStore): number {
	return (
		store.comments.reduce((max, comment) => Math.max(max, comment.number), 0) + 1
	);
}

function collapse(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

// The markdown is pasted into an agent, so paths are project-relative and the
// screenshot is linked as a real markdown image it can open.
export function renderReviewMarkdown(
	store: ReviewStore,
	reviewDir: string,
): string {
	const projectRoot = path.dirname(reviewDir);
	const docsLabel = toPosixRelative(projectRoot, store.docsDir) || "docs";
	const lines = [
		`## Review: ${docsLabel}`,
		"",
		"I reviewed the documentation and have the following comments. Please address them.",
		"",
	];

	if (store.comments.length === 0) {
		lines.push("No comments yet.");
		return `${lines.join("\n")}\n`;
	}

	lines.push("## Comments", "");
	for (const comment of [...store.comments].sort((a, b) => a.number - b.number)) {
		const anchor =
			comment.lineEnd > comment.line
				? `${comment.filePath}:${comment.line}-${comment.lineEnd}`
				: `${comment.filePath}:${comment.line}`;
		lines.push(
			`${comment.number}. \`${anchor}\`${comment.kind && comment.kind !== "text" ? ` [${comment.kind}]` : ""}`,
			"",
		);

		const quote = collapse(comment.quote);
		if (quote) lines.push(`   > ${quote}`, "");

		if (comment.screenshot) {
			const shot = `${path.basename(reviewDir)}/${comment.screenshot}`;
			lines.push(`   ![screenshot](${shot})`, "");
		}

		lines.push(
			...comment.text
				.trim()
				.split("\n")
				.map((line) => `   ${line}`),
			"",
		);
	}

	return `${lines.join("\n").trimEnd()}\n`;
}

export async function saveReview(
	reviewDir: string,
	store: ReviewStore,
): Promise<{ reviewFile: string; markdown: string }> {
	const markdown = renderReviewMarkdown(store, reviewDir);
	await fs.mkdir(reviewDir, { recursive: true });
	await fs.writeFile(
		path.join(reviewDir, STORE_FILE),
		`${JSON.stringify(store, null, 2)}\n`,
	);
	const reviewFile = reviewMarkdownFile(reviewDir);
	await fs.writeFile(reviewFile, markdown);
	return { reviewFile, markdown };
}
