// UK phone number helpers. Numbers are stored in national format without spaces: 07700900123.

export function normalisePhone(raw: string | undefined | null): string {
  if (!raw) return "";
  let d = String(raw).replace(/[^\d+]/g, "");
  if (d.startsWith("+44")) d = "0" + d.slice(3);
  else if (d.startsWith("0044")) d = "0" + d.slice(4);
  else if (d.startsWith("44") && d.length >= 12) d = "0" + d.slice(2);
  d = d.replace(/\D/g, "");
  // Withheld numbers arrive as "anonymous", "+266696687" etc: treat anything that is not a UK number as unknown.
  return /^0\d{9,10}$/.test(d) ? d : "";
}

export function toE164(national: string): string {
  const n = normalisePhone(national);
  return n ? "+44" + n.slice(1) : "";
}

export function prettyPhone(national: string): string {
  const n = normalisePhone(national);
  if (!n) return "Withheld";
  return n.startsWith("07") ? `${n.slice(0, 5)} ${n.slice(5)}` : n.startsWith("011") ? `${n.slice(0, 4)} ${n.slice(4, 7)} ${n.slice(7)}` : n;
}

export const isMobile = (national: string) => /^07\d{9}$/.test(normalisePhone(national));
