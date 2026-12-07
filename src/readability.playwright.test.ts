import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromium } from "playwright";
import { startServer } from "./server.js";

vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(".tmp-test-readable-ui");

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

describe("readable documentation layout", () => {
	it("puts content first on mobile and uses readable body typography", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home\n\nReadable body text.");
		await fs.writeFile(path.join(root, "guide.md"), "# Guide\n\nAnother page.");
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content p");
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(false);
			expect(await page.locator("#nav-toggle").isVisible()).toBe(true);
			expect(await page.locator("#page-content h1").textContent()).toBe("Home");
			expect(await page.locator("#nav-toggle").evaluate((button) => button.getBoundingClientRect().height)).toBe(44);

			await page.locator("#nav-toggle").click();
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(true);
			expect(await page.locator("#nav-toggle").getAttribute("aria-expanded")).toBe("true");
			await page.locator("#sidebar-tree a", { hasText: "Guide" }).click();
			await page.waitForFunction(() => document.querySelector("#page-content h1")?.textContent === "Guide");
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(false);
			expect(await page.locator("#nav-toggle").getAttribute("aria-expanded")).toBe("false");
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

			await page.setViewportSize({ width: 1280, height: 900 });
			const typography = await page.locator("#page-content p").evaluate((paragraph) => {
				const style = getComputedStyle(paragraph);
				return { fontSize: style.fontSize, lineHeight: style.lineHeight };
			});
			expect(typography).toEqual({ fontSize: "17px", lineHeight: "32px" });
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(true);
			// The word button is the phone's; desktop collapses from inside the nav
			// (covered in ui-layout.playwright.test.ts).
			expect(await page.locator("#nav-toggle").isVisible()).toBe(false);
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("opens the mermaid diagram across the whole viewport", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			"# Diagram\n\n```mermaid\nflowchart LR\n  A --> B\n```\n",
		);
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
			await page.route(
				"https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs",
				(route) => route.fulfill({
					contentType: "application/javascript",
					body: "export default { initialize() {}, async run() {}, async render() { return { svg: '<svg viewBox=\"0 0 400 200\"></svg>' }; } };",
				}),
			);
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.getByRole("button", { name: "Fullscreen" }).click();
			await page.waitForSelector("#media-dialog[open]");
			const box = await page.locator("#media-dialog").boundingBox();
			expect(box).toEqual({ x: 0, y: 0, width: 1280, height: 900 });
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("gives a standalone image an expand action and opens it on click", async () => {
		await fs.mkdir(path.join(root, "media"), { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			"# Shots\n\n![Wide shot](media/wide.svg)\n\nText with an ![inline](media/wide.svg) image.\n",
		);
		await fs.writeFile(
			path.join(root, "media", "wide.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#38bdf8"/></svg>',
		);
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			// Wide enough that the reading column leaves room to break out into;
			// at 1280 the prose already fills the main column.
			const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content img");

			// Only the standalone image is promoted to a figure; the one inside a
			// sentence keeps its line.
			await expect(page.locator("#page-content .media-wrap").count()).resolves.toBe(1);
			// The image opens itself, so there is no Fullscreen button beside it.
			await expect(page.locator("#page-content .media-actions button", { hasText: "Fullscreen" }).count()).resolves.toBe(0);

			// Back to compact: the default is expanded, where Expand has no room.
			await page.locator("#settings-trigger").click();
			await page.selectOption("#width-select", "compact");
			await page.keyboard.press("Escape");
			const prose = await page.locator(".doc-prose").boundingBox();
			const expand = page.locator("#page-content .media-expand");
			await expand.click();
			const expanded = await page.locator("#page-content .media-wrap").boundingBox();
			expect(expanded!.width).toBeGreaterThan(prose!.width);

			await page.locator("#page-content .media-wrap img").click();
			await page.waitForSelector("#media-dialog[open]");
			const dialog = await page.locator("#media-dialog").boundingBox();
			expect(dialog).toEqual({ x: 0, y: 0, width: 1600, height: 1000 });
			// Fitted to the viewport rather than blown up past it.
			const shown = await page.locator("#media-dialog img").boundingBox();
			expect(shown!.width).toBeLessThanOrEqual(1600);
			expect(shown!.height).toBeLessThanOrEqual(1000);
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("pans a maximized image when the drag starts on the image itself", async () => {
		await fs.mkdir(path.join(root, "media"), { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Shots\n\n![Wide shot](media/wide.svg)\n");
		await fs.writeFile(
			path.join(root, "media", "wide.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#38bdf8"/></svg>',
		);
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.locator("#page-content .media-wrap img").click();
			await page.waitForSelector("#media-dialog[open]");
			const img = page.locator("#media-dialog img");
			const before = await img.boundingBox();
			// A native image drag would swallow these moves and the pan would stay 0.
			await page.mouse.move(before!.x + before!.width / 2, before!.y + before!.height / 2);
			await page.mouse.down();
			await page.mouse.move(before!.x + before!.width / 2 + 80, before!.y + before!.height / 2 + 40, { steps: 8 });
			await page.mouse.up();
			const after = await img.boundingBox();
			expect(Math.round(after!.x - before!.x)).toBe(80);
			expect(Math.round(after!.y - before!.y)).toBe(40);
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("flashes the whole table cell for an empty anchor inside it", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "README.md"), "# Home\n\nstart\n");
		await fs.writeFile(
			path.join(root, "kontakte.md"),
			`# Kontakte\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i}.\n`).join("\n")}\n| Thema | Name |\n|---|---|\n| PM | <a id="max-muster"></a>Max Muster |\n\n${Array.from({ length: 40 }, (_, i) => `Paragraph ${i}.\n`).join("\n")}`,
		);
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
			await page.goto(`http://127.0.0.1:${server.port}/kontakte#max-muster`);
			await page.waitForSelector(".anchor-target-flash");
			const flashed = page.locator(".anchor-target-flash");
			expect(await flashed.evaluate((el) => el.tagName)).toBe("TD");
			expect(await flashed.textContent()).toBe("Max Muster");
			const box = await flashed.boundingBox();
			expect(box!.width).toBeGreaterThan(40);
			// Not hidden behind the fixed header: fully inside the viewport.
			expect(box!.y).toBeGreaterThan(0);
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("pins a table header on scroll and opens the table fullscreen", async () => {
		await fs.mkdir(root, { recursive: true });
		const rows = Array.from(
			{ length: 40 },
			(_, index) => `| ${index} | value ${index} | more text ${index} | extra ${index} |`,
		).join("\n");
		await fs.writeFile(
			path.join(root, "README.md"),
			`# Tables\n\n| column one | column two | column three | column four |\n|---|---|---|---|\n${rows}\n`,
		);
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content table");

			const head = page.locator(".table-sticky-head");
			// Nothing to pin while the real header is on screen.
			await expect(head.isVisible()).resolves.toBe(false);

			// Scroll until the real header is above the viewport but rows remain.
			const headerBottom = await page.evaluate(
				() =>
					document.querySelector("#page-content thead")!.getBoundingClientRect().bottom +
					window.scrollY,
			);
			await page.mouse.wheel(0, headerBottom + 300);
			await page.waitForSelector(".table-sticky-head:not([hidden])");

			const geometry = await page.evaluate(() => {
				const copy = document.querySelector(".table-sticky-head")!;
				const thead = document.querySelector("#page-content thead")!;
				const cells = (root: Element) =>
					[...root.querySelectorAll("th")].map((cell) =>
						Math.round(cell.getBoundingClientRect().width),
					);
				const left = (root: Element) =>
					Math.round(root.querySelector("th")!.getBoundingClientRect().left);
				return {
					top: Math.round(copy.getBoundingClientRect().top),
					copyCellLeft: left(copy),
					realCellLeft: left(thead),
					copyCells: cells(copy),
					realCells: cells(thead),
					font: getComputedStyle(copy.querySelector("th")!).fontSize,
					realFont: getComputedStyle(thead.querySelector("th")!).fontSize,
				};
			});
			expect(geometry.top).toBe(0);
			// The copy has to line up with the table it stands in for.
			expect(geometry.copyCellLeft).toBe(geometry.realCellLeft);
			expect(geometry.copyCells).toEqual(geometry.realCells);
			expect(geometry.font).toBe(geometry.realFont);

			await page.getByRole("button", { name: "Fullscreen" }).click();
			await page.waitForSelector("#media-dialog[open]");
			expect(await page.getAttribute("#media-dialog", "data-mode")).toBe("scroll");

			// In the dialog the header pins to the scroll container, not the page.
			await page.evaluate(() => {
				document.querySelector<HTMLElement>(".media-dialog-body")!.scrollTop = 400;
			});
			const pinned = await page.evaluate(() => {
				const body = document.querySelector(".media-dialog-body")!;
				const th = document.querySelector(".media-dialog-body thead th")!;
				return {
					bodyTop: Math.round(body.getBoundingClientRect().top),
					thTop: Math.round(th.getBoundingClientRect().top),
					scrolled: (body as HTMLElement).scrollTop,
				};
			});
			expect(pinned.scrolled).toBeGreaterThan(0);
			expect(pinned.thTop).toBe(pinned.bodyTop);
		} finally {
			await browser.close();
			await server.close();
		}
	});
});
