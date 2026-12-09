import fs from "node:fs/promises";
import { unwatchFile, watch, watchFile, type FSWatcher } from "node:fs";
import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { buildSiteData, findPageNodeByRoute } from "./tree.js";
import { IGNORED_DIR_NAMES } from "./utils.js";
import { renderDocument } from "./render.js";
import { getClientDir } from "./client-assets.js";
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
import { DEFAULT_LOGO_PATH, resolveCustomLogo } from "./config.js";
import { QueryError, loginService, runQuery } from "./queries.js";

export interface StartServerOptions {
	docsDir: string;
	port: number;
	singleFile?: string;
	// Docs-relative globs or names to leave out, e.g. "drafts".
	exclude?: string[];
	respectGitIgnore?: boolean;
	// Review ships with every run and is switched on in the settings menu; there
	// is no flag for it any more.
	// --watcher: push changes to open pages. Off by default, since watching a
	// large docs folder costs file descriptors and wakes up on every save.
	watcher?: boolean;
}

// Try to set up a single recursive watcher. Returns the watcher on success,
// or null when the platform/Node version does not support recursive watching
// (in which case callers fall back to one watcher per directory).
function isIgnoredWatchPath(rootDir: string, filename: unknown): boolean {
	if (!filename) return false;
	const relative = path.relative(
		rootDir,
		path.resolve(rootDir, filename.toString()),
	);
	return IGNORED_DIR_NAMES.includes(relative.split(path.sep)[0]);
}

