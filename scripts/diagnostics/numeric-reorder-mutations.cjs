'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const mutations = [
  ['a', 'dom-adapter.js', ' || span.childNodes[0].nodeValue !== parameter.display', ''],
  ['b', 'dom-adapter.js', '      if (literal !== english.parts[index]) return null;', ''],
  ['c', 'view-model.js', "    if (JSON.stringify(keys(english)) !== JSON.stringify(keys(chinese))) return { status: 'untranslatable', reason: 'parameter-multiset-mismatch' };", ''],
  ['d', 'dom-adapter.js', /  function knownInlineDescription\(element\) \{[\s\S]*?\n  \}/, '  function knownInlineDescription(element) { return true; }'],
  ['e', 'dom-adapter.js', '        descriptionChange.element.replaceChildren(...descriptionChange.originalNodes);', ''],
  ['f', 'view-model.js', 'return safeText(text) ? { text, parts, params: occurrences }', 'return true ? { text, parts, params: occurrences }']
];
function main() {
  const output = process.argv[2]; if (!output) throw Error('Supply the output JSON path');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'GLAT-numeric-mutations-'));
  const results = [];
  for (const [id, file, search, replacement] of [['control'], ...mutations]) {
    const target = path.join(directory, id); fs.mkdirSync(target);
    for (const relative of ['extension/shared', 'tests/helpers', 'tests/inv2/fixtures/source-skills.json', 'tests/fixtures/walk-it-off-live-2026-12-04.html',
      'tests/w11/numeric-reorder.test.cjs', 'tests/w11/skill-dom.test.cjs']) {
      fs.cpSync(path.join(root, relative), path.join(target, relative), { recursive: true });
    }
    if (file) {
      const filename = path.join(target, 'extension/shared', file), original = fs.readFileSync(filename, 'utf8');
      const changed = original.replace(search, replacement); assert.notEqual(changed, original, id + ' mutation must apply');
      if (typeof search === 'string') assert.equal(original.split(search).length, 2, 'unique mutation target');
      fs.writeFileSync(filename, changed);
    }
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/w11/numeric-reorder.test.cjs', 'tests/w11/skill-dom.test.cjs'],
      { cwd: target, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    const log = run.stdout + run.stderr; fs.writeFileSync(path.join(target, 'test.log'), log);
    const failed = [...log.matchAll(/^not ok \d+ - ([^\r\n]+)/gm)].map(m => m[1]);
    const skipped = Number(/^# skipped (\d+)/m.exec(log)?.[1]);
    assert.equal(skipped, 0, id + ' must not skip any tests');
    if (id === 'control') assert.equal(run.status, 0, log);
    else { assert.notEqual(run.status, 0, id + ' must fail'); assert.ok(failed.length, id + ' must kill a test'); }
    results.push({ id, exit: run.status, failed, skipped, log: path.join(target, 'test.log') });
  }
  fs.writeFileSync(output, JSON.stringify({ directory, results }, null, 2) + '\n');
}
if (require.main === module) main();
