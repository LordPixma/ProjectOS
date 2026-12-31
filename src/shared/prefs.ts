// Notification preferences, kept in a user's settings.
export interface NotificationPrefs {
  emailNotifications?: boolean;
  /** IANA name, such as Europe/London */
  timezone?: string;
  /** nothing on your devices or by email between these times; weekends: all day Saturday and Sunday too */
  quiet?: { on: boolean; from: string; to: string; weekends: boolean };
  /** one email a day about what's due */
  digest?: { on: boolean; at: string; weekends: boolean };
}

export const QUIET_DEFAULT = { on: false, from: "20:00", to: "08:00", weekends: false };
export const DIGEST_DEFAULT = { on: false, at: "08:00", weekends: false };

export const minutesOf = (hhmm: string) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3);

/** The wall clock in a time zone. */
export function localClock(t: number, timezone = "UTC") {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(t).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute, weekend: p.weekday === "Sat" || p.weekday === "Sun" };
}

export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The moment a clock in a time zone shows this date and time. */
export function wallToUtc(date: string, time: string, timezone = "UTC") {
  const want = Date.parse(`${date}T${time}:00Z`);
  let t = want;
  // the second pass settles times close to a clock change
  for (let i = 0; i < 2; i++) {
    const c = localClock(t, timezone);
    t += want - (Date.parse(`${c.day}T00:00:00Z`) + c.minutes * 60_000);
  }
  return t;
}

export function isQuiet(p: NotificationPrefs, t: number) {
  if (!p.quiet?.on) return false;
  const { minutes, weekend } = localClock(t, p.timezone);
  const from = minutesOf(p.quiet.from), to = minutesOf(p.quiet.to);
  return (p.quiet.weekends && weekend) || (from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to);
}
