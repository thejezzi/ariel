import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { exportStatic } from "./export-static.js";

const root = path.resolve(".tmp-test-highlight-themes");
const THEMES = ["system", "light", "dark", "dracula", "tokyo-night", "catppuccin", "sublime"];

let outputFile: string;
let browser: Browser;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
	await fs.mkdir(path.join(root, "guides"), { recursive: true });
	await fs.writeFile(
		path.join(root, "README.md"),
		"# Home\n\nOpen the [widget guide](guides/guide.md#setup).\n",
	);
	await fs.writeFile(
		path.join(root, "guides", "guide.md"),
		"---\ntitle: Widget guide\n---\n\n# Widget guide\n\nIntro.\n\n## Setup\n\nWidget setup instructions.\n\n## Other\n\nAnother widget mention. More instructions here.\n",
	);
	outputFile = path.join(root, "docs.html");
	// No network access is needed for these measurements.
	await exportStatic({ docsDir: root, outputFile, mermaid: "" });
	browser = await chromium.launch();
});

afterAll(async () => {
	for (const context of contexts) await context.close();
	await browser.close();
	await fs.rm(root, { recursive: true, force: true });
});

async function openSearchResult(theme: string) {
	const context = await browser.newContext({ offline: true });
	contexts.push(context);
	const page = await context.newPage();
	await page.addInitScript((selected) => localStorage.setItem("docs-renderer-theme", selected), theme);
	await page.goto(`file://${outputFile}`);
	await page.waitForSelector("#page-content h1");
	await page.keyboard.press("/");
	await page.fill("#search-input", "widget");
	await page.waitForSelector(".search-result-title .search-highlight");
	return page;
}

// The measured styles are opaque RGB colors. Reading the channels directly is
// deterministic; a canvas pixel probe occasionally returned a stale pixel.
async function contrast(page: import("playwright").Page, selector: string) {
	const locator = page.locator(selector).first();
	await locator.waitFor();
	await page.waitForFunction((target) => {
		const element = document.querySelector(target);
		if (!element) return false;
		const style = getComputedStyle(element);
		return style.color !== "" && style.backgroundColor !== "";
	}, selector);
	return locator.evaluate((element) => {
		const parse = (color: string) => {
			if (!color.startsWith("rgb"))
				throw new Error(JSON.stringify({
					color,
					foreground: style.color,
					background: style.backgroundColor,
					html: element.outerHTML.slice(0, 180),
				}));
			const [r, g, b] = color.match(/[\d.]+/g)!.map(Number);
			return { r, g, b };
		};
		const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
			const channel = (value: number) => {
				const scaled = value / 255;
				return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
			};
			return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
		};
		const style = getComputedStyle(element);
		const foreground = parse(style.color);
		const background = parse(style.backgroundColor);
		const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
		return (light + 0.05) / (dark + 0.05);
	});
}

describe("search and anchor highlighting", () => {
	for (const theme of THEMES) {
		it(`keeps text readable in ${theme}`, async () => {
			const page = await openSearchResult(theme);
			try {
				expect(await contrast(page, ".search-result-title .search-highlight")).toBeGreaterThanOrEqual(4.5);

				// "instructions" occurs in body text only, so there is no anchor and
				// the usual current-match navigation applies.
				await page.fill("#search-input", "instructions");
				await page.waitForFunction(() =>
					document.querySelector(".search-result-snippet")?.textContent?.includes("instructions"),
				);
				await page.locator(".search-result").first().click();
				await page.waitForSelector("mark.search-highlight-current");
				expect(await contrast(page, "mark.search-highlight-current")).toBeGreaterThanOrEqual(4.5);
				expect(await contrast(page, "mark.search-highlight-body:not(.search-highlight-current)")).toBeGreaterThanOrEqual(4.5);

				// Cross-page anchor navigation is a separate case: it deliberately has
				// no current search match.
				await page.goto(`file://${outputFile}#/README`);
				// Freeze the first frame before the class is added, so the measurement
				// cannot race animation registration or the 1.8s timeout.
				await page.addStyleTag({
					content: ".anchor-target-flash { animation-play-state: paused !important; animation-delay: 0s !important; }",
				});
				await page.locator('#page-content a[href="#/guides/guide#setup"]').click();
				const heading = page.locator("#setup.anchor-target-flash");
				await heading.waitFor();
				expect(await contrast(page, "#setup.anchor-target-flash")).toBeGreaterThanOrEqual(4.5);
			} finally {
				await page.close();
			}
		});
	}
});
