import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { startServer } from "./server.js";

// These tests measure what is on the screen: positions, sizes, overlap and
// contrast. A passing "element exists" check says nothing about a layout that
// looks wrong, which is how the settings menu shipped looking bad.
vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(".tmp-test-ui-layout");
const THEMES = ["system", "light", "dark", "dracula", "tokyo-night", "catppuccin", "sublime"];

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };

let server: Awaited<ReturnType<typeof startServer>>;
let browser: Browser;
const contexts: BrowserContext[] = [];

beforeAll(async () => {
	await fs.mkdir(path.join(root, "guides"), { recursive: true });
	await fs.writeFile(path.join(root, "README.md"), "# Home\n\nStart here.\n");
	const body = Array.from({ length: 20 }, (_, index) => `Paragraph ${index} of the guide.`).join("\n\n");
	await fs.writeFile(
		path.join(root, "guides", "guide.md"),
		`# Guide\n\nIntro.\n\n## Section A\n\n${body}\n\n## Section B\n\nMore.\n`,
	);
	// A wide table: the fixture for the Expand control.
	await fs.writeFile(
		path.join(root, "guides", "table.md"),
		`# Table page\n\n| column one | column two | column three |\n|---|---|---|\n${Array.from(
			{ length: 8 },
			(_, index) => `| ${index} | value ${index} | more text ${index} |`,
		).join("\n")}\n`,
	);
	// A page whose "On this page" list is taller than the viewport: the fixture
	// for the toc that has to follow the reader.
	await fs.writeFile(
		path.join(root, "guides", "long.md"),
		`# Long page\n\nIntro.\n\n${Array.from(
			{ length: 30 },
			(_, index) => `## Section ${index}\n\nText for section ${index}.\n`,
		).join("\n")}`,
	);
	// Callouts: every recognised type plus a custom one, in one page.
	await fs.writeFile(
		path.join(root, "guides", "callouts.md"),
		`# Callouts\n\n> [!NOTE]\n> A note.\n\n> [!WARNING]\n> A warning.\n\n> [!QUESTION]\n> A custom one.\n`,
	);
	server = await startServer({ docsDir: root, port: 0, watcher: true });
	browser = await chromium.launch();
});

afterAll(async () => {
	await browser.close();
	await server.close();
	await fs.rm(root, { recursive: true, force: true });
});

afterEach(async () => {
	for (const context of contexts.splice(0)) await context.close();
});

async function openPage(options: {
	width?: number;
	height?: number;
	theme?: string;
	review?: boolean;
	collapsed?: boolean;
	route?: string;
} = {}): Promise<Page> {
	const context = await browser.newContext({
		viewport: { width: options.width ?? 1600, height: options.height ?? 900 },
	});
	contexts.push(context);
	const page = await context.newPage();
	await page.addInitScript(
		({ theme, review, collapsed }) => {
			if (theme) localStorage.setItem("docs-renderer-theme", theme);
			if (review) localStorage.setItem("docs-renderer-review-mode", "on");
			if (collapsed) localStorage.setItem("docs-renderer-nav", "collapsed");
		},
		{ theme: options.theme, review: options.review, collapsed: options.collapsed },
	);
	await page.goto(`http://127.0.0.1:${server.port}/${options.route ?? "guides/guide"}`);
	await page.waitForSelector("#page-content h1");
	return page;
}

async function box(page: Page, selector: string): Promise<Box> {
	const rect = await page.locator(selector).evaluate((element) => {
		const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
		return { x, y, width, height, right, bottom };
	});
	return rect;
}

async function openMenu(page: Page) {
	await page.locator("#settings-trigger").click();
	await page.waitForSelector("#settings-menu:not([hidden])");
	// Colors transition after a theme change; measuring mid-fade reads a color that
	// is never on screen for longer than a frame.
	await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))));
}

const visibleControls = (page: Page) =>
	page.locator("#settings-menu").evaluate((menu) =>
		[...menu.querySelectorAll<HTMLElement>("select, button")]
			.filter((element) => element.getClientRects().length > 0)
			.map((element) => {
				const style = getComputedStyle(element);
				const { x, y, right, bottom, width, height } = element.getBoundingClientRect();
				return {
					id: element.id,
					tag: element.tagName,
					x, y, right, bottom, width, height,
					paddingRight: style.paddingRight,
					textAlign: style.textAlign,
					textAlignLast: style.textAlignLast,
					appearance: style.appearance,
				};
			}),
	);

