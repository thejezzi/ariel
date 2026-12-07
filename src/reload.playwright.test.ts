import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { startServer } from "./server.js";

const root = path.resolve(".tmp-test-live-reload");

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

async function writeDocs(files: Record<string, string>) {
	for (const [relative, content] of Object.entries(files)) {
		const file = path.join(root, relative);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, content);
	}
}

const longBody = Array.from({ length: 40 }, (_, index) => `Paragraph ${index} of the long page.`).join("\n\n");

describe("live reload", () => {
	it("swaps the page in place and keeps the scroll position", async () => {
		await writeDocs({
			"README.md": "# Home\n\nStart.\n",
			"guide.md": `# Guide\n\nFirst version.\n\n${longBody}\n`,
		});
		const server = await startServer({ docsDir: root, port: 0, watcher: true });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			// Keeps the test offline: no Mermaid download during the run.
			await page.route(
				"https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs",
				(route) => route.fulfill({
					contentType: "application/javascript",
					body: "export default { initialize() {}, async run() {}, async render() { return { svg: '<svg></svg>' }; } };",
				}),
			);
			const processed = page.waitForResponse("**/api/page-processed/guide");
			await page.goto(`http://127.0.0.1:${server.port}/guide`);
			await processed;
			await page.waitForFunction(
				() => document.getElementById("page-processing-toast")?.hidden,
			);
			await page.evaluate(() => window.scrollTo(0, 400));
			const scrollBefore = await page.evaluate(() => window.scrollY);
			expect(scrollBefore).toBeGreaterThan(0);
			// A full page load would wipe this marker.
			await page.evaluate(() => {
				(window as Window & { __arielMarker?: boolean }).__arielMarker = true;
			});

			await fs.writeFile(
				path.join(root, "guide.md"),
				`# Guide\n\nSecond version.\n\n${longBody}\n`,
			);

			await page.waitForFunction(
				() =>
					document
						.getElementById("page-content")
						?.textContent?.includes("Second version") === true,
			);
			expect(
				await page.evaluate(
					() => (window as Window & { __arielMarker?: boolean }).__arielMarker,
				),
			).toBe(true);
			expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
		} finally {
			await browser.close();
			await server.close();
		}
	}, 20_000);

	it("hides the reload control when the watcher is off", async () => {
		await writeDocs({ "README.md": "# Home\n\nStart.\n" });
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content h1");
			expect(await page.locator("#reload-mode-select").count()).toBe(0);
			expect(
				await page.locator(".app-sidebar-footer").textContent(),
			).not.toContain("Live reload");
		} finally {
			await browser.close();
			await server.close();
		}
	}, 20_000);

	// In manual mode the banner is the only reload path, so a banner that stays
	// after being used looks like the change was never applied.
	it("hides the banner once it has been used, and shows it for the next change", async () => {
		await writeDocs({ "README.md": "# Home\n\nFirst.\n" });
		const server = await startServer({ docsDir: root, port: 0, watcher: true });
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext();
			await context.addInitScript(() =>
				localStorage.setItem("docs-renderer-reload-mode", "manual"),
			);
			const page = await context.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content h1");
			// The watcher has to be listening before the file changes.
			await page.waitForTimeout(500);

			const bannerHidden = () =>
				page.evaluate(() => document.getElementById("reload-banner")!.hidden);
			await expect(bannerHidden()).resolves.toBe(true);

			await fs.writeFile(path.join(root, "README.md"), "# Home\n\nSecond.\n");
			await page.waitForFunction(
				() => document.getElementById("reload-banner")!.hidden === false,
			);

			await page.click("#reload-banner");
			await page.waitForFunction(() =>
				document.getElementById("page-content")?.textContent?.includes("Second"),
			);
			await expect(bannerHidden()).resolves.toBe(true);

			// The next change gets its own banner.
			await fs.writeFile(path.join(root, "README.md"), "# Home\n\nThird.\n");
			await page.waitForFunction(
				() => document.getElementById("reload-banner")!.hidden === false,
			);

			// Switching away from manual drops a banner nobody will click.
			await page.evaluate(() => {
				const select = document.getElementById("reload-mode-select") as HTMLSelectElement;
				select.value = "auto";
				select.dispatchEvent(new Event("change"));
			});
			await expect(bannerHidden()).resolves.toBe(true);
			await context.close();
		} finally {
			await browser.close();
			await server.close();
		}
	}, 25_000);

	// The banner is a claim about the open page. A save anywhere in the folder
	// used to raise it, so a click on it changed nothing and the notice was
	// noise rather than information.
	it("stays quiet when the change is on another page", async () => {
		await writeDocs({
			"README.md": "# Home\n\nStart.\n",
			"guide.md": "# Guide\n\nFirst version.\n",
			"other.md": "# Other\n\nUntouched.\n",
		});
		const server = await startServer({ docsDir: root, port: 0, watcher: true });
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext();
			await context.addInitScript(() =>
				localStorage.setItem("docs-renderer-reload-mode", "manual"),
			);
			const page = await context.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/guide`);
			await page.waitForSelector("#page-content h1");
			await page.waitForTimeout(500);

			const bannerHidden = () =>
				page.evaluate(() => document.getElementById("reload-banner")!.hidden);
			expect(await bannerHidden()).toBe(true);

			// Somewhere else in the docs folder: nothing to announce here.
			await fs.writeFile(path.join(root, "other.md"), "# Other\n\nEdited elsewhere.\n");
			// A page change reaches the client asynchronously; wait for the watcher
			// round trip rather than assuming it already arrived.
			await page.waitForTimeout(1500);
			expect(await bannerHidden()).toBe(true);

			// ...but the search index still follows, so the edit is findable.
			await page.keyboard.press("/");
			await page.waitForSelector("#search-overlay:not([hidden])");
			await page.fill("#search-input", "Edited elsewhere");
			await page.waitForSelector(".search-result-snippet");
			await page.keyboard.press("Escape");

			// A change to the open page still raises it.
			await fs.writeFile(path.join(root, "guide.md"), "# Guide\n\nSecond version.\n");
			await page.waitForFunction(
				() => document.getElementById("reload-banner")!.hidden === false,
			);

			// Navigating away is itself the update, so the banner goes with it.
			await page.locator('#sidebar-tree a[href="/other"]').click();
			await page.waitForSelector("#page-content h1");
			await page.waitForTimeout(600);
			expect(await bannerHidden()).toBe(true);
			expect(
				(await page.locator("#page-content").textContent())?.replace(/\s+/g, " "),
			).toContain("Edited elsewhere");
			await context.close();
		} finally {
			await browser.close();
			await server.close();
		}
	}, 25_000);
});
