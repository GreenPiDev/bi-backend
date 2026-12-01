import * as ExcelJS from 'exceljs';

/** Onizlemede gosterilecek gorsel: sayfanin sol ust kosesine gore px kutu + data URL. */
export interface PreviewImage {
  x: number;
  y: number;
  width: number;
  height: number;
  src: string;
}

const EMU_PER_PX = 9525;
/** Logo gibi kucuk gorseller icin; daha buyukleri onizlemeye gomulmez (yer tutucu kalir). */
const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

interface AnchorLike {
  nativeCol: number;
  nativeColOff: number;
  nativeRow: number;
  nativeRowOff: number;
}

/** Hucre konumu (0-based kolon/satir + EMU ofset) -> px. */
function anchorToPx(
  anchor: AnchorLike,
  colWidths: number[],
  rowHeights: number[],
) {
  const sum = (sizes: number[], count: number) =>
    sizes.slice(0, count).reduce((total, size) => total + size, 0);
  return {
    x: sum(colWidths, anchor.nativeCol) + anchor.nativeColOff / EMU_PER_PX,
    y: sum(rowHeights, anchor.nativeRow) + anchor.nativeRowOff / EMU_PER_PX,
  };
}

/**
 * Sayfadaki gorselleri (genelde logo) onizleme icin cikarir. Sadece esleme ekraninda
 * gosterim icindir - indirilen Excel'deki gorsel zaten orijinal dosyadan gelir.
 */
export function extractPreviewImages(
  workbook: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  colWidths: number[],
  rowHeights: number[],
): PreviewImage[] {
  const images: PreviewImage[] = [];
  let totalBytes = 0;
  for (const image of ws.getImages()) {
    const media = workbook.getImage(Number(image.imageId)) as {
      buffer?: Buffer;
      extension?: string;
    };
    const mime = MIME[media?.extension ?? ''];
    const size = media?.buffer?.length ?? 0;
    if (
      !mime ||
      !media.buffer ||
      size > MAX_IMAGE_BYTES ||
      totalBytes + size > MAX_TOTAL_BYTES
    ) {
      continue;
    }
    const { tl, br, ext } = image.range as unknown as {
      tl: AnchorLike;
      br?: AnchorLike;
      ext?: { width: number; height: number };
    };
    const start = anchorToPx(tl, colWidths, rowHeights);
    const end = br
      ? anchorToPx(br, colWidths, rowHeights)
      : { x: start.x + (ext?.width ?? 0), y: start.y + (ext?.height ?? 0) };
    if (end.x <= start.x || end.y <= start.y) continue;
    totalBytes += size;
    images.push({
      x: Math.round(start.x),
      y: Math.round(start.y),
      width: Math.round(end.x - start.x),
      height: Math.round(end.y - start.y),
      src: `data:${mime};base64,${Buffer.from(media.buffer).toString('base64')}`,
    });
  }
  return images;
}
