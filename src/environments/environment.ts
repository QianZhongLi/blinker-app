export const environment = {
  production: false,
  // 新版后端 diandeng-service-3.0.0 地址
  apiBase: 'http://localhost:3001',        // Web 用户接口
  deviceApiBase: 'http://localhost:3000',  // 设备协议接口（可选）
  authApiBase: 'http://localhost:7000',    // Aily 登录网关（仅 authMode=aily 时使用）
  authMode: 'legacy' as 'legacy' | 'aily', // legacy 保持当前调试链；aily 启用邮箱验证码登录
  mqttHost: 'ws://localhost:1884',         // MQTT over WebSocket
  // 开发模式静态 token，对应 diandeng-service-3.0.0 的 USER_TOKEN
  userToken: 'dev-token-change-me',
  // 是否绕过登录（开发模式）
  devAuthBypass: true,
  // 是否在设备列表中显示压测产生的 load-xxx 设备
  showLoadTestDevices: false,
  // 高德 Web API Loader 地址（可在地图页本地覆盖）
  amapApiUrl: 'https://webapi.amap.com/loader.js',
  // 高德地图 Key（用于 Web 端 JSAPI 定位与逆地理编码）
  amapKey: '909a829e6f5c16791c929e8872b995c0',
  // 高德地图安全密钥（JSAPI 2.0 必填）
  amapSecurityKey: '78dfc8eae191e0d0e3941ca2d1c5e879'
};
