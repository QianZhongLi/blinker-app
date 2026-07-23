export const environment = {
  production: false,
  // 新版后端 diandeng-service-3.0 地址
  apiBase: 'http://localhost:3001',        // Web 用户接口
  deviceApiBase: 'http://localhost:3000',  // 设备协议接口（可选）
  mqttHost: 'ws://localhost:1884',         // MQTT over WebSocket
  // 开发模式静态 token，对应 diandeng-service-3.0 的 USER_TOKEN
  userToken: 'dev-token-change-me',
  // 是否绕过登录（开发模式）
  devAuthBypass: true,
  // 是否在设备列表中显示压测产生的 load-xxx 设备
  showLoadTestDevices: false,
  // 高德地图 Key（用于 Web 端 JSAPI 定位与逆地理编码）
  amapKey: '909a829e6f5c16791c929e8872b995c0',
  // 高德地图安全密钥（JSAPI 2.0 必填）
  amapSecurityKey: '78dfc8eae191e0d0e3941ca2d1c5e879'
};
