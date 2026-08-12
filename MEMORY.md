# APP Memory

Read this before changing the PWA/APP code.

## Current Target

- Active APP: `6APP/blinker-app`
- Active integration branch: `dev-qzl`; every new change starts from a dedicated `feature/*`, `fix/*`, `perf/*`, or `docs/*` branch.
- `origin`: `QianZhongLi/blinker-app`, the single personal APP repository.
- `history-source`: retired `QianZhongLi/blinker-app-master`, read-only only until the user deletes the remote. The complete backup is `8backup/blinker-app-master-complete-before-retirement-20260812.bundle`.
- `company`: `ailyProject/aily-blinker-app`, read-only from this workspace; only explicitly selected features are ported through separate company branches/PRs.
- Read-only official baseline for connection behavior: `6APP/blinker-app-master`
- Local PWA entry after `start-all.py`: `http://localhost:8080`
- The current build writes Angular output to `6APP/blinker-app/www` and syncs it to `6APP/dist`.
- `npm run build` is wired to run `ng build` and then `scripts/sync-www-to-dist.js`; do not stop after `ng build` when the user is testing through `8080`.
- Refreshing `/view/home` and `/device/...` should return the SPA shell, not 404.

## Git Delivery Rules

- One functional behavior equals one branch and one focused commit series. Do not use date snapshots as development branches.
- Keep `main` stable. Use `dev-qzl` only as an integration line; open feature branches from it and merge only after tests pass.
- `archive/qzl-full-20260812` preserves the complete personal build migrated from the former test repository. It is an archive/reference branch, not a PR to the company repository.
- Migration was published and verified on 2026-08-12. The archive, integration, spatial feature, and PWA performance branches on `origin` match their local commit IDs; the independent production build and `/view/home` browser smoke test passed.
- The imported source history contains two historical bulk commits whose original intermediate steps never existed. Do not fake those steps by committing folders separately.
- Before pushing, report the target repository, branch, commits, affected behavior, and verification result. Never push the complete personal APP to `company`.
- See `docs/GITHUB_WORKFLOW.md` for repository roles, branch names, migration evidence, and where reviewers inspect functional commits.

## Protocol Rules

- APP must support both JSON and TLV.
- APP to device control should also use TLV when schema is ready; do not make TLV device-to-APP only.
- Low-frequency schema/rate differences stay as compact MQTT JSON control. Fixed controls use reserved binary fields: time `FD`, device version handshake `F4/F5`, device alias summary `F6`, account online/alias/snapshot controls `F7..FC`. Keep old JSON control as compatibility fallback.
- Alias control `c.t="a"` is cached separately as `device.data.tlvAlias`; do not overwrite `tlvControl`.
- Current architecture: one `appu-{accountId}-{nonce}` MQTT connection per APP instance. All devices use broker key `blinker`; alias values `1..255` select owned devices on the shared account `/s` and `/r`. Alias `0` is restricted to Broker-validated account system commands such as the single home snapshot; normal business broadcast remains forbidden. Per-device shadows are compatibility-only.
- Outgoing account TLV is `[AA][mode][deviceAlias][sid][entries...]`. Incoming TLV must resolve the device from byte 2 before selecting that device's `(deviceId, sid)` schema. JSON compatibility still resolves by `fromDevice`.
- Account startup ordering is not deterministic. A real aliased device reply may arrive before the account alias manifest/map. Keep the bounded pending queue in `DeviceService` (64 messages, 5 seconds) and replay through the normal decode path after aliases apply; never count a Broker bitmap or control packet as genuine device activity.
- Compact JSON control routing must recognize both `deviceId` and `did`, including `tlv.schema.did`. Missing the short key drops a valid schema update and leaves APP sends on a stale schemaId.
- Traffic instrumentation lives in `core/services/traffic-statistics.service.ts`. It keeps counters only, throttles UI emission to 250ms, counts MQTT protocol bytes plus restored/equivalent JSON, and must include alias/schema/online/config control messages in the compression ratio. Do not import Node-only `mqtt-packet` into this Angular build; it crashes in browsers because `Buffer` is not globally available.
- The home header and Monitor widget open `debug/traffic-statistics.component`. HTTP byte baselines come from `X-Blinker-Request-Bytes` and `X-Blinker-Response-Bytes` emitted by the server CORS helper.
- Home/return-home sends one account-level snapshot. Broker checks the account alias table and Aedes MQTT state, forwards only to genuinely connected devices, then returns online/forwarded/authed alias bitmaps. Device control pages poll only the active device, default 30 seconds with a 20-second reply timeout and 40-second recent-message window; these values come from the detailed online policy when customized.
- Any genuine device payload, including button/slider/joystick/telemetry and state/snapshot replies, sets `lastDataAt`, marks reply success, clears the timeout, and restarts the active device's full polling interval. Broker controls, errors, cached wills, and empty objects must not make the status green.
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
- When encoding array widgets, deduplicate fields by array position. Prefer semantic component properties (`x/y`, `r/g/b/w/bright/brightness`) over explicit `arrayIndex`, and explicit indices over numeric learned props. Old schemas may contain both forms; encoding both doubles RGB from 20 to 44 bytes and can corrupt constrained-device decoding.
- Device data TLV must restore values into component keys/properties such as:
  - `{"b1":{"swi":"on"}}`
  - `{"s1":{"val":30}}`
  - `{"t1":{"tex":"hello"}}`
