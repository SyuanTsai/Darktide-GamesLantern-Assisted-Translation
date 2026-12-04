'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createDocument, parseFixture } = require('./skill-dom.cjs');
const source = require('../inv2/fixtures/source-skills.json');
function walkItem() { return structuredClone(source.documents.skills.items.find(row => row.name.en === 'Walk It Off')); }
function snapshot(item = walkItem()) {
  return { identity: source.identity, documents: { skills: { items: [item] }, weapons: { items: [] }, blessings: { items: [] }, terms: { items: [] } } };
}
function surface(kind = 'card', { item = walkItem(), plan = null, legacy = false } = {}) {
  const document = createDocument('https://darktide.gameslantern.com' + (kind === 'detail' ? '/abilities/walk-it-off' : kind === 'build' ? '/build-editor' : '/abilities'));
  const parent = document.createElement('main'); document.body.append(parent);
  if (kind === 'build') parent.id = 'darktide-build-editor';
  const anchor = document.createElement(kind === 'card' ? 'a' : 'div'); parent.append(anchor);
  if (kind === 'card') { anchor.className = 'flex items-center gap-2'; anchor.href = '/abilities/walk-it-off'; anchor.append(document.createElement('img')); }
  else if (kind === 'detail') anchor.className = 'shadow-md border max-w-sm';
  else if (kind === 'build') anchor.className = 'fixed max-w-sm w-full pointer-events-none';
  else anchor.id = 'gameslantern-tooltip';
  const content = document.createElement('div'); anchor.append(content);
  const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/walk-it-off-live-2026-12-04.html'), 'utf8');
  parseFixture(document, kind === 'card' ? fixture : fixture.replace(/class="font-teko[^"]*"/, 'class="text-lg"').replace('class="text-xs"', 'class="font-normal leading-5"'), content);
  const [nameElement, descriptionElement] = content.children;
  nameElement.textContent = item.name.en;
  if (plan) {
    descriptionElement.replaceChildren();
    plan.parts.forEach((literal, index) => {
      if (literal) descriptionElement.append(document.createTextNode(literal));
      if (plan.params[index]) {
        const span = document.createElement('span'); span.setAttribute('style', 'color: rgb(226,199,126);'); span.textContent = plan.params[index].display; descriptionElement.append(span);
      }
    });
  }
  if (legacy) {
    descriptionElement.replaceChildren();
    item.official.en.split('\n\n').forEach((text, index) => {
      if (index) descriptionElement.append(document.createElement('br'), document.createElement('br'));
      descriptionElement.append(document.createTextNode(text));
    });
  }
  return { document, parent, anchor, nameElement, descriptionElement };
}
module.exports = { source, walkItem, snapshot, surface };
