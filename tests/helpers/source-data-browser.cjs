const fs = require('node:fs'); const path = require('node:path');
const { skillTransport } = require('./source-data-server.cjs');
const files = ['source-data-contract.js','loader.js','document-session.js','client.js','native-identity.js','view-model.js','presentation.js','production-dataset.js','dom-adapter.js','dom-controller.js','content-entry.js'];
function detailHtml(data) {
  const item = data.skills.items[0];
  const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return '<!doctype html><html><body><div class="shadow-md border max-w-sm"><div class="text-lg">' + escape(item.name.en) + '</div><div class="font-normal leading-5">' + item.official.en.split('\n\n').map(escape).join('<br><br>') + '</div></div></body></html>';
}
function source(file) { return fs.readFileSync(path.join(__dirname, '../../extension/shared', file), 'utf8'); }
function snapshotRoutes(data) {
  const { routes } = skillTransport(data, { weaponLayout: 'series' });
  routes['/source-data/current.json'] = { body: JSON.stringify(data.current) };
  for (const category of ['blessings', 'terms']) {
    routes[`/source-data/${data.current.gameVersion}/${category}.json`] = { body: JSON.stringify(data[category]) };
  }
  return routes;
}

async function seedDownloadedSnapshot(routes) {
  const fetchImpl = async url => {
    const route = routes[new URL(url).pathname];
    const response = new Response(route?.body, { status: route ? 200 : 404, headers: { 'content-type': 'application/json; charset=utf-8' } });
    return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
  };
  const { currentBytes } = await W10SharedLoader.fetchCurrent({ fetchImpl });
  const snapshot = await W10SharedLoader.downloadSnapshot({ currentBytes, fetchImpl });
  const store = W10SharedSnapshotStore.createSnapshotStore();
  try {
    await store.commitSnapshot({ checkToken: await store.beginCheck(), snapshot });
  } finally {
    store.close();
  }
}

module.exports = { files, detailHtml, source, snapshotRoutes, seedDownloadedSnapshot };