- APP button semantics: APP sends the intended next state, then device feedback decides the visual state.
- Monitor may collapse a nested primary property (`{"b1":{"swi":"on"}}` -> `{"b1":"on"}`), but must never collapse a root widget key such as `{"switch":"off"}` into a bare string. Keep the depth guard in both device service variants.
- 2026-08-03 cloud control now uses a burst state machine: after 3 seconds idle, send one leading packet immediately; then merge into consecutive one-second buckets while activity continues; return to leading-immediate mode only after another 3 idle seconds. Same-key values remain last-write-wins. Broker normal-lane admission is symmetric and bounded in both directions (three deferred slots), preventing 978/990ms APP packets and slightly early device feedback from being silently dropped. One real device passed six consecutive batches with no missing feedback; retain the open ESP32S3/ESP8266 matrix item until both boards pass.
- Broker admission does not guarantee end-to-end QoS0 delivery. Track each actually published command by key and retry only idempotent state (`on/off`, boolean, finite number, RGB/color array) after 1.5s and then 2.5s, at most twice. Never replay `tap`, `press`, `pressup`, arbitrary strings, or joystick arrays. Device feedback clears only the keys it confirms; retries must use `trackFeedback:false` so they cannot recurse. Monitor semantics are fixed: phone send blue, device feedback black, retry orange, missing feedback red.
- Local websocket control remains a short 100ms merge window for LAN responsiveness.
- Default auto component rules: `bool -> button`, `bytes -> number`, slider key prefix is `s`.
- Missing numeric schema metadata must stay missing: `readNumber(null/undefined/'')` returns `null`. Auto ranges default to 0..100 and repair an existing `max <= min` auto-generated range when schema arrives.
- Input widgets send keyed root scalars such as `{"i1":"text"}`. Compact schema uses `propCode=$`, `widgetCode=i`, and string type; never send the old unkeyed raw input text from a configured Layouter2 input widget.
- The PWA root disables selection globally. Keep `user-select:text` and `-webkit-user-select:text` explicitly on Layouter2 editor inputs so mobile users can place a caret and select part of a value.

## Testing

The GitHub Aily login chain is dual-mode. `environment.authMode` defaults to `legacy`; only `aily` enables ALTCHA plus e-mail code login through `authApiBase`. Device/Web API and MQTT endpoints remain independent. Never replace the local `api.config.ts`, interceptor, or user service wholesale with the remote 7000-only versions; that removes traffic accounting and breaks the current 3001/account-MQTT test path.

Layouter wire v3 preserves optional root-field presence. Do not normalize a missing `rt`, `actions`, `triggers`, `dashboard`, or `config` into an empty collection during compact/expand. The real legacy Zipson sample caught this via `roundTripEqual`; keep it in the benchmark command.

