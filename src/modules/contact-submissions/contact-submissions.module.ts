import { Module } from '@nestjs/common';
import {
  ContactSubmissionsController,
  PlatformContactSubmissionsController,
} from './contact-submissions.controller';
import { ContactSubmissionsService } from './contact-submissions.service';

@Module({
  controllers: [
    ContactSubmissionsController,
    PlatformContactSubmissionsController,
  ],
  providers: [ContactSubmissionsService],
})
export class ContactSubmissionsModule {}
