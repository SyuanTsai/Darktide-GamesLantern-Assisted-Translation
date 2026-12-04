'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fixture, source, surface } = require('../../tests/helpers/live-coverage.cjs');
const { compareLegacy } = require('./numeric-reorder.cjs');
function main() {
  const [baselineRoot, snapshotPath, output] = process.argv.slice(2);
  if (!output) throw Error('Supply baseline archive, full validated snapshot and output JSON');
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath));
  assert.deepEqual(snapshot.identity, source.identity);
  assert.deepEqual(snapshot.documents.skills.items.map(i => [i.id,i.name,i.official,i.values.params]), source.documents.skills.items.map(i => [i.id,i.name,i.official,i.values.params]));
  const legacy = compareLegacy(baselineRoot, snapshot);
  const apis = [require(path.join(baselineRoot, 'extension/shared/dom-adapter.js')), require('../../extension/shared/dom-adapter.js')];
  let protectedComparisons = 0;
  for (const row of fixture.rows) for (const protection of ['input','textarea','contenteditable','guide','article']) {
    const outputs = apis.map(api => {
      const s = surface(row);
      if (['input','textarea','article'].includes(protection)) {
        const wrapper = s.document.createElement(protection); s.parent.append(wrapper); wrapper.append(s.anchor);
      } else if (protection === 'guide') s.parent.id = 'guide'; else s.parent.setAttribute('contenteditable','true');
      const before = s.parent.outerHTML, adapter = api.createDomAdapter(s);
      assert.equal(adapter.collectSkillSlots(s.document).length, 0);
      assert.equal(s.parent.outerHTML, before);
      return s.parent.outerHTML;
    });
    assert.equal(outputs[0], outputs[1]); protectedComparisons++;
  }
  fs.writeFileSync(output, JSON.stringify({ ...legacy, protectedComparisons }, null, 2) + '\n');
  console.log(JSON.stringify({ ...legacy, protectedComparisons }));
}
if (require.main === module) main();