Prefer real browser APP testing over shadow clients when validating online status, auth, and button feedback.
MQTT uses `clean=true`, so every successful initial connection or reconnect must subscribe to the account receive topic again and wait for SUBACK before setting `appMqttState=online`. If APP publishes, the physical device replies, and Broker forwards to the APP topic but Monitor receives nothing, check this subscription lifecycle first. `connectMqttBrokers()` and user-triggered reconnects must also remain idempotent while a connection attempt or backoff timer is active; repeated `client.reconnect()` calls can create a close/reconnect loop.
Keep only one browser context connected while hardware-testing MQTT. The corrected build creates exactly one account MQTT client per APP page regardless of device count; 25 devices and two pages were verified as two APP clients. If old `app-{device}-*` clients reappear after a Broker restart, locate an unrefreshed legacy Chrome/PWA tab before blaming the new page.

Keep the account client id stable across user-data refresh and credential renewal. `user.service.ts` stores `appu-{accountId}-{8hex}` in `sessionStorage` so each tab has its own nonce while reloads in that tab reuse it. `/user/device/connections?clientId=...` must return a new password for the same client id. After `Not authorized` or three rejected reconnects, `device.service.ts` refreshes username/password before continuing exponential backoff. Never replace only the JWT with one signed for a different client id.

Hidden browser tabs must not try to preserve MQTT.js keepalive with a grace timer: Chrome may freeze that timer too. On `visibilitychange=hidden`, `freeze`, or `pagehide`, pause state/snapshot/history/cloud polling and orderly disconnect the single account MQTT session. Resume on `visibilitychange=visible`, `resume`, `pageshow`, or `online`; if a browser omits the resume event, a pointer/key action on an already visible document may promote `appForegroundState` and reconnect. Never wake from an interaction while `document.visibilityState` is still hidden. A 665.8-second physical-device regression produced zero APP MQTT publishes, zero APP Web API bytes, zero reconnects, and left all three device MQTT sessions online.

Foreground online probes use `adaptive-online-probe.ts`. Home and the active device page keep separate dwell clocks: use the configured interval for 0-5 minutes, ramp to 60 seconds by 10 minutes, then ramp to 5 minutes by one hour. Leaving, hiding, or MQTT reconnect resets the dwell clock. Do not replace this with per-device home publishing: every home entry is one account snapshot batch, and retries with the same batch id are deduplicated.

Low-power devices (`onlinePolicy.mode=lowPower`) are never actively probed. When the user enables `onlinePolicy.cacheLatestState`, automatic page queries send only `{"get":"will"}` (forced MQTT) to read the Broker's single latest-state cache; with the cache disabled the APP sends no business query at all and relies on the MQTT online bit plus the expected-report-interval freshness window. Cached replies settle as `lastRequestResult='cached'`: they merge data for display and set `tlvMeta.cached` with the broker publish time, but must not touch `lastDataAt` or turn the device green; `trackDeviceDataReceived()` clears the cached flag when genuine device traffic arrives. `LATEST_STATE_DISABLED/EXPIRED/EMPTY` broker errors are normal cache-query settlements, not device timeouts. The status page hides the probe-interval/message-valid sliders in low-power mode, renames reply-wait to 缓存答复等待, and exposes the `cacheLatestState` toggle.

When a probe starts while genuine device data is still recent, `pendingGreenUntil` preserves green only through that probe's fixed reply timeout. A timeout then turns the device yellow. Only business payloads may update `lastDataAt`; schema/alias/policy/online/history controls, errors, cached wills, and Broker status must never manufacture device activity. `getEffectiveRecentDataWindowMs()` extends validity for slowed polling by the active interval, reply wait, and 5-second scheduling jitter.

Current APP bootstrap and credential renewal must always send `mode=account-v1`. This keeps the server from serializing or exposing one legacy shadow credential per device; only unupgraded APPs receive that compatibility array.

Home cards subscribe to their own `device.subject`. MQTT callbacks may run outside Angular change detection, so keep this targeted subscription instead of redrawing the full grid. Once TLV alias decoding has resolved a device object, apply the payload directly to that object; do not re-resolve it through the legacy 12-character key.

