import { DOCUMENT } from '@angular/common';
import { Inject, Injectable } from '@angular/core';

export interface Ios261GlassTuning {
  glassWidth: number;
  glassHeight: number;
  glassRadius: number;
  glassOffsetX: number;
  glassOffsetY: number;
  thickness: number;
  bezel: number;
  ior: number;
  centerRange: number;
  centerScale: number;
  blur: number;
  specular: number;
  tint: number;
  shadow: number;
  trackWidth: number;
  trackHeight: number;
  dotWidth: number;
  dotHeight: number;
  dotGap: number;
  playbackSpeed: number;
  outboundSpeed: number;
  landingSpeed: number;
  dragReturnSpeed: number;
  sliderSpeed: number;
}

export type Ios261AnimationSegment = 'outbound' | 'landing' | 'dragReturn' | 'slider';

export interface Ios261GlassControl {
  key: keyof Ios261GlassTuning;
  label: string;
  min: number;
  max: number;
  step: number;
  digits?: number;
  suffix?: string;
}

export interface Ios261GlassControlGroup {
  title: string;
  controls: Ios261GlassControl[];
}

@Injectable({ providedIn: 'root' })
export class Ios261GlassTuningService {
  readonly defaults: Ios261GlassTuning = {
    glassWidth: 64,
    glassHeight: 42,
    glassRadius: 21,
    glassOffsetX: 0,
    glassOffsetY: 0,
    thickness: 3,
    bezel: 13,
    ior: 3,
    centerRange: 100,
    centerScale: 80,
    blur: 0,
    specular: 0,
    tint: 0,
    shadow: 0.1,
    trackWidth: 60,
    trackHeight: 30,
    dotWidth: 34,
    dotHeight: 26,
    dotGap: 2,
    playbackSpeed: 1.2,
    outboundSpeed: 1,
    landingSpeed: 1,
    dragReturnSpeed: 1,
    sliderSpeed: 1
  };

  readonly groups: Ios261GlassControlGroup[] = [
    {
      title: 'GLASS',
      controls: [
        { key: 'glassWidth', label: 'Width', min: 20, max: 200, step: 1, suffix: 'px' },
        { key: 'glassHeight', label: 'Height', min: 20, max: 80, step: 1, suffix: 'px' },
        { key: 'glassRadius', label: 'Radius', min: 4, max: 100, step: 1, suffix: 'px' }
      ]
    },
    {
      title: 'POSITION',
      controls: [
        { key: 'glassOffsetX', label: 'Offset X', min: -30, max: 30, step: 0.5, digits: 1, suffix: 'px' },
        { key: 'glassOffsetY', label: 'Offset Y', min: -30, max: 30, step: 0.5, digits: 1, suffix: 'px' }
      ]
    },
    {
      title: 'REFRACTION',
      controls: [
        { key: 'thickness', label: 'Thickness', min: 0, max: 50, step: 1 },
        { key: 'bezel', label: 'Bezel', min: 2, max: 60, step: 1 },
        { key: 'ior', label: 'IOR', min: 1, max: 3, step: 0.05, digits: 2 },
        { key: 'centerRange', label: 'Center range', min: 0, max: 100, step: 1, suffix: '%' },
        { key: 'centerScale', label: 'Center scale', min: 50, max: 120, step: 1, suffix: '%' }
      ]
    },
    {
      title: 'LOOK',
      controls: [
        { key: 'blur', label: 'Blur', min: 0, max: 12, step: 0.5, digits: 1 },
        { key: 'specular', label: 'Specular', min: 0, max: 1, step: 0.05, digits: 2 },
        { key: 'tint', label: 'Tint', min: 0, max: 40, step: 1, suffix: '%' },
        { key: 'shadow', label: 'Shadow', min: 0, max: 1, step: 0.05, digits: 2 }
      ]
    },
    {
      title: 'SWITCH',
      controls: [
        { key: 'trackWidth', label: 'Track W', min: 44, max: 90, step: 1, suffix: 'px' },
        { key: 'trackHeight', label: 'Track H', min: 24, max: 50, step: 1, suffix: 'px' },
        { key: 'dotWidth', label: 'White W', min: 20, max: 70, step: 1, suffix: 'px' },
        { key: 'dotHeight', label: 'White H', min: 18, max: 46, step: 1, suffix: 'px' },
        { key: 'dotGap', label: 'Gap', min: 0, max: 8, step: 0.5, digits: 1, suffix: 'px' }
      ]
    },
    {
      title: 'ANIMATION',
      controls: [
        { key: 'playbackSpeed', label: 'Overall', min: 0.25, max: 3, step: 0.05, digits: 2, suffix: 'x' },
        { key: 'outboundSpeed', label: 'Fly out', min: 0.25, max: 3, step: 0.05, digits: 2, suffix: 'x' },
        { key: 'landingSpeed', label: 'Land', min: 0.25, max: 3, step: 0.05, digits: 2, suffix: 'x' },
        { key: 'dragReturnSpeed', label: 'Drag back', min: 0.25, max: 3, step: 0.05, digits: 2, suffix: 'x' },
        { key: 'sliderSpeed', label: 'Slider', min: 0.25, max: 3, step: 0.05, digits: 2, suffix: 'x' }
      ]
    }
  ];

