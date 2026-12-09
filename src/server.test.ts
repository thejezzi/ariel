import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "./server.js";

const root = path.resolve(".tmp-test-server-reload");

async function getSse(
	port: number,
	onEvent: (chunk: string) => void,
	abort: AbortController,
): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const req = http.request(
			{
				host: "127.0.0.1",
				port,
				path: "/api/reload",
				method: "GET",
				headers: { Accept: "text/event-stream" },
			},
			(res) => {
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					onEvent(chunk);
					if (chunk.includes("event: reload")) {
						abort.abort();
						resolve();
					}
				});
				res.on("end", () => resolve());
				res.on("error", () => resolve());
			},
		);
		req.on("error", reject);
		abort.signal.addEventListener("abort", () => {
			req.destroy();
			resolve();
		});
		req.end();
	});
}

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

describe("startServer reload stream", () => {
	it("broadcasts a reload event when a watched file changes", async () => {
		await fs.mkdir(root, { recursive: true });
		const file = path.join(root, "doc.md");
		await fs.writeFile(file, "# one");

		const server = await startServer({ docsDir: root, port: 0, watcher: true });
		const port = server.port;
		try {
			const abort = new AbortController();
			const seen: string[] = [];
			const waitForReload = getSse(port, (chunk) => seen.push(chunk), abort);
			// Give the SSE connection a moment to register before mutating the file.
			await new Promise((resolve) => setTimeout(resolve, 100));
			await fs.writeFile(file, "# two");
			await waitForReload;
			expect(seen.join("")).toContain("event: reload");
		} finally {
			await server.close();
		}
	});

	it("reloads on an atomic save (rename) in single-file mode", async () => {
		await fs.mkdir(root, { recursive: true });
		const file = path.join(root, "README.md");
		await fs.writeFile(file, "# one");

		const server = await startServer({
			docsDir: root,
			port: 0,
			singleFile: "README.md",
			watcher: true,
		});
		try {
			const abort = new AbortController();
			const seen: string[] = [];
			const waitForReload = getSse(
				server.port,
				(chunk) => seen.push(chunk),
				abort,
			);
			await new Promise((resolve) => setTimeout(resolve, 100));
			// Editors commonly save by writing a temp file and renaming it over.
			const temp = `${file}.tmp`;
			await fs.writeFile(temp, "# two");
			await fs.rename(temp, file);
			await waitForReload;
			expect(seen.join("")).toContain("event: reload");
		} finally {
			await server.close();
		}
	});

	it("does not reload for review artifacts", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");
		const server = await startServer({ docsDir: root, port: 0 });
		try {
			// Let the initial watcher registration settle before listening.
			await new Promise((resolve) => setTimeout(resolve, 400));
			const abort = new AbortController();
			const seen: string[] = [];
			const waitForReload = getSse(
				server.port,
				(chunk) => seen.push(chunk),
				abort,
			);
			await new Promise((resolve) => setTimeout(resolve, 100));
			const upload = await fetch(
				`http://127.0.0.1:${server.port}/api/review/screenshots`,
				{
					method: "POST",
					headers: { "Content-Type": "image/png" },
					body: Buffer.from(
						"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
						"base64",
					),
				},
			);
			expect(upload.status).toBe(200);
			await new Promise((resolve) => setTimeout(resolve, 300));
			abort.abort();
			await waitForReload;
			expect(seen.join("")).not.toContain("event: reload");
		} finally {
			await server.close();
		}
	});

	it("does not reload for unrelated files in single-file mode", async () => {
		await fs.mkdir(root, { recursive: true });
		const file = path.join(root, "README.md");
		const unrelated = path.join(root, "unrelated.txt");
		await fs.writeFile(file, "# one");
		await fs.writeFile(unrelated, "before");

		const server = await startServer({
			docsDir: root,
			port: 0,
			singleFile: "README.md",
			watcher: true,
		});
		const port = server.port;
		try {
			const abort = new AbortController();
			const seen: string[] = [];
			const waitForReload = getSse(port, (chunk) => seen.push(chunk), abort);
			await new Promise((resolve) => setTimeout(resolve, 100));
			await fs.writeFile(unrelated, "after");
			await new Promise((resolve) => setTimeout(resolve, 300));
			abort.abort();
			await waitForReload;
			expect(seen.join("")).not.toContain("event: reload");
		} finally {
			await server.close();
		}
	});
});

