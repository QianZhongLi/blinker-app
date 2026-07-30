import { Component, Input, ViewChild, ElementRef } from '@angular/core';
import { Layouter2Widget } from '../config';
import { CloudStorageService } from 'src/app/core/services/cloudStorage.service';
import { LayouterService } from '../../../layouter.service';
import { DataService } from 'src/app/core/services/data.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { Storage } from '@ionic/storage';
import { Subscription } from 'rxjs';


@Component({
  selector: 'widget-chart',
  templateUrl: 'widget-chart.html',
  styleUrls: ['widget-chart.scss']
})
export class WidgetChartComponent implements Layouter2Widget {

  @Input() device: BlinkerDevice;
  @Input() widget;
  @Input() isDemo = false;
  // chart;

  showNoData = false;
  showChart = false;
  historyLoading = false;
  historyLoadFailed = false;
  historyLatestFailed = false;

  get isHidden() {
    if (this.quickCode == 'rt') return false
    return this.showNoData
  }

  get noticeText() {
    if (this.quickCode == 'rt' && !this.isRealtimeEnabled()) {
      return '数据配置中启用实时以减小间隔'
    }
    if (this.quickCode != 'rt' && this.historyLoading) {
      return '正在读取历史数据'
    }
    if (this.quickCode != 'rt' && this.historyLoadFailed) {
      return '未返回历史记录'
    }
    if (this.quickCode != 'rt' && this.showNoData) {
      return '暂无数据'
    }
    return ''
  }

  quickCode = '1h';

  get mask() {
    if (this.quickCode == '1h') return 'HH:mm'
    if (this.quickCode == '1d') return 'HH:mm'
    if (this.quickCode == '1w') return 'M.D'
    if (this.quickCode == '1m') return 'M.D'
  }

  data = [];

  getRtData(key) {
    const separator = String(key || '').indexOf('.');
    const widgetKey = separator > 0 ? key.slice(0, separator) : key;
    const propKey = separator > 0 ? key.slice(separator + 1) : 'val';
    const widgetValue = this.device?.data?.[widgetKey];
    if (!widgetValue || typeof widgetValue.date === 'undefined') return;
    const value = propKey === '$value' ? widgetValue : widgetValue[propKey];
    if (typeof value === 'undefined') return;
    return { value, date: widgetValue.date }
  }

  selected0 = true;
  selected1 = true;
  selected2 = true;
  selectedKey;

  get key() {
    // widget.key identifies the chart widget itself; key0/key1/key2 are the data keys rendered in the chart.
    return this.widget.key;
  }

  get keys() {
    return [this.key0, this.key1, this.key2];
  }

  get ts() {
    return [this.t0, this.t1, this.t2];
  }

  get chartStyle() {
    if (this.selectedKey == this.key0) return this.style0
    if (this.selectedKey == this.key1) return this.style1
    if (this.selectedKey == this.key2) return this.style2
  }

  get chartColor() {
    if (this.selectedKey == this.key0) return this.color0
    if (this.selectedKey == this.key1) return this.color1
    if (this.selectedKey == this.key2) return this.color2
  }

  get key0() {
    return this.widget.key0;
  }

  get key1() {
    return this.widget.key1;
  }

  get key2() {
    return this.widget.key2;
  }

  get t0() {
    return this.getValue(['t0']);
  }

  get t1() {
    return this.getValue(['t1']);
  }

  get t2() {
    return this.getValue(['t2']);
  }

  get style0() {
    return this.getValue(['sty']);
  }

  get style1() {
    return this.getValue(['sty1']);
  }

  get style2() {
    return this.getValue(['sty2']);
  }

  get color0() {
    return this.getValue(['clr']);
  }

  get color1() {
    return this.getValue(['clr1']);
  }

  get color2() {
    return this.getValue(['clr2']);
  }

  getValue(valueKeys: string[]): any {
    for (let valueKey of valueKeys) {
      if (typeof this.widget[valueKey] != 'undefined')
        return this.widget[valueKey]
    };
    return
  }

  _lstyle
  @Input()
  set lstyle(lstyle) {
    this._lstyle = lstyle
  }
  get lstyle() {
    if (typeof this._lstyle != 'undefined')
      return this._lstyle
    if (typeof this.widget.lstyle != 'undefined')
      return this.widget.lstyle
    return 0;
  }

  @ViewChild('chartCanvas', { read: ElementRef, static: true }) chartCanvas: ElementRef;
  @ViewChild('chartbox', { read: ElementRef, static: true }) chartBox: ElementRef;

  constructor(
    private cloudStorageService: CloudStorageService,
    private LayouterService: LayouterService,
    private dataService: DataService,
    private noticeService: NoticeService,
    private storage: Storage,
  ) { }

