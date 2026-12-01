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

function fakeSkillDownload(data, routes, onShard = async () => {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const pathname = new URL(url).pathname;
    calls.push(pathname);
    if (pathname.includes('/domains/skills/')) await onShard(pathname, init.signal);
    const legacy = /^\/source-data\/[^/]+\/(weapons|blessings|terms)\.json$/.exec(pathname);
    const route = routes[pathname] ?? (legacy && { body: JSON.stringify(data[legacy[1]]) });
    const response = new Response(route?.body, { status: route?.status ?? (route ? 200 : 404),
      headers: { 'content-type': 'application/json; charset=utf-8' } });
    return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
  };
  return { calls, snapshot: loader.downloadSnapshot({ ...raw(data), fetchImpl, cryptoApi: webcrypto }) };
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
    [{ editShard: (doc, i) => { if (i === 1) doc.items.push(doc.items[0]); } }, /skill shard.*exactly one item/],
    [{ editShard: (doc, i) => { if (i === 1) doc.extra = 'wrong'; } }, /skill shard.*top-level fields mismatch/]
  ]) {
    const { routes } = skillTransport(data, options);
    const { calls, snapshot } = fakeSkillDownload(data, routes);
    await assert.rejects(snapshot, message);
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
