# APP Memory

Read this before changing the PWA/APP code.

## Current Target

- Active APP: `6APP/blinker-app-3.0/blinker-app-master`
- Local PWA entry after `start-all.py`: `http://localhost:8080`
- `8080` serves the outer directory `6APP/blinker-app-3.0/dist`, while Angular builds into `blinker-app-master/www`.
- `npm run build` is wired to run `ng build` and then `scripts/sync-www-to-dist.js`; do not stop after `ng build` when the user is testing through `8080`.
- Refreshing `/view/home` and `/device/...` should return the SPA shell, not 404.

## Protocol Rules

- APP must support both JSON and TLV.
- APP to device control should also use TLV when schema is ready; do not make TLV device-to-APP only.
- MQTT control packets such as schema/rate/alias stay as MQTT JSON control, not legacy TLV.
- Alias control `c.t="a"` is cached separately as `device.data.tlvAlias`; do not overwrite `tlvControl`.
- Alias values `1..255` belong to one target-device namespace. Different devices may reuse the same one-byte alias; never treat the table as a global or whole-user quota.
- `tlvControl`, `tlvSchema`, `tlvAlias`, `tlvMeta`, and `onlineStatus` are metadata and should not appear as user data fields.
- Home/return-home refresh uses `{"get":"snapshot"}` for the light system state and an attached built-in switch only. Device control pages use `{"get":"state"}` for the full Layouter2 heartbeat snapshot.
- Data config local flash storage is carried in TLV control as `ls:{e,mb,mm}`. `storageTarget=local/flash` must not be treated as cloud timeseries storage; `storageTarget=both` means local flash plus cloud TLV history.
- Data-config saves use compact field policy codes over MQTT JSON: `1=realtime`, `2=storage/local`, `3=storage/cloud`, `4=storage/both`; normal fields are omitted. Keep this packet small enough for constrained devices and do not route it through widget batching.
- On a cold browser profile, `device.config.dataSchemaConfig` may be absent. `getDataSchemaConfig()` must fall back to broker MQTT control `fields` or compact `f` and treat that sparse map as authoritative; otherwise local chart fields incorrectly fall back to legacy cloud HTTP.
- Device local TLV history export is MQTT-only: APP sends `{"c":{"t":"lh","cmd":"dump","rid":"..."}}`; `stat/done` are compact JSON controls, while records arrive in `AB 48 01` binary batches with one request token/mode/schema ID per batch. APP restores each raw TLV frame into `device.data.localTlvHistory.records`; chart decoding stays on the APP side. Do not restore the old per-record JSON+hex path.
- Local-history requests must call the MQTT-forced `pubMessage(..., 'mqtt')` path. The generic route prefers LAN WebSocket when discovery is active and can otherwise swallow the dump request. Coalesce concurrent requests for the same device so chart/data-config callers do not replace each other's `rid`. Real browser + ESP32S3 validation on 2026-07-29 completed 4/4 records in one page with CRC 0.
- Local-history export automatically pages with the device's opaque `next` cursor and `rem/more` fields. Keep each page at 512 records or less, reuse one `rid`, retain earlier pages, cancel superseded requests, and preserve old-device one-page behavior when `more` is absent.
- Local chart pull caps are 128 (`1h`), 2048 (`1d`), 12000 (`1w`), and 50000 (`1m`); the month cap covers 44640 one-minute records before timestamp filtering.
- Local raw TLV history is cached per device with covered time ranges. Expanding `1h -> 1d` fetches only missing intervals; shrinking reuses the wider cache. Normal MQTT values extend only the recent live tail.
- Chart entry always starts at `1h` and automatically enables device-local storage for chart keys that resolve to schema fields. Schema/control may restore after the chart initializes, so keep the coalesced short retry in `WidgetChartComponent`; otherwise cold starts silently fall back to the legacy HTTP time-series route.
- Numeric zero is a valid history point. Do not use truthy checks in history decode/rendering, and keep a visible line stroke so an all-zero series remains visible on the baseline.
- Keep the “拉取本地存储” action above the long data-field table. A failed or timed-out pull must update visible status; chart history requests must never fail silently.
- The local-history summary shows only the latest five decoded records, with at most six values per record. Keep this preview compact; full cached records remain available to charts and copy/export paths.
- `DeviceDataConfigPage` must bind its route device only after `DataService.userDataLoader` is ready. Always regression-test a cold refresh of `/device-manager/{12-char-id}/data-config`; direct synchronous access to `device.dict` causes a blank page during bootstrap.
- After schema preparation, `DeviceDataConfigPage` sends one full-state query and retries at 1/2/4 seconds while the Broker session settles. Keep timer cleanup on leave/destroy; without this query, a cold deep link has schema rows but every current value remains `-`.
- Compact field map `f` is authoritative on every save: omitted fields are normal/disabled for storage. APP pulls and previews hide fields not currently targeted to local/both storage; old raw records remain until normal oldest-record ring eviction reclaims them.

## Layouter2 Rules

- Layouter2 consumes old component JSON shape.
- Device data TLV must restore values into component keys/properties such as:
  - `{"b1":{"swi":"on"}}`
  - `{"s1":{"val":30}}`
  - `{"t1":{"tex":"hello"}}`
- APP button semantics: APP sends the intended next state, then device feedback decides the visual state.
- Monitor may collapse a nested primary property (`{"b1":{"swi":"on"}}` -> `{"b1":"on"}`), but must never collapse a root widget key such as `{"switch":"off"}` into a bare string. Keep the depth guard in both device service variants.
- Cloud MQTT button/control sends use a fixed 1 second merge window: after the first operation, collect all top-level keys for 1 second, publish one packet, then start a new 1 second window only if new operations arrive.
- Local websocket control remains a short 100ms merge window for LAN responsiveness.
- Default auto component rules: `bool -> button`, `bytes -> number`, slider key prefix is `s`.
- Missing numeric schema metadata must stay missing: `readNumber(null/undefined/'')` returns `null`. Auto ranges default to 0..100 and repair an existing `max <= min` auto-generated range when schema arrives.
- Input widgets send keyed root scalars such as `{"i1":"text"}`. Compact schema uses `propCode=$`, `widgetCode=i`, and string type; never send the old unkeyed raw input text from a configured Layouter2 input widget.
- The PWA root disables selection globally. Keep `user-select:text` and `-webkit-user-select:text` explicitly on Layouter2 editor inputs so mobile users can place a caret and select part of a value.

## Testing

Prefer real browser APP testing over shadow clients when validating online status, auth, and button feedback.
Keep only one browser context connected while hardware-testing MQTT. Every isolated context creates another APP client and periodic snapshot traffic.

Useful protocol test:

```powershell
npm run test:protocol
```

Angular 12/webpack on Node 20 needs legacy OpenSSL. The option is built into `build:ng`, so use:

```powershell
npm run build
```

This also syncs `www` to the outer `dist` served by `http://localhost:8080`.

Avoid unnecessary elevated permission prompts. Use workspace-local commands and existing scripts first.

- When a device schema exists, normal Layouter2 widget commands are validated before queueing. A layout key missing from schema is shown as `[未发送] 设备端未注册此组件键名“key”`; it must not publish or start feedback timeout tracking.
- Keep no-schema legacy devices compatible. Schema-based blocking applies only to actual keys in the current Layouter2 dashboard, so system/control/debug commands are not mistaken for missing widgets.
- Reserved control keys `get`, `rt`, `set`, `c`, `tlv`, and `serverTime` bypass widget registration checks. A user-visible refresh button may legitimately use key `get` even though schema has no component field with that name.
