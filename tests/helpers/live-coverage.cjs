'use strict';
const assert = require('node:assert/strict');
const { createDocument, parseFixture } = require('./skill-dom.cjs');
const source = require('../inv2/fixtures/source-skills.json');
const fixture = require('../fixtures/website-ability-descriptions-real.json');

function surface(row, document = createDocument('https://darktide.gameslantern.com/abilities')) {
  const parent = document.createElement('section'); document.body.append(parent);
  const anchor = document.createElement('a'); anchor.className = 'flex items-center gap-2';
  anchor.href = '/abilities/' + row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  anchor.append(document.createElement('img')); parent.append(anchor);
  const content = document.createElement('div'); anchor.append(content);
  const nameElement = document.createElement('div'); nameElement.className = 'font-teko'; nameElement.textContent = row.name;
  const descriptionElement = document.createElement('div'); descriptionElement.className = 'text-xs';
  content.append(nameElement, descriptionElement); parseFixture(document, row.descriptionHtml, descriptionElement);
  return { document, parent, anchor, nameElement, descriptionElement };
}
function controllerFor(document, snapshot = source, root = '../..') {
  const { createDomController } = require(root + '/extension/shared/dom-controller.js');
  const { createDomAdapter } = require(root + '/extension/shared/dom-adapter.js');
  const { createNativeEvidenceProvider } = require(root + '/extension/shared/content-entry.js');
  const { createProductionDatasetResolver } = require(root + '/extension/shared/production-dataset.js');
  const adapter = createDomAdapter({ document });
  const provider = createNativeEvidenceProvider({ document, adapter });
  const resolver = createProductionDatasetResolver({ loadSnapshot: async () => ({ status: 'ready', snapshot, identity: snapshot.identity }) });
  return createDomController({ document, adapter, identityResolver: resolver,
    getNativeSnapshotBytes: provider, client: { initialize: async () => ({ status: 'ready', snapshot, identity: snapshot.identity }) } });
}
async function run(root = '../..', snapshot = source, createController = controllerFor, rows = fixture.rows) {
  const document = createDocument('https://darktide.gameslantern.com/abilities');
  const surfaces = rows.map(row => surface(row, document));
  const originals = surfaces.map(s => s.anchor.outerHTML);
  const nodes = surfaces.map(s => [...s.descriptionElement.childNodes]);
  const controller = createController(document, snapshot, root);
  await controller.start();
  surfaces.forEach((s, index) => {
    const originalElements = nodes[index].filter(node => node.nodeType === 1);
    assert.ok(originalElements.every(node => s.descriptionElement.contains(node)), 'native span/BR identities retained');
    const breaks = s.descriptionElement.querySelectorAll('br'), originalBreaks = originalElements.filter(node => node.tagName === 'BR');
    assert.equal(breaks.length, originalBreaks.length);
    assert.ok(breaks.every((node, i) => node === originalBreaks[i]), 'BR identities and order retained');
  });
  const outputs = surfaces.map(s => ({ name: s.nameElement.textContent, description: s.descriptionElement.textContent,
    html: s.anchor.outerHTML, descriptionHtml: s.descriptionElement.outerHTML }));
  await controller.scan();
  assert.deepEqual(surfaces.map(s => s.anchor.outerHTML), outputs.map(o => o.html), 'rescan must be stable');
  await controller.setEnabled(false);
  assert.deepEqual(surfaces.map(s => s.anchor.outerHTML), originals, 'all original HTML restored');
  surfaces.forEach((s, i) => assert.ok(nodes[i].every((n, j) => s.descriptionElement.childNodes[j] === n), 'all original node identities restored'));
  controller.dispose();
  return { outputs, originals };
}
async function runInBatches(createController) {
  const outputs = [];
  const batchSize = 24;
  for (let offset = 0; offset < fixture.rows.length; offset += batchSize) {
    const rows = fixture.rows.slice(offset, offset + batchSize);
    const batch = await run(undefined, undefined, createController, rows);
    outputs.push(...batch.outputs);
  }
  return outputs;
}
module.exports = { fixture, source, surface, controllerFor, run, runInBatches };
