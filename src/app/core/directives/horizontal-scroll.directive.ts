import { AfterViewInit, Directive, ElementRef, OnDestroy } from '@angular/core';

@Directive({
  selector: '[horizontalScroll]'
})
export class HorizontalScrollDirective implements AfterViewInit, OnDestroy {
  private dragging = false;
  private moved = false;
  private startX = 0;
  private startScrollLeft = 0;
  private suppressClickUntil = 0;

  private readonly onWheel = (event: WheelEvent) => {
    const element = this.element;
    if (element.scrollWidth <= element.clientWidth) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    const before = element.scrollLeft;
    element.scrollLeft += delta;
    if (element.scrollLeft !== before) event.preventDefault();
  };

  private readonly onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || this.element.scrollWidth <= this.element.clientWidth) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [draggable="true"]')) return;
    this.dragging = true;
    this.moved = false;
    this.startX = event.clientX;
    this.startScrollLeft = this.element.scrollLeft;
    window.addEventListener('mousemove', this.onMouseMove, true);
    window.addEventListener('mouseup', this.onMouseUp, true);
  };

  private readonly onMouseMove = (event: MouseEvent) => {
    if (!this.dragging) return;
    const delta = event.clientX - this.startX;
    if (!this.moved && Math.abs(delta) < 4) return;
    this.moved = true;
    this.element.classList.add('horizontal-scroll-dragging');
    this.element.style.cursor = 'grabbing';
    this.element.style.userSelect = 'none';
    this.element.scrollLeft = this.startScrollLeft - delta;
    event.preventDefault();
  };

  private readonly onMouseUp = () => {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.moved) this.suppressClickUntil = Date.now() + 250;
    this.element.classList.remove('horizontal-scroll-dragging');
    this.element.style.cursor = 'grab';
    this.element.style.userSelect = '';
    window.removeEventListener('mousemove', this.onMouseMove, true);
    window.removeEventListener('mouseup', this.onMouseUp, true);
  };

  private readonly onClickCapture = (event: MouseEvent) => {
    if (Date.now() >= this.suppressClickUntil) return;
    event.preventDefault();
    event.stopPropagation();
  };

  constructor(private host: ElementRef<HTMLElement>) { }

  private get element() {
    return this.host.nativeElement;
  }

  ngAfterViewInit() {
    this.element.style.cursor = 'grab';
    this.element.style.overscrollBehaviorInline = 'contain';
    this.element.addEventListener('wheel', this.onWheel, { passive: false });
    this.element.addEventListener('mousedown', this.onMouseDown);
    this.element.addEventListener('click', this.onClickCapture, true);
  }

  ngOnDestroy() {
    this.onMouseUp();
    this.element.removeEventListener('wheel', this.onWheel);
    this.element.removeEventListener('mousedown', this.onMouseDown);
    this.element.removeEventListener('click', this.onClickCapture, true);
    this.element.style.cursor = '';
    this.element.style.userSelect = '';
    this.element.style.overscrollBehaviorInline = '';
  }
}
