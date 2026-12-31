import { z } from "zod";
import type { NotificationPrefs } from "../../shared/prefs";
import { parseJSON } from "./db";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time such as 22:00");
const zone = z.string().max(64).refine((tz) => {
  try {
    return !!new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    return false;
  }
}, "Unknown time zone");

export const PrefsSchema = z.object({
  emailNotifications: z.boolean().optional(),
  timezone: zone.optional(),
  quiet: z.object({ on: z.boolean(), from: clock, to: clock, weekends: z.boolean() }).optional(),
  digest: z.object({ on: z.boolean(), at: clock, weekends: z.boolean() }).optional(),
});

/** Someone's saved preferences, or none if they can't be read. */
export const prefsOf = (settings: string): NotificationPrefs => PrefsSchema.safeParse(parseJSON(settings, {})).data ?? {};
