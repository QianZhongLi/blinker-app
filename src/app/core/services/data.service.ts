// 数据服务
// 用于服务和组件间共享数据、数据加载与初始化
import { Injectable } from '@angular/core';
import { Storage } from '@ionic/storage';
import { clearAccountDeviceConfigCacheEntries } from './revisioned-device-config';
import { BehaviorSubject, Subject } from 'rxjs';
import CryptoJS from 'crypto-js';
import { getDeviceId, randomId } from '../functions/func';
import { BlinkerBroker } from '../model/broker.model';
import { API, BROKER_HOST } from 'src/app/configs/api.config';
import { AuthData, UserData, OrderData, ShareDate } from '../model/data.model';
import { BLINKER_DEMO_ENABLED, createDemoAccount } from './demo-mode';
import { DemoDeviceService } from './demo-device.service';

@Injectable({
    providedIn: 'root'
})
export class DataService {

    authDataLoader = new BehaviorSubject(false);
    userDataLoader = new BehaviorSubject(false);
    deviceDataLoader = new BehaviorSubject(false);
    initCompleted = new BehaviorSubject(false);
    authCheck = new Subject;
    authDataExpire = new Subject;

    firstBoot = true;

    _auth: AuthData;
    set auth(auth: AuthData) {
        this._auth = auth
        this.saveAuthData()
        this.authDataLoader.next(true)
    }

    get auth() {
        return this._auth
    }

    get isAdvancedDeveloper() {
        if (this.user.level > 0) return true
        return false
    }

    user: UserData;

    device: OrderData;
    scene: OrderData;
    room: OrderData;
    auto: OrderData;
    block: OrderData;
    share: ShareDate;

    brokers: OrderData;
    tempImgFile: any;

    hasProDevice = false;

    constructor(
        private storage: Storage,
        private demo: DemoDeviceService,
    ) { }

    async init() {
        await this.loadAuthData()
        if (BLINKER_DEMO_ENABLED) {
            this._auth = this._auth || { uuid: 'blinker-demo', token: '' };
            this.load(createDemoAccount());
        }
    }

    async loadAuthData() {
        let auth = await this.storage.get('auth')
        if (auth != null) {
            this.auth = auth
        }
    }

    saveAuthData() {
        if (BLINKER_DEMO_ENABLED) return;
        this.storage.set('auth', this.auth);
    }

    removeAuthData() {
        if (BLINKER_DEMO_ENABLED) return;
        const accountId = this._auth && this._auth.uuid;
        if (accountId) this.clearAccountDeviceConfigCache(accountId);
        this.storage.remove('auth');
        this.auth = null;
        this.initCompleted.next(false);
        this.firstBoot = true;
    }

    private async clearAccountDeviceConfigCache(accountId: string) {
        try {
            await clearAccountDeviceConfigCacheEntries(this.storage, accountId);
        } catch (error) {
            console.warn('clear account device config cache failed', accountId, error);
        }
    }

