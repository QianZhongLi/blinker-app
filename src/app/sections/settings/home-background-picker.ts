import { Component, Input } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { NoticeService } from 'src/app/core/services/notice.service';

export interface Home2dBackground {
  img: string;
  isFull: boolean;
  name?: string;
}

@Component({
  selector: 'home-background-picker',
  templateUrl: './home-background-picker.html',
  styleUrls: ['./home-background-picker.scss']
})
export class HomeBackgroundPickerComponent {
  @Input() current: Home2dBackground | null = null;

  customMode = false;
  customUrl = '';
  customFull = true;
  selectedIndex = -1;

  readonly backgrounds: Array<Home2dBackground & { thumbnail: string }> = [
    { img: '', isFull: true, thumbnail: 'assets/img/bg/thumbnail/99.jpg' },
    { img: 'assets/img/headerbg.jpg', isFull: false, thumbnail: 'assets/img/bg/thumbnail/0.jpg' },
    { img: 'assets/img/bg/1.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/1.jpg' },
    { img: 'assets/img/bg/2.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/2.jpg' },
    { img: 'assets/img/bg/3.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/3.jpg' },
    { img: 'assets/img/bg/4.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/4.jpg' },
    { img: 'assets/img/bg/5.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/5.jpg' },
    { img: 'assets/img/bg/f1.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/f1.jpg' },
    { img: 'assets/img/bg/f2.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/f2.jpg' },
    { img: 'assets/img/bg/f3.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/f3.jpg' },
    { img: 'assets/img/bg/f4.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/f4.jpg' },
    { img: 'assets/img/bg/f5.jpg', isFull: true, thumbnail: 'assets/img/bg/thumbnail/f5.jpg' }
  ];

  get presetBackgrounds() {
    return this.backgrounds.slice(1);
  }

  constructor(
    private modalCtrl: ModalController,
    private noticeService: NoticeService
  ) { }

  ngOnInit() {
    this.selectedIndex = this.backgrounds.findIndex(item => (
      item.img === this.current?.img && item.isFull === this.current?.isFull
    ));
  }

  close() {
    this.modalCtrl.dismiss();
  }

  select(background: Home2dBackground, index: number) {
    this.selectedIndex = index;
    this.modalCtrl.dismiss({
      background: {
        img: background.img,
        isFull: background.isFull,
        name: background.name || background.img.split('/').pop() || '平面图'
      }
    });
  }

  showCustom() {
    this.customMode = true;
    this.customUrl = this.current?.img?.startsWith('http') ? this.current.img : '';
    this.customFull = this.current?.isFull !== false;
  }

  async importLocalFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;

    try {
      const dataUrl = await this.resizeLocalImage(file);
      this.modalCtrl.dismiss({ background: { img: dataUrl, isFull: true, name: file.name } });
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : '本地图片导入失败');
      input.value = '';
    }
  }

  saveCustom() {
    const value = this.customUrl.trim();
    if (!this.isSafeImageUrl(value)) return;
    let name = '网络图片';
    try { name = decodeURIComponent(new URL(value).pathname.split('/').pop() || name); } catch (_error) { }
    this.modalCtrl.dismiss({ background: { img: value, isFull: this.customFull, name } });
  }

  private isSafeImageUrl(value: string) {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:')
        && /\.(png|jpe?g|webp)(?:$|[?#])/i.test(url.href);
    } catch (_error) {
      return false;
    }
  }

  private resizeLocalImage(file: File): Promise<string> {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      return Promise.reject(new Error('请选择 PNG、JPEG 或 WebP 图片'));
    }
    if (file.size > 20 * 1024 * 1024) {
      return Promise.reject(new Error('图片不能超过 20MB'));
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('无法读取本地图片'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('图片格式无法识别'));
        image.onload = () => {
          const maxSide = 1600;
          const maxDataUrlChars = 900 * 1024;
          const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
          let width = Math.max(1, Math.round(image.naturalWidth * ratio));
          let height = Math.max(1, Math.round(image.naturalHeight * ratio));
          let quality = 0.82;
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          if (!context) {
            reject(new Error('当前设备无法处理图片'));
            return;
          }

          let dataUrl = '';
          for (let attempt = 0; attempt < 6; attempt++) {
            canvas.width = width;
            canvas.height = height;
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, width, height);
            context.drawImage(image, 0, 0, width, height);
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= maxDataUrlChars) {
              resolve(dataUrl);
              return;
            }
            width = Math.max(1, Math.round(width * 0.82));
            height = Math.max(1, Math.round(height * 0.82));
            quality = Math.max(0.58, quality - 0.05);
          }

          reject(new Error('图片内容过大，请裁剪后再试'));
        };
        image.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }
}
