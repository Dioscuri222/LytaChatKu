// WIB is a fixed UTC+7 offset (no DST), so a plain shift is exact.
const WIB_MS = 7 * 3600_000;

export function wibDate(now: Date): string {
  return new Date(now.getTime() + WIB_MS).toISOString().slice(0, 10);
}

export function wibTime(now: Date): string {
  return new Date(now.getTime() + WIB_MS).toISOString().slice(11, 16);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Returns the Monday (YYYY-MM-DD) of the ISO week containing `date`. */
export function weekStartMonday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const daysSinceMonday = (d.getUTCDay() + 6) % 7; // Mon=0, Tue=1, ..., Sun=6
  return addDays(date, -daysSinceMonday);
}

export function wibHour(now: Date): number {
  return new Date(now.getTime() + WIB_MS).getUTCHours();
}

export function wibDayOfWeek(now: Date): number {
  return new Date(now.getTime() + WIB_MS).getUTCDay(); // 0=Sun..6=Sat
}

/** Returns the Sunday's date when the weekly report should be sent now, else null. */
export function weeklyDue(now: Date, lastSent: string | null): string | null {
  const wib = new Date(now.getTime() + WIB_MS);
  if (wib.getUTCDay() !== 0 || wib.getUTCHours() < 20) return null;
  const sunday = wibDate(now);
  return lastSent === sunday ? null : sunday;
}

export type ReminderSlot = 'monday_reset' | 'lunch' | 'evening';

/** Returns the proactive reminder slot due right now (WIB), once per date per slot. */
export function reminderSlotDue(
  now: Date,
  sentBySlot: Partial<Record<ReminderSlot, string | null>>,
): ReminderSlot | null {
  const today = wibDate(now);
  const hour = wibHour(now);
  const day = wibDayOfWeek(now);
  if (day === 1 && hour === 8) return sentBySlot.monday_reset === today ? null : 'monday_reset';
  if (hour === 13) return sentBySlot.lunch === today ? null : 'lunch';
  if (hour === 21) return sentBySlot.evening === today ? null : 'evening';
  return null;
}
