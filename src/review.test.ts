import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadReview } from "./review.js";

const root = path.resolve(".tmp-test-review-store");

afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});

describe("loadReview", () => {
	it("starts empty only when the store does not exist", async () => {
		expect(await loadReview(root, root)).toEqual({
			version: 1,
			docsDir: root,
			comments: [],
		});
	});

	it("does not silently discard a corrupt store", async () => {
		await fs.mkdir(root, { recursive: true });
		const file = path.join(root, "review.json");
		await fs.writeFile(file, "{broken");
		await expect(loadReview(root, root)).rejects.toThrow();
		expect(await fs.readFile(file, "utf8")).toBe("{broken");
	});
});
