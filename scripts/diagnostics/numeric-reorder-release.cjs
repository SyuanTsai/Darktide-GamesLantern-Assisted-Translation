'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { surface } = require('../../tests/helpers/numeric-reorder.cjs');
const { SHARED_FILES } = require('../release/build-production-extension.cjs');
async function main() {
  const [directory, snapshotPath, output] = process.argv.slice(2);
  if (!directory || !snapshotPath || !output) throw Error('Supply extracted ZIP directory, snapshot JSON and output JSON');
  const shared = path.join(directory, 'shared'), sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  const files = SHARED_FILES.map(file => {
    const packaged = fs.readFileSync(path.join(shared, file));
    assert.equal(sha256(packaged), sha256(fs.readFileSync(path.join(__dirname, '../../extension/shared', file))));
    return { file, sha256: sha256(packaged) };
  });
  const keywords = { 'view-model.js': 'resolveSkillDescription', 'presentation.js': 'descriptionResolution.english.text',
    'dom-adapter.js': 'planInlineDescription', 'dom-controller.js': 'record.isCurrent()' };
  for (const [file, word] of Object.entries(keywords)) assert.ok(fs.readFileSync(path.join(shared, file), 'utf8').includes(word));
  const { createDomAdapter } = require(path.join(shared, 'dom-adapter.js'));
  const { createDomController } = require(path.join(shared, 'dom-controller.js'));
  const { createNativeEvidenceProvider } = require(path.join(shared, 'content-entry.js'));
  const { createProductionDatasetResolver } = require(path.join(shared, 'production-dataset.js'));
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath)), surfaces = [];
  for (const kind of ['card', 'detail', 'tooltip', 'build']) {
    const s = surface(kind), adapter = createDomAdapter(s), before = s.parent.outerHTML;
    const original = s.descriptionElement.querySelectorAll('span'), styles = original.map(span => span.getAttribute('style'));
    const evidence = createNativeEvidenceProvider({ document: s.document, adapter });
    const resolver = createProductionDatasetResolver({ loadSnapshot: async () => ({ status: 'ready', snapshot, identity: snapshot.identity }) });
    const controller = createDomController({ document: s.document, adapter, identityResolver: resolver, getNativeSnapshotBytes: evidence,
      client: { initialize: async () => ({ status: 'ready', snapshot, identity: snapshot.identity }) } });
    try {
      await controller.start(); assert.equal(controller.getState().status, 'ready');
      assert.equal(s.descriptionElement.textContent, '消耗1耐力時會在3秒內恢復10%韌性。');
      const translated = s.descriptionElement.querySelectorAll('span');
      [original[0], original[2], original[1]].forEach((span, index) => assert.equal(translated[index] === span, true));
      original.forEach((span, index) => assert.equal(span.getAttribute('style'), styles[index]));
      await controller.setEnabled(false); assert.equal(s.parent.outerHTML, before);
      surfaces.push({ kind, translated: true, sameSpans: true, restored: true });
    } finally { controller.dispose(); }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json')));
  assert.deepEqual(manifest.permissions, []);
  fs.writeFileSync(output, JSON.stringify({ directory, version: manifest.version, identity: snapshot.identity, files, keywords, surfaces }, null, 2) + '\n');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