  value: Ios261GlassTuning = { ...this.defaults };

  private readonly storageKey = 'blinker.ios261.glassTuning.v2';
  private readonly legacyStorageKey = 'blinker.ios261.glassTuning.v1';
  private initialized = false;
  private previewTimer: any;
  private lastDisplacementSignature = '';
  private lastSpecularSignature = '';

  constructor(@Inject(DOCUMENT) private document: Document) { }

  get active(): boolean {
    return this.document.documentElement.getAttribute('data-blinker-variant') === 'ios26.1';
  }

  init() {
    if (!this.initialized) {
      this.initialized = true;
      this.value = this.read();
    }
    this.apply();
  }

  getAnimationDuration(segment: Ios261AnimationSegment, baseDuration: number): number {
    const segmentKey: { [key in Ios261AnimationSegment]: keyof Ios261GlassTuning } = {
      outbound: 'outboundSpeed',
      landing: 'landingSpeed',
      dragReturn: 'dragReturnSpeed',
      slider: 'sliderSpeed'
    };
    const overallSpeed = Math.max(0.05, Number(this.value.playbackSpeed) || 1);
    const segmentSpeed = Math.max(0.05, Number(this.value[segmentKey[segment]]) || 1);
    return Math.max(60, Math.round(baseDuration / (overallSpeed * segmentSpeed)));
  }

