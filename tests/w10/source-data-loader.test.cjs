const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const loader = require('../../extension/shared/loader.js');
const { fixture } = require('../helpers/source-data-fixture.cjs');
const { localSource, raw, skillTransport } = require('../helpers/source-data-server.cjs');

function withSkills(count) {
  const data = fixture();
  const [item] = data.skills.items;
  data.skills.items = Array.from({ length: count }, (_, i) => ({ ...structuredClone(item), id: item.id + '_' + (count - i) }));
  return data;
}

function fakeSkillDownload(data, routes, onShard = async () => {}, cryptoApi = webcrypto) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const pathname = new URL(url).pathname;
    calls.push(pathname);
    if (pathname.includes('/domains/skills/')) await onShard(pathname, init.signal);
    const legacy = /^\/source-data\/[^/]+\/(weapons|blessings|terms)\.json$/.exec(pathname);
    const route = routes[pathname] ?? (legacy && { body: JSON.stringify(data[legacy[1]]) });
    const response = new Response(route?.body, { status: route?.status ?? (route ? 200 : 404),
      headers: { 'content-type': pathname.endsWith('.bin') ? 'application/octet-stream' : 'application/json; charset=utf-8' } });
    return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
  };
  return { calls, snapshot: loader.downloadSnapshot({ ...raw(data), fetchImpl, cryptoApi }) };
}

// Scenario: Web's latest release differs from current and three shard rows are in reverse index order.
// Purpose: use the pinned game version and reconstruct the complete Skill items without requesting the old transport.
test('UnitT10_重組三份技能並保留索引順序', async () => {
  const data = withSkills(3);
  const web = skillTransport(data, { editVersion(version) {
    const other = 'a'.repeat(64);
    Object.assign(version, { game_version: '2.0', data_revision: other });
    version.game_releases.unshift({ game_version: '2.0', data_revision: other,
      manifest_path: `/data/${other}/manifest.json`, manifest_sha256: 'b'.repeat(64) });
  } });
  const { calls, snapshot } = fakeSkillDownload(data, web.routes);
  const result = await snapshot;
  const { items, ...fields } = data.skills;
  assert.deepEqual(result.documents.skills.items, data.skills.items);
  assert.equal(Buffer.from(result.files.skills).toString('utf8'), JSON.stringify({ ...fields, items }, null, 2) + '\n');
  assert.deepEqual(calls.slice(0, 3), ['/version.json', web.manifestPath, web.manifestPath.replace('manifest.json', 'domains/skills-index.json')]);
  assert.ok(web.shardPaths.every(path => calls.includes(path)));
  assert.ok(!calls.some(path => /^\/source-data\/[^/]+\/skills/.test(path)));
});

// Scenario: Web publishes a hash-valid empty skills index.
// Purpose: prevent a snapshot with no skill shards from supplying its identity via current.json.
test('UnitT11_rejects_empty_skills_index', async () => {
  const data = withSkills(0);
  const { routes } = skillTransport(data);
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, /skills index must contain at least one item/);
  assert.ok(!calls.some(path => path.includes('/domains/skills/')));
  assert.ok(!calls.some(path => path.startsWith('/source-data/')));
});

// Scenario: Web returns an invalid manifest hash, schema, or revision. Purpose: reject before downloading the index.
test('UnitT20_拒絕技能manifest雜湊版本及修訂不符', async () => {
  const data = withSkills(3);
  for (const [options, message] of [
    [{ editVersion: v => { v.game_releases[0].manifest_sha256 = '0'.repeat(64); } }, /Web manifest SHA-256 mismatch/],
    [{ editManifest: m => { m.schemaVersion = '3.0.0'; } }, /Web manifest schemaVersion/],
    [{ editManifest: m => { m.dataRevision = '0'.repeat(64); } }, /Web manifest dataRevision hash mismatch/]
  ]) {
    const web = skillTransport(data, options);
    const { calls, snapshot } = fakeSkillDownload(data, web.routes);
    await assert.rejects(snapshot, message);
    assert.deepEqual(calls, ['/version.json', web.manifestPath]);
  }
});

// Scenario: a shard is tampered, contains the wrong skill, or disagrees with the other shards.
// Purpose: verify byte integrity and each shard's identity and shape before returning a snapshot.
test('UnitT60_拒絕技能分檔雜湊ID筆數及欄位異常', async () => {
  const data = withSkills(3);
  for (const [options, message] of [
    [{ editManifest: m => { m.files.find(row => row.kind === 'skill').sha256 = '0'.repeat(64); } }, /skill shard.*SHA-256 mismatch/],
    [{ editShard: (doc, i) => { if (i === 1) doc.items[0].id = 'wrong'; } }, /skill shard.*item id mismatch/],
    [{ editShard: (doc, i) => { if (i === 1) doc.items.push(doc.items[0]); } }, /skill shard.*exactly one item/]
  ]) {
    const { routes } = skillTransport(data, options);
    const { calls, snapshot } = fakeSkillDownload(data, routes);
    await assert.rejects(snapshot, message);
    assert.ok(!calls.some(path => path.startsWith('/source-data/')));
  }

  const invalidShard = 1;
  const { routes, shardPaths } = skillTransport(data, {
    editShard(document, index) {
      if (index === invalidShard) document.extra = 'wrong';
    }
  });
  for (const [firstIndex, expectedError] of [
    [0, /skill shard.*top-level fields mismatch/],
    [invalidShard, { code: 'SOURCE_DATA_INVALID', message: 'object keys is invalid' }]
  ]) {
    const firstPath = shardPaths[firstIndex];
    const firstBytes = Buffer.from(routes[firstPath].body);
    let releaseOtherShards;
    const firstShardReady = new Promise(resolve => { releaseOtherShards = resolve; });
    const servedShards = [];
    const cryptoApi = { subtle: {
      async digest(algorithm, bytes) {
        const digest = await webcrypto.subtle.digest(algorithm, bytes);
        // Let the first shard finish validation before the other responses are released.
        if (Buffer.from(bytes).equals(firstBytes)) setImmediate(releaseOtherShards);
        return digest;
      }
    } };
    const { calls, snapshot } = fakeSkillDownload(data, routes, async pathname => {
      if (pathname !== firstPath) await firstShardReady;
      servedShards.push(pathname);
    }, cryptoApi);

    await assert.rejects(snapshot, expectedError);
    await firstShardReady;
    assert.equal(servedShards[0], firstPath);
    assert.ok(!calls.some(path => path.startsWith('/source-data/')));
  }
});

// Scenario: all hash-verified skill shards agree with each other but differ from current.json.
// Purpose: reject the shard identity before requesting any other Source-Data category.
test('UnitT61_rejects_skill_shard_identity_mismatch', async () => {
  const data = withSkills(3);
  const { routes } = skillTransport(data, { editShard(shard) { shard.sourceCommit = 'a'.repeat(40); } });
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, /skill shard.*identity mismatch with current/);
  assert.ok(!calls.some(path => path.startsWith('/source-data/')));
});

// Scenario: a hash-valid shard encodes its Chinese skill name as 1e400.
// Purpose: reject Infinity before JSON serialization can turn it into an allowed null name.
test('UnitT62_rejects_nonfinite_skill_shard_name', async () => {
  const data = withSkills(1);
  const { routes } = skillTransport(data, {
    editShard(shard) { shard.items[0].name.zh = 'overflow'; },
    serializeShard: shard => JSON.stringify(shard).replace('"zh":"overflow"', '"zh":1e400')
  });
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, { code: 'SOURCE_DATA_INVALID', message: 'string is invalid' });
  assert.ok(!calls.some(path => path.startsWith('/source-data/')));
});

