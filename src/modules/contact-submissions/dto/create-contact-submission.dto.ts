import { z } from 'zod';

/** Optional free-text fields: '' and '—' (the web3forms placeholder) are stored as null. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value && value !== '—' ? value : null));

export const CreateContactSubmissionSchema = z.object({
  source: z.enum(['LANDING_DEMO_REQUEST', 'DEMO_EXTENSION_REQUEST']),
  name: z.string().trim().min(1).max(120),
  company: optionalText(160),
  email: z.string().trim().email().max(255),
  phone: optionalText(50),
  message: optionalText(2000),
});

export type CreateContactSubmissionDto = z.infer<
  typeof CreateContactSubmissionSchema
>;
