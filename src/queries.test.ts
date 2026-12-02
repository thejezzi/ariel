import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { browserSpecForId, cookieHosts, cookiesInFile } from "./queries.js";

const tmpFiles: string[] = [];

afterEach(async () => {
	for (const file of tmpFiles.splice(0)) await fs.rm(file, { force: true });
});

// Builds the table shape a Firefox-family browser writes.
async function cookieFile(rows: Array<[host: string, name: string, value: string, expiresIn: number]>) {
	const file = path.join(os.tmpdir(), `ariel-test-cookies-${process.pid}-${Math.random()}.sqlite`);
	tmpFiles.push(file);
	const db = new DatabaseSync(file);
	db.exec(
		"CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, expiry INTEGER, lastAccessed INTEGER)",
	);
	const insert = db.prepare("INSERT INTO moz_cookies VALUES (?, ?, ?, ?, ?)");
	const now = Math.floor(Date.now() / 1000);
	for (const [host, name, value, expiresIn] of rows) insert.run(host, name, value, now + expiresIn, now);
	db.close();
	return file;
}

describe("browserSpecForId", () => {
	it("maps the default browser of macOS and Linux to a Playwright engine", () => {
		expect(browserSpecForId("com.google.chrome")).toEqual({ engine: "chromium", channel: "chrome" });
		expect(browserSpecForId("google-chrome.desktop")).toEqual({ engine: "chromium", channel: "chrome" });
		expect(browserSpecForId("com.microsoft.edgemac")).toEqual({ engine: "chromium", channel: "msedge" });
		expect(browserSpecForId("com.brave.browser")).toEqual({ engine: "chromium", channel: "brave" });
		expect(browserSpecForId("app.zen-browser.zen")).toEqual({ engine: "firefox" });
		expect(browserSpecForId("firefox.desktop")).toEqual({ engine: "firefox" });
	});

	it("returns null for browsers without a scriptable equivalent", () => {
		expect(browserSpecForId("com.apple.safari")).toBeNull();
		expect(browserSpecForId("vivaldi-stable.desktop")).toBeNull();
		expect(browserSpecForId("")).toBeNull();
	});
});

describe("cookieHosts", () => {
	it("adds the parent domains an SSO session is usually stored on", () => {
		expect(cookieHosts("kibana.example.com")).toEqual(["kibana.example.com", ".example.com"]);
		expect(cookieHosts("example.com")).toEqual(["example.com"]);
		expect(cookieHosts("localhost")).toEqual(["localhost"]);
	});
});

describe("cookiesInFile", () => {
	it("reads unexpired cookies for the host and its parent domain", async () => {
		const file = await cookieFile([
			["kibana.example.com", "sid", "abc", 3600],
			[".example.com", "sso", "def", 3600],
			["other.test", "nope", "x", 3600],
			["kibana.example.com", "expired", "old", -3600],
		]);

		expect(await cookiesInFile(file, cookieHosts("kibana.example.com"))).toBe("sid=abc; sso=def");
	});

	it("returns null when nothing matches or the file is not a cookie store", async () => {
		const file = await cookieFile([["other.test", "nope", "x", 3600]]);
		expect(await cookiesInFile(file, cookieHosts("kibana.example.com"))).toBeNull();
		expect(await cookiesInFile(path.join(os.tmpdir(), "does-not-exist.sqlite"), ["a"])).toBeNull();
	});
});
