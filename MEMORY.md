# APP Memory

Read this before changing the PWA/APP code.

## Current Target

- Active APP: `6APP/blinker-pwa-fixed-v2.0-final/blinker-app-master`
- Local PWA entry after `start-all.py`: `http://localhost:8080`
- `8080` serves the outer directory `6APP/blinker-pwa-fixed-v2.0-final/dist`, while Angular builds into `blinker-app-master/www`.
- `npm run build` is wired to run `ng build` and then `scripts/sync-www-to-dist.js`; do not stop after `ng build` when the user is testing through `8080`.
- Refreshing `/view/home` and `/device/...` should return the SPA shell, not 404.

## Protocol Rules

- APP must support both JSON and TLV.
- APP to device control should also use TLV when schema is ready; do not make TLV device-to-APP only.
- MQTT control packets such as schema/rate/alias stay as MQTT JSON control, not legacy TLV.
- Alias control `c.t="a"` is cached separately as `device.data.tlvAlias`; do not overwrite `tlvControl`.
- `tlvControl`, `tlvSchema`, `tlvAlias`, `tlvMeta`, and `onlineStatus` are metadata and should not appear as user data fields.
- Home/return-home bulk refresh uses light `{"get":"state"}`. Device control pages use `{"get":"snapshot"}` for full Layouter2 data.
- Data config local flash storage is carried in TLV control as `ls:{e,mb,mm}`. `storageTarget=local/flash` must not be treated as cloud timeseries storage; `storageTarget=both` means local flash plus cloud TLV history.
- Data-config saves use compact field policy codes over MQTT JSON: `1=realtime`, `2=storage/local`, `3=storage/cloud`, `4=storage/both`; normal fields are omitted. Keep this packet small enough for constrained devices and do not route it through widget batching.
- On a cold browser profile, `device.config.dataSchemaConfig` may be absent. `getDataSchemaConfig()` must fall back to broker MQTT control `fields` or compact `f` and treat that sparse map as authoritative; otherwise local chart fields incorrectly fall back to legacy cloud HTTP.
- Device local TLV history export is MQTT-only: APP sends `{"c":{"t":"lh","cmd":"dump","rid":"..."}}`, device replies with `data.c` `stat/record/done`, APP caches raw TLV hex in `device.data.localTlvHistory.records` and chart decoding happens on the APP side.
- Local-history export automatically pages with the device's opaque `next` cursor and `rem/more` fields. Keep each page at 512 records or less, reuse one `rid`, retain earlier pages, cancel superseded requests, and preserve old-device one-page behavior when `more` is absent.
- Local chart pull caps are 128 (`1h`), 2048 (`1d`), 12000 (`1w`), and 50000 (`1m`); the month cap covers 44640 one-minute records before timestamp filtering.
- Keep the “拉取本地存储” action above the long data-field table. A failed or timed-out pull must update visible status; chart history requests must never fail silently.
- The local-history summary shows only the latest five decoded records, with at most six values per record. Keep this preview compact; full cached records remain available to charts and copy/export paths.
- `DeviceDataConfigPage` must bind its route device only after `DataService.userDataLoader` is ready. Always regression-test a cold refresh of `/device-manager/{12-char-id}/data-config`; direct synchronous access to `device.dict` causes a blank page during bootstrap.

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
