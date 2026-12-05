export const BUSINESS_TIME_ZONE = "Europe/Kyiv";

const dateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function parts(date: Date) {
  return Object.fromEntries(dateTime.formatToParts(date).map(({ type, value }) => [type, value]));
}

export function businessDate(value: Date | string = new Date()): string {
  const date = typeof value === "string" ? new Date(value) : value;
  const { year, month, day } = parts(date);
  return `${year}-${month}-${day}`;
}

export function businessTime(value: Date | string = new Date()): string | null {
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return null;
  const { hour, minute } = parts(date);
  return `${hour}:${minute}`;
}

function calendarDate(ymd: string) {
  return new Date(`${ymd}T00:00:00Z`);
}

export function addCalendarDays(ymd: string, days: number) {
  const date = calendarDate(ymd);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function startOfBusinessWeek(ymd: string) {
  return addCalendarDays(ymd, -((calendarDate(ymd).getUTCDay() + 6) % 7));
}

export function endOfBusinessMonth(ymd: string) {
  const [year, month] = ymd.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

export function businessDateTime(ymd: string, hhmm: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
  const wall = Date.parse(`${ymd}T${hhmm}:00Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== ymd) return null;
  // Consider both sides of a clock change, rejecting nonexistent times.
  const day = 86_400_000;
  const candidates = new Set([wall - day, wall, wall + day].map((probe) => {
    const { year, month, day, hour, minute, second } = parts(new Date(probe));
    const localAsUtc = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
    return wall - (localAsUtc - probe);
  }));
  const match = [...candidates].sort((a, b) => a - b).find((candidate) => {
    const date = new Date(candidate);
    return businessDate(date) === ymd && businessTime(date) === hhmm;
  });
  return match == null ? null : new Date(match).toISOString();
}