describe("settings gear", () => {
	it("is a small icon button at the bottom right of the nav", async () => {
		const page = await openPage();
		const gear = await box(page, "#settings-trigger");
		const nav = await box(page, "#docs-sidebar");

		expect(gear.width).toBeGreaterThanOrEqual(24);
		expect(gear.width).toBeLessThanOrEqual(40);
		expect(gear.height).toBeGreaterThanOrEqual(24);
		expect(gear.height).toBeLessThanOrEqual(40);
		// Inside the nav, hugging its right edge and its bottom.
		expect(gear.right).toBeLessThanOrEqual(nav.right);
		expect(gear.right).toBeGreaterThan(nav.right - 28);
		expect(gear.bottom).toBeLessThanOrEqual(900);
		expect(gear.bottom).toBeGreaterThan(900 - 48);
		// An icon, not a text label.
		expect((await page.locator("#settings-trigger").textContent())?.trim()).toBe("");
		expect(await page.locator("#settings-trigger").getAttribute("aria-label")).toBe("Settings");
		const icon = await box(page, "#settings-trigger svg");
		expect(icon.width).toBeGreaterThanOrEqual(14);
	});
});

describe("nav icon buttons", () => {
	it("look idle at rest and pressed only while the menu is open", async () => {
		const page = await openPage();
		await page.mouse.move(800, 400);
		const background = (selector: string) =>
			page.locator(selector).evaluate((element) => getComputedStyle(element).backgroundColor);
		const transparent = "rgba(0, 0, 0, 0)";

		// The collapse button is aria-expanded=true by default; that must not paint it.
		expect(await background("#nav-collapse")).toBe(transparent);
		expect(await background("#settings-trigger")).toBe(transparent);

		await openMenu(page);
		await page.mouse.move(800, 400);
		await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))));
		expect(await background("#settings-trigger")).not.toBe(transparent);
		expect(await background("#nav-collapse")).toBe(transparent);
	});
});

describe("settings menu", () => {
	it("opens above the gear and stays inside the viewport", async () => {
		const page = await openPage();
		const gear = await box(page, "#settings-trigger");
		await openMenu(page);
		const menu = await box(page, "#settings-menu");

		expect(menu.bottom).toBeLessThanOrEqual(gear.y);
		expect(Math.abs(menu.right - gear.right)).toBeLessThanOrEqual(2);
		expect(menu.x).toBeGreaterThanOrEqual(0);
		expect(menu.y).toBeGreaterThanOrEqual(0);
		expect(menu.right).toBeLessThanOrEqual(1600);
		expect(await page.locator("#settings-trigger").getAttribute("aria-expanded")).toBe("true");
	});

	it("lines every value up in one column", async () => {
		const page = await openPage({ review: true });
		await openMenu(page);
		const menu = await box(page, "#settings-menu");
		const controls = await visibleControls(page);

		// Review mode, overview, comments, live reload, width, theme.
		expect(controls.map((control) => control.id)).toEqual([
			"review-toggle",
			"review-overview",
			"review-export",
			"reload-mode-select",
			"width-select",
			"theme-select",
		]);
		for (const control of controls) {
			expect(control.x).toBeGreaterThanOrEqual(menu.x);
			expect(control.right).toBeLessThanOrEqual(menu.right);
			expect(control.height).toBeGreaterThanOrEqual(28);
		}
		// Same right edge, same inner padding and right-aligned text: this is what
		// makes buttons and dropdowns read as one column.
		expect(new Set(controls.map((control) => Math.round(control.right))).size).toBe(1);
		expect(new Set(controls.map((control) => control.paddingRight)).size).toBe(1);
		for (const control of controls) {
			expect(["right", "end"]).toContain(control.textAlign);
			// A native dropdown arrow would push the select text away from the buttons.
			if (control.tag === "SELECT") expect(control.appearance).toBe("none");
		}
	});

	it("keeps the labels readable", async () => {
		const page = await openPage({ review: true });
		await openMenu(page);
		const rows = await page.locator("#settings-menu .app-theme-label").evaluateAll((labels) =>
			labels
				.filter((label) => label.getClientRects().length > 0)
				.map((label) => ({
					fontSize: parseFloat(getComputedStyle(label).fontSize),
					height: label.getBoundingClientRect().height,
				})),
		);
		expect(rows.length).toBe(6);
		for (const row of rows) {
			expect(row.fontSize).toBeGreaterThanOrEqual(13);
			expect(row.height).toBeGreaterThanOrEqual(28);
		}
	});

	it("closes on Escape and on an outside click", async () => {
		const page = await openPage();
		await openMenu(page);
		await page.keyboard.press("Escape");
		expect(await page.locator("#settings-menu").isVisible()).toBe(false);
		expect(await page.locator("#settings-trigger").getAttribute("aria-expanded")).toBe("false");

		await openMenu(page);
		await page.locator("#page-content h1").click();
		expect(await page.locator("#settings-menu").isVisible()).toBe(false);
	});

	it("still fits when the window is short and review is on", async () => {
		const page = await openPage({ width: 1280, height: 420, review: true });
		await openMenu(page);
		const menu = await box(page, "#settings-menu");
		expect(menu.y).toBeGreaterThanOrEqual(0);
		expect(menu.bottom).toBeLessThanOrEqual(420);
	});

	it("changes the width and theme for real", async () => {
		const page = await openPage();
		await openMenu(page);
		// The page starts expanded; compact narrows the reading column.
		await page.selectOption("#width-select", "compact");
		const narrow = await box(page, ".doc-prose");
		await page.selectOption("#width-select", "expanded");
		expect((await box(page, ".doc-prose")).width).toBeGreaterThan(narrow.width);
		await page.selectOption("#theme-select", "dracula");
		expect(await page.evaluate(() => document.documentElement.classList.contains("theme-dracula"))).toBe(true);
	});
});

