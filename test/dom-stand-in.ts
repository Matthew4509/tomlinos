// A small stand-in for the page, for unit tests of desktop parts that build elements (Node has no DOM). It keeps a
// tree, attributes, classes, styles, listeners and which element has focus, and knows the few selectors the desktop
// asks for: tag, .class, [attr], [attr="value"], :focus, :hover, ":scope > ..." and lists of them split by commas.
// It lays nothing out: every element is 100 x 20 at the top left. Import it before the code under test.

type Kid = StandInElement | StandInText;

export class StandInText {
  readonly nodeType = 3;
  parent: StandInElement | null = null;
  textContent: string;
  constructor(text: string) {
    this.textContent = text;
  }
  remove(): void {
    this.parent?.drop(this);
  }
}

class ClassList {
  private names = new Set<string>();
  add(...names: string[]): void { for (const n of names) this.names.add(n); }
  remove(...names: string[]): void { for (const n of names) this.names.delete(n); }
  contains(name: string): boolean { return this.names.has(name); }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.names.has(name);
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
  set(value: string): void {
    this.names = new Set(value.split(/\s+/).filter(Boolean));
  }
}

export class StandInElement extends EventTarget {
  readonly nodeType = 1;
  readonly tagName: string;
  parent: StandInElement | null = null;
  kids: Kid[] = [];
  readonly classList = new ClassList();
  readonly dataset: Record<string, string> = {};
  readonly style = {
    props: new Map<string, string>(),
    setProperty(name: string, value: string) { this.props.set(name, value); },
    removeProperty(name: string) { this.props.delete(name); },
  };
  /** Set by a test to stand for the mouse being over this element. */
  hovered = false;
  private attrs = new Map<string, string>();

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'class') this.classList.set(String(value));
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-(.)/g, (_, c: string) => c.toUpperCase())] = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  append(...kids: (Kid | string)[]): void {
    for (const k of kids) {
      const kid = typeof k === 'string' ? new StandInText(k) : k;
      kid.remove();
      kid.parent = this;
      this.kids.push(kid);
    }
  }
  replaceChildren(...kids: (Kid | string)[]): void {
    for (const k of [...this.kids]) k.remove();
    this.append(...kids);
  }
  drop(kid: Kid): void {
    this.kids = this.kids.filter(k => k !== kid);
    kid.parent = null;
    if (standInDocument.activeElement && kid instanceof StandInElement && kid.contains(standInDocument.activeElement)) {
      standInDocument.activeElement = standInDocument.body;
    }
  }
  remove(): void {
    this.parent?.drop(this);
  }

  get children(): StandInElement[] {
    return this.kids.filter((k): k is StandInElement => k instanceof StandInElement);
  }
  get textContent(): string {
    return this.kids.map(k => k.textContent).join('');
  }
  set textContent(text: string) {
    this.replaceChildren(text);
  }
  get isConnected(): boolean {
    let at: StandInElement | null = this;
    while (at.parent) at = at.parent;
    return at === standInDocument.documentElement;
  }
  contains(node: unknown): boolean {
    for (let at = node as StandInElement | null; at; at = at.parent) if (at === this) return true;
    return false;
  }

  focus(): void {
    standInDocument.activeElement = this;
  }
  click(): void {
    this.dispatchEvent(new Event('click'));
  }
  getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {} } as DOMRect;
  }

  matches(selector: string): boolean {
    return selector.split(',').some(one => matchOne(this, one.trim().replace(/^:scope\s*>\s*/, '')));
  }
  querySelectorAll(selector: string): StandInElement[] {
    const found: StandInElement[] = [];
    const lists = selector.split(',').map(s => s.trim());
    const walk = (el: StandInElement, top: boolean) => {
      for (const kid of el.children) {
        if (lists.some(s => s.startsWith(':scope') ? top && matchOne(kid, s.replace(/^:scope\s*>\s*/, '')) : matchOne(kid, s))) found.push(kid);
        walk(kid, false);
      }
    };
    walk(this, true);
    return found;
  }
  querySelector(selector: string): StandInElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchOne(el: StandInElement, simple: string): boolean {
  const parts = simple.match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]|:[\w-]+/gi) ?? [];
  if (parts.join('') !== simple) throw new Error(`The page stand-in does not know the selector "${simple}".`);
  return parts.every(p => {
    if (p.startsWith('.')) return el.classList.contains(p.slice(1));
    if (p === ':focus') return standInDocument.activeElement === el;
    if (p === ':hover') return el.hovered;
    if (p.startsWith(':')) throw new Error(`The page stand-in does not know "${p}".`);
    if (p.startsWith('[')) {
      const [, name, value] = p.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/) ?? [];
      return value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value;
    }
    return el.tagName === p.toUpperCase();
  });
}

class StandInDocument extends EventTarget {
  readonly documentElement = new StandInElement('html');
  readonly body = new StandInElement('body');
  activeElement: StandInElement | null = this.body;
  constructor() {
    super();
    this.documentElement.append(this.body);
  }
  createElement(tag: string): StandInElement {
    return new StandInElement(tag);
  }
  createElementNS(_ns: string, tag: string): StandInElement {
    return new StandInElement(tag);
  }
  createTextNode(text: string): StandInText {
    return new StandInText(text);
  }
}

export const standInDocument = new StandInDocument();
const page = globalThis as Record<string, unknown>;
page.document = standInDocument;
page.window ??= globalThis;
page.innerWidth ??= 1280;
page.innerHeight ??= 800;
page.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
// Node's global object hears no events; the desktop adds resize and blur listeners to the window.
const events = new EventTarget();
page.addEventListener ??= events.addEventListener.bind(events);
page.removeEventListener ??= events.removeEventListener.bind(events);
page.dispatchEvent ??= events.dispatchEvent.bind(events);
