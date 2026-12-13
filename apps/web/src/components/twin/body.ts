import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  FrontSide,
  ShaderMaterial,
  Vector3,
} from "three";

/** Body stations along the car: [x, half width, floor, beltline, roof], in metres. */
const STATIONS: [number, number, number, number, number][] = [
  [-2.34, 0.62, 0.46, 0.84, 0.88],
  [-2.18, 0.79, 0.34, 0.95, 1.0],
  [-1.8, 0.88, 0.26, 0.99, 1.08],
  [-1.3, 0.91, 0.22, 0.98, 1.27],
  [-0.7, 0.92, 0.2, 0.96, 1.42],
  [-0.1, 0.92, 0.2, 0.95, 1.46],
  [0.45, 0.92, 0.2, 0.94, 1.38],
  [0.9, 0.92, 0.2, 0.92, 1.16],
  [1.25, 0.91, 0.21, 0.9, 0.97],
  [1.75, 0.88, 0.23, 0.83, 0.88],
  [2.1, 0.79, 0.27, 0.72, 0.76],
  [2.32, 0.6, 0.36, 0.6, 0.63],
];

const LENGTH_STEPS = 44;
const RING_STEPS = 32;

/** Half of one cross-section, floor centre to roof centre. */
function halfRing([, w, floor, belt, roof]: (typeof STATIONS)[number]) {
  const glass = Math.min(1, (roof - belt) / 0.3);
  const roofWidth = w * (0.72 - 0.1 * glass);
  return [
    [0, floor],
    [w * 0.74, floor],
    [w * 0.96, floor + 0.1],
    [w, (floor + belt) / 2],
    [w * 0.96, belt],
    [roofWidth + (w * 0.9 - roofWidth) * 0.45, (belt + roof) / 2],
    [roofWidth, roof - 0.03 * glass],
    [0, roof],
  ] as const;
}

function ring(t: number): Vector3[] {
  const u = t * (STATIONS.length - 1);
  const i = Math.min(STATIONS.length - 2, Math.floor(u));
  const k = u - i;
  const at = (j: number) => STATIONS[Math.max(0, Math.min(STATIONS.length - 1, j))]!;
  // Catmull-Rom between stations keeps the silhouette smooth nose to tail.
  const station = [0, 1, 2, 3, 4].map((c) => {
    const [p0, p1, p2, p3] = [at(i - 1)[c]!, at(i)[c]!, at(i + 1)[c]!, at(i + 2)[c]!];
    return (
      0.5 *
      (2 * p1 +
        (p2 - p0) * k +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * k * k +
        (3 * p1 - p0 - 3 * p2 + p3) * k * k * k)
    );
  }) as (typeof STATIONS)[number];
  const half = halfRing(station);
  const points = [
    ...half.map(([z, y]) => new Vector3(station[0], y, z)),
    ...half.slice(1, -1).reverse().map(([z, y]) => new Vector3(station[0], y, -z)),
  ];
  return new CatmullRomCurve3(points, true, "centripetal").getPoints(RING_STEPS);
}

export function buildBody() {
  const rings = Array.from({ length: LENGTH_STEPS + 1 }, (_, i) => ring(i / LENGTH_STEPS));
  const n = RING_STEPS + 1;

  const positions = new Float32Array(rings.flat().flatMap((p) => [p.x, p.y, p.z]));
  const index: number[] = [];
  for (let i = 0; i < LENGTH_STEPS; i++)
    for (let j = 0; j < RING_STEPS; j++) {
      const a = i * n + j;
      const b = a + n;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  const shell = new BufferGeometry();
  shell.setAttribute("position", new BufferAttribute(positions, 3));
  shell.setIndex(index);
  shell.computeVertexNormals();

  const lines: number[] = [];
  const segment = (a: Vector3, b: Vector3) => lines.push(a.x, a.y, a.z, b.x, b.y, b.z);
  for (let i = 0; i <= LENGTH_STEPS; i += 2)
    for (let j = 0; j < RING_STEPS; j++) segment(rings[i]![j]!, rings[i]![j + 1]!);
  for (let j = 0; j < RING_STEPS; j += 2)
    for (let i = 0; i < LENGTH_STEPS; i++) segment(rings[i]![j]!, rings[i + 1]![j]!);
  const wire = new BufferGeometry();
  wire.setAttribute("position", new BufferAttribute(new Float32Array(lines), 3));
  return { shell, wire };
}

/** X-ray shell: transparent face-on, bright where the surface turns away from the viewer. */
export const createXrayMaterial = () =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: FrontSide,
    uniforms: { color: { value: new Color("#8fc3de") } },
    vertexShader: /* glsl */ `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vView = normalize(-p.xyz);
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.4);
        gl_FragColor = vec4(color, 0.035 + rim * 0.5);
      }
    `,
  });
