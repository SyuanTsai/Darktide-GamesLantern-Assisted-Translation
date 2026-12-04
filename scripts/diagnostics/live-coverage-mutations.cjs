'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const mutations = [
  ['numeric-equality', 'dom-adapter.js', '!presentationApi.matchesParameterDisplay(parameter, span.childNodes[0].nodeValue)', 'false'],
  ['positive-prefix-rule', 'view-model.js', "return observed === parameter.display || (parameter.positive && observed === '+' + parameter.display);", 'return observed === parameter.display;'],
  ['paragraph-count', 'view-model.js', "    if (enParagraphs.length !== zhParagraphs.length) return { status: 'untranslatable', reason: 'paragraph-count-mismatch' };", ''],
  ['separator-whitespace', 'dom-adapter.js', "while (nodes[index + 1]?.nodeType === 3 && /^\\s*$/.test(nodes[index + 1].nodeValue || '')) separator.push(nodes[++index]);", "while (nodes[index + 1]?.nodeType === 3) separator.push(nodes[++index]);", 2],
  ['unique-name', 'view-model.js', "      if (names.filter(row => row.name.en === en).length !== 1) return { reason: 'ambiguous-name-parameter' };", ''],
  ['restore-original-nodes', 'dom-adapter.js', '        descriptionChange.element.replaceChildren(...descriptionChange.originalNodes);', ''],
  ['final-safeText', 'view-model.js', 'return safeText(text) ? { text, parts, params: occurrences }', 'return true ? { text, parts, params: occurrences }']
];
function main() {
  const output = process.argv[2]; if (!output) throw Error('Supply output JSON outside the worktree');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'GLAT-live-mutations-')), results = [];
  for (const [id, file, search, replacement, expected = 1] of [['control'], ...mutations]) {
    const target = path.join(directory, id); fs.mkdirSync(target);
    for (const relative of ['extension/shared', 'tests/helpers', 'tests/inv2/fixtures/source-skills.json',
      'tests/fixtures/walk-it-off-live-2026-12-04.html', 'tests/fixtures/website-ability-descriptions-real.json',
      'tests/fixtures/website-ability-descriptions-baseline.json',
      'tests/w11/live-coverage.test.cjs', 'tests/w11/numeric-reorder.test.cjs', 'tests/w11/skill-dom.test.cjs']) {
      fs.cpSync(path.join(root, relative), path.join(target, relative), { recursive: true });
    }
    if (file) {
      const filename = path.join(target, 'extension/shared', file), original = fs.readFileSync(filename, 'utf8');
      assert.equal(original.split(search).length - 1, expected, id + ' target count');
      fs.writeFileSync(filename, original.replace(search, replacement));
    }
    const test = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'tests/w11/live-coverage.test.cjs',
      'tests/w11/numeric-reorder.test.cjs', 'tests/w11/skill-dom.test.cjs'], { cwd: target, encoding:'utf8', timeout:60000, maxBuffer:8*1024*1024 });
    const log = test.stdout + test.stderr, logPath = path.join(target, 'test.log'); fs.writeFileSync(logPath, log);
    const failed = [...log.matchAll(/^not ok \d+ - ([^\r\n]+)/gm)].map(m => m[1]);
    const skipped = Number(/^# skipped (\d+)/m.exec(log)?.[1]);
    assert.equal(skipped, 0, id + ' must never skip');
    if (id === 'control') assert.equal(test.status, 0, log);
    else { assert.notEqual(test.status, 0, id + ' must be killed'); assert.ok(failed.length, id + ' must fail a test'); }
    results.push({ id, exit:test.status, failed, skipped, log:logPath });
    fs.writeFileSync(output, JSON.stringify({ directory, results }, null, 2) + '\n');
    console.log(id + ': ' + (id === 'control' ? 'passed' : failed.length + ' tests failed as expected'));
  }
}
if (require.main === module) main();
