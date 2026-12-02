import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { compile, run } from '@mdx-js/mdx';
import * as jsxRuntime from 'react/jsx-runtime';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { remarkAdmonitions } from './admonitions.js';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypePrettyCode from 'rehype-pretty-code';
import rehypeRaw from 'rehype-raw';
import { PageData } from './types.js';
import { extractTableOfContents } from './toc.js';
import { normalizeAssetSrc, normalizeDocHref, normalizeRouteRef, titleFromName } from './utils.js';

// Turns ```mermaid fences into <pre class="mermaid"> without leaving markdown,
// so the node keeps its source position (used for review line anchors).
function remarkMermaid() {
  return (tree: any) => {
    visit(tree, 'code', (node: any) => {
      if (node.lang !== 'mermaid') return;
      node.data ||= {};
      node.data.hName = 'pre';
      node.data.hProperties = {
        className: ['mermaid'],
        'data-mermaid-source': node.value.trimEnd(),
      };
    });
  };
}

// Matches a single-line CommonMark link reference definition, e.g.
//   [1]: https://example.com
//   [ref]: <https://example.com> "Title"
// Up to three leading spaces of indentation are allowed.
const REFERENCE_DEFINITION_RE = /^( {0,3}\[[^\]]+\]:\s*(?:<[^>]*>|\S+)\s*(?:"[^"]*"|'[^']*'|\([^)]*\))?\s*)$/;

// Opening or closing fence of a fenced code block (``` or ~~~), up to three
// leading spaces of indentation.
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * CommonMark link reference definitions cannot interrupt a paragraph: a
 * definition glued directly to a preceding paragraph or list item (without a
 * blank line) is parsed as plain text, which leaves reference links such as
 * `[send_all_offers][1]` rendered literally. To be lenient with authoring,
 * this pass inserts a blank line before any glued definition so the parser
 * recognises it. Fenced code blocks are left untouched.
 */
// Returns the rewritten source plus a map from rewritten line number (1-based)
// to the original line, so review anchors still point at the file on disk.
function hoistReferenceDefinitions(source: string): { content: string; lineMap: number[] } {
  const lines = source.split('\n');
  const out: string[] = [];
  const lineMap: number[] = [];
  let inFence = false;

  for (const [index, line] of lines.entries()) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      out.push(line);
      lineMap.push(index + 1);
      continue;
    }

    if (!inFence && REFERENCE_DEFINITION_RE.test(line)) {
      const previous = out[out.length - 1];
      // Only hoist when glued to a non-empty, non-definition line.
      if (previous !== undefined && previous !== '' && !REFERENCE_DEFINITION_RE.test(previous)) {
        out.push('');
        lineMap.push(index + 1);
      }
    }

    out.push(line);
    lineMap.push(index + 1);
  }

  return { content: out.join('\n'), lineMap };
}

// Frontmatter is stripped before parsing, so its lines shift every position.
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/;

// A leading "---" is only frontmatter when a closing fence follows, the block
// opens with a key instead of a blank line, and it parses to a YAML mapping.
// Prose between two horizontal rules otherwise parses as YAML too, which
// either throws or silently drops the block; a document that opens with "---"
// and never closes it would be swallowed entirely.
function splitFrontmatter(source: string): {
  content: string;
  data: Record<string, unknown>;
  offset: number;
} {
  const match = source.match(FRONTMATTER_RE);
  if (!match) return { content: source, data: {}, offset: 0 };
  const block = match[0].slice(4, match[0].lastIndexOf('---'));
  // A blank first line means the author wrote a horizontal rule, not YAML.
  if (!block || /^[ \t]*\r?\n/.test(block)) {
    return { content: source, data: {}, offset: 0 };
  }
  try {
    const { content, data } = matter(source);
    // YAML scalars (prose without a key) are not frontmatter either.
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { content: source, data: {}, offset: 0 };
    }
    return { content, data, offset: match[0].split('\n').length - 1 };
  } catch {
    return { content: source, data: {}, offset: 0 };
  }
}

const prettyCodeOptions = {
  theme: {
    light: 'one-light',
    dark: 'one-dark-pro',
    dracula: 'dracula',
    tokyo: 'tokyo-night',
    catppuccin: 'catppuccin-mocha',
    sublime: 'monokai',
  },
  keepBackground: false,
};

