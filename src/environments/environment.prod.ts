export const environment = {
  production: true,
  apiBase: 'http://localhost:3001',
  deviceApiBase: 'http://localhost:3000',
  authApiBase: 'http://localhost:7000',
  authMode: 'legacy' as 'legacy' | 'aily',
  mqttHost: 'ws://localhost:1884',
  userToken: 'dev-token-change-me',
  devAuthBypass: true,
  showLoadTestDevices: false,
  // 高德 Web API Loader 地址（可在地图页本地覆盖）
  amapApiUrl: 'https://webapi.amap.com/loader.js',
  // 高德地图 Key（用于 Web 端 JSAPI 定位与逆地理编码）
  amapKey: '909a829e6f5c16791c929e8872b995c0',
  // 高德地图安全密钥（JSAPI 2.0 必填）
  amapSecurityKey: '78dfc8eae191e0d0e3941ca2d1c5e879'
};
