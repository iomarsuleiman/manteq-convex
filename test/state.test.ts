import { defineSchema } from "convex/server";
import { defineTestApp, type ComponentRegistration } from "convex-test";
import { describe, expect, it } from "vitest";

import type { ManteqBillingComponent } from "../src/client/index";
import componentSchema from "../src/component/schema";

// The component's own guarantees, without the API. tests/convex-billing-component.test.ts
// in the monorepo runs the full webhook and refresh flow against the sandbox.
const componentModules = import.meta.glob("../src/component/**/*.ts");
const app = defineTestApp({
  schema: defineSchema({}),
  components: {
    manteqBilling: {
      register: ((t, name) => t.registerComponent<ManteqBillingComponent>(name, componentSchema, componentModules)) as ComponentRegistration<ManteqBillingComponent>,
    },
  },
});
const { createTest } = app.defineModules({});

describe("Manteq Convex component state", () => {
  it("never lets an older refresh overwrite a newer one", async () => {
    const t = createTest();
    const component = app.components.manteqBilling;
    const snapshot = (syncedAt: number, features: string[]) => ({
      syncedAt, customer: { id: "cus_1", reference: "user_1", email: "a@example.com", name: null }, subscriptions: [],
      entitlements: features.map((feature) => ({ feature, source: "purchase", subscriptionId: null, expiresAt: null, limit: null })),
    });
    expect(await t.mutation(component.state.applySnapshot, snapshot(2, ["exports"]))).toEqual({ applied: true });
    expect(await t.mutation(component.state.applySnapshot, snapshot(1, []))).toEqual({ applied: false });
    expect(await t.query(component.state.can, { reference: "user_1", feature: "exports" })).toBe(true);
    await t.mutation(component.state.applySnapshot, { ...snapshot(3, ["exports"]), entitlements: [{ feature: "exports", source: "subscription", subscriptionId: "sub_1", expiresAt: Date.now() - 1, limit: null }] });
    expect(await t.query(component.state.can, { reference: "user_1", feature: "exports" })).toBe(false);
  });

  it("refuses a snapshot larger than the API can return", async () => {
    const t = createTest();
    const entitlements = Array.from({ length: 501 }, (_, i) => ({ feature: `f${i}`, source: "purchase", subscriptionId: null, expiresAt: null, limit: null }));
    await expect(t.mutation(app.components.manteqBilling.state.applySnapshot, { syncedAt: 1, customer: { id: "cus_1", reference: "user_1", email: "a@example.com", name: null }, subscriptions: [], entitlements })).rejects.toThrow(/larger/);
  });
});
