'use strict';
// Each mutation lives in a new external copy. The working tree is never patched.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname,'../..');
const cases = [
  ['pin-transient-observations','content-entry.js',
    "if (pinned) return verified.pathname", "if (!equalBytes(serializeNativeSnapshot(collectNativeSnapshot(document, adapter)), verifiedBytes)) return false;\n        if (pinned) return verified.pathname", 'tooltip-race.test.cjs','InterT10_'],
  ['stopped-latch','dom-controller.js','        stopped = false;','        stopped = true;', 'tooltip-race.test.cjs','InterT40_'],
  ['patch-selection','dom-controller.js',"const patch = dom.selectedPatchLabel(document);","return null;\n      const patch = dom.selectedPatchLabel(document);", 'dom-controller.test.cjs','UnitT10_'],
  ['unique-controller-match','dom-controller.js','if (matches.length === 1)', 'if (matches.length > 0)', 'build-tooltip.test.cjs','InterT66_'],
  ['unique-resolver-match','production-dataset.js','observation, presentation.matchesSkillObservation).length === 1','observation, presentation.matchesSkillObservation).length > 0', 'build-tooltip.test.cjs','InterT65_'],
  ['apply-exact-check','dom-adapter.js','|| !presentationApi.matchesSkillObservation(model, observe(slot))','|| false', 'build-tooltip.test.cjs','InterT67_'],
  ['restore-native-nodes','dom-adapter.js','if (descriptionChange && hasWrittenStructure(descriptionChange))','if (false && descriptionChange && hasWrittenStructure(descriptionChange))', 'build-tooltip.test.cjs','InterT50_'],
  ['final-safeText','view-model.js','return safeText(text) ? { text, parts, params: occurrences }','return true ? { text, parts, params: occurrences }', 'live-coverage.test.cjs','UnitT27_'],
  ['manifest-version-field','content-entry.js',"extensionVersion.textContent = '擴充功能 v' + version;","extensionVersion.textContent = '';", 'build-tooltip.test.cjs','InterT10_'],
  ['snapshot-model-cache','production-dataset.js','if (!viewModels.has(snapshot))','if (true)', 'tooltip-race.test.cjs','InterT80_']
];
function main() {
  const output = process.argv[2];
  if (!output || fs.existsSync(output)) throw Error('Supply a new external mutation directory');
  const resolved = path.resolve(output);
  assert.ok(!resolved.startsWith(root + path.sep));
  fs.mkdirSync(resolved,{recursive:true});
  const results = [];
  for (const [name,file,before,after,test,pattern] of cases) {
    const dir = path.join(resolved,name); fs.mkdirSync(dir);
    for (const part of ['extension','tests']) fs.cpSync(path.join(root,part),path.join(dir,part),{recursive:true});
    const target = path.join(dir,'extension/shared',file), original = fs.readFileSync(target,'utf8');
    assert.ok(original.includes(before), name + ' mutation target');
    fs.writeFileSync(target,original.replace(before,after));
    const run = spawnSync(process.execPath,['--test','--test-name-pattern='+pattern,'tests/w11/'+test],
      { cwd:dir,encoding:'utf8',timeout:60000,env:{...process.env,GLAT_BASELINE_ROOT:''} });
    const log = (run.stdout||'')+(run.stderr||''); fs.writeFileSync(path.join(resolved,name+'.log'),log);
    const failed = /(?:#|ℹ) fail [1-9]/.test(log), syntaxError = /SyntaxError/.test(log);
    results.push({ name, test, pattern, exit:run.status, detected:failed && !syntaxError });
    fs.writeFileSync(path.join(resolved,'summary.json'),JSON.stringify(results,null,2)+'\n');
    assert.equal(failed && !syntaxError,true,name+' must fail an assertion');
  }
  console.log(JSON.stringify(results));
}
if(require.main===module) main();
