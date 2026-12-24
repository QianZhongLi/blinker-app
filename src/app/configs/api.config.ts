import { environment } from 'src/environments/environment';

function resolveLoopbackEndpoint(configuredEndpoint: string): string {
    const endpoint = String(configuredEndpoint || '').trim();
    if (!endpoint || typeof window === 'undefined') return endpoint;

    const pageHost = String(window.location.hostname || '').trim();
    const normalizedPageHost = pageHost.toLowerCase();
    if (!pageHost || ['localhost', '127.0.0.1', '::1'].indexOf(normalizedPageHost) >= 0) {
        return endpoint;
    }

    try {
        const url = new URL(endpoint);
        const configuredHost = url.hostname.toLowerCase();
        if (['localhost', '127.0.0.1', '::1'].indexOf(configuredHost) < 0) {
            return endpoint;
        }
        url.hostname = pageHost;
        const resolved = url.toString();
        return endpoint.endsWith('/') ? resolved : resolved.replace(/\/$/, '');
    } catch (_error) {
        return endpoint;
    }
}

// MQTT over WebSocket (browser mqtt client only supports ws/wss)
export const BROKER_HOST = resolveLoopbackEndpoint(environment.mqttHost || 'ws://localhost:1884');

export const API_BASE = resolveLoopbackEndpoint(environment.apiBase || 'http://localhost:3001');
const SERVER_URL = API_BASE;
const SERVER_URL2 = API_BASE;
const AUTH_SERVER_URL = resolveLoopbackEndpoint(environment.authApiBase || API_BASE);
const AUTH_API_V1 = AUTH_SERVER_URL + '/api/v1';

export const API = {
    LOGIN: SERVER_URL + '/user/login',
    REGISTER: SERVER_URL + '/user/register',
    RETRIEVE: SERVER_URL + '/user/password/reset',
    SMSCODE: SERVER_URL + '/user/smscode',
    AUTH: {
        MODE: environment.authMode,
        CHALLENGE: AUTH_API_V1 + '/auth/altcha/challenge',
        EMAIL_CODE: AUTH_API_V1 + '/auth/email/code',
        EMAIL_LOGIN: AUTH_API_V1 + '/auth/email/login',
        LOGOUT: AUTH_API_V1 + '/auth/logout',
        ME: AUTH_API_V1 + '/auth/me',
        LOGIN: SERVER_URL + '/user/login',
        REGISTER: SERVER_URL + '/user/register',
        RETRIEVE: SERVER_URL + '/user/password/reset',
        SMSCODE: SERVER_URL + '/user/smscode',
        CHECK: SERVER_URL + '/user/token/check',
    },
    USER: {
        ALL: SERVER_URL + '/user/devices',
        DEVICE: SERVER_URL + '/user/devices',
        INFO: SERVER_URL + '/user/profile/get',
        SAVE_CONFIG: SERVER_URL + '/user/config/save',
        AVATAR: API_BASE + '/avatar',
        UPLOAD_AVATAR: SERVER_URL + '/user/avatar/upload',
        CHANGE_PASSWORD: SERVER_URL + '/user/password/change',
        CHANGE_PROFILE: SERVER_URL + '/user/profile/modify',
        ADD_DEVICE: SERVER_URL + '/user/device',
        DEL_DEVICE: SERVER_URL + '/user/device/remove',
        ROTATE_DEVICE_AUTHKEY: SERVER_URL + '/user/device',
        RESET_DEVICE_IDENTITY: SERVER_URL + '/user/device',
        CANCEL_ACCOUNT: SERVER_URL + '/user/cancel'
    },
    DEVICE: {
        NEW_VERSION: SERVER_URL + '/user/device/ota/get',
        OTA_STATE: SERVER_URL + '/user/device/ota/upgrade_status',
        STATUS_ALL: SERVER_URL + '/user/devices/status',
        TIME_SERIES_DATA: SERVER_URL + '/user/device/timeseries/',
        SCHEMA: SERVER_URL + '/user/device',
        LOAD_CONFIG: SERVER_URL + '/user/device/config',
        SAVE_CONFIG: SERVER_URL + '/user/device/config',
    },
    STORAGE: {
        TIME_SERIES_DATA: '',
        TEXT_DATA: '',
        OBJECT_DATA: ''
    },
    DEVICE_CONFIG: {
        CATALOGS: SERVER_URL2 + '/device/conf/catalogs',
        DEV: SERVER_URL2 + '/dev/device/conf/all',
        PUBLIC: SERVER_URL2 + '/device/conf/all',
    },
    ADDDEVICE: {
        ADDDEVICE: SERVER_URL + '/user/device',
        GET_MQTTKEY: SERVER_URL + '/user/device',
        CHECK: SERVER_URL + '/user/device/check',
        ADDDEVICE_SCAN: SERVER_URL + '/user/device/scancode/register',
    },
    SHARE: {
        SHARE_LIST: SERVER_URL + '/user/device/share/list',
        SHARE_DEVIE: SERVER_URL + '/user/device/share/master',
        DEL_SHARE: SERVER_URL + '/user/device/share/master/delete',
        ACCEPT_SHARED: SERVER_URL + '/user/device/share/slaver/accept',
        REFUSE_SHARED: SERVER_URL + '/user/device/share/slaver/refuse',
        DEL_SHARED: SERVER_URL + '/user/device/share/slaver/delete',
    },
    DEV_CENTER: {
        USER_LEVEL: SERVER_URL2 + '/dev/user',
        USER_AUTH: SERVER_URL2 + '/dev/auth',
        DATAKEYS: SERVER_URL2 + '/dev/storage',
        PRODEVICE: SERVER_URL2 + '/dev/device',
        PRODEVICE_KEY: SERVER_URL2 + '/dev/device/key',
        PRODEVICE_CONFIG: SERVER_URL2 + '/dev/device/conf',
        PRODEVICE_LAYOUTER: SERVER_URL2 + '/dev/device/conf/layouter',
        PUBLIC_PRODEVICE: SERVER_URL2 + '/dev/device/public',
    },
    MESSAGE: SERVER_URL + '/user/message',
    FEEDBACK: SERVER_URL + '/feedback',
    AUTO: {
        TASK: SERVER_URL + '/auto',
        TASK_STATE: SERVER_URL + '/auto/state'
    }
};
