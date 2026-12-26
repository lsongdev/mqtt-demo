import { connect as mqttConnect } from '/scripts/mqtt/mqtt.js?v=5.18.1';

const $ = (id) => document.getElementById(id);
const workspace = document.querySelector('.workspace');
const MAX_MESSAGES = 500;
const MAX_PREVIEW = 16000;
const KEY = 'mqtt-quick-actions';
const defaults = { server: 'wss://broker.emqx.io:8084/mqtt', protocol: '4', clientId: '' };
let client = null;
let state = 'offline';
let subscriptions = new Map();
let messages = [];
let presets = [];
let received = 0, sent = 0;
let paused = false;
let pausedRows = [];
let pendingRender = false;
let installPrompt;

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
const options = load('mqtt-client-options', defaults);
$('server').value = typeof options?.server === 'string' ? options.server : defaults.server;
$('protocol').value = options?.protocol === '5' ? '5' : '4';
$('client-id').value = typeof options?.clientId === 'string' ? options.clientId : '';
const oldPresets = load(KEY, []);
if (Array.isArray(oldPresets)) {
  presets = oldPresets.filter(item => item && typeof item.label === 'string' && typeof item.topic === 'string' && typeof item.message === 'string')
    .map(item => ({label: item.label, topic: item.topic, message: item.message, qos: [0,1,2].includes(item.qos) ? item.qos : 0, retain: item.retain === true}));
}

