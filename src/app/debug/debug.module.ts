import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DebugComponent } from './debug.component';
import { PipesModule } from '../core/pipes/pipes.module';
import { TrafficStatisticsComponent } from './traffic-statistics.component';

@NgModule({
  declarations: [
    DebugComponent,
    TrafficStatisticsComponent
  ],
  imports: [
    PipesModule,
    CommonModule,
    FormsModule,
  ],
  exports: [
    DebugComponent,
    TrafficStatisticsComponent
  ]
})
export class DebugModule { }
