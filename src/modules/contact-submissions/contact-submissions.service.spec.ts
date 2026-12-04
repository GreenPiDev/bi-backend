import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../core/prisma/prisma.service';
import { ContactSubmissionsService } from './contact-submissions.service';
import { CreateContactSubmissionSchema } from './dto/create-contact-submission.dto';

function createService() {
  const prisma = {
    contactSubmission: {
      create: vi.fn().mockResolvedValue({ id: 'sub-1' }),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue({ id: 'sub-1' }),
      update: vi.fn().mockResolvedValue({ id: 'sub-1' }),
    },
  };
  return {
    service: new ContactSubmissionsService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('CreateContactSubmissionSchema', () => {
  it('bos ve "—" alanlari null olarak normalize eder', () => {
    const parsed = CreateContactSubmissionSchema.parse({
      source: 'LANDING_DEMO_REQUEST',
      name: ' İbrahim ',
      company: '',
      email: 'a@b.com',
      phone: '—',
    });
    expect(parsed).toEqual({
      source: 'LANDING_DEMO_REQUEST',
      name: 'İbrahim',
      company: null,
      email: 'a@b.com',
      phone: null,
      message: null,
    });
  });

  it('gecersiz kaynak ve e-postayi reddeder', () => {
    expect(
      CreateContactSubmissionSchema.safeParse({
        source: 'X',
        name: 'a',
        email: 'a@b.com',
      }).success,
    ).toBe(false);
    expect(
      CreateContactSubmissionSchema.safeParse({
        source: 'LANDING_DEMO_REQUEST',
        name: 'a',
        email: 'gecersiz',
      }).success,
    ).toBe(false);
  });
});

describe('ContactSubmissionsService', () => {
  it('talebi IP ile birlikte kaydeder', async () => {
    const { service, prisma } = createService();
    const dto = CreateContactSubmissionSchema.parse({
      source: 'DEMO_EXTENSION_REQUEST',
      name: 'Ziyaretci',
      email: 'z@ornek.com',
      phone: '0555',
    });
    await expect(service.create(dto, '1.2.3.4')).resolves.toEqual({
      id: 'sub-1',
    });
    expect(prisma.contactSubmission.create).toHaveBeenCalledWith({
      data: { ...dto, ip: '1.2.3.4' },
      select: { id: true },
    });
  });

  it('listeyi en yeni once doner', async () => {
    const { service, prisma } = createService();
    await service.list();
    expect(prisma.contactSubmission.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
    );
  });

  it('islendi isaretlerken handledAt doldurur, geri alinca temizler', async () => {
    const { service, prisma } = createService();
    await service.setHandled('sub-1', true);
    expect(prisma.contactSubmission.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { handledAt: expect.any(Date) } }),
    );
    await service.setHandled('sub-1', false);
    expect(prisma.contactSubmission.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { handledAt: null } }),
    );
  });

  it('olmayan talep icin 404 firlatir', async () => {
    const { service, prisma } = createService();
    prisma.contactSubmission.findUnique.mockResolvedValueOnce(null);
    await expect(service.setHandled('yok', true)).rejects.toMatchObject({
      status: 404,
    });
    expect(prisma.contactSubmission.update).not.toHaveBeenCalled();
  });
});