function view(tab) {
  workspace.dataset.view = tab;
  document.querySelectorAll('[data-tab]').forEach(button => {
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => view(button.dataset.tab)));
$('show-workspace').addEventListener('click', () => { view('workspace'); $('server').focus(); });
function hint(id, text, error = false) {
  const el = $(id);
  el.textContent = text;
  el.hidden = !text;
  el.toggleAttribute('data-error', error);
}
function online() { return state === 'online' && client?.connected; }
function setState(next) {
  state = next;
  $('status').dataset.state = state;
  $('status').lastElementChild.textContent = ({
    offline: 'Disconnected', connecting: 'Connecting…', online: 'Connected', reconnecting: 'Reconnecting…', error: 'Connection error'
  })[state];
  $('connect').disabled = !!client;
  $('disconnect').disabled = !client;
  for (const id of ['server','username','password','client-id','protocol']) $(id).disabled = !!client;
  $('subscribe').disabled = !online();
  $('publish').disabled = !online();
  renderSubscriptions();
  renderPresets();
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function action(text, callback, disabled = false, title = '') {
  const button = element('button','button',text);
  button.type = 'button';
  button.disabled = disabled;
  button.title = title;
  button.addEventListener('click', callback);
  return button;
}
function validTopic(topic, filter = false) {
  if (!topic || topic.includes('\0') || new TextEncoder().encode(topic).length > 65535) return false;
  if (!filter) return !/[+#]/.test(topic);
  return topic.split('/').every((level, i, all) =>
    (!level.includes('+') || level === '+') && (!level.includes('#') || (level === '#' && i === all.length-1)));
}
function brokerURL(value) {
  const url = new URL(value.trim());
  if (!['ws:','wss:'].includes(url.protocol)) throw Error('Use an MQTT WebSocket URL (ws:// or wss://).');
  if (url.username || url.password || url.hash) throw Error('Use the authentication fields for credentials. URL fragments are not supported.');
  if (location.protocol === 'https:' && url.protocol !== 'wss:') throw Error('HTTPS pages require a secure wss:// broker.');
  return url.href;
}

$('connection-form').addEventListener('submit', event => {
  event.preventDefault();
  if (client) return;
  let url;
  try { url = brokerURL($('server').value); }
  catch (error) { hint('connection-hint', error.message, true); return; }
  let current;
  try {
    current = mqttConnect(url, {
      protocolVersion: Number($('protocol').value), clean: true,
      clientId: $('client-id').value.trim() || undefined,
      username: $('username').value || undefined, password: $('password').value || undefined,
      connectTimeout: 10000, reconnectPeriod: 2000, resubscribe: true,
      queueQoSZero: false
    });
  } catch (error) { hint('connection-hint', error.message, true); return; }
  client = current;
  const savedURL = new URL(url);
  savedURL.search = ''; // Query parameters may contain access tokens; keep them in memory.
  save('mqtt-client-options', { server: savedURL.href, protocol: $('protocol').value, clientId: $('client-id').value.trim() });
  setState('connecting');
  hint('connection-hint','Connecting to broker…');
  let firstConnection = true;
  current.on('connect', () => {
    if (client !== current) return;
    setState('online');
    hint('connection-hint','Connected. Ready to publish and subscribe.');
    if (firstConnection) { view('messages'); firstConnection = false; }
    renderMessages();
  });
  current.on('reconnect', () => {
    if (client !== current) return;
    setState('reconnecting');
    hint('connection-hint','Connection lost. Retrying…');
  });
  current.on('offline', () => {
    if (client !== current) return;
    setState('reconnecting');
    hint('connection-hint','Broker unavailable. Retrying…');
  });
  current.on('close', () => {
    if (client !== current) return;
    setState('reconnecting');
  });
  current.on('error', error => {
    if (client !== current) return;
    if (!current.connected) setState('error');
    hint('connection-hint', error.message || 'Unable to connect to broker.', true);
  });
  current.on('message', (topic, payload, packet) => {
    if (client === current) record('in', topic, payload.toString(), packet.qos, packet.retain);
  });
});
$('disconnect').addEventListener('click', () => {
  if (!client) return;
  const previous = client;
  client = null;
  subscriptions.clear();
  previous.end(true);
  setState('offline');
  renderMessages();
  hint('connection-hint','Disconnected.');
});
function renderSubscriptions() {
  const list = $('subscriptions');
  $('subscription-count').textContent = subscriptions.size;
  if (!subscriptions.size) { list.replaceChildren(element('li','hint','No active subscriptions')); return; }
  list.replaceChildren(...Array.from(subscriptions, ([topic,qos]) => {
    const li = element('li','item');
    const main = element('div','item-main');
    main.append(element('strong','',topic),element('small','',`QoS ${qos}`));
    li.append(main, action('Copy', () => { $('publish-topic').value = topic; view('messages'); }, /[+#]/.test(topic), 'Use topic in composer'));
    li.append(action('×', () => unsubscribe(topic), !online(), `Unsubscribe from ${topic}`));
    return li;
  }));
}
function unsubscribe(topic) {
  if (!online()) return;
  const current = client;
  current.unsubscribe(topic, error => {
    if (client !== current) return;
    if (error) { hint('connection-hint',error.message,true); return; }
    subscriptions.delete(topic);
    renderSubscriptions();
  });
}
$('subscription-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!online()) return;
  const topic = $('subscription-topic').value;
  if (!validTopic(topic,true)) { hint('connection-hint','Enter a valid MQTT topic filter.',true); return; }
  const current = client;
  const qos = Number($('subscribe-qos').value);
  current.subscribe(topic,{qos},(error,granted) => {
    if (client !== current) return;
    if (error || !granted?.length || granted[0].qos > 2) {
      hint('connection-hint',error?.message || 'Broker rejected this subscription.',true);
      return;
    }
    subscriptions.set(topic,granted[0].qos);
    renderSubscriptions();
    hint('connection-hint',`Subscribed to ${topic}`);
    if (! $('publish-topic').value && validTopic(topic)) $('publish-topic').value = topic;
    view('messages');
  });
});

function record(direction,topic,payload,qos,retain) {
  if (direction === 'in') received++; else sent++;
  const value = String(payload);
  messages.push({ direction, topic, value: value.length > MAX_PREVIEW ? value.slice(0, MAX_PREVIEW) + '\n… (preview truncated)' : value, qos, retain, at: new Date() });
  if (messages.length > MAX_MESSAGES) messages.shift();
  updateCounts();
  if (!paused) scheduleRender();
}
function updateCounts() {
  $('received-count').textContent = received;
  $('sent-count').textContent = sent;
  $('message-count').textContent = messages.length;
  $('mobile-count').textContent = received + sent;
}
function scheduleRender() {
  if (pendingRender) return;
  pendingRender = true;
  requestAnimationFrame(() => { pendingRender = false; if (!paused) renderMessages(); });
}
function renderMessages() {
  const log = $('message-scroll');
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 48;
  const filter = $('search').value.toLowerCase();
  const direction = $('direction').value;
  const visibleMessages = paused ? pausedRows : messages;
  const rows = visibleMessages.filter(m => (direction === 'all' || m.direction === direction) && (!filter || m.topic.toLowerCase().includes(filter) || m.value.toLowerCase().includes(filter)));
  $('empty').hidden = rows.length > 0;
  $('empty').querySelector('h3').textContent = messages.length ? 'No matching messages' : 'No messages yet';
  $('empty').querySelector('p').textContent = messages.length ? 'Try another topic or payload filter.' : online() ? 'Subscribe to a topic or publish your first message.' : 'Connect to a broker, then subscribe to a topic or publish a message.';
  $('show-workspace').hidden = !!messages.length;
  $('messages').replaceChildren(...rows.map(m => {
    const li = element('li');
    const head = element('div','message-head');
    head.append(element('span',`direction ${m.direction}`,m.direction === 'in' ? '↓ RX' : '↑ TX'),
      element('span','message-topic',m.topic),
      element('span','',`QoS ${m.qos ?? 0}${m.retain ? ' · RETAIN' : ''}`));
    const time = element('time','',m.at.toLocaleTimeString());
    time.dateTime = m.at.toISOString();
    head.append(time);
    li.append(head,element('pre','message-body',m.value || '(empty payload)'));
    return li;
  }));
  if (follow) log.scrollTop = log.scrollHeight;
}
$('search').addEventListener('input', renderMessages);
$('direction').addEventListener('change',renderMessages);
$('pause').addEventListener('click',() => {
  paused = !paused;
  pausedRows = paused ? [...messages] : [];
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  $('pause').setAttribute('aria-pressed',String(paused));
  $('paused-indicator').hidden = !paused;
  if (!paused) renderMessages();
});
$('clear').addEventListener('click', () => {
  messages = []; pausedRows = []; received = sent = 0;
  updateCounts(); renderMessages();
});

function draft() {
  return {topic:$('publish-topic').value, message:$('payload').value, qos:Number($('publish-qos').value), retain:$('retain').checked};
}
function publish(data) {
  if (!online()) { hint('publish-hint','Connect to a broker first.',true); return; }
  if (!validTopic(data.topic)) { hint('publish-hint','Enter a topic without wildcards (+ or #).',true); return; }
  const current = client;
  current.publish(data.topic,data.message,{qos:data.qos,retain:data.retain},error => {
    if (client !== current) return;
    if (error) { hint('publish-hint',error.message,true); return; }
    record('out',data.topic,data.message,data.qos,data.retain);
    hint('publish-hint',`Published to ${data.topic}`);
  });
}
$('publish-form').addEventListener('submit',event => {event.preventDefault(); publish(draft());});
function renderPresets() {
  const list = $('quick-actions');
  $('quick-count').textContent = presets.length;
  if (!presets.length) { list.replaceChildren(element('li','hint','No saved presets')); return; }
  list.replaceChildren(...presets.map((item,index) => {
    const li = element('li','item');
    const main = element('div','item-main');
    main.append(element('strong','',item.label),element('small','',item.topic));
    li.append(main,action('Load', () => {
      $('publish-topic').value = item.topic; $('payload').value = item.message;
      $('publish-qos').value = item.qos; $('retain').checked = item.retain; view('messages');
    }),action('Send',() => {publish(item); view('messages');},!online(),`Publish ${item.label}`),action('×',() => {
      const next = presets.filter((_,i) => i !== index);
      if (save(KEY,next)) { presets = next; renderPresets(); }
      else hint('connection-hint','Could not save changes to this device.',true);
    },false,`Remove ${item.label}`));
    return li;
  }));
}
$('save-preset').addEventListener('click', () => {
  if (!validTopic($('publish-topic').value)) { hint('publish-hint','Enter a valid publish topic first.',true); return; }
  $('preset-name').value = '';
  $('preset-dialog').showModal();
});
$('cancel-preset').addEventListener('click',() => $('preset-dialog').close());
$('preset-form').addEventListener('submit',event => {
  event.preventDefault();
  const label = $('preset-name').value.trim();
  if (!label) return;
  const next = [...presets,{label,...draft()}];
  if (!save(KEY,next)) { hint('publish-hint','Could not save preset to this device.',true); $('preset-dialog').close(); return; }
  presets = next; $('preset-dialog').close(); renderPresets();
  hint('publish-hint',`Saved preset “${label}”`);
});

window.addEventListener('beforeinstallprompt',event => {
  event.preventDefault(); installPrompt = event; $('install').hidden = false;
});
$('install').addEventListener('click',async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  $('install').hidden = true;
});
window.addEventListener('appinstalled',() => {installPrompt = null; $('install').hidden = true;});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn);
setState('offline'); renderMessages();
