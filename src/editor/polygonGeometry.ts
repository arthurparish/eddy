import type { PolygonPoint } from './document';

/** Invert the projected local 100 × 100 square, including CSS perspective. */
export const pointInProjectedQuad = ([p0,p1,p2,p3]: PolygonPoint[], point: PolygonPoint): PolygonPoint | null => {
  const dx1=p1.x-p2.x, dx2=p3.x-p2.x, dx3=p0.x-p1.x+p2.x-p3.x;
  const dy1=p1.y-p2.y, dy2=p3.y-p2.y, dy3=p0.y-p1.y+p2.y-p3.y;
  const denominator=dx1*dy2-dx2*dy1;
  if (Math.abs(denominator)<1e-10) return null;
  const g=(dx3*dy2-dx2*dy3)/denominator, h=(dx1*dy3-dx3*dy1)/denominator;
  const a=p1.x-p0.x+g*p1.x, b=p3.x-p0.x+h*p3.x;
  const d=p1.y-p0.y+g*p1.y, e=p3.y-p0.y+h*p3.y;
  const aa=a-point.x*g, bb=b-point.x*h, dd=d-point.y*g, ee=e-point.y*h;
  const determinant=aa*ee-bb*dd;
  if (Math.abs(determinant)<1e-10) return null;
  const x=point.x-p0.x, y=point.y-p0.y;
  const local={x:100*(x*ee-bb*y)/determinant,y:100*(aa*y-x*dd)/determinant};
  return Number.isFinite(local.x) && Number.isFinite(local.y) ? local : null;
};

/** Validate new manual edits; existing source-authored silhouettes keep their rendering semantics. */
export const polygonPointsError = (points: PolygonPoint[]): string | null => {
  if (points.length < 3) return 'A polygon needs at least three points.';
  if (points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return 'Point coordinates must be finite numbers.';
  const cross = (a: PolygonPoint, b: PolygonPoint, c: PolygonPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const onSegment = (a: PolygonPoint, b: PolygonPoint, p: PolygonPoint) => cross(a,b,p) === 0
    && p.x >= Math.min(a.x,b.x) && p.x <= Math.max(a.x,b.x) && p.y >= Math.min(a.y,b.y) && p.y <= Math.max(a.y,b.y);
  let area = 0;
  // ponytail: quadratic intersection check during manual edits; use a sweep if large polygons need interactive editing.
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i+1)%points.length], previous = points[(i+points.length-1)%points.length];
    area += a.x*b.y - b.x*a.y;
    if (onSegment(previous,a,b) || onSegment(a,b,previous)) return 'Polygon edges must not fold back or overlap.';
    for (let j = i+1; j < points.length; j++) {
      const c = points[j], d = points[(j+1)%points.length];
      if (a.x === c.x && a.y === c.y) return 'Polygon points must be distinct.';
      if (j === i+1 || (i === 0 && j === points.length-1)) continue;
      if ((Math.sign(cross(a,b,c)) !== Math.sign(cross(a,b,d)) && Math.sign(cross(c,d,a)) !== Math.sign(cross(c,d,b)))
        || onSegment(a,b,c) || onSegment(a,b,d) || onSegment(c,d,a) || onSegment(c,d,b)) return 'Polygon edges must not intersect. Move the point to keep a simple silhouette.';
    }
  }
  return Number.isFinite(area) && Math.abs(area) > 1e-8 ? null : 'Polygon points must enclose a finite, nonzero area.';
};
