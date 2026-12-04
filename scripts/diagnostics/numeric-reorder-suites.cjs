'use strict';
// Run or reparse all standard test entry points. Call from the spec's isolated
// environment; logs and JSON are written only to the explicitly supplied directory.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
function summarize(name, log, exit) {
  const total = key => [...log.matchAll(new RegExp('^(?:#|ℹ) '+ key +' (\\d+)', 'gm'))].reduce((n, m) => n + Number(m[1]), 0);
  const failures = [...new Set([...log.matchAll(/^(?:not ok \d+ - |✖ )([^\r\n]+?)(?: \([^\r\n]*?ms\)|\r?$)/gm)].map(m => m[1]))].filter(name => name !== 'failing tests:');
  const skips = [...new Set(log.split(/\r?\n/).filter(line => line.includes('# SKIP') || line.startsWith('﹣ ')))];
  return { name, exit, tests: total('tests'), pass: total('pass'), fail: total('fail'), skipped: total('skipped'), failures, skips };
}
function main() {
  const [root, output, parseOnly] = process.argv.slice(2);
  if (!root || !output) throw Error('Usage: node scripts/diagnostics/numeric-reorder-suites.cjs <repository-root> <output-directory> [--parse-only]');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const commands = Object.keys(pkg.scripts).filter(name => name.startsWith('test:') || name.startsWith('validate:'))
    .map(name => ({ name, command: `npm run '${name}'` }));
  commands.push({ name: 'review6', command: 'node --test tests/w11/review6.test.cjs' });
  fs.mkdirSync(output, { recursive: true });
  const previous = fs.existsSync(path.join(output, 'summary.json')) ? JSON.parse(fs.readFileSync(path.join(output, 'summary.json'))) : [];
  const results = [];
  for (const { name, command } of commands) {
    const logfile = path.join(output, name.replaceAll(':', '-') + '.log');
    let log, exit;
    if (parseOnly === '--parse-only') { log = fs.readFileSync(logfile, 'utf8'); exit = previous.find(row => row.name === name)?.exit; }
    else {
      const run = spawnSync('pwsh', ['-NoProfile', '-Command', command], { cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 20 * 1024 * 1024 });
      log = (run.stdout || '') + (run.stderr || ''); exit = run.status;
      if (run.error) log += '\n' + run.error.message;
      fs.writeFileSync(logfile, log);
    }
    const result = summarize(name, log, exit); results.push(result);
    fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
  }
}
if (require.main === module) main();
module.exports = { summarize };