describe("Git ignore filtering", () => {
	it("leaves Git-ignored pages out of the site", async () => {
		await fs.mkdir(path.join(root, "drafts"), { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");
		await fs.writeFile(path.join(root, "drafts", "wip.md"), "# Wip");
		await fs.writeFile(path.join(root, ".gitignore"), "drafts/\n");
		execFileSync("git", ["init", "-q"], { cwd: root });

		const server = await startServer({
			docsDir: root,
			port: 0,
			respectGitIgnore: true,
		});
		try {
			const site = await (
				await fetch(`http://127.0.0.1:${server.port}/api/site`)
			).json();
			expect(JSON.stringify(site.tree)).not.toContain("wip");
		} finally {
			await server.close();
		}
	});
});

describe("review mode", () => {
	const get = async (port: number, pathname: string) => {
		const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
		return { status: res.status, body: await res.text() };
	};

	it("ships with every run, without a flag", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			const state = await get(server.port, "/api/review");
			expect(state.status).toBe(200);
			expect(JSON.parse(state.body).comments).toEqual([]);
		} finally {
			await server.close();
		}
	});

	it("does not switch review on by itself", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			// Opt-in happens in the settings menu, so the markup carries no hint.
			expect((await get(server.port, "/")).body).not.toContain('data-review="on"');
		} finally {
			await server.close();
		}
	});

	it("stores the full selected quote and an uploaded screenshot", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home\n\nSome text");
		const server = await startServer({ docsDir: root, port: 0 });
		const quote = "This is the complete selected passage. ".repeat(8).trim();
		try {
			const upload = await fetch(
				`http://127.0.0.1:${server.port}/api/review/screenshots`,
				{
					method: "POST",
					headers: { "Content-Type": "image/png" },
					body: Buffer.from(
						"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
						"base64",
					),
				},
			);
			expect(upload.status).toBe(200);
			const { screenshot } = await upload.json();
			const response = await fetch(
				`http://127.0.0.1:${server.port}/api/review`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						routePath: "README",
						line: 3,
						lineEnd: 3,
						quote,
						text: "Rewrite this passage.",
						kind: "table",
						screenshot,
					}),
				},
			);
			expect(response.status).toBe(200);
			const store = await response.json();
			expect(store.comments[0].quote).toBe(quote);
			expect(store.comments[0].kind).toBe("table");
			expect(store.markdown).toContain(`> ${quote}`);
			expect(store.markdown).toContain("[table]");
			expect(store.markdown).toContain(`.ariel/${screenshot}`);
			expect(store.markdown).not.toContain("…");

			const id = store.comments[0].id;
			const remove = await fetch(
				`http://127.0.0.1:${server.port}/api/review/${id}`,
				{ method: "DELETE" },
			);
			expect(remove.status).toBe(200);
			await expect(fs.access(path.join(root, ".ariel", screenshot))).rejects.toThrow();
			const missing = await fetch(
				`http://127.0.0.1:${server.port}/api/review/${id}`,
				{ method: "DELETE" },
			);
			expect(missing.status).toBe(404);
		} finally {
			await server.close();
		}
	});

	it("rejects arbitrary screenshot paths and empty selections", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home\n\nSome text");
		const server = await startServer({ docsDir: root, port: 0 });
		const post = (body: object) =>
			fetch(`http://127.0.0.1:${server.port}/api/review`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					routePath: "README",
					line: 3,
					lineEnd: 3,
					quote: "Some text",
					text: "Change this",
					...body,
				}),
			});
		try {
			expect((await post({ screenshot: "shots/../../README.md" })).status).toBe(400);
			expect((await post({ quote: "" })).status).toBe(400);
			expect((await post({ kind: "script" })).status).toBe(400);
			expect((await post({ textStart: 10, textEnd: 4 })).status).toBe(400);
			expect(JSON.parse((await get(server.port, "/api/review")).body).comments).toEqual([]);
		} finally {
			await server.close();
		}
	});
});

