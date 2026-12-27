import { geoGraticule10, geoInterpolate, geoOrthographic, geoPath, geoRotation } from 'd3-geo';
import React, { useEffect, useRef } from 'react';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import land from 'world-atlas/land-110m.json';
import { BAND, placeName, prefersStill, type GlobeProps } from './globe-shared';

const atlas = land as unknown as Topology<{ land: GeometryCollection }>;
const LAND = feature(atlas, atlas.objects.land);

/** For browsers without WebGL. Same content, drawn flat. Arcs are chosen from the tables. */
const Globe2D = ({ cases, people, selectedId, focusOnly }: GlobeProps) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const selected = cases.find((c) => c.id === selectedId);
  useEffect(() => {
    const canvas = ref.current;
    const x = canvas?.getContext('2d');
    if (!canvas || !x) return;
    const shown = focusOnly ? cases.filter((c) => c.id === selectedId) : cases;
    let spin = -78;
    let frame = 0;
    const draw = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const dpr = window.devicePixelRatio;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) [canvas.width, canvas.height] = [w * dpr, h * dpr];
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, w, h);
      const R = Math.min(w, h) * 0.38;
      const middle = selected && geoInterpolate([selected.from.point.lon, selected.from.point.lat], [selected.to.point.lon, selected.to.point.lat])(0.5);
      const rotate: [number, number] = middle ? [-middle[0], -middle[1] + 12] : [spin, -12];
      const projection = geoOrthographic().translate([w / 2, h / 2]).scale(R).rotate(rotate).clipAngle(90);
      const path = geoPath(projection, x);
      const turn = geoRotation(rotate);
      const at = (lon: number, lat: number, k = 1) => {
        const [l, f] = turn([lon, lat]).map((d) => (d * Math.PI) / 180);
        const X = Math.cos(f) * Math.sin(l);
        const Y = Math.sin(f);
        return { x: w / 2 + R * k * X, y: h / 2 - R * k * Y, visible: Math.cos(f) * Math.cos(l) > 0 || Math.hypot(X, Y) * k > 1 };
      };
      x.fillStyle = '#0f2348';
      x.beginPath();
      x.arc(w / 2, h / 2, R, 0, 7);
      x.fill();
      x.strokeStyle = 'rgba(140,180,255,.12)';
      x.beginPath();
      path(geoGraticule10());
      x.stroke();
      x.fillStyle = '#2b5a9b';
      x.beginPath();
      path(LAND);
      x.fill();
      x.fillStyle = '#aee9ff';
      for (const p of people) {
        const s = at(p.lon, p.lat);
        if (!s.visible) continue;
        x.beginPath();
        x.arc(s.x, s.y, 2, 0, 7);
        x.fill();
      }
      for (const c of shown) {
        const on = c.id === selectedId;
        const line = geoInterpolate([c.from.point.lon, c.from.point.lat], [c.to.point.lon, c.to.point.lat]);
        const lift = 0.06 + 0.32 * Math.min(1, c.distanceKm / 16000);
        x.strokeStyle = BAND[c.band].color;
        x.lineWidth = on ? 3.5 : 1.6;
        x.globalAlpha = on || !selectedId ? 1 : 0.45;
        x.beginPath();
        let pen = false;
        for (let i = 0; i <= 100; i++) {
          const [lon, lat] = line(i / 100);
          const s = at(lon, lat, 1 + lift * Math.sin((Math.PI * i) / 100));
          if (s.visible) {
            if (pen) x.lineTo(s.x, s.y);
            else x.moveTo(s.x, s.y);
          }
          pen = s.visible;
        }
        x.stroke();
        x.globalAlpha = 1;
        if (!on) continue;
        x.font = '600 13px sans-serif';
        for (const end of ['from', 'to'] as const) {
          const s = at(c[end].point.lon, c[end].point.lat);
          if (!s.visible) continue;
          x.fillStyle = '#fff';
          x.beginPath();
          x.arc(s.x, s.y, 5, 0, 7);
          x.fill();
          x.textAlign = s.x > w / 2 ? 'left' : 'right';
          x.fillText(`${end === 'from' ? 'A' : 'B'}  ${placeName(c, end)}`, s.x + (s.x > w / 2 ? 12 : -12), s.y + 4);
        }
      }
      if (!selected && !prefersStill()) {
        spin += 0.12;
        frame = requestAnimationFrame(draw);
      }
    };
    draw();
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      draw();
    });
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [cases, people, selected, selectedId, focusOnly]);
  return <canvas ref={ref} className="globe" role="img" aria-label="Globe with user locations and suspicious trips" />;
};
export default Globe2D;