describe("expanding a wide artifact", () => {
	// An expanded page already uses the whole main column, so expanding a single
	// table into it would change nothing. The control goes away instead.
	it("offers Expand on the compact width and drops it once the page is expanded", async () => {
		const page = await openPage({ route: "guides/table" });
		// Stable selector: the label flips to Collapse once expanded.
		const expand = page.locator(".media-expand");
		await openMenu(page);
		await page.selectOption("#width-select", "compact");
		await page.keyboard.press("Escape");

		await expect(expand.textContent()).resolves.toBe("Expand");
		expect(await expand.isVisible()).toBe(true);

		const prose = await box(page, ".doc-prose");
		const table = await box(page, ".table-scroll");
		await expand.click();
		expect((await box(page, ".table-scroll")).width).toBeGreaterThan(table.width);
		expect((await box(page, ".table-scroll")).right).toBeGreaterThan(prose.right);

		await openMenu(page);
		await page.selectOption("#width-select", "expanded");
		expect(await expand.isVisible()).toBe(false);

		// Back to compact, the control returns.
		await page.selectOption("#width-select", "compact");
		expect(await expand.isVisible()).toBe(true);
	});
});

describe("callouts", () => {
	// Colour and shape are the feature here, so the assertions are measured:
	// a themed box that turns unreadable in one palette is a real regression.
	const minContrast = (page: Page) =>
		page.evaluate(() => {
			const parse = (css: string) => {
				// color-mix() resolves to color(srgb r g b) with 0..1 channels.
				const srgb = css.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
				if (srgb) return srgb.slice(1, 4).map((value) => Math.round(Number(value) * 255));
				const rgb = css.match(/rgba?\(([^)]+)\)/);
				if (rgb) return rgb[1].split(/[\s,/]+/).slice(0, 3).map(Number).map(Math.round);
				return [0, 0, 0];
			};
			const luminance = (rgb: number[]) => {
				const channel = (value: number) => {
					const scaled = value / 255;
					return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
				};
				return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
			};
			const ratio = (a: string, b: string) => {
				const [light, dark] = [luminance(parse(a)), luminance(parse(b))].sort((x, y) => y - x);
				return (light + 0.05) / (dark + 0.05);
			};

			const pageBackground = getComputedStyle(document.body).backgroundColor;
			const readings: number[] = [];
			for (const callout of document.querySelectorAll(".admonition")) {
				const style = getComputedStyle(callout);
				const title = callout.querySelector(".admonition-title")!;
				const body = callout.querySelector("p")!;
				readings.push(ratio(style.borderTopColor, pageBackground));
				readings.push(ratio(getComputedStyle(title).color, style.backgroundColor));
				readings.push(ratio(getComputedStyle(body).color, style.backgroundColor));
			}
			return Math.min(...readings);
		});

	for (const theme of THEMES) {
		it(`keeps every callout readable in ${theme}`, async () => {
			const page = await openPage({ theme, route: "guides/callouts" });
			// Border, title and body all sit at or above the 4.5:1 text threshold.
			expect(await minContrast(page)).toBeGreaterThanOrEqual(4.5);
		});
	}

	it("shows an icon instead of the word, and its background", async () => {
		const page = await openPage({ theme: "light", route: "guides/callouts" });
		const note = page.locator(".admonition-note").first();
		// The type is carried by the glyph; the word is only the accessible name.
		expect(await note.locator(".admonition-icon svg").count()).toBe(1);
		// Visually hidden via clipping, so screen readers still announce it but
		// it paints nothing. Playwright's isHidden() would not catch this.
		const label = await note.locator(".admonition-label").evaluate((element) => {
			const style = getComputedStyle(element);
			return { width: element.getBoundingClientRect().width, clip: style.clipPath };
		});
		expect(label.width).toBeLessThanOrEqual(1);
		expect(label.clip).toBe("inset(50%)");
		expect(await note.locator(".admonition-label").textContent()).toBe("Note");

		const background = await note.evaluate((element) => {
			const style = getComputedStyle(element);
			return { fill: style.backgroundColor, page: getComputedStyle(document.body).backgroundColor };
		});
		// A tint over the page surface, not a transparent box.
		expect(background.fill).not.toBe(background.page);
	});

	it("keeps the word and takes a neutral colour for a custom type", async () => {
		const page = await openPage({ theme: "light", route: "guides/callouts" });
		const custom = page.locator(".admonition-custom").first();
		expect(await custom.locator(".admonition-icon").count()).toBe(0);
		expect(await custom.locator(".admonition-title").isVisible()).toBe(true);
		expect((await custom.locator(".admonition-title").textContent())?.trim()).toBe("Question");

		// The neutral accent differs from any recognised type's accent.
		const distinct = await page.evaluate(() => {
			const accent = (selector: string) =>
				getComputedStyle(document.querySelector(selector)!).borderTopColor;
			return accent(".admonition-custom") !== accent(".admonition-note");
		});
		expect(distinct).toBe(true);
	});
});

