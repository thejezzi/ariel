import fs from "node:fs/promises";
import { unwatchFile, watch, watchFile, type FSWatcher } from "node:fs";
import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSiteData, findPageNodeByRoute } from "./tree.js";
import { IGNORED_DIR_NAMES } from "./utils.js";
import { renderDocument } from "./render.js";
import { buildSearchDocuments } from "./search.js";
import {
	loadReview,
	nextCommentNumber,
	renderReviewMarkdown,
	reviewDirFor,
	saveReview,
	shotsDirFor,
	toPosixRelative,
} from "./review.js";
import { annotateBrokenLinks } from "./links.js";

export interface StartServerOptions {
	docsDir: string;
	port: number;
	singleFile?: string;
	// Review mode stays off unless asked for: no review endpoints, no
	// /review-assets, no screenshots.
	review?: boolean;
}

// Try to set up a single recursive watcher. Returns the watcher on success,
// or null when the platform/Node version does not support recursive watching
// (in which case callers fall back to one watcher per directory).
function tryRecursiveWatcher(
	rootDir: string,
	onChange: () => void,
): FSWatcher | null {
	try {
		const watcher = watch(rootDir, { recursive: true }, () => onChange());
		watcher.on("error", () => {});
		return watcher;
	} catch {
		return null;
	}
}

