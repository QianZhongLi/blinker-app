import { environment } from 'src/environments/environment';

// MQTT over WebSocket (browser mqtt client only supports ws/wss)
export const BROKER_HOST = environment.mqttHost || 'ws://localhost:1884';

const SERVER_URL_BASE = environment.apiBase || 'http://localhost:7000';
const SERVER_URL = SERVER_URL_BASE;
const SERVER_URL2 = SERVER_URL_BASE;
const API_V1 = SERVER_URL + '/api/v1';

export const API = {
    LOGIN: API_V1 + '/auth/email/login',
    REGISTER: SERVER_URL + '/user/register',
    RETRIEVE: SERVER_URL + '/user/password/reset',
    SMSCODE: SERVER_URL + '/user/smscode',
    AUTH: {
        CHALLENGE: API_V1 + '/auth/altcha/challenge',
        EMAIL_CODE: API_V1 + '/auth/email/code',
        LOGIN: API_V1 + '/auth/email/login',
        LOGOUT: API_V1 + '/auth/logout',
        REGISTER: SERVER_URL + '/user/register',
        RETRIEVE: SERVER_URL + '/user/password/reset',
        SMSCODE: SERVER_URL + '/user/smscode',
        CHECK: API_V1 + '/auth/me',
    },
    USER: {
        ALL: API_V1 + '/devices',
        DEVICE: API_V1 + '/devices',
        INFO: API_V1 + '/auth/me',
        SAVE_CONFIG: SERVER_URL + '/user/config/save',
        AVATAR: SERVER_URL_BASE + '/avatar',
        UPLOAD_AVATAR: SERVER_URL + '/user/avatar/upload',
        CHANGE_PASSWORD: SERVER_URL + '/user/password/change',
        CHANGE_PROFILE: SERVER_URL + '/user/profile/modify',
        ADD_DEVICE: API_V1 + '/devices',
        DEL_DEVICE: API_V1 + '/devices',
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
        DEV: SERVER_URL2 + '/dev/device/conf/all',
        PUBLIC: SERVER_URL2 + '/device/conf/all',
    },
    ADDDEVICE: {
        ADDDEVICE: API_V1 + '/devices',
        GET_MQTTKEY: API_V1 + '/devices',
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