    load(data) {
        if (BLINKER_DEMO_ENABLED) data = JSON.parse(JSON.stringify(data));
        const avatarName = String(data?.profiles?.avatar || '').trim();
        this.user = {
            avatar: avatarName
                ? API.USER.AVATAR + `/${avatarName}.jpg?date=${(new Date()).getTime()}`
                : 'assets/img/avatar.png',
            username: data.profiles.username,
            phone: data.profiles.phone,
            level: data.profiles.userLevel
        }
        //获取brokers
        this.brokers = {
            dict: this.initBrokers(data.brokers),
            list: this.getBrokerArray(data.brokers)
        }

        // 获取devices
        this.device = {
            dict: this.initDevices(data.devices),
            list: data.profiles.userConf.deviceList
        };

        if (typeof (data.profiles.userConf.sceneList) != 'undefined') {
            this.scene = {
                dict: typeof data.profiles.userConf.sceneList.data == "undefined" ? {} : data.profiles.userConf.sceneList.data,
                list: typeof data.profiles.userConf.sceneList.order == "undefined" ? [] : data.profiles.userConf.sceneList.order
            };
        }
        // 读取room
        if (typeof (data.profiles.userConf.roomList) != 'undefined') {
            this.room = {
                dict: typeof data.profiles.userConf.roomList.data == "undefined" ? {} : data.profiles.userConf.roomList.data,
                list: typeof data.profiles.userConf.roomList.order == "undefined" ? [] : data.profiles.userConf.roomList.order
            }
        }
        // 读取block
        if (typeof (data.profiles.userConf.blockList) != 'undefined') {

            this.block = {
                dict: data.profiles.userConf.blockList.data,
                list: data.profiles.userConf.blockList.order,
            }
        }
        // 读取share
        if (typeof (data.profiles.userConf.shareList) != 'undefined') {
            this.share = data.profiles.userConf.shareList;
        }
        // 数据修复
        this.fixData()
        // 添加设备必要属性
        this.addAttribute()


        this.userDataLoader.next(true);
        if (this.firstBoot) {
            // console.log('data service init completed');
            this.initCompleted.next(true);
            this.firstBoot = false;
        }
        this.checkDeveloper();
    }

    fixData() {
        this.device.list = this.checkInvalidDevice(this.device.list);
        this.checkDeviceList();
        if (typeof this.room.list != 'undefined')
            this.room.list.forEach(roomName => {
                this.room.dict[roomName] = this.checkInvalidDevice(this.room.dict[roomName])
            });
        // if (typeof this.scene.list != 'undefined') {
        //     console.log(this.scene);

        //     this.scene.list.forEach(sceneName => {
        //         this.scene.dict[sceneName] = this.checkInvalidDevice(this.scene.dict[sceneName])
        //     });
        // }
    }

    addAttribute() {
        // 添加isShared
        if (typeof this.share != 'undefined')
            this.share.shared.forEach(sharedDevice => {
                this.device.dict[sharedDevice.deviceName].config['isShared'] = true
            });
        // 添加isDiy
        this.device.list.forEach(deviceId => {
            if (this.device.dict[deviceId].deviceType.indexOf('Diy') > -1)
                this.device.dict[deviceId].config['isDiy'] = true
        })
    }

    initDevices(devices) {
        let deviceDict = {};
        for (const device of devices) {
            // 判断用户是否有专属设备
            if (!this.hasProDevice && device.deviceType != 'DiyArduino') {
                this.hasProDevice = true
            }
            let id = getDeviceId(device);
            let newDevice = device;
            newDevice['id'] = id;
            newDevice['subject'] = new Subject;
            const serverData = (typeof newDevice['data'] == 'object' && newDevice['data'] != null)
                ? { ...newDevice['data'] }
                : {};
            const serverOnlineStatus = (typeof serverData['onlineStatus'] == 'object' && serverData['onlineStatus'] != null)
                ? { ...serverData['onlineStatus'] }
                : {};
            if (typeof this.device != 'undefined' && typeof this.device.dict[id] != "undefined") {
                if (typeof this.device.dict[id].data != "undefined") {
                    const oldData = this.device.dict[id].data || {};
                    const oldOnlineStatus = (typeof oldData['onlineStatus'] == 'object' && oldData['onlineStatus'] != null)
                        ? { ...oldData['onlineStatus'] }
                        : {};
                    const mergedOnlineStatus = {
                        ...oldOnlineStatus,
                        ...serverOnlineStatus,
                        lastDataAt: typeof oldOnlineStatus['lastDataAt'] == 'number'
                            ? oldOnlineStatus['lastDataAt']
                            : (typeof serverOnlineStatus['lastDataAt'] == 'number' ? serverOnlineStatus['lastDataAt'] : null),
                        lastRequestAt: typeof oldOnlineStatus['lastRequestAt'] == 'number'
                            ? oldOnlineStatus['lastRequestAt']
                            : (typeof serverOnlineStatus['lastRequestAt'] == 'number' ? serverOnlineStatus['lastRequestAt'] : null),
                        lastRequestResult: oldOnlineStatus['lastRequestResult'] || serverOnlineStatus['lastRequestResult'] || 'idle'
                    };
                    const cloudMqttOnline = mergedOnlineStatus['mqttOnline'] === true
                        || mergedOnlineStatus['mqtt_online'] === 1
                        || (mergedOnlineStatus['status'] === 1 && mergedOnlineStatus['mode'] === 'mqtt');
                    newDevice['data'] = {
                        ...oldData,
                        ...serverData,
                        state: cloudMqttOnline ? 'online' : (typeof serverData['state'] != "undefined" ? serverData['state'] : oldData['state']),
                        enable: cloudMqttOnline ? true : (typeof serverData['enable'] != "undefined" ? serverData['enable'] : oldData['enable']),
                        onlineStatus: {
                            ...mergedOnlineStatus
                        }
                    }
                } else {
                    newDevice['data'] = serverData
                }
                if (typeof this.device.dict[id].storage != "undefined")
                    newDevice['storage'] = this.device.dict[id].storage
            } else {
                newDevice['data'] = Object.keys(serverData).length > 0 ? serverData : {
                    switch: '',
                    state: ''
                }
                newDevice['storage'] = {}
            }
            deviceDict[id] = newDevice;
            this.demo.markOnline(newDevice);
        }
        return deviceDict;
    }