// Scenario: a compact skill shard has a deeply nested parameter array that expands past 32 MiB when indented.
// Purpose: reject oversized reassembly before downloading another category.
test('UnitT63_rejects_oversized_pretty_printed_skills', async () => {
  const data = withSkills(1);
  const { routes, shardPaths } = skillTransport(data, {
    editShard(shard) { shard.items[0].values.params.expansion = { value: Array(2_100_000).fill(0) }; },
    serializeShard: shard => JSON.stringify(shard)
  });
  assert.ok(Buffer.byteLength(routes[shardPaths[0]].body) < loader.LIMITS.fileBytes / 4);
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, /skills exceeds.*32 MiB/);
  assert.ok(!calls.some(path => path.startsWith('/source-data/')));
});

function padJson(document, size) {
  const body = Buffer.alloc(size, 0x20);
  Buffer.from(JSON.stringify(document)).copy(body);
  return body;
}

// Scenario: the skill transport alone exceeds 64 MiB, and the assembled snapshot fits within 64 MiB.
// Purpose: count shard payloads only against the download budget.
test('UnitT64_accepts_download_larger_than_retained_limit', async () => {
  const data = withSkills(2);
  const { routes } = skillTransport(data, { serializeShard: shard => padJson(shard, loader.LIMITS.fileBytes) });
  const skillDownloadBytes = Object.values(routes).reduce((sum, { body }) => sum + Buffer.byteLength(body), 0);
  assert.ok(skillDownloadBytes > loader.LIMITS.snapshotBytes);
  const result = await fakeSkillDownload(data, routes).snapshot;
  const retained = Object.values(result.files).reduce((sum, bytes) => sum + bytes.byteLength, result.currentBytes.byteLength);
  assert.ok(retained < loader.LIMITS.snapshotBytes);
  assert.deepEqual(result.documents.skills.items, data.skills.items);
});

// Scenario: blessings completes within its file limit and pushes the retained snapshot over 64 MiB.
// Purpose: reject immediately after blessings, before requesting terms.
test('UnitT65_rejects_retained_overflow_before_next_category', async () => {
  const data = withSkills(1);
  const { routes } = skillTransport(data);
  const base = `/source-data/${data.current.gameVersion}/`;
  for (const category of ['weapons', 'blessings']) {
    routes[base + category + '.json'] = { body: padJson(data[category], loader.LIMITS.fileBytes) };
  }
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, { message: 'snapshot exceeds the 64 MiB total byte limit' });
  assert.deepEqual(calls.filter(path => path.startsWith(base)), [
    base + 'weapons.manifest.json', base + 'weapons.json', base + 'blessings.manifest.json', base + 'blessings.json'
  ]);
});

// Scenario: individually valid skill shards and weapons bytes exceed the 96 MiB download budget.
// Purpose: reject the download during weapons even though the retained snapshot still fits.
test('UnitT66_rejects_download_overflow_within_retained_limit', async () => {
  const data = withSkills(2);
  const { routes } = skillTransport(data, { serializeShard: shard => padJson(shard, loader.LIMITS.fileBytes) });
  const base = `/source-data/${data.current.gameVersion}/`;
  routes[base + 'weapons.json'] = { body: padJson(data.weapons, loader.LIMITS.fileBytes) };
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, { message: 'snapshot download exceeds the 96 MiB total byte limit' });
  assert.deepEqual(calls.filter(path => path.startsWith(base)), [base + 'weapons.manifest.json', base + 'weapons.json']);
});

// Scenario: an index has duplicate ids or paths, or its file set disagrees with the manifest.
// Purpose: reject an incomplete or ambiguous index before requesting any skill shard.
test('UnitT70_技能索引唯一性與manifest清單一致', async () => {
  const data = withSkills(3);
  for (const [options, message] of [
    [{ editManifest: m => { const row = m.files.find(x => x.kind === 'skill'); m.files.push({ ...row, path: 'domains/skills/extra.json' }); } }, /skill rows do not match the skills index/],
    [{ editManifest: m => { m.files.splice(m.files.findIndex(row => row.kind === 'skill'), 1); } }, /skill rows do not match the skills index/],
    [{ editManifest: m => { m.files.push(m.files.find(row => row.kind === 'skills-index')); } }, /exactly one skills-index row/],
    [{ editManifest: m => { m.files.find(row => row.kind === 'skills-index').sha256 = '0'.repeat(64); } }, /skills index SHA-256 mismatch/],
    [{ editManifest: m => { m.files.find(row => row.kind === 'skills-index').sizeBytes++; } }, /skills index size mismatch/],
    [{ editIndex: index => { index.items[1].id = index.items[0].id; } }, /skills index.*duplicate id/],
    [{ editIndex: index => { index.items[1].path = index.items[0].path; } }, /skills index.*duplicate path/]
  ]) {
    const { routes } = skillTransport(data, options);
    const { calls, snapshot } = fakeSkillDownload(data, routes);
    await assert.rejects(snapshot, message);
    assert.ok(!calls.some(path => path.includes('/domains/skills/')));
  }
});

// Scenario: the release is missing or a pointer or shard path is unsafe.
// Purpose: fail closed without requesting untrusted paths or the old skills URLs.
test('UnitT80_拒絕遺漏版本及不安全技能路徑', async () => {
  const data = withSkills(3);
  for (const [options, message, expectedCalls] of [
    [{ editVersion: v => { v.game_releases = []; } }, /Web release pointer is missing/, 1],
    [{ editVersion: v => { v.game_releases[0].manifest_path = '/data/../manifest.json'; } }, /Web manifest path is invalid/, 1],
    [{ editVersion: v => { v.game_releases[0].manifest_path = `/data/${'a'.repeat(64)}/manifest.json`; } }, /Web manifest path is invalid/, 1],
    [{ editIndex: index => { index.items[0].path = 'domains/skills/../escape.json'; } }, /skills index.*invalid shard path/, 3]
  ]) {
    const { routes } = skillTransport(data, options);
    const { calls, snapshot } = fakeSkillDownload(data, routes);
    await assert.rejects(snapshot, message);
    assert.equal(calls.length, expectedCalls);
  }
});

// Scenario: 19 shard responses overlap and complete out of order. Purpose: keep at most eight requests in flight and preserve index order.
test('UnitT90_技能分檔最多八個並行請求', async () => {
  const data = withSkills(19);
  const web = skillTransport(data);
  let active = 0;
  let peak = 0;
  const { snapshot, calls } = fakeSkillDownload(data, web.routes, async path => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 15 - web.shardPaths.indexOf(path) % 8));
    active--;
  });
  assert.deepEqual((await snapshot).documents.skills.items, data.skills.items);
  assert.equal(calls.filter(path => web.shardPaths.includes(path)).length, 19);
  assert.equal(peak, 8);
});

