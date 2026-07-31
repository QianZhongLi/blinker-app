export const environment = {
  production: false,
  // Aily IoT Gateway 用户与设备接口
  apiBase: 'http://localhost:7000',
  deviceApiBase: 'http://localhost:3000',  // 设备协议接口（可选）
  mqttHost: 'ws://localhost:1884',         // MQTT over WebSocket
  // 仅供旧设备协议接口使用，不再作为用户登录 token
  userToken: 'dev-token-change-me',
  devAuthBypass: false,
  // 是否在设备列表中显示压测产生的 load-xxx 设备
  showLoadTestDevices: false,
  // 高德地图 Key（用于 Web 端 JSAPI 定位与逆地理编码）
  amapKey: '',
  // 高德地图安全密钥（JSAPI 2.0 必填）
  amapSecurityKey: ''
};
