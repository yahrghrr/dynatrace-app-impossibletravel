import { geoDistance, geoInterpolate } from 'd3-geo';
import type { Position } from 'geojson';
import React, { useEffect, useRef } from 'react';
import {
  AmbientLight, Color, DirectionalLight, MeshPhongMaterial, PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Object3D,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import ThreeGlobe from 'three-globe';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countries from 'world-atlas/countries-110m.json';
import type { TravelCase } from '../model/types';
import { BAND, placeName, prefersStill, type GlobeProps } from './globe-shared';

const atlas = countries as unknown as Topology<{ countries: GeometryCollection }>;
/**
 * One country shape in the atlas has a sliver without any area. The hexagon library throws on it,
 * and every country after it would stay blank.
 */
const hasArea = ([ring]: Position[][]): boolean =>
  Math.abs(ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0)) > 1e-6;
const LAND = feature(atlas, atlas.objects.countries).features.map(({ geometry: g }) => ({
  geometry: { type: 'MultiPolygon', coordinates: (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).filter(hasArea) },
}));
/** The arcs read rgba(), and show eight-digit hex colours as white. */
const fade = (hex: string, alpha: number): string =>
  `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')},${alpha.toFixed(3)})`;
const RADIUS = 100;
const DISTANCE = 330;

interface Engine {
  globe: ThreeGlobe;
  controls: OrbitControls;
  camera: PerspectiveCamera;
  /** Camera position to travel to, or null when the person or the slow turn is in charge */
  target: Vector3 | null;
}

/** Looks at the middle of a trip from the side, so that both ends and the arc are in view. */
function viewOf(globe: ThreeGlobe, c: TravelCase): Vector3 {
  const a: [number, number] = [c.from.point.lon, c.from.point.lat];
  const b: [number, number] = [c.to.point.lon, c.to.point.lat];
  const [lon, lat] = geoInterpolate(a, b)(0.5);
  const angle = geoDistance(a, b);
  const at = (la: number, lo: number) => {
    const p = globe.getCoords(la, lo);
    return new Vector3(p.x, p.y, p.z).normalize();
  };
  const middle = at(lat, lon);
  // From straight above, an arc looks like a line. Stepping aside shows its height.
  const side = at(a[1], a[0]).cross(at(b[1], b[0])).normalize();
  if (side.y * (middle.y > 0 ? -1 : 1) < 0) side.negate();
  middle.addScaledVector(side, 0.42);
  // Trips halfway around the world need more distance for both ends to stay visible.
  const reach = DISTANCE * (angle > 2 ? 1.25 : angle < 0.4 ? 0.72 : 1);
  return middle.setLength(reach);
}

