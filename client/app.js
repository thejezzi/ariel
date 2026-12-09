const state = {
	site: null,
	page: null,
	searchDocs: [],
	searchOpen: false,
	activeSearchQuery: "",
	searchMatchIndex: 0,
};
// The html the server produced for the page on screen, before the client
// annotates it. The reload check compares against this, not against state.page.
let renderedPageHtml = null;
// Invalidates an in-flight reload check when the reader moves to another page.
let reloadCheckToken = 0;
// A static export embeds every page in the HTML and has no server to ask, so
// routes live in the hash and page data comes from this object.
const staticData = window.__DOCS_DATA__ || null;
const THEME_STORAGE_KEY = "docs-renderer-theme";
const NAV_STORAGE_KEY = "docs-renderer-nav";
const WIDTH_STORAGE_KEY = "docs-renderer-width";
const WIDTHS = ["compact", "expanded"];
const RELOAD_MODE_STORAGE_KEY = "docs-renderer-reload-mode";
const RELOAD_MODES = ["auto", "manual", "off"];
const CUSTOM_THEME_CLASSES = [
	"theme-dracula",
	"theme-tokyo-night",
	"theme-catppuccin",
	"theme-sublime",
];
const CUSTOM_DARK_THEMES = ["dracula", "tokyo-night", "catppuccin", "sublime"];
const SHIKI_THEME_KEYS = [
	"light",
	"dark",
	"dracula",
	"tokyo",
	"catppuccin",
	"sublime",
];

function getThemeRoot() {
	return document.documentElement;
}

function isDarkLikeTheme(theme) {
	if (theme === "system")
		return window.matchMedia("(prefers-color-scheme: dark)").matches;
	return theme === "dark" || CUSTOM_DARK_THEMES.includes(theme);
}

function getShikiThemeKey(theme) {
	if (theme === "system") return isDarkLikeTheme(theme) ? "dark" : "light";
	if (theme === "tokyo-night") return "tokyo";
	if (
		theme === "light" ||
		theme === "dark" ||
		theme === "dracula" ||
		theme === "catppuccin" ||
		theme === "sublime"
	)
		return theme;
	return "light";
}

function syncCodeTheme(theme) {
	const shikiTheme = getShikiThemeKey(theme);

	document.querySelectorAll("[data-theme]").forEach((el) => {
		SHIKI_THEME_KEYS.forEach((key) => {
			el.classList.toggle(`shiki-theme-${key}`, key === shikiTheme);
		});
	});
}

function applyTheme(theme) {
	const root = getThemeRoot();
	const select = document.getElementById("theme-select");

	root.dataset.theme = theme;
	root.classList.remove("dark", ...CUSTOM_THEME_CLASSES);

	if (theme === "dark") {
		root.classList.add("dark");
	} else if (theme === "system") {
		root.classList.toggle("dark", isDarkLikeTheme(theme));
	} else if (theme !== "light") {
		if (isDarkLikeTheme(theme)) root.classList.add("dark");
		root.classList.add(`theme-${theme}`);
	}

	localStorage.setItem(THEME_STORAGE_KEY, theme);
	if (select) select.value = theme;
	syncCodeTheme(theme);
	// Diagrams bake their colors in at render time, so a theme change needs a re-render.
	renderMermaid();
}

function escapeHtml(text) {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Input comes from the documentation renderer, Mermaid or escaped interface markup.
function setTrustedHtml(element, html) {
	const parsed = new DOMParser().parseFromString(html, "text/html");
	element.replaceChildren(...parsed.body.childNodes);
}

// Static exports open from disk, where path routes do not exist: the route
// moves into the fragment so navigation never leaves the single HTML file.
function routeHref(routePath, hash = "") {
	const suffix = hash ? `#${hash}` : "";
	return staticData ? `#/${routePath}${suffix}` : `/${routePath}${suffix}`;
}

function routeFromLocation() {
	return `${location.pathname.replace(/^\//, "").replace(/\/+$/, "")}${location.hash}`;
}

// Returns null for in-page anchors such as "#setup", which are not routes.
function staticRouteFromLocation() {
	return location.hash.startsWith("#/") ? location.hash.slice(2) : null;
}

function firstFileUnder(nodes) {
	for (const node of nodes) {
		if (node.kind === "file") return node;
		const nested = firstFileUnder(node.children || []);
		if (nested) return nested;
	}
	return null;
}

// Mirrors the server: a directory route resolves to its first page.
function getStaticPage(routePath) {
	const requested = routePath || staticData.startPage;
	const findIn = (nodes) => {
		for (const node of nodes) {
			if (node.kind === "file" && node.routePath === requested) return node;
			if (node.kind === "directory") {
				if (node.routePath === requested) return firstFileUnder(node.children || []);
				const nested = findIn(node.children || []);
				if (nested) return nested;
			}
		}
		return null;
	};
	const node = findIn(staticData.site.tree);
	const page = node && staticData.pages.find((item) => item.routePath === node.routePath);
	if (!page) throw new Error(`Page not found in static export: ${requested}`);
	return { site: staticData.site, resolvedRoutePath: page.routePath, page };
}

// Content links keep the server's "/route" form; offline they must stay in
// the one file, so they become "#/route" fragment links.
function prepareStaticContent() {
	document.querySelectorAll('#page-content a[href^="/"]').forEach((anchor) => {
		anchor.setAttribute("href", `#${anchor.getAttribute("href")}`);
	});
}

const LINK_PREVIEW_DELAY_MS = 400;
const linkPreviewCache = new Map();
let linkPreviewTimer = null;
let linkPreviewTarget = null;
let linkPreviewCard = null;

// "#/route#anchor" (static export), "/route#anchor" (server) or "#anchor" (same page).
function linkPreviewTargetFromHref(href) {
	const trimmed = href.trim();
	if (!trimmed || /^[a-z][a-z\d+.-]*:/i.test(trimmed) || trimmed.startsWith("//"))
		return null;
	let routePath;
	let anchor = "";
	if (staticData && trimmed.startsWith("#/")) {
		[routePath = "", anchor = ""] = trimmed.slice(2).split("#");
	} else if (trimmed.startsWith("#")) {
		routePath = state.page?.routePath || "";
		anchor = trimmed.slice(1);
	} else if (trimmed.startsWith("/")) {
		[routePath = "", anchor = ""] = trimmed.slice(1).split("#");
	} else {
		return null;
	}
	routePath = routePath.replace(/^\/+|\/+$/g, "");
	if (!routePath) return null;
	try {
		anchor = decodeURIComponent(anchor);
	} catch {
		// keep the raw anchor
	}
	return { routePath, anchor };
}

function previewText(element, limit = 320) {
	return (element?.textContent || "").replace(/\s+/g, " ").trim().slice(0, limit);
}

// Text of a heading's section: everything up to the next heading of the same
// or a higher level, so a section keeps its subsections.
function previewSectionText(heading, level) {
	const parts = [];
	for (let node = heading.nextElementSibling; node; node = node.nextElementSibling) {
		const nextLevel = /^H([1-6])$/.test(node.tagName) ? Number(node.tagName[1]) : 0;
		if (nextLevel && nextLevel <= level) break;
		if (node.classList.contains("mermaid")) continue;
		const text = previewText(node);
		if (text) parts.push(text);
		if (parts.join(" ").length > 300) break;
	}
	return parts.join(" ").slice(0, 300);
}

function previewFirstParagraph(body) {
	const paragraph = [...body.querySelectorAll("p")].find(
		(element) => previewText(element).length > 0,
	);
	return previewText(paragraph || body);
}

function buildLinkPreview(page, anchor) {
	const body = new DOMParser().parseFromString(page.html, "text/html").body;
	const headings = [...body.querySelectorAll("h1,h2,h3,h4,h5,h6")];
	const target = anchor
		? [...body.querySelectorAll("[id]")].find((element) => element.id === anchor)
		: null;
	const title =
		previewText(headings.find((heading) => heading.tagName === "H1") || headings[0]) ||
		page.title;
	const path = `/${page.routePath}`;

	if (!target) return { path, title, anchor: "", excerpt: previewFirstParagraph(body) };

	const isHeading = /^H[1-6]$/.test(target.tagName);
	const anchorText = previewText(target);
	if (!isHeading) {
		const block = target.closest("p,li,td,blockquote") || target;
		return { path, title, anchor: anchorText, excerpt: previewText(block) };
	}
	return {
		path,
		title,
		anchor: anchorText,
		excerpt: previewSectionText(target, Number(target.tagName[1])),
	};
}

async function fetchLinkPreviewPage(routePath) {
	if (staticData) return getStaticPage(routePath).page || null;
	const encoded = routePath.split("/").map(encodeURIComponent).join("/");
	const response = await fetch(`/api/page/${encoded}`);
	if (!response.ok) return null;
	const data = await response.json();
	return data.page || null;
}

function loadLinkPreview({ routePath, anchor }) {
	const key = `${routePath}#${anchor}`;
	if (!linkPreviewCache.has(key)) {
		// Cached as a promise: hovering the same link twice must not refetch.
		linkPreviewCache.set(
			key,
			fetchLinkPreviewPage(routePath)
				.then((page) => (page ? buildLinkPreview(page, anchor) : null))
				.catch(() => null),
		);
	}
	return linkPreviewCache.get(key);
}

function getLinkPreviewCard() {
	if (linkPreviewCard) return linkPreviewCard;
	linkPreviewCard = document.createElement("div");
	linkPreviewCard.className = "link-preview";
	linkPreviewCard.hidden = true;
	// The card repeats the link target; screen readers get it from the link.
	linkPreviewCard.setAttribute("aria-hidden", "true");
	document.body.appendChild(linkPreviewCard);
	return linkPreviewCard;
}

function positionLinkPreview(card, link) {
	const margin = 8;
	const linkRect = link.getBoundingClientRect();
	card.hidden = false;
	card.style.left = "0px";
	card.style.top = "0px";
	const cardRect = card.getBoundingClientRect();
	const left = Math.max(
		margin,
		Math.min(
			linkRect.left + linkRect.width / 2 - cardRect.width / 2,
			window.innerWidth - cardRect.width - margin,
		),
	);
	let top = linkRect.bottom + margin;
	if (top + cardRect.height > window.innerHeight - margin)
		top = Math.max(margin, linkRect.top - cardRect.height - margin);
	card.style.left = `${left}px`;
	card.style.top = `${top}px`;
}

function renderLinkPreview(link, preview) {
	const card = getLinkPreviewCard();
	const rows = [
		["link-preview-path", preview.path],
		["link-preview-title", preview.title],
		["link-preview-anchor", preview.anchor],
		["link-preview-excerpt", preview.excerpt],
	];
	card.replaceChildren(
		...rows
			.filter(([, text]) => text)
			.map(([className, text]) => {
				const row = document.createElement("div");
				row.className = className;
				row.textContent = text;
				return row;
			}),
	);
	positionLinkPreview(card, link);
}

function hideLinkPreview() {
	clearTimeout(linkPreviewTimer);
	linkPreviewTimer = null;
	linkPreviewTarget = null;
	if (linkPreviewCard) linkPreviewCard.hidden = true;
}

async function showLinkPreview(link) {
	const target = linkPreviewTargetFromHref(link.getAttribute("href") || "");
	if (!target) return;
	const preview = await loadLinkPreview(target);
	// The pointer may have left the link while the page was loading.
	if (!preview || linkPreviewTarget !== link) return;
	renderLinkPreview(link, preview);
}

function initLinkPreview() {
	document.addEventListener("mouseover", (event) => {
		const link = event.target.closest?.("#page-content a[href]");
		if (!link || link === linkPreviewTarget) return;
		// Autolinked headings and link-free anchors are not preview targets.
		if (link.closest("h1,h2,h3,h4,h5,h6")) return;
		if (!linkPreviewTargetFromHref(link.getAttribute("href") || "")) return;
		linkPreviewTarget = link;
		clearTimeout(linkPreviewTimer);
		linkPreviewTimer = setTimeout(() => {
			linkPreviewTimer = null;
			showLinkPreview(link).catch(() => {});
		}, LINK_PREVIEW_DELAY_MS);
	});

	document.addEventListener("mouseout", (event) => {
		const link = event.target.closest?.("#page-content a[href]");
		if (!link || link !== linkPreviewTarget) return;
		if (event.relatedTarget instanceof Node && link.contains(event.relatedTarget)) return;
		hideLinkPreview();
	});

	document.addEventListener("click", hideLinkPreview, true);
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") hideLinkPreview();
	});
	window.addEventListener("scroll", hideLinkPreview, { passive: true });
}

