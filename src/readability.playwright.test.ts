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
			expect(await page.locator("#nav-toggle").isVisible()).toBe(false);
		} finally {
			await browser.close();
			await server.close();
		}
	});
});