    initBrokers(brokers) {
        let newBrokers = {}
        for (let broker of brokers) {
            // 不再适配onenet
            if (broker.vender == 'onenet') continue
            const key = broker.vender === 'blinker' && (broker.accountId || broker.deviceName === 'blinker')
                ? 'blinker'
                : (broker.deviceName || broker.vender)
            const existing = typeof this.brokers != 'undefined' ? this.brokers.dict[key] : undefined
            if (typeof existing != 'undefined' && !this.firstBoot) {
                newBrokers[key] = existing
                // 点灯broker每次刷新都会生成新的username、password，这里替换为新username、password
                if (broker.vender == "blinker") {
                    const fresh = this.initBlinkerBroker(broker)
                    if (newBrokers[key].client && newBrokers[key].client.options) {
                        newBrokers[key].client.options.password = fresh.options.password
                        newBrokers[key].client.options.username = fresh.options.username
                    }
                }
            } else if (broker.vender == "blinker") {
                newBrokers[key] = this.initBlinkerBroker(broker)
            } else if (broker.vender == "aliyun") {
                newBrokers[key] = this.initAliyunBroker(broker);
            }
        }
        return newBrokers
    }

    getBrokerArray(brokers) {
        let brokerArray = []
        for (let broker of brokers) {
            if (broker.vender == 'onenet') continue
            const key = broker.vender === 'blinker' && (broker.accountId || broker.deviceName === 'blinker')
                ? 'blinker'
                : (broker.deviceName || broker.vender)
            if (brokerArray.indexOf(key) === -1) brokerArray.push(key)
        }
        return brokerArray
    }


    initBlinkerBroker(broker) {
        // console.log(broker);
        const clientId = broker.clientId || broker.deviceName;
        let options = {
            keepalive: 65,
            clientId,
            protocolId: 'MQTT',
            protocolVersion: 4,
            clean: true,
            reconnectPeriod: 0,
            connectTimeout: 30 * 1000,
            queueQoSZero: false,
            username: broker.iotId,
            password: broker.iotToken
        }
        let dataTemplate = {
            fromDevice: broker.accountId || clientId,
            toDevice: '',
            deviceType: '',
            data: ''
        }
        let topic = {
            receive: '/device/' + clientId + '/r',
            send: '/device/' + clientId + '/s',
        }
        return {
            vender: "blinker",
            host: BROKER_HOST,
            options: options,
            topic: topic,
            dataTemplate: dataTemplate,
            connected: new BehaviorSubject(false)
        }
    }

