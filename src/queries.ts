import fs from "node:fs/promises";
import path from "node:path";

// Named, read-only queries against other services, run server-side so the browser
// needs no CORS. Config: <docsDir>/ariel.queries.json (see README). Pages only pass a
// query name plus parameters, never a URL, so this is not an open proxy.
export const QUERIES_FILE = "ariel.queries.json";

interface Service { url: string; auth?: { env: string; header?: string; prefix?: string } }
interface Query {
	service: string;
	method?: "GET" | "POST";
	path: string;
	body?: Json;
	params?: Record<string, string>; // name -> regex the whole value must match
}
interface Config { services: Record<string, Service>; queries: Record<string, Query> }

export class QueryError extends Error {
	constructor(public status: number, message: string) { super(message); }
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
	let config: Config;
	try {
		config = JSON.parse(await fs.readFile(path.join(docsDir, QUERIES_FILE), "utf8"));
	} catch {
		throw new QueryError(404, `${QUERIES_FILE} fehlt oder ist ungültig`);
	}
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

	const headers: Record<string, string> = { Accept: "application/json" };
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
		});
	} catch (error) {
		throw new QueryError(502, `${query.service} nicht erreichbar: ${error instanceof Error ? error.message : error}`);
	}
	const text = await upstream.text();
	if (!upstream.ok) throw new QueryError(502, `${query.service} antwortet ${upstream.status}: ${text.slice(0, 200)}`);
	try { return JSON.parse(text); } catch { return { text }; }
}
