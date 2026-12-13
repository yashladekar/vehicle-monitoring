import type { Gear } from "./can";
import type { DtcCode } from "./dtc";
import { encodeDtc } from "./dtc";
import { checkFlashSafeState, DID, DTC_STATUS, NRC } from "./uds";

/** Diagnostic state the gateway keeps between requests from one tester. */
export type DiagState = {
  session: 0x01 | 0x03;
  unlocked: boolean;
  seed: number | null;
  failures: number;
};
export const newDiagState = (): DiagState => ({
  session: 0x01,
  unlocked: false,
  seed: null,
  failures: 0,
});

export type DiagVehicle = {
  vin: string;
  firmware: string;
  gear: Gear;
  speedKph: number;
  dtcs: readonly DtcCode[];
  /** Null on combustion cars, which have no traction battery. */
  socPct: number | null;
  batteryTempC: number;
  coolantTempC: number;
  odometerKm: number;
};

const MAX_KEY_ATTEMPTS = 3;
const bytes32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
/** Demo seed-key transform. A real ECU keeps its algorithm secret and uses cryptography. */
export const deriveKey = (seed: number) => (seed ^ 0xa5c3960f) >>> 0;
export const keyForSeed = (seedBytes: readonly number[]) =>
  bytes32(deriveKey(seedBytes.reduce((n, b) => ((n << 8) | b) >>> 0, 0)));

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const temp = (c: number) => [Math.max(0, Math.min(255, Math.round(c) + 40))];

function readDid(did: number, v: DiagVehicle, state: DiagState): number[] | null {
  switch (did) {
    case DID.ACTIVE_SESSION:
      return [state.session];
    case DID.SOFTWARE_VERSION:
      return ascii(v.firmware);
    case DID.VIN:
      return ascii(v.vin);
    case DID.STATE_OF_CHARGE:
      return v.socPct === null ? null : [Math.round(v.socPct * 2)];
    case DID.BATTERY_TEMP:
      return v.socPct === null ? null : temp(v.batteryTempC);
    case DID.COOLANT_TEMP:
      return temp(v.coolantTempC);
    case DID.ODOMETER:
      return bytes32(Math.round(v.odometerKm)).slice(1);
    default:
      return null;
  }
}

/**
 * Answers one ISO 14229 request. Pure, so the terminal, the engine and the tests share it.
 * `seed` is only used when a new security seed has to be issued.
 */
export function respondUds(
  request: readonly number[],
  vehicle: DiagVehicle,
  state: DiagState,
  seed: number,
): { response: number[]; state: DiagState } {
  const [sid = 0, sub = 0] = request;
  const deny = (nrc: number, next = state) => ({ response: [0x7f, sid, nrc], state: next });
  const ok = (response: number[], next = state) => ({ response, state: next });
  const parked = checkFlashSafeState(vehicle).safe;

  switch (sid) {
    case 0x10: {
      if (request.length !== 2) return deny(NRC.INCORRECT_LENGTH);
      if (sub === 0x02)
        // Programming belongs to approved rollouts, never to an interactive tester.
        return deny(parked ? NRC.SECURITY_ACCESS_DENIED : NRC.CONDITIONS_NOT_CORRECT);
      if (sub !== 0x01 && sub !== 0x03) return deny(NRC.SUBFUNCTION_NOT_SUPPORTED);
      // Changing session always relocks the ECU, but failed attempts still count.
      return ok([0x50, sub, 0x00, 0x32, 0x01, 0xf4], {
        ...newDiagState(),
        session: sub,
        failures: state.failures,
      });
    }
    case 0x11:
      if (request.length !== 2) return deny(NRC.INCORRECT_LENGTH);
      if (sub !== 0x01) return deny(NRC.SUBFUNCTION_NOT_SUPPORTED);
      if (state.session !== 0x03) return deny(NRC.NOT_IN_ACTIVE_SESSION);
      if (!parked) return deny(NRC.CONDITIONS_NOT_CORRECT);
      if (!state.unlocked) return deny(NRC.SECURITY_ACCESS_DENIED);
      return ok([0x51, sub], newDiagState());
    case 0x14:
      if (request.length !== 4) return deny(NRC.INCORRECT_LENGTH);
      if (request.slice(1).some((b) => b !== 0xff)) return deny(NRC.REQUEST_OUT_OF_RANGE);
      // The monitors are still failing, so clearing memory would only hide a live fault.
      return vehicle.dtcs.length > 0 ? deny(NRC.CONDITIONS_NOT_CORRECT) : ok([0x54]);
    case 0x19:
      if (sub !== 0x02) return deny(NRC.SUBFUNCTION_NOT_SUPPORTED);
      if (request.length !== 3) return deny(NRC.INCORRECT_LENGTH);
      return ok([
        0x59,
        0x02,
        0xff,
        ...((request[2]! & DTC_STATUS) === 0
          ? []
          : vehicle.dtcs.flatMap((c) => [...encodeDtc(c), 0x00, DTC_STATUS])),
      ]);
    case 0x22: {
      if (request.length !== 3) return deny(NRC.INCORRECT_LENGTH);
      const data = readDid((sub << 8) | request[2]!, vehicle, state);
      return data ? ok([0x62, sub, request[2]!, ...data]) : deny(NRC.REQUEST_OUT_OF_RANGE);
    }
    case 0x27:
      if (state.session !== 0x03) return deny(NRC.NOT_IN_ACTIVE_SESSION);
      if (state.failures >= MAX_KEY_ATTEMPTS) return deny(NRC.TOO_MANY_ATTEMPTS);
      if (sub === 0x01) {
        if (request.length !== 2) return deny(NRC.INCORRECT_LENGTH);
        // An all-zero seed means "already unlocked".
        if (state.unlocked) return ok([0x67, 0x01, 0, 0, 0, 0]);
        const issued = seed >>> 0 || 1;
        return ok([0x67, 0x01, ...bytes32(issued)], { ...state, seed: issued });
      }
      if (sub !== 0x02) return deny(NRC.SUBFUNCTION_NOT_SUPPORTED);
      if (request.length !== 6) return deny(NRC.INCORRECT_LENGTH);
      if (state.seed === null) return deny(NRC.SEQUENCE_ERROR);
      if (bytes32(deriveKey(state.seed)).every((b, i) => b === request[i + 2]))
        return ok([0x67, 0x02], { ...state, unlocked: true, seed: null, failures: 0 });
      return deny(NRC.INVALID_KEY, { ...state, seed: null, failures: state.failures + 1 });
    case 0x3e:
      if (request.length !== 2) return deny(NRC.INCORRECT_LENGTH);
      return sub === 0x00 ? ok([0x7e, 0x00]) : deny(NRC.SUBFUNCTION_NOT_SUPPORTED);
    default:
      return deny(NRC.SERVICE_NOT_SUPPORTED);
  }
}
