(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(
    commonJs ? require('./native-identity.js') : root.W11NativeIdentity,
    commonJs ? require('./presentation.js') : root.W11Presentation,
    commonJs ? require('./dom-adapter.js') : root.W11DomAdapter
  );
  if (commonJs) module.exports = api;
  root.W11DomController = api;
})(typeof globalThis === 'object' ? globalThis : this, function (identityApi, presentationApi, adapterApi) {
  'use strict';

  function sameIdentity(left, right) {
    return !!left && !!right && ['schemaVersion','gameVersion','sourceCommit','textBatch'].every(k => left[k] === right[k]);
  }

  function copyIdentity(value) {
    return value ? Object.freeze({ ...value }) : null;
  }

  function isOwnedChange(record) {
    if (record.type === 'characterData') {
      return !!(record.target.parentElement && record.target.parentElement.closest('[data-w11-owned]'));
    }
    if (record.type === 'attributes') {
      return !!(record.target && record.target.closest && record.target.closest('[data-w11-owned]'));
    }
    if (record.type !== 'childList') return false;
    if (record.target && record.target.nodeType === 1
      && (record.target.hasAttribute('data-w11-owned') || !!record.target.closest('[data-w11-owned]'))) return true;
    const changed = [...record.addedNodes, ...record.removedNodes];
    return changed.length > 0 && changed.every((node) => node.nodeType === 1
      ? node.hasAttribute('data-w11-owned') || !!node.closest('[data-w11-owned]')
      : node.parentElement && node.parentElement.closest('[data-w11-owned]'));
  }

  function createDomController({ document = globalThis.document, root = document, identityResolver,
    getNativeSnapshotBytes = () => null, client, adapter, releaseResolver,
    buildViewModels = presentationApi.buildSkillViewModels,
    buildWeaponFamilyViewModels = presentationApi.buildWeaponFamilyViewModels,
    onStatus = () => {} } = {}) {
    if (!document || !root || typeof root.querySelectorAll !== 'function') throw new TypeError('a document and scan root are required');
    if (!releaseResolver && (!identityResolver || typeof identityResolver.resolve !== 'function')) throw new TypeError('a native identity resolver is required');
    if (!releaseResolver && (!client || typeof client.initialize !== 'function')) throw new TypeError('a W10 document-pinned client is required');
    if (typeof getNativeSnapshotBytes !== 'function' || typeof buildViewModels !== 'function'
      || typeof buildWeaponFamilyViewModels !== 'function'
      || typeof onStatus !== 'function') {
      throw new TypeError('DOM controller dependencies are invalid');
    }
    if (releaseResolver && (typeof releaseResolver.initialize !== 'function' || typeof releaseResolver.findSkill !== 'function' || typeof releaseResolver.findWeapon !== 'function')) throw new TypeError('release resolver dependencies are invalid');
    const dom = adapter || adapterApi.createDomAdapter({ document });
    const view = document.defaultView;
    const records = new Map();
    const blockedSlots = new WeakMap();
    let releaseRoute = null;
    let releasePatch = null;
    let releaseEpoch = 0;
    let activeReleaseReads = 0;
    const releaseReadQueue = [];
    let intersectionObserver = null;
    const observedAnchors = new Set();
    let currentIdentity = null;
    let pinnedSnapshot = null;
    let models = [];
    let weaponFamilies = [];
    let observer = null;
    let patchObserver = null;
    let observedPatchRegion = null;
    let scanPromise = null;
    let scanAgain = false;
    let enabled = true;
    let disposed = false;
    let stopped = false;
    let monitoring = false;
    let lifecycleGeneration = 0;
    let candidateCount = 0;
    let state = { status: 'original', reason: 'unknown-identity', identity: null };

    function setState(status, reason, identity = currentIdentity) {
      const appliedCount = [...records.values()].filter(record => record.anchor?.isConnected
        && record.appliedTranslation === true).length;
      state = { status, reason: reason || null, identity: copyIdentity(identity), candidateCount, stopped,
        appliedCount, unmatchedCount: Math.max(0, candidateCount - appliedCount) };
      try { onStatus(Object.freeze({ ...state })); } catch (_) { /* UI status listeners are optional. */ }
    }

    function mutatePresentation(action) {
      if (!observer) return action();
      const pending = observer.takeRecords();
      try { return action(); } finally {
        observer.takeRecords();
        if (pending.some((mutation) => !isOwnedChange(mutation))) {
          refreshPatchObserver();
          void scan();
        }
      }
    }

    function restoreAll() {
      mutatePresentation(() => dom.dismissTooltipDetails?.());
      for (const [anchor, record] of records) {
        mutatePresentation(() => dom.restore(record));
        records.delete(anchor);
      }
    }

    function detachMonitoring() {
      if (!monitoring) return;
      if (intersectionObserver) intersectionObserver.disconnect();
      intersectionObserver = null;
      observedAnchors.clear();
      if (observer) observer.disconnect();
      observer = null;
      if (patchObserver) patchObserver.disconnect();
      patchObserver = null;
      observedPatchRegion = null;
      if (view) {
        view.removeEventListener('popstate', onRouteChange);
        view.removeEventListener('hashchange', onRouteChange);
        view.removeEventListener('pageshow', onRouteChange);
      }
      monitoring = false;
    }

    function refreshPatchObserver() {
      if (!monitoring || !view || typeof view.MutationObserver !== 'function'
        || typeof dom.patchSelectionRegion !== 'function') return;
      const target = dom.patchSelectionRegion(document);
      if (target === observedPatchRegion) return;
      if (patchObserver) patchObserver.disconnect();
      patchObserver = null;
      observedPatchRegion = target || null;
      if (!target) return;
      patchObserver = new view.MutationObserver(() => { void scan(); });
      patchObserver.observe(target, { attributes: true, attributeFilter: ['class'], subtree: true });
    }

    function attachMonitoring() {
      if (monitoring || disposed || !enabled || stopped) return;
      if (view && typeof view.MutationObserver === 'function') {
        observer = new view.MutationObserver((mutations) => {
          if (mutations.some((mutation) => !isOwnedChange(mutation))) {
            refreshPatchObserver();
            void scan();
          }
        });
        observer.observe(root, { childList: true, characterData: true, attributes: true,
          attributeFilter: ['href', 'src', 'alt', 'contenteditable'], subtree: true });
      }
      if (view) {
        view.addEventListener('popstate', onRouteChange);
        view.addEventListener('hashchange', onRouteChange);
        view.addEventListener('pageshow', onRouteChange);
      }
      monitoring = true;
      if (releaseResolver && view && typeof view.IntersectionObserver === 'function') {
        intersectionObserver = new view.IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting && !records.has(entry.target))) void scan();
        });
      }
      refreshPatchObserver();
    }

    function canContinue(generation) {
      return !disposed && enabled && !stopped && generation === lifecycleGeneration;
    }

    function patchSelectionFailure(proof) {
      const patch = dom.selectedPatchLabel(document);
      if (patch.status === 'ambiguous') return 'patch-selection-ambiguous';
      if (patch.status === 'selected' && (!proof.patchLabel || patch.label !== proof.patchLabel)) {
        return 'patch-selection-changed';
      }
      return null;
    }

    function stopWithReason(reason) {
      lifecycleGeneration += 1;
      detachMonitoring();
      restoreAll();
      pinnedSnapshot = null;
      models = [];
      weaponFamilies = [];
      stopped = true;
      setState('original', reason, currentIdentity);
    }

    function reconcileRecords(slots) {
      const byAnchor = new Map(slots.map((slot) => [slot.anchor, slot]));
      for (const [anchor, record] of records) {
        const entry = byAnchor.get(anchor);
        const identityChanged = !!entry && record.identityKey !== undefined
          && record.identityKey !== entry.slot.identityKey;
        let sourceStillMatches = false;
        if (entry && !identityChanged && record.kind === 'skill' && record.model) {
          sourceStillMatches = presentationApi.matchesSkillObservation(record.model, dom.observe(entry.slot, record));
        } else if (entry && !identityChanged && record.kind === 'weapon' && record.mark) {
          sourceStillMatches = presentationApi.matchesWeaponObservation(record.mark, dom.observeWeapon(entry.slot, record));
        }
        const changed = record.changes.some((change) =>
          !change.node.isConnected || change.node.nodeValue !== change.writtenValue)
          || (typeof record.isCurrent === 'function' && !record.isCurrent());
        if (!entry || identityChanged || changed || !sourceStillMatches) {
          if (identityChanged) blockedSlots.set(anchor, record.identityKey);
          mutatePresentation(() => dom.restore(record, { preserveTooltip: anchor.isConnected === false }));
          records.delete(anchor);
        }
      }
      const blocked = new Set();
      for (const entry of slots) {
        const expectedIdentityKey = blockedSlots.get(entry.anchor);
        if (expectedIdentityKey === undefined) continue;
        if (entry.slot.identityKey === expectedIdentityKey) blockedSlots.delete(entry.anchor);
        else blocked.add(entry.anchor);
      }
      return blocked;
    }

    async function performScan() {
      if (disposed || !enabled || stopped) return;
      const generation = lifecycleGeneration;
      let evidence;
      let proof;
      let failureStage = 'native-evidence-error';
      try {
        // Include recognizable but unsupported shapes in the native-content count.
        // Counting never supplies evidence or makes a slot eligible for translation.
        candidateCount = new Set([
          ...root.querySelectorAll('a.flex.items-center.gap-2, #gameslantern-tooltip, #darktide-build-editor div.fixed.max-w-sm.w-full.pointer-events-none'),
          ...dom.collectSkillSlots(root).map(slot => slot.anchor),
          ...dom.collectWeaponSlots(root).map(slot => slot.heading)
        ]).size;
        evidence = await getNativeSnapshotBytes();
        if (!canContinue(generation)) return;
        if (!evidence) {
          if (currentIdentity) stopWithReason('identity-changed');
          else setState('original', 'native-evidence-unavailable', null);
          return;
        }
        if (typeof identityResolver.loadPinnedSnapshotForReading === 'function' && !pinnedSnapshot) {
          setState('original', 'snapshot-loading');
          let snapshot;
          try { snapshot = await identityResolver.loadPinnedSnapshotForReading(); } catch (_) { snapshot = null; }
          if (!canContinue(generation)) return;
          if (!snapshot) {
            stopWithReason('snapshot-load-failed');
            return;
          }
          // Warm the same cached models used by resolve and by the controller,
          // including on an empty editor before the first tooltip arrives.
          if (typeof identityResolver.getViewModels === 'function') identityResolver.getViewModels(snapshot);
        }
        failureStage = 'identity-resolution-error';
        proof = await identityResolver.resolve(evidence);
        if (!canContinue(generation)) return;
      } catch (_) {
        if (!canContinue(generation)) return;
        if (currentIdentity) stopWithReason(failureStage);
        else setState('original', failureStage, null);
        return;
      }
      if (!proof || proof.status !== 'verified' || !proof.identity) {
        if (currentIdentity) stopWithReason('identity-changed');
        else setState('original', proof && proof.reason === 'no-matching-presentation'
          ? (dom.selectedPatchLabel(document).status === 'ambiguous' ? 'patch-selection-ambiguous' : proof.reason)
          : 'unknown-identity', null);
        return;
      }

      const selectionFailure = patchSelectionFailure(proof);
      if (selectionFailure) {
        stopWithReason(selectionFailure);
        return;
      }
      if (currentIdentity && !sameIdentity(currentIdentity, proof.identity)) {
        stopWithReason('identity-changed');
        return;
      }
      if (typeof getNativeSnapshotBytes.pin === 'function' && !getNativeSnapshotBytes.pin(evidence, proof.identity)) {
        stopWithReason(currentIdentity ? 'identity-changed' : 'native-evidence-changed');
        return;
      }
      if (!currentIdentity) currentIdentity = copyIdentity(proof.identity);

      if (!pinnedSnapshot) {
        let result;
        try { result = await client.initialize(currentIdentity); } catch (_) { result = null; }
        if (!canContinue(generation)) return;
        const currentSelectionFailure = patchSelectionFailure(proof);
        if (currentSelectionFailure) {
          stopWithReason(currentSelectionFailure);
          return;
        }
        if (!result || result.status !== 'ready' || !result.snapshot
          || (result.identity && !sameIdentity(result.identity, currentIdentity))) {
          stopWithReason('no-compatible-data');
          return;
        }
        pinnedSnapshot = result.snapshot;
        const cached = typeof identityResolver.getViewModels === 'function' ? identityResolver.getViewModels(pinnedSnapshot) : null;
        try { models = cached ? cached.skills : buildViewModels(pinnedSnapshot); } catch (_) { models = []; }
        if (!Array.isArray(models)) models = [];
        try { weaponFamilies = cached ? cached.weaponFamilies : buildWeaponFamilyViewModels(pinnedSnapshot); } catch (_) { weaponFamilies = []; }
        if (!Array.isArray(weaponFamilies)) weaponFamilies = [];
      }

      const slots = [
        ...dom.collectSkillSlots(root).map((slot) => ({ kind: 'skill', slot, anchor: slot.anchor })),
        ...dom.collectWeaponSlots(root).map((slot) => ({ kind: 'weapon', slot, anchor: slot.heading }))
      ];
      // Loading can outlive several tooltip lifetimes. Count the current DOM.
      candidateCount = new Set([
        ...root.querySelectorAll('a.flex.items-center.gap-2, #gameslantern-tooltip, #darktide-build-editor div.fixed.max-w-sm.w-full.pointer-events-none'),
        ...slots.map(entry => entry.anchor)
      ]).size;
      const invalidated = reconcileRecords(slots);
      for (const entry of slots) {
        if (records.has(entry.anchor) || invalidated.has(entry.anchor)) continue;
        let record = null;
        if (entry.kind === 'skill') {
          const observation = dom.observe(entry.slot);
          const matches = presentationApi.findMatchingModels(models, observation, presentationApi.matchesSkillObservation);
          if (matches.length === 1) {
            record = mutatePresentation(() => dom.applySkill(entry.slot, matches[0]));
            if (record) {
              record.kind = 'skill'; record.model = matches[0];
              record.appliedTranslation = record.changes.some(change => entry.slot.nameElement.contains(change.node))
                && record.changes.some(change => entry.slot.descriptionElement.contains(change.node));
            }
          }
        } else {
          const observation = dom.observeWeapon(entry.slot);
          const candidates = weaponFamilies.flatMap((family) => family.marks.map((mark) => ({ family, mark })));
          const matchingMarks = presentationApi.findMatchingModels(candidates.map(row => row.mark), observation,
            presentationApi.matchesWeaponObservation);
          const matches = candidates.filter(row => matchingMarks.includes(row.mark));
          if (matches.length === 1) {
            record = mutatePresentation(() => dom.applyWeapon(entry.slot, matches[0].family, matches[0].mark, matches[0].family.marks));
            if (record) { record.kind = 'weapon'; record.mark = matches[0].mark; record.appliedTranslation = record.changes.length > 0; }
          }
        }
        if (record) records.set(entry.anchor, record);
      }
      const hasAppliedPresentation = records.size > 0;
      setState(hasAppliedPresentation ? 'ready' : 'original', hasAppliedPresentation ? null : 'no-matching-presentation', currentIdentity);
    }

    function releaseGuard() {
      const route = document.location && document.location.pathname || '';
      const patch = dom.selectedPatchLabel(document);
      if (patch.status === 'ambiguous') return 'patch-selection-ambiguous';
      if (releaseRoute !== null && route !== releaseRoute) return 'identity-changed';
      if (releasePatch !== null && JSON.stringify(patch) !== releasePatch) return 'patch-selection-changed';
      return null;
    }

    function readRelease(entry, observation, epoch, generation) {
      return new Promise(resolve => {
        releaseReadQueue.push({ entry, observation, epoch, generation, resolve });
        drainReleaseReads();
      });
    }

    function isReleaseSlotVisible(entry) {
      if (!intersectionObserver || typeof entry.anchor.getBoundingClientRect !== 'function') return true;
      const rect = entry.anchor.getBoundingClientRect();
      return rect.bottom > 0 && rect.right > 0 && rect.top < view.innerHeight && rect.left < view.innerWidth;
    }

    function drainReleaseReads() {
      while (activeReleaseReads < 4 && releaseReadQueue.length) {
        const job = releaseReadQueue.shift();
        if (!canContinue(job.generation) || job.epoch !== releaseEpoch || !isReleaseSlotVisible(job.entry)) {
          job.resolve(null);
          continue;
        }
        activeReleaseReads += 1;
        Promise.resolve().then(() => job.entry.kind === 'skill'
          ? releaseResolver.findSkill(job.observation) : releaseResolver.findWeapon(job.observation))
          .catch(() => null).then(job.resolve).finally(() => { activeReleaseReads -= 1; drainReleaseReads(); });
      }
    }

    async function performReleaseScan(epoch, generation) {
      const route = document.location && document.location.pathname || '';
      let failure = releaseGuard();
      if (failure) { stopWithReason(failure); return; }
      if (/^\/weapon-blessing-traits\/?$/i.test(route)) {
        setState('original', 'no-matching-presentation', currentIdentity);
        return;
      }
      const domain = /^\/weapons\//i.test(route) ? 'weapons' : 'skills';
      if (releaseRoute === null) {
        releaseRoute = route;
        const patch = dom.selectedPatchLabel(document);
        if (!/^\/build-editor\/?$/i.test(route) || patch.status === 'selected') releasePatch = JSON.stringify(patch);
      }
      let ready;
      try { ready = await releaseResolver.initialize(domain); } catch (_) { ready = null; }
      if (!canContinue(generation) || epoch !== releaseEpoch) return;
      failure = releaseGuard();
      if (failure) { stopWithReason(failure); return; }
      if (!ready || ready.status !== 'ready' || !ready.identity || (currentIdentity && !sameIdentity(currentIdentity, ready.identity))) {
        stopWithReason('no-compatible-data'); return;
      }
      currentIdentity = copyIdentity(ready.identity);
      if (/^\/build-editor\/?$/i.test(route) && releasePatch === null) {
        const patch = dom.selectedPatchLabel(document);
        if (patch.status !== 'selected') { setState('original', 'no-matching-presentation', currentIdentity); return; }
        releasePatch = JSON.stringify(patch);
      }
      const slots = [
        ...dom.collectSkillSlots(root).map(slot => ({ kind: 'skill', slot, anchor: slot.anchor })),
        ...dom.collectWeaponSlots(root).map(slot => ({ kind: 'weapon', slot, anchor: slot.heading }))
      ];
      candidateCount = new Set([...root.querySelectorAll('a.flex.items-center.gap-2, #gameslantern-tooltip, #darktide-build-editor div.fixed.max-w-sm.w-full.pointer-events-none'), ...slots.map(entry => entry.anchor)]).size;
      const invalidated = reconcileRecords(slots);
      if (intersectionObserver) {
        const currentAnchors = new Set(slots.map(entry => entry.anchor));
        for (const anchor of observedAnchors) {
          if (!currentAnchors.has(anchor)) { intersectionObserver.unobserve(anchor); observedAnchors.delete(anchor); }
        }
        for (const entry of slots) {
          if (!observedAnchors.has(entry.anchor)) { observedAnchors.add(entry.anchor); intersectionObserver.observe(entry.anchor); }
        }
      }
      await Promise.all(slots.filter(isReleaseSlotVisible).map(async entry => {
        if (records.has(entry.anchor) || invalidated.has(entry.anchor)) return;
        const observe = entry.kind === 'skill' ? dom.observe : dom.observeWeapon;
        const observation = observe(entry.slot);
        const original = JSON.stringify(observation);
        const originalIdentityKey = entry.slot.identityKey;
        const result = await readRelease(entry, observation, epoch, generation);
        if (!canContinue(generation) || epoch !== releaseEpoch) return;
        const currentFailure = releaseGuard();
        if (currentFailure) { stopWithReason(currentFailure); return; }
        if (!result || records.has(entry.anchor) || entry.anchor.isConnected === false
          || (typeof root.contains === 'function' && !root.contains(entry.anchor))) return;
        // Detail pages require a document-wide uniqueness check; ordinary card and
        // tooltip shapes can be revalidated in their immediate parent subtree.
        const scope = entry.kind === 'skill' && !entry.slot.detail && entry.anchor.parentElement
          && typeof entry.anchor.parentElement.querySelectorAll === 'function' ? entry.anchor.parentElement : root;
        const live = entry.kind === 'skill' ? dom.collectSkillSlots(scope) : dom.collectWeaponSlots(root);
        const current = live.find(slot => (entry.kind === 'skill' ? slot.anchor : slot.heading) === entry.anchor);
        if (!current || current.identityKey !== originalIdentityKey || JSON.stringify(observe(current)) !== original) return;
        let record = null;
        if (entry.kind === 'skill' && presentationApi.matchesSkillObservation(result, observation)) {
          record = mutatePresentation(() => dom.applySkill(current, result));
          if (record) { record.kind = 'skill'; record.model = result; record.appliedTranslation = record.changes.some(change => current.nameElement.contains(change.node)) && record.changes.some(change => current.descriptionElement.contains(change.node)); }
        } else if (entry.kind === 'weapon' && result.family && result.mark && presentationApi.matchesWeaponObservation(result.mark, observation)) {
          record = mutatePresentation(() => dom.applyWeapon(current, result.family, result.mark, result.family.marks));
          if (record) { record.kind = 'weapon'; record.mark = result.mark; record.appliedTranslation = record.changes.length > 0; }
        }
        if (record) records.set(entry.anchor, record);
        setState(records.size ? 'ready' : 'original', records.size ? null : 'no-matching-presentation', currentIdentity);
      }));
      if (!canContinue(generation) || epoch !== releaseEpoch) return;
      setState(records.size ? 'ready' : 'original', records.size ? null : 'no-matching-presentation', currentIdentity);
    }

    function scan() {
      if (releaseResolver) {
        if (disposed || !enabled || stopped) return Promise.resolve();
        return performReleaseScan(++releaseEpoch, lifecycleGeneration);
      }
      if (scanPromise) {
        scanAgain = true;
        return scanPromise;
      }
      scanPromise = (async () => {
        do {
          scanAgain = false;
          await performScan();
        } while (scanAgain && !disposed && enabled && !stopped);
      })().finally(() => {
        scanPromise = null;
        if (scanAgain && !disposed && enabled && !stopped) return scan();
      });
      return scanPromise;
    }

    function onRouteChange() { void scan(); }

    function start() {
      if (disposed) throw new Error('DOM controller has been disposed');
      attachMonitoring();
      return scan();
    }

    function setEnabled(value) {
      if (typeof value !== 'boolean') throw new TypeError('enabled state must be boolean');
      if (disposed) return Promise.resolve();
      const wasEnabled = enabled;
      enabled = value;
      if (!enabled) {
        lifecycleGeneration += 1;
        detachMonitoring();
        restoreAll();
        setState('original', 'disabled', currentIdentity);
        return Promise.resolve();
      }
      if (stopped || !wasEnabled) {
        stopped = false;
        releaseRoute = null;
        releasePatch = null;
      }
      if (identityResolver && typeof identityResolver.retryFailedSnapshot === 'function') identityResolver.retryFailedSnapshot();
      attachMonitoring();
      return scan();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      lifecycleGeneration += 1;
      detachMonitoring();
      restoreAll();
      pinnedSnapshot = null;
      models = [];
      setState('original', 'disposed', currentIdentity);
    }

    return Object.freeze({ start, scan, setEnabled, dispose,
      getState: () => Object.freeze({ ...state, identity: copyIdentity(state.identity) }) });
  }

  return Object.freeze({ createDomController });
});
