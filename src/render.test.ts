import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderDocument } from './render.js';

const root = path.resolve('.tmp-test-render');

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('renderDocument', () => {
  it('preserves mermaid blocks for client-side rendering', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '# Demo\n\n```ts\nconsole.log(1)\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```\n');

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('data-language="ts"');
    expect(page.html).toContain('class="mermaid"');
    expect(page.html).toContain('flowchart LR');
    expect(page.html).toContain('A --&gt; B');
  });

  it('rewrites markdown links to md files to extensionless ariel routes', async () => {
    await fs.mkdir(path.join(root, 'guides'), { recursive: true });
    const file = path.join(root, 'guides', 'intro.md');
    await fs.writeFile(file, '[CLI](../reference/cli.md)\n[Local](./advanced.md#deep-dive)\n[Readme](../README.md)\n');

    const page = await renderDocument(file, 'guides/intro', root);

    expect(page.html).toContain('href="/reference/cli"');
    expect(page.html).toContain('href="/guides/advanced#deep-dive"');
    expect(page.html).toContain('href="/README"');
  });

  it('rewrites local image sources to docs asset urls', async () => {
    await fs.mkdir(path.join(root, 'reference', 'elmo'), { recursive: true });
    const file = path.join(root, 'reference', 'elmo', 'README.md');
    await fs.writeFile(file, '![Logo](./elmo-logo.png)\n<img src="../shared/mascot.svg" alt="Mascot" />\n');

    const page = await renderDocument(file, 'reference/elmo/README', root);

    expect(page.html).toContain('src="/docs-assets/reference/elmo/elmo-logo.png"');
    expect(page.html).toContain('src="/docs-assets/reference/shared/mascot.svg"');
  });

  it('resolves reference links whose definition is glued to a paragraph', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, 'See [send_all_offers][1] for details.\n[1]: https://example.com/send_all_offers\n');

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('<a href="https://example.com/send_all_offers">send_all_offers</a>');
    expect(page.html).not.toContain('[send_all_offers][1]');
    expect(page.html).not.toContain('[1]:');
  });

  it('resolves reference links glued to a list item', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '- [send_all_offers][1]\n[1]: https://example.com/send_all_offers\n');

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('<a href="https://example.com/send_all_offers">send_all_offers</a>');
  });

  it('leaves reference-definition lines inside fenced code blocks literal', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(
      file,
      [
        'See [send_all_offers][1] for details.',
        '[1]: https://example.com/send_all_offers',
        '',
        '```',
        'literal [send_all_offers][2]',
        '[2]: https://inside-code.example',
        '```',
        '',
      ].join('\n'),
    );

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('<a href="https://example.com/send_all_offers">send_all_offers</a>');
    expect(page.html).toContain('[2]: https://inside-code.example');
    expect(page.html).not.toContain('href="https://inside-code.example"');
  });

  it('renders note admonitions as an icon with a hidden label', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '> [!NOTE]\n> Hello note\n');

    const page = await renderDocument(file, 'README', root);

    expect(page.html).toContain('class="admonition admonition-note"');
    // A recognised type shows its glyph; the word stays for screen readers.
    expect(page.html).toContain('class="admonition-icon"><svg');
    expect(page.html).toContain('class="admonition-label">Note<');
    expect(page.html).not.toContain('admonition-custom');
    expect(page.html).toContain('Hello note');
  });

  it('keeps the word as the visible label for a custom callout type', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '> [!QUESTION] Why?\n> Because.\n');

    const page = await renderDocument(file, 'README', root);

    expect(page.html).toContain('class="admonition admonition-custom"');
    expect(page.html).toContain('admonition-title">Question<');
    expect(page.html).not.toContain('<svg');
    expect(page.html).toContain('Why?');
  });

  it('maps the infos and danger aliases onto their known type', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '> [!INFO]\n> a\n\n> [!DANGER]\n> b\n\n> [!WARNING]\n> c\n');

    const page = await renderDocument(file, 'README', root);

    expect(page.html).toContain('admonition-note');
    // Danger shares the caution colour, so it cannot be told apart by accident.
    expect(page.html).toContain('admonition-caution');
    expect(page.html).toContain('admonition-warning');
    expect(page.html).not.toContain('admonition-custom');
  });

  it('treats prose between horizontal rules as content, not frontmatter', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(
      file,
      '---\n\nThis text has a colon: it is prose, not YAML.\n\n---\n\n# Title\n\nBody\n',
    );

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('This text has a colon');
    expect(page.html).toContain('Body');
  });

  it('keeps content when a document opens with a horizontal rule', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '---\n\n# Title\n\nBody text.\n');

    const page = await renderDocument(file, 'README');

    expect(page.html).toContain('<h1');
    expect(page.html).toContain('Body text.');
  });

  it('still reads real frontmatter', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '---\ntitle: Custom Title\n---\n\nBody\n');

    const page = await renderDocument(file, 'README');

    expect(page.title).toBe('Custom Title');
    expect(page.html).toContain('Body');
    expect(page.html).not.toContain('Custom Title');
  });

  it('reads previous and next from frontmatter as routes', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'guides', 'install.md');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '---\nprevious: intro.md\nnext: ../reference/cli\n---\n\n# Install\n');

    const page = await renderDocument(file, 'guides/install');

    expect(page.nav).toEqual({ previous: 'guides/intro', next: 'reference/cli' });
  });

  it('drops a nav button for false and keeps the other side automatic', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '---\nnext: false\n---\n\n# Home\n');

    const page = await renderDocument(file, 'README');

    expect(page.nav).toEqual({ previous: undefined, next: null });
  });

  it('leaves nav undefined without frontmatter keys', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'README.md');
    await fs.writeFile(file, '---\ntitle: Home\n---\n\nBody\n');

    const page = await renderDocument(file, 'README');

    expect(page.nav).toBeUndefined();
  });

  // A page may import a sibling component. MDX alone resolves that against the
  // compiled dist/ folder, so it only works when the import is bundled against
  // the page's own directory.
  it('inlines a sibling component imported by an mdx page', async () => {
    await fs.mkdir(path.join(root, 'components'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'components', 'Badge.jsx'),
      'export default function Badge({ children }) { return <span className="badge">[{children}]</span>; }\n',
    );
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(file, 'import Badge from "./components/Badge.jsx"\n\n# Page\n\n<Badge>inside</Badge>\n');

    const page = await renderDocument(file, 'page');

    expect(page.html).toContain('<span class="badge">[inside]</span>');
    // The import must not survive as a runtime request: the export is offline.
    expect(page.html).not.toContain('./components/Badge.jsx');
  });

  it('bundles nested imports and typescript components, keeping markdown inside them', async () => {
    await fs.mkdir(path.join(root, 'components'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'components', 'Card.jsx'),
      'import Pill from "./Pill.jsx";\nexport default function Card({ children }) { return <div className="card"><Pill /><div className="body">{children}</div></div>; }\n',
    );
    await fs.writeFile(
      path.join(root, 'components', 'Pill.jsx'),
      'export default function Pill() { return <span className="pill">pill</span>; }\n',
    );
    await fs.writeFile(path.join(root, 'components', 'shout.ts'), 'export const shout = (s: string): string => s.toUpperCase();\n');
    await fs.writeFile(
      path.join(root, 'components', 'Label.tsx'),
      'import { shout } from "./shout.ts";\nexport default function Label({ text }: { text: string }) { return <em className="label">{shout(text)}</em>; }\n',
    );
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(
      file,
      'import Card from "./components/Card.jsx"\nimport Label from "./components/Label.tsx"\n\n<Card>Body with **markdown**.</Card>\n\n<Label text="tsx too" />\n',
    );

    const page = await renderDocument(file, 'page');

    expect(page.html).toContain('<span class="pill">pill</span>');
    expect(page.html).toContain('<strong>markdown</strong>');
    expect(page.html).toContain('<em class="label">TSX TOO</em>');
  });

  it('carries a stylesheet imported by a component into the page', async () => {
    await fs.mkdir(path.join(root, 'components'), { recursive: true });
    await fs.writeFile(path.join(root, 'components', 'style.css'), '.box{color:red}\n');
    await fs.writeFile(
      path.join(root, 'components', 'Box.jsx'),
      'import "./style.css";\nexport default function Box() { return <div className="box">boxed</div>; }\n',
    );
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(file, 'import Box from "./components/Box.jsx"\n\n<Box />\n');

    const page = await renderDocument(file, 'page');

    expect(page.html).toContain('<div class="box">boxed</div>');
    expect(page.html).toContain('.box{color:red}');
  });

  it('names the file when a component import cannot be resolved', async () => {
    await fs.mkdir(root, { recursive: true });
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(file, 'import Missing from "./nope.jsx"\n\n<Missing />\n');

    await expect(renderDocument(file, 'page')).rejects.toThrow(/nope\.jsx/);
  });

  // A side-effect import has no `from`, so it is easy to miss when deciding
  // whether a page needs bundling at all.
  it('carries a stylesheet imported for its side effect', async () => {
    await fs.mkdir(path.join(root, 'components'), { recursive: true });
    await fs.writeFile(path.join(root, 'components', 'side.css'), '.side{color:blue}\n');
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(file, 'import "./components/side.css"\n\n<div className="side">x</div>\n');

    const page = await renderDocument(file, 'page');

    expect(page.html).toContain('.side{color:blue}');
  });

  // An asset a component imports has to travel as a data URL: the export is one
  // file and the docs server does not serve the component folder.
  it('inlines an asset a component imports', async () => {
    await fs.mkdir(path.join(root, 'components'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'components', 'dot.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>\n',
    );
    await fs.writeFile(
      path.join(root, 'components', 'Dot.jsx'),
      'import dot from "./dot.svg";\nexport default function Dot() { return <img className="dot" src={dot} alt="" />; }\n',
    );
    const file = path.join(root, 'page.mdx');
    await fs.writeFile(file, 'import Dot from "./components/Dot.jsx"\n\n<Dot />\n');

    const page = await renderDocument(file, 'page');

    expect(page.html).toContain('src="data:image/svg+xml;base64,');
    expect(page.html).not.toContain('./dot.svg');
  });
});