  private deviceSub: Subscription;
  private layouterSub: Subscription;
  private historyPreparePromise: Promise<void> | null = null;
  private historyPrepareTimer: any;
  private showChartTimer: any;
  private initialHistoryTimer: any;
  private historyPrepareAttempts = 0;
  private historyInitialLoadDone = false;
  private historyStorageReady = false;
  private historyRetryAt = 0;
  private historyLoadSequence = 0;
  private destroyed = false;

  ngOnInit() {
    this.selectedKey = this.key0;
    this.quickCode = '1h';
    this.storage.set(`${this.device.deviceName}:${this.key}`, this.quickCode);
    this.showChartTimer = setTimeout(() => {
      if (this.destroyed) return;
      this.showChart = true
    }, 500)
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearInterval(this.updateTimer)
    clearTimeout(this.historyPrepareTimer)
    clearTimeout(this.showChartTimer)
    clearTimeout(this.initialHistoryTimer)
    this.deviceSub?.unsubscribe();
    this.layouterSub?.unsubscribe();
  }


  ngAfterViewInit() {
    if (this.device.config.mode == 'test') return
    this.initialHistoryTimer = setTimeout(() => {
      if (this.destroyed) return;
      this.prepareAndLoadHistory()
    }, this.isDemo ? 500 : 100);
    if (!this.isDemo) {
      this.deviceSub = this.device.subject?.subscribe(event => {
        if (!this.selectedKey || this.quickCode === 'rt') return;
        if (event?.key === 'localHistoryReady') {
          const sameKey = !event.dataKey || event.dataKey === this.selectedKey;
          const sameRange = !event.quickCode
            || event.quickCode === '*'
            || event.quickCode === this.quickCode;
          if (sameKey && sameRange) {
            this.processData();
            this.refreshHistoryStatus();
          }
          return;
        }
        if (event?.key === 'dataSchemaConfig') {
          this.historyStorageReady = false;
          this.prepareAndLoadHistory();
          return;
        }
        if (!this.historyStorageReady) {
          this.prepareAndLoadHistory();
        }
        const liveKeys = this.getChangedChartKeys(event);
        if (liveKeys.length === 0) {
          this.maybeRetryLatestHistory();
          return;
        }
        Promise.all(
          liveKeys
            .map(key => this.cloudStorageService.ingestLivePoint(this.device, key))
        )
          .then(results => {
            if (this.destroyed) return;
            if (results.some(updated => updated)
              && this.device?.data?.history?.[this.selectedKey]?.[this.quickCode]) {
              this.processData();
            }
            this.maybeRetryLatestHistory();
          })
          .catch(error => console.warn('chart live-tail update failed', error));
      });
      this.layouterSub = this.LayouterService.action.subscribe(act => {
        if (act.data == this.widget) {
          this.selectedKey = this.key0;
          this.prepareAndLoadHistory();
        }
      });
    }

  }

  // times;
  processData() {
    let min = null;
    let max = null;
    let data = [];
    // this.times = []
    const records = this.device?.data?.['history']?.[this.selectedKey]?.[this.quickCode] || [];
    records.forEach(element => {
      let date = new Date(element.date * 1000);
      data.push({ date: date, value: element.value })
      // 计算最大最小值
      // if (element.value > max || max == null) max = Math.ceil(element.value);
      // if (element.value < min || min == null) min = Math.floor(element.value);
    });
    this.data = data
    this.showNoData = data.length === 0;
  }

  switch(item) {
    if (item == 0) this.selected0 = !this.selected0;
    if (item == 1) this.selected1 = !this.selected1;
    if (item == 2) this.selected2 = !this.selected2;
  }

  changeQuickCode() {
    if (this.quickCode == 'rt') {
      this.renderRtChart();
    } else {
      clearInterval(this.updateTimer)
      this.getDataFromCloud();
    }
    this.storage.set(`${this.device.deviceName}:${this.key}`, this.quickCode)
  }

  changeKey(key) {
    if (this.selectedKey == key) return;
    this.selectedKey = key;
    if (this.quickCode == 'rt') {
      this.renderRtChart();
    } else {
      this.prepareAndLoadHistory();
    }


  }

  getDataFromCloud() {
    if (typeof this.selectedKey == 'undefined') return;

    const selectedKey = this.selectedKey;
    const quickCode = this.quickCode;
    const loadSequence = ++this.historyLoadSequence;
    this.historyLoading = true;
    this.historyLoadFailed = false;
    this.historyLatestFailed = false;
    this.showNoData = false;
    this.cloudStorageService.getTimeSeriesData(this.device, selectedKey, quickCode)
      .then(result => {
        if (!this.isCurrentHistoryLoad(loadSequence, selectedKey, quickCode)) return;
        const records = this.device?.data?.['history']?.[selectedKey]?.[quickCode] || [];
        if (result && records.length > 0) {
          this.processData();
          this.showNoData = false;
          this.refreshHistoryStatus();
          return;
        }
        this.showNoData = records.length === 0;
        this.historyLoadFailed = !result;
        this.refreshHistoryStatus();
      })
      .catch(() => {
        if (!this.isCurrentHistoryLoad(loadSequence, selectedKey, quickCode)) return;
        this.historyLoadFailed = true;
        this.historyLatestFailed = true;
        this.showNoData = false;
      })
      .finally(() => {
        if (this.isCurrentHistoryLoad(loadSequence, selectedKey, quickCode)) {
          this.historyLoading = false;
        }
      });
  }

