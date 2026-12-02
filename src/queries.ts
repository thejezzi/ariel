import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import open from "open";

const run = promisify(execFile);

// Named, read-only queries against other services, run server-side so the browser
// needs no CORS. Config: <docsDir>/ariel.queries.json (see README). Pages only pass a
// query name plus parameters, never a URL, so this is not an open proxy.
export const QUERIES_FILE = "ariel.queries.json";

// Login window: the user's own default browser when its engine is scriptable.
interface BrowserSpec {
	engine: "chromium" | "firefox";
	channel?: "chrome" | "msedge" | "brave";
}

interface Service {
	url: string;
	auth?: { env: string; header?: string; prefix?: string };
	// Overrides the detected default browser, e.g. "chrome", "msedge", "brave", "firefox".
	browser?: string;
	// Behind a login redirect : cookies come from loginService() and live in memory only.
	session?: boolean;
	// Login counts as done once the browser is back on the service host. Paths with this prefix
	// still belong to the login flow (e.g. "/outpost.goauthentik.io" for Authentik's proxy outpost).
	loginPathPrefix?: string;
	headers?: Record<string, string>; // fixed extra headers, e.g. kbn-xsrf for Kibana
}
interface Query {
	service: string;
	method?: "GET" | "POST";
	path: string;
	body?: Json;
	params?: Record<string, string>; // name -> regex the whole value must match
}
interface Config { services: Record<string, Service>; queries: Record<string, Query> }

export class QueryError extends Error {
	constructor(public status: number, message: string, public code?: string) { super(message); }
}

const sessions = new Map<string, string>(); // service name -> Cookie header value

async function loadConfig(docsDir: string): Promise<Config> {
	try {
		return JSON.parse(await fs.readFile(path.join(docsDir, QUERIES_FILE), "utf8"));
	} catch {
		throw new QueryError(404, `${QUERIES_FILE} fehlt oder ist ungültig`);
	}
}

// macOS bundle ids and Linux .desktop names both contain the vendor name, so one
// matcher covers both. Safari and Chromium forks without a Playwright channel have
// no scriptable equivalent and fall through to the next candidate.
export function browserSpecForId(id: string): BrowserSpec | null {
	const key = id.toLowerCase();
	if (/safari|webkit|vivaldi|opera|arc|orion/.test(key)) return null;
	if (/firefox|zen|librewolf|waterfox|floorp/.test(key)) return { engine: "firefox" };
	if (/msedge|\bedg/.test(key)) return { engine: "chromium", channel: "msedge" };
	if (/brave/.test(key)) return { engine: "chromium", channel: "brave" };
	if (/chrom/.test(key)) return { engine: "chromium", channel: "chrome" };
	return null;
}

// The browser the person running ariel has configured. Best effort: an unreadable
// setting only costs the preference, not the login.
async function defaultBrowser(): Promise<{ id: string; spec: BrowserSpec } | null> {
	try {
		if (process.platform === "darwin") {
			const plist = path.join(
				os.homedir(),
				"Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist",
			);
			const { stdout } = await run("plutil", ["-convert", "json", "-o", "-", plist]);
			const handlers = JSON.parse(stdout).LSHandlers ?? [];
			const entry = handlers.find(
				(h: { LSHandlerURLScheme?: string; LSHandlerRoleAll?: string }) =>
					h.LSHandlerURLScheme === "http" && h.LSHandlerRoleAll,
			);
			const spec = entry ? browserSpecForId(entry.LSHandlerRoleAll) : null;
			return spec ? { id: entry.LSHandlerRoleAll, spec } : null;
		}
		if (process.platform === "linux") {
			const { stdout } = await run("xdg-settings", ["get", "default-web-browser"]);
			const spec = browserSpecForId(stdout);
			return spec ? { id: stdout.trim(), spec } : null;
		}
	} catch {
		// no default browser readable
	}
	return null;
}

