import { describe, expect, it } from "vitest";
import { browserSpecForId } from "./queries.js";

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
