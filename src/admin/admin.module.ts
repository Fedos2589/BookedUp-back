import { Module } from '@nestjs/common';

import { NotificationsModule } from '../notifications/notifications.module.js';
import { AdminBoardService } from './admin-board.service.js';

@Module({ imports: [NotificationsModule], providers: [AdminBoardService] })
export class AdminModule {}
