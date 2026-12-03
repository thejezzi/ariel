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
});