    initAliyunBroker(broker): BlinkerBroker {
        let clientId = randomId();
        let productKey = broker.productKey;
        let deviceName = broker.deviceName;
        let timestamp = "789";
        let deviceSecret = broker.deviceSecret;
        let mqttClientId = clientId + '|securemode=2,signmethod=hmacsha1,timestamp=789|';
        let mqttusername = deviceName + '&' + productKey;
        let message = "clientId" + clientId + "deviceName" + deviceName + "productKey" + productKey + "timestamp" + timestamp;
        let mqttpassword = CryptoJS.HmacSHA1(message, deviceSecret).toString();
        let mqttHost = broker.url;
        let options = {
            keepalive: 65,
            clientId: mqttClientId,
            protocolId: 'MQTT',
            protocolVersion: 4,
            clean: true,
            reconnectPeriod: 0,
            connectTimeout: 30 * 1000,
            queueQoSZero: false,
            username: mqttusername,
            password: mqttpassword,
        }
        let dataTemplate = {
            fromDevice: broker.deviceName,
            toDevice: '',
            deviceType: '',
            data: ''
        }
        let topic = {
            receive: '/' + broker.productKey + '/' + broker.deviceName + '/r',
            send: '/' + broker.productKey + '/' + broker.deviceName + '/s',
        }
        return {
            vender: "aliyun",
            host: mqttHost,
            options: options,
            topic: topic,
            dataTemplate: dataTemplate,
            connected: new BehaviorSubject(false)
        }
    }

    initOnenetBroker(broker) {
        return {}
    }

    getDevice(id) {
        return this.device.dict[id]
    }

    // 检查deviceList中是否有无效的设备
    checkInvalidDevice(deviceList) {
        if (typeof deviceList == 'undefined') return []
        let newDeviceList = [];
        deviceList.forEach(deviceId => {
            if (typeof this.device.dict[deviceId] != 'undefined') {
                newDeviceList.push(deviceId)
            }
        });
        // if (newDeviceList.length == 0) {
        //     for (const deviceId in this.device.dict) {
        //         newDeviceList.push(deviceId)
        //     }
        // }
        return newDeviceList
    }

    // 检查deviceList是否有设备缺失
    checkDeviceList() {
        for (const deviceName in this.device.dict) {
            if (this.device.list.indexOf(deviceName) < 0) {
                this.device.list.push(deviceName)
            }
        }
    }

    isDeveloper = false;
    checkDeveloper() {
        this.device.list.forEach(deviceId => {
            if (this.device.dict[deviceId].deviceType.indexOf("Diy") > -1) {
                this.isDeveloper = true;
                return false
            }
        })
    }

    ensureDeviceCollections() {
        if (typeof this.device == 'undefined' || this.device == null) {
            this.device = {
                dict: {},
                list: []
            };
        }
        if (typeof this.device.dict == 'undefined' || this.device.dict == null) {
            this.device.dict = {};
        }
        if (typeof this.device.list == 'undefined' || this.device.list == null) {
            this.device.list = [];
        }
        if (typeof this.room == 'undefined' || this.room == null) {
            this.room = {
                dict: {},
                list: []
            };
        }
        if (typeof this.room.dict == 'undefined' || this.room.dict == null) {
            this.room.dict = {};
        }
        if (typeof this.room.list == 'undefined' || this.room.list == null) {
            this.room.list = [];
        }
    }

    ensureBrokerCollections() {
        if (typeof this.brokers == 'undefined' || this.brokers == null) {
            this.brokers = {
                dict: {},
                list: []
            };
        }
        if (typeof this.brokers.dict == 'undefined' || this.brokers.dict == null) {
            this.brokers.dict = {};
        }
        if (typeof this.brokers.list == 'undefined' || this.brokers.list == null) {
            this.brokers.list = [];
        }
    }