describe("on this page", () => {
	// The list scrolls inside its own column once it is taller than the window.
	// It has to follow, otherwise the highlighted entry runs off below the edge.
	it("scrolls to keep the active entry visible on a long page", async () => {
		// 700px tall: at 900 the list fits and the follow would never be needed.
		const page = await openPage({ route: "guides/long", height: 700 });
		const toc = page.locator(".app-toc");
		const activeInView = () =>
			page.evaluate(() => {
				const column = document.querySelector(".app-toc")!;
				const active = document.querySelector(".toc-link-active")!;
				const columnRect = column.getBoundingClientRect();
				const rect = active.getBoundingClientRect();
				return rect.top >= columnRect.top - 1 && rect.bottom <= columnRect.bottom + 1;
			});

		// The fixture only makes sense if the list really overflows.
		expect(
			await toc.evaluate((element) => element.scrollHeight > element.clientHeight),
		).toBe(true);
		await expect(page.locator(".toc-link-active").count()).resolves.toBe(1);

		await page.evaluate(() => document.getElementById("section-25")!.scrollIntoView());
		await page.waitForTimeout(600);
		expect(await page.locator(".toc-link-active").getAttribute("data-id")).toBe(
			"section-25",
		);
		expect(await activeInView()).toBe(true);

		// Scrolling back up must bring an early entry back into view, not leave the
		// column parked at the bottom.
		await page.evaluate(() => document.getElementById("section-2")!.scrollIntoView());
		await page.waitForTimeout(600);
		expect(await page.locator(".toc-link-active").getAttribute("data-id")).toBe("section-2");
		expect(await activeInView()).toBe(true);
	});
});

