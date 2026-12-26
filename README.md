# MQTT Client

A no-build, responsive MQTT-over-WebSocket client with a local message console, subscriptions, publishing and reusable presets. [Open MQTT Client](https://lsong.org/mqtt-demo/).

- MQTT 3.1.1 / 5.0 over WebSocket, optional username/password and client ID.
- Subscribe to multiple topic filters, view received and published messages, QoS, retain flags, and filter the bounded message history.
- Save named publish presets on the device; previous Quick send presets are preserved.
- Connection state and automatic reconnect; explicit Disconnect stops reconnecting.
- Desktop split layout and mobile workspace/messages tabs, light/dark appearance.
- Installable PWA. Chrome: Install; Safari on iOS: Share → Add to Home Screen. After the service worker has cached the app shell, it opens offline, but broker connection requires network access.

A broker must expose a WebSocket listener and allow your client to connect. HTTPS pages require wss://. Only connect to brokers you are authorized to use; public test brokers are shared and not private. Credentials and broker URL query parameters are kept in memory only; saved presets and non-secret connection settings use browser localStorage. Message history is in memory and capped at 500 entries.

The pinned MQTT.js browser ESM distribution is shared at [scripts/mqtt/mqtt.js](https://lsong.org/scripts/mqtt/mqtt.js). The deployed app and shared scripts must be served on the same origin. For local testing, serve both directories at /mqtt-demo/ and /scripts/ under a common HTTP root. No app build or transpiler is required. Deploy CSS/JS with new release-specific filenames (app-v3.css and app-v3.js here), update the HTML release marker and service-worker cache manifest together. The worker validates the shell version before activation, uses fresh navigation responses with a verified offline fallback, and replaces the previous cache on activation. The unversioned index.css/index.js are compatibility imports, not primary app assets.

## Development checks

With a local `mosquitto` binary (WebSocket support), Node.js, and the shared `scripts` checkout beside this repository:

```sh
npm ci
npx playwright install chromium
npm test
```

The smoke test starts an anonymous loopback-only temporary broker and HTTP server, exercises real MQTT traffic and reconnection, and checks mobile layout and offline loading. Set `CHROME_PATH` to use an installed Chromium/Chrome browser or `SCRIPTS_DIR` to point to the shared scripts checkout. Dependencies are development-only; GitHub Pages serves the static files directly.
