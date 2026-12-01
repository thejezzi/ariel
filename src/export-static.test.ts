import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { exportStatic } from "./export-static.js";

const root = path.resolve(".tmp-test-static-export");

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

// Keeps the suite offline: no Mermaid download during export.
async function exportDocs(exclude?: string[]) {
	const outputFile = path.join(root, "out", "docs.html");
	const result = await exportStatic({ docsDir: root, outputFile, mermaid: "", exclude });
	return { ...result, html: await fs.readFile(outputFile, "utf8") };
}

describe("static export", () => {
	it("writes one self-contained html file with every page", async () => {
		await writeDocs({
			"README.md": "# Home\n\nStart [here](guides/install.md#setup).",
			"guides/install.md": "# Install\n\n## Setup\n\nRun it.\n",
		});

		const { html, pages } = await exportDocs();

		expect(pages).toBe(2);
		expect(html).toContain("<style>");
		expect(html).toContain("window.__DOCS_DATA__");
		expect(html).not.toContain('href="/assets/styles.css"');
		expect(html).not.toContain('src="/assets/app.js"');
		expect(html).toContain("Run it.");
	});

	it("inlines local images as data urls", async () => {
		await writeDocs({
			"README.md": "# Home\n\n![Logo](media/logo.svg)\n",
			"media/logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
		});

		const { html, assets } = await exportDocs();

		expect(assets).toBe(1);
		expect(html).toContain("data:image/svg+xml;base64,");
		expect(html).not.toContain("/docs-assets/media/logo.svg");
	});

	it("renders and navigates offline in a browser", async () => {
		await writeDocs({
			"README.md": "# Home\n\nGo to [the guide](guides/install.md).\n",
			"guides/install.md": "# Install\n\n## Setup\n\nRun `npm install`.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");
			expect(await page.locator("#page-content h1").textContent()).toBe("Home");

			await page.locator('#page-content a[href="#/guides/install"]').click();
			await page.waitForFunction(
				() => document.querySelector("#page-content h1")?.textContent === "Install",
			);
			expect(await page.locator("#page-toc a").allTextContents()).toContain("Setup");
		} finally {
			await browser.close();
		}
	});

	it("opens the exported page from a deep link", async () => {
		await writeDocs({
			"README.md": "# Home\n",
			"guides/install.md": "# Install\n\nBody.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(`file://${outputFile}#/guides/install`);
			await page.waitForSelector("#page-content h1");
			expect(await page.locator("#page-content h1").textContent()).toBe("Install");
		} finally {
			await browser.close();
		}
	});

	it("leaves excluded pages out of the export and its search", async () => {
		await writeDocs({
			"README.md": "# Home\n\nVisible body.\n",
			"drafts/wip.md": "# Wip\n\nSecret drafting notes.\n",
		});

		const { html, pages } = await exportDocs(["drafts"]);

		expect(pages).toBe(1);
		expect(html).toContain("Visible body.");
		expect(html).not.toContain("Secret drafting notes.");
	});
});
