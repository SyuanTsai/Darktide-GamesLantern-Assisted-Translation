const http = require('node:http');
const { createHash } = require('node:crypto');
const { fixture } = require('./source-data-fixture.cjs');
const ORIGIN = 'https://darktide.tw-syuan.com';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

const encode = doc => JSON.stringify(doc, null, 2) + '\n';

function weaponDomains(data, { weaponLayout, editWeaponIndex, editWeaponShard }) {
  const isSeries = weaponLayout === 'series';
  const index = { gameVersion: data.weapons.gameVersion, category: 'weapons-index', items: [] };
  if (isSeries) Object.assign(index, { schemaVersion: '1.0.0', families: {} });
  const shards = new Map();
  for (const item of data.weapons.items) {
    const { family, mark } = item.values;
    const group = isSeries ? family.replace(/_p\d+$/, '') : family;
    const path = 'domains/weapons/' + group + '-' + hash(group).slice(0, 16) + '.json';
    if (!shards.has(path)) {
      shards.set(path, { ...data.weapons, items: [], ...(isSeries ? { seriesId: group } : {}) });
    }
    shards.get(path).items.push(structuredClone(item));
    index.items.push({ id: item.id, name: structuredClone(item.name), family, mark, path, ...(isSeries ? { seriesId: group } : {}) });
  }
  editWeaponIndex?.(index);
  const payloads = { 'domains/weapons-index.json': encode(index) };
  for (const [path, shard] of shards) {
    editWeaponShard?.(shard, path);
    payloads[path] = encode(shard);
  }
  return payloads;
}

// Mirrors the Web byte-part rule: a file larger than partBytes is published as
// <path without .json>.part-NNNN.bin raw-byte parts and its row gains partBytes.
function splitRoutes(path, body, partBytes) {
  const bytes = Buffer.from(body);
  if (!partBytes || bytes.length <= partBytes) return [[path, body]];
  const base = path.slice(0, -'.json'.length);
  return Array.from({ length: Math.ceil(bytes.length / partBytes) }, (_, i) =>
    [base + '.part-' + String(i + 1).padStart(4, '0') + '.bin', bytes.subarray(i * partBytes, (i + 1) * partBytes)]);
}

function skillTransport(data = fixture(), { editIndex, editShard, editManifest, editVersion, serializeShard = encode, weaponLayout, editWeaponIndex, editWeaponShard, partBytes } = {}) {
  const { items, ...fields } = data.skills;
  const { gameVersion, schemaVersion } = fields;
  const indexPath = 'domains/skills-index.json';
  const payloads = {};
  const index = { gameVersion, category: 'skills-index', schemaVersion, items: items.map((item, i) => {
    const path = 'domains/skills/skill-' + i.toString(16).padStart(16, '0') + '.json';
    const shard = { ...fields, items: [structuredClone(item)] };
    editShard?.(shard, i);
    payloads[path] = serializeShard(shard);
    const { id, key, name, official, explanation, values } = item;
    return { id, key, name, official, explanation, values, path };
  }) };
  editIndex?.(index);
  payloads[indexPath] = encode(index);
  const skillShards = Object.keys(payloads).filter(path => path !== indexPath);
  Object.assign(payloads, weaponDomains(data, { weaponLayout, editWeaponIndex, editWeaponShard }));
  const files = Object.entries(payloads).reverse().map(([path, body]) => ({
    kind: path === indexPath ? 'skills-index' : path.startsWith('domains/skills/') ? 'skill'
      : path === 'domains/weapons-index.json' ? 'weapons-index' : 'weapon-family',
    path, sizeBytes: Buffer.byteLength(body), sha256: hash(body), dependencies: [],
    ...(partBytes && Buffer.byteLength(body) > partBytes ? { partBytes } : {})
  }));
  const manifest = { schemaVersion: '3.1.0', gameVersion, source: {}, files };
  editManifest?.(manifest);
  manifest.dataRevision ??= hash(encode(manifest));
  const base = '/data/' + manifest.dataRevision + '/';
  const manifestPath = base + 'manifest.json';
  const manifestBody = encode(manifest);
  const version = { schema_version: 3, game_version: gameVersion, data_revision: manifest.dataRevision, game_releases: [{
    game_version: gameVersion, data_revision: manifest.dataRevision, manifest_path: manifestPath, manifest_sha256: hash(manifestBody)
  }] };
  editVersion?.(version);
  const routes = Object.fromEntries(Object.entries(payloads).flatMap(([path, body]) =>
    splitRoutes(path, body, partBytes).map(([name, bytes]) => [base + name, { body: bytes }])));
  routes[manifestPath] = { body: manifestBody };
  routes['/version.json'] = { body: encode(version) };
  return { routes, manifestPath, shardPaths: skillShards.map(path => base + path) };
}