function tryRecursiveWatcher(
	rootDir: string,
	onChange: () => void,
): FSWatcher | null {
	try {
		const watcher = watch(rootDir, { recursive: true }, (_event, filename) => {
			if (!isIgnoredWatchPath(rootDir, filename)) onChange();
		});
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
		exclude: options.exclude,
		respectGitIgnore: options.respectGitIgnore,
	});
	const clientPath = getClientDir();
	const clientIndexHtml = await fs.readFile(
		path.join(clientPath, "index.html"),
		"utf8",
	);

	let cachedSite: Awaited<ReturnType<typeof buildSiteData>> | null = null;
	let cachedPages: Awaited<ReturnType<typeof renderDocument>>[] | null = null;
	// Routes in the tree that failed to render. They still exist for link checks.
	let failedRoutes: string[] = [];
	let pageCache = new Map<string, Awaited<ReturnType<typeof renderDocument>>>();
	let watchers: Array<{ close: () => void }> = [];
	const sseClients = new Set<express.Response>();
	let reloadTimer: NodeJS.Timeout | null = null;
	let heartbeatTimer: NodeJS.Timeout | null = null;
	const RELOAD_DEBOUNCE_MS = 150;
	const HEARTBEAT_INTERVAL_MS = 30_000;
	const reviewDir = reviewDirFor(options.docsDir);

	function invalidateCache() {
		cachedSite = null;
		cachedPages = null;
		failedRoutes = [];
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
		for (const watcher of watchers) watcher.close();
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
				const watcher = watch(dir, (_event, filename) => {
					if (isIgnoredWatchPath(rootDir, path.join(dir, filename?.toString() ?? ""))) {
						return;
					}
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
			exclude: options.exclude,
			respectGitIgnore: options.respectGitIgnore,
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
		// One page that fails to compile must not take the whole site down: the
		// search index and the broken-link pass render every page, so a single
		// throw used to fail both endpoints and leave search with no documents.
		const rendered = await Promise.all(
			fileNodes.map(async (item) => {
				try {
					return await getRenderedPage(item.filePath, item.routePath);
				} catch (error) {
					console.error(
						`Could not render ${item.routePath}: ${
							error instanceof Error ? error.message : String(error)
						}`,
					);
					return null;
				}
			}),
		);
		failedRoutes = fileNodes
			.filter((_, index) => rendered[index] === null)
			.map((item) => item.routePath);
		cachedPages = rendered.filter(
			(page): page is NonNullable<typeof page> => page !== null,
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
				page: annotateBrokenLinks(page, pages, failedRoutes),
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

	app.use("/api/review", express.json());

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
			const { routePath, line, lineEnd, quote, text, screenshot, kind, textStart, textEnd } =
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

			const anchorLine = Number(line);
			const anchorEnd = Number(lineEnd);
			if (
				!Number.isInteger(anchorLine) ||
				!Number.isInteger(anchorEnd) ||
				anchorLine < 1 ||
				anchorEnd < anchorLine ||
				!String(quote ?? "").trim()
			) {
				res.status(400).json({ error: "A review target is required" });
				return;
			}

			let storedScreenshot: string | undefined;
			if (screenshot !== undefined) {
				if (
					typeof screenshot !== "string" ||
					!/^shots\/[0-9a-f-]{36}\.png$/.test(screenshot)
				) {
					res.status(400).json({ error: "Invalid screenshot" });
					return;
				}
				try {
					await fs.access(path.join(reviewDir, screenshot));
					storedScreenshot = screenshot;
				} catch {
					res.status(400).json({ error: "Screenshot not found" });
					return;
				}
			}

			const targetKind = kind ?? "text";
			const selectionStart = textStart === undefined ? undefined : Number(textStart);
			const selectionEnd = textEnd === undefined ? undefined : Number(textEnd);
			if (
				selectionStart !== undefined &&
				(selectionEnd === undefined ||
					!Number.isInteger(selectionStart) ||
					!Number.isInteger(selectionEnd) ||
					selectionStart < 0 ||
					selectionEnd <= selectionStart)
			) {
				res.status(400).json({ error: "Invalid text offsets" });
				return;
			}
			if (!["text", "table", "image", "code", "mermaid"].includes(targetKind)) {
				res.status(400).json({ error: "Invalid review target type" });
				return;
			}

			const store = await loadReview(reviewDir, options.docsDir);
			store.comments.push({
				id: crypto.randomUUID(),
				number: nextCommentNumber(store),
				routePath: payload.node.routePath,
				filePath: toPosixRelative(options.docsDir, payload.node.filePath!),
				line: anchorLine,
				lineEnd: anchorEnd,
				textStart: selectionStart,
				textEnd: selectionEnd,
				quote: String(quote),
				kind: targetKind,
				text: String(text).trim(),
				screenshot: storedScreenshot,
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
			const comment = store.comments.find((item) => item.id === req.params.id);
			if (!comment) {
				res.status(404).json({ error: "Comment not found" });
				return;
			}
			store.comments = store.comments.filter(
				(item) => item.id !== comment.id,
			);
			const saved = await saveReview(reviewDir, store);
			if (comment.screenshot && /^shots\/[0-9a-f-]{36}\.png$/.test(comment.screenshot)) {
				await fs.unlink(path.join(reviewDir, comment.screenshot)).catch(() => {});
			}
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
				if (
					!Buffer.isBuffer(req.body) ||
					req.body.length < 8 ||
					!req.body.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
				) {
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

	// Tokens and sessions live on this machine, so only local browsers may use them.
	const isLocal = (req: express.Request) =>
		/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? "");
	const queryFailure = (res: express.Response, error: unknown) => {
		const known = error instanceof QueryError;
		res.status(known ? error.status : 500).json({
			error: error instanceof Error ? error.message : "Unknown error",
			code: known ? error.code : undefined,
		});
	};

	app.get("/api/query/:name", async (req, res) => {
		if (!isLocal(req)) return void res.status(403).json({ error: "Nur lokal erlaubt" });
		try {
			res.json(await runQuery(options.docsDir, req.params.name, req.query));
		} catch (error) {
			queryFailure(res, error);
		}
	});

	app.post("/api/login/:service", async (req, res) => {
		// Cross-site pages must not be able to pop up a login window.
		if (!isLocal(req) || req.headers["sec-fetch-site"] === "cross-site")
			return void res.status(403).json({ error: "Nur lokal erlaubt" });
		try {
			await loginService(options.docsDir, req.params.service);
			res.json({ ok: true });
		} catch (error) {
			queryFailure(res, error);
		}
	});

	app.get("/api/reload", (req, res) => {
		// Without --watcher the SPA fallback would answer with HTML, which an
		// EventSource only reports as a cryptic MIME error.
		if (!options.watcher)
			return void res.status(404).json({ error: "Watcher ist aus (--watcher)" });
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
	app.use("/review-assets", express.static(reviewDir));
	app.get(["/", "/{*splat}"], (_req, res) => {
		Promise.all([
			fs
				.access(path.join(options.docsDir, "elements.js"))
				.then(() => true, () => false),
			resolveCustomLogo(options.docsDir),
		]).then(([elements, customLogo]) => {
			// data-elements: the client loads the optional elements.js only when it exists.
			const attributes = [
				options.watcher ? 'data-watcher="on"' : "",
				elements ? 'data-elements="on"' : "",
			].filter(Boolean);
			const openTag = attributes.length ? `<body ${attributes.join(" ")}>` : "<body>";
			let html = clientIndexHtml.replace("<body>", openTag);
			if (customLogo) {
				html = html.replace(
					`src="${DEFAULT_LOGO_PATH}"`,
					() => `src="${customLogo.url}"`,
				);
			}
			res.type("html").send(html);
		});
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

	if (options.watcher)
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
				for (const watcher of watchers) watcher.close();
				server.close((error) => (error ? reject(error) : resolve()));
			}),
	};
}