async function launchLoginBrowser(
	playwright: typeof import("playwright"),
	name: string,
	override?: string,
) {
	const preferred = (await defaultBrowser())?.spec ?? null;
	const candidates: Array<BrowserSpec | null> = [
		override ? browserSpecForId(override) : null,
		preferred,
		{ engine: "chromium", channel: "chrome" },
		{ engine: "chromium" },
	];
	const tried = new Set<string>();
	let lastError = "";
	for (const spec of candidates) {
		const key = `${spec?.engine}:${spec?.channel ?? ""}`;
		if (!spec || tried.has(key)) continue;
		tried.add(key);
		try {
			const engine = spec.engine === "firefox" ? playwright.firefox : playwright.chromium;
			return await engine.launch({ headless: false, ...(spec.channel ? { channel: spec.channel } : {}) });
		} catch (error) {
			lastError = error instanceof Error ? error.message.split("\n")[0] : String(error);
			// Otherwise a missing Playwright build silently switches to a different browser.
			if (spec === preferred)
				console.error(`ariel: Standardbrowser nicht startbar, weiche aus — ${lastError}`);
		}
	}
	throw new QueryError(
		501,
		`Kein Browser startbar (${name}): ${lastError}. 'npx playwright install' oder "browser" in der Konfiguration setzen.`,
	);
}

// Firefox-family browsers keep cookies unencrypted, so their real default browser can
// do the login without installing anything. Keyed by the platform browser id.
const FIREFOX_PROFILE_DIRS: Array<{ match: RegExp; dirs: string[] }> = [
	{ match: /zen/i, dirs: ["zen", ".zen"] },
	{ match: /librewolf/i, dirs: ["librewolf", ".librewolf"] },
	{ match: /waterfox/i, dirs: ["Waterfox", ".waterfox"] },
	{ match: /firefox/i, dirs: ["Firefox", ".mozilla/firefox"] },
];

function firefoxProfileRoots(id: string): string[] {
	const entry = FIREFOX_PROFILE_DIRS.find((candidate) => candidate.match.test(id));
	if (!entry) return [];
	const base =
		process.platform === "darwin"
			? path.join(os.homedir(), "Library/Application Support")
			: os.homedir();
	return entry.dirs.map((dir) => path.join(base, dir));
}

// The service host plus its parent domains: an SSO session usually sits on .example.com.
export function cookieHosts(host: string): string[] {
	const hosts = [host];
	for (let rest = host; rest.includes("."); ) {
		rest = rest.slice(rest.indexOf(".") + 1);
		if (!rest.includes(".")) break;
		hosts.push(`.${rest}`);
	}
	return hosts;
}

async function globFiles(root: string, pattern: string): Promise<string[]> {
	const found: string[] = [];
	try {
		for await (const file of fs.glob(pattern, { cwd: root })) found.push(path.join(root, file));
	} catch {
		// no such profile layout
	}
	return found;
}

export async function cookiesInFile(file: string, hosts: string[]): Promise<string | null> {
	// The browser holds a lock while it runs, so read a copy.
	const copy = path.join(os.tmpdir(), `ariel-cookies-${process.pid}-${Date.now()}.sqlite`);
	try {
		await fs.copyFile(file, copy);
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(copy, { readOnly: true });
		try {
			const statement = db.prepare(
				"SELECT name, value FROM moz_cookies WHERE host = ? AND expiry > ? ORDER BY lastAccessed DESC",
			);
			const now = Math.floor(Date.now() / 1000);
			// Cookies of the exact host win over the parent domain, so the SSO session
			// is added without letting a broader cookie overwrite a narrower one.
			const merged = new Map<string, string>();
			for (const candidate of hosts) {
				const rows = statement.all(candidate, now) as Array<{ name: string; value: string }>;
				for (const row of rows)
					if (!merged.has(row.name)) merged.set(row.name, row.value);
			}
			if (merged.size)
				return [...merged].map(([cookieName, value]) => `${cookieName}=${value}`).join("; ");
		} finally {
			db.close();
		}
	} catch {
		// unreadable profile
	} finally {
		await fs.rm(copy, { force: true });
	}
	return null;
}

async function readFirefoxCookies(host: string): Promise<string | null> {
	const detected = await defaultBrowser();
	if (!detected) return null;
	const hosts = cookieHosts(host);
	for (const root of firefoxProfileRoots(detected.id)) {
		const files = [
			...(await globFiles(root, "Profiles/*/cookies.sqlite")),
			...(await globFiles(root, "*/cookies.sqlite")),
		];
		for (const file of files) {
			const cookie = await cookiesInFile(file, hosts);
			if (cookie) return cookie;
		}
	}
	return null;
}

// Opens the user's own browser and waits until its profile holds cookies for the host.
async function loginInDefaultBrowser(service: Service, name: string, host: string) {
	await open(service.url);
	const deadline = Date.now() + 180_000;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 1000));
		const cookie = await readFirefoxCookies(host);
		if (!cookie) continue;
		sessions.set(name, cookie);
		return;
	}
	throw new QueryError(504, "Login nicht abgeschlossen: keine Cookies im Browser-Profil gefunden", "login-timeout");
}

