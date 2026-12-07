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
		"# Check\n\nThe log shows `availability bitset otdsversion mismatch for X`.\n",
	);
	outputFile = path.join(root, "docs.html");
	await exportStatic({ docsDir: root, outputFile, mermaid: "" });
	browser = await chromium.launch();
});

afterAll(async () => {
	await browser.close();
	await fs.rm(root, { recursive: true, force: true });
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
		expect(marks).toEqual(["otdsversion", "mismatch"]);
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
		expect(marks).toEqual(["otdsversion mismatch"]);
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
