import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import { exportStatic } from "./export-static.js";

vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(".tmp-test-multiword");
let outputFile: string;
let browser: Browser;

beforeAll(async () => {
	await fs.mkdir(root, { recursive: true });
	await fs.writeFile(path.join(root, "README.md"), "# Home\n\nNothing here.\n");
	await fs.writeFile(
		path.join(root, "check.md"),
		"# Check\n\nThe log shows `availability bitset otdsversion mismatch for X`.\n\nFehler `availability bitset` **otdsversion** mismatch here.\n\n| Spalte | Wert |\n|---|---|\n| `foo` bar baz | `zebracode` |\n",
	);
	outputFile = path.join(root, "docs.html");
	await exportStatic({ docsDir: root, outputFile, mermaid: "" });
	browser = await chromium.launch();
});

afterAll(async () => {
	await browser.close();
	await fs.rm(root, { recursive: true, force: true });
});

async function highlightsFor(query: string) {
	const page = await (await browser.newContext({ offline: true })).newPage();
	await page.goto(`file://${outputFile}`);
	await page.waitForSelector("#page-content h1");
	await page.keyboard.press("/");
	await page.fill("#search-input", query);
	await page.waitForSelector(".search-result");
	await page.click(".search-result");
	await page.waitForSelector("mark.search-highlight-body");
	return page.$$eval("mark.search-highlight-body", (m) => m.map((x) => x.textContent));
}

describe("highlighting across elements", () => {
	it("marks a match that runs from inline code into plain text", async () => {
		const marks = await highlightsFor("foo bar baz");
		expect(marks.join("")).toBe("foo bar baz");
	});

	it("marks a phrase across code and bold text, one mark per element", async () => {
		const marks = await highlightsFor("availability bitset otdsversion mismatch");
		expect(marks.join("")).toContain("availability bitset");
		expect(marks.join("")).toContain("otdsversion");
		expect(marks.length).toBeGreaterThan(2);
	});

	it("does not join text across table cells", async () => {
		const page = await (await browser.newContext({ offline: true })).newPage();
		await page.goto(`file://${outputFile}`);
		await page.waitForSelector("#page-content h1");
		await page.keyboard.press("/");
		await page.fill("#search-input", "bazzebracode");
		await page.waitForSelector(".search-result, .search-empty");
		expect(await page.locator("mark.search-highlight-body").count()).toBe(0);
	});
});

describe("multi-word search", () => {
	it("finds and highlights a phrase with a typo in one word", async () => {
		const page = await (await browser.newContext({ offline: true })).newPage();
		await page.goto(`file://${outputFile}`);
		await page.waitForSelector("#page-content h1");
		await page.keyboard.press("/");
		await page.fill("#search-input", "otdsversion mismach");
		await page.waitForSelector(".search-result");
		expect(await page.textContent(".search-result-path")).toBe("/check");
		await page.click(".search-result");
		await page.waitForSelector("mark.search-highlight-body");
		const marks = await page.$$eval("mark.search-highlight-body", (m) => m.map((x) => x.textContent));
		expect(marks.slice(0, 2)).toEqual(["otdsversion", "mismatch"]);
	});

	it("finds compact input and highlights the window it matched", async () => {
		const page = await (await browser.newContext({ offline: true })).newPage();
		await page.goto(`file://${outputFile}`);
		await page.waitForSelector("#page-content h1");
		await page.keyboard.press("/");
		await page.fill("#search-input", "otdsmismatch");
		await page.waitForSelector(".search-result");
		expect(await page.textContent(".search-result-path")).toBe("/check");
		await page.click(".search-result");
		await page.waitForSelector("mark.search-highlight-body");
		const marks = await page.$$eval("mark.search-highlight-body", (m) => m.map((x) => x.textContent));
		expect(marks[0]).toBe("otdsversion mismatch");
	});

	it("does not match scattered characters", async () => {
		const page = await (await browser.newContext({ offline: true })).newPage();
		await page.goto(`file://${outputFile}`);
		await page.waitForSelector("#page-content h1");
		await page.keyboard.press("/");
		await page.fill("#search-input", "otdsbanana");
		await page.waitForSelector(".search-empty");
	});

	it("shows no result when one word is missing", async () => {
		const page = await (await browser.newContext({ offline: true })).newPage();
		await page.goto(`file://${outputFile}`);
		await page.waitForSelector("#page-content h1");
		await page.keyboard.press("/");
		await page.fill("#search-input", "otdsversion banana");
		await page.waitForSelector(".search-empty");
	});
});
