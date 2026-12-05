// UK phone numbers, stored in international form (+447700900123).
export function normalisePhone(raw: unknown): string {
  let s = String(raw ?? "").replace(/[^\d+]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (s.startsWith("0")) s = "+44" + s.slice(1);
  if (/^44\d{9,10}$/.test(s)) s = "+" + s;
  return /^\+44\d{9,10}$/.test(s) ? s : "";
}
export const prettyPhone = (e164: string) => (e164.startsWith("+44") ? "0" + e164.slice(3).replace(/^(\d{4})(\d{3})(\d+)$/, "$1 $2 $3") : e164);