When a freshly built localhost page appears to ignore code that is present in outer `dist`, suspect the old Angular Service Worker before changing protocol logic. Confirm with a fresh origin such as `http://127.0.0.1:8080`; 2026-08-02 validation showed two green replying devices, one yellow MQTT-only RGB device, and 22 red offline devices.

Architecture comparison and migration plan: `../../../3输出文档/2026-08-01-APP原版与3.0版MQTT连接架构差异分析.md`.

## Home UI And Local Floor Plan

- Device status presentation defaults to `text` plus detailed card lines. Existing stored preferences remain authoritative. Home cards keep the legacy 13px top-right text position; detailed mode uses three left-aligned auth/MQTT/reply lines with per-line colored dots only when the user enables dots. Device control keeps the legacy 15px name plus 10px status line and restores the local-exchange/cloud icon beside the status.
- MQTT payload keys `notice` and `notify` always create an in-APP toast. The “接收设备通知” switch controls only the extra browser/PWA system notification and must not suppress data, Monitor, or ordinary APP prompts.
- The 2D background picker order is blank, local import, built-in presets, then remote URL. Local PNG/JPEG/WebP is resized and compressed entirely in the browser, capped to a localStorage-safe data URL, and never uploaded. `ViewService.setHome2dBackground()` returns failure when browser storage is full; do not navigate to a falsely saved 2D view in that case.
- Local 3D research conclusion and MVP plan are in `../../../3输出文档/2026-08-04-纯APP本地户型图转3D调研与MVP方案.md`. `img2threejs` is an agent/code-generation workflow, not an APP runtime. The practical offline route is a floor-plan underlay, scale calibration, manual or assisted wall tracing, local Three.js extrusion, compact FloorPlan JSON, and optional OpenCV.js line suggestions.
- The offline MVP now lives at `/floorplan-3d` as a lazy module. It imports a local floor-plan image, supports two-point calibration, editable/closable wall corners, height/thickness inputs, OrbitControls preview, compact JSON copy, and IndexedDB persistence in `blinker-floorplan/plans` under key `home-main`.
- GLB import is available as the low-cost fallback: the top mode bar carries an explicit 导入 GLB entry; a `.glb` up to 15MB (GLB 2.0, self-contained, no DRACO/meshopt/basisu) replaces the extruded white model in the preview scene. The loader validates the container, normalizes out-of-band unit scales to a ~12 m display size, grounds/centers by bounding box, and scales OrbitControls min/max distance with the model — fixed 2~80 limits only fit meter-scale white models. It persists in the same IndexedDB store under key `home-main-glb`. Importing a GLB lifts the closed-outline requirement for preview and saving. OBJ and RoomPlan remain unimplemented.
- Scanned GLB meshes render unlit (`MeshBasicMaterial`): photogrammetry textures already carry baked lighting, and lit materials without an environment map turn metallic regions black. GLB mode also uses a near-white scene background; the boosted lights only serve the white-model path.
- The preview 简化平滑 slider (GLB only) applies Laplacian vertex smoothing: duplicate vertices are welded by quantized position, adjacency lives in CSR arrays, boundary-edge vertices stay pinned so the silhouette does not shrink, and 0% restores the original geometry. The per-mesh smoothing context is built lazily on first use; iterations run synchronously after a status repaint, so keep the cap (currently 14) modest.
- Keep `three@0.136.x` lazy-loaded. Production validation on 2026-08-04 kept the initial bundle at 16.68MB and emitted Three.js as an approximately 1.26MB route chunk. GLTFLoader must stay inside that same lazy route chunk; do not import it or three into `AppModule`, home, or settings eagerly.
- The 3D route must survive a direct refresh: its back action navigates to `/view/home` instead of depending on an Ionic history stack. Clamp calibration, height, thickness, and scale before saving or creating geometry; empty numeric inputs must never produce `NaN` WebGL geometry.
- Current MVP is intentionally manual-first. Image transform, snapping, individual wall deletion, device placement/status labels, OpenCV suggestions, and RoomPlan remain later phases; do not describe them as implemented.

Useful protocol test:

```powershell
npm run test:protocol
```

Angular 12/webpack on Node 20 needs legacy OpenSSL. The option is built into `build:ng`, so use:

```powershell
npm run build
```

