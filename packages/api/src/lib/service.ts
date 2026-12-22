/** CP service codes whose tickets need a seat reservation: Alfa Pendular and Intercidades. */
const RESERVATION_REQUIRED = new Set(["AP", "IC"]);

/**
 * Whether a train of this service (`trainService.code`, e.g. "IC") needs a seat reservation to travel.
 * Alfa Pendular and Intercidades do; Regional, InterRegional and urban trains do not. Unknown codes: false.
 * (Not the same as the Passe Ferroviário Verde's `greenPass`, which is about that pass.)
 */
export function reservationRequired(serviceCode: string | null | undefined): boolean {
  return !!serviceCode && RESERVATION_REQUIRED.has(serviceCode.trim().toUpperCase());
}