function fuzzyDistance(a, b, maxDistance) {
	if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
	let twoRowsAgo = null;
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			current[j] = Math.min(
				previous[j] + 1,
				current[j - 1] + 1,
				previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			if (
				twoRowsAgo &&
				a[i - 1] === b[j - 2] &&
				a[i - 2] === b[j - 1]
			)
				current[j] = Math.min(current[j], twoRowsAgo[j - 2] + 1);
		}
		twoRowsAgo = previous;
		previous = current;
	}
	return previous[b.length];
}

function findFuzzyMatch(text, query) {
	const q = query.toLowerCase();
	if (/\s/.test(q)) return null;
	let maxDistance = 0;
	if (q.length >= 7) maxDistance = 2;
	else if (q.length >= 4) maxDistance = 1;
	if (!maxDistance) return null;
	let best = null;
	for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
		const distance = fuzzyDistance(q, match[0].toLowerCase(), maxDistance);
		if (distance > maxDistance || (best && distance >= best.distance)) continue;
		best = { index: match.index, length: match[0].length, text: match[0], distance };
	}
	return best;
}

// fzf-style: every query character appears in order, gaps allowed, so an
// abbreviation such as "DasgutTit" finds "Das ist ein guter Title". Spaces in the
// query are ignored, since they are usually just typing rhythm.
function findSubsequence(text, query) {
	const q = query.toLowerCase().replace(/\s+/g, "");
	if (q.length < 3) return null;
	const lower = text.toLowerCase();
	const indices = [];
	let cursor = 0;
	let wordStarts = 0;
	let consecutive = 0;
	for (const char of q) {
		const found = lower.indexOf(char, cursor);
		if (found === -1) return null;
		if (found === 0 || !/[\p{L}\p{N}]/u.test(lower[found - 1])) wordStarts++;
		if (indices.length && found === cursor) consecutive++;
		indices.push(found);
		cursor = found + 1;
	}
	// Matches that start words and keep runs together rank above scattered ones.
	const raw = (wordStarts * 2 + consecutive * 1.5) / (q.length * 2);
	const spread = (lower.length - q.length) / 2000;
	return { indices, quality: Math.max(0.05, Math.min(1, raw - spread)) };
}

function subsequenceScore(text, query, weight) {
	const match = findSubsequence(text, query);
	return match ? Math.max(1, Math.round(weight * match.quality)) : 0;
}

// Multi-word queries that match nowhere as a phrase: every word must occur in
// the page, exactly or within the fuzzy distance. Returns the text each word
// matched (so a typo is highlighted as the word the page really uses), or null.
function multiWordTerms(doc, query) {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length < 2) return null;
	const haystack = [doc.title, ...doc.headings, doc.bodyText].join(" ");
	const lower = haystack.toLowerCase();
	const terms = [];
	for (const word of words) {
		if (lower.includes(word)) terms.push(word);
		else {
			const match = findFuzzyMatch(haystack, word);
			if (!match) return null;
			terms.push(match.text);
		}
	}
	return terms;
}

// Compact or abbreviated input ("otdsmismatch" for "otdsversion mismatch"): the
// query characters in order, but as at most three runs and inside a short
// window, so a match reads like the query instead of being scattered over the
// page. Returns the shortest such window as text, or null.
function findWindow(text, query) {
	const q = query.toLowerCase().replace(/\s+/g, "");
	if (q.length < 4) return null;
	const lower = text.toLowerCase();
	const maxSpan = q.length * 3;
	let best = null;
	for (let start = lower.indexOf(q[0]); start !== -1; start = lower.indexOf(q[0], start + 1)) {
		if (start > 0 && /[\p{L}\p{N}]/u.test(lower[start - 1])) continue;
		let cursor = start + 1;
		let runs = 1;
		let ok = true;
		for (let i = 1; i < q.length; i++) {
			const found = lower.indexOf(q[i], cursor);
			if (found === -1) return best;
			if (found - start >= maxSpan) {
				ok = false;
				break;
			}
			if (found !== cursor && ++runs > 3) {
				ok = false;
				break;
			}
			cursor = found + 1;
		}
		if (ok && (!best || cursor - start < best.span))
			best = { span: cursor - start, text: text.slice(start, cursor), length: q.length };
	}
	return best;
}

function windowScore(doc, query) {
	const match = findWindow([doc.title, ...doc.headings, doc.bodyText].join(" "), query);
	// Stays below 1, the weakest score of every other fuzzy tier.
	return match ? 0.1 + 0.8 * (match.length / match.span) : 0;
}

function windowTerms(doc, query) {
	const match = findWindow([doc.title, ...doc.headings, doc.bodyText].join(" "), query);
	return match ? [match.text] : null;
}

function highlightText(text, query, terms = null) {
	if (!query) return escapeHtml(text);
	if (terms) {
		const alternatives = [...terms]
			.sort((a, b) => b.length - a.length)
			.map((term) => escapeRegExp(escapeHtml(term)))
			.join("|");
		return escapeHtml(text).replace(
			new RegExp(`(${alternatives})`, "ig"),
			'<mark class="search-highlight">$1</mark>',
		);
	}
	const escapedQuery = escapeRegExp(query);
	if (text.toLowerCase().includes(query.toLowerCase())) {
		return escapeHtml(text).replace(
			new RegExp(`(${escapedQuery})`, "ig"),
			'<mark class="search-highlight">$1</mark>',
		);
	}
	const fuzzyMatch = findFuzzyMatch(text, query);
	if (fuzzyMatch) {
		const end = fuzzyMatch.index + fuzzyMatch.length;
		return `${escapeHtml(text.slice(0, fuzzyMatch.index))}<mark class="search-highlight">${escapeHtml(text.slice(fuzzyMatch.index, end))}</mark>${escapeHtml(text.slice(end))}`;
	}
	const match = findSubsequence(text, query);
	if (!match) return escapeHtml(text);
	// Abbreviation matches mark each character, which is what explains the hit.
	let html = "";
	let last = 0;
	for (const index of match.indices) {
		html += escapeHtml(text.slice(last, index));
		html += `<mark class="search-highlight">${escapeHtml(text[index])}</mark>`;
		last = index + 1;
	}
	return html + escapeHtml(text.slice(last));
}

function buildSearchSnippet(doc, query, terms = null) {
	const lowerBody = doc.bodyText.toLowerCase();
	if (terms) {
		const found = terms
			.map((term) => ({ index: lowerBody.indexOf(term.toLowerCase()), term }))
			.filter((hit) => hit.index !== -1)
			.sort((a, b) => a.index - b.index)[0];
		if (!found) return doc.bodyText.slice(0, 160);
		const start = Math.max(0, found.index - 50);
		const end = Math.min(doc.bodyText.length, found.index + found.term.length + 90);
		return `${start > 0 ? "…" : ""}${doc.bodyText.slice(start, end)}${end < doc.bodyText.length ? "…" : ""}`;
	}
	const lowerQuery = query.toLowerCase();
	const exactIndex = lowerBody.indexOf(lowerQuery);
	const fuzzyMatch = exactIndex === -1 ? findFuzzyMatch(doc.bodyText, query) : null;
	const subsequence =
		exactIndex === -1 && !fuzzyMatch ? findSubsequence(doc.bodyText, query) : null;
	if (exactIndex === -1 && !fuzzyMatch && !subsequence)
		return doc.bodyText.slice(0, 160);
	const index =
		exactIndex !== -1 ? exactIndex : (fuzzyMatch?.index ?? subsequence.indices[0]);
	const matchLength = fuzzyMatch ? fuzzyMatch.length : query.length;
	const start = Math.max(0, index - 50);
	const end = Math.min(doc.bodyText.length, index + matchLength + 90);
	return `${start > 0 ? "…" : ""}${doc.bodyText.slice(start, end)}${end < doc.bodyText.length ? "…" : ""}`;
}

function fuzzyScore(text, query, weight) {
	const match = findFuzzyMatch(text, query);
	return match ? weight - match.distance : 0;
}

function scoreSearchDoc(doc, query) {
	const q = query.toLowerCase();
	let score = 0;
	if (doc.title.toLowerCase().startsWith(q)) score += 160;
	else if (doc.title.toLowerCase().includes(q)) score += 100;
	if (doc.routePath.toLowerCase().includes(q)) score += 40;
	if (doc.headings.some((heading) => heading.toLowerCase().startsWith(q)))
		score += 80;
	else if (doc.headings.some((heading) => heading.toLowerCase().includes(q)))
		score += 45;
	if (doc.bodyText.toLowerCase().includes(q)) score += 10;
	if (score) return score;

	// Below the weakest exact match (10), above nothing: phrase misses only.
	if (multiWordTerms(doc, q)) return 2;

	// Every fuzzy score stays below the weakest exact match (10).
	let headingScore = 0;
	for (const heading of doc.headings)
		headingScore = Math.max(headingScore, fuzzyScore(heading, q, 7));
	const fuzzy = Math.max(
		fuzzyScore(doc.title, q, 9),
		fuzzyScore(doc.routePath, q, 5),
		headingScore,
		fuzzyScore(doc.bodyText, q, 3),
	);
	if (fuzzy) return fuzzy;

	// Body text is left out on purpose: in a long page almost any query is a
	// subsequence, which would bury the real hits in noise.
	let headingAbbreviation = 0;
	for (const heading of doc.headings)
		headingAbbreviation = Math.max(
			headingAbbreviation,
			subsequenceScore(heading, query, 8),
		);
	const abbreviation = Math.max(
		subsequenceScore(doc.title, query, 9),
		subsequenceScore(doc.routePath, query, 5),
		headingAbbreviation,
	);
	return abbreviation || windowScore(doc, query);
}

function findSearchTarget(doc, query) {
	const entries = doc.tableOfContents || [];
	const exactHeading = entries.find((entry) =>
		entry.text.toLowerCase().includes(query.toLowerCase()),
	);
	let fuzzyHeading = null;
	for (const entry of entries) {
		const match = findFuzzyMatch(entry.text, query);
		if (match && (!fuzzyHeading || match.distance < fuzzyHeading.distance))
			fuzzyHeading = { entry, distance: match.distance };
	}
	const abbreviationHeading = entries.find((entry) => findSubsequence(entry.text, query));
	const heading = exactHeading || fuzzyHeading?.entry || abbreviationHeading;
	return heading ? `${doc.routePath}#${heading.id}` : doc.routePath;
}

function findFuzzyResultQuery(doc, query) {
	const bodyMatch = findFuzzyMatch(doc.bodyText, query);
	if (bodyMatch) return bodyMatch.text;
	for (const entry of doc.tableOfContents || []) {
		const match = findFuzzyMatch(entry.text, query);
		if (match) return match.text;
	}
	return findFuzzyMatch(doc.title, query)?.text || query;
}

function closeSearch() {
	const overlay = document.getElementById("search-overlay");
	const root = document.getElementById("search-results");
	const input = document.getElementById("search-input");
	if (overlay) overlay.hidden = true;
	if (root) root.innerHTML = "";
	if (input) input.value = "";
	state.searchOpen = false;
	// The input is hidden but would keep focus, swallowing the global keys
	// (n/N, ?, Escape) until something else is clicked.
	if (input) input.blur();
}

function getSearchResultButtons() {
	return [...document.querySelectorAll(".search-result")];
}

function setActiveSearchResult(index) {
	const buttons = getSearchResultButtons();
	buttons.forEach((button, currentIndex) => {
		button.classList.toggle("search-result-active", currentIndex === index);
	});
	const active = buttons[index];
	active?.scrollIntoView({ block: "nearest" });
}

function openSearchResult(button) {
	if (!button) return;
	state.activeSearchQuery = button.dataset.query || "";
	state.searchMatchIndex = 0;
	closeSearch();
	navigate(button.dataset.route).catch(console.error);
}

function openSearch() {
	const overlay = document.getElementById("search-overlay");
	const input = document.getElementById("search-input");
	if (!overlay || !input) return;
	overlay.hidden = false;
	state.searchOpen = true;
	queueMicrotask(() => input.focus());
}