// Scenario: pointer and manifest responses reach their byte limits. Purpose: cap Web metadata while accepting valid boundary payloads.
test('UnitT91_技能版本與manifest容量邊界', async () => {
  const data = fixture();
  const pad = (body, limit) => body + ' '.repeat(limit - Buffer.byteLength(body));
  const { routes, manifestPath } = skillTransport(data);
  const manifest = routes[manifestPath].body;
  routes[manifestPath].body = pad(manifest, 512 * 1024);
  const version = JSON.parse(routes['/version.json'].body);
  version.game_releases[0].manifest_sha256 = createHash('sha256').update(routes[manifestPath].body).digest('hex');
  routes['/version.json'].body = pad(JSON.stringify(version), 64 * 1024);
  await fakeSkillDownload(data, routes).snapshot;
  await assert.rejects(fakeSkillDownload(data, { ...routes, '/version.json': { body: routes['/version.json'].body + ' ' } }).snapshot,
    /Web version.json exceeds the 64 KiB limit/);
  routes[manifestPath].body += ' ';
  await assert.rejects(fakeSkillDownload(data, routes).snapshot, /Web manifest exceeds the 512 KiB limit/);
});
// Scenario: the skills manifest is approximately the size of the production manifest.
// Purpose: accept a valid 370,000-byte manifest and reconstruct the skills document.
test('UnitT92_accepts_production_sized_skills_manifest', async () => {
  const data = fixture();
  const { routes, manifestPath } = skillTransport(data);
  const manifest = routes[manifestPath].body;
  routes[manifestPath].body = manifest + ' '.repeat(370000 - Buffer.byteLength(manifest));
  assert.equal(Buffer.byteLength(routes[manifestPath].body), 370000);
  const version = JSON.parse(routes['/version.json'].body);
  version.game_releases[0].manifest_sha256 = createHash('sha256').update(routes[manifestPath].body).digest('hex');
  routes['/version.json'].body = JSON.stringify(version);
  assert.deepEqual((await fakeSkillDownload(data, routes).snapshot).documents.skills, data.skills);
});

// Scenario: the skills manifest exceeds 512 KiB.
// Purpose: reject the oversized response before requesting the skills index.
test('UnitT93_rejects_oversized_skills_manifest', async () => {
  const data = fixture();
  const { routes, manifestPath } = skillTransport(data);
  const manifest = routes[manifestPath].body;
  routes[manifestPath].body = manifest + ' '.repeat(512 * 1024 + 1 - Buffer.byteLength(manifest));
  assert.equal(Buffer.byteLength(routes[manifestPath].body), 512 * 1024 + 1);
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, /Web manifest exceeds the 512 KiB limit/);
  assert.deepEqual(calls, ['/version.json', manifestPath]);
});

// Scenario: a skill shard exceeds its declared byte size and stream cancellation never settles.
// Purpose: return the size error and abort the other shard worker before the snapshot deadline.
test('UnitT94_reports_shard_size_error_when_cancel_stalls', async (t) => {
  const data = withSkills(2);
  const { routes, shardPaths: [oversizedPath, pendingPath] } = skillTransport(data);
  const declaredSize = Buffer.byteLength(routes[oversizedPath].body);
  let cancelReason;
  routes[oversizedPath].body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(declaredSize + 1));
    },
    cancel(reason) {
      cancelReason = reason;
      return new Promise(() => {});
    }
  });
  const setTimeout = global.setTimeout;
  t.mock.method(global, 'setTimeout', (fn, delay, ...args) =>
    setTimeout(fn, delay === loader.LIMITS.timeoutMs ? 1000 : delay, ...args));
  let pendingSignal;
  const { snapshot } = fakeSkillDownload(data, routes, (path, signal) => {
    if (path !== pendingPath) return;
    pendingSignal = signal;
    return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  });
  await assert.rejects(snapshot, error => {
    assert.match(error.message, /skill shard.*exceeds the \d+ byte limit/);
    assert.equal(cancelReason, error);
    assert.equal(pendingSignal?.reason, error);
    return true;
  });
});

function withWeaponModels() {
  const data = fixture();
  const [original] = data.weapons.items;
  data.weapons.items = [['autogun_p1', 'm2'], ['lasgun_p1', 'm1'], ['autogun_p2', 'm1'], ['autogun_p1', 'm1']]
    .map(([family, mark]) => {
      const item = structuredClone(original);
      item.id = 'darktide:weapon:' + family + ':' + mark;
      Object.assign(item.values, { family, mark });
      return item;
    });
  return data;
}

// Scenario: two series contain several models and marks, interleaved in the index.
// Purpose: fetch each series once and preserve the original document, mark order, and stored snapshot format.
test('UnitT95_驗證武器系列快照並保留型號與mark順序', async () => {
  const data = withWeaponModels();
  const web = skillTransport(data, { weaponLayout: 'series' });
  const { calls, snapshot } = fakeSkillDownload(data, web.routes);
  const result = await snapshot;
  assert.deepEqual(result.documents.weapons, data.weapons);
  assert.equal(calls.filter(path => path === web.manifestPath).length, 1);
  assert.equal(calls.filter(path => path.endsWith('/domains/weapons-index.json')).length, 1);
  assert.equal(calls.filter(path => path.includes('/domains/weapons/')).length, 2);
  assert.ok(!calls.some(path => /^\/source-data\/[^/]+\/weapons/.test(path)));
  assert.equal(Buffer.from(result.files.weapons).toString('utf8'), JSON.stringify(data.weapons) + '\n');
  const stored = await loader.verifyStoredSnapshot({ currentBytes: result.currentBytes, files: result.files, cryptoApi: webcrypto });
  const legacy = await loader.verifyStoredSnapshot({ ...raw(data), cryptoApi: webcrypto });
  assert.equal(stored.digest, result.digest);
  assert.deepEqual(legacy.documents.weapons, stored.documents.weapons);
});

// Scenario: the previous Web revision advertises one file per model in its unversioned weapons index.
// Purpose: keep the verified original transport available for that revision.
test('UnitT96_舊版型號索引使用原始武器傳輸', async () => {
  const data = withWeaponModels();
  const web = skillTransport(data);
  const { calls, snapshot } = fakeSkillDownload(data, web.routes);
  const result = await snapshot;
  assert.deepEqual(result.documents.weapons, data.weapons);
  assert.ok(calls.some(path => path.endsWith('/domains/weapons-index.json')));
  assert.ok(calls.some(path => path.endsWith('/weapons.json')));
  assert.ok(!calls.some(path => path.includes('/domains/weapons/')));
});

// Scenario: the verified release descriptor and delivered bytes disagree, or the series is unavailable.
// Purpose: reject size, hash, or HTTP faults before retaining a weapon snapshot.
test('UnitT97_拒絕武器索引與系列檔的雜湊大小及HTTP錯誤', async () => {
  const data = withWeaponModels();
  for (const [mutate, message] of [
    [m => { m.files.find(row => row.kind === 'weapons-index').sha256 = '0'.repeat(64); }, /weapons index SHA-256 mismatch/],
    [m => { m.files.find(row => row.kind === 'weapons-index').sizeBytes++; }, /weapons index size mismatch/],
    [m => { m.files.find(row => row.kind === 'weapon-family').sha256 = '0'.repeat(64); }, /weapon series .*SHA-256 mismatch/],
    [m => { m.files.find(row => row.kind === 'weapon-family').sizeBytes++; }, /weapon series .*size mismatch/],
    [m => { m.files.find(row => row.kind === 'weapon-family').sizeBytes = 16 * 1024 * 1024 + 1; }, /weapon series .*manifest size or SHA-256 is invalid/],
    [null, /weapon series .*HTTP status is not 200: 404/]
  ]) {
    const web = skillTransport(data, { weaponLayout: 'series', editManifest: mutate });
    if (!mutate) delete web.routes[Object.keys(web.routes).find(path => path.includes('/domains/weapons/'))];
    const { calls, snapshot } = fakeSkillDownload(data, web.routes);
    await assert.rejects(snapshot, message);
    assert.ok(!calls.some(path => path.startsWith('/source-data/')));
  }
});

