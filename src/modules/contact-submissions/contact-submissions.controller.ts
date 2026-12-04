import {
  Body,
  Controller,
  Get,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Public } from '../../core/decorators/public.decorator';
import { PlatformAdminGuard } from '../../core/guards/platform-admin.guard';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe';
import {
  CreateContactSubmissionSchema,
  type CreateContactSubmissionDto,
} from './dto/create-contact-submission.dto';
import {
  SetContactSubmissionHandledSchema,
  type SetContactSubmissionHandledDto,
} from './dto/set-contact-submission-handled.dto';
import {
  ContactSubmissionsService,
  type ContactSubmissionSummary,
} from './contact-submissions.service';

/** Unauthenticated contact forms (landing page, expired demo) - strict IP rate limit. */
@Controller('contact-submissions')
export class ContactSubmissionsController {
  constructor(private readonly submissions: ContactSubmissionsService) {}

  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60 * 60_000 } })
  @Post()
  create(
    @Body(new ZodValidationPipe(CreateContactSubmissionSchema))
    dto: CreateContactSubmissionDto,
    @Ip() ip: string | undefined,
  ): Promise<{ id: string }> {
    return this.submissions.create(dto, ip ?? null);
  }
}

@UseGuards(PlatformAdminGuard)
@Controller('platform-admin/contact-submissions')
export class PlatformContactSubmissionsController {
  constructor(private readonly submissions: ContactSubmissionsService) {}

  @Get()
  list(): Promise<ContactSubmissionSummary[]> {
    return this.submissions.list();
  }

  @Patch(':id/handled')
  setHandled(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(SetContactSubmissionHandledSchema))
    dto: SetContactSubmissionHandledDto,
  ): Promise<ContactSubmissionSummary> {
    return this.submissions.setHandled(id, dto.handled);
  }
}
