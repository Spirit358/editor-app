// Phone numbers are stored in international format: +447700900123 or +12145550123.
// Anything that is not a number from the business's own country is treated as unknown (withheld).

import { profile } from "./profile.js";

const GB = profile.country === "GB";

export function normalisePhone(raw: string | undefined | null): string {
  if (!raw) return "";
  let d = String(raw).replace(/[^\d+]/g, "");
  if (GB) {
    if (d.startsWith("+44")) d = d.slice(3);
    else if (d.startsWith("0044")) d = d.slice(4);
    else if (d.startsWith("44") && d.length >= 12) d = d.slice(2);
    else if (d.startsWith("0")) d = d.slice(1);
    else return "";
    d = d.replace(/\D/g, "").replace(/^0/, "");
    return /^[1-9]\d{8,9}$/.test(d) ? "+44" + d : "";
  }
  if (d.startsWith("+1")) d = d.slice(2);
  else if (d.startsWith("+")) return "";
  d = d.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return /^[2-9]\d{9}$/.test(d) ? "+1" + d : "";
}

/** How the number is shown on screen and said to the assistant. */
export function prettyPhone(phone: string): string {
  const n = normalisePhone(phone);
  if (!n) return "Withheld";
  if (GB) {
    const nat = "0" + n.slice(3);
    return nat.startsWith("07") ? `${nat.slice(0, 5)} ${nat.slice(5)}` : `${nat.slice(0, 4)} ${nat.slice(4, 7)} ${nat.slice(7)}`;
  }
  return `(${n.slice(2, 5)}) ${n.slice(5, 8)}-${n.slice(8)}`;
}

/** Can this number receive a text? UK: mobiles only. US: landlines look the same, so try. */
export const isMobile = (phone: string) => {
  const n = normalisePhone(phone);
  return GB ? /^\+447\d{9}$/.test(n) : !!n;
};
