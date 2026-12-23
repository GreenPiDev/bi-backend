import type { WarehouseLayoutModel } from './dto/warehouse-layout.dto';

interface Point {
  x: number;
  y: number;
}

export interface SlotRef {
  elementId: string;
  level: number;
  bay: number;
}

type LayoutElement = WarehouseLayoutModel['elements'][number];
export type StorageElement = Extract<LayoutElement, { code: string }>;

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegment(a: Point, b: Point, p: Point): boolean {
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

function segmentsTouch(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = Math.sign(cross(a, b, c));
  const d2 = Math.sign(cross(a, b, d));
  const d3 = Math.sign(cross(c, d, a));
  const d4 = Math.sign(cross(c, d, b));
  if (d1 !== d2 && d3 !== d4) return true;
  return (
    (d1 === 0 && onSegment(a, b, c)) ||
    (d2 === 0 && onSegment(a, b, d)) ||
    (d3 === 0 && onSegment(c, d, a)) ||
    (d4 === 0 && onSegment(c, d, b))
  );
}

/** Dis duvar cizgisi gecerli bir kapali sekil mi: alani var ve kenarlari kesismiyor. */
export function isSimplePolygon(points: Point[]): boolean {
  const n = points.length;
  if (n < 3) return false;
  const area = points.reduce((sum, p, i) => {
    const next = points[(i + 1) % n];
    return sum + p.x * next.y - next.x * p.y;
  }, 0);
  if (Math.abs(area) < 0.02) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const isNeighbour = j === i + 1 || (i === 0 && j === n - 1);
      if (isNeighbour) continue;
      if (
        segmentsTouch(
          points[i],
          points[(i + 1) % n],
          points[j],
          points[(j + 1) % n],
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function isInside(p: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function onBoundary(p: Point, polygon: Point[]): boolean {
  return polygon.some((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    return Math.abs(cross(a, b, p)) < 1e-9 && onSegment(a, b, p);
  });
}

/** Sample points of a polygon's boundary: its corners and the middle of each wall. */
function boundarySamples(polygon: Point[]): Point[] {
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    return [a, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }];
  });
}

/**
 * Iki mekan ust uste biniyor mu: duvarlari kesisiyor ya da biri digerinin icinde. Ortak
 * duvarla yan yana durmalarina izin verilir (bitisik iki bina).
 */
export function spacesOverlap(a: Point[], b: Point[]): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      const [p, q] = [a[i], a[(i + 1) % a.length]];
      const [r, s] = [b[j], b[(j + 1) % b.length]];
      const d1 = Math.sign(cross(p, q, r));
      const d2 = Math.sign(cross(p, q, s));
      const d3 = Math.sign(cross(r, s, p));
      const d4 = Math.sign(cross(r, s, q));
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    }
  }
  const strictlyInside = (p: Point, polygon: Point[]) =>
    !onBoundary(p, polygon) && isInside(p, polygon);
  const aSamples = boundarySamples(a);
  const bSamples = boundarySamples(b);
  if (aSamples.some((p) => strictlyInside(p, b))) return true;
  if (bSamples.some((p) => strictlyInside(p, a))) return true;
  // The same shape drawn twice: every sample lies on the other's walls.
  return (
    aSamples.every((p) => onBoundary(p, b)) &&
    bSamples.every((p) => onBoundary(p, a))
  );
}

export function storageElementsById(
  model: WarehouseLayoutModel,
): Map<string, StorageElement> {
  const map = new Map<string, StorageElement>();
  for (const element of model.elements) {
    if ('code' in element) map.set(element.id, element);
  }
  return map;
}

/** Konum hala krokide var mi (raf silinmis ya da kat/goz sayisi azalmis olabilir). */
export function slotExists(
  elements: Map<string, StorageElement>,
  slot: SlotRef,
): boolean {
  const element = elements.get(slot.elementId);
  return (
    element !== undefined &&
    slot.level >= 1 &&
    slot.level <= element.levels &&
    slot.bay >= 1 &&
    slot.bay <= element.bays
  );
}
