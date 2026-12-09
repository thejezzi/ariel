#!/usr/bin/env node
import path from 'node:path';
import { Command } from 'commander';
import open from 'open';
import { getInvocationDir } from './invocation-dir.js';
import { findAvailablePort } from './port.js';
import { resolveDocsTarget } from './resolve-docs-dir.js';
import { startServer } from './server.js';
import { exportStatic } from './export-static.js';

interface RunOptions {
  port: string;
  open: boolean;
  watcher: boolean;
  exclude: string[];
  git?: boolean;
}

async function runApp(targetPath: string, options: RunOptions) {
  const invocationDir = getInvocationDir();
  const resolvedTargetPath = path.resolve(invocationDir, targetPath);
  const target = await resolveDocsTarget(resolvedTargetPath);
  const preferredPort = Number(options.port);
  const port = await findAvailablePort(preferredPort);
  const server = await startServer({
    docsDir: target.docsDir,
    port,
    singleFile: target.singleFile,
    exclude: options.exclude,
    respectGitIgnore: options.git ?? false,
    watcher: options.watcher,
  });
  const url = `http://localhost:${server.port}/${server.site.startPage}`;
  if (server.port !== preferredPort) {
    console.error(`Port ${preferredPort} is busy, using ${server.port} instead.`);
  }
  console.log(url);
  if (options.open) await open(url);
}

async function runExport(
  outputPath: string,
  targetPath: string,
  exclude: string[],
  respectGitIgnore: boolean,
) {
  const invocationDir = getInvocationDir();
  const target = await resolveDocsTarget(path.resolve(invocationDir, targetPath));
  const result = await exportStatic({
    docsDir: target.docsDir,
    singleFile: target.singleFile,
    exclude,
    respectGitIgnore,
    outputFile: path.resolve(invocationDir, outputPath),
  });
  console.log(
    `Wrote ${result.outputFile} (${result.pages} pages, ${result.assets} inlined assets)`,
  );
}

// Repeatable --exclude, so `-e drafts -e "**/*.tmp.md"` accumulates.
const collectExclude = (value: string, previous: string[]) => previous.concat(value);

const program = new Command();

program
  .name('docs-renderer')
  .description('Serve a local markdown/mdx documentation folder in the browser')
  .version('0.1.0')
  .argument('[path]', 'docs directory, project folder containing ./docs, or a single .md/.mdx file', '.')
  .option('-p, --port <port>', 'port to listen on', '3232')
  .option('--no-open', 'do not open the browser automatically')
  .option('--watcher', 'push file changes to open pages without a reload', false)
  .option(
    '-e, --exclude <pattern>',
    'leave out a file, folder or glob, relative to the docs folder (repeatable)',
    collectExclude,
    [] as string[],
  )
  .option('-g, --git', 'respect Git ignore rules and configured excludes')
  .action(async (targetPath, options) => {
    await runApp(targetPath, options as RunOptions);
  });

program
  .command('render')
  .description('Write the whole docs site to one self-contained HTML file for offline reading')
  .argument('<output>', 'path of the .html file to write')
  .argument('[path]', 'docs directory, project folder containing ./docs, or a single .md/.mdx file', '.')
  .option('-g, --git', 'respect Git ignore rules and configured excludes')
  .action(async (outputPath: string, targetPath: string, options: { git?: boolean }) => {
    await runExport(
      outputPath,
      targetPath,
      program.opts().exclude as string[],
      options.git ?? program.opts().git ?? false,
    );
  });

program.parseAsync(process.argv).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
