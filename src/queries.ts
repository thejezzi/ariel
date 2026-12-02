import fs from "node:fs/promises";
import path from "node:path";

// Named, read-only queries against other services, run server-side so the browser
// needs no CORS. Config: <docsDir>/ariel.queries.json (see README). Pages only pass a
// query name plus parameters, never a URL, so this is not an open proxy.
export const QUERIES_FILE = "ariel.queries.json";

interface Service {
	url: string;
	auth?: { env: string; header?: string; prefix?: string };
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

// Opens a visible browser at the service, lets the user log in and keeps the cookies.
export async function loginService(docsDir: string, name: string) {
	const { services = {} } = await loadConfig(docsDir);
	const service = Object.hasOwn(services, name) ? services[name] : undefined;
	if (!service?.session) throw new QueryError(400, `${name} nutzt keinen Login`);
	let chromium;
	try { ({ chromium } = await import("playwright")); }
	catch { throw new QueryError(501, "playwright ist nicht installiert (npm i playwright)"); }
	const host = new URL(service.url).host;
	// Prefer the installed Chrome so no browser download is needed. Fall back to Playwright's own.
	const browser = await chromium.launch({ headless: false, channel: "chrome" })
		.catch(() => chromium.launch({ headless: false }))
		.catch((error: Error) => { throw new QueryError(501, `Kein Browser startbar (Chrome installieren oder 'npx playwright install'): ${error.message.split("\n")[0]}`); });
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
