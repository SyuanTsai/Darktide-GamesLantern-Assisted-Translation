'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const workerApi = require('../../extension/shared/service-worker.js');

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const GAME_ORIGIN = 'https://darktide.gameslantern.com';
const IDENTITY = Object.freeze({ untrusted: true });

// Scenario: Given trusted callers provide malformed release messages or foreign URLs.
// Purpose: Reject invalid envelopes before any coordinator or network operation.
test('UnitT05_ReleaseMessagesRejectUnsafePathsAndUnknownFields', () => {
  let calls = 0;
  const handler = workerApi.createMessageHandler({ runtime: { id: EXTENSION_ID }, coordinator: { getSnapshot() {} },
    releaseCoordinator: { getReleaseIndex() { calls++; }, getReleaseFile() { calls++; } } });
  for (const message of [
    { type: 'W10_GET_RELEASE_INDEX', domain: 'unknown' },
    { type: 'W10_GET_RELEASE_INDEX' },
    { type: 'W10_GET_RELEASE_INDEX', domain: 'skills', active: 1 },
    { type: 'W10_GET_RELEASE_INDEX', domain: 'skills', manual: 'true' },
    { type: 'W10_GET_RELEASE_INDEX', domain: 'skills', gameVersion: '1.bad' },
    { type: 'W10_GET_RELEASE_INDEX', domain: 'skills', url: 'https://evil.invalid/' },
    { type: 'W10_GET_RELEASE_FILE', dataRevision: 'a'.repeat(64), path: 'https://evil.invalid/a.json' },
    { type: 'W10_GET_RELEASE_FILE', dataRevision: 'a'.repeat(64), path: 'domains/../a.json' },
    { type: 'W10_GET_RELEASE_FILE', dataRevision: 'bad', path: 'domains/a.json' },
    { type: 'W10_GET_RELEASE_FILE', dataRevision: 'a'.repeat(64), path: 'domains/a.json', active: true }
  ]) { let result; assert.equal(handler(message, gameSender(), x => result = x), false); assert.equal(result.error.code, 'INVALID_MESSAGE'); }
  assert.equal(calls, 0);
});

// Scenario: Given a valid message without an injected coordinator or with a coordinator rejection.
// Purpose: Surface structured dependency and individual file error codes without invoking v1.
test('UnitT06_ReleaseMessageReportsDependencyAndFileErrors', async () => {
  const message = { type: 'W10_GET_RELEASE_FILE', dataRevision: 'a'.repeat(64), path: 'domains/a.json' };
  const missing = workerApi.createMessageHandler({ runtime: { id: EXTENSION_ID }, coordinator: { getSnapshot() {} } });
  let response; assert.equal(missing(message, gameSender(), value => { response = value; }), false);
  assert.equal(response.error.code, 'DEPENDENCY_UNAVAILABLE');
  for (const code of ['RELEASE_FILE_NOT_FOUND', 'TIMEOUT', 'RELEASE_FILE_JSON_INVALID', 'RELEASE_FILE_HASH_MISMATCH', 'RELEASE_FILE_SIZE_MISMATCH']) {
    const handler = workerApi.createMessageHandler({ runtime: { id: EXTENSION_ID }, coordinator: { getSnapshot() {} },
      releaseCoordinator: { async getReleaseFile() { throw Object.assign(new Error('test'), { code }); } } });
    const result = await new Promise(resolve => handler(message, gameSender(), resolve));
    assert.equal(result.error.code, code);
  }
});

function gameSender(overrides = {}) {
  return {
    id: EXTENSION_ID,
    origin: GAME_ORIGIN,
    url: GAME_ORIGIN + '/abilities/brain-rupture',
    frameId: 0,
    tab: { id: 17 },
    ...overrides
  };
}

test('UnitT10_MessageHandlerAcceptsOnlyLocalExtensionOrTrustedTopFrameRoute', async () => {
  // Scenario: Given a worker message from an extension page or native top-level Games Lantern route.
  // Purpose: Accept only same-extension callers and constrained game-page callers with exact route/origin identity.
  const extensionSender = { id: EXTENSION_ID, origin: 'chrome-extension://' + EXTENSION_ID,
    url: 'chrome-extension://' + EXTENSION_ID + '/popup.html' };
  assert.equal(workerApi.trustedSender(extensionSender, EXTENSION_ID), true);
  assert.equal(workerApi.trustedSender(gameSender(), EXTENSION_ID), true);
  assert.equal(workerApi.trustedSender(gameSender({ url: GAME_ORIGIN + '/weapons' }), EXTENSION_ID), false);
  assert.equal(workerApi.trustedSender(gameSender({ url: GAME_ORIGIN + '/weapon-blessing-traits/rev-it-up' }), EXTENSION_ID), false);
  for (const sender of [
    gameSender({ id: 'ponmlkjihgfedcbaponmlkjihgfedcba' }),
    gameSender({ url: 'https://darktide.gameslantern.com.evil/abilities/brain-rupture' }),
    gameSender({ origin: 'https://gameslantern.com' }),
    gameSender({ url: 'https://darktide.gameslantern.com:444/abilities/brain-rupture' }),
    gameSender({ url: 'https://darktide.gameslantern.com/settings' }),
    gameSender({ frameId: 2 }),
    gameSender({ tab: undefined }),
    gameSender({ url: 'https://user@darktide.gameslantern.com/abilities/brain-rupture' })
  ]) assert.equal(workerApi.trustedSender(sender, EXTENSION_ID), false);

  let received = null;
  const handler = workerApi.createMessageHandler({ runtime: { id: EXTENSION_ID }, coordinator: {
    async getSnapshot(options) {
      received = { options };
      return { status: 'original', source: 'original', identity: null, snapshot: null, reason: 'no-compatible-release' };
    }
  } });
  let response;
  const keepAlive = handler({ type: workerApi.MESSAGE_TYPE, active: true, manual: false },
    gameSender(), (value) => { response = value; });
  assert.equal(keepAlive, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received.options, { active: true, manual: false });
  assert.equal(response.ok, true);
  assert.equal(response.result.source, 'original');
});

test('UnitT20_MessageEnvelopeRejectsPageSuppliedURLProgramAndUnknownFields', () => {
  // Scenario: Given a trusted top-level sender but a malformed or executable caller envelope.
  // Purpose: Keep requests limited to fixed identity/activity controls, never caller URLs or executable instructions.
  const handler = workerApi.createMessageHandler({ runtime: { id: EXTENSION_ID }, coordinator: {
    async getSnapshot() { throw new Error('coordinator must not run for invalid messages'); }
  } });
  for (const message of [
    { type: workerApi.MESSAGE_TYPE, identity: IDENTITY, url: GAME_ORIGIN + '/data/version.json' },
    { type: workerApi.MESSAGE_TYPE, identity: IDENTITY, program: 'import("https://example.invalid/x.js")' },
    { type: 'UNKNOWN', identity: IDENTITY },
    { type: workerApi.MESSAGE_TYPE, identity: { ...IDENTITY, gameVersion: 'unknown' } }
  ]) {
    let response;
    assert.equal(handler(message, gameSender(), (value) => { response = value; }), false);
    assert.equal(response.ok, false);
  }
});
