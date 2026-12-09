import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isDeepStrictEqual } from "node:util";
import { htmlToPlainText } from "../dist/search.js";

const exec = promisify(execFile);
const root = process.cwd();
const nodeCLI = path.join(root, "dist", "cli.js");
const goCLI = path.join(root, "bin", "ariel-go");
const fixtureRoot = await mkdtemp(path.join(tmpdir(), "ariel-parity-"));
const cacheHome = path.join(fixtureRoot, "cache");
await mkdir(path.join(cacheHome, "docs-renderer"), { recursive: true });
await writeFile(path.join(cacheHome, "docs-renderer", "mermaid.esm.min.mjs"), "");

const fixtures = [
  {
    name: "nested-navigation",
    files: {
      "README.md": "# Home\n\n[Install](guides/install.md#setup)\n",
      "guides/.order": "advanced.md\ninstall.md\n",
      "guides/install.md":
        "---\ntitle: Installation\nnext: advanced.md\n---\n\n# Install\n\n## Setup\n\nRun it.\n",
      "guides/advanced.md":
        "---\nprevious: false\n---\n\n# Advanced\n\nBack to [home](../README.md).\n",
      "media/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    },
  },
  {
    name: "markdown-features",
    files: {
      "README.md": `# Features

| Name | Value |
| --- | --- |
| A | 1 |

- [x] task

> [!NOTE]
> Remember **this**.

\`\`\`mermaid
graph TD
  A-->B
\`\`\`

\`\`\`go
func main() { println("hello") }
\`\`\`

See [example][1].
[1]: https://example.com

![Logo](media/logo.svg)
`,
      "media/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    },
  },
  {
    name: "filters",
    args: ["--git", "--exclude", "excluded.md"],
    git: true,
    files: {
      "README.md": "# Home\n",
      "visible.md": "# Visible\n",
      "ignored.md": "# Repo ignored\n",
      "global.md": "# Config ignored\n",
      "excluded.md": "# Explicitly excluded\n",
      "drafts/wip.md": "# Ignored folder\n",
      ".gitignore": "ignored.md\ndrafts/\n",
      "global-ignore": "global.md\n",
    },
  },
  {
    name: "plain-mdx",
    files: {
      "README.md": "# Home\n",
      "plain.mdx": "---\ntitle: Plain MDX\n---\n\n# Plain\n\nMarkdown **works**.\n",
    },
  },
  {
    name: "real-docs",
    directory: path.join(root, "docs"),
  },
  {
    name: "mdx-components",
    files: {
      "README.md": "# Home\n",
      "component.mdx":
        'import Badge from "./Badge.jsx"\n\n# Component\n\n<Badge>Hello</Badge>\n',
      "Badge.jsx": "export default function Badge({ children }) { return <b>{children}</b>; }\n",
    },
  },
];

let failures = 0;
const reports = [];
for (const fixture of fixtures) {
  const report = await checkFixture(fixture);
  reports.push(report);
  if (report.status === "failed") failures += 1;
}

console.log("\nParity summary");
for (const report of reports) {
  console.log(`${report.status.padEnd(8)} ${report.name}: ${report.summary}`);
}
await rm(fixtureRoot, { recursive: true, force: true });
if (failures > 0) process.exitCode = 1;

async function checkFixture(fixture) {
  const directory = fixture.directory || path.join(fixtureRoot, fixture.name);
  if (!fixture.directory) await writeFiles(directory, fixture.files);
  if (fixture.git) await configureGit(directory);
  const [nodeResult, goResult] = await Promise.all([
    runExport("node", directory, fixture.args || []),
    runExport("go", directory, fixture.args || []),
  ]);
  if (nodeResult.error || goResult.error) {
    const detail = nodeResult.error || goResult.error;
    return { name: fixture.name, status: "failed", summary: detail };
  }
  const differences = compareExports(
    extractData(nodeResult.html),
    extractData(goResult.html),
  );
  if (differences.length) {
    console.error(`\n${fixture.name}`);
    for (const difference of differences) console.error(`  ${difference}`);
    return {
      name: fixture.name,
      status: "failed",
      summary: `${differences.length} differences`,
    };
  }
  const pages = extractData(goResult.html).pages.length;
  return { name: fixture.name, status: "passed", summary: `${pages} pages matched` };
}

async function runExport(engine, directory, args) {
  const output = path.join(fixtureRoot, `${path.basename(directory)}-${engine}.html`);
  const command = engine === "node" ? process.execPath : goCLI;
  const commandArgs = engine === "node"
    ? [nodeCLI, "render", output, directory, ...args]
    : ["render", output, directory, ...args];
  try {
    await exec(command, commandArgs, {
      cwd: root,
      env: { ...process.env, XDG_CACHE_HOME: cacheHome },
      maxBuffer: 100 * 1024 * 1024,
      timeout: 120000,
    });
    return { html: await readFile(output, "utf8") };
  } catch (error) {
    return { error: `${engine}: ${error.stderr || error.message}` };
  }
}

function extractData(html) {
  const prefix = "<script>window.__DOCS_DATA__ = ";
  const start = html.indexOf(prefix);
  const end = html.indexOf(";</script>", start + prefix.length);
  if (start < 0 || end < 0) throw new Error("Export has no readable __DOCS_DATA__");
  return JSON.parse(html.slice(start + prefix.length, end));
}

function compareExports(node, go) {
  const differences = [];
  compareValue(differences, "startPage", node.startPage, go.startPage);
  compareValue(differences, "site.tree", simplifyTree(node.site.tree), simplifyTree(go.site.tree));
  compareRoutes(differences, node.pages, go.pages);
  compareValue(differences, "search", normalizeSearch(node.search), normalizeSearch(go.search));
  return differences;
}

function simplifyTree(nodes) {
  return nodes.map((node) => ({
    kind: node.kind,
    name: node.name,
    title: node.title,
    fullPath: node.fullPath,
    routePath: node.routePath,
    children: node.children ? simplifyTree(node.children) : undefined,
  }));
}

function compareRoutes(differences, nodePages, goPages) {
  compareValue(
    differences,
    "routes",
    nodePages.map((page) => page.routePath),
    goPages.map((page) => page.routePath),
  );
  const goByRoute = new Map(goPages.map((page) => [page.routePath, page]));
  for (const nodePage of nodePages) {
    const goPage = goByRoute.get(nodePage.routePath);
    if (goPage) comparePage(differences, nodePage, goPage);
  }
}

function comparePage(differences, nodePage, goPage) {
  const route = nodePage.routePath;
  for (const field of ["title", "nav", "tableOfContents", "anchorIds"]) {
    compareValue(differences, `${route}.${field}`, nodePage[field], goPage[field]);
  }
  compareValue(
    differences,
    `${route}.text`,
    normalizeText(nodePage.html),
    normalizeText(goPage.html),
  );
  compareValue(
    differences,
    `${route}.features`,
    featureCounts(nodePage.html),
    featureCounts(goPage.html),
  );
  compareValue(
    differences,
    `${route}.assets`,
    countMatches(nodePage.html, /src="data:/g),
    countMatches(goPage.html, /src="data:/g),
  );
}

function normalizeText(html) {
  return htmlToPlainText(html)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal) => String.fromCodePoint(Number(decimal)))
    .replace(/\s+/g, " ")
    .trim();
}

function featureCounts(html) {
  return {
    tables: countMatches(html, /<table(?:\s|>)/g),
    mermaid: countMatches(html, /class="mermaid"/g),
    admonitions: countMatches(html, /class="admonition /g),
    taskItems: countMatches(html, /type="checkbox"/g),
  };
}

function normalizeSearch(documents) {
  return documents.map((document) => ({
    id: document.id,
    title: document.title,
    routePath: document.routePath,
    headings: document.headings,
    tableOfContents: document.tableOfContents,
    bodyText: normalizeText(document.bodyText),
  }));
}

function compareValue(differences, field, expected, actual) {
  if (isDeepStrictEqual(expected, actual)) return;
  differences.push(`${field}\n    node: ${preview(expected)}\n    go:   ${preview(actual)}`);
}

function preview(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

function countMatches(value, pattern) {
  return [...value.matchAll(pattern)].length;
}

async function writeFiles(directory, files) {
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(directory, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
}

async function configureGit(directory) {
  await exec("git", ["init", "-q"], { cwd: directory });
  await exec(
    "git",
    ["config", "core.excludesFile", path.join(directory, "global-ignore")],
    { cwd: directory },
  );
}
