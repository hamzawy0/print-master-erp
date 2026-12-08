export interface DateFormatConfig {
  timezone?: string;
  dateFormat?: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'DD-MM-YYYY';
  showHijri?: boolean;
}

export function nowUtcIso(): string {
  return new Date().toISOString();
}

export function todayInTimezone(timezone = 'Africa/Cairo'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function formatDisplayDate(
  isoOrDate: string | null | undefined,
  config: DateFormatConfig = {}
): string {
  if (!isoOrDate) return '—';
  const { timezone = 'Africa/Cairo', dateFormat = 'YYYY-MM-DD', showHijri = false } = config;
  const dateObj = isoOrDate.length === 10 ? new Date(`${isoOrDate}T12:00:00Z`) : new Date(isoOrDate);
  if (Number.isNaN(dateObj.getTime())) return isoOrDate;

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dateObj);
  const y = parts.find((p) => p.type === 'year')?.value ?? '';
  const m = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';

  let greg = `${y}-${m}-${day}`;
  if (dateFormat === 'DD/MM/YYYY') greg = `${day}/${m}/${y}`;
  if (dateFormat === 'DD-MM-YYYY') greg = `${day}-${m}-${y}`;

  if (!showHijri) return greg;
  try {
    const hijri = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dateObj);
    return `${greg} (${hijri})`;
  } catch {
    return greg;
  }
}

export function daysBetween(startDateIso: string, endDateIso: string): number {
  const start = new Date(startDateIso.slice(0, 10) + 'T00:00:00Z').getTime();
  const end = new Date(endDateIso.slice(0, 10) + 'T00:00:00Z').getTime();
  return Math.floor((end - start) / 86_400_000);
}

export function addDays(dateIso: string, days: number): string {
  const dt = new Date(dateIso.slice(0, 10) + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
