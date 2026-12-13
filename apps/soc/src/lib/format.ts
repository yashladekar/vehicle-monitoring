export const formatCount = (n: number) => n.toLocaleString("en-US");

export const formatSeconds = (s: number | null) =>
  s === null ? "–" : s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;

export function timeAgo(value: string | Date, now: number) {
  const s = Math.max(0, (now - new Date(value).getTime()) / 1000);
  if (s < 10) return "now";
  if (s < 60) return `${Math.floor(s)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
export const formatDateTime = (value: string | Date) => DATE_TIME.format(new Date(value));
