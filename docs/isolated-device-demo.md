# Isolated Device Demo

## Packaging Contract

Inject `window.__BLINKER_DEMO__ = true` synchronously before any Angular application
scripts. Only the literal boolean enables the demo. It is sampled at module load;
changing it after bootstrap does not switch a running session. There is no URL,
localStorage, production environment, or ordinary user-settings toggle.

The separate `screenshot-online.html` entry also sets
`window.__BLINKER_DEMO_SCREENSHOT__ = true` before bootstrap. Only in that entry,
the title and status use ordinary APP/online wording for screenshots. Transport
isolation and local-only control echo are unchanged. Reloading the resulting home
URL exits this temporary mode; open the screenshot entry again to re-enable it.

Use the separately owned Android demo package and distinct app name/ID. Do not
copy account credentials into packaged assets. No changes were made here to
`android-demo`, speech files, or Xiaozhi cloud/bridge responses.

The actual provider in `app.module.ts` imports `core/services/device.service.ts`.
The production configuration replaces only the environment file, not that service
with `device.service.pwa.ts`.

## Behavior

- Home identifies the app as Blinker Demo; statuses explicitly say simulated online.
- Four bundled boards load without a backend or login: ESP8266, ESP32, ESP32-C3,
  ESP32-S3, with Chinese demo labels and Chinese local actions.
- IDs are `DEMO82660001`, `DEMOESP32001`, `DEMO32C30001`, `DEMO32S30001`.
  Their first 12 characters are unique for legacy device indexing.
- Standard controls: `switch`, `b1`, `b2`, `s1`. Button/slider echo uses the same
  data values and loaded/dataKeys notifications as the existing controls.
- One bounded read of the current backend device list can replace the fixture.
  Existing device names are retained, all returned devices are simulated, and no
  MQTT credentials are fetched. Failure/empty list leaves the four fallback boards.
- Device configurations can be read from existing caches/backend. Demo edits and
  local actions stay in memory; demo values do not overwrite normal device caches,
  auth, server configurations, or device order. Refreshing the app resets demo edits.
- Normal app settings and the existing speech/assistant configuration are not reset.

## Safety Boundary

`sendData` intercepts demo commands before schema validation, queues, or encoding.
Direct `pubMessage` and `send2ble` calls also terminate in the local simulator.
MQTT connections, discovery, LAN WebSockets, BLE, account snapshots and history
requests never reach physical device transports in demo mode. Disabled devices
remain disabled for control. Unsupported protocol, OTA and malformed commands are
not reported as simulated successes.

The HTTP interceptor permits only read-only device list/config/catalog endpoints
within Blinker device/account API families. Device creation, deletion, sharing,
provisioning, automations and other backend mutations are blocked. Legacy mutation
GET endpoints are blocked too. The add-device route is guarded. Server auth errors
remain errors but do not log out the demo or alter stored account data.

Xiaozhi requests/responses are not simulated. Device readiness does not claim that
MQTT or the cloud assistant is connected; cloud failure/timeout remains real.

## Verification

- `node node_modules/typescript/bin/tsc --noEmit -p src/tsconfig.app.json`
- `node scripts/demo-mode-smoke-test.js`

The smoke test starts three isolated runtimes: enabled, absent flag, and string
`"true"` (disabled). It exercises the actual provider with failing MQTT, WebSocket,
BLE, HTTP and schema stubs; covers four-board ID/loading regression, local actions,
control echo, read-only backend fallback, cache/auth isolation and normal publishing.

The existing `npm run test:protocol` currently stops at the unrelated desktop phone
shell assertion in `scripts/protocol-smoke-test.ts:956` (expects fixed 430x900 and a
short-screen CSS fallback). `app.component.scss` was not changed in this work.

No production build, APK build, or physical-hardware test was run by this task.