export async function startServer(options: StartServerOptions) {
	const app = express();
	const site = await buildSiteData(options.docsDir, {
		singleFile: options.singleFile,
	});
	const here = path.dirname(fileURLToPath(import.meta.url));
	const clientPath = path.join(here, "client");
	const clientIndexHtml = await fs.readFile(
		path.join(clientPath, "index.html"),
		"utf8",
	);

	let cachedSite: Awaited<ReturnType<typeof buildSiteData>> | null = null;
	let cachedPages: Awaited<ReturnType<typeof renderDocument>>[] | null = null;
	let pageCache = new Map<string, Awaited<ReturnType<typeof renderDocument>>>();
	let watchers: Array<{ close: () => void }> = [];
	const sseClients = new Set<express.Response>();
	let reloadTimer: NodeJS.Timeout | null = null;
	let heartbeatTimer: NodeJS.Timeout | null = null;
	const RELOAD_DEBOUNCE_MS = 150;
	const HEARTBEAT_INTERVAL_MS = 30_000;
	const reviewDir = reviewDirFor(options.docsDir);
	let runningPort = options.port;

	function invalidateCache() {
		cachedSite = null;
		cachedPages = null;
		pageCache = new Map();
	}

	function broadcastReload() {
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => {
			reloadTimer = null;
			for (const client of sseClients) {
				try {
					client.write("event: reload\ndata: \n\n");
				} catch {
					sseClients.delete(client);
				}
			}
		}, RELOAD_DEBOUNCE_MS);
	}

	async function setupWatchers(targetPath: string) {
		watchers.forEach((watcher) => watcher.close());
		watchers = [];

		const onChange = () => {
			invalidateCache();
			broadcastReload();
		};

		const stat = await fs.stat(targetPath).catch(() => null);
		if (stat?.isFile()) {
			// fs.watch on the file goes silent when an editor saves by renaming a
			// temp file over it; watchFile polls the path and survives the swap.
			// shortcut: 150ms polling latency, raise/rewrite if it ever costs CPU.
			watchFile(
				targetPath,
				{ interval: 150 },
				(current, previous) => {
					if (
						current.mtimeMs !== previous.mtimeMs ||
						current.size !== previous.size
					) {
						onChange();
					}
				},
			);
			watchers.push({ close: () => unwatchFile(targetPath) });
			return;
		}

		const rootDir = targetPath;

		// Prefer a single recursive watcher when the platform supports it.
		// One descriptor covers the whole tree, avoiding EMFILE on large doc
		// folders (e.g. a repo with many subdirectories). macOS uses FSEvents,
		// Windows uses ReadDirectoryChangesW; recent Node supports it on Linux too.
		const recursive = tryRecursiveWatcher(rootDir, onChange);
		if (recursive) {
			watchers.push(recursive);
			return;
		}

		// Fallback: one watcher per directory. Errors are swallowed per watcher
		// so a missing/deleted directory never crashes the server (EMFILE etc.).
		const dirs: string[] = [];
		async function collectDirs(dir: string) {
			dirs.push(dir);
			const entries = await fs
				.readdir(dir, { withFileTypes: true })
				.catch(() => []);
			for (const entry of entries) {
				if (!entry.isDirectory()) continue;
				if (IGNORED_DIR_NAMES.includes(entry.name)) continue;
				await collectDirs(path.join(dir, entry.name));
			}
		}

		await collectDirs(rootDir);

		for (const dir of dirs) {
			try {
				const watcher = watch(dir, () => {
					invalidateCache();
					broadcastReload();
					setupWatchers(rootDir).catch(() => {});
				});
				watcher.on("error", () => {});
				watchers.push(watcher);
			} catch {
				// ignore watcher setup failures per-directory
			}
		}
	}

	async function getSite() {
		cachedSite ??= await buildSiteData(options.docsDir, {
			singleFile: options.singleFile,
		});
		return cachedSite;
	}

	async function getRenderedPage(filePath: string, routePath: string) {
		const cached = pageCache.get(routePath);
		if (cached) return cached;
		const page = await renderDocument(filePath, routePath, options.docsDir);
		pageCache.set(routePath, page);
		return page;
	}

	async function getAllPages() {
		if (cachedPages) return cachedPages;
		const nextSite = await getSite();
		const fileNodes: Array<{ filePath: string; routePath: string }> = [];
		const walk = (nodes: typeof nextSite.tree) => {
			for (const item of nodes) {
				if (item.kind === "file" && item.filePath)
					fileNodes.push({
						filePath: item.filePath,
						routePath: item.routePath,
					});
				if (item.kind === "directory") walk(item.children ?? []);
			}
		};
		walk(nextSite.tree);
		cachedPages = await Promise.all(
			fileNodes.map((item) => getRenderedPage(item.filePath, item.routePath)),
		);
		return cachedPages;
	}

	app.get("/api/site", async (_req, res, next) => {
		try {
			res.json(await getSite());
		} catch (error) {
			next(error);
		}
	});

	async function resolvePageNode(rawRoutePath: string) {
		const routePath = rawRoutePath.replace(/^\/+/, "").replace(/\/+$/, "");
		const nextSite = await getSite();
		const actualPath = routePath || nextSite.startPage;
		const node = findPageNodeByRoute(nextSite.tree, actualPath);
		if (!node || node.kind !== "file" || !node.filePath) return null;
		return { site: nextSite, node };
	}

	app.get("/api/page/{*splat}", async (req, res, next) => {
		try {
			const splat = req.params.splat;
			const payload = await resolvePageNode(
				Array.isArray(splat) ? splat.join("/") : String(splat || ""),
			);
			if (!payload) {
				res.status(404).json({ error: "Page not found" });
				return;
			}
			const page = await getRenderedPage(
				payload.node.filePath!,
				payload.node.routePath,
			);
			res.json({
				site: payload.site,
				resolvedRoutePath: page.routePath,
				page,
			});
		} catch (error) {
			next(error);
		}
	});

	app.get("/api/page-processed/{*splat}", async (req, res, next) => {
		try {
			const splat = req.params.splat;
			const payload = await resolvePageNode(
				Array.isArray(splat) ? splat.join("/") : String(splat || ""),
			);
			if (!payload) {
				res.status(404).json({ error: "Page not found" });
				return;
			}
			const pages = await getAllPages();
			const page =
				pages.find((item) => item.routePath === payload.node.routePath) ??
				(await getRenderedPage(payload.node.filePath!, payload.node.routePath));
			res.json({
				site: payload.site,
				resolvedRoutePath: page.routePath,
				page: annotateBrokenLinks(page, pages),
			});
		} catch (error) {
			next(error);
		}
	});

	app.get("/api/search-index", async (_req, res, next) => {
		try {
			const nextSite = await getSite();
			const pages = await getAllPages();
			res.json(buildSearchDocuments(nextSite, pages));
		} catch (error) {
			next(error);
		}
	});

	if (options.review) {
		app.use("/api/review", express.json());

		// Screenshots are taken in a headless browser against the running server so
		// they match what the reader saw, including Mermaid diagrams. Playwright is
		// optional: without it a comment simply gets no screenshot.
		async function captureScreenshot(
			routePath: string,
			line: number,
			lineEnd: number,
		): Promise<string | undefined> {
			let browser: import("playwright-core").Browser | undefined;
			try {
				const { chromium } = await import("playwright-core");
				browser = await chromium.launch({ channel: "chrome" });
				const page = await browser.newPage({
					viewport: { width: 1280, height: 900 },
					deviceScaleFactor: 2,
				});
				await page.goto(`http://127.0.0.1:${runningPort}/${routePath}`, {
					waitUntil: "load",
				});
				await page.waitForSelector("#page-content [data-md-line]", {
					timeout: 10_000,
				});
				await page
					.waitForFunction(
						() => !document.querySelector(".mermaid:not(svg)"),
						null,
						{ timeout: 5_000 },
					)
					.catch(() => {});

				const marked = await page.evaluate(
					({ start }) => {
						const blocks = [
							...document.querySelectorAll<HTMLElement>(
								"#page-content [data-md-line]",
							),
						];
						if (!blocks.length) return false;
						const startLine = (el: HTMLElement) =>
							Number(el.dataset.mdLine || "0");
						const target =
							[...blocks].reverse().find((el) => startLine(el) <= start) ??
							blocks[0];
						document
							.querySelectorAll("[data-capture-target]")
							.forEach((el) => el.removeAttribute("data-capture-target"));
						target.setAttribute("data-capture-target", "");
						target.scrollIntoView({ block: "center" });
						return true;
					},
					{ start: line },
				);
				if (!marked) return undefined;

				const buffer = await page
					.locator("#page-content [data-capture-target]")
					.screenshot({ type: "png" });
				const shotsDir = shotsDirFor(reviewDir);
				await fs.mkdir(shotsDir, { recursive: true });
				const fileName = `${crypto.randomUUID()}.png`;
				await fs.writeFile(path.join(shotsDir, fileName), buffer);
				return `shots/${fileName}`;
			} catch (error) {
				console.warn(
					`screenshot failed: ${error instanceof Error ? error.message : error}`,
				);
				return undefined;
			} finally {
				await browser?.close().catch(() => {});
			}
		}

		app.get("/api/review", async (_req, res, next) => {
			try {
				const store = await loadReview(reviewDir, options.docsDir);
				res.json({ ...store, markdown: renderReviewMarkdown(store, reviewDir) });
			} catch (error) {
				next(error);
			}
		});

		app.post("/api/review", async (req, res, next) => {
			try {
				const { routePath, line, lineEnd, quote, text, screenshot } =
					req.body ?? {};
				const payload = await resolvePageNode(String(routePath ?? ""));
				if (!payload) {
					res.status(400).json({ error: "Unknown page for comment" });
					return;
				}
				if (!String(text ?? "").trim()) {
					res.status(400).json({ error: "Comment text is required" });
					return;
				}

				const anchorLine = Number(line) || 1;
				const anchorEnd = Number(lineEnd) || anchorLine;
				const store = await loadReview(reviewDir, options.docsDir);
				store.comments.push({
					id: crypto.randomUUID(),
					number: nextCommentNumber(store),
					routePath: payload.node.routePath,
					filePath: toPosixRelative(options.docsDir, payload.node.filePath!),
					line: anchorLine,
					lineEnd: anchorEnd,
					quote: String(quote ?? ""),
					text: String(text),
					screenshot:
						typeof screenshot === "string"
							? screenshot
							: screenshot
								? await captureScreenshot(
										payload.node.routePath,
										anchorLine,
										anchorEnd,
									)
								: undefined,
					createdAt: new Date().toISOString(),
				});
				const saved = await saveReview(reviewDir, store);
				res.json({ ...store, markdown: saved.markdown });
			} catch (error) {
				next(error);
			}
		});

		app.patch("/api/review/:id", async (req, res, next) => {
			try {
				const store = await loadReview(reviewDir, options.docsDir);
				const comment = store.comments.find((item) => item.id === req.params.id);
				if (!comment) {
					res.status(404).json({ error: "Comment not found" });
					return;
				}
				if (typeof req.body?.text === "string") comment.text = req.body.text;
				const saved = await saveReview(reviewDir, store);
				res.json({ ...store, markdown: saved.markdown });
			} catch (error) {
				next(error);
			}
		});

		app.delete("/api/review/:id", async (req, res, next) => {
			try {
				const store = await loadReview(reviewDir, options.docsDir);
				store.comments = store.comments.filter(
					(item) => item.id !== req.params.id,
				);
				const saved = await saveReview(reviewDir, store);
				res.json({ ...store, markdown: saved.markdown });
			} catch (error) {
				next(error);
			}
		});

		app.get("/api/review/markdown", async (_req, res, next) => {
			try {
				const store = await loadReview(reviewDir, options.docsDir);
				res.type("text/markdown").send(renderReviewMarkdown(store, reviewDir));
			} catch (error) {
				next(error);
			}
		});

		// Pasted screenshots land here; the same storage is used for capture, so
		// both kinds are referenced the same way in review.md.
		app.post(
			"/api/review/screenshots",
			express.raw({ type: "image/png", limit: "20mb" }),
			async (req, res, next) => {
				try {
					if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
						res.status(400).json({ error: "Expected a PNG body" });
						return;
					}
					const shotsDir = shotsDirFor(reviewDir);
					await fs.mkdir(shotsDir, { recursive: true });
					const fileName = `${crypto.randomUUID()}.png`;
					await fs.writeFile(path.join(shotsDir, fileName), req.body);
					res.json({ screenshot: `shots/${fileName}` });
				} catch (error) {
					next(error);
				}
			},
		);
	}

	app.get("/api/reload", (req, res) => {
		res.setHeader("Content-Type", "text/event-stream");
		res.setHeader("Cache-Control", "no-cache, no-transform");
		res.setHeader("Connection", "keep-alive");
		res.flushHeaders();
		res.write(":ok\n\n");

		sseClients.add(res);
		req.on("close", () => {
			sseClients.delete(res);
		});
	});

	app.use("/assets", express.static(clientPath));
	app.use("/docs-assets", express.static(options.docsDir));
	if (options.review) app.use("/review-assets", express.static(reviewDir));
	app.get(["/", "/{*splat}"], (_req, res) => {
		const html = options.review
			? clientIndexHtml.replace("<body>", '<body data-review="on">')
			: clientIndexHtml;
		res.type("html").send(html);
	});

	app.use(
		(
			error: unknown,
			_req: express.Request,
			res: express.Response,
			_next: express.NextFunction,
		) => {
			const message = error instanceof Error ? error.message : "Unknown error";
			res.status(500).json({ error: message });
		},
	);

	await setupWatchers(
		options.singleFile
			? path.resolve(options.docsDir, options.singleFile)
			: options.docsDir,
	);

	const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
		const instance = app.listen(options.port, () => resolve(instance));
	});

	heartbeatTimer = setInterval(() => {
		for (const client of sseClients) {
			try {
				client.write(":hb\n\n");
			} catch {
				sseClients.delete(client);
			}
		}
	}, HEARTBEAT_INTERVAL_MS);

	getAllPages().catch(() => {});

	const address = server.address();
	const port =
		typeof address === "object" && address ? address.port : options.port;
	runningPort = port;

	return {
		app,
		site,
		port,
		close: () =>
			new Promise<void>((resolve, reject) => {
				if (reloadTimer) {
					clearTimeout(reloadTimer);
					reloadTimer = null;
				}
				if (heartbeatTimer) {
					clearInterval(heartbeatTimer);
					heartbeatTimer = null;
				}
				for (const client of sseClients) {
					try {
						client.end();
					} catch {
						// ignore
					}
				}
				sseClients.clear();
				watchers.forEach((watcher) => watcher.close());
				server.close((error) => (error ? reject(error) : resolve()));
			}),
	};
}
