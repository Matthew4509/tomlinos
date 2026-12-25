// Reading HTML or XML that came from outside (an email's body, text pasted into Write, an EPUB book's pages) into a
// document that is never shown: such a document runs no scripts and loads nothing, and the caller copies out only what
// it allows. The page's security policy requires Trusted Types (security-headers.json), so this file's policy is the
// one place a string becomes HTML: anything else that puts a plain string into the page as HTML or script is stopped by
// the browser. parseInert never lets the markup out of its detached document. inertMarkup does hand back markup the
// browser would take anywhere, the live page included, so it has one caller (Write's editor, for pasted HTML; a test
// keeps it to that one), and the page's script-src 'self' (no inline scripts, no on... handlers) is the second wall.

interface Policy { createHTML(input: string): unknown }
type TrustedTypesFactory = { createPolicy(name: string, rules: { createHTML(input: string): string }): Policy };

const factory = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
/** Named in the policy's trusted-types list; a browser without Trusted Types takes the string as it is. */
const policy = factory?.createPolicy('tomlinos-inert', { createHTML: input => input }) ?? null;

/**
 * `html` parsed into a detached document: nothing in it runs, loads or shows. `type` reads it as XML or XHTML instead
 * (an EPUB book's contents list and pages): the page's policy refuses a plain string whatever the type.
 */
export function parseInert(html: string, type: DOMParserSupportedType = 'text/html'): Document {
  return new DOMParser().parseFromString((policy ? policy.createHTML(html) : html) as string, type);
}

/**
 * How deep tags may stand inside one another in markup from outside before it is not parsed as it is. The browser's
 * HTML parser takes time that grows with the square of the nesting (60,000 deep: about 20 s, with the whole desktop
 * still); a real book page or email nests a few dozen deep.
 */
export const MAX_NESTING = 1000;
/** Tags that hold nothing, or that the HTML parser closes by itself at the next one of their kind: they do not nest. */
const FLAT = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
  'p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option', 'optgroup', 'rb', 'rt', 'rp', 'thead', 'tbody', 'tfoot', 'colgroup', 'caption']);

/**
 * Whether `markup` nests tags more than `limit` deep, by a quick count of its opening and closing tags (nothing is
 * parsed). As XML, "<a/>" holds nothing; as HTML (`xml` false) it opens a tag like "<a>", as the HTML parser reads it.
 * One pass, in steps of plain searches: a pattern tried at each of thousands of unclosed "<" would read the rest of the
 * text again from each one.
 */
export function nestsDeeper(markup: string, limit = MAX_NESTING, xml = false): boolean {
  let depth = 0;
  let close = -1;
  for (let at = markup.indexOf('<'); at >= 0;) {
    const next = markup.indexOf('<', at + 1);
    if (close < at) close = markup.indexOf('>', at);
    if (close < 0) return false;
    // A "<" with another before its ">" is not a tag.
    if (next < 0 || next > close) {
      const tag = /^(\/?)([A-Za-z][A-Za-z0-9:_.-]*)/.exec(markup.slice(at + 1, Math.min(close, at + 100)));
      const name = tag?.[2].toLowerCase() ?? '';
      if (tag && !FLAT.has(name.slice(name.indexOf(':') + 1))) {
        if (tag[1]) depth = Math.max(0, depth - 1);
        else if (!(xml && markup[close - 1] === '/') && ++depth > limit) return true;
      }
    }
    at = next;
  }
  return false;
}

/**
 * The words of `markup` with every tag taken out (and what scripts and style sheets hold), for markup nested too deep
 * to parse as it is. What is left holds no tags, so it parses flat. One pass, as nestsDeeper.
 */
export function withoutTags(markup: string): string {
  const lower = markup.toLowerCase();
  let out = '';
  for (let i = 0; i < markup.length;) {
    const lt = markup.indexOf('<', i);
    if (lt < 0) {
      out += markup.slice(i);
      break;
    }
    out += markup.slice(i, lt) + ' ';
    const block = /^<(script|style)\b/.exec(lower.slice(lt, lt + 8));
    const end = block ? lower.indexOf(`</${block[1]}`, lt) : lt;
    const gt = end < 0 ? -1 : markup.indexOf('>', end);
    if (gt < 0) break;
    i = gt + 1;
  }
  return out;
}

/**
 * `html` as markup for a detached document only: Write's editor (ProseMirror) reads pasted HTML into a document
 * made with createHTMLDocument, which has no window, so nothing in it runs or loads.
 */
export function inertMarkup(html: string): unknown {
  return policy ? policy.createHTML(html) : html;
}
