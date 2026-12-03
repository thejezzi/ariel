import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { startServer } from "./server.js";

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
			// On desktop the toggle now collapses the nav instead of disappearing.
			expect(await page.locator("#nav-toggle").isVisible()).toBe(true);

			await page.locator("#nav-toggle").click();
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(false);
			// The choice survives a reload.
			await page.reload();
			await page.waitForSelector("#page-content h1");
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(false);
			await page.locator("#nav-toggle").click();
			expect(await page.locator("#docs-sidebar").isVisible()).toBe(true);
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
			await page.waitForSelector("#mermaid-dialog[open]");
			const box = await page.locator("#mermaid-dialog").boundingBox();
			expect(box).toEqual({ x: 0, y: 0, width: 1280, height: 900 });
		} finally {
			await browser.close();
			await server.close();
		}
	});
});