describe("collapsible nav", () => {
	it("has its collapse control inside the nav, not in the content", async () => {
		const page = await openPage();
		expect(await page.locator("#docs-sidebar #nav-collapse").isVisible()).toBe(true);
		// The old "Menu" word button belongs to the phone layout only.
		expect(await page.locator("#nav-toggle").isVisible()).toBe(false);
		const collapse = await box(page, "#nav-collapse");
		expect(collapse.width).toBeLessThanOrEqual(40);
		expect((await page.locator("#nav-collapse").textContent())?.trim()).toBe("");
		expect(await page.locator("#nav-collapse").getAttribute("aria-label")).toMatch(/collapse/i);
	});

	it("collapses to a narrow rail that keeps the gear reachable", async () => {
		const page = await openPage();
		const contentBefore = await box(page, ".app-main-inner");
		await page.locator("#nav-collapse").click();

		const rail = await box(page, "#docs-sidebar");
		expect(rail.width).toBeGreaterThanOrEqual(40);
		expect(rail.width).toBeLessThanOrEqual(80);
		expect(await page.locator("#sidebar-tree").isVisible()).toBe(false);
		expect(await page.locator("#search-trigger").isVisible()).toBe(false);

		// Both controls are still on screen, inside the rail.
		for (const selector of ["#settings-trigger", "#nav-collapse"]) {
			const control = await box(page, selector);
			expect(control.x).toBeGreaterThanOrEqual(rail.x);
			expect(control.right).toBeLessThanOrEqual(rail.right);
			expect(control.bottom).toBeLessThanOrEqual(900);
			expect(await page.locator(selector).isVisible()).toBe(true);
		}
		expect(await page.locator("#nav-collapse").getAttribute("aria-label")).toMatch(/expand/i);

		const contentAfter = await box(page, ".app-main-inner");
		expect(contentBefore.x - contentAfter.x).toBeGreaterThan(200);
		// The toc keeps its column and is not covered.
		const toc = await box(page, ".app-toc");
		expect(contentAfter.right).toBeLessThanOrEqual(toc.x);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	});

	it("opens the settings menu from the rail without leaving the screen", async () => {
		const page = await openPage({ collapsed: true, review: true });
		const gear = await box(page, "#settings-trigger");
		await openMenu(page);
		const menu = await box(page, "#settings-menu");

		expect(menu.x).toBeGreaterThanOrEqual(0);
		expect(menu.right).toBeLessThanOrEqual(1600);
		expect(menu.y).toBeGreaterThanOrEqual(0);
		expect(menu.bottom).toBeLessThanOrEqual(gear.y);
		for (const control of await visibleControls(page)) {
			expect(control.x).toBeGreaterThanOrEqual(menu.x);
			expect(control.right).toBeLessThanOrEqual(menu.right);
		}
		// The menu must be clickable, not hidden behind the page.
		const top = await page.evaluate(() => {
			const element = document.getElementById("width-select")!;
			const { x, y, width, height } = element.getBoundingClientRect();
			return document.elementFromPoint(x + width / 2, y + height / 2)?.id;
		});
		expect(top).toBe("width-select");
	});

	it("expands again and restores the full nav", async () => {
		const page = await openPage({ collapsed: true });
		await page.locator("#nav-collapse").click();
		const nav = await box(page, "#docs-sidebar");
		expect(nav.width).toBeGreaterThan(300);
		expect(await page.locator("#sidebar-tree").isVisible()).toBe(true);
		expect(await page.locator("#search-trigger").isVisible()).toBe(true);
	});

	it("remembers the state across a reload", async () => {
		const page = await openPage();
		await page.locator("#nav-collapse").click();
		await page.reload();
		await page.waitForSelector("#page-content h1");
		expect((await box(page, "#docs-sidebar")).width).toBeLessThanOrEqual(80);
	});

	it("combines with the expanded width without overlapping the toc", async () => {
		const page = await openPage({ collapsed: true });
		await openMenu(page);
		await page.selectOption("#width-select", "expanded");
		await page.keyboard.press("Escape");
		const content = await box(page, ".app-main-inner");
		const toc = await box(page, ".app-toc");
		expect(content.right).toBeLessThanOrEqual(toc.x);
		expect(content.width).toBeGreaterThan(900);
	});
});