  private isCurrentHistoryLoad(sequence: number, selectedKey: string, quickCode: string) {
    return !this.destroyed
      && sequence === this.historyLoadSequence
      && selectedKey === this.selectedKey
      && quickCode === this.quickCode;
  }

  private getChangedChartKeys(event: any): string[] {
    if (event?.key !== 'loaded' || !Array.isArray(event.dataKeys)) return [];
    const changedKeys = new Set(
      event.dataKeys
        .map(key => String(key || '').trim())
        .filter(key => !!key)
    );
    return this.keys.filter(key => {
      const normalized = String(key || '').trim();
      if (!normalized) return false;
      const separator = normalized.indexOf('.');
      const widgetKey = separator > 0 ? normalized.slice(0, separator) : normalized;
      return changedKeys.has(normalized) || changedKeys.has(widgetKey);
    });
  }

  private refreshHistoryStatus() {
    const status = this.cloudStorageService.getLocalHistoryStatus(
      this.device,
      this.selectedKey,
      this.quickCode
    );
    this.historyLatestFailed = status?.latestPullFailed === true;
  }

  private maybeRetryLatestHistory() {
    if (!this.historyLatestFailed || this.historyLoading || this.destroyed) return;
    const now = Date.now();
    if (now < this.historyRetryAt) return;
    this.historyRetryAt = now + 30000;
    this.getDataFromCloud();
  }

  private prepareAndLoadHistory(): Promise<void> {
    if (!this.selectedKey || this.destroyed) return Promise.resolve();
    if (this.historyPreparePromise) return this.historyPreparePromise;

    clearTimeout(this.historyPrepareTimer);
    this.historyPrepareAttempts++;
    this.historyPreparePromise = this.runHistoryPreparation()
      .finally(() => {
        this.historyPreparePromise = null;
      });
    return this.historyPreparePromise;
  }

  private async runHistoryPreparation() {
    const localReady = this.isDemo
      ? false
      : await this.cloudStorageService.ensureChartLocalStorage(
        this.device,
        this.keys.filter(key => !!key)
      );
    this.historyStorageReady = localReady;

    // Keep one compatibility load for old JSON devices. When a TLV schema
    // arrives slightly later during cold start, retry without repeating work
    // on every widget update.
    if (localReady || !this.historyInitialLoadDone) {
      this.historyInitialLoadDone = true;
      this.changeQuickCode();
    }

    if (!localReady && !this.isDemo && this.historyPrepareAttempts < 10 && !this.destroyed) {
      this.historyPrepareTimer = setTimeout(() => {
        this.prepareAndLoadHistory();
      }, 1000);
      return;
    }

    if (localReady) {
      this.historyPrepareAttempts = 0;
    }
  }

  renderRtChart() {
    // console.log('renderRtChart');
    clearInterval(this.updateTimer)
    if (typeof this.selectedKey == 'undefined') return
    if (!this.isRealtimeEnabled()) {
      this.data = []
      return
    }
    if (!this.dataService.isAdvancedDeveloper) {
      this.data = []
      this.noticeService.showToast('canNotBeUsed3');
      return;
    }
    this.updateData();
  }

  private isRealtimeEnabled() {
    const policy = this.getFieldPolicy(this.selectedKey);
    if (!policy) return false;
    return policy.mode === 'realtime' || policy.realtime === true;
  }

  private getFieldPolicy(key: string) {
    if (!key || !this.device?.config?.dataSchemaConfig) return null;
    let config = this.device.config.dataSchemaConfig;
    if (typeof config === 'string') {
      try {
        config = JSON.parse(config);
      } catch (error) {
        return null;
      }
    }
    const fields = config?.fields || {};
    return fields[key] || fields[`${key}.val`] || fields[`${key}.$value`] || null;
  }

  updateTimer;
  // getDataTimer;
  updateData() {
    clearInterval(this.updateTimer)
    this.data = []
    this.updateTimer = setInterval(() => {
      let newData = this.data.map(el => {
        return {
          date: el.date,
          value: el.value
        }
      })
      let newEl = this.getRtData(this.selectedKey)
      if (typeof newEl == 'undefined') return

      // if (newData != null) {
      newData.push({
        date: new Date(newEl.date * 1000),
        value: newEl.value
      })
      if (newData.length > 59) newData.shift()
      this.data = newData
      // }
    }, 1000);
  }

  refresh() {

  }

}
