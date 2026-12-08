import { execFileSync } from "node:child_process";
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
async function exportDocs(exclude?: string[], respectGitIgnore = false) {
	const outputFile = path.join(root, "out", "docs.html");
	const result = await exportStatic({
		docsDir: root,
		outputFile,
		mermaid: "",
		exclude,
		respectGitIgnore,
	});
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
		expect(html).not.toContain('src="/assets/ariel-logo.svg"');
	});

	it("inlines a custom logo configured in ariel.config.json", async () => {
		const customSvg = "<svg xmlns='http://www.w3.org/2000/svg'><title>Custom</title></svg>";
		await writeDocs({
			"README.md": "# Home\n",
			"brand/logo.svg": customSvg,
			"ariel.config.json": JSON.stringify({ logo: "brand/logo.svg" }),
		});

		const { html } = await exportDocs();
		const expected = `data:image/svg+xml;base64,${Buffer.from(customSvg).toString("base64")}`;

		expect(html).toContain(`src="${expected}"`);
		expect(html).not.toContain('src="/assets/ariel-logo.svg"');
	});

	it("carries elements.js into the export so custom elements still upgrade", async () => {
		await writeDocs({
			"README.md": "# Home\n\n<hello-badge name=\"from-md\">fallback</hello-badge>\n",
			"elements.js":
				'class HelloBadge extends HTMLElement { connectedCallback() { this.textContent = `upgraded ${this.getAttribute("name")}`; } }\ncustomElements.define("hello-badge", HelloBadge);\n',
		});

		const { html, outputFile } = await exportDocs();
		// No /docs-assets route exists offline, so the source travels as a data URL.
		expect(html).toContain('<body data-elements="data:text/javascript;base64,');
		expect(html).not.toContain("<body>");

		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForFunction(
				() => document.querySelector("hello-badge")?.textContent === "upgraded from-md",
			);
		} finally {
			await browser.close();
		}
	});

	it("bundles elements.js so sibling imports survive the export", async () => {
		// The real-world shape: elements.js only re-exports element modules.
		// A data URL cannot resolve "./x.js", so the graph has to be bundled.
		await writeDocs({
			"README.md": "# Home\n\n<hello-badge name=\"bundled\">fallback</hello-badge>\n",
			"elements.js": 'import "./elements/hello-badge.js";\n',
			"elements/hello-badge.js":
				'class HelloBadge extends HTMLElement { connectedCallback() { this.textContent = `upgraded ${this.getAttribute("name")}`; } }\ncustomElements.define("hello-badge", HelloBadge);\n',
		});

		const { outputFile } = await exportDocs();

		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForFunction(
				() => document.querySelector("hello-badge")?.textContent === "upgraded bundled",
			);
		} finally {
			await browser.close();
		}
	});

	it("carries everything elements.js loads into the export", async () => {
		// The point of this test: the export must look like the served page even
		// when an element loads its own stylesheet, data and images. All three
		// paths fail from file:// unless they travel inside the file.
		await writeDocs({
			"README.md": "# Home\n\n<red-card title=\"Karte\"></red-card>\n",
			"elements.js": 'import "./elements/card.js";\n',
			"elements/card.css": "red-card .t { color: rgb(7, 89, 133); font-weight: 700; }\n",
			"elements/dot.svg":
				'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#0ea5e9"/></svg>\n',
			"data/people.json": JSON.stringify({ personen: [{ id: "a1", name: "Anna" }] }),
			"elements/card.js": `
import "./card.css";
import dot from "./dot.svg";

class RedCard extends HTMLElement {
  async connectedCallback() {
    if (this.dataset.ready) return;
    this.dataset.ready = "on";
    const people = await fetch("/docs-assets/data/people.json").then((r) => r.json());
    const title = document.createElement("span");
    title.className = "t";
    title.textContent = this.getAttribute("title") || "card";
    const icon = document.createElement("img");
    icon.src = dot;
    const names = document.createElement("p");
    names.textContent = people.personen.map((p) => p.name).join(", ");
    this.append(title, icon, names);
  }
}
customElements.define("red-card", RedCard);
`,
		});

		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			const errors: string[] = [];
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			await page.goto(`file://${outputFile}`);

			// Everything the element needs resolved, with nothing fetched over
			// the network: no file:// fetch of a docs path, no missing image.
			await page.waitForFunction(
				() => document.querySelector("red-card")?.querySelector("p")?.textContent === "Anna",
			);
			const state = await page.evaluate(() => {
				const card = document.querySelector("red-card")!;
				return {
					height: Math.round(card.getBoundingClientRect().height),
					imageLoaded: (card.querySelector("img") as HTMLImageElement).naturalWidth,
					// The stylesheet it imported is applied, not left as text.
					titleWeight: getComputedStyle(card.querySelector(".t")!).fontWeight,
					titleColor: getComputedStyle(card.querySelector(".t")!).color,
				};
			});

			expect(state.height).toBeGreaterThan(0);
			expect(state.imageLoaded).toBeGreaterThan(0);
			expect(state.titleWeight).toBe("700");
			expect(state.titleColor).toBe("rgb(7, 89, 133)");
			expect(errors).toEqual([]);
			await context.close();
		} finally {
			await browser.close();
		}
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

	it("respects Git ignore rules and configured excludes when requested", async () => {
		await writeDocs({
			"README.md": "# Home\n",
			"ignored.md": "# Repo ignored\n",
			"drafts/wip.md": "# Ignored folder\n",
			"global.md": "# Config ignored\n",
			".gitignore": "ignored.md\ndrafts/\n",
			"global-ignore": "global.md\n",
		});
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync(
			"git",
			["config", "core.excludesFile", path.join(root, "global-ignore")],
			{ cwd: root },
		);

		const unfiltered = await exportDocs();
		expect(unfiltered.pages).toBe(4);

		const filtered = await exportDocs(undefined, true);
		expect(filtered.pages).toBe(1);
		expect(filtered.html).toContain("Home");
		expect(filtered.html).not.toContain("Repo ignored");
		expect(filtered.html).not.toContain("Ignored folder");
		expect(filtered.html).not.toContain("Config ignored");
	});

	it("highlights the first search match and shows the match navigator", async () => {
		await writeDocs({
			"README.md": "# Home\n\nIntro text.\n",
			"guides/install.md":
				"# Install\n\nFirst widget mention.\n\n## Details\n\nAnother widget mention here.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			await page.keyboard.press("/");
			await page.waitForSelector("#search-overlay:not([hidden])");
			await page.fill("#search-input", "widget");
			await page.waitForFunction(
				() => document.querySelectorAll(".search-result").length > 0,
			);
			await page.locator(".search-result").first().click();

			await page.waitForFunction(
				() => document.querySelectorAll("mark.search-highlight-body").length === 2,
			);
			// The static export always has "#/route" in the hash, which must not
			// be mistaken for an in-page anchor that skips the initial jump.
			expect(await page.locator("mark.search-highlight-current").count()).toBe(1);
			expect(await page.locator("#search-highlight-controls").isVisible()).toBe(true);
			expect(await page.locator("#search-highlight-count").textContent()).toBe("1/2");
			expect(
				await page.locator("mark.search-highlight-current").evaluate((mark) => {
					const rect = mark.getBoundingClientRect();
					return rect.top >= 0 && rect.bottom <= window.innerHeight;
				}),
			).toBe(true);
		} finally {
			await browser.close();
		}
	});

	it("flashes the target of an anchor link", async () => {
		await writeDocs({
			"README.md": "# Home\n\nRead the [setup guide](guides/install.md#setup).\n",
			"guides/install.md":
				"# Install\n\nIntro.\n\n## Setup\n\nWidget setup instructions.\n\n## Other\n\nMore text.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			await page.locator('#page-content a[href="#/guides/install#setup"]').click();
			await page.waitForSelector("#setup.anchor-target-flash");
			expect(
				await page.locator("#setup").evaluate((element) => getComputedStyle(element).animationName),
			).toBe("anchor-target-flash");

			// In-page anchor links give the same feedback, not only search results.
			await page.locator('#page-toc a[href$="#other"]').click();
			await page.waitForSelector("#other.anchor-target-flash");
		} finally {
			await browser.close();
		}
	});

	it("finds fuzzy matches and highlights the matched word", async () => {
		await writeDocs({
			"README.md": "# Home\n\nIntro text.\n",
			"guides/install.md": "# Install\n\nA widget appears here.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			await page.keyboard.press("/");
			await page.fill("#search-input", "wigdet");
			await page.waitForFunction(
				() => document.querySelector(".search-result-snippet")?.textContent?.includes("widget"),
			);
			expect(await page.locator(".search-result-title").textContent()).toBe("Install");
			await page.locator(".search-result").first().click();

			await page.waitForFunction(
				() => document.querySelectorAll("mark.search-highlight-body").length === 1,
			);
			expect(await page.locator("mark.search-highlight-body").textContent()).toBe("widget");
		} finally {
			await browser.close();
		}
	});

	it("finds a page by an abbreviation of its title", async () => {
		await writeDocs({
			"README.md": "# Home\n\nIntro text.\n",
			"guides/title.md":
				"---\ntitle: Das ist ein guter Title\n---\n\n# Das ist ein guter Title\n\nBody.\n",
			"guides/other.md": "# Something else\n\nNothing to see.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			await page.keyboard.press("/");
			await page.fill("#search-input", "DasgutTit");
			await page.waitForFunction(
				() => document.querySelectorAll(".search-result").length > 0,
			);
			expect(await page.locator(".search-result-title").first().textContent()).toBe(
				"Das ist ein guter Title",
			);
			// The matched characters are marked so the hit is explainable.
			expect(
				await page.locator(".search-result-title mark").first().count(),
			).toBeGreaterThan(0);
			await page.locator(".search-result").first().click();
			await page.waitForFunction(
				() => document.querySelector("#page-content h1")?.textContent === "Das ist ein guter Title",
			);
		} finally {
			await browser.close();
		}
	});

	it("switches the page width between compact and expanded", async () => {
		await writeDocs({
			"README.md": "# Home\n\nSome text to read.\n",
			"guides/install.md": "# Install\n\nOther text.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			// Wide enough that the reading column, not the grid, is the limit.
			await page.setViewportSize({ width: 1600, height: 900 });
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");
			const proseWidth = () =>
				page
					.locator(".doc-prose")
					.evaluate((element) => element.getBoundingClientRect().width);

			// The page starts expanded; compact brings the reading column back.
			expect(await page.evaluate(() => document.documentElement.classList.contains("width-expanded"))).toBe(true);
			const expanded = await proseWidth();

			// The controls live in the settings menu, which starts closed.
			await page.locator("#settings-trigger").click();
			await page.waitForSelector("#settings-menu:not([hidden])");
			await page.selectOption("#width-select", "compact");
			await page.waitForFunction(
				() => !document.documentElement.classList.contains("width-expanded"),
			);
			expect(await proseWidth()).toBeLessThan(expanded);
			// The toc keeps its place; it is what bounds the width.
			expect(await page.locator(".app-toc").isVisible()).toBe(true);
			expect(await page.locator(".app-sidebar").isVisible()).toBe(true);

			// The choice is remembered for the next visit.
			await page.reload();
			await page.waitForSelector("#page-content h1");
			await page.locator("#settings-trigger").click();
			await page.waitForSelector("#settings-menu:not([hidden])");
			expect(await page.locator("#width-select").inputValue()).toBe("compact");
		} finally {
			await browser.close();
		}
	});

	it("previews the page and anchor text when hovering a link", async () => {
		await writeDocs({
			"README.md": "# Home\n\nRead the [setup guide](guides/install.md#setup).\n",
			"guides/install.md":
				"# Install\n\nIntro line.\n\n## Setup\n\nRun `npm install` first.\n\n### Options\n\nExtra flags.\n\n## Troubleshooting\n\nNever shown.\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			const link = page.locator('#page-content a[href="#/guides/install#setup"]');
			await link.hover();
			await page.waitForSelector(".link-preview:not([hidden])");

			expect(await page.locator(".link-preview-title").textContent()).toBe("Install");
			expect(await page.locator(".link-preview-anchor").textContent()).toBe("Setup");
			// The section keeps its subsection but stops at the next h2.
			expect(await page.locator(".link-preview-excerpt").textContent()).toContain("Options");
			expect(await page.locator(".link-preview-excerpt").textContent()).not.toContain("Never shown");

			await page.mouse.move(0, 0);
			await page.waitForFunction(
				() => (document.querySelector(".link-preview") as HTMLElement | null)?.hidden === true,
			);
		} finally {
			await browser.close();
		}
	});

	it("keeps highlighting when a page has an invalid mermaid diagram", async () => {
		await writeDocs({
			"README.md": "# Home\n\nPlain page.\n",
			"broken.md": "# Broken\n\nWidget body text.\n\n```mermaid\nnot valid mermaid at all !!!\n```\n",
		});
		// Same contract as the real build: run() rejects on a bad diagram, and
		// the export must not let one diagram abort the rest of navigate().
		const outputFile = path.join(root, "out", "docs.html");
		await exportStatic({
			docsDir: root,
			outputFile,
			mermaid: `window.mermaid = {
				initialize() {},
				run({ nodes }) {
					if (nodes[0].textContent.includes("not valid")) return Promise.reject(new Error("UnknownDiagramError"));
					return Promise.resolve();
				},
			};`,
		});
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}#/broken`);
			await page.waitForSelector("#page-content h1");

			await page.keyboard.press("/");
			await page.waitForSelector("#search-overlay:not([hidden])");
			await page.fill("#search-input", "widget");
			await page.waitForFunction(
				() => document.querySelectorAll(".search-result").length > 0,
			);
			await page.locator(".search-result").first().click();

			await page.waitForFunction(
				() => document.querySelectorAll("mark.search-highlight-body").length > 0,
			);
			expect(await page.locator("#search-highlight-controls").isVisible()).toBe(true);
		} finally {
			await browser.close();
		}
	});

	it("uses previous and next from frontmatter for the page nav", async () => {
		await writeDocs({
			"README.md": "---\nnext: guides/advanced.md\n---\n\n# Home\n",
			"guides/install.md": "# Install\n",
			"guides/advanced.md": "---\nprevious: false\n---\n\n# Advanced\n",
		});
		const { outputFile } = await exportDocs();
		const browser = await chromium.launch();
		try {
			const context = await browser.newContext({ offline: true });
			const page = await context.newPage();
			await page.goto(`file://${outputFile}`);
			await page.waitForSelector("#page-content h1");

			// README's automatic next page would be guides/install; frontmatter wins.
			expect(await page.locator("#page-nav .page-nav-next .page-nav-title").textContent()).toBe("Advanced");
			expect(await page.locator("#page-nav .page-nav-next").getAttribute("href")).toBe("#/guides/advanced");
			expect(await page.locator("#page-nav .page-nav-prev").count()).toBe(0);

			await page.locator("#page-nav .page-nav-next").click();
			await page.waitForFunction(
				() => document.querySelector("#page-content h1")?.textContent === "Advanced",
			);
			// previous: false removes the button; next stays automatic (none, it is last).
			expect(await page.locator("#page-nav .page-nav-prev").count()).toBe(0);
		} finally {
			await browser.close();
		}
	});

  // The point of the export is one file that works offline, so a component a
  // page imports has to be compiled into it — nothing may be fetched later.
  it("inlines a component a page imports, so the export stays self-contained", async () => {
    await writeDocs({
      "README.md": "# Home\n\n[Detail](detail.mdx)\n",
      "components/Badge.jsx":
        'export default function Badge({ children }) { return <span className="badge">[{children}]</span>; }\n',
      "detail.mdx":
        'import Badge from "./components/Badge.jsx"\n\n# Detail\n\n<Badge>from a file</Badge>\n',
    });

    const { html, outputFile } = await exportDocs();
    // Already rendered: the text is in the file, the import is not. The markup
    // itself sits JSON-escaped in __DOCS_DATA__, so the browser check below
    // asserts the element; here the source specifier must be gone.
    expect(html).toContain("from a file");
    expect(html).not.toContain("components/Badge.jsx");

    const browser = await chromium.launch();
    try {
      // offline: any remaining fetch would fail loudly instead of passing.
      const context = await browser.newContext({ offline: true });
      const page = await context.newPage();
      await page.goto(`file://${outputFile}`);
      await page.waitForSelector("#page-content h1");
      await page.evaluate(() => {
        location.hash = "#/detail";
      });
      await page.waitForSelector("#page-content .badge");
      expect(await page.locator("#page-content .badge").textContent()).toBe("[from a file]");
      await context.close();
    } finally {
      await browser.close();
    }
  });
});