This also syncs `www` to the outer `dist` served by `http://localhost:8080`.

## Spatial home views and horizontal pickers (2026-08-11)

- Home view modes are ordered `normal`, `2d`, `3d`, `gis`, shown as 常规、2D、3D、地图. Never migrate a stored `2d` preference to `3d`; the 2D banner opens `/home-2d`, whose user-facing title is 平面.
- Settings view tabs update the preference without navigating away. Their contextual source panel starts collapsed; selecting the active 2D/3D/map tab or its chevron expands it. The 2D “选择” action reuses the existing local background picker, while the 3D action writes the selected GLB to the active room's existing `blinker-floorplan` IndexedDB key so the editor and home banner see the same model.
- AMap JSAPI configuration has three local-only values: Loader URL, API Key, and securityJsCode. Both key fields are masked independently. Production defaults must stay empty so releases never share the developer quota; development values may remain in `environment.ts` for local testing. The UI calls them “公钥/私钥” for recognition, but they are AMap's Key and security key, not an asymmetric cryptographic key pair.
- Full-screen GIS returns directly to `/view/home`. Its map is draggable and zoomable. The API address is visible; the API Key stays password-masked until the user presses 查看. The legacy AMap security key remains internal for JSAPI compatibility. Overrides are stored only in `blinker.map.amapConfig` in localStorage.
- Apply `horizontalScroll` to horizontal choice/card strips that need desktop parity. It maps the mouse wheel to horizontal movement and supports mouse drag while preserving native touch scrolling. Keep data tables and text-selection surfaces out of this directive; Layouter widget style strips with existing custom wheel/drag handlers should keep their dedicated handlers.

Avoid unnecessary elevated permission prompts. Use workspace-local commands and existing scripts first.

## Data storage policy merge rule (2026-08-07)

- `device.config.dataSchemaConfig.fields` is the user's persisted source of truth. The live Broker `tlvControl.f/fields` value is only a transient transport snapshot: it may supplement missing fields, but it must never delete or downgrade a persisted selection.
- Chart auto-storage may add or upgrade the chart's requested field, but it must preserve every unrelated persisted field. Keep the regression case where nine saved fields are merged with a stale five-field Broker snapshot; `s1.val` and `abcd.val` must remain `storageTarget=both`.
- Embedded control packets must stay below the old library's practical `DynamicJsonDocument(1024)` limit. Broker device egress uses compact field policy codes (`1=realtime`, `2=local`, `3=cloud`, `4=both`) while the database retains the readable form.
- Physical verification on ESP8266@COM4: the restored five-field policy was 209 bytes, `s1.val` and `abcd.val` were code `4`, the device ACK matched control version `1060743990`, and opening the chart/device page no longer replaced the saved policy.

- When a device schema exists, normal Layouter2 widget commands are validated before queueing. A layout key missing from schema is shown as `[未发送] 设备端未注册此组件键名“key”`; it must not publish or start feedback timeout tracking.
- Keep no-schema legacy devices compatible. Schema-based blocking applies only to actual keys in the current Layouter2 dashboard, so system/control/debug commands are not mistaken for missing widgets.
- Reserved control keys `get`, `rt`, `set`, `c`, `tlv`, and `serverTime` bypass widget registration checks. A user-visible refresh button may legitimately use key `get` even though schema has no component field with that name.

## Hidden feature audit

- Read `../../../3输出文档/2026-08-03-APP隐藏功能盘点.md` before exposing old menu items or routes.
- Do not uncomment hidden menus in bulk. Auto, message center, old card/list/dashboard views, old product templates, and device log are incomplete or lack current server support.
- Button custom payload mode (`mode=2`) is the only near-term reveal candidate; test TLV custom strings and JSON fallback before changing its white hidden style.
- The visible Devcenter EspTouch item currently has no matching route. Treat it as a defect, not a completed hidden feature.
# 2026-08-06 界面配置与 3D 回归