function runSearch(query) {
	const q = query.trim();
	const root = document.getElementById("search-results");
	if (!root) return;

	if (!q) {
		root.innerHTML = "";
		return;
	}

	const results = state.searchDocs
		.map((doc) => ({ doc, score: scoreSearchDoc(doc, q) }))
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, 12);

	if (!results.length) {
		root.innerHTML = '<div class="search-empty">No results</div>';
		return;
	}

	setTrustedHtml(
		root,
		results
		.map(({ doc, score }) => {
			const targetRoute = findSearchTarget(doc, q);
			const terms =
				score < 1
					? windowTerms(doc, q)
					: score < 10
						? multiWordTerms(doc, q)
						: null;
			const resultQuery = terms
				? terms.join("\n")
				: score < 10
					? findFuzzyResultQuery(doc, q)
					: q;
			return `
      <button type="button" class="search-result" data-route="${escapeHtml(targetRoute)}" data-query="${escapeHtml(resultQuery)}">
        <div class="search-result-title">${highlightText(doc.title, q, terms)}</div>
        <div class="search-result-path">/${escapeHtml(doc.routePath)}</div>
        <div class="search-result-snippet">${highlightText(buildSearchSnippet(doc, q, terms), q, terms)}</div>
      </button>
    `;
		})
		.join(""),
	);

	root.querySelectorAll("[data-route]").forEach((button, index) => {
		button.addEventListener("click", () => openSearchResult(button));
		button.addEventListener("mouseenter", () => setActiveSearchResult(index));
	});

	setActiveSearchResult(0);
}

function isEditableTarget(target) {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement ||
		target?.isContentEditable === true
	);
}

function positionSearchHighlightButton() {
	const controls = document.getElementById("search-highlight-controls");
	if (!controls) return;

	const toc = document.querySelector(".app-toc");
	const isDesktopTocVisible =
		toc &&
		window.innerWidth >= 1280 &&
		getComputedStyle(toc).display !== "none";

	if (!isDesktopTocVisible) {
		controls.style.right = "1.5rem";
		return;
	}

	const rect = toc.getBoundingClientRect();
	const gap = Math.max(window.innerWidth - rect.left, 24);
	controls.style.right = `${gap + 24}px`;
}

function setSearchHighlightButtonVisible(visible) {
	const controls = document.getElementById("search-highlight-controls");
	if (controls) controls.hidden = !visible;
	if (visible) positionSearchHighlightButton();
}

function clearSearchHighlights() {
	const content = document.getElementById("page-content");
	if (!content) return;

	content.querySelectorAll("mark.search-highlight-body").forEach((mark) => {
		mark.replaceWith(document.createTextNode(mark.textContent || ""));
	});

	content.normalize();
	state.activeSearchQuery = "";
	state.searchMatchIndex = 0;
	setSearchHighlightButtonVisible(false);
	const label = document.getElementById("search-highlight-count");
	if (label) label.textContent = "";
}

// Wraps the part of each text node that belongs to a match in its own <mark>.
function markRun(nodes, matcher) {
	const text = nodes.map((node) => node.nodeValue).join("");
	const matches = [...text.matchAll(matcher)].filter((m) => m[0]);
	if (!matches.length) return;

	let offset = 0;
	for (const node of nodes) {
		const value = node.nodeValue;
		const from = offset;
		offset += value.length;
		const parts = [];
		for (const match of matches) {
			const start = Math.max(match.index, from) - from;
			const end = Math.min(match.index + match[0].length, offset) - from;
			if (end > start) parts.push([start, end]);
		}
		if (!parts.length) continue;

		const fragment = document.createDocumentFragment();
		let last = 0;
		for (const [start, end] of parts) {
			fragment.appendChild(document.createTextNode(value.slice(last, start)));
			const mark = document.createElement("mark");
			mark.className = "search-highlight search-highlight-body";
			mark.textContent = value.slice(start, end);
			fragment.appendChild(mark);
			last = end;
		}
		fragment.appendChild(document.createTextNode(value.slice(last)));
		node.parentNode.replaceChild(fragment, node);
	}
}

// focusInitial jumps to the first match. Callers decide: a static export always
// has a route in location.hash, so "#/route" is not a sign of an in-page anchor.
function highlightSearchMatches(focusInitial = true) {
	const query = state.activeSearchQuery?.trim();
	if (!query) return;

	clearSearchHighlights();
	state.activeSearchQuery = query;

	const content = document.getElementById("page-content");
	if (!content) return;

	const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
		acceptNode(node) {
			// Whitespace-only nodes stay: they are the space between `code` and text.
			if (node.parentElement?.closest("script,style,mark"))
				return NodeFilter.FILTER_REJECT;
			return NodeFilter.FILTER_ACCEPT;
		},
	});

	// Several terms (multi-word fuzzy hits) travel newline-separated.
	const escapedQuery = query
		.split("\n")
		.filter(Boolean)
		.sort((a, b) => b.length - a.length)
		.map((term) => escapeRegExp(term).replace(/\s+/g, "\\s+"))
		.join("|");
	const matcher = new RegExp(escapedQuery, "ig");
	const textNodes = [];
	while (walker.nextNode()) textNodes.push(walker.currentNode);

	// A match may run across inline elements (`code`, bold, links), so text is
	// matched per run of neighbouring text nodes in one block, not per node. A
	// table cell or paragraph boundary ends the run: "a</td><td>b" is not "ab".
	const blockOf = (node) =>
		node.parentElement.closest("p,li,td,th,h1,h2,h3,h4,h5,h6,pre,blockquote,dt,dd,figcaption,summary") || content;
	const runs = [];
	for (const node of textNodes) {
		const block = blockOf(node);
		const last = runs[runs.length - 1];
		if (last && last.block === block) last.nodes.push(node);
		else runs.push({ block, nodes: [node] });
	}
	for (const { nodes } of runs) markRun(nodes, matcher);

	const marks = [...content.querySelectorAll("mark.search-highlight-body")];
	if (marks.length && focusInitial)
		focusSearchMatch(Math.min(state.searchMatchIndex, marks.length - 1));
	else if (marks.length) updateSearchHighlightCount(marks.length);
	else state.searchMatchIndex = 0;
	setSearchHighlightButtonVisible(Boolean(marks.length));
}

function updateSearchHighlightCount(total) {
	const label = document.getElementById("search-highlight-count");
	if (label)
		label.textContent = total ? `${state.searchMatchIndex + 1}/${total}` : "";
}

function focusSearchMatch(index) {
	const marks = [...document.querySelectorAll("mark.search-highlight-body")];
	if (!marks.length) return;
	// Wrap around at both ends so "next" from the last match lands on the first.
	const current = ((index % marks.length) + marks.length) % marks.length;
	state.searchMatchIndex = current;
	marks.forEach((mark) => mark.classList.remove("search-highlight-current"));
	const mark = marks[current];
	mark.classList.add("search-highlight-current");
	mark.scrollIntoView({ block: "center", behavior: "auto" });
	updateSearchHighlightCount(marks.length);
}

