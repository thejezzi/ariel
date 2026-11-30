import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { startServer } from "./server.js";

const root = path.resolve(".tmp-test-review-ui");

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

describe("text selection review", () => {
	it("comments on selected text in a non-modal inline editor", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			"# Guide\n\nFirst paragraph for review.\n\nSecond paragraph follows.",
		);
		const server = await startServer({ docsDir: root, port: 0, review: true });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content [data-md-line]");
			const quote = await page.evaluate(() => {
				const paragraphs = document.querySelectorAll("#page-content p");
				const range = document.createRange();
				range.setStart(paragraphs[0].firstChild!, 0);
				range.setEnd(paragraphs[1].firstChild!, 6);
				const selection = window.getSelection()!;
				selection.removeAllRanges();
				selection.addRange(range);
				document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
				return selection.toString().replace(/\s+/g, " ").trim();
			});
			await page.waitForFunction(
				() => document.getElementById("page-processing-toast")?.hidden,
			);
			expect(await page.locator("#selection-toolbar").isVisible()).toBe(true);
			const alignment = await page.evaluate(() => {
				const selection = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
				const toolbar = document.getElementById("selection-toolbar")!.getBoundingClientRect();
				return Math.abs(
					selection.left + selection.width / 2 - (toolbar.left + toolbar.width / 2),
				);
			});
			expect(alignment).toBeLessThan(2);
			await page.locator("#selection-toolbar").click();
			expect(
				await page
					.locator("#comment-dialog")
					.evaluate((dialog) => (dialog as HTMLDialogElement).open),
			).toBe(true);
			expect(await page.locator("#comment-dialog").evaluate((dialog) => dialog.matches(":modal"))).toBe(false);
			expect(await page.locator("#comment-quote").textContent()).toBe(quote);
			const closeIsAboveQuote = await page.evaluate(() => {
				const close = document.getElementById("comment-cancel")!.getBoundingClientRect();
				const quote = document.getElementById("comment-quote")!.getBoundingClientRect();
				return close.bottom <= quote.top;
			});
			expect(closeIsAboveQuote).toBe(true);
			expect(await page.locator(".review-block-add, #review-panel").count()).toBe(0);

			await page.locator("#comment-text").fill("Tighten these paragraphs.");
			await page.locator("#comment-text").evaluate((textarea) => {
				const bytes = Uint8Array.from(
					atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
					(char) => char.charCodeAt(0),
				);
				const transfer = new DataTransfer();
				transfer.items.add(new File([bytes], "selection.png", { type: "image/png" }));
				textarea.dispatchEvent(new ClipboardEvent("paste", {
					bubbles: true,
					cancelable: true,
					clipboardData: transfer,
				}));
			});
			await page.waitForSelector("#comment-shot:not([hidden])");
			await page.locator("#comment-save").click();
			await page.waitForFunction(
				() =>
					!(document.getElementById("comment-dialog") as HTMLDialogElement | null)
						?.open,
			);

			const response = await fetch(`http://127.0.0.1:${server.port}/api/review`);
			const store = await response.json();
			expect(store.comments).toHaveLength(1);
			expect(store.comments[0]).toMatchObject({
				line: 3,
				lineEnd: 5,
				quote,
				text: "Tighten these paragraphs.",
			});
			expect(store.comments[0].screenshot).toMatch(/^shots\/.+\.png$/);
			expect(Number.isInteger(store.comments[0].textStart)).toBe(true);
			expect(store.comments[0].textEnd).toBeGreaterThan(store.comments[0].textStart);
			await page.waitForSelector(".review-annotation");
			const annotationCount = await page.locator(".review-annotation").count();
			expect(annotationCount).toBeGreaterThan(1);

			await page.reload();
			await page.waitForSelector(".review-annotation");
			expect(await page.locator(".review-annotation").count()).toBe(annotationCount);
			await page.locator(".review-annotation").first().click();
			expect(await page.locator("#comment-text").inputValue()).toBe(
				"Tighten these paragraphs.",
			);
			expect(
				await page
					.locator("#comment-text")
					.evaluate((textarea) => (textarea as HTMLTextAreaElement).readOnly),
			).toBe(true);
			expect(await page.locator("#comment-save").textContent()).toBe("Close");
			expect(await page.locator(".comment-anchor").count()).toBe(0);
			await page.locator("#comment-save").click();
			await page.waitForFunction(
				() => !(document.getElementById("comment-dialog") as HTMLDialogElement | null)?.open,
			);
		} finally {
			await browser.close();
			await server.close();
		}
	});

	it("reviews visual elements and manages them in the overview", async () => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			`# Visual review

| Name | Value |
| --- | --- |
| A | B |

![Architecture](diagram.png)

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

\`\`\`ts
const answer = 42;
\`\`\`
`,
		);
		await fs.writeFile(
			path.join(root, "diagram.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				"base64",
			),
		);
		const server = await startServer({ docsDir: root, port: 0, review: true });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.route(
				"https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs",
				(route) => route.fulfill({
					contentType: "application/javascript",
					body: "export default { initialize() {}, async run() {}, async render() { return { svg: '<svg></svg>' }; } };",
				}),
			);
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForFunction(
				() => document.getElementById("page-processing-toast")?.hidden,
			);
			for (const kind of ["table", "image", "code", "mermaid"]) {
				await page.locator(`[data-review-kind="${kind}"]`).click();
				expect({
					kind,
					open: await page
						.locator("#comment-dialog")
						.evaluate((dialog) => (dialog as HTMLDialogElement).open),
				}).toEqual({ kind, open: true });
				await page.locator("#comment-text").fill(`${kind} needs work`);
				await page.locator("#comment-save").click();
				await page.waitForFunction(
					() => !(document.getElementById("comment-dialog") as HTMLDialogElement | null)?.open,
				);
			}

			await page.locator("#review-overview").click();
			await page.waitForSelector(".review-overview-item");
			expect(await page.locator(".review-overview-item").count()).toBe(4);
			expect(await page.locator(".review-overview-kind").allTextContents()).toEqual([
				"table", "image", "code", "mermaid",
			]);
			await page.locator(".review-overview-source").first().click();
			await page.waitForSelector("#page-content table");
			expect(page.url().endsWith("/README")).toBe(true);
			await page.locator("#review-overview").click();
			await page.waitForSelector(".review-overview-item");
			await page.locator(".review-overview-delete").first().click();
			await page.waitForFunction(
				() => document.querySelectorAll(".review-overview-item").length === 3,
			);
			const store = await (await fetch(`http://127.0.0.1:${server.port}/api/review`)).json();
			expect(store.comments).toHaveLength(3);
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await page.waitForSelector("#page-content table");
			expect(await page.locator("[data-review-comment-id]").count()).toBe(3);
		} finally {
			await browser.close();
			await server.close();
		}
	});
});
