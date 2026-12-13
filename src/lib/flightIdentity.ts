/** Stable selection identity for one scheduled operating flight instance.
 * Never use a bare reused flight number as the unique selection key. */
export function flightIdentityKey(input: {
  flightNumber?: string | null;
  origin?: string | null;
  destination?: string | null;
  scheduledISO?: string | null;
  scheduledDepISO?: string | null;
  scheduledInstantISO?: string | null;
  scheduledDepHHMM?: string | null;
  source?: string | null;
}): string {
  const schedule = input.scheduledISO ?? input.scheduledDepISO ?? input.scheduledInstantISO ?? input.scheduledDepHHMM ?? "unknown-schedule";
  return [
    input.flightNumber ?? "unknown-flight",
    input.origin ?? "unknown-origin",
    input.destination ?? "unknown-destination",
    schedule,
    input.source ?? "unknown-source",
  ].join("|");
}
