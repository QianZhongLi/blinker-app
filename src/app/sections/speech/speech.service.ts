import { Injectable, NgZone } from '@angular/core';
import { Platform } from '@ionic/angular';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';
import { DataService } from 'src/app/core/services/data.service';
import { Subject } from 'rxjs';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { parseLayouterConfigText } from 'src/app/core/functions/layouter-config-codec';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';

declare var cordova;

@Injectable()
export class SpeechService {

  playAudio = new Subject;

  content: Subject<String> = new Subject;
  action: Subject<String> = new Subject;

  audio = {
    "Begin": ["Begin"],
    "End": ["End"],
    "CannotControl": ["CannotControl"],
    "ChoseDevice": ["ChoseDevice"],
    "Unsupport": ["Unsupport"],
    "Help": ["Help"],
    "DevMode": ["DevMode"],
    "Boot": ["Boot"],
    "NetError": ["NetError"],
    "Wait": ["Wait1", "Wait2", "Doing"],
    "Opening": ["Opening1", "Opening2"],
    "Opened": ["Opened1", "Opened2"],
    "Opened2": ["Opened2"],
    "Closing": ["Closing1", "Closing2"],
    "Closed": ["Closed1", "Closed2"],
    "Closed2": ["Closed2"],
    "DeviceOpened": ["DeviceOpened"],
    "DeviceClosed": ["DeviceClosed"],
    "Doing": ["Doing"],
    "Done": ["Done"],
    "Error": ["Error1", "Error2", "Error3"],
    "NotFound": ["NotFound1", "NotFound2"],
    "Get": ["Get1", "Get2", "Get3", "Get4"]
  }


  public result;
  public speechCmdList = {};
  public speechTextList = [];
  private webRecognizer: any = null;

  get deviceDataList() {
    return this.dataService.device.list
  }

  get deviceDataDict() {
    return this.dataService.device.dict
  }

  get roomDataList() {
    return this.dataService.room.list
  }

  get roomDataDict() {
    return this.dataService.room.dict
  }

  constructor(
    public deviceService: DeviceService,
    public userService: UserService,
    private dataService: DataService,
    public plt: Platform,
    private deviceConfigService: DeviceConfigService,
    private deviceActionConfigService: DeviceActionConfigService,
    private ngzone: NgZone
  ) {
  }

  recognize() {
    cordova.plugins.bdasr.addEventListener((res) => {
      this.ngzone.run(() => {
        if (!res) {
          return;
        }
        switch (res.type) {
          case "asrReady": {
            // console.log("等待语音输入")
            break;
          }
          case "asrBegin": {
            // console.log("开始语音输入")
            break;
          }
          case "asrEnd": {
            console.log("等待识别结果")
            break;
          }
          case "asrText": {
            console.log(res.message);
            if (this.plt.is('android')) {
              this.result = JSON.parse(res.message).best_result;
            }
            else {
              if (typeof (res.message.origin_result.result.word[0]) != "undefined")
                this.result = res.message.origin_result.result.word[0].toString();
              else if (typeof (res.message.results_recognition) != "undefined")
                this.result = res.message.results_recognition.toString();
              else this.result = "";
            }
            console.log("识别结果：" + this.result);
            this.content.next(this.result);
            break;
          }
          case "asrFinish": {
            console.log("识别结果：" + this.result);
            this.process(this.result);
            break;
          }
          case "asrCancel": {
            // 语音识别取消
            console.log("语音识别取消");
            break;
          }
          default:
            break;
        }
      })

    }, (err) => {
      this.ngzone.run(() => {
        this.action.next('Error')
      })
    });
  }

  start() {
    if (this.plt.is('cordova')) {
      this.ngzone.run(() => {
        cordova.plugins.bdasr.startSpeechRecognize();
        this.recognize();
      })

      return;
    }

    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Recognition) {
      this.action.next('Unsupport');
      return;
    }