// Scenario: a hash-valid release has an incomplete, ambiguous, or mixed weapon mapping.
// Purpose: require a bijection between indexed IDs and detail entries and reject unsafe or ambiguous references.
test('UnitT98_拒絕武器系列和mark涵蓋不一致', async () => {
  const data = withWeaponModels();
  for (const [options, message] of [
    [{ editWeaponIndex: i => { i.items.push(i.items[0]); } }, /weapons index .*duplicate id/],
    [{ editWeaponIndex: i => { i.items[0].mark = 'm9'; } }, /weapon series .*mark mismatch/],
    [{ editWeaponIndex: i => { i.items[0].path = 'domains/weapons/../outside.json'; } }, /weapons index .*path/],
    [{ editWeaponIndex: i => { delete i.schemaVersion; } }, /weapons index .*identity or layout/],
    [{ editManifest: m => { m.files = m.files.filter(row => row.kind !== 'weapons-index'); } }, /weapon manifest .*weapons-index/],
    [{ editWeaponIndex: i => { i.items = i.items.filter(item => item.seriesId !== 'lasgun'); } }, /weapons index .*unreferenced/],
    [{ editWeaponShard: s => { if (s.seriesId === 'autogun') s.items.pop(); } }, /weapon series .*mark coverage mismatch/],
    [{ editWeaponShard: s => { if (s.seriesId === 'autogun') s.items[1] = s.items[0]; } }, /unique ids/],
    [{ editWeaponShard: s => { s.sourceCommit = 'a'.repeat(40); } }, /category identity/]
  ]) {
    const { routes } = skillTransport(data, { weaponLayout: 'series', ...options });
    const { calls, snapshot } = fakeSkillDownload(data, routes);
    await assert.rejects(snapshot, message);
    assert.ok(!calls.some(path => path.startsWith('/source-data/')));
  }
});

// Scenario: current points at a complete local set. Purpose: fixed URL and revalidation contract.
test('InterT10_下載完整快照並保留請求防護', async () => {
  for (const version of ['1.13.4', '1.14', '1.13.4.1']) {
    const server = await localSource(fixture(version));
    try {
      const current = await loader.fetchCurrent(server);
      const snapshot = await loader.downloadSnapshot({ ...server, ...current, cryptoApi: webcrypto });
      assert.equal(snapshot.identity.gameVersion, version); assert.equal(server.requests.length, 12);
      assert.equal(server.requests.filter(({ url }) => url.endsWith('/domains/weapons-index.json')).length, 1);
      assert.ok(Object.isFrozen(snapshot.documents.skills));
      for (const { url, init } of server.requests) {
        const request = new URL(url);
        assert.equal(request.origin, loader.ORIGIN);
        assert.match(request.pathname, /^(\/source-data\/|\/version\.json$|\/data\/[a-f0-9]{64}\/)/);
        assert.equal(init.cache, 'no-cache'); assert.equal(init.credentials, 'omit');
        assert.equal(init.redirect, 'error'); assert.equal(init.mode, 'cors');
      }
      assert.match(snapshot.digest, /^[a-f0-9]{64}$/);
    } finally { await server.close(); }
  }
});
// Scenario: HTTP contract fails. Purpose: no partial snapshot is returned.
test('InterT20_拒絕網路狀態MIME及最終URL錯誤', async () => {
  for (const options of [{ error: true }, { status: 404 }, { mime: 'text/html' }, { finalUrl: 'https://elsewhere.invalid/' }]) {
    const server = await localSource(fixture(), options);
    try { await assert.rejects(loader.fetchCurrent(server)); } finally { await server.close(); }
  }
});
// Scenario: persisted bytes are not valid JSON UTF-8 or exceed limits. Purpose: fail closed before decode.
test('UnitT30_拒絕BOM無效UTF8與位元組超限', async () => {
  for (const bytes of [Uint8Array.of(239,187,191,123,125), Uint8Array.of(0xff), new Uint8Array(65537)]) {
    await assert.rejects(loader.verifyStoredSnapshot({ ...raw(), currentBytes: bytes, cryptoApi: webcrypto }));
  }
  const large = new Uint8Array(32 * 1024 * 1024 + 1);
  await assert.rejects(loader.verifyStoredSnapshot({ ...raw(), files: { ...raw().files, skills: large }, cryptoApi: webcrypto }));
  const half = new Uint8Array(32 * 1024 * 1024);
  await assert.rejects(loader.verifyStoredSnapshot({ ...raw(), files: { ...raw().files, skills: half, weapons: half }, cryptoApi: webcrypto }));
});
// Scenario: any category identity changes. Purpose: reject mixed releases atomically.
test('UnitT40_跨檔四欄識別全部核對', async () => {
  for (const category of ['skills','weapons','blessings','terms']) for (const field of ['gameVersion','sourceCommit','textBatch','schemaVersion']) {
    const data = fixture(); data[category][field] = field === 'sourceCommit' ? 'a'.repeat(40) : '9.9';
    await assert.rejects(loader.verifyStoredSnapshot({ ...raw(data), cryptoApi: webcrypto }));
  }
});
// Scenario: a fetch never resolves or is cancelled. Purpose: bounded lifetime even for uncooperative transport.
test('UnitT50_逾時與取消不產生快照', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(loader.fetchCurrent({ fetchImpl: () => new Promise(() => {}), signal }), { code: 'ABORTED' });
  const original = global.setTimeout;
  global.setTimeout = (fn, delay, ...args) => original(fn, delay === 30000 ? 5 : delay, ...args);
  try { await assert.rejects(loader.fetchCurrent({ fetchImpl: () => new Promise(() => {}) }), { code: 'TIMEOUT' }); }
  finally { global.setTimeout = original; }
});
// Scenario: a stream exceeds the current limit. Purpose: reject during streaming, not after full buffering.
test('InterT60_串流超限整組拒絕', async () => {
  const server = await localSource(fixture(), { body: () => ' '.repeat(65537) });
  try { await assert.rejects(loader.fetchCurrent(server)); } finally { await server.close(); }
});

// Scenario: a manifest is forbidden while legacy JSON is available. Purpose: never downgrade on non-404.
test('UnitT15_manifest禁止存取不可回退', async () => {
  const data = fixture();
  const manifestPath = `/source-data/${data.current.gameVersion}/weapons.manifest.json`;
  const { routes } = skillTransport(data);
  routes[manifestPath] = { status: 403 };
  const { calls, snapshot } = fakeSkillDownload(data, routes);
  await assert.rejects(snapshot, /weapons manifest HTTP status is not 200: 403/);
  assert.deepEqual(calls.filter(path => path.startsWith('/source-data/')), [manifestPath]);
});

