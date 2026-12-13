import {
  CAN_ID,
  CAN_MESSAGES,
  type CanFrame,
  formatCanId,
  frameChecksum,
  getCanMessage,
  isFrameAuthentic,
} from "./can";

export type AttackKind = "flood" | "fuzz" | "replay";
export const ATTACKS: Record<AttackKind, { label: string; summary: string; framesPerSec: number }> = {
  flood: {
    label: "Spoofed flood",
    summary: "Forged 0x0C0 engine frames saturate the bus",
    framesPerSec: 2750,
  },
  fuzz: {
    label: "Fuzzing",
    summary: "Random frames on unassigned IDs probe for a reaction",
    framesPerSec: 60,
  },
  replay: {
    label: "Replay",
    summary: "A recorded 0x0C8 torque frame is sent again with a valid checksum",
    framesPerSec: 100,
  },
};

export type IdsRule = "unknown_id" | "bad_checksum" | "rate" | "counter";
export const IDS_RULES: Record<IdsRule, string> = {
  unknown_id: "Unassigned ID",
  bad_checksum: "Bad checksum",
  rate: "Above cycle rate",
  counter: "Counter out of order",
};
export type IdsFinding = { rule: IdsRule; canId: number | null; frames: number; evidence: string };

/** Messages whose eight bytes are all payload, so they have no counter or checksum. */
const UNPROTECTED = new Set<number>([CAN_ID.ESC_WHEEL_SPEEDS]);

/**
 * Rule-based intrusion detection over one capture window. It sees only what is on the wire: the
 * simulator's `spoofed` marker is deliberately not read here.
 */
export function detectIntrusions(
  frames: readonly Pick<CanFrame, "t" | "id" | "data">[],
  windowMs: number,
): IdsFinding[] {
  const findings: IdsFinding[] = [];
  const byId = new Map<number, Pick<CanFrame, "t" | "id" | "data">[]>();
  let unknown = 0;
  const unknownIds = new Set<number>();
  for (const f of frames) {
    if (!getCanMessage(f.id)) {
      unknown++;
      unknownIds.add(f.id);
      continue;
    }
    const list = byId.get(f.id);
    if (list) list.push(f);
    else byId.set(f.id, [f]);
  }
  if (unknown > 0)
    findings.push({
      rule: "unknown_id",
      canId: null,
      frames: unknown,
      evidence: `${unknown} frames on ${unknownIds.size} IDs missing from the network database`,
    });

  for (const { id, cycleMs } of CAN_MESSAGES) {
    const seen = byId.get(id);
    if (!seen) continue;
    const expected = windowMs / cycleMs;
    if (seen.length > expected * 1.5 + 2)
      findings.push({
        rule: "rate",
        canId: id,
        frames: Math.round(seen.length - expected),
        evidence: `${seen.length} frames of ${formatCanId(id)} in ${windowMs} ms, ${Math.round(expected)} expected`,
      });
    const bad = seen.filter((f) => !isFrameAuthentic(f)).length;
    if (bad > 0)
      findings.push({
        rule: "bad_checksum",
        canId: id,
        frames: bad,
        evidence: `${bad} frames of ${formatCanId(id)} fail the checksum`,
      });
    if (UNPROTECTED.has(id)) continue;
    const counters = seen
      .filter(isFrameAuthentic)
      .sort((a, b) => a.t - b.t)
      .map((f) => (f.data[6] ?? 0) & 0x0f);
    let jumps = 0;
    for (let i = 1; i < counters.length; i++)
      if (counters[i] !== ((counters[i - 1]! + 1) & 0x0f)) jumps++;
    // One jump can be a lost frame; a second source on the same ID breaks the sequence repeatedly.
    if (jumps > 2)
      findings.push({
        rule: "counter",
        canId: id,
        frames: jumps,
        evidence: `${formatCanId(id)} alive counter broke sequence ${jumps} times`,
      });
  }
  return findings;
}

/** Names the likely attack from the rules that fired, or null when nothing did. */
export function classifyIntrusion(findings: readonly IdsFinding[]): AttackKind | null {
  const fired = new Set(findings.map((f) => f.rule));
  if (fired.has("bad_checksum")) return "flood";
  if (fired.has("unknown_id")) return "fuzz";
  return fired.has("counter") || fired.has("rate") ? "replay" : null;
}

/** A frame on an ID nothing on this network owns. */
export function fuzzFrame(t: number, random: () => number): CanFrame {
  let id: number;
  do id = Math.floor(random() * 0x7ff);
  while (getCanMessage(id));
  return { t, id, data: Array.from({ length: 8 }, () => Math.floor(random() * 256)), spoofed: true };
}

/** A captured torque request. The checksum is right, so only its stale counter gives it away. */
export function replayFrame(t: number): CanFrame {
  const data = [0x07, 0xd0, 0, 0, 0, 0, 5];
  data.push(frameChecksum(CAN_ID.ECM_TORQUE, data));
  return { t, id: CAN_ID.ECM_TORQUE, data, spoofed: true };
}
