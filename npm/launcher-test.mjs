import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { assetName, resolveBinary, runCLI } from "./docs-renderer.mjs";

const binary = Buffer.from("test-go-binary");
const checksum = createHash("sha256").update(binary).digest("hex");

function releaseFetch(calls) {
  return async (url) => {
    calls.push(url);
    if (url.endsWith(".sha256")) {
      return new Response(`${checksum}  ariel-go-linux-x64\n`);
    }
    return new Response(binary);
  };
}

test("downloads, verifies and caches a platform binary", async () => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "ariel-launcher-"));
  const calls = [];
  const options = {
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cacheDir,
    releaseBaseURL: "https://example.test/v1.0.0",
    fetchImpl: releaseFetch(calls),
  };
  const first = await resolveBinary(options);
  const second = await resolveBinary(options);
  assert.equal(first, second);
  assert.equal(calls.length, 2);
  assert.equal(await readFile(first, "utf8"), "test-go-binary");
  assert.match(calls[0], /ariel-go-linux-x64(?:\.sha256)?$/);
});

test("rejects a checksum mismatch", async () => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "ariel-launcher-"));
  await assert.rejects(
    resolveBinary({
      version: "1.0.0",
      platform: "linux",
      arch: "x64",
      cacheDir,
      releaseBaseURL: "https://example.test",
      fetchImpl: async (url) => new Response(url.endsWith(".sha256") ? "bad hash" : binary),
    }),
    /Checksum mismatch/,
  );
});

test("uses an explicit binary and supplies the packaged bridge", async () => {
  const code = await runCLI(
    ["-e", "if (!process.env.ARIEL_GO_BRIDGE) process.exit(2)"],
    { binary: process.execPath },
  );
  assert.equal(code, 0);
});

test("maps release asset names", () => {
  assert.equal(assetName("darwin", "arm64"), "ariel-go-darwin-arm64");
  assert.equal(assetName("win32", "x64"), "ariel-go-win32-x64.exe");
  assert.throws(() => assetName("freebsd", "x64"), /Unsupported platform/);
});