// Scenario: a valid manifest describes a single file or two raw-byte shards. Purpose: preserve exact category bytes.
test('InterT11_manifest單檔與分片重組成功', async () => {
  const { transport } = require('../helpers/source-data-server.cjs');
  for (const sharded of [false, true]) {
    const data = fixture(); const t = transport(data, 'weapons', sharded); const server = await localSource(data, { routes: t.routes });
    try {
      const result = await loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi: webcrypto });
      assert.deepEqual(Buffer.from(result.files.weapons), t.bytes);
      assert.equal(server.requests.filter(x => /weapons\.part-/.test(x.url)).length, sharded ? 2 : 0);
    } finally { await server.close(); }
  }
});
// Scenario: manifests and their payloads are malformed or inconsistent. Purpose: fail closed without legacy requests.
test('InterT12_manifest與分片異常均拒絕且不回退', async () => {
  const { transport } = require('../helpers/source-data-server.cjs'); const data = fixture();
  const cases = [
    m => { m.extra = true; }, m => { m.gameVersion = '9.9'; }, m => { m.category = 'terms'; },
    m => { m.totalBytes = 32 * 1024 * 1024 + 1; }, m => { m.parts.push({...m.parts[0]}); },
    m => { m.parts = []; }, m => { m.parts[0].index = 2; }, m => { m.parts[0].offset = 1; },
    ...['../weapons.json', '/weapons.json', 'weapons.json?x'].map(path => m => { m.parts[0].path = path; }),
    m => { m.parts[0].sha256 = '0'.repeat(64); }, m => { m.totalSha256 = '0'.repeat(64); },
    m => { m.parts[0].sizeBytes++; m.totalBytes++; }, m => { m.parts[0].sizeBytes--; m.totalBytes--; }
  ];
  for (const mutate of cases) {
    const t = transport(data); mutate(t.manifest); t.routes['weapons.manifest.json'].body = JSON.stringify(t.manifest);
    const server = await localSource(data, { routes: t.routes });
    try { await assert.rejects(loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi: webcrypto }));
      const rawPaths = server.requests.map(({ url }) => new URL(url).pathname).filter(path => path.startsWith('/source-data/'));
      const base = '/source-data/' + data.current.gameVersion + '/';
      assert.deepEqual(rawPaths, rawPaths.length === 1 ? [base + 'weapons.manifest.json']
        : [base + 'weapons.manifest.json', base + 'weapons.json']);
    } finally { await server.close(); }
  }
  for (const route of [{status:403}, {status:500}, {status:302, headers:{location:'/elsewhere'}}, {mime:'text/html', body:'{}'}, {body:'{'}, {body:' '.repeat(65537)}]) {
    const server = await localSource(data, { routes: { 'weapons.manifest.json': route } });
    try { await assert.rejects(loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi: webcrypto })); assert.deepEqual(server.requests.filter(({ url }) => url.includes('/source-data/')).map(({ url }) => new URL(url).pathname),
      ['/source-data/' + data.current.gameVersion + '/weapons.manifest.json']); }
    finally { await server.close(); }
  }
});
// Scenario: shard order, closure, payload, or later requests fail. Purpose: reject incomplete or tampered transport.
test('InterT13_分片缺失順序大小與總雜湊檢查', async () => {
  const { transport } = require('../helpers/source-data-server.cjs'); const data = fixture();
  const cases = [
    t => { delete t.routes['weapons.part-0002.bin']; },
    t => { t.manifest.parts.reverse(); },
    t => { t.manifest.parts[1] = {...t.manifest.parts[0]}; },
    t => { t.manifest.parts[1].offset++; },
    t => { t.manifest.parts.push({...t.manifest.parts[1], index:3}); },
    t => { t.manifest.totalSha256 = '0'.repeat(64); },
    t => { t.routes['weapons.part-0002.bin'].body = Buffer.alloc(0); },
    t => { t.routes['weapons.part-0002.bin'].body = Buffer.from('xx'); },
    t => { t.routes['weapons.part-0002.bin'].mime = 'application/json'; }
  ];
  for (const mutate of cases) {
    const t = transport(data, 'weapons', true); mutate(t); t.routes['weapons.manifest.json'].body = JSON.stringify(t.manifest);
    const server = await localSource(data, { routes:t.routes });
    try { await assert.rejects(loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi:webcrypto }));
      assert.ok(!server.requests.some(x => /weapons\.json$/.test(x.url)));
    } finally { await server.close(); }
  }
});
// Scenario: the second skill shard stalls. Purpose: cancellation and the snapshot deadline cover parallel downloads.
test('UnitT16_分片途中取消或逾時', async () => {
  const data = withSkills(3); const t = skillTransport(data);
  for (const timeout of [false, true]) {
    const server = await localSource(data, { routes:t.routes }); const controller = new AbortController(); const original = global.setTimeout;
    const fetchImpl = (url, init) => { if (url.endsWith(t.shardPaths[1])) { if (!timeout) controller.abort(); return new Promise(() => {}); } return server.fetchImpl(url, init); };
    if (timeout) global.setTimeout = (fn, delay, ...args) => original(fn, delay === loader.LIMITS.timeoutMs ? 1000 : delay, ...args);
    try { await assert.rejects(loader.downloadSnapshot({ fetchImpl, ...raw(data), signal:controller.signal, cryptoApi:webcrypto }), { code:timeout ? 'TIMEOUT' : 'ABORTED' }); }
    finally { global.setTimeout = original; await server.close(); }
  }
});

function syp805Web(options = {}) {
  const data = withSkills(2);
  return skillTransport(data, { ...options, editManifest(m) {
    m.source = { repository: 'SyuanTsai/DarkTide-Source-Data', commit: 'a'.repeat(40), dataSchemaVersion: '1.0.0', textBatch: 'batch-1' };
    m.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    options.editManifest?.(m);
  } });
}
function syp805Fetch(routes) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    const route = routes[path];
    const response = new Response(route?.body, { status: route?.status ?? (route ? 200 : 404), headers: { 'content-type': path.endsWith('.bin') ? 'application/octet-stream' : 'application/json' } });
    return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
  } };
}
// Scenario: Given individually damaged release files, When requests cross the worker boundary.
// Purpose: Preserve distinct size, digest, and JSON errors including oversized streamed responses.
test('UnitT00_SYP805_release_file_errors_survive_worker_boundary', async () => {
  const worker = require('../../extension/shared/service-worker.js');
  const sender = { id: 'extension-id', origin: 'chrome-extension://extension-id', url: 'chrome-extension://extension-id/test.html' };
  const path = 'domains/skills-index.json';
  for (const fault of ['short', 'long', 'hash', 'json']) {
    const invalid = '{';
    const web = syp805Web({ editManifest(m) {
      const row = m.files.find(x => x.path === path);
      if (fault === 'hash') row.sha256 = '0'.repeat(64);
      if (fault === 'json') { row.sizeBytes = Buffer.byteLength(invalid); row.sha256 = createHash('sha256').update(invalid).digest('hex'); }
    } });
    const transport = syp805Fetch(web.routes);
    const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
    const route = web.routes[web.manifestPath.replace('manifest.json', path)];
    if (fault === 'short') route.body = 'x';
    if (fault === 'long') route.body += 'x';
    if (fault === 'json') route.body = invalid;
    const handler = worker.createMessageHandler({ runtime: { id: sender.id }, coordinator: { getSnapshot() {} },
      releaseCoordinator: { async getReleaseFile({ path: requested }) { const result = await loader.fetchReleaseFile({ release, path: requested, ...transport, cryptoApi: webcrypto }); return { dataRevision: release.manifest.dataRevision, path: requested, bytes: result.bytes }; } } });
    const result = await new Promise(resolve => handler({ type: 'W10_GET_RELEASE_FILE', dataRevision: release.manifest.dataRevision, path }, sender, resolve));
    assert.equal(result.error.code, fault === 'hash' ? 'RELEASE_FILE_HASH_MISMATCH' : fault === 'json' ? 'RELEASE_FILE_JSON_INVALID' : 'RELEASE_FILE_SIZE_MISMATCH');
  }
});