- 界面配置正文走 3001 Web API，不走 MQTT。v3 在短键 JSON+Deflate、短键 Zipson、完整键 Zipson中择小，APP 按 `accountId+deviceId+revision` 缓存；同设备保存必须串行，读取等待保存并防旧响应覆盖。
- `/floorplan-3d?qaGlb=offset-cube` 只用于开发验收，必须使用 `qa-home-main` / `qa-home-main-glb` 隔离存储。生产路径不启用 `preserveDrawingBuffer`。
- GLB 平滑使用 Taubin 正负步进并抑制轴向收缩，禁止恢复成重复单向 Laplacian。2026-08-06 自动像素验收：50% 平滑保留 68.94% 模型像素，0% 恢复 100%，桌面、390×844、844×600 均居中且 canvas 非空。
- 合成 GLB 已覆盖根节点平移/旋转/缩放、重复导入、保存恢复、移除白模回退和横竖屏；用户实际 GLB 仍是独立待验项。
- `revisioned-device-config.ts` 是界面缓存 key、清理与 fallback 的唯一规则入口，主服务和 `device.service.pwa.ts` 都要复用。revision 随 `/user/devices` 原列表返回，不允许为每台设备新增版本轮询；当前元数据约 82 字节/设备。离线和超时只回退最后可用正文，不写坏缓存；schema/revision 变化成功拉新正文后再替换。

## 2026-08-06 推荐组件跨页面拖放

- “推荐的组件”只能生成候选预览，不能直接写入正式 dashboard。长按候选后通过草稿携带 `placementId`、指针位置和返回目标进入设备页编辑态；新组件只允许追加到当前布局底部，禁止重排任何既有组件。
- 首次打开设备页时，撤销基线必须优先取当前可用的 `device.data.layouterData`，否则回退 `device.config.layouter` / `deviceConfig.layouter`；绝不能把 `null` 记成基线，否则取消拖放会清空原界面。
- Layouter2 初始化会克隆 dashboard。快速松手时，旧克隆可能晚于提交逻辑重新写回临时 `__generatedPlacementId`；提交后需在 0/120/400ms 重试清理标记，取消或销毁页面则恢复完整基线并取消清理定时器。
- 只有用户在普通界面编辑流程中明确保存，推荐组件才允许持久化。2026-08-06 浏览器验收覆盖鼠标长按、390x844 触摸、短按编辑、取消、快速松手和整页刷新：72 个既有组件的位置/尺寸/顺序不变，新组件落在 `x=0,y=62`，刷新后服务端与本地正式配置均无 QA 临时键。

## 2026-08-08 授权码安全控制包

- `c.t=k` 是 Broker 发给原作者的 AuthKey 冲突通知，不是实体设备反馈。APP 显示安全 Toast，可按用户通知开关发系统通知，并在 Monitor 标记；绝不能调用真实数据在线续期或把设备置绿。
- APP 对同设备通知额外做 30 秒本地去重，Broker 端为十分钟去重。控制对象保存在 `device.data.authKeyConflict` 供后续设备管理页换码流程使用。
- 设备设置页的“更换授权码”会撤销旧 AuthKey 与 MQTT 凭据，成功后只展示/复制新 AuthKey；“更换设备 / 重新绑定”保留 AuthKey 但清除可信指纹和 MQTT 凭据。两条路径都必须两级确认，重绑文案必须要求先断开旧板电源。调用成功后本地状态立即置为未鉴权/离线，不能等待旧缓存自己过期。
- 真实浏览器验收只打开确认框并取消，禁止为了 UI 测试对在线实体设备执行真正换码或重绑。协议测试保留通知去重、API 路径和确认文案的静态回归。

## 2026-08-08 真实设备克隆回归

- 克隆页的顺序是先创建服务端设备，再保存复制的界面配置，最后写入本地设备字典；因此新对象在 `saveDeviceConfig()` 时可能还没有 `device.data`。主 DeviceService 与 PWA 备用实现必须在保存入口同时初始化 `device.config` 和 `device.data`，不能依赖调用方先注册本地设备。
- 现场回归先触发过一次该异常，补丁后的真实页面连续创建 `RGB-2d-1~4` 均成功，源界面配置被复制，失败回滚没有留下半成品。`npm run test:protocol` 与 Angular 构建通过，8080 外层 `dist` 已同步。

## 2026-08-08 长时间页面与浏览器日志

