# APP Memory

Read this before changing the PWA/APP code.

## Current Target

- Active APP: `6APP/blinker-pwa-fixed-v2.0-final/blinker-app-master`
- Local PWA entry after `start-all.py`: `http://localhost:8080`
- Refreshing `/view/home` and `/device/...` should return the SPA shell, not 404.

## Protocol Rules

- APP must support both JSON and TLV.
- APP to device control should also use TLV when schema is ready; do not make TLV device-to-APP only.
- MQTT control packets such as schema/rate/alias stay as MQTT JSON control, not legacy TLV.
- Alias control `c.t="a"` is cached separately as `device.data.tlvAlias`; do not overwrite `tlvControl`.
- `tlvControl`, `tlvSchema`, `tlvAlias`, `tlvMeta`, and `onlineStatus` are metadata and should not appear as user data fields.
- Data config local flash storage is carried in TLV control as `ls:{e,mb,mm}`. `storageTarget=local/flash` must not be treated as cloud timeseries storage.

## Layouter2 Rules

- Layouter2 consumes old component JSON shape.
- Device data TLV must restore values into component keys/properties such as:
  - `{"b1":{"swi":"on"}}`
  - `{"s1":{"val":30}}`
  - `{"t1":{"tex":"hello"}}`
- APP button semantics: APP sends the intended next state, then device feedback decides the visual state.
- Default auto component rules: `bool -> button`, `bytes -> number`, slider key prefix is `s`.

## Testing

Prefer real browser APP testing over shadow clients when validating online status, auth, and button feedback.

Useful protocol test:

```powershell
npm run test:protocol
```

Angular 12/webpack on Node 20 needs legacy OpenSSL for full builds:

```powershell
$env:NODE_OPTIONS='--openssl-legacy-provider'; npm run build
```

Avoid unnecessary elevated permission prompts. Use workspace-local commands and existing scripts first.
