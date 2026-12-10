import { v } from "convex/values";

import { mutation, query, type QueryCtx } from "./_generated/server.js";

// Bounds that match the Manteq API: one page of subscriptions per customer,
// and the entitlement list a customer can hold.
export const MAX_SUBSCRIPTIONS = 100;
export const MAX_ENTITLEMENTS = 500;
const LIVE = new Set(["active", "trialing", "past_due"]);

const nullable = <T extends Parameters<typeof v.union>[0]>(t: T) => v.union(t, v.null());

export const applySnapshot = mutation({
  args: {
    syncedAt: v.number(),
    customer: v.object({ id: v.string(), reference: nullable(v.string()), email: v.string(), name: nullable(v.string()) }),
    subscriptions: v.array(v.object({
      id: v.string(), status: v.string(), priceId: nullable(v.string()), quantity: v.number(), currentPeriodEnd: nullable(v.number()), cancelAtPeriodEnd: v.boolean(),
    })),
    entitlements: v.array(v.object({
      feature: v.string(), source: v.string(), subscriptionId: nullable(v.string()), expiresAt: nullable(v.number()), limit: nullable(v.number()),
    })),
  },
  returns: v.object({ applied: v.boolean() }),
  handler: async (ctx, args) => {
    if (args.subscriptions.length > MAX_SUBSCRIPTIONS || args.entitlements.length > MAX_ENTITLEMENTS) throw new Error("Snapshot is larger than the API returns.");
    const customerId = args.customer.id;
    const existing = await ctx.db.query("customers").withIndex("by_customer", (q) => q.eq("customerId", customerId)).unique();
    // A slower refresh that started earlier must not overwrite a newer one.
    if (existing && existing.syncedAt > args.syncedAt) return { applied: false };
    const row = { customerId, reference: args.customer.reference, email: args.customer.email, name: args.customer.name, syncedAt: args.syncedAt };
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("customers", row);

    for (const old of await ctx.db.query("subscriptions").withIndex("by_customer", (q) => q.eq("customerId", customerId)).take(MAX_SUBSCRIPTIONS + 1)) await ctx.db.delete(old._id);
    for (const s of args.subscriptions) {
      await ctx.db.insert("subscriptions", { customerId, subscriptionId: s.id, status: s.status, priceId: s.priceId, quantity: s.quantity, currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd });
    }
    for (const old of await ctx.db.query("entitlements").withIndex("by_customer_feature", (q) => q.eq("customerId", customerId)).take(MAX_ENTITLEMENTS + 1)) await ctx.db.delete(old._id);
    for (const e of args.entitlements) await ctx.db.insert("entitlements", { customerId, ...e });
    return { applied: true };
  },
});

/** Removes everything stored for a customer the seller deleted. Safe to repeat. */
export const forgetCustomer = mutation({
  args: { customerId: v.string() },
  returns: v.null(),
  handler: async (ctx, { customerId }) => {
    const existing = await ctx.db.query("customers").withIndex("by_customer", (q) => q.eq("customerId", customerId)).unique();
    if (existing) await ctx.db.delete(existing._id);
    for (const old of await ctx.db.query("subscriptions").withIndex("by_customer", (q) => q.eq("customerId", customerId)).take(MAX_SUBSCRIPTIONS + 1)) await ctx.db.delete(old._id);
    for (const old of await ctx.db.query("entitlements").withIndex("by_customer_feature", (q) => q.eq("customerId", customerId)).take(MAX_ENTITLEMENTS + 1)) await ctx.db.delete(old._id);
    return null;
  },
});

async function customerFor(ctx: QueryCtx, reference: string) {
  return ctx.db.query("customers").withIndex("by_reference", (q) => q.eq("reference", reference)).unique();
}

const customerShape = v.object({ id: v.string(), reference: nullable(v.string()), email: v.string(), name: nullable(v.string()), syncedAt: v.number() });
const subscriptionShape = v.object({
  id: v.string(), status: v.string(), live: v.boolean(), priceId: nullable(v.string()), quantity: v.number(), currentPeriodEnd: nullable(v.number()), cancelAtPeriodEnd: v.boolean(),
});

export const getCustomer = query({
  args: { reference: v.string() },
  returns: nullable(customerShape),
  handler: async (ctx, { reference }) => {
    const c = await customerFor(ctx, reference);
    return c ? { id: c.customerId, reference: c.reference, email: c.email, name: c.name, syncedAt: c.syncedAt } : null;
  },
});

export const listSubscriptions = query({
  args: { reference: v.string() },
  returns: v.array(subscriptionShape),
  handler: async (ctx, { reference }) => {
    const c = await customerFor(ctx, reference);
    if (!c) return [];
    const rows = await ctx.db.query("subscriptions").withIndex("by_customer", (q) => q.eq("customerId", c.customerId)).take(MAX_SUBSCRIPTIONS);
    return rows.map((s) => ({ id: s.subscriptionId, status: s.status, live: LIVE.has(s.status), priceId: s.priceId, quantity: s.quantity, currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd }));
  },
});

// Fails closed: an unknown customer, a missing feature or an expired grant is false.
export const can = query({
  args: { reference: v.string(), feature: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { reference, feature }) => {
    const c = await customerFor(ctx, reference);
    if (!c) return false;
    const grants = await ctx.db.query("entitlements").withIndex("by_customer_feature", (q) => q.eq("customerId", c.customerId).eq("feature", feature)).take(10);
    const now = Date.now();
    return grants.some((g) => g.expiresAt === null || g.expiresAt > now);
  },
});

export const listEntitlements = query({
  args: { reference: v.string() },
  returns: v.array(v.object({ feature: v.string(), source: v.string(), subscriptionId: nullable(v.string()), expiresAt: nullable(v.number()), limit: nullable(v.number()) })),
  handler: async (ctx, { reference }) => {
    const c = await customerFor(ctx, reference);
    if (!c) return [];
    const now = Date.now();
    const rows = await ctx.db.query("entitlements").withIndex("by_customer_feature", (q) => q.eq("customerId", c.customerId)).take(MAX_ENTITLEMENTS);
    return rows.filter((g) => g.expiresAt === null || g.expiresAt > now).map((g) => ({ feature: g.feature, source: g.source, subscriptionId: g.subscriptionId, expiresAt: g.expiresAt, limit: g.limit }));
  },
});
