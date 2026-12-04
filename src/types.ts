export type DocKind = 'file' | 'directory';

export interface DocNode {
  kind: DocKind;
  name: string;
  title: string;
  fullPath: string;
  routePath: string;
  filePath?: string;
  extension?: '.md' | '.mdx';
  children?: DocNode[];
}

// Frontmatter "previous"/"next": a route that replaces the automatic sibling
// nav for that side, or null to remove the button.
export interface PageNav {
  previous?: string | null;
  next?: string | null;
}

export interface PageData {
  title: string;
  routePath: string;
  sourcePath: string;
  html: string;
  tableOfContents: Array<{ depth: number; text: string; id: string }>;
  anchorIds: string[];
  nav?: PageNav;
}

export interface SiteData {
  docsDir: string;
  startPage: string;
  tree: DocNode[];
}

export interface SearchDocument {
  id: string;
  title: string;
  routePath: string;
  headings: string[];
  tableOfContents: Array<{ text: string; id: string }>;
  bodyText: string;
}
