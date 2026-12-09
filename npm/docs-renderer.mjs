#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const packageJSON = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));

// The npm package supplies the Go executable. JavaScript-only features still use
// the packaged bridge, regardless of the directory the command is invoked from.
export async function runCLI(args = process.argv.slice(2), options = {}) {
  const binary = options.binary || (await resolveBinary(options));
  const env = {
    ...process.env,
    ARIEL_GO_BRIDGE:
      process.env.ARIEL_GO_BRIDGE || path.join(packageRoot, "dist", "go-bridge.mjs"),
  };
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: "inherit", env });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        resolve(1);
      } else {
        resolve(code ?? 1);
      }
    });
  });
}

export async function resolveBinary(options = {}) {
  if (options.binary || process.env.ARIEL_GO_BINARY) {
    return options.binary || process.env.ARIEL_GO_BINARY;
  }
  const version = options.version || packageJSON.version;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const asset = assetName(platform, arch);
  const cacheDir = options.cacheDir || defaultCacheDir();
  const cacheFile = path.join(cacheDir, version, asset);
  if (existsSync(cacheFile)) return cacheFile;

  const releaseBase = options.releaseBaseURL || defaultReleaseBase(version);
  const fetchImpl = options.fetchImpl || fetch;
  const [binary, checksumText] = await Promise.all([
    download(`${releaseBase}/${asset}`, fetchImpl),
    download(`${releaseBase}/${asset}.sha256`, fetchImpl),
  ]);
  const expected = checksumText.toString("utf8").trim().split(/\s+/)[0].toLowerCase();
  const actual = createHash("sha256").update(binary).digest("hex");
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${asset}: expected ${expected}, got ${actual}`);
  }

  await mkdir(path.dirname(cacheFile), { recursive: true });
  const temporary = `${cacheFile}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, binary);
    await chmod(temporary, 0o755);
    await rename(temporary, cacheFile);
  } finally {
    await rm(temporary, { force: true });
  }
  return cacheFile;
}

export function assetName(platform, arch) {
  if (!["darwin", "linux", "win32"].includes(platform)) {
    throw new Error(`Unsupported platform: ${platform}`);
  }
  if (!["x64", "arm64"].includes(arch)) {
    throw new Error(`Unsupported architecture: ${arch}`);
  }
  return `ariel-go-${platform}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

function defaultReleaseBase(version) {
  const configured = process.env.ARIEL_GO_RELEASE_BASE_URL;
  if (configured) return configured.replace(/\/$/, "");
  const match = packageJSON.repository?.url.match(/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/);
  if (!match) throw new Error("Cannot determine the GitHub repository for Go releases");
  return `https://github.com/${match[1]}/releases/download/v${version}`;
}

function defaultCacheDir() {
  const base =
    process.env.ARIEL_CACHE_HOME ||
    process.env.XDG_CACHE_HOME ||
    path.join(homedir(), ".cache");
  return path.join(base, "ariel");
}

async function download(url, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Could not download ${url}: HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

const invokedAsScript =
  process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  runCLI().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
