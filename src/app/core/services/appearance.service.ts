import { DOCUMENT } from '@angular/common';
import { Inject, Injectable } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { filter } from 'rxjs/operators';

export type AppAppearanceTheme =
  | 'classic'
  | 'layouter'
  | 'glass-ios26'
  | 'glass-ios261'
  | 'glass-frost'
  | 'glass-clear'
  | 'glass-prism';

export type AppFontSize = 'small' | 'standard' | 'large' | 'xlarge';

export interface AppearanceChoice<T> {
  id: T;
  label: string;
  description: string;
  icon: string;
}

@Injectable({
  providedIn: 'root'
})
export class AppearanceService {
  readonly themes: Array<AppearanceChoice<AppAppearanceTheme>> = [
    { id: 'classic', label: '经典原版', description: '保留原页面样式', icon: 'fa-mobile-alt' },
    { id: 'layouter', label: '点灯蓝', description: '统一 Layouter2 风格', icon: 'fa-layer-group' },
    { id: 'glass-ios26', label: 'iOS 26 液态玻璃', description: '静态盖板与环境采样', icon: 'fa-gem' },
    { id: 'glass-ios261', label: 'iOS 26.1 液态玻璃', description: '折射盖板与统一透明组件', icon: 'fa-gem' }
  ];

  readonly fontSizes: Array<AppearanceChoice<AppFontSize>> = [
    { id: 'small', label: '小', description: '90%', icon: 'fa-font' },
    { id: 'standard', label: '标准', description: '100%', icon: 'fa-font' },
    { id: 'large', label: '大', description: '110%', icon: 'fa-font' },
    { id: 'xlarge', label: '特大', description: '120%', icon: 'fa-font' }
  ];

  readonly themeChange = new BehaviorSubject<AppAppearanceTheme>('glass-ios26');
  readonly fontSizeChange = new BehaviorSubject<AppFontSize>('standard');

  private readonly themeKey = 'blinker.appearance.theme';
  private readonly fontSizeKey = 'blinker.appearance.fontSize';
  private initialized = false;

  constructor(
    @Inject(DOCUMENT) private document: Document,
    private router: Router
  ) { }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.applyTheme(this.readTheme());
    this.applyFontSize(this.readFontSize());
    this.applyRouteClass(this.router.url);

    this.router.events
      .pipe(filter(event => event instanceof NavigationEnd))
      .subscribe((event: NavigationEnd) => this.applyRouteClass(event.urlAfterRedirects));
  }

  get theme(): AppAppearanceTheme {
    return this.themeChange.value;
  }

  get fontSize(): AppFontSize {
    return this.fontSizeChange.value;
  }

  setTheme(theme: AppAppearanceTheme) {
    if (!this.isTheme(theme)) return;
    this.write(this.themeKey, theme);
    this.applyTheme(theme);
  }

  setFontSize(size: AppFontSize) {
    if (!this.isFontSize(size)) return;
    this.write(this.fontSizeKey, size);
    this.applyFontSize(size);
  }

  private applyTheme(theme: AppAppearanceTheme) {
    // 26.1 inherits the stable iOS 26 material and only layers scoped fixes on top.
    const materialTheme = theme === 'glass-ios261' ? 'glass-ios26' : theme;
    const variant = theme === 'glass-ios261' ? 'ios26.1' : '';
    this.document.documentElement.setAttribute('data-blinker-theme', materialTheme);
    if (variant) this.document.documentElement.setAttribute('data-blinker-variant', variant);
    else this.document.documentElement.removeAttribute('data-blinker-variant');
    if (this.document.body) {
      this.document.body.setAttribute('data-blinker-theme', materialTheme);
      if (variant) this.document.body.setAttribute('data-blinker-variant', variant);
      else this.document.body.removeAttribute('data-blinker-variant');
    }
    this.themeChange.next(theme);
  }

  private applyFontSize(size: AppFontSize) {
    const scale = {
      small: '0.9',
      standard: '1',
      large: '1.1',
      xlarge: '1.2'
    }[size];
    this.document.documentElement.setAttribute('data-blinker-font', size);
    this.document.documentElement.style.setProperty('--blinker-font-scale', scale);
    if (this.document.body) this.document.body.setAttribute('data-blinker-font', size);
    this.fontSizeChange.next(size);
  }

  private applyRouteClass(url: string) {
    if (!this.document.body) return;
    const routeType = this.getRouteType(url);
    this.document.body.classList.toggle('blinker-settings-route', routeType === 'settings');
    this.document.body.classList.toggle('blinker-settings-workbench-route', routeType === 'workbench');
    this.document.body.classList.toggle('blinker-home-route', routeType === 'home');
  }

  private getRouteType(url: string): 'settings' | 'workbench' | 'home' | 'other' {
    const path = String(url || '').split('?')[0].split('#')[0];
    if (/^\/view\/home(?:\/|$)/.test(path)) return 'home';

    if ([
      /^\/floorplan-3d(?:\/|$)/,
      /^\/home-2d(?:\/|$)/
    ].some(pattern => pattern.test(path))) {
      return 'workbench';
    }

    if ([
      /^\/settings(?:\/|$)/,
      /^\/device-manager(?:\/|$)/,
      /^\/timer(?:\/|$)/,
      /^\/auto-manager(?:\/|$)/,
      /^\/scene-manager(?:\/|$)/,
      /^\/room-manager(?:\/|$)/,
      /^\/share-manager(?:\/|$)/,
      /^\/devcenter\/prodevice(?:\/|$)/
    ].some(pattern => pattern.test(path))) {
      return 'settings';
    }

    return 'other';
  }

  private readTheme(): AppAppearanceTheme {
    const stored = this.read(this.themeKey) as AppAppearanceTheme;
    return this.isTheme(stored) ? stored : 'glass-ios26';
  }

  private readFontSize(): AppFontSize {
    const stored = this.read(this.fontSizeKey) as AppFontSize;
    return this.isFontSize(stored) ? stored : 'standard';
  }

  private isTheme(value: any): value is AppAppearanceTheme {
    return this.themes.some(item => item.id === value);
  }

  private isFontSize(value: any): value is AppFontSize {
    return this.fontSizes.some(item => item.id === value);
  }

  private read(key: string): string {
    try {
      return localStorage.getItem(key) || '';
    } catch (_error) {
      return '';
    }
  }

  private write(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch (_error) { }
  }
}