function initSearch() {
	const input = document.getElementById("search-input");
	const trigger = document.getElementById("search-trigger");
	const overlay = document.getElementById("search-overlay");
	if (!input || !trigger || !overlay) return;

	trigger.addEventListener("click", () => openSearch());
	input.addEventListener("input", () => runSearch(input.value));
	input.addEventListener("keydown", (event) => {
		if (!state.searchOpen) return;
		const buttons = getSearchResultButtons();
		if (!buttons.length) return;

		const currentIndex = buttons.findIndex((button) =>
			button.classList.contains("search-result-active"),
		);

		if (event.key === "ArrowDown") {
			event.preventDefault();
			setActiveSearchResult(Math.min(currentIndex + 1, buttons.length - 1));
			return;
		}

		if (event.key === "ArrowUp") {
			event.preventDefault();
			setActiveSearchResult(Math.max(currentIndex - 1, 0));
			return;
		}

		if (event.key === "Enter") {
			event.preventDefault();
			openSearchResult(buttons[Math.max(currentIndex, 0)]);
		}
	});

	document.addEventListener("keydown", (event) => {
		// Escape first: inside the search box it is the way out, so the editable
		// guard below must not swallow it.
		if (event.key === "Escape" && state.searchOpen) {
			event.preventDefault();
			closeSearch();
			return;
		}

		if (isEditableTarget(event.target)) return;

		const isShortcut =
			event.key === "/" ||
			((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k");
		if (isShortcut) {
			event.preventDefault();
			openSearch();
			input.select();
			return;
		}

		if (state.activeSearchQuery) {
			const backward = event.key === "N" || (event.key === "F3" && event.shiftKey);
			const forward = event.key === "n" || event.key === "F3";
			const next = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g";
			// n / N mirror Neovim; F3 and Cmd/Ctrl+G stay as the usual browser pair.
			if (forward || backward || next) {
				event.preventDefault();
				const step = backward || (next && event.shiftKey) ? -1 : 1;
				focusSearchMatch(state.searchMatchIndex + step);
				return;
			}
		}
	});

	overlay.addEventListener("click", (event) => {
		if (event.target === overlay) closeSearch();
	});

	document
		.getElementById("clear-search-highlights")
		?.addEventListener("click", () => clearSearchHighlights());
	document
		.getElementById("search-highlight-prev")
		?.addEventListener("click", () =>
			focusSearchMatch(state.searchMatchIndex - 1),
		);
	document
		.getElementById("search-highlight-next")
		?.addEventListener("click", () =>
			focusSearchMatch(state.searchMatchIndex + 1),
		);
	window.addEventListener("resize", () => positionSearchHighlightButton());
	window.addEventListener("scroll", () => positionSearchHighlightButton(), {
		passive: true,
	});

	if (staticData) {
		state.searchDocs = staticData.search;
		return;
	}

	fetch("/api/search-index")
		.then((response) => response.json())
		.then((docs) => {
			state.searchDocs = docs;
		})
		.catch(console.error);
}

function applyWidth(width) {
	// Expanded drops the reading column and uses the whole main area, so there is
	// nothing left for an individual artifact to expand into.
	document.documentElement.classList.toggle("width-expanded", width === "expanded");
	localStorage.setItem(WIDTH_STORAGE_KEY, width);
	syncExpandControls();
}

// Expanding one table or diagram breaks it out to the full main column. On the
// expanded page width that column is already in use, so the control is dropped
// instead of offering a toggle that would not move anything.
function syncExpandControls() {
	const expanded = document.documentElement.classList.contains("width-expanded");
	document.querySelectorAll(".media-expand").forEach((button) => {
		button.hidden = expanded;
	});
}

function initWidth() {
	const saved = localStorage.getItem(WIDTH_STORAGE_KEY);
	// Expanded is the default: the reading column is capped by the prose max-width
	// anyway, and most docs pages are read on wide screens where the extra room
	// for tables and diagrams is what people want.
	const width = WIDTHS.includes(saved) ? saved : "expanded";
	applyWidth(width);

	const select = document.getElementById("width-select");
	if (!select) return;
	select.value = width;
	select.addEventListener("change", () => applyWidth(select.value));
}

function initTheme() {
	const saved = localStorage.getItem(THEME_STORAGE_KEY) || "system";
	applyTheme(saved);

	document
		.getElementById("theme-select")
		?.addEventListener("change", (e) => applyTheme(e.target.value));

	window
		.matchMedia("(prefers-color-scheme: dark)")
		.addEventListener("change", () => {
			const current = localStorage.getItem(THEME_STORAGE_KEY) || "system";
			if (current === "system") applyTheme("system");
		});
}

function nodeContainsActive(node, activePath) {
	if (node.kind === "file") return node.routePath === activePath;
	return (node.children || []).some((child) =>
		nodeContainsActive(child, activePath),
	);
}

function createTree(nodes, activePath, depth = 0) {
	const ul = document.createElement("ul");
	ul.className = depth === 0 ? "sidebar-list-root" : "sidebar-list-nested";

	for (const node of nodes) {
		const li = document.createElement("li");
		li.className = depth === 0 ? "sidebar-item-root" : "sidebar-item-nested";

		if (node.kind === "directory") {
			const hasActiveChild = nodeContainsActive(node, activePath);
			const details = document.createElement("details");
			details.className = "sidebar-directory";
			if (hasActiveChild) details.open = true;

			const summary = document.createElement("summary");
			summary.className = hasActiveChild
				? "sidebar-directory-summary sidebar-link-active"
				: "sidebar-directory-summary";

			const label = document.createElement("span");
			label.className = "sidebar-directory-label";
			label.textContent = node.title;

			summary.appendChild(label);
			details.appendChild(summary);
			details.appendChild(
				createTree(node.children || [], activePath, depth + 1),
			);
			li.appendChild(details);
		} else {
			const a = document.createElement("a");
			const isActive = node.routePath === activePath;
			a.className = isActive
				? "sidebar-link sidebar-link-active"
				: "sidebar-link";
			a.href = routeHref(node.routePath);
			a.textContent = node.title;
			a.addEventListener("click", (event) => {
				event.preventDefault();
				navigate(node.routePath);
			});
			li.appendChild(a);
		}

		ul.appendChild(li);
	}

	return ul;
}

function renderBreadcrumbs(routePath) {
	const root = document.getElementById("breadcrumbs");
	root.innerHTML = "";
	const parts = routePath.split("/");

	parts.forEach((part, index) => {
		const span = document.createElement("span");
		const label = part
			.replace(/\.(md|mdx)$/i, "")
			.replace(/^readme$/i, "Home")
			.replace(/[-_]+/g, " ")
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.replace(/\b(api|cli|ui|ux|url|html|css|json|mdx|faq|sdk|http|sql)\b/gi, (w) => w.toUpperCase());

		span.className = "breadcrumb-part";
		if (index === parts.length - 1) span.setAttribute("aria-current", "page");
		span.textContent = label;
		root.appendChild(span);

		if (index < parts.length - 1) {
			const sep = document.createElement("span");
			sep.className = "breadcrumb-separator";
			sep.textContent = "›";
			root.appendChild(sep);
		}
	});
}

function flattenPages(nodes) {
	return nodes.flatMap((node) =>
		node.kind === "directory" ? flattenPages(node.children || []) : [node],
	);
}

// The nav override from the page's own frontmatter ("previous"/"next"): a
// route, or null for "no button". Titles come from the tree when the route
// exists there, otherwise from the last path segment.
function navOverrideTarget(pages, routePath) {
	const node = pages.find((page) => page.routePath === routePath);
	if (node) return node;
	const name = routePath.split("/").pop() || routePath;
	return {
		routePath,
		title: name
			.replace(/[-_]+/g, " ")
			.replace(/\b\w/g, (char) => char.toUpperCase()),
	};
}

function renderPageNav(routePath) {
	const root = document.getElementById("page-nav");
	root.innerHTML = "";
	const pages = flattenPages(state.site?.tree || []);
	const index = pages.findIndex((page) => page.routePath === routePath);
	if (index < 0) return;

	const overrides = state.page?.nav || {};
	for (const [side, node, label, className] of [
		["previous", pages[index - 1], "Previous", "page-nav-prev"],
		["next", pages[index + 1], "Next", "page-nav-next"],
	]) {
		// A key present in the frontmatter wins over the tree neighbor; null
		// means "no button on this side".
		const override = overrides[side];
		const target =
			override === undefined
				? node
				: override === null
					? undefined
					: navOverrideTarget(pages, override);
		if (!target) continue;

		const a = document.createElement("a");
		a.className = `page-nav-link ${className}`;
		a.href = routeHref(target.routePath);
		a.innerHTML = '<span class="page-nav-label"></span><span class="page-nav-title"></span>';
		a.firstChild.textContent = label;
		a.lastChild.textContent = target.title;
		a.addEventListener("click", (event) => {
			event.preventDefault();
			navigate(target.routePath);
		});
		root.appendChild(a);
	}
}

let tocObserver = null;
let tocScrollHandler = null;

function setActiveTocLink(id) {
	const links = [...document.querySelectorAll("#page-toc a")];
	links.forEach((link) =>
		link.classList.toggle("toc-link-active", link.dataset.id === id),
	);
	// A long "On this page" list scrolls inside its own column. Keep the entry
	// that the reader is looking at (the active one, else the first entry of the
	// current page) inside that column, or the list silently runs off.
	const current = links.find((link) => link.dataset.id === id) || links[0];
	const toc = document.querySelector(".app-toc");
	if (!current || !toc || toc.scrollHeight <= toc.clientHeight) return;
	const linkRect = current.getBoundingClientRect();
	const tocRect = toc.getBoundingClientRect();
	if (linkRect.top >= tocRect.top && linkRect.bottom <= tocRect.bottom) return;
	toc.scrollTop += linkRect.top - tocRect.top - 24;
}

function scrollToHash(hash) {
	if (!hash) return false;
	const id = hash.replace(/^#/, "");
	if (!id) return false;

	const target = document.getElementById(id);
	if (!target) return false;

	target.scrollIntoView({ block: "start", behavior: "auto" });
	setActiveTocLink(id);
	flashAnchorTarget(target);
	return true;
}

// An anchor link names a specific heading or block. Briefly show that target so
// the jump is visible even when the page does not otherwise change much.
let anchorFlashTimer = null;

function flashAnchorTarget(target) {
	// An empty anchor (`<a id="x"></a>` in front of a table cell's text) has no
	// box of its own: flashing it shows only a thin bar. Flash what it labels.
	if (!target.textContent.trim()) {
		target =
			target.closest("td,th,li,p,dt,dd,blockquote") || target.parentElement || target;
	}
	clearTimeout(anchorFlashTimer);
	document.querySelectorAll(".anchor-target-flash").forEach((element) => {
		element.classList.remove("anchor-target-flash");
	});
	// Re-adding the class in the same frame still animates, because a different
	// element usually carries it. Restarting on the same element needs a reflow.
	void target.offsetWidth;
	target.classList.add("anchor-target-flash");
	anchorFlashTimer = setTimeout(() => {
		target.classList.remove("anchor-target-flash");
	}, 1800);
}

function renderToc(entries) {
	const root = document.getElementById("page-toc");
	root.innerHTML = "";

	const ul = document.createElement("ul");
	ul.className = "toc-list";

	for (const entry of entries) {
		const li = document.createElement("li");
		li.className = `toc-indent-${Math.min(entry.depth - 1, 5)}`;

		const a = document.createElement("a");
		a.href = `#${entry.id}`;
		a.textContent = entry.text;
		a.dataset.id = entry.id;
		a.className = "toc-link";
		a.addEventListener("click", (event) => {
			event.preventDefault();
			const hash = `#${entry.id}`;
			const routePath = state.page?.routePath || "";
			history.replaceState(history.state, "", routeHref(routePath, entry.id));
			scrollToHash(hash);
		});
		li.appendChild(a);
		ul.appendChild(li);
	}

	root.appendChild(ul);
	setupScrollSpy(entries);
}

function findActiveHeading(entries) {
	const headings = entries
		.map((entry) => ({ entry, el: document.getElementById(entry.id) }))
		.filter((item) => item.el);

	if (headings.length === 0) return null;

	const activationTop = 120;
	const visible = headings.map(({ entry, el }) => ({
		entry,
		top: el.getBoundingClientRect().top,
		bottom: el.getBoundingClientRect().bottom,
	}));

	const lastPassed = visible.filter((item) => item.top <= activationTop).at(-1);
	if (lastPassed) return lastPassed.entry.id;

	return visible[0].entry.id;
}

function setupScrollSpy(entries) {
	if (tocObserver) tocObserver.disconnect();
	if (tocScrollHandler) window.removeEventListener("scroll", tocScrollHandler);

	const update = () => {
		const activeId = findActiveHeading(entries);
		if (activeId) setActiveTocLink(activeId);
	};

	tocObserver = new IntersectionObserver(() => update(), {
		rootMargin: "-120px 0px -60% 0px",
		threshold: [0, 1],
	});

	entries.forEach((entry) => {
		const el = document.getElementById(entry.id);
		if (el) tocObserver.observe(el);
	});

	tocScrollHandler = () => update();
	window.addEventListener("scroll", tocScrollHandler, { passive: true });
	update();
}

// Optional: the docs folder may ship elements.js to define custom elements used in
// MDX. The server only marks the body when the file exists: requesting a missing
// one logs a module MIME/404 error on every page load. A static export has no
// /docs-assets route, so it carries the source itself as a data URL.
const elementsSource = document.body.dataset.elements;
if (elementsSource) {
	const url =
		elementsSource === "on" ? "/docs-assets/elements.js" : elementsSource;
	import(url).catch(() => {});
}

let mermaidModulePromise = null;
let mermaidRenderCount = 0;

async function getMermaidModule() {
	// Static exports inline Mermaid as a classic script; server builds import it.
	mermaidModulePromise ??=
		window.mermaid ??
		import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs").then(
			(module) => module.default,
		);
	return mermaidModulePromise;
}

async function renderMermaid() {
	const blocks = document.querySelectorAll(".mermaid");
	if (!blocks.length) return;
	const mermaid = await getMermaidModule();
	const currentTheme = localStorage.getItem(THEME_STORAGE_KEY) || "system";
	// A re-render (theme change) must start from the source again; otherwise
	// mermaid re-parses the svg markup it produced the last time.
	for (const block of blocks) {
		if (block.querySelector("svg")) block.textContent = block.dataset.mermaidSource;
		block.removeAttribute("data-processed");
	}
	mermaid.initialize({
		startOnLoad: false,
		theme: isDarkLikeTheme(currentTheme) ? "dark" : "default",
		securityLevel: "loose",
	});
	// Per block: one invalid diagram used to reject the whole batch and abort
	// navigate(), which also skipped search highlighting and the scroll.
	for (const block of blocks) {
		await mermaid.run({ nodes: [block] }).catch((error) => {
			console.error("Mermaid could not render a diagram:", error);
		});
	}
}

function ensureMediaDialog() {
	let dialog = document.getElementById("media-dialog");
	if (dialog) return dialog;

	dialog = document.createElement("dialog");
	dialog.id = "media-dialog";
	dialog.className = "media-dialog";
	dialog.innerHTML = `
    <div class="media-dialog-panel">
      <div class="media-dialog-header">
        <div class="media-dialog-title">Preview</div>
        <div class="media-dialog-controls">
          <button type="button" class="media-zoom-button" data-zoom-action="out" aria-label="Zoom out">−</button>
          <button type="button" class="media-zoom-button" data-zoom-action="reset" aria-label="Reset zoom">Reset</button>
          <button type="button" class="media-zoom-button" data-zoom-action="in" aria-label="Zoom in">+</button>
          <button type="button" class="media-dialog-close" aria-label="Close preview">Close</button>
        </div>
      </div>
      <div class="media-dialog-body"></div>
    </div>
  `;

	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
	});
	// The page may have scrolled behind the dialog; re-check once it is gone.
	dialog.addEventListener("close", () => scheduleStickyHead());

	dialog
		.querySelector(".media-dialog-close")
		?.addEventListener("click", () => dialog.close());
	dialog.querySelectorAll("[data-zoom-action]").forEach((button) => {
		button.addEventListener("click", () =>
			adjustMediaZoom(button.getAttribute("data-zoom-action")),
		);
	});

	document.body.appendChild(dialog);
	return dialog;
}

function getMermaidSvgMetrics(block) {
	const svg = block.querySelector("svg");
	if (!svg) return null;

	const viewBox = svg.getAttribute("viewBox")?.trim().split(/\s+/).map(Number);

	const width =
		viewBox?.[2] ||
		svg.width?.baseVal?.value ||
		svg.getBoundingClientRect().width ||
		0;
	const height =
		viewBox?.[3] ||
		svg.height?.baseVal?.value ||
		svg.getBoundingClientRect().height ||
		0;

	return width > 0 && height > 0 ? { width, height } : null;
}

function setMediaZoom(clone, zoom) {
	clone.dataset.zoom = String(zoom);
	clone.style.setProperty("--media-zoom", String(zoom));
}

function setMediaPan(clone, x, y) {
	clone.dataset.panX = String(x);
	clone.dataset.panY = String(y);
	clone.style.setProperty("--media-pan-x", `${x}px`);
	clone.style.setProperty("--media-pan-y", `${y}px`);
}

function adjustMediaZoom(action) {
	const dialog = document.getElementById("media-dialog");
	const clone = dialog?.querySelector(".media-zoomed");
	if (!clone) return;

	const currentZoom = Number(clone.dataset.zoom || "1");
	let nextZoom = currentZoom;

	if (action === "in") nextZoom = Math.min(currentZoom * 1.2, 4);
	if (action === "out") nextZoom = Math.max(currentZoom / 1.2, 0.4);
	if (action === "reset") {
		nextZoom = 1;
		setMediaPan(clone, 0, 0);
	}

	setMediaZoom(clone, nextZoom);
}

