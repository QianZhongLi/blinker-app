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
  // 发布包不共用开发者额度，由用户在设置页填写自己的高德 JSAPI 配置。
  amapApiUrl: '',
  amapKey: '',
  amapSecurityKey: ''
};
