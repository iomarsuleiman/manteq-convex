import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// A read model of each customer's billing state, refreshed from the Manteq API
// whenever a verified webhook names the customer. It holds no orders, invoices
// or balances: Manteq stays the source of truth.
export default defineSchema({
  customers: defineTable({
    customerId: v.string(),
    reference: v.union(v.string(), v.null()),
    email: v.string(),
    name: v.union(v.string(), v.null()),
    // When the refresh that wrote this row started. Older refreshes are ignored.
    syncedAt: v.number(),
  })
    .index("by_customer", ["customerId"])
    .index("by_reference", ["reference"]),
  subscriptions: defineTable({
    customerId: v.string(),
    subscriptionId: v.string(),
    status: v.string(),
    priceId: v.union(v.string(), v.null()),
    quantity: v.number(),
    currentPeriodEnd: v.union(v.number(), v.null()),
    cancelAtPeriodEnd: v.boolean(),
  })
    .index("by_customer", ["customerId"])
    .index("by_subscription", ["subscriptionId"]),
  entitlements: defineTable({
    customerId: v.string(),
    feature: v.string(),
    source: v.string(),
    subscriptionId: v.union(v.string(), v.null()),
    expiresAt: v.union(v.number(), v.null()),
    limit: v.union(v.number(), v.null()),
  }).index("by_customer_feature", ["customerId", "feature"]),
});