describe("startServer watcher flag", () => {
	it("serves no reload stream and no control unless asked to watch", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			const response = await fetch(
				`http://127.0.0.1:${server.port}/api/reload`,
			);
			expect(response.status).toBe(404);
			const html = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(html).not.toContain("data-watcher");
		} finally {
			await server.close();
		}
	});

	it("marks the body when the watcher is on", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0, watcher: true });
		try {
			const html = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(html).toContain('data-watcher="on"');
		} finally {
			await server.close();
		}
	});
});

describe("startServer elements marker", () => {
	it("marks the body only when the docs folder ships elements.js", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			const html = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(html).toContain("<body>");
			expect(html).not.toContain("data-elements");

			await fs.writeFile(path.join(root, "elements.js"), "customElements.define('x-a', class extends HTMLElement {});");
			const withElements = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(withElements).toContain('data-elements="on"');
		} finally {
			await server.close();
		}
	});
});

describe("startServer logo config", () => {
	it("uses the default Ariel logo and lets ariel.config.json override it", async () => {
		await fs.mkdir(path.join(root, "brand"), { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");
		await fs.writeFile(
			path.join(root, "brand", "custom.svg"),
			"<svg xmlns='http://www.w3.org/2000/svg'/>",
		);

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			const defaultHtml = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(defaultHtml).toContain('src="/assets/ariel-logo.svg"');

			const logoAsset = await fetch(
				`http://127.0.0.1:${server.port}/assets/ariel-logo.svg`,
			);
			expect(logoAsset.status).toBe(200);

			await fs.writeFile(
				path.join(root, "ariel.config.json"),
				JSON.stringify({ logo: "brand/custom.svg" }),
			);
			const customHtml = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(customHtml).toContain('src="/docs-assets/brand/custom.svg"');

			// Path traversal outside docsDir falls back to the default logo.
			await fs.writeFile(
				path.join(root, "ariel.config.json"),
				JSON.stringify({ logo: "../package.json" }),
			);
			const fallbackHtml = await (
				await fetch(`http://127.0.0.1:${server.port}/README`)
			).text();
			expect(fallbackHtml).toContain('src="/assets/ariel-logo.svg"');
		} finally {
			await server.close();
		}
	});
});

describe("one unrenderable page", () => {
	// The search index and the broken-link pass render every page, so a single
	// MDX/HTML parse error used to fail both endpoints and leave search with no
	// documents at all — the UI looked like search and its shortcuts were dead.
	it("is skipped instead of taking the search index and link check down", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			"# Home\n\n[Working](./working.md)\n\n[Broken](./broken.mdx)\n\n[Broken heading](./broken.mdx#some-heading)\n\n[Gone](./gone.md)\n",
		);
		await fs.writeFile(path.join(root, "working.md"), "# Working page\n\nSome text.\n");
		// An unclosed <pre> inside raw HTML: MDX refuses to compile the file.
		await fs.writeFile(
			path.join(root, "broken.mdx"),
			"# Broken\n\n<pre>unclosed\n\nmore text\n",
		);

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			const indexResponse = await fetch(
				`http://127.0.0.1:${server.port}/api/search-index`,
			);
			expect(indexResponse.status).toBe(200);
			const documents = (await indexResponse.json()) as Array<{ id: string }>;
			expect(documents.map((doc) => doc.id)).toEqual(
				expect.arrayContaining(["README", "working"]),
			);
			expect(documents.map((doc) => doc.id)).not.toContain("broken");

			// The broken file is not reported as a missing page or anchor: it
			// exists, it just could not be rendered.
			const pageResponse = await fetch(
				`http://127.0.0.1:${server.port}/api/page-processed/README`,
			);
			expect(pageResponse.status).toBe(200);
			const { page } = (await pageResponse.json()) as { page: { html: string } };
			expect(page.html).not.toMatch(/href="[^"]*broken[^"]*"[^>]*data-link-error/);
			// A page that really is absent is still marked.
			expect(page.html).toMatch(/href="[^"]*gone[^"]*"[^>]*data-link-error="missing-page"/);
		} finally {
			await server.close();
		}
	});
});
