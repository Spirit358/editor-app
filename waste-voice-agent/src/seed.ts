// Made-up customers and orders so the assistant can be shown working (SEED_DEMO_DATA=true).
// They come from the "demo" section of the business profile and are refreshed at every start.

import { addDays, nextWorkingDay, today } from "./dates.js";
import { db } from "./db.js";
import { normalisePhone } from "./phone.js";
import { profile } from "./profile.js";
import * as store from "./store.js";

export function seedDemoData(): void {
  db.prepare("DELETE FROM orders WHERE source = 'demo'").run();
  let n = 1041;
  for (const c of profile.demo.callers) {
    const phone = normalisePhone(c.phone);
    if (!phone || c.scenario === "new") continue;
    const size = profile.containers.find((x) => x.id === c.container_id) ?? profile.containers[0];
    const onHire = c.scenario === "on_hire";
    store.upsertCustomer({ phone, name: c.name, address: c.address, postcode: c.postcode });
    store.saveOrder(
      {
        ref: `${profile.ref_prefix}-${n++}`,
        kind: "hire",
        status: onHire ? "on_hire" : "booked",
        phone,
        customer_name: c.name,
        address: c.address,
        postcode: c.postcode,
        item_id: size.id,
        item_name: size.name,
        on_road: false,
        heavy_waste: false,
        waste: onHire ? "Kitchen units, worktops and general household waste" : "Garden waste and an old shed",
        notes: onHire ? "On the drive, left-hand side" : "Drive is on a slope, please use boards",
        date: onHire ? addDays(today(), -Math.max(2, size.hire_days - 5)) : nextWorkingDay(today()),
        slot: "am",
        hire_days: size.hire_days,
        collection_date: null,
        lines: [{ label: size.name, amount: size.price }],
        total: size.price,
        extra_charge: 0,
        payment: profile.payment_methods[0].id,
        source: "demo",
        call_id: null,
        exchange_of: null,
        created_at: Date.now() - (onHire ? 10 : 1) * 86_400_000,
        updated_at: Date.now(),
      },
      "silent",
    );
  }
  if (Number(store.getSetting("next_ref") ?? "0") < n) store.setSetting("next_ref", String(n));
}
