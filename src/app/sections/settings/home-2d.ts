import { Component } from '@angular/core';
import { ViewService } from 'src/app/core/services/view.service';

@Component({
  selector: 'home-2d',
  templateUrl: './home-2d.html',
  styleUrls: ['./home-2d.scss']
})
export class Home2dPage {
  constructor(public viewService: ViewService) { }

  async ngOnInit() {
    await this.viewService.restoreHome2dBackground();
  }

  get backgroundStyle() {
    const background = this.viewService.getHome2dBackground();
    if (!background.img) return { 'background-image': 'none' };
    return {
      'background-image': `url("${background.img}")`,
      'background-size': background.isFull ? 'cover' : '100% auto',
      'background-position': background.isFull ? 'center' : 'center top',
      'background-repeat': 'no-repeat'
    };
  }
}