- 设备控制页只轮询当前设备的 `get=state`，不得同时触发主页账户 snapshot。真实页面前 5 分钟约 31 秒一次，随后逐级退避；实体回复会顺延下一次探测，未反馈才允许按既有等待策略处理。
- 浏览器控制台只保留 MQTT connect/reconnect/offline/error 与真正的解析错误，不再输出完整 MQTT 正文、BLE 扫描列表或 BLE 原始消息。用户需要的完整收发记录仍由 Monitor 和独立调试台保存，不能为了“清控制台”删掉它们。
- 本轮最终构建哈希为 `0a76a9fa02fd24661a0d`，`npm run test:protocol` 与 Angular 构建通过，外层 `dist` 已同步。内置浏览器切换标签不会可靠地产生真实 `document.hidden`，后台恢复仍要在实体手机/PWA 做一次人工验收。

## 2026-08-09 首页空间 Banner 与配置直达页

- 3D 首页 Banner 不能使用立方体占位图。`/floorplan-3d` 在模型恢复、保存或视角更新后把真实场景预览保存到 `blinker.home3d.preview`，主页读取该 JPEG 作为 Banner 背景；WebGL 截图必须保留绘图缓冲。若预览缺失才允许显示空态提示。
- 3D Banner、模型包围盒中心、OrbitControls 目标必须使用同一中心；主页仍保留设备列表，点击 Banner 才进入全屏 3D，不能把主页替换成独立模型页。
- 动作、触发器和界面配置直达路由必须先调用版本化 `loadDeviceConfig()`，再生成本地动作或渲染配置，禁止因设备对象尚未携带正文而显示空页面。动作配置只在本地缓存，触发器上传前必须剥离 `actions`。
- 界面配置现有三档为中文表格、JSON、Zipson；粘贴后先进入中文表格预览并标记未保存，复制支持完整正文。真正的 Layouter2 可视化导入预览、差异摘要与危险 URL/动作白名单仍属于待办，不能误报完成。

## 2026-08-09 立体视图旋转与航拍控制

- 房屋模型、描墙模型和已放置设备统一挂在 `RotatingModelRoot`；参考地面与网格必须留在场景根节点。自动旋转只转该模型组，不能再启用 `OrbitControls.autoRotate` 让相机绕场景转。
- 新放置设备默认离地 1 米。设备布局存储版本为 v5；读取 v2-v4 时，仅把历史默认贴地值 0.05~0.12 米迁移到 1 米，用户主动设置的负高度或其他高度必须保留。
- 设备 X/Y/Z 三轴角度按 90 度吸附，左右旋转按钮每次也只转 90 度。卡片带开关使用主页横向卡片比例，开关命中区位于右侧圆形按钮。
- 拍摄镜头编辑器必须参与页面布局，桌面在模型左侧、手机在模型下方，禁止绝对定位遮挡画布。移动、高度和朝向使用方向键，只有广角保留滑块；镜头点位用紧凑的“点位1/2/3”标签。
- 航拍路径按几何长度计算时长，位置用曲线弧长参数 `getPointAt()` 匀速推进，不得使用 smoothstep 或首尾缓入缓出。模型自动旋转最终速度约 1.24 rad/s；整屋跳跃采用 5 倍版本后的再 3 倍幅度，设备独立跳跃仍使用各自安全幅度。

## 2026-08-09 立体视图状态与总开关反馈收口

- 模型自动旋转最终为约 1.24 rad/s；整屋跳跃在上一版基础上再放大 3 倍。拍摄镜头点位编辑时必须隐藏右侧“旋转/跳跃”，避免遮挡镜头控制。
- 设备布局 v6 保存 `viewMode`。主页 Banner 实时读取同一空间的 GLB/描墙模型和俯视/透视状态，并使用足够的环境光、主光和补光；不能退回旧截图作为正常展示。
- 经典 MQTT 设备总开关是库内置能力。主页首屏用真实数据、`blinker.deviceHomeState.v1`、schema 和 MQTT 内置兜底判断是否展示；最后状态可缓存，但蓝/白切换只认设备真实回复。发送后仅按钮外圈显示等待弧，10 秒无回复则撤销等待态且保持旧值。
- 设置页刷新按钮不能使用全局 `.icon-button`，该类的旧字体伪元素会产生缺字方框。当前固定类名为 `.app-refresh-button`，验收时同时检查可见图标与 `::before/::after`。

