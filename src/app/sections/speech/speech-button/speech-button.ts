import { Component } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { SpeechPage } from 'src/app/sections/speech/speech';

@Component({
  selector: 'speech-button',
  templateUrl: 'speech-button.html',
  styleUrls: ['speech-button.scss'],
})
export class SpeechButtonComponent {

  private opening: object = null;

  constructor(
    private modalCtrl: ModalController
  ) { }

  async speech() {
    if (this.opening) return;
    const opening = {};
    this.opening = opening;
    const release = () => {
      if (this.opening === opening) this.opening = null;
    };
    try {
      const modal = await this.modalCtrl.create({
        component: SpeechPage,
        backdropDismiss: false,
        cssClass: 'speech-fullscreen-modal',
      });
      void modal.onDidDismiss().then(release, release);
      await modal.present();
    } catch (error) {
      release();
      throw error;
    }
  }

}
