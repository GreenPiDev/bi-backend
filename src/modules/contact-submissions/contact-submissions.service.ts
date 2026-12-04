import { HttpStatus, Injectable } from '@nestjs/common';
import type { ContactSubmissionSource } from '@prisma/client';
import { AppException } from '../../core/errors/app.exception';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { CreateContactSubmissionDto } from './dto/create-contact-submission.dto';

export interface ContactSubmissionSummary {
  id: string;
  source: ContactSubmissionSource;
  name: string;
  company: string | null;
  email: string;
  phone: string | null;
  message: string | null;
  handledAt: Date | null;
  createdAt: Date;
}

const SUMMARY_SELECT = {
  id: true,
  source: true,
  name: true,
  company: true,
  email: true,
  phone: true,
  message: true,
  handledAt: true,
  createdAt: true,
} as const;

/** Platform-level (no tenantId): uses the raw PrismaService, like the demo-accounts module. */
@Injectable()
export class ContactSubmissionsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    dto: CreateContactSubmissionDto,
    ip: string | null,
  ): Promise<{ id: string }> {
    return this.prisma.contactSubmission.create({
      data: { ...dto, ip },
      select: { id: true },
    });
  }

  list(): Promise<ContactSubmissionSummary[]> {
    return this.prisma.contactSubmission.findMany({
      orderBy: { createdAt: 'desc' },
      select: SUMMARY_SELECT,
    });
  }

  /** handled=true stamps the current time, false clears it (back to "waiting"). */
  async setHandled(
    id: string,
    handled: boolean,
  ): Promise<ContactSubmissionSummary> {
    const existing = await this.prisma.contactSubmission.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new AppException(
        'CONTACT_SUBMISSION_NOT_FOUND',
        'İletişim talebi bulunamadı.',
        HttpStatus.NOT_FOUND,
      );
    }
    return this.prisma.contactSubmission.update({
      where: { id },
      data: { handledAt: handled ? new Date() : null },
      select: SUMMARY_SELECT,
    });
  }
}