// Scenario: Given a previously verified manifest and cached bytes after a worker restart.
// Purpose: Recompute the requested revision and file digest before reusing storage.
test('UnitT00_SYP805_restores_and_reverifies_cached_release', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  const restored = await loader.restoreRelease({ manifest: structuredClone(release.manifest), dataRevision: release.manifest.dataRevision, cryptoApi: webcrypto });
  const path = 'domains/skills-index.json';
  const original = await loader.fetchReleaseFile({ release, path, ...transport, cryptoApi: webcrypto });
  assert.deepEqual(await loader.verifyReleaseFile({ release: restored, path, bytes: original.bytes, cryptoApi: webcrypto }), original);
  await assert.rejects(loader.verifyReleaseFile({ release: restored, path, bytes: new Uint8Array([1]), cryptoApi: webcrypto }), /size|SHA/);
  const altered = structuredClone(release.manifest); altered.source.textBatch = 'tampered';
  await assert.rejects(loader.restoreRelease({ manifest: altered, dataRevision: release.manifest.dataRevision, cryptoApi: webcrypto }), /hash/);
});

// Scenario: Given a verified release, When the caller asks for one declared file.
// Purpose: SYP805 reads only the pointer and manifest initially, then exactly the requested file.
test('UnitT01_SYP805_fetches_only_requested_file', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  assert.deepEqual(transport.calls.map(c => c.path), ['/version.json', web.manifestPath]);
  const path = web.shardPaths[0].split('/').slice(3).join('/');
  const result = await loader.fetchReleaseFile({ release, path, ...transport, cryptoApi: webcrypto });
  assert.deepEqual(transport.calls.map(c => c.path), ['/version.json', web.manifestPath, web.shardPaths[0]]);
  assert.deepEqual(JSON.parse(Buffer.from(result.bytes).toString()), result.document);
});

// Scenario: Given repeated calls and a changed revision for the same game version, When obtaining releases.
// Purpose: SYP805 revalidates the pointer on every call and selects the published revision.
test('UnitT02_SYP805_rechecks_pointer_for_same_and_new_revisions', async () => {
  const first = syp805Web(); const second = syp805Web({ editManifest(m) { m.source.textBatch = 'batch-2'; } });
  const routes = { ...first.routes }; const transport = syp805Fetch(routes);
  const a = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  const b = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  Object.assign(routes, second.routes);
  const c = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  assert.equal(a.manifest.dataRevision, b.manifest.dataRevision);
  assert.notEqual(a.manifest.dataRevision, c.manifest.dataRevision);
  assert.deepEqual(transport.calls.filter(x => x.path === '/version.json').map(x => x.init.cache), ['no-cache', 'no-cache', 'no-cache']);
});

// Scenario: Given a single file with a size, digest, or HTTP failure, When another file is requested.
// Purpose: SYP805 isolates each failure and keeps the originally verified revision pinned.
test('UnitT03_SYP805_file_faults_do_not_switch_revision', async () => {
  for (const fault of ['size', 'hash', '404']) {
    const web = syp805Web({ editManifest(m) {
      const row = m.files.find(x => x.path === 'domains/skills/skill-0000000000000000.json');
      if (fault === 'size') row.sizeBytes++;
      if (fault === 'hash') row.sha256 = '0'.repeat(64);
    } });
    if (fault === '404') delete web.routes[web.shardPaths[0]];
    const transport = syp805Fetch(web.routes);
    const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
    const path = p => p.split('/').slice(3).join('/');
    await assert.rejects(loader.fetchReleaseFile({ release, path: path(web.shardPaths[0]), ...transport, cryptoApi: webcrypto }),
      fault === 'size' ? /size mismatch/ : fault === 'hash' ? /SHA-256 mismatch/ : /HTTP status is not 200: 404/);
    await loader.fetchReleaseFile({ release, path: path(web.shardPaths[1]), ...transport, cryptoApi: webcrypto });
    assert.deepEqual(transport.calls.map(c => c.path), ['/version.json', web.manifestPath, ...web.shardPaths]);
  }
});

// Scenario: Given an unknown or unsafe path, a forged release, or a duplicate manifest path.
// Purpose: SYP805 rejects ambiguous or untrusted requests before any file fetch.
test('UnitT04_SYP805_rejects_unsafe_paths_and_ambiguous_releases', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  for (const path of ['domains/missing.json', 'domains/../version.json', 'https://example.test/x', 'domains/%2e%2e/x']) {
    await assert.rejects(loader.fetchReleaseFile({ release, path, ...transport, cryptoApi: webcrypto }), /path/);
  }
  await assert.rejects(loader.fetchReleaseFile({ release: { ...release }, path: 'domains/skills-index.json', ...transport, cryptoApi: webcrypto }), /release/);
  assert.equal(transport.calls.length, 2);
  const duplicate = syp805Web({ editManifest(m) { m.files.push({ ...m.files[0] }); } });
  const other = syp805Fetch(duplicate.routes);
  await assert.rejects(loader.fetchRelease({ ...other, cryptoApi: webcrypto }), /duplicate.*path/);
  assert.equal(other.calls.length, 2);
});

// Scenario: Given a validly hashed manifest with an invalid source identity or inconsistent current pointer.
// Purpose: SYP805 rejects incomplete source identity and a pointer that disagrees with the current revision.
test('UnitT05_SYP805_rejects_invalid_manifest_identity_and_pointer', async () => {
  for (const [options, message] of [
    [{ editManifest: m => { m.source.repository = 'untrusted/repo'; } }, /source/],
    [{ editManifest: m => { delete m.source.commit; } }, /source/],
    [{ editManifest: m => { delete m.source.dataSchemaVersion; } }, /source/],
    [{ editManifest: m => { delete m.source.textBatch; } }, /source/],
    [{ editVersion: v => { v.data_revision = 'b'.repeat(64); } }, /current revision mismatch/]
  ]) {
    const web = syp805Web(options); const transport = syp805Fetch(web.routes);
    await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), message);
    assert.ok(transport.calls.length <= 2);
  }
});

// Scenario: Given a verified descriptor, When its manifest is mutated or a request is cancelled.
// Purpose: SYP805 keeps authorization immutable and aborts the operation.
test('UnitT06_SYP805_freezes_release_and_honours_abort', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  assert.ok(Object.isFrozen(release.manifest.files[0]));
  const before = transport.calls.length;
  await assert.rejects(loader.fetchReleaseFile({ release, path: 'domains/skills-index.json', ...transport, cryptoApi: webcrypto, signal: AbortSignal.abort() }), { code: 'ABORTED' });
  assert.equal(transport.calls.length, before);
});

// Scenario: Given a release and a declared file, When each endpoint is fetched.
// Purpose: SYP805 revalidates version.json while allowing immutable revision data to use the browser cache.
test('UnitT07_SYP805_uses_default_cache_for_revision_data', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  await loader.fetchReleaseFile({ release, path: 'domains/skills-index.json', ...transport, cryptoApi: webcrypto });
  assert.deepEqual(transport.calls.map(c => c.init.cache), ['no-cache', 'default', 'default']);
});

