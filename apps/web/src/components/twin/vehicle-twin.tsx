"use client";

import { Line, OrbitControls } from "@react-three/drei";
import { Canvas, type ThreeEvent, useFrame } from "@react-three/fiber";
import { type Powertrain, TWIN_PARTS, type TwinPart } from "@vehicle-monitoring/voc-core";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Group, type Mesh, type MeshStandardMaterial, Vector3 } from "three";

import { buildBody, createXrayMaterial } from "./body";
import { PART_LABELS, type PartStatus, type TwinProps } from "./parts";

const STATUS_COLOR: Record<PartStatus, string> = {
  ok: "#6fa9c8",
  warning: "#f5a524",
  critical: "#ff5c61",
};

const WHEELS: [number, number, number][] = [
  [1.42, 0.34, 0.82],
  [1.42, 0.34, -0.82],
  [-1.42, 0.34, 0.82],
  [-1.42, 0.34, -0.82],
];

const GATEWAY: [number, number, number] = [0.72, 0.74, -0.22];
const VALVE: [number, number, number] = [1.84, 0.55, -0.34];
const BRAKE_UNIT: [number, number, number] = [1.6, 0.6, 0.48];
const RADAR: [number, number, number] = [2.2, 0.47, 0];
const AIRBAG: [number, number, number] = [0.34, 0.5, 0];
/** The car faces +x with +y up, so its left side is at negative z. */
const LEFT_TYRE: [number, number, number] = [1.42, 0.34, -0.82];
const ecmPosition = (p: Powertrain): [number, number, number] =>
  p === "EV" ? [1.4, 0.5, 0.06] : [1.2, 0.78, 0.34];

/** Where each label floats, just above its part. */
const labelPosition = (part: TwinPart, powertrain: Powertrain) => {
  const [x, y, z] = {
    gateway_ecu: GATEWAY,
    engine_ecm: ecmPosition(powertrain),
    hv_battery: [0, 0.3, 0],
    cooling_valve: VALVE,
    esc_brakes: BRAKE_UNIT,
    front_left_tyre: [LEFT_TYRE[0], 0.66, LEFT_TYRE[2]],
    airbag_module: AIRBAG,
    front_radar: RADAR,
  }[part] as [number, number, number];
  return new Vector3(x, y + 0.22, z);
};

export default function VehicleTwin(props: TwinProps) {
  const { powertrain, status, selectedPart, onSelectPart, compact } = props;
  const [reducedMotion] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [touched, setTouched] = useState(false);
  const [hovered, setHovered] = useState<TwinPart | null>(null);
  const labels = useRef(new Map<TwinPart, HTMLSpanElement>());

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hovered]);

  return (
    <div className="relative size-full overflow-hidden" aria-hidden>
      <Canvas
        camera={{ position: compact ? [4.4, 2.3, 4.8] : [4.4, 2.3, 4.6], fov: compact ? 27 : 29 }}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        onPointerMissed={() => onSelectPart?.(null)}
      >
        <ambientLight intensity={1.1} />
        <directionalLight position={[4, 6, 3]} intensity={2.2} />
        <directionalLight position={[-5, 3, -4]} intensity={0.8} color="#8fc3de" />
        <Car {...props} hovered={hovered} onHover={setHovered} reducedMotion={reducedMotion} />
        <LabelTracker labels={labels} powertrain={powertrain} />
        <OrbitControls
          enablePan={false}
          enableZoom={!compact}
          minDistance={3.6}
          maxDistance={9}
          maxPolarAngle={Math.PI / 2.05}
          target={[0, 0.62, 0]}
          autoRotate={!touched && !reducedMotion}
          autoRotateSpeed={0.7}
          onStart={() => setTouched(true)}
        />
      </Canvas>
      {TWIN_PARTS.map((part) => {
        const state = status[part] ?? "ok";
        return (
          <span
            key={part}
            ref={(el) => {
              if (el) labels.current.set(part, el);
              else labels.current.delete(part);
            }}
            hidden={state === "ok" && selectedPart !== part && hovered !== part}
            className={compact ? "twin-label twin-label-compact" : "twin-label"}
            style={{ borderColor: STATUS_COLOR[state] }}
          >
            {PART_LABELS[part]}
          </span>
        );
      })}
    </div>
  );
}