// Opens a visible browser at the service, lets the user log in and keeps the cookies.
export async function loginService(docsDir: string, name: string) {
	const { services = {} } = await loadConfig(docsDir);
	const service = Object.hasOwn(services, name) ? services[name] : undefined;
	if (!service?.session) throw new QueryError(400, `${name} nutzt keinen Login`);
	const host = new URL(service.url).host;
	const detected = await defaultBrowser();
	if (!service.browser && detected?.spec.engine === "firefox")
		return loginInDefaultBrowser(service, name, host);
	let playwright: typeof import("playwright");
	try { playwright = await import("playwright"); }
	catch { throw new QueryError(501, "playwright ist nicht installiert (npm i playwright)"); }
	const browser = await launchLoginBrowser(playwright, name, service.browser);
	try {
		const page = await (await browser.newContext()).newPage();
		await page.goto(service.url);
		const flow = service.loginPathPrefix;
		await page.waitForURL((u) => u.host === host && !(flow && u.pathname.startsWith(flow)), { timeout: 180_000 });
		await page.waitForLoadState("load");
		const cookies = await page.context().cookies(service.url);
		if (!cookies.length) throw new QueryError(502, "Kein Cookie erhalten");
		sessions.set(name, cookies.map((c) => `${c.name}=${c.value}`).join("; "));
	} catch (error) {
		if (error instanceof QueryError) throw error;
		throw new QueryError(504, `Login nicht abgeschlossen: ${error instanceof Error ? error.message : error}`);
	} finally {
		await browser.close();
	}
}

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const subst = (value: Json, params: Record<string, string>, encode: boolean): Json => {
	if (typeof value === "string")
		return value.replace(/\$\{(\w+)\}/g, (_m, k) => encode ? encodeURIComponent(params[k] ?? "") : (params[k] ?? ""));
	if (Array.isArray(value)) return value.map((v) => subst(v, params, encode));
	if (value && typeof value === "object")
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, subst(v, params, encode)] as const));
	return value;
};

export async function runQuery(docsDir: string, name: string, input: Record<string, unknown>) {
	const config = await loadConfig(docsDir);
	const query = Object.hasOwn(config.queries ?? {}, name) ? config.queries[name] : undefined;
	if (!query) throw new QueryError(404, `Unbekannte Abfrage: ${name}`);
	const service = config.services?.[query.service];
	if (!service) throw new QueryError(500, `Unbekannter Service: ${query.service}`);

	const params: Record<string, string> = {};
	for (const [key, pattern] of Object.entries(query.params ?? {})) {
		const value = input[key];
		if (typeof value !== "string" || !new RegExp(`^(?:${pattern})$`).test(value))
			throw new QueryError(400, `Parameter ${key} fehlt oder passt nicht zu ${pattern}`);
		params[key] = value;
	}

	const headers: Record<string, string> = { Accept: "application/json", ...service.headers };
	if (service.session) {
		const cookie = sessions.get(query.service);
		if (!cookie) throw new QueryError(401, `Login für ${query.service} nötig`, "login-required");
		headers.Cookie = cookie;
	}
	if (service.auth) {
		const secret = process.env[service.auth.env];
		if (!secret) throw new QueryError(503, `Umgebungsvariable ${service.auth.env} ist nicht gesetzt`);
		headers[service.auth.header ?? "Authorization"] = (service.auth.prefix ?? "Bearer ") + secret;
	}
	const method = query.method ?? "GET";
	if (method === "POST") headers["Content-Type"] = "application/json";

	const url = service.url.replace(/\/$/, "") + subst(query.path, params, true);
	let upstream: Response;
	try {
		upstream = await fetch(url, {
			method,
			headers,
			body: method === "POST" && query.body !== undefined ? JSON.stringify(subst(query.body, params, false)) : undefined,
			signal: AbortSignal.timeout(10_000),
			redirect: "manual", // a redirect means the session is gone (login redirect)
		});
	} catch (error) {
		throw new QueryError(502, `${query.service} nicht erreichbar: ${error instanceof Error ? error.message : error}`);
	}
	if (upstream.status >= 300 && upstream.status < 400) {
		sessions.delete(query.service);
		throw new QueryError(401, `Login für ${query.service} abgelaufen`, "login-required");
	}
	const text = await upstream.text();
	if (!upstream.ok) throw new QueryError(502, `${query.service} antwortet ${upstream.status}: ${text.slice(0, 200)}`);
	try { return JSON.parse(text); } catch { return { text }; }
}
