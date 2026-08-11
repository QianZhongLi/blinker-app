import { Component } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { SpeechPage } from 'src/app/sections/speech/speech';

@Component({
  selector: 'speech-button',
  templateUrl: 'speech-button.html',
  styleUrls: ['speech-button.scss'],
})
export class SpeechButtonComponent {

  constructor(
    private modalCtrl: ModalController
  ) { }

  async speech() {
    const modal = await this.modalCtrl.create({
      component: SpeechPage,
      backdropDismiss: false,
    });
    modal.present();
  }

}
