import { Injectable } from '@angular/core';

@Injectable({
    providedIn: 'root'
})
export class AudioService {

    private audioEl: HTMLAudioElement;
    private pendingSource = '';

    constructor() { }

    init(el: HTMLAudioElement) {
        this.audioEl = el;
        if (this.pendingSource) {
            const source = this.pendingSource;
            this.pendingSource = '';
            this.playSource(source);
        }
    }

    switch(state) {
        const name = state == 'on' ? 'Switch_On' : 'Switch_Off';
        this.playSource(`assets/aac/${name}.aac`);
    }

    play(audioName) {
        this.playSource(`assets/aac/Speech_${audioName}.aac`);
    }

    private playSource(source: string) {
        if (!this.audioEl) {
            this.pendingSource = source;
            return;
        }

        this.audioEl.src = source;
        const playTask = this.audioEl.play();
        if (playTask && typeof playTask.catch === 'function') {
            playTask.catch(() => undefined);
        }
    }

}
