import readline from "node:readline";
import { renderDocument } from "./render.js";
import { elementsDataUrl } from "./export-static.js";
import { QueryError, loginService, runQuery } from "./queries.js";

// The Go binary owns the application. This helper only executes features whose
// behavior is defined by JavaScript: MDX/React, esbuild and Playwright.
const actions = {
  render: (request) => renderDocument(request.filePath, request.routePath, request.docsDir),
  elements: (request) => elementsDataUrl(request.docsDir),
  query: (request) => runQuery(request.docsDir, request.name, request.input || {}),
  login: async (request) => {
    await loginService(request.docsDir, request.name);
    return { ok: true };
  },
};

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
  } catch (error) {
    write({ ok: false, error: { message: `Invalid JSON request: ${error.message}` } });
    continue;
  }
  try {
    const action = actions[request.action];
    if (!action) throw new Error(`Unknown bridge action: ${request.action}`);
    const result = await action(request);
    write({ id: request.id, ok: true, result });
  } catch (error) {
    write({
      id: request.id,
      ok: false,
      error: {
        message: error instanceof Error ? error.message : String(error),
        status: error instanceof QueryError ? error.status : 500,
        code: error instanceof QueryError ? error.code : undefined,
      },
    });
  }
}

function write(response) {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}