describe("phone layout", () => {
	it("uses the word button for the overlay and hides the desktop collapse", async () => {
		const page = await openPage({ width: 375, height: 812 });
		expect(await page.locator("#nav-collapse").isVisible()).toBe(false);
		expect(await page.locator("#nav-toggle").isVisible()).toBe(true);
		expect(await page.locator("#docs-sidebar").isVisible()).toBe(false);
		expect((await box(page, "#nav-toggle")).height).toBeGreaterThanOrEqual(44);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	});

	it("reaches the settings menu from the overlay inside the screen", async () => {
		const page = await openPage({ width: 375, height: 812, review: true });
		await page.locator("#nav-toggle").click();
		expect(await page.locator("#docs-sidebar").isVisible()).toBe(true);
		const gear = await box(page, "#settings-trigger");
		// Bottom right of the nav on a phone too, not stranded on the left.
		expect(gear.right).toBeLessThanOrEqual(375);
		expect(gear.right).toBeGreaterThan(375 - 40);
		await page.locator("#settings-trigger").scrollIntoViewIfNeeded();
		await openMenu(page);
		const menu = await box(page, "#settings-menu");
		expect(menu.x).toBeGreaterThanOrEqual(0);
		expect(menu.right).toBeLessThanOrEqual(375);
		expect(menu.y).toBeGreaterThanOrEqual(0);
	});
});

describe("themes", () => {
	for (const theme of THEMES) {
		it(`keeps the menu and gear legible in ${theme}`, async () => {
			const page = await openPage({ theme, review: true });
			await openMenu(page);

			const result = await page.evaluate(() => {
				const canvas = document.createElement("canvas");
				canvas.width = canvas.height = 1;
				const context = canvas.getContext("2d", { willReadFrequently: true })!;
				// Any CSS color (oklch, color-mix) goes through the canvas to plain sRGB.
				const toRgba = (color: string) => {
					context.clearRect(0, 0, 1, 1);
					context.fillStyle = "#000";
					context.fillStyle = color;
					context.fillRect(0, 0, 1, 1);
					const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
					return { r, g, b, a: a / 255 };
				};
				const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
					const channel = (value: number) => {
						const scaled = value / 255;
						return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
					};
					return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
				};
				const contrast = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
					const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
					return (light + 0.05) / (dark + 0.05);
				};
				const backgroundOf = (element: Element) => {
					for (let node: Element | null = element; node; node = node.parentElement) {
						const color = toRgba(getComputedStyle(node).backgroundColor);
						if (color.a > 0.95) return color;
					}
					return { r: 255, g: 255, b: 255, a: 1 };
				};
				const menu = document.getElementById("settings-menu")!;
				const menuBackground = backgroundOf(menu);
				const labels = [...menu.querySelectorAll(".app-theme-label > span")]
					.filter((element) => element.getClientRects().length > 0)
					.map((element) => contrast(toRgba(getComputedStyle(element).color), menuBackground));
				const controls = [...menu.querySelectorAll<HTMLElement>("select, button")]
					.filter((element) => element.getClientRects().length > 0)
					.map((element) => contrast(toRgba(getComputedStyle(element).color), menuBackground));
				const gear = document.getElementById("settings-trigger")!;
				const gearContrast = contrast(toRgba(getComputedStyle(gear).color), backgroundOf(gear));
				const borderColor = toRgba(getComputedStyle(menu).borderTopColor);
				return {
					labels: Math.min(...labels),
					controls: Math.min(...controls),
					gearContrast,
					menuVsBorder: contrast(borderColor, menuBackground),
					borderWidth: parseFloat(getComputedStyle(menu).borderTopWidth),
				};
			});

			expect(result.labels).toBeGreaterThanOrEqual(3);
			expect(result.controls).toBeGreaterThanOrEqual(3);
			expect(result.gearContrast).toBeGreaterThanOrEqual(3);
			expect(result.borderWidth).toBeGreaterThan(0);
			// The menu edge has to be told apart from what is behind it.
			expect(result.menuVsBorder).toBeGreaterThan(1.05);
		});
	}
});
