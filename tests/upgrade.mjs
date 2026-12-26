import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, join, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shared = process.env.SCRIPTS_DIR || resolve(root, '../scripts');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const modern = await readFile(join(root, 'index.html'), 'utf8');
const stale = modern.replace('content="3"', 'content="2"')
  .replace('app-v3.css','index.css').replace('app-v3.js','index.js').replace('sw.js?v=3','sw.js');
const oldCSS = '.brand img { width: 100% } .workspace { display: block }';
const oldJS = 'window.legacyScript = true;';
const oldWorker = `
const CACHE = 'mqtt-client-v2';
const scope = self.registration.scope;
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c=>c.addAll(['./','./index.css','./index.js'].map(p=>new URL(p,scope).href))).then(()=>self.skipWaiting())));
self.addEventListener('activate', e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e=>{
 const url = new URL(e.request.url);
 if(e.request.mode==='navigate' && url.href.startsWith(scope)) e.respondWith(caches.match(scope).then(x=>x||fetch(e.request)));
 else if(url.href===scope+'index.css'||url.href===scope+'index.js') e.respondWith(caches.match(e.request).then(x=>x||fetch(e.request)));
});`;
let mode = 'legacy-http';
let staleNavigation = false;
let newerNavigation = false;
const assets = new Set(['app-v3.css','app-v3.js','manifest.json','icon.svg','icon-192.png','icon-512.png','sw.js']);
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server = createServer(async(req,res)=>{
  const url = new URL(req.url,'http://localhost');
  const path = url.pathname;
  const name = path === '/mqtt-demo/' ? 'index.html' : path.replace(/^\/mqtt-demo\//,'');
  if (name === 'index.html') {
    const old = mode !== 'modern' || (staleNavigation && !url.searchParams.has('v'));
    const html = mode === 'legacy-http' ? stale.replace(/<script>\s*if \("serviceWorker"[\s\S]*?<\/script>/,'') : old ? stale : newerNavigation && !url.searchParams.has("v") ? modern.replace('content="3"','content="4"') : modern;
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(html); return;
  }
  if (name === 'index.css' || name === 'index.js') {
    res.writeHead(200,{'Content-Type':types[extname(name)],'Cache-Control':'public,max-age=14400'}).end(name.endsWith('.css') ? oldCSS : oldJS); return;
  }
  if (name === 'sw.js' && mode !== 'modern') {
    res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(oldWorker); return;
  }
  const file = path === '/scripts/mqtt/mqtt.js' ? join(shared,'mqtt/mqtt.js') : assets.has(name) ? join(root,name) : null;
  if (!file) { res.writeHead(404).end(); return; }
  try { res.writeHead(200,{'Content-Type':types[extname(file)],'Cache-Control':'no-store'}).end(await readFile(file)); }
  catch { res.writeHead(404).end(); }
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
const url = `http://127.0.0.1:${server.address().port}/mqtt-demo/`;
let browser;
async function assertLayout(page,width) {
  await page.setViewportSize({width,height:844});
  await page.waitForFunction(width=>document.querySelector('.brand img').getBoundingClientRect().width===(width<=700?34:40),width);
  assert.equal(await page.locator('.workspace').evaluate(e=>getComputedStyle(e).display),width<=700?'flex':'grid');
  assert.equal(await page.locator('.traffic').isVisible(),width>700);
}
try {
  browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined});
  const warm = await browser.newContext({viewport:{width:390,height:844}});
  const page = await warm.newPage();
  console.log('warm legacy HTTP'); await page.goto(url);
  await page.waitForFunction(()=>window.legacyScript===true);
  assert.ok(await page.locator('.brand img').evaluate(e=>e.getBoundingClientRect().width)>100);
  // The browser retains deliberately stale unversioned CSS/JS on the same origin.
  mode = 'modern'; console.log('warm upgrade');
  await page.reload(); await assertLayout(page,390); await assertLayout(page,1280);
  await warm.close();

  mode = 'legacy-worker';
  const existing = await browser.newContext({viewport:{width:390,height:844}});
  const installed = await existing.newPage();
  console.log('old SW install'); await installed.goto(url);
  await installed.waitForFunction(()=>navigator.serviceWorker.controller);
  assert.ok(await installed.locator('.brand img').evaluate(e=>e.getBoundingClientRect().width)>100);
  assert.ok(await installed.evaluate(async()=> (await caches.keys()).includes('mqtt-client-v2')));
  // Install v3 from the versioned shell even when the bare navigation still serves stale HTML.
  console.log('old SW update'); mode = 'modern'; staleNavigation = true;
  await installed.evaluate(async()=> { window.previousController = navigator.serviceWorker.controller; await (await navigator.serviceWorker.getRegistration()).update(); });
  await installed.waitForFunction(()=>navigator.serviceWorker.controller && navigator.serviceWorker.controller !== window.previousController);
  await installed.waitForFunction(async()=> (await caches.keys()).includes('mqtt-client-v3') && !(await caches.keys()).includes('mqtt-client-v2'));
  console.log('old SW updated, reload'); await installed.reload(); await assertLayout(installed,390); await assertLayout(installed,1280);
  staleNavigation = false; newerNavigation = true;
  await installed.reload();
  assert.equal(await installed.locator('meta[name="mqtt-app-version"]').getAttribute("content"),"4");
  await existing.setOffline(true); await installed.reload(); await assertLayout(installed,390);
  assert.equal(await installed.locator('meta[name="mqtt-app-version"]').getAttribute("content"),"3");
  await existing.close();
  console.log('PASS: real browser stale HTTP CSS/JS + previous v2 service-worker cache upgrade, desktop/mobile layout, stale CDN navigation, offline recovery');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
