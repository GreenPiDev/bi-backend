import { z } from 'zod';
import { isSimplePolygon } from '../warehouse-layout.util';

/** Tum olculer metre. x saga, y asagi (kroki kagidi); rotation saat yonunde derece. */
const coordinate = z.number().min(-1000).max(1000);
const PointSchema = z.object({ x: coordinate, y: coordinate });

const elementBase = {
  id: z.string().uuid(),
  x: coordinate,
  y: coordinate,
  width: z.number().min(0.05).max(200),
  depth: z.number().min(0.05).max(200),
  height: z.number().min(0).max(50),
  rotation: z.number().min(0).lt(360),
};

/** Urun konabilen elemanlar: raf, dolap ve zemin alani (orn. palet alani). */
const StorageElementSchema = z.object({
  ...elementBase,
  type: z.enum(['SHELF', 'CABINET', 'AREA']),
  code: z
    .string()
    .trim()
    .min(1, 'Her rafın, dolabın ve alanın bir kodu olmalıdır.')
    .max(20),
  levels: z.number().int().min(1).max(20),
  bays: z.number().int().min(1).max(30),
});

const StructureElementSchema = z.object({
  ...elementBase,
  type: z.enum(['WALL', 'COLUMN', 'DOOR']),
});

const ElementSchema = z.discriminatedUnion('type', [
  StorageElementSchema,
  StructureElementSchema,
]);

export const WarehouseLayoutModelSchema = z
  .object({
    wallHeight: z.number().min(1).max(50),
    outline: z.array(PointSchema).min(3).max(60),
    elements: z.array(ElementSchema).max(500),
  })
  .superRefine((model, ctx) => {
    if (!isSimplePolygon(model.outline)) {
      ctx.addIssue({
        code: 'custom',
        path: ['outline'],
        message: 'Depo duvarları birbirini kesmemelidir.',
      });
    }
    const ids = new Set<string>();
    const codes = new Set<string>();
    for (const element of model.elements) {
      if (ids.has(element.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['elements'],
          message: 'Aynı kroki ögesi iki kez gönderildi.',
        });
      }
      ids.add(element.id);
      if (!('code' in element)) continue;
      const code = element.code.toLocaleUpperCase('tr');
      if (codes.has(code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['elements'],
          message: `"${element.code}" kodu birden fazla yerde kullanılmış.`,
        });
      }
      codes.add(code);
      if (element.type === 'AREA' && element.levels !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['elements'],
          message: 'Zemin alanının tek katı olabilir.',
        });
      }
    }
  });
export type WarehouseLayoutModel = z.infer<typeof WarehouseLayoutModelSchema>;

export const SaveWarehouseLayoutSchema = z.object({
  /** Duzenlemeye baslanan surum; kroki henuz yoksa 0. */
  baseVersion: z.number().int().min(0),
  model: WarehouseLayoutModelSchema,
  /** true: silinen/kuculen raflardaki urun konumlari da silinir. */
  force: z.boolean().default(false),
});
export type SaveWarehouseLayoutDto = z.infer<typeof SaveWarehouseLayoutSchema>;

export const CreateProductLocationSchema = z.object({
  productId: z.string().uuid(),
  elementId: z.string().uuid(),
  level: z.number().int().min(1),
  bay: z.number().int().min(1),
});
export type CreateProductLocationDto = z.infer<
  typeof CreateProductLocationSchema
>;

export const LocationSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
});
export type LocationSearchQueryDto = z.infer<typeof LocationSearchQuerySchema>;
