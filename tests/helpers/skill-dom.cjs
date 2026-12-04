'use strict';

// Zero-dependency DOM substitute for the ability surfaces, not a browser emulator.
// Only the selectors, serialization and mutation APIs exercised by these tests exist.
function createDocument(href = 'https://darktide.gameslantern.com/abilities/walk-it-off') {
  const observers = new Set();
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  let document;
  const metrics = { mutations:0, deliveries:0 };
  function mutation(record) {
    metrics.mutations++;
    for (const observer of observers) {
      const { target, options } = observer;
      if (target !== record.target && !(options.subtree && target.contains(record.target))) continue;
      if (!options[record.type] || (record.type === 'attributes' && options.attributeFilter
        && !options.attributeFilter.includes(record.attributeName))) continue;
      observer.records.push(record);
      if (!observer.pending) {
        observer.pending = true;
        queueMicrotask(() => {
          observer.pending = false;
          const records = observer.takeRecords();
          if (records.length && observers.has(observer)) { metrics.deliveries++; observer.callback(records); }
        });
      }
    }
  }
  function simple(node, selector, scope) {
    if (selector === ':scope') return node === scope;
    if (node.nodeType !== 1) return false;
    const attributes = [...selector.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    selector = selector.replace(/\[[^\]]+\]/g, '');
    if (attributes.some(([, key, value]) => !node.hasAttribute(key)
      || (value !== undefined && node.getAttribute(key) !== value))) return false;
    const tag = selector.match(/^[a-z][a-z0-9-]*|^\*/i)?.[0];
    if (tag && tag !== '*' && node.tagName !== tag.toUpperCase()) return false;
    for (const [, kind, value] of selector.matchAll(/([.#])([^.#]+)/g)) {
      if (kind === '#' ? node.id !== value : !node.classList.contains(value)) return false;
    }
    return true;
  }
  function matches(node, selector, scope) {
    return selector.split(',').some(alternative => {
      const steps = alternative.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
      let current = node;
      if (!simple(current, steps.pop(), scope)) return false;
      while (steps.length) {
        const step = steps.pop();
        if (step === '>') {
          current = current.parentNode;
          if (!current || !simple(current, steps.pop(), scope)) return false;
        } else {
          current = current.parentNode;
          while (current && !simple(current, step, scope)) current = current.parentNode;
          if (!current) return false;
        }
      }
      return true;
    });
  }
  class Node {
    constructor(type, tag, value = null) {
      this.nodeType = type; this.tagName = tag?.toUpperCase(); this._value = value;
      this.ownerDocument = document; this.childNodes = []; this._attributes = new Map(); this.listeners = new Map();
      this.classList = {
        contains: value => this.className.split(/\s+/).includes(value),
        add: (...values) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...values])].join(' '); }
      };
      this.classList.remove = (...values) => { this.className = this.className.split(/\s+/).filter(v => !values.includes(v)).join(' '); };
      const dataAttribute = key => 'data-' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
      this.dataset = new Proxy({}, { get: (_, key) => this.getAttribute(dataAttribute(key)) ?? undefined,
        set: (_, key, value) => { this.setAttribute(dataAttribute(key), value); return true; } });
    }
    get nodeValue() { return this._value; }
    set nodeValue(value) { this._value = value; if (this.nodeType === 3) mutation({ type: 'characterData', target: this }); }
    get attributes() { return [...this._attributes].map(([name, value]) => ({ name, value })); }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get childElementCount() { return this.children.length; }
    get nextSibling() { const nodes = this.parentNode?.childNodes || []; return nodes[nodes.indexOf(this) + 1] || null; }
    get nextElementSibling() { let next = this.nextSibling; while (next && next.nodeType !== 1) next = next.nextSibling; return next; }
    get isConnected() { return this.nodeType === 9 || !!this.parentNode?.isConnected; }
    get className() { return this.getAttribute('class') || ''; }
    set className(value) { this.setAttribute('class', value); }
    get id() { return this.getAttribute('id') || ''; }
    set id(value) { this.setAttribute('id', value); }
    get href() { return new URL(this.getAttribute('href') || '', document.baseURI).href; }
    set href(value) { this.setAttribute('href', value); }
    get src() { return new URL(this.getAttribute('src') || '', document.baseURI).href; }
    get alt() { return this.getAttribute('alt') || ''; }
    get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(n => n.textContent).join(''); }
    set textContent(value) { if (this.nodeType === 3) this.nodeValue = String(value); else this.replaceChildren(document.createTextNode(String(value))); }
    get outerHTML() {
      if (this.nodeType === 3) return escape(this.nodeValue);
      const tag = this.tagName.toLowerCase();
      const attributes = this.attributes.map(a => ' ' + a.name + '="' + escape(a.value).replaceAll('"', '&quot;') + '"').join('');
      return '<' + tag + attributes + '>' + (['br', 'img', 'input'].includes(tag) ? '' : this.childNodes.map(n => n.outerHTML).join('') + '</' + tag + '>');
    }
    set innerHTML(_) { throw new Error('Use parseFixture only for trusted static test HTML'); }
    contains(node) { return this === node || this.childNodes.some(child => child.contains(node)); }
    append(...nodes) { for (let node of nodes) { if (typeof node === 'string') node = document.createTextNode(node); this.insertBefore(node, null); } }
    insertBefore(node, next) {
      if (next === node) return node;
      if (next && next.parentNode !== this) throw new Error('reference is not a child');
      if (node.parentNode) node.parentNode.removeChild(node);
      const index = next ? this.childNodes.indexOf(next) : this.childNodes.length;
      this.childNodes.splice(index, 0, node); node.parentNode = this;
      mutation({ type: 'childList', target: this, addedNodes: [node], removedNodes: [] });
      return node;
    }
    replaceChildren(...nodes) { for (const child of [...this.childNodes]) this.removeChild(child); this.append(...nodes); }
    removeChild(node) {
      const index = this.childNodes.indexOf(node); if (index < 0) throw new Error('not a child');
      this.childNodes.splice(index, 1); node.parentNode = null;
      mutation({ type: 'childList', target: this, addedNodes: [], removedNodes: [node] }); return node;
    }
    remove() { this.parentNode?.removeChild(this); }
    setAttribute(key, value) { this._attributes.set(key, String(value)); mutation({ type: 'attributes', target: this, attributeName: key }); }
    getAttribute(key) { return this._attributes.get(key) ?? null; }
    hasAttribute(key) { return this._attributes.has(key); }
    removeAttribute(key) { this._attributes.delete(key); mutation({ type: 'attributes', target: this, attributeName: key }); }
    matches(selector) { return matches(this, selector, this); }
    closest(selector) { let node = this; while (node) { if (matches(node, selector, this)) return node; node = node.parentElement; } return null; }
    querySelectorAll(selector) {
      const nodes = []; const visit = node => { for (const child of node.childNodes) { if (matches(child, selector, this)) nodes.push(child); visit(child); } }; visit(this); return nodes;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(name, callback) { const callbacks = this.listeners.get(name) || new Set(); callbacks.add(callback); this.listeners.set(name, callbacks); }
    removeEventListener(name, callback) { this.listeners.get(name)?.delete(callback); }
    fire(name) { for (const callback of this.listeners.get(name) || []) callback({ target: this }); }
  }
  document = new Node(9); document.ownerDocument = null;
  document.metrics = metrics;
  document.location = new URL(href); document.baseURI = href;
  document.createElement = tag => new Node(1, tag);
  document.createTextNode = text => new Node(3, null, String(text));
  document.body = document.createElement('body'); document.append(document.body);
  document.createTreeWalker = element => {
    const nodes = []; const visit = node => { for (const child of node.childNodes) { if (child.nodeType === 3) nodes.push(child); else visit(child); } }; visit(element);
    let index = -1; return { get currentNode() { return nodes[index]; }, nextNode() { return ++index < nodes.length; } };
  };
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.records = []; this.pending = false; }
    observe(target, options) { this.target = target; this.options = options; observers.add(this); }
    takeRecords() { const records = this.records; this.records = []; return records; }
    disconnect() { observers.delete(this); this.records = []; }
  }
  const events = document.createElement('events');
  document.defaultView = { NodeFilter: { SHOW_TEXT: 4 }, MutationObserver,
    addEventListener: (...args) => events.addEventListener(...args), removeEventListener: (...args) => events.removeEventListener(...args) };
  return document;
}

// Deliberately narrow parser for trusted fixtures only; no HTML error recovery.
function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, key) => {
    if (key[0] !== '#') {
      if (!Object.hasOwn(named, key)) throw new Error('unsupported fixture entity: ' + entity);
      return named[key];
    }
    return String.fromCodePoint(key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1)));
  });
}
function parseFixture(document, html, parent) {
  const stack = [parent];
  for (const [token] of html.matchAll(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g)) {
    if (token.startsWith('<!--')) continue;
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (token.startsWith('<')) {
      const tag = /^<([a-z0-9-]+)/i.exec(token)?.[1]; if (!tag) throw new Error('unsupported fixture tag');
      const element = document.createElement(tag);
      for (const [, name, value] of token.slice(tag.length + 1).matchAll(/([^\s=<>]+)="([^"]*)"/g)) element.setAttribute(name, decodeEntities(value));
      stack.at(-1).append(element); if (!['br', 'img', 'input'].includes(tag)) stack.push(element);
    } else stack.at(-1).append(document.createTextNode(decodeEntities(token)));
  }
  if (stack.length !== 1) throw new Error('unbalanced fixture');
  return parent;
}
module.exports = { createDocument, parseFixture };
