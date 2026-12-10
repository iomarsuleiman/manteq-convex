# @manteq/convex

Manteq billing state inside your Convex app. Queries that call `billing.can(...)` or `billing.subscriptions(...)` re-run on their own when a payment, renewal, cancellation or refund changes a customer, because the component's tables update from verified webhooks.

The component keeps a read model only: each customer's subscriptions and current entitlements. Orders, invoices and balances stay in Manteq. On every verified webhook the component reads the customer's state from the Manteq API and stores it, so deliveries can arrive late, twice or out of order without leaving stale access behind.

## Install

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import manteqBilling from "@manteq/convex/convex.config";

const app = defineApp();
app.use(manteqBilling);
export default app;
```

```ts
// convex/billing.ts
import { ManteqBilling } from "@manteq/convex";
import { components } from "./_generated/api";

export const billing = new ManteqBilling(components.manteqBilling, {
  apiKey: process.env.MANTEQ_API_KEY!,
  webhookSecret: process.env.MANTEQ_WEBHOOK_SECRET!,
});
```

```ts
// convex/http.ts
import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { billing } from "./billing";

const http = httpRouter();
http.route({ path: "/manteq/webhook", method: "POST", handler: httpAction(billing.webhook) });
export default http;
```

Add `https://<deployment>.convex.site/manteq/webhook` as a webhook endpoint in Manteq and copy its signing secret into `MANTEQ_WEBHOOK_SECRET`.

## Use

```ts
import { subjectFromConvexIdentity } from "@manteq/sdk/auth";

// Customer on signup, in an action
export const onSignup = action({ handler: async (ctx) => {
  await billing.ensureCustomer(ctx, subjectFromConvexIdentity(await ctx.auth.getUserIdentity()));
} });

// Reactive gate, in a query. Fails closed.
export const canExport = query({ handler: async (ctx) => {
  const identity = await ctx.auth.getUserIdentity();
  return identity ? billing.can(ctx, identity.subject, "exports") : false;
} });

// Organization billing: pass the caller's role from your own membership table
await billing.ensureOrganizationCustomer(ctx, { id: org._id, email: org.billingEmail, name: org.name }, membership.role);

// Seats when membership changes
await billing.syncSeat(ctx, org._id, member.userId, "add");
```

Checkout, portal and usage go through `billing.billing` (the `@manteq/sdk/billing` contract) from actions.

## Behavior

- Forged or stale deliveries answer 400. A refresh that fails answers 500 so Manteq retries.
- An older refresh never overwrites a newer one.
- `can` is false for an unknown customer, a missing feature and an expired grant.
- Reads are bounded: 100 subscriptions and 500 entitlements per customer, matching the API.

`src/component/_generated/server.ts` is checked in so the component builds without a deployment; `npx convex codegen --component-dir src/component` regenerates it.

License: MIT.