function enlargeMediaClone(source, clone) {
	const sourceMetrics = source.matches("img")
		? { width: source.naturalWidth, height: source.naturalHeight }
		: getMermaidSvgMetrics(source);
	const sourceRenderedWidth = source.getBoundingClientRect().width || 0;
	const naturalWidth = sourceMetrics?.width || sourceRenderedWidth || 800;
	// Fill the dialog body (minus its p-4 padding) so the media uses the space.
	const available = (clone.parentElement?.clientWidth || 0) - 32;

	// A large diagram is scaled up to the space; a large image is fitted inside it,
	// since blowing a screenshot past the viewport only loses detail.
	const baseWidth = source.matches("img")
		? Math.max(1, Math.min(naturalWidth, available || naturalWidth))
		: Math.max(320, naturalWidth, available);

	clone.dataset.baseWidth = String(naturalWidth);
	clone.style.width = `${baseWidth}px`;
	setMediaZoom(clone, 1);
	setMediaPan(clone, 0, 0);
}

function setupMediaPanAndZoom(dialog, clone) {
	const body = dialog.querySelector(".media-dialog-body");
	if (!body || !clone) return;

	let isDragging = false;
	let pointerId = null;
	let startX = 0;
	let startY = 0;
	let startPanX = 0;
	let startPanY = 0;

	// The dialog is reused for every preview, so these are assigned rather than
	// added: an accumulated listener set would keep old, detached clones alive.
	body.onwheel = (event) => {
		event.preventDefault();
		const currentZoom = Number(clone.dataset.zoom || "1");
		const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
		setMediaZoom(clone, Math.min(4, Math.max(0.4, currentZoom * factor)));
	};

	// A drag that starts on the <img> would become the browser's native image drag
	// and cancel the pointer events, so only the space beside the image panned.
	body.ondragstart = (event) => event.preventDefault();

	body.onpointerdown = (event) => {
		if (event.button !== 0) return;
		isDragging = true;
		pointerId = event.pointerId;
		startX = event.clientX;
		startY = event.clientY;
		startPanX = Number(clone.dataset.panX || "0");
		startPanY = Number(clone.dataset.panY || "0");
		body.style.cursor = "grabbing";
		body.setPointerCapture?.(pointerId);
	};

	body.onpointermove = (event) => {
		if (!isDragging || event.pointerId !== pointerId) return;
		setMediaPan(
			clone,
			startPanX + (event.clientX - startX),
			startPanY + (event.clientY - startY),
		);
	};

	const stopDragging = (event) => {
		if (!isDragging || (pointerId !== null && event.pointerId !== pointerId))
			return;
		isDragging = false;
		body.style.cursor = "grab";
		if (pointerId !== null) body.releasePointerCapture?.(pointerId);
		pointerId = null;
	};

	body.onpointerup = stopDragging;
	body.onpointercancel = stopDragging;
	body.style.cursor = "grab";
}

async function renderExpandedMermaid(clone) {
	const source = clone.dataset.mermaidSource;
	if (!source) return false;

	const mermaid = await getMermaidModule();
	const currentTheme = localStorage.getItem(THEME_STORAGE_KEY) || "system";
	mermaid.initialize({
		startOnLoad: false,
		theme: isDarkLikeTheme(currentTheme) ? "dark" : "default",
		securityLevel: "loose",
	});

	const renderId = `mermaid-expanded-${++mermaidRenderCount}`;
	const { svg } = await mermaid.render(renderId, source);
	setTrustedHtml(clone, svg);
	return true;
}

// Fullscreen preview for any block media: a diagram renders again at the dialog
// size, an image is simply shown large, both pan and zoom. A table is read by
// scrolling instead, so it opens in a scrolling body with a pinned header.
async function openMediaDialog(source, label, mode = "zoom") {
	const dialog = ensureMediaDialog();
	const body = dialog.querySelector(".media-dialog-body");
	if (!body) return;
	const scroll = mode === "scroll";

	const title = dialog.querySelector(".media-dialog-title");
	if (title) title.textContent = label;

	// The page's fixed header copy would sit behind the dialog.
	hideStickyHead();
	dialog.dataset.mode = mode;
	body.innerHTML = "";
	body.scrollTop = 0;
	const clone = source.cloneNode(true);
	clone.removeAttribute("id");
	if (!scroll) clone.classList.add("media-zoomed");
	body.appendChild(clone);

	if (typeof dialog.showModal === "function") {
		dialog.showModal();
	} else {
		dialog.setAttribute("open", "open");
	}
	if (scroll) return;

	if (source.matches(".mermaid")) {
		const rerendered = await renderExpandedMermaid(clone);
		if (!rerendered) {
			const fallbackSvg = clone.querySelector("svg");
			if (fallbackSvg) {
				fallbackSvg.style.width = "100%";
				fallbackSvg.style.height = "auto";
				fallbackSvg.style.maxWidth = "none";
			}
		}
	}

	enlargeMediaClone(source, clone);
	setupMediaPanAndZoom(dialog, clone);
}

// One action row for every block artifact, so tables, diagrams and images behave
// the same. Expand is a no-op on the expanded page width and is hidden there.
function addMediaActions(wrap, { source, label, fullscreen = false }) {
	const actions = document.createElement("div");
	actions.className = "media-actions";

	const expand = document.createElement("button");
	expand.type = "button";
	expand.className = "media-action media-expand";
	expand.textContent = "Expand";
	expand.setAttribute("aria-expanded", "false");
	expand.addEventListener("click", () => {
		const expanded = wrap.classList.toggle("media-wrap-expanded");
		actions.classList.toggle("media-actions-expanded", expanded);
		expand.textContent = expanded ? "Collapse" : "Expand";
		expand.setAttribute("aria-expanded", String(expanded));
	});
	actions.appendChild(expand);

	if (fullscreen) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "media-action";
		button.textContent = "Fullscreen";
		button.addEventListener("click", () => {
			openMediaDialog(source, label, fullscreen).catch(console.error);
		});
		actions.appendChild(button);
	}

	wrap.before(actions);
	return { actions, expand };
}

function enhanceMermaidBlocks() {
	document.querySelectorAll("#page-content .mermaid").forEach((block) => {
		if (block.parentElement?.classList.contains("media-wrap")) return;

		block.classList.add("mermaid-block");

		const wrap = document.createElement("div");
		wrap.className = "media-wrap";
		block.parentNode.insertBefore(wrap, block);
		wrap.appendChild(block);

		addMediaActions(wrap, { source: block, label: "Diagram", fullscreen: "zoom" });
	});
}

// A paragraph that holds nothing but an image is a figure: it gets the same
// Expand action as a table. An image inline with text stays a word-sized inline
// element and keeps no controls.
function enhanceImages() {
	document.querySelectorAll("#page-content p > img").forEach((img) => {
		const paragraph = img.closest("p");
		if (!paragraph || paragraph.querySelectorAll("img").length !== 1) return;
		if (paragraph.textContent.trim() !== "") return;

		paragraph.classList.add("media-wrap");
		addMediaActions(paragraph, { source: img, label: img.alt || "Image" });

		// Clicking the image itself opens it full size; a dedicated button would
		// be one more control next to a target that is already obvious.
		img.classList.add("media-zoom-target");
		img.addEventListener("click", () => {
			// In review mode a click on an image comments on it instead.
			if (reviewState.enabled) return;
			if (!window.getSelection()?.isCollapsed) return;
			openMediaDialog(img, img.alt || "Image", "zoom").catch(console.error);
		});
	});
}

function getCopyIconSvg() {
	return `
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="5" y="3" width="8" height="10" rx="2"></rect>
      <path d="M3.5 10.5V5.5A1.5 1.5 0 0 1 5 4"></path>
    </svg>
  `;
}

function getCheckIconSvg() {
	return `
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3.5 8.5 6.5 11.5 12.5 5.5"></path>
    </svg>
  `;
}

function setCopyButtonState(button, state) {
	if (state === "copied") {
		setTrustedHtml(button, getCheckIconSvg());
		button.setAttribute("aria-label", "Copied");
		return;
	}

	setTrustedHtml(button, getCopyIconSvg());
	button.setAttribute(
		"aria-label",
		state === "failed" ? "Copy failed" : "Copy code",
	);
}

async function copyCodeFromButton(button) {
	const wrapper = button.closest(".code-block-wrap");
	const code = wrapper?.querySelector("pre code");
	const text = code?.textContent;
	if (!text) return;

	try {
		await navigator.clipboard.writeText(text.replace(/\n$/, ""));
		button.disabled = true;
		setCopyButtonState(button, "copied");
		setTimeout(() => {
			setCopyButtonState(button, "idle");
			button.disabled = false;
		}, 1200);
	} catch {
		button.disabled = true;
		setCopyButtonState(button, "failed");
		setTimeout(() => {
			setCopyButtonState(button, "idle");
			button.disabled = false;
		}, 1200);
	}
}

function enhanceCodeBlocks() {
	document
		.querySelectorAll("#page-content figure[data-rehype-pretty-code-figure]")
		.forEach((figure) => {
			if (figure.parentElement?.classList.contains("code-block-wrap")) return;

			const wrap = document.createElement("div");
			wrap.className = "code-block-wrap";

			const actions = document.createElement("div");
			actions.className = "code-block-actions";

			const button = document.createElement("button");
			button.type = "button";
			button.className = "code-copy-button";
			setCopyButtonState(button, "idle");
			button.addEventListener("click", () => copyCodeFromButton(button));

			figure.parentNode.insertBefore(wrap, figure);
			const lang = figure.querySelector("pre")?.dataset.language;
			if (lang && lang !== "text" && lang !== "plaintext") {
				const label = document.createElement("span");
				label.className = "code-lang";
				label.textContent = lang;
				actions.appendChild(label);
			}

			wrap.appendChild(actions);
			actions.appendChild(button);
			wrap.appendChild(figure);
		});
}

function enhanceTableExpandToggles() {
	// Only top-level tables break out; nested ones stay inside their block.
	document.querySelectorAll("#page-content > .table-scroll").forEach((wrap) => {
		if (wrap.previousElementSibling?.classList.contains("media-actions")) return;
		addMediaActions(wrap, {
			source: wrap.querySelector("table"),
			label: "Table",
			fullscreen: "scroll",
		});
	});
}

// A table header cannot be pinned with CSS sticky: .table-scroll is a horizontal
// scroll container, which bounds every sticky child. So a fixed copy of the
// header stands in while the real one is above the viewport, mirroring the
// table's horizontal scroll so the columns stay aligned.
let stickyHead = null;
let stickyCopyKey = "";
let stickyFrame = 0;

function stickyHeadElement() {
	if (!stickyHead) {
		stickyHead = document.createElement("div");
		stickyHead.className = "table-sticky-head doc-prose";
		// Decoration only: the real header stays in the document.
		stickyHead.setAttribute("aria-hidden", "true");
		stickyHead.hidden = true;
		document.body.appendChild(stickyHead);
	}
	return stickyHead;
}

function hideStickyHead() {
	// The next page needs its own header copy, not the previous table's.
	stickyCopyKey = "";
	if (stickyHead) stickyHead.hidden = true;
}

function activeStickyTable() {
	for (const wrap of document.querySelectorAll("#page-content > .table-scroll")) {
		const thead = wrap.querySelector("thead");
		if (!thead) continue;
		const headRect = thead.getBoundingClientRect();
		const wrapRect = wrap.getBoundingClientRect();
		// Gone above the viewport, but rows are still on screen.
		if (headRect.bottom > 0 || wrapRect.bottom < headRect.height) continue;
		return { wrap, thead, headRect, wrapRect };
	}
	return null;
}