// Scenario: Given a hash-valid manifest with two distinct adjacent rows exchanged, When loading it.
// Purpose: SYP805 enforces the published ASCII path ordering without requesting a domain file.
test('UnitT08_SYP805_rejects_unsorted_manifest', async () => {
  const web = syp805Web({ editManifest(m) { [m.files[0], m.files[1]] = [m.files[1], m.files[0]]; } });
  const transport = syp805Fetch(web.routes);
  await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), /manifest.*order/);
  assert.equal(transport.calls.length, 2);
});

// Scenario: Given a missing file, When a 404 response identifies the requested URL or a different/redirected URL.
// Purpose: SYP805 exposes a specific missing-file code only for a fixed, unredirected response.
test('UnitT09_SYP805_only_codes_fixed_unredirected_404', async () => {
  const web = syp805Web(); const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  const path = 'domains/skills-index.json';
  const missing = async (url, init) => ({ status: 404, ok: false, redirected: false, url });
  await assert.rejects(loader.fetchReleaseFile({ release, path, fetchImpl: missing, cryptoApi: webcrypto }), { code: 'RELEASE_FILE_NOT_FOUND' });
  for (const mutate of [response => { response.url = 'https://other.invalid/missing'; }, response => { response.redirected = true; }]) {
    const fetchImpl = async (url, init) => { const response = await missing(url, init); mutate(response); return response; };
    await assert.rejects(loader.fetchReleaseFile({ release, path, fetchImpl, cryptoApi: webcrypto }), error => error.code !== 'RELEASE_FILE_NOT_FOUND' && /HTTP status/.test(error.message));
  }
});

// Scenario: Given JSON null as version.json, When the latest release is requested.
// Purpose: SYP805 reports the controlled pointer validation error instead of dereferencing null.
test('UnitT10_SYP805_rejects_null_version_with_controlled_error', async () => {
  const web = syp805Web(); web.routes['/version.json'].body = 'null';
  const transport = syp805Fetch(web.routes);
  await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), { message: 'Web version.json is invalid' });
  assert.deepEqual(transport.calls.map(c => c.path), ['/version.json']);
});

// Scenario: Given independently malformed pointer or manifest identities, When fetching a release.
// Purpose: SYP805 rejects each identity failure at its own validation boundary.
test('UnitT11_SYP805_rejects_manifest_hash_schema_identity_and_revision', async () => {
  for (const [options, message] of [
    [{ editVersion: v => { v.game_releases[0].manifest_sha256 = '0'.repeat(64); } }, /manifest SHA-256 mismatch/],
    [{ editManifest: m => { m.schemaVersion = '0.0.0'; } }, /manifest schemaVersion/],
    [{ editManifest: m => { m.gameVersion = '9.9'; } }, /manifest identity mismatch/],
    [{ editManifest: m => { m.dataRevision = '0'.repeat(64); } }, /dataRevision hash mismatch/]
  ]) {
    const web = syp805Web(options); const transport = syp805Fetch(web.routes);
    await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), message);
    assert.equal(transport.calls.length, 2);
  }
  const web = syp805Web();
  const manifest = JSON.parse(web.routes[web.manifestPath].body);
  manifest.dataRevision = '0'.repeat(64);
  const body = JSON.stringify(manifest, null, 2) + '\n';
  web.routes[web.manifestPath].body = body;
  const version = JSON.parse(web.routes['/version.json'].body);
  version.game_releases[0].manifest_sha256 = createHash('sha256').update(body).digest('hex');
  web.routes['/version.json'].body = JSON.stringify(version);
  const transport = syp805Fetch(web.routes);
  await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), /manifest identity mismatch/);
});

// Scenario: Given a declared path or size outside the publication contract, When fetching its manifest.
// Purpose: SYP805 rejects unsafe paths and sizes before any domain request.
test('UnitT12_SYP805_rejects_manifest_path_and_size_boundaries', async () => {
  for (const edit of [
    row => { row.path = '../outside.json'; },
    row => { row.sizeBytes = 0; },
    row => { row.sizeBytes = 16 * 1024 * 1024 + 1; }
  ]) {
    const web = syp805Web({ editManifest: m => edit(m.files[0]) }); const transport = syp805Fetch(web.routes);
    await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), /manifest file path, size or SHA-256 is invalid/);
    assert.equal(transport.calls.length, 2);
  }
  for (const size of [1, 16 * 1024 * 1024]) {
    const web = syp805Web({ editManifest: m => { m.files[0].sizeBytes = size; } });
    await loader.fetchRelease({ ...syp805Fetch(web.routes), cryptoApi: webcrypto });
  }
});

// Scenario: Given current and earlier game releases, When an explicit earlier version is selected.
// Purpose: SYP805 follows the selected pointer and rejects an unavailable version.
test('UnitT13_SYP805_selects_explicit_game_version', async () => {
  const previous = syp805Web(); const otherVersion = '9.9'; const otherRevision = 'b'.repeat(64);
  const version = JSON.parse(previous.routes['/version.json'].body);
  version.game_version = otherVersion; version.data_revision = otherRevision;
  version.game_releases.push({ game_version: otherVersion, data_revision: otherRevision, manifest_sha256: 'c'.repeat(64), manifest_path: `/data/${otherRevision}/manifest.json` });
  previous.routes['/version.json'].body = JSON.stringify(version);
  const transport = syp805Fetch(previous.routes);
  const selected = await loader.fetchRelease({ ...transport, gameVersion: '0.0.0', cryptoApi: webcrypto });
  assert.equal(selected.manifest.gameVersion, '0.0.0');
  assert.deepEqual(transport.calls.map(c => c.path), ['/version.json', previous.manifestPath]);
  await assert.rejects(loader.fetchRelease({ ...transport, gameVersion: '8.8', cryptoApi: webcrypto }), /pointer is missing/);
});

// Scenario: Given a response stream that exceeds its declared size before a later chunk.
// Purpose: SYP805 stops and cancels the stream immediately at the byte boundary.
test('UnitT14_SYP805_cancels_oversized_file_stream', async () => {
  const web = syp805Web({ editManifest: m => { m.files.find(r => r.path === 'domains/skills-index.json').sizeBytes = 1; } });
  const transport = syp805Fetch(web.routes);
  const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
  let reads = 0; let cancelled = false;
  const fetchImpl = async url => ({ status: 200, ok: true, redirected: false, url,
    headers: { get: () => 'application/json' }, body: { getReader: () => ({
      async read() { reads++; return { done: false, value: new Uint8Array(reads === 1 ? 2 : 1) }; },
      cancel() { cancelled = true; }, releaseLock() {}
    }) } });
  await assert.rejects(loader.fetchReleaseFile({ release, path: 'domains/skills-index.json', fetchImpl, cryptoApi: webcrypto }), /exceeds the 1 byte limit/);
  assert.equal(reads, 1); assert.equal(cancelled, true);
});

