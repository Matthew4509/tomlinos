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
 * `html` as markup for a detached document only: Write's editor (ProseMirror) reads pasted HTML into a document
 * made with createHTMLDocument, which has no window, so nothing in it runs or loads.
 */
export function inertMarkup(html: string): unknown {
  return policy ? policy.createHTML(html) : html;
}
