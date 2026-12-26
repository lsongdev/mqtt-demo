import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, dirname, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shared = process.env.SCRIPTS_DIR || resolve(root,'../scripts');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const tmp = await mkdtemp(join(tmpdir(),'mqtt-smoke-'));
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const listener = createTcpServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port = listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const config = join(tmp,'mosquitto.conf');
await writeFile(config,`listener ${port} 127.0.0.1\nprotocol websockets\nallow_anonymous true\npersistence false\n`);
const assets = new Set(['index.html','index.css','index.js','app-v3.css','app-v3.js','manifest.json','icon.svg','icon-192.png','icon-512.png','sw.js']);
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server = createServer(async(req,res)=>{
  const path = new URL(req.url,'http://localhost').pathname;
  const name = path === '/mqtt-demo/' ? 'index.html' : path.replace(/^\/mqtt-demo\//,'');
  const file = path === '/scripts/mqtt/mqtt.js' ? join(shared,'mqtt/mqtt.js') : assets.has(name) ? join(root,name) : null;
  if(!file) { res.writeHead(404).end(); return; }
  try { res.writeHead(200,{'Content-Type':types[extname(file)],'Cache-Control':'no-store'}).end(await readFile(file)); }
  catch { res.writeHead(404).end(); }
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const url = `http://127.0.0.1:${server.address().port}/mqtt-demo/`;
let broker, browser;
function startBroker() {
  broker = spawn(process.env.MOSQUITTO || 'mosquitto',['-c',config],{stdio:['ignore','ignore','pipe']});
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Broker startup timed out')),5000);
    broker.stderr.on('data',data=>{ if(data.toString().includes('running')) {clearTimeout(timer);resolve();} });
    broker.once('error',err=>{clearTimeout(timer);reject(err);});
    broker.once('exit',code=>{clearTimeout(timer);reject(Error('Broker exited '+code));});
  });
}
async function stopBroker() {
  if(broker?.exitCode===null) { const done=once(broker,'exit'); broker.kill(); await done; }
}
try {
  await startBroker();
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined});
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  const page=await context.newPage(), errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const count=async(id,value)=>page.waitForFunction(([id,value])=>document.getElementById(id).textContent===String(value),[id,value]);
  await page.goto(url);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  assert.equal(await page.locator('.brand img').evaluate(el=>el.getBoundingClientRect().width),40);
  assert.equal(await page.locator('.workspace').evaluate(el=>getComputedStyle(el).display),'grid');
  await page.locator('#server').fill(`ws://127.0.0.1:${port}/mqtt`);
  await page.locator('#connect').click();
  await page.waitForSelector('#status[data-state=online]');
  await page.locator('#subscription-topic').fill('test/local/#');
  await page.locator('#subscribe-qos').selectOption('1');
  await page.locator('#subscribe').click();
  await page.waitForSelector('#subscriptions .item');
  await page.locator('#publish-topic').fill('test/local/state');
  await page.locator('#payload').fill('{"state":"on"}');
  await page.locator('#publish-qos').selectOption('1');
  await page.locator('#publish').click();
  await count('received-count',1); await count('sent-count',1);
  await page.waitForFunction(()=>document.querySelectorAll('#messages li').length===2);
  await page.locator('#save-preset').click();
  await page.locator('#preset-name').fill('Light on');
  await page.locator('#preset-form button[type=submit]').click();
  await page.waitForSelector('#quick-actions .item');
  await page.locator('#pause').click();
  await page.locator('#quick-actions button').filter({hasText:'Send'}).click();
  await count('received-count',2); await count('sent-count',2);
  assert.equal(await page.locator('#messages li').count(),2);
  await page.locator('#pause').click();
  assert.equal(await page.locator('#messages li').count(),4);
  await page.locator('#direction').selectOption('in');
  assert.equal(await page.locator('#messages li').count(),2);
  await page.locator('#search').fill('no match');
  assert.equal(await page.locator('#messages li').count(),0);
  await page.locator('#search').fill('');
  await page.locator('#direction').selectOption('all');
  await stopBroker();
  await page.waitForSelector('#status[data-state=reconnecting], #status[data-state=error]');
  await startBroker();
  await page.waitForSelector('#status[data-state=online]');
  await delay(400);
  await page.locator('#publish').click();
  await count('received-count',3); await count('sent-count',3);
  await page.locator('#subscriptions button').filter({hasText:'×'}).click();
  await count('subscription-count',0);
  await page.locator('#publish').click();
  await count('sent-count',4);
  assert.equal(await page.locator('#received-count').textContent(),'3');
  await page.locator('#disconnect').click();
  await page.waitForSelector('#status[data-state=offline]');
  await page.locator('#advanced summary').click();
  await page.locator('#protocol').selectOption('5');
  await page.locator('#connect').click();
  await page.waitForSelector('#status[data-state=online]');
  await page.locator('#disconnect').click();
  await page.reload(); await page.waitForSelector('#quick-actions .item');
  assert.equal(await page.locator('#server').inputValue(),`ws://127.0.0.1:${port}/mqtt`);
  assert.equal(await page.locator('#password').inputValue(),'');
  for(const width of [320,390,700,1280]) {
    await page.setViewportSize({width,height:844});
    await delay(100);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    if(width<=700) {assert.equal(await page.locator('.brand img').evaluate(el=>el.getBoundingClientRect().width),34); assert.equal(await page.locator('.workspace').evaluate(el=>getComputedStyle(el).display),'flex'); assert.equal(await page.locator('.traffic').isVisible(),false); await page.locator('[data-tab=messages]').click(); await page.locator('#publish').waitFor(); await page.locator('[data-tab=workspace]').click(); await page.locator('#connect').waitFor();}
  }
  await context.setOffline(true);
  await page.reload(); await page.waitForSelector('#connect');
  assert.equal(await page.locator('#quick-actions .item').count(),1);
  assert.deepEqual(errors,[]);
  console.log('PASS: MQTT 3.1.1 & 5, QoS1 publish/subscription, reconnect/resubscribe, pause/filter, presets, unsubscribe, responsive 320–1280px, offline reload');
} finally {
  await browser?.close();
  await stopBroker();
  await new Promise(resolve=>server.close(resolve));
  await rm(tmp,{recursive:true,force:true});
}
