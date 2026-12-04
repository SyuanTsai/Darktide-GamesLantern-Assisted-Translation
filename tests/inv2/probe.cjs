'use strict';
// Read-only acquisition for inv2. No installation, authentication, form submission or API writes.
const fs = require('node:fs');
const path = require('node:path');
const loader = require('../../extension/shared/loader.js');
const { loadRuntime } = require('../w10/browser-runtime.cjs');
const dir = path.join(__dirname, 'fixtures');
fs.mkdirSync(dir, { recursive: true });
async function main() {
  if (process.argv.includes('--summary')) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'source-skills.json')));
    const xs = s.documents.skills.items;
    const selected = [xs.find(x => x.name.en === 'Walk It Off'), ...xs.filter(x => x.official.en && !x.official.en.includes('{')).slice(0, 4)];
    for (const x of selected) console.log(JSON.stringify({ id: x.id, name: x.name, official: x.official, params: x.values.params, aliases: x.aliases }));
    const tokens = [...new Set(xs.flatMap(x => [...(x.official.en + x.official.zh).matchAll(/\{([^}]+)\}/g)].map(m => m[1].split(':').slice(1).join(':'))))];
    const problematic = xs.flatMap(x => Object.entries(x.values.params).filter(([k,v]) => v.unknown || Array.isArray(v.value) || typeof v.value !== 'number').map(([key,value]) => ({id:x.id,key,value})));
    console.log(JSON.stringify({tokens, problematicCount:problematic.length, examples:problematic.slice(0,12)}));
    console.log(JSON.stringify({ items: xs.length, enTemplates: xs.filter(x => /[{}]/.test(x.official.en)).length, zhTemplates: xs.filter(x => /[{}]/.test(x.official.zh)).length, enNull: xs.filter(x => x.official.en == null).length, zhNull: xs.filter(x => x.official.zh == null).length }));
  }
  if (process.argv.includes('--data')) {
    const requests = [];
    const fetchImpl = async (url, options) => {
      if (options?.method && options.method !== 'GET') throw Error('GET only');
      const response = await fetch(url, options);
      requests.push({ url, status: response.status });
      return response;
    };
    const { currentBytes } = await loader.fetchCurrent({ fetchImpl });
    const result = await loader.downloadSnapshot({ currentBytes, fetchImpl });
    const snapshot = result.snapshot || result;
    const skills = snapshot.documents.skills;
    // Other categories were validated by the production loader, but only skill-related
    // documents are retained for this renderer investigation.
    fs.writeFileSync(path.join(dir, 'source-skills.json'), JSON.stringify({
      identity: snapshot.identity, documents: { skills, terms: snapshot.documents.terms,
        weapons: { items: [] }, blessings: { items: [] } },
      provenance: { capturedAt: new Date().toISOString(), current: JSON.parse(Buffer.from(currentBytes)), requests,
        note: 'Production loader verified all categories; fixture retains only skills and terms.' }
    }, null, 2) + '\n');
    console.log(JSON.stringify({ identity: snapshot.identity, skills: skills.items.length,
      walk: skills.items.filter(x => /Walk It Off/i.test(x.name.en)).map(x => ({ id: x.id, name: x.name, official: x.official })), requests: requests.length }));
  }
  if (process.argv.includes('--dom')) {
    const runtime = loadRuntime();
    const browser = await runtime.playwright.chromium.launch({ executablePath: runtime.executablePath, headless: true });
    try {
      const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
      await context.route('**/*', route => {
        const r = route.request();
        if (r.method() !== 'GET' || ['image', 'media', 'font'].includes(r.resourceType())) return route.abort();
        const host = new URL(r.url()).hostname;
        return (host === 'gameslantern.com' || host.endsWith('.gameslantern.com')) ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      for (const route of ['/abilities/walk-it-off', '/build-editor']) {
        const response = await page.goto('https://darktide.gameslantern.com' + route, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(2000);
        const summary = await page.evaluate(() => ({ title: document.title,
          details: [...document.querySelectorAll('div.shadow-md.border.max-w-sm')].map(e => e.outerHTML),
          walkElements: [...document.querySelectorAll('*')].filter(e => e.childElementCount === 0 && /walk it off/i.test(e.textContent)).slice(0, 12).map(e => e.outerHTML),
          tooltips: [...document.querySelectorAll('#gameslantern-tooltip, #darktide-build-editor div.fixed.max-w-sm.w-full.pointer-events-none')].map(e => e.outerHTML),
          editor: !!document.querySelector('#darktide-build-editor'),
          editorOutline: [...document.querySelectorAll('#darktide-build-editor [title], #darktide-build-editor img')].slice(0, 12).map(e => e.outerHTML),
          text: document.body.innerText.slice(0, 1800) }));
        fs.writeFileSync(path.join(dir, route.includes('abilities') ? 'live-ability.json' : 'live-editor.json'), JSON.stringify({ url: page.url(), status: response.status(), capturedAt: new Date().toISOString(), ...summary }, null, 2) + '\n');
        console.log(JSON.stringify({ route, status: response.status(), ...summary }));
      }
    } finally { await browser.close(); }
  }
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });
