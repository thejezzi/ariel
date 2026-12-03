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
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			// Review is opt-in through the settings menu, so the test switches it on.
			await page.addInitScript(() =>
				localStorage.setItem("docs-renderer-review-mode", "on"),
			);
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

	it.each([true, false])("loads overlapping text comments (saved offsets: %s)", async (savedOffsets) => {
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(
			path.join(root, "README.md"),
			"# Guide\n\nFirst paragraph for **review** with 📝 notes.\n\nSecond paragraph follows.",
		);
		await fs.writeFile(path.join(root, "next.md"), "# Next\n\nAnother page.");
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			// Review is opt-in through the settings menu, so the test switches it on.
			await page.addInitScript(() =>
				localStorage.setItem("docs-renderer-review-mode", "on"),
			);
			// Fixture writes must not race the explicit reload checks.
			await page.addInitScript(() => localStorage.setItem("docs-renderer-reload-mode", "off"));
			const errors: string[] = [];
			page.on("pageerror", (error) => errors.push(error.message));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			const initialProcessed = page.waitForResponse("**/api/page-processed/README");
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await initialProcessed;
			await page.waitForFunction(() => document.getElementById("page-processing-toast")?.hidden);
			const renderedText = await page.locator("#page-content").evaluate(
				(content) => content.textContent!.replace(/\s+/g, " "),
			);
			const comments: Array<{ id: string; quote: string; text: string }> = [];
			for (const quote of [
				"paragraph for review",
				"First paragraph for review with 📝 notes.",
				"paragraph for review",
			]) {
				const textStart = renderedText.indexOf(quote);
				expect(textStart).toBeGreaterThanOrEqual(0);
				const response = await page.request.post(`http://127.0.0.1:${server.port}/api/review`, {
					data: {
						routePath: "README", line: 3, lineEnd: 3, kind: "text", quote,
						text: `Comment ${comments.length + 1}`,
						...(savedOffsets ? { textStart, textEnd: textStart + quote.length } : {}),
					},
				});
				expect(response.ok()).toBe(true);
				comments.push((await response.json()).comments.at(-1));
			}

			for (let load = 0; load < 2; load++) {
				await page.route("**/api/page/README", async (route) => {
					await page.waitForFunction(() => document.getElementById("review-overview")?.textContent === "Open (3)");
					await route.continue();
				}, { times: 1 });
				const processedPage = page.waitForResponse("**/api/page-processed/README");
				await page.reload();
				await processedPage;
				await page.waitForFunction(() => document.getElementById("page-processing-toast")?.hidden);
				await page.waitForSelector(".review-annotation", { timeout: 3000 });
				for (const comment of comments) {
					const marks = page.locator(`.review-annotation[data-comment-id="${comment.id}"]`);
					expect((await marks.allTextContents()).join("")).toBe(comment.quote);
				}
				expect(await page.locator("#page-content h1").textContent()).toBe("Guide");
				expect(await page.locator("#page-content p").first().textContent()).toBe(
					"First paragraph for review with 📝 notes.",
				);
				expect(errors).toEqual([]);
			}

			const nestedMark = page.locator(".review-annotation .review-annotation").last();
			const commentId = await nestedMark.getAttribute("data-comment-id");
			const commentText = comments.find((comment) => comment.id === commentId)!.text;
			await nestedMark.dispatchEvent("click");
			expect(await page.locator("#comment-text").inputValue()).toBe(commentText);
			await page.locator("#comment-save").click();
			for (const key of ["Enter", "Space"]) {
				await nestedMark.press(key);
				expect(await page.locator("#comment-text").inputValue()).toBe(commentText);
				await page.locator("#comment-save").click();
			}
			await page.locator('#sidebar-tree a[href="/next"]').click();
			await page.waitForFunction(() => document.querySelector("#page-content h1")?.textContent === "Next");
			await page.locator('#sidebar-tree a[href="/README"]').click();
			await page.waitForSelector(".review-annotation");
			expect(await page.locator("#page-content h1").textContent()).toBe("Guide");
			expect(errors).toEqual([]);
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
		const server = await startServer({ docsDir: root, port: 0 });
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			// Review is opt-in through the settings menu, so the test switches it on.
			await page.addInitScript(() =>
				localStorage.setItem("docs-renderer-review-mode", "on"),
			);
			// Fixture writes must not trigger an auto-reload in the middle of the flow.
			await page.addInitScript(() => localStorage.setItem("docs-renderer-reload-mode", "off"));
			await page.route(
				"https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs",
				(route) => route.fulfill({
					contentType: "application/javascript",
					body: "export default { initialize() {}, async run() {}, async render() { return { svg: '<svg></svg>' }; } };",
				}),
			);
			const processedPage = page.waitForResponse("**/api/page-processed/README");
			await page.goto(`http://127.0.0.1:${server.port}/README`);
			await processedPage;
			await page.waitForFunction(
				() => document.getElementById("page-processing-toast")?.hidden,
			);
			for (const kind of ["table", "image", "code", "mermaid"]) {
				await page.locator(`[data-review-kind="${kind}"]`).click();
				// The dialog opens inside the click handler; a bare evaluate can
				// read it before the browser has applied showModal().
				await page.waitForFunction(
					() => (document.getElementById("comment-dialog") as HTMLDialogElement | null)?.open === true,
				);
				expect(await page.locator("#comment-quote").textContent()).not.toBe("");
				await page.locator("#comment-text").fill(`${kind} needs work`);
				await page.locator("#comment-save").click();
				await page.waitForFunction(
					() => !(document.getElementById("comment-dialog") as HTMLDialogElement | null)?.open,
				);
			}

			await page.locator("#settings-trigger").click();
			await page.waitForSelector("#settings-menu:not([hidden])");
			await page.locator("#review-overview").click();
			await page.waitForSelector(".review-overview-item");
			expect(await page.locator(".review-overview-item").count()).toBe(4);
			expect(await page.locator(".review-overview-kind").allTextContents()).toEqual([
				"table", "image", "code", "mermaid",
			]);
			await page.locator(".review-overview-source").first().click();
			await page.waitForSelector("#page-content table");
			expect(page.url().endsWith("/README")).toBe(true);
			await page.locator("#settings-trigger").click();
			await page.waitForSelector("#settings-menu:not([hidden])");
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
	}, 20_000);
});