## 2026-08-10 在线复核与设备 schema 调试展示

- 普通设备在线探测只有“原始请求 + 一次 QoS0 补发”。第二次仍超时才经 MQTT 发 `get=status` 给 Broker；不走 HTTP、不再向设备发第三次请求，低功耗设备跳过。任意真实设备消息会清除连续未响应并顺延探测。
- Broker 在线应答是 TLV 字段 `0xF7`，APP 解码为 `c.t=o` 控制包。控制包可以更新 `mqttOnline/httpAuthed/mqttLastSeenAt`，但绝不能刷新 `lastDataAt`、解除业务超时或置绿；MQTT 在线但业务无回复仍显示黄色。
- `httpAuthed=true` 的文案固定为“有鉴权过”，false 固定为“还未鉴权”。详细状态页的 Broker 最近心跳显示绝对时间加相对时间，并每 30 秒更新。
- 设备线上 schema 已使用短格式 `c/t/sid/v/f` 与元组字段。APP 的 `schemaId/properties/widgetKey/propKey` 仅是可读归一化缓存；数据配置“JSON 压缩”必须重建并显示真实短线包，“JSON 解压”和中文表格才显示长键。用户 widget key 只在 schema 版本变化时出现一次，普通 TLV 数据帧只携带单字节 fieldId。

## 2026-08-10 地理视图顶栏顺序

- 地理视图顶栏必须与常规主页保持同一结构：左侧仅菜单，中间 `BlinkerAPP` 与 MQTT 状态，右侧依次为“＋”和“…”；需求中的“加号在左、…在右”是指这两个相邻按钮的相对顺序，不能把加号移到菜单旁。
- 两页应复用同样的 Ionic slot 结构和 `.app-connection-title` 样式。修改后需在同一浏览器视口比较两个按钮的实际边界坐标，不能只靠源码顺序判断。

## 2026-08-10 Layouter2 多选与跨设备组件剪贴板

- 编辑态选择由 `layouter2-selection.ts` 和 Layouter2 内部 `Set<GridsterItem>` 统一管理。桌面使用单击、Ctrl/Shift/Meta 多选、空白拖框及右键菜单；普通拖框替换选区，Ctrl/Shift/Meta 拖框追加，反向拖动必须归一化矩形。手机使用 520ms 长按进入多选和右下角蓝底白勾。选择遮罩不得把编辑动作发送成设备业务命令。
- 整组拖动必须关闭 Gridster 的 `swap`、`swapWhileDragging` 和 `pushItems`。拖动组临时使用 layer 3，落下后使用 layer 0；与其重叠的旧组件提升到 layer 2，普通组件默认 layer 1。界面配置 v3 对 `layerIndex` 的短键固定为 `M`，不要改回未知长键逃逸编码。
- 跨设备剪贴板版本前缀固定为 `BLINKER_WIDGETS_V1:`，本地兜底键为 `blinker.layouter.widgetClipboard.v1`。正文只保存组件配置、复制时间和组内相对坐标，不得包含源 deviceId、`__*` 运行态字段、拖拽状态或服务端 revision。
- 粘贴普通组件发生键名冲突时按组件前缀重新编号；`get/debug/video/timing` 等固定功能键已存在时跳过，不能生成第二份。粘贴优先放到当前布局底部的完整空闲区域，并保持组内相对位置。
- 复制、粘贴、整组拖动和批量删除只修改本地待保存布局，仍由现有退出保存链路决定是否持久化。真实浏览器回归必须刷新页面撤销 QA 临时组件，不能把测试副本写进用户配置。
- 回归入口为 `npm run test:protocol` 和 `npm run build:dev`。2026-08-10 最终构建哈希 `87ac9b4f523b3630c90b`；浏览器已覆盖同页复制、跨设备粘贴、删除确认、Windows 式反向框选、Ctrl 追加框选、空白清选、右键和整组拖动，真实手机长按手感仍可现场补验。
