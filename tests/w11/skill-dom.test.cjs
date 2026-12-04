const test = require('node:test');
const assert = require('node:assert/strict');
const { createDocument, parseFixture } = require('../helpers/skill-dom.cjs');
// Scenario: trusted fixture attributes and text are parsed, selected and moved.
// Purpose: validate selectors, browser move semantics, serialization and events.
test('UnitT10_minimalDomMovesExistingNodesAndSerializesExactly', () => {
  const document = createDocument(), root = document.createElement('main'); document.body.append(root);
  parseFixture(document, '<div id="x" class="a b"><span style="color: rgb(226,199,126);">1</span><br> tail</div>', root);
  const div = root.querySelector('#x'), span = div.querySelector('span');
  assert.equal(document.querySelectorAll('main div.a.b > span[style]').length, 1);
  assert.equal(div.querySelectorAll(':scope > span').length, 1);
  assert.equal(span.closest('main'), root); assert.equal(span.isConnected, true);
  let calls = 0; span.addEventListener('click', () => calls++);
  const before = div.outerHTML, nodes = [...div.childNodes]; div.append(span);
  assert.equal(div.children.length, 2); assert.equal(div.childNodes.at(-1), span); span.fire('click'); assert.equal(calls, 1);
  div.replaceChildren(...nodes); assert.equal(div.outerHTML, before);
  span.remove(); assert.equal(span.isConnected, false);
  assert.throws(() => { div.innerHTML = '<script>'; });
});
// Scenario: character, child and filtered attribute mutations are observed and drained.
// Purpose: make observer-loop and SPA tests rely on queued mutation delivery.
test('UnitT20_minimalDomObserverQueuesDrainsAndDisconnects', async () => {
  const document = createDocument(), root = document.body, records = [];
  const observer = new document.defaultView.MutationObserver(batch => records.push(...batch));
  observer.observe(root, { childList: true, characterData: true, attributes: true, attributeFilter: ['class'], subtree: true });
  const element = document.createElement('span'); root.append(element); element.textContent = '1';
  assert.equal(observer.takeRecords().length, 2);
  element.childNodes[0].nodeValue = '2'; element.setAttribute('style', 'color:red'); element.className = 'x';
  await Promise.resolve(); assert.deepEqual(records.map(r => r.type), ['characterData', 'attributes']);
  observer.disconnect(); element.remove(); await Promise.resolve(); assert.equal(records.length, 2);
});