const KIB = 1024;
const MIB = 1024 * KIB;
// Scenario: Web publishes one raw-mirror category in 512 KiB shards and another in the earlier 20 MiB shards.
// Purpose: SYP945 derives part size and count from each manifest and keeps the earlier format readable.
test('UnitT94_SYP945_reads_512KiB_and_20MiB_raw_mirror_shards', async () => {
  const { transport } = require('../helpers/source-data-server.cjs'); const data = fixture(); const partBytes = 512 * KIB;
  const blessings = transport(data, 'blessings', true, { partBytes, totalBytes: 2 * partBytes + 123 });
  const weapons = transport(data, 'weapons', true);
  assert.deepEqual(blessings.manifest.parts.map(x => x.sizeBytes), [partBytes, partBytes, 123]);
  const server = await localSource(data, { routes: { ...blessings.routes, ...weapons.routes } });
  try {
    const result = await loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi: webcrypto });
    assert.deepEqual(Buffer.from(result.files.blessings), blessings.bytes);
    assert.deepEqual(Buffer.from(result.files.weapons), weapons.bytes);
    assert.equal(server.requests.filter(x => /blessings\.part-/.test(x.url)).length, 3);
    assert.equal(server.requests.filter(x => /weapons\.part-/.test(x.url)).length, 2);
    assert.ok(!server.requests.some(x => /\/(blessings|weapons)\.json$/.test(x.url)));
  } finally { await server.close(); }
});

// Scenario: A raw-mirror manifest declares shards that disagree with the size of its first shard or exceed the bounds.
// Purpose: SYP945 rejects the layout before requesting any shard.
test('UnitT95_SYP945_rejects_inconsistent_raw_mirror_part_layout', async () => {
  const { transport } = require('../helpers/source-data-server.cjs'); const data = fixture(); const partBytes = 512 * KIB;
  const layout = sizes => sizes.map((sizeBytes, i) => ({ index: i + 1, path: 'blessings.part-' + String(i + 1).padStart(4, '0') + '.bin',
    offset: sizes.slice(0, i).reduce((a, b) => a + b, 0), sizeBytes, sha256: 'a'.repeat(64) }));
  for (const [label, sizes] of [
    ['short middle shard', [partBytes, partBytes - 1, partBytes]],
    ['long final shard', [partBytes, partBytes + 1]],
    ['empty final shard', [partBytes, 0]],
    ['one shard', [partBytes]],
    ['shard over 20 MiB', [20 * MIB + 1, 1]],
    ['too many shards', Array(513).fill(KIB)]
  ]) {
    const t = transport(data, 'blessings', true, { partBytes, totalBytes: 2 * partBytes + 1 });
    t.manifest.parts = layout(sizes); t.manifest.totalBytes = sizes.reduce((a, b) => a + b, 0);
    t.routes['blessings.manifest.json'].body = JSON.stringify(t.manifest);
    const server = await localSource(data, { routes: t.routes });
    try {
      await assert.rejects(loader.downloadSnapshot({ ...server, ...raw(data), cryptoApi: webcrypto }), /blessings manifest/, label);
      assert.ok(!server.requests.some(x => /blessings\.(part-|json)/.test(x.url)), label);
    } finally { await server.close(); }
  }
});

// Scenario: Web publishes /data/ rows larger than partBytes as raw-byte parts.
// Purpose: SYP945 joins the parts, verifies the logical row and produces the same snapshot as whole files.
test('UnitT96_SYP945_snapshot_joins_data_partBytes_rows', async () => {
  const data = withSkills(3);
  const plain = await fakeSkillDownload(data, skillTransport(data).routes).snapshot;
  const parted = skillTransport(data, { partBytes: KIB });
  const manifest = JSON.parse(parted.routes[parted.manifestPath].body);
  assert.ok(manifest.files.some(x => x.path === 'domains/skills-index.json' && x.partBytes === KIB));
  const { calls, snapshot } = fakeSkillDownload(data, parted.routes);
  const result = await snapshot;
  assert.deepEqual(Buffer.from(result.files.skills), Buffer.from(plain.files.skills));
  assert.equal(result.digest, plain.digest);
  assert.ok(calls.some(path => path.endsWith('/domains/skills-index.part-0002.bin')));
  assert.ok(!calls.some(path => path.endsWith('/domains/skills-index.json')));
  const base = parted.manifestPath.replace('manifest.json', 'domains/skills-index');
  for (const fault of ['hash', '404']) {
    const routes = { ...parted.routes };
    if (fault === 'hash') { const body = Buffer.from(routes[base + '.part-0002.bin'].body); body[0] ^= 1; routes[base + '.part-0002.bin'] = { body }; }
    else delete routes[base + '.part-0002.bin'];
    await assert.rejects(fakeSkillDownload(data, routes).snapshot, fault === 'hash' ? /SHA-256 mismatch/ : /HTTP status is not 200/);
  }
});

// Scenario: A verified release declares a partBytes row and one of its parts is damaged or missing.
// Purpose: SYP945 returns the joined logical bytes and keeps the per-file error codes.
test('UnitT97_SYP945_release_file_joins_parts_and_keeps_error_codes', async () => {
  const path = 'domains/skills-index.json';
  for (const fault of [null, 'hash', 'short', 'long', '404']) {
    const web = syp805Web({ partBytes: KIB }); const transport = syp805Fetch(web.routes);
    const release = await loader.fetchRelease({ ...transport, cryptoApi: webcrypto });
    const row = release.manifest.files.find(x => x.path === path);
    assert.equal(row.partBytes, KIB);
    const base = web.manifestPath.replace('manifest.json', 'domains/skills-index');
    const second = web.routes[base + '.part-0002.bin'];
    if (fault === 'hash') { second.body = Buffer.from(second.body); second.body[0] ^= 1; }
    if (fault === 'short') second.body = second.body.subarray(1);
    if (fault === 'long') second.body = Buffer.concat([second.body, Buffer.from('x')]);
    if (fault === '404') delete web.routes[base + '.part-0002.bin'];
    const request = loader.fetchReleaseFile({ release, path, ...transport, cryptoApi: webcrypto });
    if (fault) {
      await assert.rejects(request, { code: { hash: 'RELEASE_FILE_HASH_MISMATCH', short: 'RELEASE_FILE_SIZE_MISMATCH',
        long: 'RELEASE_FILE_SIZE_MISMATCH', '404': 'RELEASE_FILE_NOT_FOUND' }[fault] }, fault);
      continue;
    }
    const result = await request;
    assert.equal(result.bytes.length, row.sizeBytes);
    assert.equal(result.document.category, 'skills-index');
    const parts = transport.calls.map(c => c.path).filter(p => p.startsWith(base));
    assert.deepEqual(parts.sort(), Array.from({ length: Math.ceil(row.sizeBytes / KIB) }, (_, i) => base + '.part-' + String(i + 1).padStart(4, '0') + '.bin'));
    assert.deepEqual(await loader.verifyReleaseFile({ release, path, bytes: result.bytes, cryptoApi: webcrypto }), result);
  }
});

// Scenario: A validly hashed manifest declares a malformed partBytes value.
// Purpose: SYP945 rejects the release before requesting any file.
test('UnitT98_SYP945_rejects_invalid_partBytes_rows', async () => {
  for (const [label, edit] of [
    ['zero', r => { r.partBytes = 0; }], ['equal to size', r => { r.partBytes = r.sizeBytes; }],
    ['fraction', r => { r.partBytes = 1.5; }], ['string', r => { r.partBytes = '1024'; }],
    ['too many parts', r => { r.partBytes = 1; }], ['over 20 MiB', r => { r.partBytes = 20 * MIB + 1; r.sizeBytes = 20 * MIB + 2; }]
  ]) {
    const web = syp805Web({ editManifest(m) { edit(m.files.find(x => x.path === 'domains/skills-index.json')); } });
    const transport = syp805Fetch(web.routes);
    await assert.rejects(loader.fetchRelease({ ...transport, cryptoApi: webcrypto }), /partBytes|size/, label);
    assert.equal(transport.calls.length, 2, label);
  }
});
