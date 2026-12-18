const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshot } = require('../helpers/source-data-display.cjs');
const presentation = require('../../extension/shared/presentation.js');
const { createDomController } = require('../../extension/shared/dom-controller.js');

const tick = () => new Promise(resolve => setImmediate(resolve));

// Builds an /abilities list: `count` cards, the ones in `offscreen` are below the viewport,
// and the names in `rejected` have no unique exact match in the dataset.
function abilityList({ count, offscreen, rejected }) {
  const data = snapshot();
  const model = presentation.buildSkillViewModels(data)[0];
  const models = Array.from({ length: count }, (_, index) => ({ ...model, nativeName: `Skill ${index}` }));
  const byName = new Map(models.map((entry, index) => [entry.nativeName, index]));
  const reads = [];
  const view = {
    innerWidth: 100, innerHeight: 100, addEventListener() {}, removeEventListener() {},
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} }
  };
  const slots = models.map((_, index) => ({
    anchor: {
      isConnected: true,
      getBoundingClientRect() {
        const top = offscreen.has(index) ? 500 + index * 30 : 10;
        return { top, bottom: top + 20, left: 10, right: 30 };
      }
    },
    identityKey: index,
    nameElement: { contains: () => true },
    descriptionElement: { contains: () => true }
  }));
  const document = { location: { pathname: '/abilities' }, defaultView: view, querySelectorAll: () => [] };
  const adapter = {
    selectedPatchLabel: () => ({ status: 'absent' }),
    collectSkillSlots: () => slots,
    collectWeaponSlots: () => [],
    observe: slot => ({ structure: 'gameslantern-ability-card-v1', name: models[slot.identityKey].nativeName, description: model.nativeDescription }),
    applySkill: slot => ({ anchor: slot.anchor, identityKey: slot.identityKey,
      changes: [{ node: { isConnected: true, nodeValue: 'zh' }, writtenValue: 'zh' }] }),
    restore() {}
  };
  const releaseResolver = {
    initialize: async () => ({ status: 'ready', identity: data.identity }),
    async findSkill(observation) {
      const index = byName.get(observation.name);
      reads.push(index);
      return rejected.has(index) ? null : models[index];
    },
    findWeapon: async () => null
  };
  const controller = createDomController({ document, adapter, releaseResolver });
  return { controller, reads };
}

function counts(state) {
  return { candidateCount: state.candidateCount, appliedCount: state.appliedCount,
    unmatchedCount: state.unmatchedCount, pendingCount: state.pendingCount ?? null };
}

// Scenario: the abilities list has 13 cards; 8 are on screen (one has no unique match) and 5 are not yet scrolled into view.
// Purpose: cards that were never compared must be reported as pending, not as failed matches.
test('SYP829_T60_尚未捲入視窗的卡片不計為比對失敗', async () => {
  const offscreen = new Set([8, 9, 10, 11, 12]);
  const h = abilityList({ count: 13, offscreen, rejected: new Set([3]) });
  try {
    await h.controller.start();
    await tick();
    assert.deepEqual([...h.reads].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(counts(h.controller.getState()),
      { candidateCount: 13, appliedCount: 7, unmatchedCount: 1, pendingCount: 5 });

    // When the remaining cards scroll into view, they are compared and leave the pending bucket.
    offscreen.clear();
    await h.controller.scan();
    await tick();
    assert.deepEqual(counts(h.controller.getState()),
      { candidateCount: 13, appliedCount: 12, unmatchedCount: 1, pendingCount: 0 });
  } finally {
    h.controller.dispose();
  }
});

// Scenario: every on-screen card matches and the rest of a long list is below the fold.
// Purpose: a fully successful first screen must not report "比對不到".
test('SYP829_T70_首屏全部成功時不顯示比對失敗', async () => {
  const offscreen = new Set(Array.from({ length: 12 }, (_, index) => index + 4));
  const h = abilityList({ count: 16, offscreen, rejected: new Set() });
  try {
    await h.controller.start();
    await tick();
    const state = h.controller.getState();
    assert.equal(state.appliedCount, 4);
    assert.equal(state.unmatchedCount, 0);
    assert.equal(state.pendingCount, 12);
  } finally {
    h.controller.dispose();
  }
});