function rewriteDocLinks(html: string, routePath: string): string {
  return html.replace(/href="([^"]+)"/g, (match, href: string) => {
    const normalized = normalizeDocHref(href, routePath);
    return normalized === href ? match : `href="${normalized}"`;
  });
}

function rewriteAssetSources(html: string, routePath: string): string {
  return html.replace(/src="([^"]+)"/g, (match, src: string) => {
    const normalized = normalizeAssetSrc(src, routePath);
    return normalized === src ? match : `src="${normalized}"`;
  });
}

// React 19 hoists <link rel="preload" as="image"> for every image into the
// static markup; inside #page-content those would be stray body-level tags.
function stripImagePreloads(html: string): string {
  return html.replace(/<link rel="preload" as="image"[^>]*\/?>/g, "");
}

function extractAnchorIds(html: string): string[] {
  return [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
}

const REVIEW_ANCHOR_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'li', 'pre', 'table', 'blockquote', 'div',
]);

// Tags block elements with the line of their markdown source so the review UI
// anchors a comment on a block instead of guessing from the rendered DOM.
// Runs as a rehype plugin, so props go on `properties`, not `data.hProperties`.
function addSourceLines(mapLine: (line: number) => number) {
  return (tree: any) => {
    visit(tree, 'element', (node: any) => {
      if (!REVIEW_ANCHOR_TAGS.has(node.tagName) || !node.position) return;
      const props = (node.properties ??= {});
      props['data-md-line'] = String(mapLine(node.position.start.line));
      props['data-md-end-line'] = String(mapLine(node.position.end.line));
    });
  };
}

// remarkMermaid renames the code node to <pre>, which mdast-util-to-hast still
// wraps in an outer <pre>. Drop that wrapper so the diagram is one element.
function unwrapMermaid() {
  return (tree: any) => {
    visit(tree, 'element', (node: any, index, parent: any) => {
      if (node.tagName !== 'pre' || !parent || index === undefined) return;
      const children = node.children.filter((child: any) => child.type === 'element');
      const only = children[0];
      if (children.length !== 1 || only.tagName !== 'pre') return;
      if (!only.properties?.className?.includes('mermaid')) return;
      parent.children[index] = only;
    });
  };
}

export async function renderDocument(filePath: string, routePath: string, _docsDir?: string): Promise<PageData> {
  const source = await fs.readFile(filePath, 'utf8');
  const { content, data, offset: frontmatterOffset } = splitFrontmatter(source);
  const extension = path.extname(filePath).toLowerCase();
  const { content: preparedContent, lineMap } = hoistReferenceDefinitions(content);
  const mapLine = (line: number) =>
    frontmatterOffset + (lineMap[line - 1] ?? line);

  const isMdx = extension === '.mdx';

  const compiled = await compile(preparedContent, {
    outputFormat: 'function-body',
    development: false,
    format: isMdx ? 'mdx' : 'md',
    remarkPlugins: [remarkGfm, remarkMermaid, remarkAdmonitions],
    rehypePlugins: [
      ...isMdx ? [] : [rehypeRaw],
      rehypeSlug,
      [rehypeAutolinkHeadings, { behavior: 'wrap' }],
      [rehypePrettyCode, prettyCodeOptions],
      unwrapMermaid,
      [addSourceLines, mapLine],
    ],
  });

  const runtime = await run(compiled, {
    ...jsxRuntime,
    baseUrl: import.meta.url,
  });

  const Content = runtime.default;
  const html = stripImagePreloads(rewriteAssetSources(rewriteDocLinks(renderToStaticMarkup(React.createElement(Content)), routePath), routePath));
  const title = typeof data.title === 'string' ? data.title : titleFromName(path.basename(filePath));
  // "next: false" (or a blank value) drops that button; any string is a route,
  // resolved relative to the current page like a doc link.
  const navValue = (value: unknown): string | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === false) return null;
    if (typeof value !== 'string' || !value.trim() || /^(false|none)$/i.test(value.trim())) return null;
    return normalizeRouteRef(value, routePath);
  };
  const nav = { previous: navValue(data.previous), next: navValue(data.next) };

  return {
    title,
    routePath,
    sourcePath: filePath,
    html,
    tableOfContents: extractTableOfContents(html),
    anchorIds: extractAnchorIds(html),
    nav: nav.previous === undefined && nav.next === undefined ? undefined : nav,
  };
}