/** Labels are ordinary DOM beside the canvas; this keeps them pinned to their parts. */
function LabelTracker({
  labels,
  powertrain,
}: {
  labels: React.RefObject<Map<TwinPart, HTMLSpanElement>>;
  powertrain: Powertrain;
}) {
  useFrame(({ camera, size }) => {
    for (const [part, el] of labels.current) {
      if (el.hidden) continue;
      const p = labelPosition(part, powertrain).project(camera);
      const x = ((p.x + 1) / 2) * size.width;
      const y = ((1 - p.y) / 2) * size.height;
      el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      el.style.opacity = "1";
    }
  });
  return null;
}

function Car({
  powertrain,
  status,
  selectedPart,
  onSelectPart,
  wear,
  motion,
  hovered,
  onHover,
  reducedMotion,
}: TwinProps & {
  hovered: TwinPart | null;
  onHover: (part: TwinPart | null) => void;
  reducedMotion: boolean;
}) {
  const { shell, wire } = useMemo(() => buildBody(), []);
  const xray = useMemo(() => createXrayMaterial(), []);
  useEffect(
    () => () => {
      shell.dispose();
      wire.dispose();
      xray.dispose();
    },
    [shell, wire, xray],
  );
  const ev = powertrain === "EV";
  const ecm = ecmPosition(powertrain);
  const body = useRef<Group>(null);
  const wheels = useRef<(Group | null)[]>([]);
  useFrame((_, delta) => {
    const now = reducedMotion ? null : motion?.();
    const k = 1 - Math.exp(-delta * 9);
    const ease = (from: number, to: number) => from + (to - from) * k;
    if (body.current) {
      // Several times what a real car does, or it would not be visible at this size.
      const { rotation } = body.current;
      rotation.z = ease(rotation.z, Math.max(-0.07, Math.min(0.07, (now?.longitudinalG ?? 0) * 0.14)));
      rotation.x = ease(rotation.x, Math.max(-0.07, Math.min(0.07, (now?.lateralG ?? 0) * 0.14)));
    }
    const steer = ((now?.steeringDeg ?? 0) / 15) * (Math.PI / 180);
    for (const wheel of wheels.current.slice(0, 2))
      if (wheel) wheel.rotation.y = ease(wheel.rotation.y, Math.max(-0.6, Math.min(0.6, steer)));
  });

  const part = (id: TwinPart) => ({
    id,
    status: status[id] ?? "ok",
    highlighted: selectedPart === id || hovered === id,
    onSelect: onSelectPart,
    onHover,
    reducedMotion,
  });

  return (
    <group>
      <gridHelper args={[14, 28, "#22323b", "#161f25"]} />
      {/* The shell must not swallow clicks meant for the parts inside it. */}
      <group ref={body}>
        <mesh geometry={shell} material={xray} raycast={() => null} renderOrder={2} />
        <lineSegments geometry={wire} raycast={() => null}>
          <lineBasicMaterial color="#7fb4cf" transparent opacity={0.13} depthWrite={false} />
        </lineSegments>
      </group>

      {WHEELS.map((p, i) => (
        <group
          key={i}
          position={p}
          ref={(g) => {
            wheels.current[i] = g;
          }}
        >
          <Wheel side={Math.sign(p[2])} wear={wear?.tyres} pads={wear?.brakePads} />
        </group>
      ))}
      <Line points={[[1.42, 0.34, 0.7], [1.42, 0.34, -0.7]]} color="#3f5967" lineWidth={1.5} />
      <Line points={[[-1.42, 0.34, 0.7], [-1.42, 0.34, -0.7]]} color="#3f5967" lineWidth={1.5} />

      {ev ? (
        <Part {...part("hv_battery")}>
          <mesh position={[-0.08, 0.29, 0]}>
            <boxGeometry args={[2.0, 0.13, 1.32]} />
            <PartMaterial opacity={0.5} />
          </mesh>
          {Array.from({ length: 6 }, (_, i) => (
            <mesh key={i} position={[-0.9 + i * 0.33, 0.37, 0]}>
              <boxGeometry args={[0.27, 0.05, 1.2]} />
              <PartMaterial />
            </mesh>
          ))}
        </Part>
      ) : (
        <Drivetrain />
      )}

      <Part {...part("engine_ecm")}>
        <mesh position={ecm}>
          <boxGeometry args={ev ? [0.42, 0.24, 0.5] : [0.26, 0.09, 0.2]} />
          <PartMaterial />
        </mesh>
      </Part>

      <Part {...part("cooling_valve")}>
        <mesh position={VALVE} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.075, 0.075, 0.2, 20]} />
          <PartMaterial />
        </mesh>
        <mesh position={[VALVE[0], VALVE[1] + 0.1, VALVE[2]]}>
          <sphereGeometry args={[0.065, 16, 12]} />
          <PartMaterial />
        </mesh>
      </Part>
      <Line
        points={[
          VALVE,
          [1.7, 0.42, -0.36],
          [1.0, 0.36, -0.4],
          ev ? [0.8, 0.32, -0.4] : [1.3, 0.5, -0.15],
        ]}
        color={status.cooling_valve && status.cooling_valve !== "ok" ? STATUS_COLOR[status.cooling_valve] : "#46758d"}
        lineWidth={2.5}
      />
      <mesh position={[2.02, 0.48, 0]}>
        <boxGeometry args={[0.05, 0.3, 1.0]} />
        <meshStandardMaterial color="#39525f" transparent opacity={0.55} />
      </mesh>

      <Part {...part("gateway_ecu")}>
        <mesh position={GATEWAY}>
          <boxGeometry args={[0.24, 0.08, 0.3]} />
          <PartMaterial />
        </mesh>
      </Part>

      <Part {...part("esc_brakes")}>
        <mesh position={BRAKE_UNIT}>
          <boxGeometry args={[0.18, 0.17, 0.16]} />
          <PartMaterial />
        </mesh>
        {WHEELS.map(([x, y, z], i) => (
          <mesh key={i} position={[x, y, z - Math.sign(z) * 0.07]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.19, 0.19, 0.025, 32]} />
            <PartMaterial />
          </mesh>
        ))}
      </Part>

      <Part {...part("airbag_module")}>
        <mesh position={AIRBAG}>
          <boxGeometry args={[0.2, 0.07, 0.16]} />
          <PartMaterial />
        </mesh>
      </Part>

      <Part {...part("front_left_tyre")}>
        <mesh position={LEFT_TYRE}>
          <torusGeometry args={[0.335, 0.022, 10, 48]} />
          <PartMaterial />
        </mesh>
      </Part>

      <Part {...part("front_radar")}>
        <mesh position={RADAR}>
          <boxGeometry args={[0.07, 0.13, 0.24]} />
          <PartMaterial />
        </mesh>
      </Part>
      <mesh position={[3.1, 0.47, 0]} rotation={[0, 0, Math.PI / 2]} raycast={() => null}>
        <coneGeometry args={[0.55, 1.7, 28, 1, true]} />
        <meshBasicMaterial color="#6fa9c8" transparent opacity={0.05} depthWrite={false} side={2} />
      </mesh>

      <Harness
        targets={[ecm, VALVE, BRAKE_UNIT, RADAR, [-1.9, 0.6, 0.3]]}
        alarm={status.gateway_ecu === "critical"}
        reducedMotion={reducedMotion}
      />
    </group>
  );
}