const Globe3D = ({ cases, people, selectedId, onSelect, focusOnly }: GlobeProps) => {
  const host = useRef<HTMLDivElement>(null);
  const labelA = useRef<HTMLDivElement>(null);
  const labelB = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const selected = cases.find((c) => c.id === selectedId) ?? null;
  const latest = useRef({ selected, onSelect });
  useEffect(() => {
    latest.current = { selected, onSelect };
  });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const still = prefersStill();
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.prepend(renderer.domElement);
    const scene = new Scene();
    const camera = new PerspectiveCamera(42, 1, 1, 2000);
    const globe = new ThreeGlobe({ animateIn: false })
      .globeMaterial(new MeshPhongMaterial({ color: new Color('#0d1f45'), emissive: new Color('#081530'), shininess: 12 }))
      .showAtmosphere(true).atmosphereColor('#4a96ff').atmosphereAltitude(0.2)
      .hexPolygonsData(LAND).hexPolygonResolution(3).hexPolygonMargin(0.32).hexPolygonAltitude(0.004)
      .hexPolygonColor(() => '#4f8fe0').hexPolygonsTransitionDuration(0)
      .pointsTransitionDuration(0).pointsMerge(true).arcsTransitionDuration(0);
    scene.add(globe, new AmbientLight('#cfe0ff', 2.2));
    const sun = new DirectionalLight('#ffffff', 1.6);
    camera.add(sun);
    sun.position.set(-120, 140, 60);
    scene.add(camera);
    const first = globe.getCoords(20, 88);
    camera.position.set(first.x, first.y, first.z).setLength(DISTANCE);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableDamping = true;
    controls.minDistance = 160;
    controls.maxDistance = 560;
    controls.autoRotateSpeed = -0.55;
    const e: Engine = { globe, controls, camera, target: null };
    engine.current = e;
    controls.addEventListener('start', () => {
      e.target = null;
    });

    const size = new Vector2();
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      // A narrow card would cut the sides off, so the view widens instead.
      camera.fov = w < h ? 42 * (h / w) : 42;
      camera.updateProjectionMatrix();
      globe.rendererSize(renderer.getSize(size));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    const place = (label: HTMLDivElement | null, point: { lat: number; lon: number } | undefined) => {
      if (!label) return;
      if (!point) {
        label.style.opacity = '0';
        return;
      }
      const p = globe.getCoords(point.lat, point.lon, 0.01);
      const v = new Vector3(p.x, p.y, p.z);
      // Behind the horizon when the surface faces away from the camera
      const visible = v.dot(camera.position) > RADIUS * RADIUS * 0.98;
      v.project(camera);
      const x = ((v.x + 1) / 2) * el.clientWidth;
      const y = ((1 - v.y) / 2) * el.clientHeight;
      const left = x < el.clientWidth / 2;
      label.style.opacity = visible ? '1' : '0';
      label.style.transform = `translate(${left ? x - 16 : x + 16}px, ${y}px) translate(${left ? '-100%' : '0'}, -50%)`;
    };

    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const current = latest.current.selected;
      controls.autoRotate = !current && !e.target && !still;
      if (e.target) {
        const length = camera.position.length() + (e.target.length() - camera.position.length()) * 0.07;
        camera.position.lerp(e.target, still ? 1 : 0.07).setLength(still ? e.target.length() : length);
        if (camera.position.distanceTo(e.target) < 0.5) e.target = null;
      }
      controls.update();
      globe.setPointOfView(camera);
      place(labelA.current, current?.from.point);
      place(labelB.current, current?.to.point);
      renderer.render(scene, camera);
    };
    draw();

    let down = { x: 0, y: 0 };
    const press = (ev: PointerEvent) => {
      down = { x: ev.clientX, y: ev.clientY };
    };
    const click = (ev: MouseEvent) => {
      if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) return;
      const box = renderer.domElement.getBoundingClientRect();
      const ray = new Raycaster();
      ray.setFromCamera(new Vector2(((ev.clientX - box.left) / box.width) * 2 - 1, 1 - ((ev.clientY - box.top) / box.height) * 2), camera);
      let picked: string | null = null;
      for (const hit of ray.intersectObject(globe, true)) {
        let o: (Object3D & { __globeObjType?: string; __data?: { id?: string } }) | null = hit.object;
        while (o && !o.__globeObjType) o = o.parent;
        if (o?.__globeObjType === 'arc') {
          picked = o.__data?.id ?? null;
          break;
        }
        if (o?.__globeObjType === 'globe') break;
      }
      latest.current.onSelect?.(picked);
    };
    renderer.domElement.addEventListener('pointerdown', press);
    renderer.domElement.addEventListener('click', click);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      globe._destructor();
      renderer.dispose();
      renderer.domElement.remove();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    const most = Math.max(1, ...people.map((p) => p.sessions));
    e.globe
      .pointsData(people).pointLat('lat').pointLng('lon').pointColor(() => '#aee9ff')
      .pointAltitude((d: object) => 0.012 + 0.05 * Math.sqrt((d as { sessions: number }).sessions / most))
      .pointRadius(0.42);
  }, [people]);

  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    const shown = focusOnly ? cases.filter((c) => c.id === selectedId) : cases;
    const pick = (d: object) => d as TravelCase;
    const on = (d: object) => pick(d).id === selectedId;
    const color = (d: object) => BAND[pick(d).band].color;
    const still = prefersStill();
    e.globe
      .arcsData(shown)
      .arcStartLat((d) => pick(d).from.point.lat).arcStartLng((d) => pick(d).from.point.lon)
      .arcEndLat((d) => pick(d).to.point.lat).arcEndLng((d) => pick(d).to.point.lon)
      .arcColor((d: object) => (on(d) || !selectedId ? color(d) : fade(color(d), 0.4)))
      .arcStroke((d) => (on(d) ? 1.3 : 0.55)).arcAltitudeAutoScale(0.42)
      // The dashes run from the first sighting to the second one.
      .arcDashLength((d) => (on(d) ? 0.5 : 1)).arcDashGap((d) => (on(d) ? 0.06 : 0))
      .arcDashAnimateTime((d) => (on(d) && !still ? 2200 : 0))
      .ringsData(shown.flatMap((c) => [c.from.point, c.to.point].map((p) => ({ ...p, color: BAND[c.band].color, strong: c.id === selectedId }))))
      .ringLat('lat').ringLng('lon').ringAltitude(0.006)
      .ringColor((d: object) => (t: number) => fade((d as { color: string }).color, 1 - t))
      .ringMaxRadius((d) => ((d as { strong: boolean }).strong ? 6 : 2.6)).ringPropagationSpeed(still ? 0.001 : 1.6).ringRepeatPeriod(1300);
    if (selected) e.target = viewOf(e.globe, selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `selected` follows from cases and selectedId
  }, [cases, selectedId, focusOnly]);

  return (
    <div ref={host} className="globe" role="img" aria-label={selected ? `Globe showing a trip from ${placeName(selected, 'from')} to ${placeName(selected, 'to')}` : `Globe with ${people.length} places and ${cases.length} cases`}>
      <div ref={labelA} className="globe-label">{selected && <><b>A</b> {placeName(selected, 'from')}</>}</div>
      <div ref={labelB} className="globe-label">{selected && <><b>B</b> {placeName(selected, 'to')}</>}</div>
    </div>
  );
};
export default Globe3D;
