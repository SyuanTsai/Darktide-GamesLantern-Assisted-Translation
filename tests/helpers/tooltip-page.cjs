'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { surface, source, root } = require('./build-tooltip.cjs');
const apiRoot = process.env.GLAT_BASELINE_ROOT || root;
const api = name => require(path.join(apiRoot, 'extension/shared', name + '.js'));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() { for (let i = 0; i < 50; i++) await Promise.resolve(); }
function page({ empty = false, failed = false } = {}) {
  const s = surface(), parent = s.anchor.parentElement;
  if (empty) s.anchor.remove();
  const gate = deferred();
  let loads = 0, clients = 0;
  // Substitute only the verified client boundary: the page, evidence provider,
  // production resolver, controller, adapter and UI all execute production code.
  // Like the real document session, each client caches its first result, even failure.
  const clientApi = { ...api('client'), createW10Client() {
    clients++;
    let pending;
    return { initialize() {
      if (!pending) {
        const attempt = ++loads;
        pending = gate.promise.then(() => failed && attempt === 1
          ? { status:'original', reason:'worker-unavailable', snapshot:null }
          : { status:'ready', source:'active', identity:source.identity, snapshot:source });
      }
      return pending;
    } };
  } };
  const filename = path.join(apiRoot, 'extension/shared/content-entry.js');
  const mod = { exports:{} };
  new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'))(
    name => name === './client.js' ? clientApi : require(path.resolve(path.dirname(filename), name)), mod, mod.exports);
  const runtime = { getManifest:() => ({ version:'0.2.37' }), sendMessage:() => { throw Error('unexpected transport'); } };
  const events = s.document.defaultView;
  const entry = mod.exports.startPage({ document:s.document, location:s.document.location, chrome:{ runtime },
    crypto:globalThis.crypto, addEventListener:events.addEventListener, removeEventListener:events.removeEventListener }, { legacyFixture: true });
  return { ...s, parent, gate, entry, loads:() => loads, clients:() => clients,
    text:() => entry.controls.querySelector('[role="status"]').textContent,
    enable:() => entry.controls.querySelector('button').fire('click'),
    replace(index = 1) { const next = surface(index); s.anchor.remove(); parent.replaceChildren(next.anchor); return next; } };
}
module.exports = { api, apiRoot, deferred, settle, page };