/** Engine block, gearbox and exhaust for combustion cars; context, not clickable. */
function Drivetrain() {
  return (
    <group>
      <mesh position={[1.42, 0.55, 0]}>
        <boxGeometry args={[0.55, 0.4, 0.52]} />
        <meshStandardMaterial color="#39525f" transparent opacity={0.6} />
      </mesh>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} position={[1.22 + i * 0.13, 0.79, 0]}>
          <cylinderGeometry args={[0.05, 0.05, 0.1, 14]} />
          <meshStandardMaterial color="#4d6b7a" />
        </mesh>
      ))}
      <mesh position={[0.85, 0.42, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.11, 0.18, 0.6, 18]} />
        <meshStandardMaterial color="#39525f" transparent opacity={0.6} />
      </mesh>
      <Line
        points={[[0.6, 0.28, 0.15], [-0.8, 0.26, 0.15], [-1.5, 0.3, 0.4], [-2.25, 0.32, 0.45]]}
        color="#4a6573"
        lineWidth={3}
      />
    </group>
  );
}

type PartProps = {
  id: TwinPart;
  status: PartStatus;
  highlighted: boolean;
  onSelect?: (part: TwinPart | null) => void;
  onHover: (part: TwinPart | null) => void;
  reducedMotion: boolean;
  children: React.ReactNode;
};

/** Placeholder look; `Part` recolours every child material each frame from its status. */
const PartMaterial = ({ opacity = 1 }: { opacity?: number }) => (
  <meshStandardMaterial
    color="#6fa9c8"
    roughness={0.45}
    metalness={0.2}
    transparent={opacity < 1}
    opacity={opacity}
  />
);

