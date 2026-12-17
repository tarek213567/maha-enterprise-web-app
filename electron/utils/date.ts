/**
 * Returns the business date in Bangladesh Standard Time (Asia/Dhaka).
 * Keep this helper inside electron/ so the Electron TypeScript build stays within rootDir.
 */
export function getBstDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
