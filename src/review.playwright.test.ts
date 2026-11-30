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
			await page.locator("#selection-toolbar").click();
			expect(
				await page
					.locator("#comment-dialog")
					.evaluate((dialog) => (dialog as HTMLDialogElement).open),
			).toBe(true);
			expect(await page.locator("#comment-dialog").evaluate((dialog) => dialog.matches(":modal"))).toBe(false);
			expect(await page.locator("#comment-quote").textContent()).toBe(quote);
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
		} finally {
			await browser.close();
			await server.close();
		}
	});
});
