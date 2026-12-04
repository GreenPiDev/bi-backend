import { z } from 'zod';

export const SetContactSubmissionHandledSchema = z.object({
  handled: z.boolean(),
});

export type SetContactSubmissionHandledDto = z.infer<
  typeof SetContactSubmissionHandledSchema
>;
