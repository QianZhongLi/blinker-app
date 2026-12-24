import { Component, OnDestroy, OnInit } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { Subscription } from 'rxjs';
import {
  TrafficCategoryCounter,
  TrafficStatisticsService,
  TrafficStatisticsSnapshot
} from '../core/services/traffic-statistics.service';

@Component({
  selector: 'app-traffic-statistics',
  templateUrl: './traffic-statistics.component.html',
  styleUrls: ['./traffic-statistics.component.scss']
})
export class TrafficStatisticsComponent implements OnInit, OnDestroy {
  snapshot: TrafficStatisticsSnapshot;
  private subscription: Subscription;

  constructor(
    public traffic: TrafficStatisticsService,
    private modalCtrl: ModalController
  ) {
    this.snapshot = traffic.snapshot;
  }

  ngOnInit(): void {
    this.subscription = this.traffic.changes.subscribe(snapshot => {
      this.snapshot = snapshot;
    });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  close(): void {
    this.modalCtrl.dismiss();
  }

  reset(): void {
    this.traffic.reset();
  }

  async copy(): Promise<void> {
    const text = this.traffic.toPlainText(this.snapshot);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (_error) {
      // Fall through to the DOM copy path.
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'readonly');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }

  formatBytes(value: number): string {
    const bytes = Number(value || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  formatPercent(value: number | null): string {
    return value == null || !Number.isFinite(value) ? '-' : `${value.toFixed(2)}%`;
  }

  categoryRatio(item: TrafficCategoryCounter): number | null {
    if (!item || item.equivalentMqttBytes <= 0) return null;
    return item.mqttBytes / item.equivalentMqttBytes * 100;
  }

  categoryName(category: string): string {
    const labels = {
      'alias': 'Alias 配置',
      'schema': 'Schema',
      'online': '账号在线快照',
      'online-status': '在线状态',
      'history': '历史数据',
      'notify': '通知',
      'config-control': '频率/控制配置',
      'state-query': '状态查询',
      'data-tlv': 'TLV 数据',
      'data-json': 'JSON 数据',
      'unknown': '其他'
    };
    return labels[category] || category;
  }
}