    this.endWebRecognition();
    const recognizer = new Recognition();
    this.webRecognizer = recognizer;
    recognizer.lang = 'zh-CN';
    recognizer.continuous = false;
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;
    recognizer.onresult = (event: any) => {
      const text = String(event?.results?.[0]?.[0]?.transcript || '');
      this.ngzone.run(() => {
        this.result = text;
        this.content.next(text);
      });
    };
    recognizer.onerror = (event: any) => {
      if (event?.error === 'aborted') return;
      this.ngzone.run(() => this.action.next(event?.error === 'no-speech' ? 'NotFound' : 'Error'));
    };
    recognizer.onend = () => {
      if (this.webRecognizer !== recognizer) return;
      this.webRecognizer = null;
      const result = this.result;
      this.result = '';
      if (result) this.ngzone.run(() => this.process(result));
    };
    this.result = '';
    try {
      recognizer.start();
    } catch (_error) {
      this.webRecognizer = null;
      this.action.next('Error');
    }
  }

  end() {
    if (this.plt.is('cordova')) {
      this.ngzone.run(() => {
        cordova.plugins.bdasr.cancelSpeechRecognize();
        this.recognize();
      })
      return;
    }
    this.endWebRecognition();
  }

  // 分发数据
  async process(str) {
    const command = this.normalizeCommand(str);
    if (!command || typeof this.speechCmdList[command] == 'undefined') {
      this.action.next('NotFound')
      return false;
    }
    if (this.speechCmdList[command].device.config.mode == 'mqtt') {
      this.deviceService.pubMessage(this.speechCmdList[command].device, this.speechCmdList[command].act);
      this.action.next('Sent')
      return true;
    }
    else {
      this.action.next('Wait')
      let result = await this.deviceService.connectDevice(this.speechCmdList[command].device, "hide");
      if (result) {
        window.setTimeout(() => {
          this.deviceService.sendData(this.speechCmdList[command].device, this.speechCmdList[command].act);
        }, 500);
        this.action.next('Done')
        window.setTimeout(() => {
          this.deviceService.disconnectDevice(this.speechCmdList[command].device);
        }, 1000);
        return true;
      } else {
        this.action.next('CannotControl')
        this.deviceService.disconnectDevice(this.speechCmdList[command].device);
        return false;
      }
    }
  }

  getSpeechCmd() {
    this.speechCmdList = {};
    this.speechTextList = [];
    for (const deviceId of (this.deviceDataList || [])) {
      const device = this.deviceDataDict?.[deviceId];
      if (!device) continue;
      const previousCount = Object.keys(this.speechCmdList).length;
      this.getDiyDeviceSpeechCmd(device);
      if (Object.keys(this.speechCmdList).length === previousCount) {
        this.getProDeviceSpeechCmd(device);
      }
    }
  }

  getDiyDeviceSpeechCmd(device: BlinkerDevice) {
    const cachedConfig = device?.data?.['layouterData'];
    let deviceConfig = cachedConfig && typeof cachedConfig === 'object' ? cachedConfig : null;
    if (!deviceConfig) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter !== 'string' || !rawLayouter.trim()) return;
      try {
        deviceConfig = parseLayouterConfigText(rawLayouter).data;
      } catch (_error) {
        return;
      }
    }
    const actions = this.readActions(deviceConfig?.actions);
    this.registerActions(
      device,
      actions.length > 0 ? actions : this.deviceActionConfigService.generateActions(deviceConfig)
    );
  }

  getProDeviceSpeechCmd(device: BlinkerDevice) {
    let deviceConfig = this.deviceConfigService.getDeviceConfig(device);
    if (typeof deviceConfig == 'undefined') return
    this.registerActions(device, this.readActions(deviceConfig.actions));
  }

  private registerActions(device: BlinkerDevice, actions: any[]) {
    actions.forEach(action => {
      if (!action || typeof action.text !== 'string' || typeof action.cmd === 'undefined') return;
      let actTextList = this.processCmd(device, action.text)
      for (const text of actTextList) {
        const command = this.normalizeCommand(text);
        if (!command) continue;
        this.speechCmdList[command] = {
          act: typeof action.cmd === 'string' ? action.cmd : JSON.stringify(action.cmd),
          device: device
        }
        if (this.speechTextList.indexOf(text) === -1) this.speechTextList.push(text);
      }
    })
  }

  private readActions(value: any): any[] {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
      return [];
    }
  }

  private normalizeCommand(value: any): string {
    return String(value == null ? '' : value)
      .trim()
      .replace(/[。！？!?]+$/g, '')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  private endWebRecognition() {
    const recognizer = this.webRecognizer;
    this.webRecognizer = null;
    if (!recognizer) return;
    recognizer.onend = null;
    try { recognizer.abort(); } catch (_error) { }
  }

  processCmd(device: BlinkerDevice, actcmd) {
    let cmd = String(actcmd || '')
    let cmdList = []
    cmdList.push(cmd.replace(/(\?|？)name/g, device.config.customName))
    if (cmd.search(/\?name/) > -1) {
      let rooms = this.findRooms(device);
      for (const roomname of rooms) {
        cmdList.push(cmd.replace(/(\?|？)name/g, roomname + '的' + device.config.customName))
      }
    }
    // if (cmd.search(/\?room/) > -1) {
    //   let rooms = this.findRooms(device);
    //   for (const roomname of rooms) {
    //     cmdList.push(cmd.replace(/(\?|？)name/g, device.config.customName).replace(/(\?|？)room/g, roomname))
    //   }
    // } else {
    //   cmdList.push(cmd.replace(/(\?|？)name/g, device.config.customName))
    // }
    return cmdList
  }

  findRooms(device: BlinkerDevice) {
    let rooms = []
    for (const roomname of this.roomDataList) {
      if (this.roomDataDict[roomname].indexOf(device.id) > -1)
        rooms.push(roomname)
    }
    return rooms
  }

}