function renderStickyHead() {
	stickyFrame = 0;
	// A preview dialog covers the page; nothing to pin behind it.
	if (document.getElementById("media-dialog")?.open) {
		hideStickyHead();
		return;
	}
	const active = activeStickyTable();
	if (!active) {
		hideStickyHead();
		return;
	}

	const { wrap, thead, wrapRect } = active;
	const table = wrap.querySelector("table");
	const widths = [...thead.rows[0].cells].map((cell) =>
		Math.round(cell.getBoundingClientRect().width),
	);
	const head = stickyHeadElement();

	// Rebuild only when the column layout changed; the position updates every frame.
	const key = `${Math.round(wrapRect.width)}|${widths.join(",")}`;
	if (key !== stickyCopyKey) {
		stickyCopyKey = key;
		const copy = document.createElement("table");
		copy.className = "table-sticky-copy";
		copy.style.width = `${table.getBoundingClientRect().width}px`;
		const group = document.createElement("colgroup");
		for (const width of widths) {
			const col = document.createElement("col");
			col.style.width = `${width}px`;
			group.appendChild(col);
		}
		copy.append(group, thead.cloneNode(true));
		head.replaceChildren(copy);
	}

	head.hidden = false;
	// The copy's own left border sits on the wrapper's, so the cells line up.
	head.style.left = `${wrapRect.left}px`;
	head.style.width = `${wrap.clientWidth}px`;
	head.firstElementChild.style.marginLeft = `${-wrap.scrollLeft}px`;
}

function scheduleStickyHead() {
	if (stickyFrame) return;
	stickyFrame = requestAnimationFrame(renderStickyHead);
}

function initStickyTableHeads() {
	window.addEventListener("scroll", scheduleStickyHead, { passive: true });
	window.addEventListener("resize", scheduleStickyHead);
	// Scroll does not bubble, so a capture listener picks up the table's own
	// horizontal scrolling too.
	document.addEventListener("scroll", scheduleStickyHead, true);
}

function enhanceContent() {
	document.querySelectorAll("#page-content table").forEach((table) => {
		if (table.parentElement?.classList.contains("table-scroll")) return;
		const wrapper = document.createElement("div");
		wrapper.className = "table-scroll";
		table.parentNode.insertBefore(wrapper, table);
		wrapper.appendChild(table);
	});

	hideStickyHead();
	enhanceTableExpandToggles();
	enhanceCodeBlocks();
	enhanceMermaidBlocks();
	enhanceImages();
	syncExpandControls();
	enhanceReviewElements();
	annotateCurrentPage();
	hideSelectionToolbar();
	scheduleStickyHead();
}

function setPageProcessingToast(
	visible,
	message = "Processing links and page metadata…",
) {
	const toast = document.getElementById("page-processing-toast");
	if (!toast) return;
	toast.hidden = !visible;
	toast.textContent = message;
}

const REVIEW_MODE_KEY = "docs-renderer-review-mode";
// Review ships with every server run; a static export has no endpoint to save to.
const reviewAvailable = !staticData;
const reviewState = {
	// Opt-in: the annotations stay off until the setting is switched on.
	enabled: reviewAvailable && localStorage.getItem(REVIEW_MODE_KEY) === "on",
	comments: [],
	count: 0,
	selection: null,
	viewingId: null,
	screenshot: null,
	saving: false,
	uploading: false,
};

function currentRoute() {
	return state.page?.routePath || "";
}

function hideSelectionToolbar() {
	const toolbar = document.getElementById("selection-toolbar");
	if (toolbar) toolbar.hidden = true;
}

function showSelectionToolbar() {
	if (!reviewState.enabled || !reviewState.selection) return;
	const toolbar = document.getElementById("selection-toolbar");
	if (toolbar) toolbar.hidden = false;
}

function selectionTextOffsets(content, range, quote) {
	const before = range.cloneRange();
	before.selectNodeContents(content);
	before.setEnd(range.startContainer, range.startOffset);
	const selected = range.toString().replace(/\s+/g, " ");
	const leadingWhitespace = selected.length - selected.trimStart().length;
	const textStart = before.toString().replace(/\s+/g, " ").length + leadingWhitespace;
	return { textStart, textEnd: textStart + quote.length };
}

function captureSelection() {
	if (!reviewState.enabled || document.getElementById("comment-dialog")?.open) return;
	const selection = window.getSelection();
	const content = document.getElementById("page-content");
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
		hideSelectionToolbar();
		return;
	}
	const range = selection.getRangeAt(0);
	const ancestor = range.commonAncestorContainer;
	const quote = selection.toString().replace(/\s+/g, " ").trim();
	const blocks = content
		? [...content.querySelectorAll("[data-md-line]")].filter((block) =>
				range.intersectsNode(block),
			)
		: [];
	if (!content?.contains(ancestor) || !blocks.length || !quote) {
		hideSelectionToolbar();
		return;
	}
	const rect = range.getBoundingClientRect();
	reviewState.viewingId = null;
	reviewState.selection = {
		kind: "text",
		...selectionTextOffsets(content, range, quote),
		line: Math.min(...blocks.map((block) => Number(block.dataset.mdLine || "1"))),
		lineEnd: Math.max(
			...blocks.map((block) =>
				Number(block.dataset.mdEndLine || block.dataset.mdLine || "1"),
			),
		),
		quote,
		anchorX: rect.left + rect.width / 2,
		left: rect.left,
		top: rect.top,
		bottom: rect.bottom,
	};
	const toolbar = document.getElementById("selection-toolbar");
	toolbar.hidden = false;
	const halfWidth = toolbar.offsetWidth / 2;
	toolbar.style.left = `${Math.max(halfWidth + 8, Math.min(window.innerWidth - halfWidth - 8, reviewState.selection.anchorX))}px`;
	toolbar.style.top = `${Math.max(8, rect.top - toolbar.offsetHeight - 8)}px`;
	showSelectionToolbar();
}

function openSelectionComment() {
	if (!reviewState.selection) return;
	const dialog = document.getElementById("comment-dialog");
	const existing = reviewState.comments.find(
		(comment) => comment.id === reviewState.viewingId,
	);
	const textarea = document.getElementById("comment-text");
	document.getElementById("comment-quote").textContent = reviewState.selection.quote;
	textarea.value = existing?.text || "";
	textarea.readOnly = Boolean(existing);
	document.getElementById("comment-save").textContent = existing ? "Close" : "Save";
	document.getElementById("comment-shot-remove").hidden = Boolean(existing);
	document.querySelector(".comment-shortcut").textContent = existing
		? ""
		: "⌘V pastes a screenshot · ⌘↵ saves";
	document.getElementById("comment-error").hidden = true;
	reviewState.screenshot = existing?.screenshot || null;
	updateCommentScreenshot();
	hideSelectionToolbar();
	dialog.show();

	const bounds = dialog.getBoundingClientRect();
	const left = Math.max(
		8,
		Math.min(reviewState.selection.left, window.innerWidth - bounds.width - 8),
	);
	const below = reviewState.selection.bottom + 12 + bounds.height <= window.innerHeight - 8;
	const top = below
		? reviewState.selection.bottom + 12
		: Math.max(8, reviewState.selection.top - bounds.height - 12);
	dialog.style.left = `${left}px`;
	dialog.style.top = `${top}px`;
	dialog.classList.toggle("comment-above", !below);
	dialog.style.setProperty(
		"--comment-arrow-left",
		`${Math.max(16, Math.min(bounds.width - 16, reviewState.selection.anchorX - left))}px`,
	);
	document.getElementById("comment-text").focus();
}

function clearReviewAnnotations() {
	const content = document.getElementById("page-content");
	if (!content) return;
	content.querySelectorAll(".review-annotation").forEach((mark) => {
		mark.replaceWith(...mark.childNodes);
	});
	content.querySelectorAll(".review-element-commented").forEach((element) => {
		element.classList.remove("review-element-commented");
		delete element.dataset.reviewCommentId;
		delete element.dataset.reviewCommentCount;
	});
	content.normalize();
}

function buildReviewTextModel() {
	const content = document.getElementById("page-content");
	const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) =>
			node.parentElement?.closest("button, script, style")
				? NodeFilter.FILTER_REJECT
				: NodeFilter.FILTER_ACCEPT,
	});
	let text = "";
	let previousSpace = false;
	const entries = [];
	while (walker.nextNode()) {
		const node = walker.currentNode;
		const entry = { node, start: text.length, text: "", map: [], endRaw: 0 };
		for (let index = 0; index < node.data.length; index++) {
			const whitespace = /\s/.test(node.data[index]);
			if (whitespace && previousSpace) continue;
			entry.map.push(index);
			entry.text += whitespace ? " " : node.data[index];
			entry.endRaw = index + 1;
			text += whitespace ? " " : node.data[index];
			previousSpace = whitespace;
		}
		if (entry.text) entries.push(entry);
	}
	return { text, entries };
}

function annotateTextComment(model, comment) {
	let start = comment.textStart;
	let end = comment.textEnd;
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		model.text.slice(start, end) !== comment.quote
	) {
		start = model.text.indexOf(comment.quote);
		end = start < 0 ? -1 : start + comment.quote.length;
	}
	if (start < 0) return;

	for (const entry of model.entries) {
		const entryEnd = entry.start + entry.text.length;
		const localStart = Math.max(0, start - entry.start);
		const localEnd = Math.min(entry.text.length, end - entry.start);
		if (start >= entryEnd || end <= entry.start || localStart >= localEnd) continue;
		const rawStart = entry.map[localStart] ?? entry.endRaw;
		const rawEnd = entry.map[localEnd] ?? entry.endRaw;
		const range = document.createRange();
		range.setStart(entry.node, rawStart);
		range.setEnd(entry.node, rawEnd);
		const mark = document.createElement("mark");
		mark.className = "review-annotation";
		mark.dataset.commentId = comment.id;
		mark.tabIndex = 0;
		mark.title = comment.text;
		mark.setAttribute("aria-label", `View comment ${comment.number}`);
		range.surroundContents(mark);
		const open = (event) => {
			event.stopPropagation();
			openStoredReviewComment(comment, mark.getBoundingClientRect());
		};
		mark.addEventListener("click", open);
		mark.addEventListener("keydown", (event) => {
			if (!['Enter', ' '].includes(event.key)) return;
			event.preventDefault();
			open(event);
		});
	}
}

// One continuous bar per comment (first to last commented block, gaps between
// blocks included), all at the same x so nested content lines up.
function drawReviewBars() {
	const layer = document.getElementById("review-bars");
	layer.replaceChildren();
	const origin = layer.getBoundingClientRect();
	const spans = new Map();
	for (const mark of document.querySelectorAll("#page-content .review-annotation")) {
		const block = mark.closest("p, li, td, th, h1, h2, h3, h4, h5, h6");
		if (!block) continue;
		const rect = block.getBoundingClientRect();
		// A list item's own text ends where its nested list starts.
		const nested = block.querySelector(":scope > ul, :scope > ol");
		const bottom = nested ? nested.getBoundingClientRect().top : rect.bottom;
		const span = spans.get(mark.dataset.commentId) ?? { top: rect.top, bottom };
		span.top = Math.min(span.top, rect.top);
		span.bottom = Math.max(span.bottom, bottom);
		spans.set(mark.dataset.commentId, span);
	}
	for (const { top, bottom } of spans.values()) {
		const bar = document.createElement("div");
		bar.className = "review-bar";
		bar.style.top = `${top - origin.top + 4}px`;
		bar.style.height = `${Math.max(bottom - top - 8, 4)}px`;
		layer.appendChild(bar);
	}
}

function annotateCurrentPage() {
	if (!reviewState.enabled || !state.page) return;
	clearReviewAnnotations();
	const comments = reviewState.comments.filter(
		(comment) => comment.routePath === currentRoute(),
	);
	const textComments = comments.filter((comment) => !comment.kind || comment.kind === "text");
	if (textComments.length) {
		for (const comment of [...textComments].sort(
			(a, b) => (b.textStart ?? 0) - (a.textStart ?? 0),
		)) {
			// Earlier annotations split text nodes, invalidating cached offsets.
			annotateTextComment(buildReviewTextModel(), comment);
		}
	}

	for (const comment of comments.filter((item) => item.kind && item.kind !== "text")) {
		const element = [...document.querySelectorAll(`[data-review-kind="${comment.kind}"]`)].find(
			(candidate) => {
				const anchor = candidate.closest("[data-md-line]") || candidate.querySelector("[data-md-line]");
				return Number(anchor?.dataset.mdLine || "0") === comment.line;
			},
		);
		if (!element) continue;
		element.classList.add("review-element-commented");
		element.dataset.reviewCommentId = comment.id;
		element.dataset.reviewCommentCount = String(
			Number(element.dataset.reviewCommentCount || "0") + 1,
		);
	}
	drawReviewBars();
}

function openStoredReviewComment(comment, rect) {
	reviewState.viewingId = comment.id;
	reviewState.selection = {
		kind: comment.kind || "text",
		line: comment.line,
		lineEnd: comment.lineEnd,
		textStart: comment.textStart,
		textEnd: comment.textEnd,
		quote: comment.quote,
		anchorX: rect.left + rect.width / 2,
		left: rect.left,
		top: rect.top,
		bottom: rect.bottom,
	};
	openSelectionComment();
}