    addOrUpdateLocalBroker(broker) {
        if (typeof broker == 'undefined' || broker == null || !broker.vender) return null;

        this.ensureBrokerCollections();

        const key = broker.deviceName || broker.vender;
        const existing = this.brokers.dict[key];
        let nextBroker = broker;

        if (broker.vender == 'blinker') {
            nextBroker = this.initBlinkerBroker(broker);
        } else if (broker.vender == 'aliyun') {
            nextBroker = this.initAliyunBroker(broker);
        }

        if (typeof existing != 'undefined') {
            if (existing.connected) {
                nextBroker.connected = existing.connected;
            }
            if (existing.client) {
                nextBroker.client = existing.client;
                if (existing.client.options && nextBroker.options) {
                    existing.client.options.username = nextBroker.options.username;
                    existing.client.options.password = nextBroker.options.password;
                }
            }
        }

        this.brokers.dict[key] = nextBroker;
        if (this.brokers.list.indexOf(key) < 0) {
            this.brokers.list.push(key);
        }

        return nextBroker;
    }

    addOrUpdateLocalDevice(device) {
        if (typeof device == 'undefined' || device == null || !device.deviceName) return null;

        this.ensureDeviceCollections();

        const id = getDeviceId(device);
        const existing = this.device.dict[id];
        const nextDevice = JSON.parse(JSON.stringify(device));

        nextDevice.id = id;
        nextDevice.subject = typeof existing != 'undefined' ? existing.subject : new Subject;
        nextDevice.data = typeof existing != 'undefined' && typeof existing.data != 'undefined'
            ? existing.data
            : (typeof nextDevice.data != 'undefined' ? nextDevice.data : {
                switch: '',
                state: 'offline'
            });
        nextDevice.storage = typeof existing != 'undefined' && typeof existing.storage != 'undefined'
            ? existing.storage
            : (typeof nextDevice.storage != 'undefined' ? nextDevice.storage : {});

        if (typeof nextDevice.config == 'undefined' || nextDevice.config == null) {
            nextDevice.config = {};
        }
        if (typeof nextDevice.config.customName == 'undefined' || nextDevice.config.customName === '') {
            nextDevice.config.customName = nextDevice.deviceName;
        }
        if (typeof nextDevice.config.mode == 'undefined' || nextDevice.config.mode === '') {
            nextDevice.config.mode = 'mqtt';
        }
        if (typeof nextDevice.config.position == 'undefined' || nextDevice.config.position == null) {
            nextDevice.config.position = { location: [], address: '' };
        }
        if (typeof nextDevice.config.public == 'undefined') {
            nextDevice.config.public = 0;
        }
        if (typeof nextDevice.deviceType == 'string' && nextDevice.deviceType.indexOf('Diy') > -1) {
            nextDevice.config.isDiy = true;
            this.isDeveloper = true;
        }

        this.device.dict[id] = nextDevice;
        if (this.device.list.indexOf(id) < 0) {
            this.device.list.unshift(id);
        }

        this.userDataLoader.next(true);
        return nextDevice;
    }

    removeLocalDevice(deviceId) {
        if (typeof deviceId == 'undefined' || deviceId == null) return;

        this.ensureDeviceCollections();

        const id = this.device.dict[deviceId] ? deviceId : deviceId.toString().substr(0, 12);

        delete this.device.dict[id];
        this.device.list = this.device.list.filter(item => item != id);

        this.room.list.forEach(roomName => {
            if (Array.isArray(this.room.dict[roomName])) {
                this.room.dict[roomName] = this.room.dict[roomName].filter(item => item != id);
            }
        });

        if (typeof this.share != 'undefined' && this.share != null) {
            if (Array.isArray(this.share.shared)) {
                this.share.shared = this.share.shared.filter(item => item.deviceName != id);
            }
            if (typeof this.share.share == 'object' && this.share.share != null) {
                delete this.share.share[id];
            }
        }

        this.userDataLoader.next(true);
    }

    updateAvatarCache() {
        this.user.avatar = this.user.avatar.split('?')[0] + `?date = ${(new Date()).getTime()}`
    }

}