function Part({
  id,
  status,
  highlighted,
  onSelect,
  onHover,
  reducedMotion,
  children,
}: PartProps) {
  const group = useRef<Group>(null);

  useFrame(({ clock }) => {
    const wave = reducedMotion ? 0.7 : 0.5 + 0.5 * Math.sin(clock.elapsedTime * 4.5);
    const glow = status === "ok" ? (highlighted ? 0.75 : 0.22) : 0.65 + wave * 1.1;
    group.current?.traverse((o) => {
      const material = (o as Mesh).material as MeshStandardMaterial | undefined;
      if (!material?.emissive) return;
      material.color.set(STATUS_COLOR[status]);
      material.emissive.set(STATUS_COLOR[status]);
      material.emissiveIntensity = glow;
    });
  });

  const interactive = onSelect
    ? {
        onClick: (e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          onSelect(id);
        },
        onPointerOver: (e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onHover(id);
        },
        onPointerOut: () => onHover(null),
      }
    : {};

  return (
    <group ref={group} name={id} {...interactive}>
      {children}
    </group>
  );
}

const wearColor = (wear: number) =>
  wear >= 0.8 ? "#ff5c61" : wear >= 0.55 ? "#f5a524" : "#4cc2aa";

function Wheel({
  side,
  wear,
  pads,
}: {
  side: number;
  wear?: number;
  pads?: number;
}) {
  return (
    <group>
      <mesh raycast={() => null}>
        <torusGeometry args={[0.28, 0.065, 12, 40]} />
        <meshStandardMaterial color="#2c3d47" transparent opacity={0.85} />
      </mesh>
      {wear !== undefined && (
        <WearRing z={side * 0.12} radius={0.38} value={1 - wear} color={wearColor(wear)} />
      )}
      {pads !== undefined && (
        <WearRing z={side * 0.12} radius={0.21} value={1 - pads} color={wearColor(pads)} />
      )}
    </group>
  );
}

/** Arc showing life remaining, starting at twelve o'clock. */
function WearRing({
  z,
  radius,
  value,
  color,
}: {
  z: number;
  radius: number;
  value: number;
  color: string;
}) {
  const sweep = Math.max(0.02, Math.min(1, value)) * Math.PI * 2;
  return (
    <group position={[0, 0, z]} rotation={[0, 0, Math.PI / 2]}>
      <mesh raycast={() => null}>
        <torusGeometry args={[radius, 0.006, 6, 48]} />
        <meshBasicMaterial color="#3a4f5b" />
      </mesh>
      <mesh raycast={() => null} rotation={[0, 0, -sweep]}>
        <torusGeometry args={[radius, 0.016, 8, 64, sweep]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  );
}

/** CAN harness from the gateway, with frames travelling along it. */
function Harness({
  targets,
  alarm,
  reducedMotion,
}: {
  targets: [number, number, number][];
  alarm: boolean;
  reducedMotion: boolean;
}) {
  const pulses = useRef<(Mesh | null)[]>([]);
  const routes = targets.map((t) => {
    const from = new Vector3(...GATEWAY);
    const to = new Vector3(...t);
    return [from, new Vector3(from.x + (to.x - from.x) * 0.45, 0.62, to.z * 0.6), to];
  });
  useFrame(({ clock }) => {
    if (reducedMotion) return;
    pulses.current.forEach((mesh, i) => {
      const route = routes[i % routes.length];
      if (!mesh || !route) return;
      const t = (clock.elapsedTime * (alarm ? 1.9 : 0.55) + i * 0.37) % 1;
      const [a, b, c] = route as [Vector3, Vector3, Vector3];
      if (t < 0.5) mesh.position.lerpVectors(a, b, t * 2);
      else mesh.position.lerpVectors(b, c, t * 2 - 1);
    });
  });
  const color = alarm ? "#ff5c61" : "#4cc2aa";
  return (
    <group>
      {routes.map((points, i) => (
        <Line key={i} points={points} color={alarm ? "#8a3a3f" : "#2d5a5a"} lineWidth={1.2} />
      ))}
      {Array.from({ length: 10 }, (_, i) => (
        <mesh
          key={i}
          ref={(m) => {
            pulses.current[i] = m;
          }}
          position={GATEWAY}
          raycast={() => null}
        >
          <sphereGeometry args={[0.017, 8, 8]} />
          <meshBasicMaterial color={color} />
        </mesh>
      ))}
    </group>
  );
}
