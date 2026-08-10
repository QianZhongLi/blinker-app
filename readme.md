# 点灯 Blinker APP 3.0

版本：3.0.0
框架：Ionic 6、Angular 12、Cordova 8

## 3.0 主要成果

- 对接本地 3.0.0 服务端，设备列表、配置、MQTT 和 PWA 可完整离线联调。
- APP 与设备的业务数据支持双向 TLV，同时兼容旧版 JSON 设备。
- 根据设备 schema 将 TLV 恢复为传统组件 JSON，旧 Layouter2 无需整体重写。
- schema 中出现新键时可自动建立按钮、数值、文本、滑块等默认组件。
- 未注册组件在发送前拦截并提示，不制造 MQTT 包和“未反馈”超时。
- 云端连续操作使用 1 秒滑动收集队列，同一包合并多个不同组件操作。
- 摇杆等实时组件绕过普速队列，按 100ms 至 1 秒实时档发送。
- Monitor 支持鼠标滚轮、触摸滑动、自动滚动、时间戳、清空和复制全部。
- Monitor 将手机发送、设备反馈、未反馈和未发送原因分开显示。
- 在线状态统一为红、橙、黄、绿、蓝五态，并由真实连接和最近数据判断。
- 设备设置页展示完整状态文字；主页和设备页保留紧凑彩色状态点。
- 主页使用轻量 `get snapshot`，控制页使用全量 `get state`，减少无效心跳流量。
- MQTT 授时先启动定时逻辑，避免设备等待公共 NTP 时卡住页面。
- 数据配置同时显示设备 schema、APP schema、中文可视化表格和两侧差异。
- 实时、普速、存储三档互斥；发送间隔使用易读的毫秒/秒/分钟刻度。
- 支持设备本地、云端和双存，本地存储默认优先且不占云端数据库。
- 图表进入页面自动拉最近一小时，支持 1h/1d/1w/1m 区间增量缓存。
- 扩大区间只补缺失段，缩小区间直接复用；普速数据补最新尾部。
- 原始 TLV 历史由 APP 按 schema 解码，0 值、时间戳和多字段曲线均可显示。
- 数据配置页保留人工“拉取本地存储”入口，并显示分页、CRC 和最近记录。
- 界面配置支持 JSON/zipson 导入、空输入读取剪贴板、新建设备并导入。
- 新建和删除设备后立即刷新主页；导入可选择快速返回或同步后回主页测试。
- Layouter2 扩展纵向布局、窗口重排和响应式高度，保留设备背景图比例。
- 组件列表支持桌面滚轮横移和鼠标拖动，移动端输入框恢复文字局部选择。
- 编辑器新增默认顺序键名与文本，动作配置可由按钮自动生成并本地缓存。
- 界面、位置、动作、触发器和数据配置离开前统一进行未保存确认。
- 所有深链刷新保留返回按钮，PWA 路由回退解决 `/view/home` 刷新 404。
- 地理视图支持设备标记、重叠展开、热力图和刷新。
- 侧边栏图标改为本地资源，避免网络断开后出现裂图。
- localhost 下清理旧 Service Worker 缓存，避免旧 bundle 覆盖刚构建的页面。
- 调试桥可把 APP 日志送到集中控制台，并过滤自身 `/debug/*` 通信。

## 服务边界

| 能力 | 协议 |
|---|---|
| 登录、设备列表、设备 CRUD、界面配置 | Web API / HTTP |
| Gateway 鉴权与 MQTT 凭证 | HTTP |
| 设备数据与组件控制 | MQTT TLV，兼容 MQTT JSON |
| schema、频率、alias、服务器时间、在线控制面 | MQTT 紧凑 JSON |
| 设备 LittleFS 历史 | MQTT 二进制批次，APP 解码 |
| 旧 `/device/schema` 主动轮询 | 已停用，仅服务端兼容路由保留 |
| 旧 `cloudStorage` 设备上报 | 已停用，改为 TLV 存储档 |

## 协议
本软体使用GPLv3发布  
如需商业使用，请联系 [点灯科技](https://diandeng.tech/) 获取商业授权  

## 公版Apk下载  
https://github.com/blinker-iot/app-release/releases  

## 环境配置  
[nodejs LTS版本](https://nodejs.org/en/)  
**android:**  
[android SDK](https://developer.android.google.cn/)  
**ios:**  
xcode最新版  


```bash
npm install -g @angular/cli
npm install -g @ionic/cli
npm i -g cordova@8.1.2
cd blinker-app-3.0
npm i
```

## 调试  
```bash
ionic serve
```

## 编译  
**android：**  
```bash
cd blinker-app-3.0
ionic cordova build android --prod --release
```
如个别资源下载失败，请翻墙后再尝试  

**ios:**  
```bash
cd blinker-app-3.0
ionic cordova build ios
```
然后在xcode中编译或发布，更多信息可见[ionic文档](https://ionicframework.com/docs/building/ios)  

## 部分密钥配置
公开仓库不包含任何真实密钥。以下插件变量默认为空，请在本地自行申请并配置，
不要把填写后的 `package.json`、`config.xml` 或签名文件提交到公开仓库。
cordova-plugin-bdasr2  百度语音识别  
cordova-plugin-log2c-aliyun-push  阿里移动推送  

地图功能的 `amapKey` 和 `amapSecurityKey` 位于
`src/environments/environment*.ts`。GitHub 上传脚本会在发布快照中自动清空，
克隆后需使用绑定了自己域名的高德 Key；不要提交本机填写后的密钥。

## android App签名
android App签名方法
1.安装jdk  
2.在jdk\bin下，运行如下命令生成密钥：  
```base
keytool -genkey -alias <name> -keyalg RSA -validity 10000 -keystore <name>.keystore
```

其中name为自定义的名称  
3.使用如下命令进行签名：
```base
jarsigner -verbose -keystore <name>.keystore -signedjar <apkfilename>_signed.apk <apkfilename>.apk <name>.keystore  
```
如用户不想自行签名发布，可使用我们提供的付费发布服务  

## 相关资源链接
[ionic](https://ionicframework.com/docs/angular/your-first-app)  
[angular](https://angular.cn/docs)  


# 环境版本
Ionic:

   Ionic CLI                     : 5.2.3 (C:\Users\coloz\AppData\Roaming\npm\node_modules\ionic)
   Ionic Framework               : @ionic/angular 5.6.14
   @angular-devkit/build-angular : 0.901.15
   @angular-devkit/schematics    : 9.1.15
   @angular/cli                  : 9.1.15
   @ionic/angular-toolkit        : 2.0.0

Cordova:

   Cordova CLI       : 8.1.2 (cordova-lib@8.1.1)
   Cordova Platforms : android 8.1.0
   Cordova Plugins   : cordova-plugin-ionic-keyboard 2.2.0, cordova-plugin-ionic-webview 4.2.1, (and 26 other plugins)

Utility:

   cordova-res : not installed
   native-run  : 0.2.8

System:

   Android SDK Tools : 26.1.1 (C:\Users\coloz\AppData\Local\Android\Sdk)
   NodeJS            : v14.15.1 (C:\Program Files\nodejs\node.exe)
   npm               : 6.14.4
   OS                : Windows 10