function reviewElementKind(element) {
	if (element.matches(".mermaid")) return "mermaid";
	if (element.matches("table")) return "table";
	if (element.matches("img")) return "image";
	return "code";
}

function openReviewElement(element) {
	const kind = reviewElementKind(element);
	const anchor = element.closest("[data-md-line]") || element.querySelector("[data-md-line]");
	if (!anchor) return;
	const text = (element.textContent || "").replace(/\s+/g, " ").trim();
	let quote = `${kind}: ${text.slice(0, 240)}`;
	if (kind === "table") {
		const rows = [...element.querySelectorAll("tr")].map((row) =>
			[...row.querySelectorAll("th, td")]
				.map((cell) => cell.textContent?.trim() || "")
				.join(" | "),
		);
		quote = `Table: ${rows.join(" / ").slice(0, 240)}`;
	} else if (kind === "image") {
		quote = `Image: ${element.getAttribute("alt") || element.getAttribute("src") || "embedded image"}`;
	} else if (kind === "mermaid") {
		const source = element.dataset.mermaidSource || text;
		quote = `Mermaid diagram: ${source.slice(0, 240)}`;
	}
	const rect = element.getBoundingClientRect();
	reviewState.viewingId = null;
	reviewState.selection = {
		kind,
		line: Number(anchor.dataset.mdLine || "1"),
		lineEnd: Number(anchor.dataset.mdEndLine || anchor.dataset.mdLine || "1"),
		quote,
		anchorX: rect.left + rect.width / 2,
		left: rect.left,
		top: rect.top,
		bottom: rect.bottom,
	};
	window.getSelection()?.removeAllRanges();
	openSelectionComment();
}

function activateReviewElement(element) {
	const comment = reviewState.comments.find(
		(item) => item.id === element.dataset.reviewCommentId,
	);
	if (comment) openStoredReviewComment(comment, element.getBoundingClientRect());
	else openReviewElement(element);
}

function enhanceReviewElements() {
	if (!reviewState.enabled) return;
	document
		.querySelectorAll(
			"#page-content table, #page-content img, #page-content .mermaid, #page-content figure[data-rehype-pretty-code-figure]",
		)
		.forEach((element) => {
			if (element.dataset.reviewKind) return;
			const kind = reviewElementKind(element);
			element.dataset.reviewKind = kind;
			element.classList.add("review-element");
			element.tabIndex = 0;
			element.setAttribute("aria-label", `Comment on ${kind}`);
			element.addEventListener("click", (event) => {
				if (!reviewState.enabled || event.target.closest("button, a")) return;
				if (!window.getSelection()?.isCollapsed) return;
				event.preventDefault();
				event.stopPropagation();
				activateReviewElement(element);
			});
			element.addEventListener("keydown", (event) => {
				if (!reviewState.enabled || event.target !== element || !["Enter", " "].includes(event.key)) return;
				event.preventDefault();
				activateReviewElement(element);
			});
		});
}

function initTextReview() {
	if (!reviewAvailable) return;
	const toolbar = document.getElementById("selection-toolbar");
	toolbar.addEventListener("mousedown", (event) => event.preventDefault());
	toolbar.addEventListener("click", openSelectionComment);
	document.addEventListener("mouseup", captureSelection);
	document.addEventListener("keyup", captureSelection);
	document.addEventListener("scroll", hideSelectionToolbar, true);
	document.addEventListener("mousedown", (event) => {
		if (!event.target.closest("#selection-toolbar, #comment-dialog")) {
			hideSelectionToolbar();
		}
	});
}

function updateCommentScreenshot() {
	const preview = document.getElementById("comment-shot");
	preview.hidden = !reviewState.screenshot;
	if (reviewState.screenshot) {
		document.getElementById("comment-shot-img").src =
			`/review-assets/${reviewState.screenshot}`;
	}
}

async function uploadPastedScreenshot(file) {
	reviewState.uploading = true;
	document.getElementById("comment-save").disabled = true;
	try {
		const response = await fetch("/api/review/screenshots", {
			method: "POST",
			headers: { "Content-Type": "image/png" },
			body: file,
		});
		if (!response.ok) throw new Error("Screenshot upload failed");
		reviewState.screenshot = (await response.json()).screenshot;
		updateCommentScreenshot();
	} finally {
		reviewState.uploading = false;
		document.getElementById("comment-save").disabled = false;
	}
}

async function copyReview() {
	const response = await fetch("/api/review/markdown");
	if (!response.ok) return;
	try {
		await navigator.clipboard.writeText(await response.text());
		document.getElementById("review-export").textContent = "Copied";
		setTimeout(() => updateReviewCount(), 1500);
	} catch {
		document.getElementById("review-export").textContent =
			"Failed";
	}
}

function updateReviewCount(count) {
	if (count !== undefined) {
		reviewState.count = count;
	}
	const overview = document.getElementById("review-overview");
	if (overview) {
		if (location.pathname === "/__review") overview.textContent = "Back";
		else overview.textContent = reviewState.count ? `Open (${reviewState.count})` : "Open";
	}
	const button = document.getElementById("review-export");
	if (button) button.textContent = "Copy";
}

function commentAnchorText(comment) {
	return comment.lineEnd > comment.line
		? `${comment.filePath}:${comment.line}-${comment.lineEnd}`
		: `${comment.filePath}:${comment.line}`;
}

async function openReviewComment(comment) {
	await navigate(comment.routePath);
	const annotation = [...document.querySelectorAll(".review-annotation")].find(
		(mark) => mark.dataset.commentId === comment.id,
	);
	const commentedElement = [...document.querySelectorAll("[data-review-comment-id]")].find(
		(element) => element.dataset.reviewCommentId === comment.id,
	);
	const block = annotation || commentedElement || [...document.querySelectorAll("#page-content [data-md-line]")]
		.filter((candidate) => Number(candidate.dataset.mdLine || "0") <= comment.line)
		.pop();
	if (!block) return;
	block.scrollIntoView({ block: "center", behavior: "smooth" });
	block.classList.add("review-target-flash");
	setTimeout(() => block.classList.remove("review-target-flash"), 1400);
}

async function renderReviewOverview() {
	const [store, site] = await Promise.all([
		fetch("/api/review").then((response) => response.json()),
		state.site ? Promise.resolve(state.site) : fetch("/api/site").then((response) => response.json()),
	]);
	state.site = site;
	state.page = null;
	reviewState.comments = store.comments;
	updateReviewCount(store.comments.length);
	document.title = "Review · Docs";
	document.getElementById("breadcrumbs").textContent = "Review";
	const sidebar = document.getElementById("sidebar-tree");
	sidebar.innerHTML = "";
	sidebar.appendChild(createTree(site.tree, ""));
	renderToc([]);
	document.getElementById("page-nav").innerHTML = "";
	document.getElementById("review-bars").replaceChildren();
	hideStickyHead();
	hideSelectionToolbar();
	document.getElementById("comment-dialog")?.close();

	const content = document.getElementById("page-content");
	content.innerHTML = "";
	const heading = document.createElement("h1");
	heading.textContent = "Review overview";
	const summary = document.createElement("p");
	summary.className = "review-overview-summary";
	summary.textContent = store.comments.length
		? `${store.comments.length} comment${store.comments.length === 1 ? "" : "s"} across the documentation.`
		: "No comments yet. Select text or click a table, image, code block or diagram.";
	content.append(heading, summary);

	const list = document.createElement("div");
	list.className = "review-overview-list";
	for (const comment of [...store.comments].sort((a, b) => a.number - b.number)) {
		const item = document.createElement("article");
		item.className = "review-overview-item";
		const header = document.createElement("div");
		header.className = "review-overview-header";
		const source = document.createElement("button");
		source.type = "button";
		source.className = "review-overview-source";
		source.textContent = `${comment.number}. ${commentAnchorText(comment)}`;
		source.addEventListener("click", () => openReviewComment(comment).catch(console.error));
		const remove = document.createElement("button");
		remove.type = "button";
		remove.className = "review-overview-delete";
		remove.textContent = "Delete";
		remove.addEventListener("click", async () => {
			await fetch(`/api/review/${comment.id}`, { method: "DELETE" });
			await renderReviewOverview();
		});
		header.append(source, remove);
		item.appendChild(header);
		if (comment.kind && comment.kind !== "text") {
			const kind = document.createElement("span");
			kind.className = "review-overview-kind";
			kind.textContent = comment.kind;
			item.appendChild(kind);
		}
		const quote = document.createElement("blockquote");
		quote.className = "review-overview-quote";
		quote.textContent = comment.quote;
		const text = document.createElement("p");
		text.className = "review-overview-text";
		text.textContent = comment.text;
		item.append(quote, text);
		if (comment.screenshot) {
			const image = document.createElement("img");
			image.className = "review-overview-shot";
			image.src = `/review-assets/${comment.screenshot}`;
			image.alt = "Screenshot attached to this comment";
			item.appendChild(image);
		}
		list.appendChild(item);
	}
	content.appendChild(list);
	window.scrollTo(0, 0);
}

async function saveComment() {
	if (reviewState.viewingId) {
		reviewState.viewingId = null;
		document.getElementById("comment-dialog").close();
		return;
	}
	if (reviewState.saving || reviewState.uploading || !reviewState.selection) return;
	const text = document.getElementById("comment-text")?.value?.trim();
	if (!text) return;
	reviewState.saving = true;
	document.getElementById("comment-save").disabled = true;
	try {
		const response = await fetch("/api/review", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				routePath: currentRoute(),
				...reviewState.selection,
				text,
				screenshot: reviewState.screenshot || undefined,
			}),
		});
		if (!response.ok) throw new Error("Saving the comment failed");
		const store = await response.json();
		reviewState.comments = store.comments;
		updateReviewCount(store.comments.length);
		annotateCurrentPage();
		document.getElementById("comment-dialog").close();
		window.getSelection()?.removeAllRanges();
	} catch (error) {
		console.error(error);
		document.getElementById("comment-error").hidden = false;
	} finally {
		reviewState.saving = false;
		document.getElementById("comment-save").disabled = false;
	}
}

function applyReviewMode() {
	const on = reviewState.enabled;
	document.body.classList.toggle("review-on", on);
	document.getElementById("review-badge").hidden = !on;
	document.getElementById("review-actions").hidden = !on;
	const toggle = document.getElementById("review-toggle");
	toggle.setAttribute("aria-pressed", String(on));
	toggle.textContent = on ? "On" : "Off";
	if (on) {
		enhanceReviewElements();
		annotateCurrentPage();
		return;
	}
	clearReviewAnnotations();
	drawReviewBars();
	hideSelectionToolbar();
	document.getElementById("comment-dialog")?.close();
}

function initReview() {
	if (!reviewAvailable) {
		for (const id of ["selection-toolbar", "comment-dialog", "review-setting", "review-badge"]) {
			document.getElementById(id)?.remove();
		}
		return;
	}
	document.getElementById("review-toggle").addEventListener("click", () => {
		reviewState.enabled = !reviewState.enabled;
		localStorage.setItem(REVIEW_MODE_KEY, reviewState.enabled ? "on" : "off");
		applyReviewMode();
	});
	applyReviewMode();
	document.querySelector(".comment-form")?.addEventListener("submit", (event) => {
		event.preventDefault();
		saveComment().catch(console.error);
	});
	document.getElementById("comment-cancel")?.addEventListener("click", () =>
		document.getElementById("comment-dialog")?.close(),
	);
	document.getElementById("comment-text")?.addEventListener("keydown", (event) => {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			saveComment().catch(console.error);
		}
	});
	document.getElementById("comment-text")?.addEventListener("paste", (event) => {
		if (reviewState.viewingId) return;
		const file = [...(event.clipboardData?.items || [])]
			.find((item) => item.type === "image/png")
			?.getAsFile();
		if (!file) return;
		event.preventDefault();
		uploadPastedScreenshot(file).catch(console.error);
	});
	document.getElementById("comment-shot-remove")?.addEventListener("click", () => {
		reviewState.screenshot = null;
		updateCommentScreenshot();
	});
	document.getElementById("review-export")?.addEventListener("click", () =>
		copyReview().catch(console.error),
	);
	document.getElementById("review-overview")?.addEventListener("click", () => {
		const target = location.pathname === "/__review" ? reviewState.lastRoute || state.site?.startPage || "" : "__review";
		navigate(target).catch(console.error);
	});
	fetch("/api/review")
		.then((response) => response.json())
		.then((store) => {
			reviewState.comments = store.comments;
			updateReviewCount(store.comments.length);
			annotateCurrentPage();
		})
		.catch(console.error);
	initTextReview();
}

