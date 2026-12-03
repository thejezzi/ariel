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
		const server = await startServer({ docsDir: root, port: 0, review: true });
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

describe("review mode", () => {
	const get = async (port: number, pathname: string) => {
		const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
		return { status: res.status, body: await res.text() };
	};

	it("is off by default", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0 });
		try {
			// The SPA catch-all answers unknown API paths with HTML, so the check
			// is that no review state comes back, not a specific status.
			expect((await get(server.port, "/api/review")).body).not.toContain(
				'"comments"',
			);
			expect((await get(server.port, "/")).body).not.toContain('data-review="on"');
		} finally {
			await server.close();
		}
	});

	it("serves review endpoints when enabled", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home");

		const server = await startServer({ docsDir: root, port: 0, review: true });
		try {
			const state = await get(server.port, "/api/review");
			expect(state.status).toBe(200);
			expect(JSON.parse(state.body).comments).toEqual([]);
			expect((await get(server.port, "/")).body).toContain('data-review="on"');
		} finally {
			await server.close();
		}
	});

	it("stores the full selected quote and an uploaded screenshot", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home\n\nSome text");
		const server = await startServer({ docsDir: root, port: 0, review: true });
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
		const server = await startServer({ docsDir: root, port: 0, review: true });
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
