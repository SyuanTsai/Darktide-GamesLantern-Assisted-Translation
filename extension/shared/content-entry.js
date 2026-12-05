(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(
    commonJs ? require('./native-identity.js') : root.W11NativeIdentity,
    commonJs ? require('./client.js') : root.W10SharedClient,
    commonJs ? require('./dom-controller.js') : root.W11DomController,
    commonJs ? require('./dom-adapter.js') : root.W11DomAdapter,
    commonJs ? require('./presentation.js') : root.W11Presentation,
    commonJs ? require('./production-dataset.js') : root.W16ProductionDataset
  );
  if (commonJs) module.exports = api;
  root.W11ContentEntry = api;
  if (!commonJs && root.document && root.chrome && root.chrome.runtime) {
    try { root.__W11_CONTENT_ENTRY_INSTANCE__ = api.startPage(root); } catch (_) { /* Unknown pages stay native. */ }
  }
})(typeof globalThis === 'object' ? globalThis : this, function (identityApi, clientApi, controllerApi,
  adapterApi, presentationApi, productionDatasetApi) {
  'use strict';

  const GAME_ORIGIN = 'https://darktide.gameslantern.com';
  const OWNED_ATTRIBUTE = 'data-w11-owned';
  const SUPPORTED_PATH = /^\/(?:build-editor|abilities(?:\/[a-z0-9-]+)?|weapon-blessing-traits|weapons(?:\/[a-z0-9-]+){1,2})\/?$/i;
  const PATCH_CHANGED_EVIDENCE = Object.freeze({
    'unknown-identity': '身分驗證失敗：目前沒有可信的本機資料身分，保留原站內容。',
    'native-evidence-error': '身分驗證失敗：讀取原站內容時發生錯誤，保留原站內容。',
    'identity-resolution-error': '身分驗證失敗：核對本機資料時發生錯誤，保留原站內容。',
    'native-evidence-unavailable': '身分驗證失敗：缺少原站內容證據，保留原站內容。',
    'native-evidence-changed': '身分驗證失敗：核對期間原站內容已變更，保留原站內容。',
    'identity-changed': '遊戲身分已變更，已還原原站內容。',
    'patch-selection-changed': '原站選用的遊戲版本已變更，已還原原站內容。',
    'patch-selection-ambiguous': '無法確認原站選用的遊戲版本，保留原站內容。',
    'no-matching-presentation': '目前沒有與本機資料精確相符的項目，保留原站內容。',
    disabled: '已切回原站內容。',
    disposed: '已切回原站內容。'
  });

  function isSupportedPage(location) {
    return !!location && location.origin === GAME_ORIGIN
      && typeof location.pathname === 'string' && SUPPORTED_PATH.test(location.pathname);
  }

  function exactKeys(value, expected, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(label + ' must be an object');
    const keys = Object.keys(value).sort();
    const allowed = [...expected].sort();
    if (keys.length !== allowed.length || keys.some((key, index) => key !== allowed[index])) {
      throw new TypeError(label + ' must contain exactly: ' + allowed.join(', '));
    }
  }

  function normalizePatch(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('native patch result is invalid');
    if (patch.status === 'selected') {
      exactKeys(patch, ['status', 'label'], 'native selected patch');
      if (typeof patch.label !== 'string' || !patch.label.trim()) throw new TypeError('native patch label is invalid');
      return { status: 'selected', label: patch.label };
    }
    exactKeys(patch, ['status'], 'native patch result');
    if (!['absent', 'ambiguous'].includes(patch.status)) throw new TypeError('native patch status is invalid');
    return { status: patch.status };
  }

  function normalizeSkillObservation(observation) {
    exactKeys(observation, ['structure', 'name', 'description', ...(observation.gameslanternId === undefined ? [] : ['gameslanternId'])], 'native ability observation');
    if (observation.gameslanternId !== undefined && (typeof observation.gameslanternId !== 'string' || !observation.gameslanternId)) throw new TypeError('invalid observed ID');
    if (!['gameslantern-ability-card-v1', 'gameslantern-ability-detail-v1'].includes(observation.structure)
      || typeof observation.name !== 'string' || !observation.name.trim()
      || typeof observation.description !== 'string' || !observation.description.trim()) {
      throw new TypeError('native ability observation is incomplete');
    }
    return { structure: observation.structure, name: observation.name, description: observation.description, ...(observation.gameslanternId === undefined ? {} : {gameslanternId: observation.gameslanternId}) };
  }

  function normalizeWeaponObservation(observation) {
    exactKeys(observation, ['structure', 'href', 'title', 'mirrorTitle', 'imageAlt', 'imageSrc', ...(observation.gameslanternId === undefined ? [] : ['gameslanternId'])], 'native weapon observation');
    if (observation.gameslanternId !== undefined && (typeof observation.gameslanternId !== 'string' || !observation.gameslanternId)) throw new TypeError('invalid observed ID');
    if (observation.structure !== 'gameslantern-weapon-detail-v1' || typeof observation.href !== 'string'
      || typeof observation.title !== 'string' || typeof observation.mirrorTitle !== 'string'
      || observation.imageAlt !== 'Header Image' || typeof observation.imageSrc !== 'string') {
      throw new TypeError('native weapon observation is incomplete');
    }
    const page = new URL(observation.href);
    const image = new URL(observation.imageSrc, page.origin);
    if (page.protocol !== 'https:' || page.hostname !== 'darktide.gameslantern.com' || page.port
      || page.username || page.password || page.search || page.hash
      || !/^\/weapons\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(page.pathname)
      || image.protocol !== 'https:' || !['darktide.gameslantern.com', 'gameslantern.com'].includes(image.hostname)
      || image.port || image.username || image.password || image.search || image.hash
      || !image.pathname.startsWith('/storage/sites/darktide/weapons/')) {
      throw new TypeError('native weapon observation escaped its supported page or image shape');
    }
    return { structure: observation.structure, route: page.pathname, title: observation.title,
      mirrorTitle: observation.mirrorTitle, imageAlt: observation.imageAlt, imagePath: image.pathname, ...(observation.gameslanternId === undefined ? {} : {gameslanternId: observation.gameslanternId}) };
  }

  function utf8Bytes(value) {
    return new TextEncoder().encode(JSON.stringify(value));
  }

  function serializeNativeSnapshot(input = {}) {
    exactKeys(input, ['pathname', 'patch', 'skills', 'weapons'], 'native snapshot evidence');
    const { pathname, patch, skills, weapons } = input;
    if (typeof pathname !== 'string' || !SUPPORTED_PATH.test(pathname)
      || !Array.isArray(skills) || !Array.isArray(weapons)) throw new TypeError('native snapshot evidence is invalid');
    return utf8Bytes({ schemaVersion: 'w11-native-dom-evidence/1', pathname,
      patch: normalizePatch(patch),
      skills: skills.map(normalizeSkillObservation),
      weapons: weapons.map(normalizeWeaponObservation) });
  }

  function collectNativeSnapshot(document, adapter) {
    const patch = normalizePatch(adapter.selectedPatchLabel(document));
    const skills = adapter.collectSkillSlots(document).map((slot) => adapter.observe(slot));
    const weapons = adapter.collectWeaponSlots(document).map((slot) => adapter.observeWeapon(slot));
    return { pathname: document.location.pathname, patch, skills, weapons };
  }

  function createNativeEvidenceProvider({ document = globalThis.document, adapter } = {}) {
    if (!document || !document.location || !adapter
      || typeof adapter.selectedPatchLabel !== 'function'
      || typeof adapter.collectSkillSlots !== 'function' || typeof adapter.observe !== 'function'
      || typeof adapter.collectWeaponSlots !== 'function' || typeof adapter.observeWeapon !== 'function') {
      throw new TypeError('native evidence provider dependencies are invalid');
    }
    let pinned = null;
    let pinnedPath = null;
    let pinnedPatch = null;
    let pinnedIdentity = null;

    function currentBytes() {
      const pathname = document.location.pathname;
      const patch = normalizePatch(adapter.selectedPatchLabel(document));
      if (pinned && (pathname !== pinnedPath || JSON.stringify(patch) !== pinnedPatch)) {
        return serializeNativeSnapshot({ pathname, patch, skills: [], weapons: [] });
      }
      if (pinned) return pinned.slice();
      return serializeNativeSnapshot(collectNativeSnapshot(document, adapter));
    }

    function equalBytes(left, right) {
      if (left.byteLength !== right.byteLength) return false;
      for (let index = 0; index < left.byteLength; index += 1) {
        if (left[index] !== right[index]) return false;
      }
      return true;
    }

    const getNativeSnapshotBytes = function getNativeSnapshotBytes() {
      return currentBytes();
    };
    Object.defineProperty(getNativeSnapshotBytes, 'pin', {
      value(verifiedBytes, identity) {
        if (!(verifiedBytes instanceof Uint8Array)) return false;
        let verified, patch;
        try {
          verified = JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(verifiedBytes));
          patch = JSON.stringify(normalizePatch(adapter.selectedPatchLabel(document)));
        } catch (_) { return false; }
        // Tooltip observations are transient. Only route, patch and the verified
        // dataset identity belong to the pin; every live slot is still exact-matched.
        if (verified.pathname !== document.location.pathname || JSON.stringify(verified.patch) !== patch) return false;
        if (pinned) return verified.pathname === pinnedPath && patch === pinnedPatch
          && (pinnedIdentity ? identity && ['schemaVersion','gameVersion','sourceCommit','textBatch']
            .every(key => identity[key] === pinnedIdentity[key]) : equalBytes(pinned, verifiedBytes));
        pinned = verifiedBytes.slice();
        pinnedPath = verified.pathname;
        pinnedPatch = patch;
        pinnedIdentity = identity ? Object.freeze({ ...identity }) : null;
        return true;
      }
    });
    return getNativeSnapshotBytes;
  }

  function identityText(identity) {
    return identity.gameVersion;
  }

  function stateText(state, lastClientResult) {
    if (state?.reason === 'snapshot-loading') return '資料載入中…';
    if (state?.reason === 'snapshot-load-failed') return '資料載入失敗；' + clientApi.getStatusText(lastClientResult)
      + ' 請按「啟用繁體」重試。';
    if (state?.reason === 'no-matching-presentation' || state?.status === 'ready') {
      if (state.candidateCount === 0) return '本頁沒有可翻項目，保留原站內容。';
      if (lastClientResult && lastClientResult.status !== 'ready') {
        return '資料尚未載入；' + clientApi.getStatusText(lastClientResult);
      }
      if (state.unmatchedCount > 0) return '提示框／卡片比對不到（' + state.unmatchedCount + ' 處保留原文）；只套用與本機資料唯一精確相符的項目。';
    }
    if (state && state.reason && PATCH_CHANGED_EVIDENCE[state.reason]) return PATCH_CHANGED_EVIDENCE[state.reason];
    if (state && state.status === 'ready' && lastClientResult && lastClientResult.status === 'ready') {
      if (lastClientResult.snapshot?.identity || lastClientResult.identity) {
        return '只翻譯與資料逐項相符的原文。';
      }
      return lastClientResult.statusText || clientApi.getStatusText(lastClientResult);
    }
    return clientApi.getStatusText({ status: 'original', reason: state && state.reason || 'unknown-identity' });
  }

  function createControls(document, runtime) {
    const controls = document.createElement('aside');
    controls.setAttribute(OWNED_ATTRIBUTE, 'controls');
    controls.className = 'w11-extension-controls';
    controls.setAttribute('aria-label', '繁體翻譯控制');
    const supportsPopover = typeof controls.showPopover === 'function';
    if (supportsPopover) controls.setAttribute('popover', 'manual');
    const actions = document.createElement('div');
    actions.className = 'w11-extension-control-actions';
    const enable = document.createElement('button');
    enable.type = 'button';
    enable.textContent = '啟用繁體';
    const original = document.createElement('button');
    original.type = 'button';
    original.textContent = '切回原文';
    const status = document.createElement('p');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('role', 'status');
    status.textContent = '正在確認本機資料…';
    const information = document.createElement('p');
    information.className = 'w11-extension-control-information';
    const extensionVersion = document.createElement('span');
    extensionVersion.setAttribute('data-w11-extension-version', '');
    let version = '未知';
    try { version = runtime.getManifest().version || version; } catch (_) { /* Test/invalid runtimes remain explicit. */ }
    extensionVersion.textContent = '擴充功能 v' + version;
    const dataVersion = document.createElement('span');
    dataVersion.setAttribute('data-w11-data-version', '');
    dataVersion.textContent = '資料：尚未載入';
    const appliedCount = document.createElement('span');
    appliedCount.setAttribute('data-w11-applied-count', '');
    appliedCount.textContent = '本頁已辨識 0 處';
    information.append(extensionVersion, dataVersion, appliedCount);
    actions.append(enable, original);
    controls.append(information, actions, status);
    (document.body || document.documentElement).append(controls);
    if (supportsPopover) {
      try {
        controls.showPopover();
      } catch (_) {
        controls.removeAttribute('popover');
      }
    }
    return { controls, enable, original, status, dataVersion, appliedCount };
  }

  function startPage(pageRoot, { legacyFixture = false } = {}) {
    if (!pageRoot || !pageRoot.document || !isSupportedPage(pageRoot.location)
      || !pageRoot.chrome || !pageRoot.chrome.runtime) return null;
    if (!identityApi || !clientApi || !controllerApi || !adapterApi || !presentationApi) return null;
    const document = pageRoot.document;
    const adapter = adapterApi.createDomAdapter({ document });
    const evidenceProvider = createNativeEvidenceProvider({ document, adapter });
    const registry = pageRoot.W11TestProofRegistry;
    const proofs = registry && Array.isArray(registry.proofs) ? registry.proofs : [];
    const testProofMode = !!(registry && Array.isArray(registry.proofs));
    const useRelease = !legacyFixture && !testProofMode;
    const runtime = pageRoot.chrome.runtime;
    let rawClient = useRelease ? null : clientApi.createW10Client({ runtime, location: pageRoot.location });
    const releaseClient = useRelease ? clientApi.createReleaseClient({ runtime, cryptoApi: pageRoot.crypto }) : null;
    const dataset = useRelease ? productionDatasetApi.createReleaseDatasetResolver({ client: releaseClient, presentationApi }) : null;
    const releaseResolver = dataset && Object.freeze({ ...dataset, async initialize(domain, options) {
      const result = await dataset.initialize(domain, options);
      if (result?.status === 'ready' || lastClientResult?.status !== 'ready') lastClientResult = result;
      if (!disposed) renderStatus(currentState);
      return result;
    } });
    const identityResolver = releaseResolver || (!testProofMode
      ? productionDatasetApi.createProductionDatasetResolver({
        loadSnapshot: () => loadClient(),
        presentationApi
      })
      : identityApi.createNativeIdentityResolver({ proofs, cryptoApi: pageRoot.crypto }));
    let lastClientResult = null;
    let controller = null;
    let currentState = { status: 'original', reason: 'unknown-identity' };
    let blessingReader = null;
    let blessingReaderSnapshot = null;
    let blessingReaderIndependent = false;
    let readerSnapshot = null;
    let readerLoadPromise = null;
    let readerLoadAttempted = false;
    let readerLoadGeneration = 0;
    let readerSuspended = false;
    let userEnabledIntent = true;
    let disposed = false;
    const ui = createControls(document, pageRoot.chrome.runtime);

    function clearBlessingReader() {
      if (blessingReader) blessingReader.dispose();
      blessingReader = null;
      blessingReaderSnapshot = null;
      if (blessingReaderIndependent) ui.controls.classList.remove('w11-extension-controls-with-reader');
      blessingReaderIndependent = false;
    }

    function readerRouteIsSupported() {
      return /^\/weapon-blessing-traits\/?$/i.test(pageRoot.location.pathname);
    }

    function canShowIndependentReader() {
      return !disposed && !readerSuspended && userEnabledIntent && readerRouteIsSupported()
        && !testProofMode && (releaseResolver || typeof identityResolver.loadPinnedSnapshotForReading === 'function');
    }

    function appendBlessingReader(snapshot, independent) {
      let models;
      try { models = releaseResolver ? releaseResolver.getBlessingOptions() : presentationApi.buildBlessingViewModels(snapshot, {}); }
      catch (_) { models = []; }
      if (!Array.isArray(models) || models.length === 0) return;
      try {
        blessingReader = adapter.createBlessingReader(models, releaseResolver?.getBlessingModels);
        blessingReaderSnapshot = snapshot;
        if (independent) {
          blessingReaderIndependent = true;
          ui.controls.classList.add('w11-extension-controls-with-reader');
          const note = document.createElement('p');
          note.setAttribute('data-w11-blessing-reader-source', '');
          note.textContent = '獨立閱讀器，未驗證此頁原生祝福或階級適用性。';
          blessingReader.element.insertBefore(note, blessingReader.element.children[1] || null);
        }
        (independent ? ui.controls : (document.body || document.documentElement)).append(blessingReader.element);
      } catch (_) {
        clearBlessingReader();
      }
    }

    function invalidateIndependentReader() {
      readerLoadGeneration += 1;
      readerLoadPromise = null;
      clearBlessingReader();
    }

    function syncBlessingReader(state) {
      if (!testProofMode) {
        if (!canShowIndependentReader()) {
          if (blessingReader || readerLoadPromise) invalidateIndependentReader();
          return;
        }
        if (blessingReader && blessingReaderSnapshot === readerSnapshot) return;
        if (readerSnapshot) {
          clearBlessingReader();
          appendBlessingReader(readerSnapshot, true);
          return;
        }
        if (readerLoadPromise) return;
        if (readerLoadAttempted) return;
        const generation = ++readerLoadGeneration;
        const pending = Promise.resolve().then(async () => {
          if (!releaseResolver) return identityResolver.loadPinnedSnapshotForReading();
          const result = await releaseResolver.initialize('blessings');
          return result?.status === 'ready' ? result : null;
        });
        readerLoadPromise = pending;
        pending.then((snapshot) => {
          if (readerLoadPromise === pending) readerLoadPromise = null;
          if (generation !== readerLoadGeneration) return;
          readerLoadAttempted = true;
          if (!snapshot || !canShowIndependentReader()) return;
          readerSnapshot = snapshot;
          appendBlessingReader(snapshot, true);
          renderInformation();
        }, () => {
          if (readerLoadPromise === pending) {
            readerLoadPromise = null;
            readerLoadAttempted = true;
          }
        });
        return;
      }

      const shouldShow = pageRoot.location.pathname === '/weapon-blessing-traits'
        && state && state.status === 'ready' && lastClientResult && lastClientResult.status === 'ready'
        && lastClientResult.snapshot;
      if (!shouldShow) {
        clearBlessingReader();
        return;
      }
      if (blessingReader && blessingReaderSnapshot === lastClientResult.snapshot) return;
      clearBlessingReader();
      appendBlessingReader(lastClientResult.snapshot, false);
    }

    function renderInformation() {
      const identity = lastClientResult?.identity || readerSnapshot?.identity;
      const dataText = identity ? '資料 ' + identityText(identity) : '資料：尚未載入';
      const countText = '本頁已辨識 ' + (currentState.appliedCount || 0) + ' 處';
      if (ui.dataVersion.textContent !== dataText) ui.dataVersion.textContent = dataText;
      if (ui.appliedCount.textContent !== countText) ui.appliedCount.textContent = countText;
    }

    function renderStatus(state = currentState) {
      currentState = state;
      const text = stateText(state, lastClientResult);
      if (ui.status.textContent !== text) ui.status.textContent = text;
      const status = state.status || 'original';
      if (ui.controls.dataset.status !== status) ui.controls.dataset.status = status;
      renderInformation();
      syncBlessingReader(state);
    }

    async function loadClient(options) {
      // The resolver calls again only after an explicit retry of a failed load.
      // Successful document sessions remain pinned and are always reused.
      if (lastClientResult && lastClientResult.status !== 'ready') {
        rawClient = clientApi.createW10Client({ runtime, location: pageRoot.location });
      }
      lastClientResult = await rawClient.initialize(options);
      if (lastClientResult?.status === 'ready' && !readerSnapshot) readerLoadAttempted = false;
      renderStatus(currentState);
      return lastClientResult;
    }

    const client = Object.freeze({
      async initialize(identity, options) {
        return loadClient(options);
      }
    });

    controller = controllerApi.createDomController({
      document,
      root: document,
      ...(releaseResolver ? { releaseResolver } : { identityResolver, getNativeSnapshotBytes: evidenceProvider, client }),
      adapter,
      onStatus: renderStatus
    });
    const onEnable = () => {
      if (!readerSnapshot) readerLoadAttempted = false;
      userEnabledIntent = true;
      readerSuspended = false;
      void controller.setEnabled(true);
      syncBlessingReader(currentState);
    };
    const onOriginal = () => {
      userEnabledIntent = false;
      invalidateIndependentReader();
      void controller.setEnabled(false);
    };
    const onPageHide = (event) => {
      if (event && event.persisted) {
        readerSuspended = true;
        invalidateIndependentReader();
        void controller.setEnabled(false);
        return;
      }
      dispose();
    };
    const onPageShow = (event) => {
      if (event && event.persisted) {
        readerSuspended = false;
        if (userEnabledIntent) {
          syncBlessingReader(currentState);
          void controller.setEnabled(true);
        }
      }
    };
    const onReaderRouteChange = () => syncBlessingReader(currentState);
    ui.enable.addEventListener('click', onEnable);
    ui.original.addEventListener('click', onOriginal);
    pageRoot.addEventListener('pagehide', onPageHide);
    pageRoot.addEventListener('pageshow', onPageShow);
    pageRoot.addEventListener('popstate', onReaderRouteChange);
    pageRoot.addEventListener('hashchange', onReaderRouteChange);
    const startPromise = controller.start().catch(() => renderStatus({ status: 'original', reason: 'worker-unavailable' }));
    syncBlessingReader(currentState);

    function dispose() {
      if (disposed) return;
      disposed = true;
      readerLoadGeneration += 1;
      readerLoadPromise = null;
      readerSnapshot = null;
      readerLoadAttempted = false;
      controller.dispose();
      clearBlessingReader();
      ui.enable.removeEventListener('click', onEnable);
      ui.original.removeEventListener('click', onOriginal);
      pageRoot.removeEventListener('pagehide', onPageHide);
      pageRoot.removeEventListener('pageshow', onPageShow);
      pageRoot.removeEventListener('popstate', onReaderRouteChange);
      pageRoot.removeEventListener('hashchange', onReaderRouteChange);
      if (ui.controls.parentNode) ui.controls.parentNode.removeChild(ui.controls);
    }

    return Object.freeze({ controller, adapter, identityResolver, evidenceProvider, startPromise,
      controls: ui.controls, dispose });
  }

  return Object.freeze({ createNativeEvidenceProvider, isSupportedPage, serializeNativeSnapshot, startPage, identityText, stateText });
});