function setNavigationOpen(open) {
	document.querySelector(".app-layout")?.classList.toggle("nav-open", open);
	const toggle = document.getElementById("nav-toggle");
	if (toggle) {
		toggle.setAttribute("aria-expanded", String(open));
		toggle.textContent = open ? "Close" : "Menu";
	}
}

// Desktop: the nav is a sidebar that folds into a narrow rail, and the rail keeps
// the collapse and settings buttons. The CSS only applies this from the lg
// breakpoint, so a phone ignores the class and keeps its overlay.
function setNavCollapsed(collapsed) {
	document.documentElement.classList.toggle("nav-collapsed", collapsed);
	localStorage.setItem(NAV_STORAGE_KEY, collapsed ? "collapsed" : "open");
	const button = document.getElementById("nav-collapse");
	if (!button) return;
	const label = collapsed ? "Expand navigation" : "Collapse navigation";
	button.setAttribute("aria-expanded", String(!collapsed));
	button.setAttribute("aria-label", label);
	button.title = label;
}

function initNavigation() {
	if (localStorage.getItem(NAV_STORAGE_KEY) === "collapsed") setNavCollapsed(true);
	document.getElementById("nav-collapse")?.addEventListener("click", () => {
		setNavCollapsed(!document.documentElement.classList.contains("nav-collapsed"));
	});
	document.getElementById("nav-toggle")?.addEventListener("click", () => {
		setNavigationOpen(!document.querySelector(".app-layout")?.classList.contains("nav-open"));
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") setNavigationOpen(false);
	});
}

async function navigate(routePath, push = true) {
	setNavigationOpen(false);
	document.getElementById("comment-dialog")?.close();
	hideSelectionToolbar();
	// A reload check that was running for the previous page must not report on
	// this one.
	reloadCheckToken += 1;
	const [rawRoutePath, hash = ""] = routePath.split("#");
	const cleanRoutePath = rawRoutePath.replace(/^\/+/, "").replace(/\/+$/, "");
	if (cleanRoutePath === "__review") {
		if (push) history.pushState({}, "", "/__review");
		await renderReviewOverview();
		updateReviewCount();
		return;
	}
	const response = staticData
		? null
		: await fetch("/api/page/" + cleanRoutePath);
	if (response && !response.ok) throw new Error("Failed to load page");
	const data = response ? await response.json() : getStaticPage(cleanRoutePath);
	const resolvedRoutePath = data.resolvedRoutePath || cleanRoutePath;
	const previousRoute = state.page?.routePath;
	state.site = data.site;
	state.page = data.page;
	// Baseline for the "did this page really change?" check behind the manual
	// reload banner. Kept separately: state.page is later replaced by the
	// link-annotated render, which would never match a fresh one.
	renderedPageHtml = data.page.html;
	// A reload notice belongs to the page it was raised for. Opening another
	// page is itself the update, so the notice goes away with it.
	const staleBanner = document.getElementById("reload-banner");
	if (staleBanner && previousRoute !== resolvedRoutePath) staleBanner.hidden = true;
	document.title = `${data.page.title} · Docs`;
	reviewState.lastRoute = resolvedRoutePath;
	setTrustedHtml(document.getElementById("page-content"), data.page.html);

	const sidebar = document.getElementById("sidebar-tree");
	sidebar.innerHTML = "";
	sidebar.appendChild(createTree(data.site.tree, data.page.routePath));

	renderBreadcrumbs(data.page.routePath);
	renderPageNav(data.page.routePath);
	renderToc(data.page.tableOfContents || []);
	enhanceContent();
	syncCodeTheme(localStorage.getItem(THEME_STORAGE_KEY) || "system");

	const targetUrl = routeHref(resolvedRoutePath, hash);
	if (push) history.pushState({}, "", targetUrl);
	updateReviewCount();
	if (staticData) prepareStaticContent();
	await renderMermaid();
	if (!scrollToHash(hash ? `#${hash}` : "")) window.scrollTo(0, 0);
	// An explicit in-page anchor wins over jumping to the first search match.
	highlightSearchMatches(!hash);

	setPageProcessingToast(true);
	if (staticData) {
		setPageProcessingToast(false);
		return;
	}

	fetch("/api/page-processed/" + cleanRoutePath)
		.then((processedResponse) =>
			processedResponse.ok ? processedResponse.json() : null,
		)
		.then(async (processedData) => {
			if (
				!processedData ||
				processedData.resolvedRoutePath !== resolvedRoutePath
			)
				return;
			if (state.page?.routePath !== resolvedRoutePath) return;
			const previousHtml = state.page.html;
			state.page = processedData.page;
			// Link validation must not wipe a text selection when nothing changed.
			if (processedData.page.html === previousHtml) return;
			setTrustedHtml(
				document.getElementById("page-content"),
				processedData.page.html,
			);
			renderToc(processedData.page.tableOfContents || []);
			enhanceContent();
			syncCodeTheme(localStorage.getItem(THEME_STORAGE_KEY) || "system");
			await renderMermaid();
			if (!scrollToHash(hash ? `#${hash}` : "")) highlightSearchMatches();
			else highlightSearchMatches();
		})
		.catch(console.error)
		.finally(() => {
			if (state.page?.routePath === resolvedRoutePath)
				setPageProcessingToast(false);
		});
}

window.addEventListener("popstate", () => {
	if (staticData) {
		const route = staticRouteFromLocation();
		if (route) navigate(route, false).catch(console.error);
		return;
	}
	const route = routeFromLocation();
	navigate(route || state.site?.startPage || "", false).catch(console.error);
});

// Static content links are plain "#/route" anchors, because a path link would
// leave the single file. Clicking one is a hash change, not a popstate.
window.addEventListener("hashchange", () => {
	if (!staticData) return;
	const route = staticRouteFromLocation();
	if (route) {
		navigate(route, false).catch(console.error);
		return;
	}
	if (location.hash) scrollToHash(location.hash);
});

function initSettings() {
	const menu = document.getElementById("settings-menu");
	const trigger = document.getElementById("settings-trigger");
	if (!menu || !trigger) return;

	const setOpen = (open) => {
		menu.hidden = !open;
		trigger.setAttribute("aria-expanded", String(open));
	};
	trigger.addEventListener("click", () => setOpen(menu.hidden));
	document.addEventListener("click", (event) => {
		if (menu.hidden) return;
		if (event.target.closest("#settings-menu, #settings-trigger")) return;
		setOpen(false);
	});
	window.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && !menu.hidden) {
			// preventDefault marks the key as handled, so the global Escape does
			// not also drop the page highlights in the same press.
			event.preventDefault();
			setOpen(false);
			return;
		}
		if (event.key === "," && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			setOpen(menu.hidden);
		}
	});
}

// The shortcut list is one more dialog: `?` opens it, Escape closes it, and a
// click on the backdrop does the same.
function initKeymap() {
	const dialog = document.getElementById("keymap-dialog");
	if (!dialog) return;

	document
		.getElementById("keymap-close")
		?.addEventListener("click", () => dialog.close());
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
	});

	window.addEventListener("keydown", (event) => {
		if (isEditableTarget(event.target)) return;
		if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
		// Any open overlay owns the keyboard first: the search overlay and the
		// settings menu handle Escape and mark it handled, a native <dialog>
		// closes itself.
		if (state.searchOpen || document.querySelector("dialog[open]")) return;

		if (event.key === "?") {
			event.preventDefault();
			dialog.showModal();
			return;
		}

		if (event.key === "Escape") {
			// Keep the matches while there are none to drop.
			if (!state.activeSearchQuery) return;
			event.preventDefault();
			clearSearchHighlights();
		}
	});
}

initTheme();
initWidth();
initNavigation();
initSettings();
initSearch();
initKeymap();
initReview();
initReload();
initLinkPreview();
initStickyTableHeads();
// Images, diagrams and window resizes move blocks after the bars were drawn.
new ResizeObserver(() => {
	if (reviewState.enabled && state.page) drawReviewBars();
}).observe(document.querySelector(".app-main-inner"));

function getReloadMode() {
	const saved = localStorage.getItem(RELOAD_MODE_STORAGE_KEY);
	return RELOAD_MODES.includes(saved) ? saved : "auto";
}

// A file change swaps the page in place: no page load, so scroll and state stay.
async function refreshInPlace() {
	const route = `${location.pathname}${location.search}`;
	const top = window.scrollY;
	try {
		await navigate(route, false);
	} catch {
		// The open page may be gone; the start page always exists.
		await navigate(state.site?.startPage || "README", false).catch(console.error);
		return;
	}
	// A live update must not move the reader, even when the page grew.
	window.scrollTo(0, top);
	refreshSearchIndex();
}

// The index changes with every page, so it is refreshed even when the open page
// itself did not change.
function refreshSearchIndex() {
	fetch("/api/search-index")
		.then((response) => response.json())
		.then((docs) => {
			state.searchDocs = docs;
		})
		.catch(console.error);
}

// The banner claims "this page is out of date", so that has to be true. A save
// elsewhere — another page, a stylesheet, an image — would otherwise raise a
// notice whose click changes nothing on screen.
async function pageOnScreenChanged() {
	const routePath = state.page?.routePath;
	if (!routePath) return false;
	const response = await fetch("/api/page/" + routePath);
	// The open page is gone; only a reload can show that.
	if (response.status === 404) return true;
	if (!response.ok) return false;
	const data = await response.json();
	return Boolean(data?.page) && data.page.html !== renderedPageHtml;
}

function initReload() {
	// Static exports and runs without --watcher have nothing to listen to.
	if (staticData || !document.body.dataset.watcher) {
		document.getElementById("reload-setting")?.remove();
		return;
	}
	const select = document.getElementById("reload-mode-select");
	const banner = document.getElementById("reload-banner");
	// Every reload event bumps the counter. A click remembers the version it
	// handled, so a change that lands mid-refresh keeps its own banner.
	let pendingReloads = 0;
	if (select) {
		select.value = getReloadMode();
		select.addEventListener("change", () => {
			localStorage.setItem(RELOAD_MODE_STORAGE_KEY, select.value);
			// Only manual mode uses the banner; the others apply changes on their
			// own, so a banner left over from manual is stale.
			if (banner && select.value !== "manual") banner.hidden = true;
		});
	}
	banner?.addEventListener("click", () => {
		const handled = pendingReloads;
		banner.hidden = true;
		refreshInPlace()
			.catch(console.error)
			.finally(() => {
				// A newer change arrived while this refresh ran: keep it visible.
				if (banner && pendingReloads === handled) banner.hidden = true;
			});
	});

	if (typeof EventSource === "undefined") return;
	try {
		const source = new EventSource("/api/reload");
		source.addEventListener("reload", () => {
			const mode = getReloadMode();
			if (mode === "off") return;
			if (mode === "manual") {
				// Only the open page decides whether the banner is worth showing.
				const check = ++reloadCheckToken;
				pageOnScreenChanged()
					.then((changed) => {
						// The reader switched pages meanwhile; that page knows better.
						if (check !== reloadCheckToken) return;
						if (!changed) {
							refreshSearchIndex();
							return;
						}
						pendingReloads += 1;
						if (banner) banner.hidden = false;
					})
					.catch(console.error);
				return;
			}
			// Auto mode applies the change whether or not it touches this page, so
			// a stale index or a stale sidebar comes along too.
			refreshInPlace().catch(console.error);
		});
		source.onerror = () => {
			// EventSource auto-reconnects on transient errors; no action needed.
		};
	} catch (error) {
		console.error("Auto-reload unavailable:", error);
	}
}

document.getElementById("brand-home")?.addEventListener("click", () => {
	const target = state.site?.startPage || staticData?.startPage || "README";
	navigate(target).catch(console.error);
});

(() => {
	const route = staticData
		? staticRouteFromLocation() || staticData.startPage
		: routeFromLocation();
	navigate(route || state.site?.startPage || "README", false)
		.catch((error) => {
			document.getElementById("page-content").textContent = error.message;
		});
})();

