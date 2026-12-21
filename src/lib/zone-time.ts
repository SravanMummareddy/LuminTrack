/**
 * Clock time ↔ instant for a named time zone. An interview is booked as "2:00 PM
 * Eastern": the clock belongs to the zone on the round, never to the computer
 * the recruiter happens to be typing on. A clock is "yyyy-MM-ddTHH:mm".
 */
export function instantToClock(at: Date | string, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** An hour that daylight saving skips lands just after the gap; a repeated one
 *  is taken as the first or second pass, consistently. */
export function clockToInstant(clock: string, tz: string): Date {
  const want = Date.parse(`${clock}Z`);
  let t = want;
  // Second pass settles a guess that sat on the other side of a clock change.
  for (let i = 0; i < 2; i++)
    t += want - Date.parse(`${instantToClock(new Date(t), tz)}Z`);
  return new Date(t);
}
