import { visit } from 'unist-util-visit';

// The recognised types carry their own accent and show an icon instead of their
// word. `info` and `danger` are spelled out by enough authors that they count as
// recognised, mapped onto the type they mean. Everything else is a custom
// callout: it keeps its word and takes the neutral accent.
const ALIASES: Record<string, string> = {
  info: 'note',
  danger: 'caution',
};

const KNOWN_TYPES = new Set(['note', 'tip', 'important', 'warning', 'caution']);

function toTitle(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function resolveType(raw: string): { type: string; custom: boolean } {
  const lower = raw.toLowerCase();
  const type = ALIASES[lower] ?? lower;
  return { type, custom: !KNOWN_TYPES.has(type) };
}

export function remarkAdmonitions() {
  return (tree: any) => {
    visit(tree, 'blockquote', (node: any) => {
      const firstParagraph = node.children?.[0];
      const firstText = firstParagraph?.type === 'paragraph' ? firstParagraph.children?.[0] : null;
      if (!firstText || firstText.type !== 'text') return;

      const match = firstText.value.match(/^\[!([A-Za-z][\w-]*)\]\s*/);
      if (!match) return;

      const { type, custom } = resolveType(match[1]);

      firstText.value = firstText.value.replace(match[0], '');
      if (!firstText.value) firstParagraph.children.shift();
      if (firstParagraph.children.length === 0) node.children.shift();

      node.data ||= {};
      node.data.hName = 'div';
      node.data.hProperties = {
        className: ['admonition', custom ? 'admonition-custom' : `admonition-${type}`],
      };
      // The title carries the word for both shapes. rehypeAdmonitions() turns it
      // into an icon for the known types and leaves the word as the label for a
      // custom one, so screen readers always get a name.
      node.children.unshift({
        type: 'paragraph',
        data: { hName: 'div', hProperties: { className: ['admonition-title'] } },
        // The label keeps the author's own word ("Info", not "Note"), so the
        // accessible name matches what was written. For a custom type it is the
        // visible label; for a known one it is the hidden name of the icon.
        children: [{ type: 'text', value: toTitle(match[1]) }],
      });
    });
  };
}

type HastNode = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  value?: string;
};

function element(tagName: string, properties: Record<string, unknown>, children: HastNode[] = []): HastNode {
  return { type: 'element', tagName, properties, children };
}

// Outlined 16px glyphs, drawn for the stroke settings on the svg wrapper below.
const ICONS: Record<string, HastNode[]> = {
  note: [
    element('circle', { cx: '8', cy: '8', r: '6.25' }),
    element('path', { d: 'M8 7.4v4.1' }),
    element('circle', { cx: '8', cy: '4.85', r: '0.85', fill: 'currentColor', stroke: 'none' }),
  ],
  tip: [
    element('path', {
      d: 'M8 2.2a4.1 4.1 0 0 0-2.2 7.55c.4.25.6.65.65 1.1l.05.45h3l.05-.45c.05-.45.25-.85.65-1.1A4.1 4.1 0 0 0 8 2.2Z',
    }),
    element('path', { d: 'M6.6 12.9h2.8' }),
  ],
  important: [
    element('path', { d: 'M8 1.8 9.85 6.15 14.2 8 9.85 9.85 8 14.2 6.15 9.85 1.8 8l4.35-1.85L8 1.8Z' }),
  ],
  warning: [
    element('path', { d: 'M8 2.4 14.3 13.3H1.7L8 2.4Z' }),
    element('path', { d: 'M8 6.2v3.2' }),
    element('circle', { cx: '8', cy: '11.4', r: '0.8', fill: 'currentColor', stroke: 'none' }),
  ],
  caution: [
    element('path', { d: 'M5.15 1.9h5.7L14.1 5.15v5.7L10.85 14.1h-5.7L1.9 10.85v-5.7L5.15 1.9Z' }),
    element('path', { d: 'M8 5.3v3.3' }),
    element('circle', { cx: '8', cy: '11', r: '0.8', fill: 'currentColor', stroke: 'none' }),
  ],
};

function icon(type: string): HastNode {
  return element(
    'svg',
    {
      viewBox: '0 0 16 16',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.4',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      ariaHidden: 'true',
      focusable: 'false',
    },
    ICONS[type] ?? [],
  );
}

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

// Runs after the markdown has become elements: a known type replaces its title
// word with an icon (the word stays, hidden, as the accessible name), while a
// custom type keeps the word visible.
export function rehypeAdmonitions() {
  return (tree: HastNode) => {
    visit(tree as any, 'element', (node: any) => {
      const classes = node.properties?.className;
      if (!Array.isArray(classes) || !classes.includes('admonition')) return;
      const type = classes
        .find((name: unknown) => typeof name === 'string' && name.startsWith('admonition-'))
        ?.slice('admonition-'.length);
      // Custom callouts have no icon of their own; the word is the label.
      if (!type || !ICONS[type]) return;

      const title = node.children?.find(
        (child: any) =>
          child.type === 'element' &&
          Array.isArray(child.properties?.className) &&
          child.properties.className.includes('admonition-title'),
      );
      if (!title) return;

      title.children = [
        element('span', { className: ['admonition-icon'] }, [icon(type)]),
        element('span', { className: ['admonition-label'] }, [{ type: 'text', value: textOf(title) }]),
      ];
    });
  };
}
