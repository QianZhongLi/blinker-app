import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { PasteConfigComponent } from './paste-config.component';

@NgModule({
  imports: [CommonModule, FormsModule, IonicModule],
  declarations: [PasteConfigComponent],
  exports: [PasteConfigComponent]
})
export class PasteConfigModule { }