  setPreviewActive(active: boolean) {
    const root = this.document.documentElement;
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = undefined;
    }
    if (active && this.active) {
      root.setAttribute('data-ios261-glass-tuning', 'open');
      return;
    }
    if (root.getAttribute('data-ios261-glass-tuning') === 'open') {
      root.setAttribute('data-ios261-glass-tuning', 'closing');
      this.previewTimer = setTimeout(() => {
        root.removeAttribute('data-ios261-glass-tuning');
        this.previewTimer = undefined;
      }, this.getAnimationDuration('landing', 420));
      return;
    }
    root.removeAttribute('data-ios261-glass-tuning');
  }

  update(control: Ios261GlassControl, rawValue: any) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const value = Math.min(control.max, Math.max(control.min, parsed));
    this.value = { ...this.value, [control.key]: value };
    this.write();
    this.apply();
  }

  reset() {
    this.value = { ...this.defaults };
    this.write();
    this.apply();
  }

  displayValue(control: Ios261GlassControl): string {
    const digits = typeof control.digits === 'number' ? control.digits : 0;
    return `${Number(this.value[control.key]).toFixed(digits)}${control.suffix || ''}`;
  }

  private apply() {
    const root = this.document.documentElement;
    const style = root.style;
    const value = this.value;
    const trackWidth = Math.max(1, value.trackWidth);
    const trackHeight = Math.max(1, value.trackHeight);
    const dotWidth = Math.min(value.dotWidth, Math.max(1, trackWidth - (value.dotGap * 2)));
    const dotHeight = Math.min(value.dotHeight, Math.max(1, trackHeight - (value.dotGap * 2)));
    const travel = Math.max(0, trackWidth - dotWidth - (value.dotGap * 2));
    const glassWidth = Math.max(1, value.glassWidth);
    const glassHeight = Math.max(1, value.glassHeight);
    const collapseX = dotWidth / glassWidth;
    const collapseY = dotHeight / glassHeight;
    const lensTop = ((trackHeight - glassHeight) / 2) + value.glassOffsetY;
    const lensOffLeft = value.dotGap + (dotWidth / 2) - (glassWidth / 2) + value.glassOffsetX;
    const lensOnLeft = trackWidth - value.dotGap - (dotWidth / 2) - (glassWidth / 2) + value.glassOffsetX;
    const bezelRatio = Math.min(1, Math.max(0, value.bezel / 60));

    const setPx = (name: string, input: number) => style.setProperty(name, `${this.round(input)}px`);
    const setNumber = (name: string, input: number) => style.setProperty(name, String(this.round(input, 4)));

    setPx('--ios261-toggle-track-width', trackWidth);
    setPx('--ios261-toggle-track-height', trackHeight);
    setPx('--ios261-toggle-track-radius', trackHeight / 2);
    setPx('--ios261-toggle-dot-width', dotWidth);
    setPx('--ios261-toggle-dot-height', dotHeight);
    setPx('--ios261-toggle-dot-radius', dotHeight / 2);
    setPx('--ios261-toggle-dot-gap', value.dotGap);
    setPx('--ios261-toggle-travel', travel);
    setPx('--ios261-toggle-lens-width', glassWidth);
    setPx('--ios261-toggle-lens-height', glassHeight);
    setPx('--ios261-toggle-lens-radius', value.glassRadius);
    setPx('--ios261-toggle-lens-top', lensTop);
    setPx('--ios261-toggle-lens-off-left', lensOffLeft);
    setPx('--ios261-toggle-lens-on-left', lensOnLeft);
    setPx('--ios261-toggle-right-start', -travel);
    setPx('--ios261-toggle-right-early', -travel * 0.9333);
    setPx('--ios261-toggle-right-mid', -travel * 0.5);
    setPx('--ios261-toggle-left-start', travel);
    setPx('--ios261-toggle-left-early', travel * 0.9333);
    setPx('--ios261-toggle-left-mid', travel * 0.5);
    setNumber('--ios261-toggle-collapse-x', collapseX);
    setNumber('--ios261-toggle-collapse-y', collapseY);
    setPx('--ios261-glass-blur', value.blur);
    setNumber('--ios261-glass-specular-opacity', value.specular);
    setNumber('--ios261-glass-tint-alpha', (value.tint / 100) * 0.4);
    setNumber('--ios261-glass-shadow-alpha', value.shadow);
    setNumber('--ios261-glass-edge-white-alpha', 0.18 + (0.74 * bezelRatio));
    setNumber('--ios261-glass-edge-blue-alpha', 0.34 * bezelRatio);
    setNumber('--ios261-glass-edge-orange-alpha', 0.27 * bezelRatio);
    setNumber('--ios261-glass-edge-bottom-alpha', 0.18 * bezelRatio);
    style.setProperty('--ios261-duration-outbound', `${this.getAnimationDuration('outbound', 900)}ms`);
    style.setProperty('--ios261-duration-landing', `${this.getAnimationDuration('landing', 760)}ms`);
    style.setProperty('--ios261-duration-drag-return', `${this.getAnimationDuration('dragReturn', 420)}ms`);
    style.setProperty('--ios261-duration-slider', `${this.getAnimationDuration('slider', 420)}ms`);
    style.setProperty('--ios261-duration-preview-close', `${this.getAnimationDuration('landing', 420)}ms`);

    this.rebuildRefractionFilter(value, glassWidth, glassHeight);
  }

  // Adapted from archisvaze/liquid-glass: calculate a real lens profile first,
  // then encode the X/Y refraction vectors into the R/G channels of a bitmap.
  private rebuildRefractionFilter(value: Ios261GlassTuning, width: number, height: number) {
    const displacementImage = this.document.querySelector('#blinker-thick-refraction-displacement') as SVGImageElement;
    const displacementMap = this.document.querySelector('#blinker-thick-refraction-map') as SVGFEDisplacementMapElement;
    const specularImage = this.document.querySelector('#blinker-thick-refraction-specular') as SVGImageElement;
    const blur = this.document.querySelector('#blinker-thick-refraction-blur') as SVGFEGaussianBlurElement;
    const specularAlpha = this.document.querySelector('#blinker-thick-refraction-specular-alpha') as SVGFEFuncAElement;
    if (!displacementImage || !displacementMap || !specularImage || !blur || !specularAlpha) return;

    const mapWidth = Math.max(2, Math.round(width));
    const mapHeight = Math.max(2, Math.round(height));
    const radius = Math.max(1, Math.min(value.glassRadius, mapWidth / 2, mapHeight / 2));
    const bezel = Math.max(0.5, Math.min(value.bezel, radius - 1, (Math.min(mapWidth, mapHeight) / 2) - 1));
    const centerRange = Math.min(1, Math.max(0, value.centerRange / 100));
    const centerScale = Math.min(1.2, Math.max(0.5, value.centerScale / 100));
    const displacementSignature = [
      mapWidth,
      mapHeight,
      radius,
      bezel,
      value.thickness,
      value.ior,
      centerRange,
      centerScale
    ].join(':');
    const specularSignature = [mapWidth, mapHeight, radius, bezel].join(':');

    if (displacementSignature !== this.lastDisplacementSignature) {
      const profile = this.calculateRefractionProfile(value.thickness, bezel, value.ior, 128);
      const edgeMaxDisplacement = Math.max(...Array.from(profile).map(Math.abs)) || 1;
      const centerScaleDisplacement = (1 / centerScale) - 1;
      const centerMaxDisplacement = Math.max(
        (mapWidth / 2) * centerRange,
        (mapHeight / 2) * centerRange
      ) * Math.abs(centerScaleDisplacement);
      const maxDisplacement = Math.max(edgeMaxDisplacement + centerMaxDisplacement, 1);
      const displacementUrl = this.generateDisplacementMap(
        mapWidth,
        mapHeight,
        radius,
        bezel,
        profile,
        maxDisplacement,
        centerRange,
        centerScaleDisplacement
      );
      if (displacementUrl) {
        displacementImage.setAttribute('href', displacementUrl);
        displacementImage.setAttribute('width', String(mapWidth));
        displacementImage.setAttribute('height', String(mapHeight));
        displacementMap.setAttribute('scale', String(this.round(maxDisplacement, 3)));
        this.lastDisplacementSignature = displacementSignature;
      }
    }

    if (specularSignature !== this.lastSpecularSignature) {
      const specularUrl = this.generateSpecularMap(mapWidth, mapHeight, radius, bezel * 2.5);
      if (specularUrl) {
        specularImage.setAttribute('href', specularUrl);
        specularImage.setAttribute('width', String(mapWidth));
        specularImage.setAttribute('height', String(mapHeight));
        this.lastSpecularSignature = specularSignature;
      }
    }

    blur.setAttribute('stdDeviation', String(this.round(value.blur, 2)));
    specularAlpha.setAttribute('slope', String(this.round(value.specular, 2)));
  }

  private calculateRefractionProfile(
    glassThickness: number,
    bezelWidth: number,
    ior: number,
    samples: number
  ): Float64Array {
    const eta = 1 / Math.max(1, ior);
    const heightAt = (x: number) => Math.pow(1 - Math.pow(1 - x, 4), 0.25);
    const profile = new Float64Array(samples);

    for (let index = 0; index < samples; index += 1) {
      const x = index / samples;
      const y = heightAt(x);
      const dx = x < 1 ? 0.0001 : -0.0001;
      const derivative = (heightAt(x + dx) - y) / dx;
      const magnitude = Math.sqrt((derivative * derivative) + 1);
      const normalX = -derivative / magnitude;
      const normalY = -1 / magnitude;
      const dot = normalY;
      const k = 1 - (eta * eta * (1 - (dot * dot)));
      if (k < 0) continue;
      const root = Math.sqrt(k);
      const refractedX = -(eta * dot + root) * normalX;
      const refractedY = eta - ((eta * dot + root) * normalY);
      if (Math.abs(refractedY) < 0.000001) continue;
      profile[index] = refractedX * (((y * bezelWidth) + glassThickness) / refractedY);
    }

    return profile;
  }

  private generateDisplacementMap(
    width: number,
    height: number,
    radius: number,
    bezelWidth: number,
    profile: Float64Array,
    maxDisplacement: number,
    centerRange: number,
    centerScaleDisplacement: number
  ): string {
    const canvas = this.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const image = context.createImageData(width, height);
    const pixels = image.data;
    for (let index = 0; index < pixels.length; index += 4) {
      pixels[index] = 128;
      pixels[index + 1] = 128;
      pixels[index + 2] = 0;
      pixels[index + 3] = 255;
    }

    const radiusSquared = radius * radius;
    const outerRadiusSquared = (radius + 1) ** 2;
    const innerRadiusSquared = Math.max(radius - bezelWidth, 0) ** 2;
    const horizontalBody = width - (radius * 2);
    const verticalBody = height - (radius * 2);
    const sampleCount = profile.length;
    const centerX = (width - 1) / 2;
    const centerY = (height - 1) / 2;
    const centerRegionHalfWidth = Math.max(0, (width / 2) * centerRange);
    const centerRegionHalfHeight = Math.max(0, (height / 2) * centerRange);
    const centerRegionRadius = Math.max(0, Math.min(
      radius * centerRange,
      centerRegionHalfWidth,
      centerRegionHalfHeight
    ));

    for (let pixelY = 0; pixelY < height; pixelY += 1) {
      for (let pixelX = 0; pixelX < width; pixelX += 1) {
        const x = pixelX < radius
          ? pixelX - radius
          : pixelX >= width - radius ? pixelX - radius - horizontalBody : 0;
        const y = pixelY < radius
          ? pixelY - radius
          : pixelY >= height - radius ? pixelY - radius - verticalBody : 0;
        const distanceSquared = (x * x) + (y * y);
        if (distanceSquared > outerRadiusSquared) continue;
        const offset = ((pixelY * width) + pixelX) * 4;

        // The zoom mask is sized from the full glass footprint. The bezel adds
        // its Snell displacement on top instead of shrinking the zoom range.
        const centerRegionX = Math.max(
          Math.abs(pixelX - centerX) - Math.max(0, centerRegionHalfWidth - centerRegionRadius),
          0
        );
        const centerRegionY = Math.max(
          Math.abs(pixelY - centerY) - Math.max(0, centerRegionHalfHeight - centerRegionRadius),
          0
        );
        const insideCenterRegion = centerRange > 0
          && ((centerRegionX * centerRegionX) + (centerRegionY * centerRegionY)) <= (centerRegionRadius * centerRegionRadius);
        const centerDisplacementX = insideCenterRegion
          ? (pixelX - centerX) * centerScaleDisplacement
          : 0;
        const centerDisplacementY = insideCenterRegion
          ? (pixelY - centerY) * centerScaleDisplacement
          : 0;
        if (distanceSquared < innerRadiusSquared) {
          pixels[offset] = Math.round(128 + ((centerDisplacementX / maxDisplacement) * 127));
          pixels[offset + 1] = Math.round(128 + ((centerDisplacementY / maxDisplacement) * 127));
          continue;
        }
        const distance = Math.sqrt(distanceSquared);
        if (distance === 0) continue;
        const fromSide = radius - distance;
        const opacity = distanceSquared < radiusSquared
          ? 1
          : 1 - ((distance - radius) / ((radius + 1) - radius));
        if (opacity <= 0) continue;
        const sampleIndex = Math.min(Math.max(0, Math.floor((fromSide / bezelWidth) * sampleCount)), sampleCount - 1);
        const displacement = profile[sampleIndex] || 0;
        const edgeDisplacementX = -(x / distance) * displacement * opacity;
        const edgeDisplacementY = -(y / distance) * displacement * opacity;
        pixels[offset] = Math.round(128 + (((centerDisplacementX + edgeDisplacementX) / maxDisplacement) * 127));
        pixels[offset + 1] = Math.round(128 + (((centerDisplacementY + edgeDisplacementY) / maxDisplacement) * 127));
      }
    }

    context.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png');
  }

  private generateSpecularMap(
    width: number,
    height: number,
    radius: number,
    bezelWidth: number
  ): string {
    const canvas = this.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const image = context.createImageData(width, height);
    const pixels = image.data;
    const radiusSquared = radius * radius;
    const outerRadiusSquared = (radius + 1) ** 2;
    const innerRadiusSquared = Math.max(radius - bezelWidth, 0) ** 2;
    const horizontalBody = width - (radius * 2);
    const verticalBody = height - (radius * 2);
    const specularVector = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)];

    for (let pixelY = 0; pixelY < height; pixelY += 1) {
      for (let pixelX = 0; pixelX < width; pixelX += 1) {
        const x = pixelX < radius
          ? pixelX - radius
          : pixelX >= width - radius ? pixelX - radius - horizontalBody : 0;
        const y = pixelY < radius
          ? pixelY - radius
          : pixelY >= height - radius ? pixelY - radius - verticalBody : 0;
        const distanceSquared = (x * x) + (y * y);
        if (distanceSquared > outerRadiusSquared || distanceSquared < innerRadiusSquared) continue;
        const distance = Math.sqrt(distanceSquared);
        if (distance === 0) continue;
        const fromSide = radius - distance;
        const opacity = distanceSquared < radiusSquared
          ? 1
          : 1 - ((distance - radius) / ((radius + 1) - radius));
        if (opacity <= 0) continue;
        const normalX = x / distance;
        const normalY = -y / distance;
        const dot = Math.abs((normalX * specularVector[0]) + (normalY * specularVector[1]));
        const edge = Math.sqrt(Math.max(0, 1 - ((1 - fromSide) ** 2)));
        const coefficient = dot * edge;
        const color = Math.floor(255 * coefficient);
        const offset = ((pixelY * width) + pixelX) * 4;
        pixels[offset] = color;
        pixels[offset + 1] = color;
        pixels[offset + 2] = color;
        pixels[offset + 3] = Math.floor(color * coefficient * opacity);
      }
    }

    context.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png');
  }

  private read(): Ios261GlassTuning {
    try {
      const raw = localStorage.getItem(this.storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') return { ...this.defaults, ...parsed };

      const legacyRaw = localStorage.getItem(this.legacyStorageKey);
      const legacy = legacyRaw ? JSON.parse(legacyRaw) : null;
      if (!legacy || typeof legacy !== 'object') return { ...this.defaults };

      const migrated = {
        ...this.defaults,
        ...legacy,
        glassOffsetY: 0,
        thickness: 3,
        bezel: 13,
        ior: 3
      };
      localStorage.setItem(this.storageKey, JSON.stringify(migrated));
      return migrated;
    } catch (_error) {
      return { ...this.defaults };
    }
  }

  private write() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.value));
    } catch (_error) { }
  }

  private round(value: number, digits = 2): number {
    const factor = Math.pow(10, digits);
    return Math.round(value * factor) / factor;
  }
}