async function localSource(data = fixture(), options = {}) {
  const requests = [];
  let webRoutes;
  const server = http.createServer((req, res) => {
    const filename = req.url.split('/').pop();
    const name = filename.replace('.json', '');
    if (req.url === '/version.json') webRoutes = skillTransport(data).routes;
    const route = options.routes?.[req.url] ?? options.routes?.[filename] ?? webRoutes?.[req.url];
    if (route) { res.writeHead(route.status || 200, { 'content-type': route.mime || (filename.endsWith('.bin') ? 'application/octet-stream' : 'application/json; charset=utf-8'), ...(route.headers || {}) }); res.end(route.body); return; }
    if (!req.url.startsWith('/source-data/') || name === 'skills' || filename.endsWith('.manifest.json') || filename.endsWith('.bin')) { res.writeHead(404); res.end(); return; }
    const body = options.body ? options.body(name) : JSON.stringify(data[name]);
    res.writeHead(options.status || 200, { 'content-type': options.mime || 'application/json; charset=utf-8',
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD',
      'cache-control': name === 'current' ? 'no-cache, must-revalidate' : 'public, max-age=31536000, immutable' });
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { requests, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
    async fetchImpl(url, init) {
      requests.push({ url, init });
      if (options.error) throw new Error('offline');
      const response = await fetch('http://127.0.0.1:' + server.address().port + new URL(url).pathname, init);
      return { status: response.status, ok: response.ok, redirected: false, url: options.finalUrl || url,
        headers: response.headers, body: response.body };
    } };
}
function raw(data = fixture()) {
  const encode = x => new TextEncoder().encode(JSON.stringify(x));
  return { currentBytes: encode(data.current), files: Object.fromEntries(['skills', 'weapons', 'blessings', 'terms'].map(k => [k, encode(data[k])])) };
}
// sharded uses partBytes-sized raw-byte shards (default: the earlier 20 MiB format). The JSON is
// padded with trailing spaces to totalBytes, or to one byte more than one shard.
function transport(data = fixture(), category = 'weapons', sharded = false, { partBytes = 20 * 1024 * 1024, totalBytes } = {}) {
  let bytes = Buffer.from(JSON.stringify(data[category]));
  if (sharded) bytes = Buffer.concat([bytes, Buffer.alloc((totalBytes ?? partBytes + 1) - bytes.length, 32)]);
  const chunks = sharded ? Array.from({ length: Math.ceil(bytes.length / partBytes) }, (_, i) => bytes.subarray(i * partBytes, (i + 1) * partBytes)) : [bytes];
  let offset = 0; const routes = {};
  const parts = chunks.map((chunk, i) => {
    const path = sharded ? category + '.part-' + String(i + 1).padStart(4, '0') + '.bin' : category + '.json';
    routes[path] = { body: chunk }; const part = { index: i + 1, path, offset, sizeBytes: chunk.length, sha256: hash(chunk) };
    offset += chunk.length; return part;
  });
  const manifest = { transportSchemaVersion: '1.0.0', representation: sharded ? 'raw-byte-shards' : 'single', gameVersion: data.current.gameVersion,
    category, totalBytes: bytes.length, totalSha256: hash(bytes), parts };
  routes[category + '.manifest.json'] = { body: JSON.stringify(manifest) };
  return { routes, manifest, bytes };
}
module.exports = { localSource, raw, transport, skillTransport, ORIGIN };
