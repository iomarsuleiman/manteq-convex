import { Manteq } from "@manteq/sdk";
import { createBilling, customerForEvent, defaultReference, readBillingState, type BillingState, type BillingSubject } from "@manteq/sdk/billing";
import { convexWebhookHandler } from "@manteq/sdk/convex";
import type { FunctionReference, GenericActionCtx, GenericDataModel, GenericQueryCtx } from "convex/server";

type Nullable<T> = T | null;
export type SnapshotArgs = Omit<BillingState, "customer"> & { customer: Omit<BillingState["customer"], "deleted">; syncedAt: number };
export type BillingCustomer = { id: string; reference: Nullable<string>; email: string; name: Nullable<string>; syncedAt: number };
export type BillingSubscription = { id: string; status: string; live: boolean; priceId: Nullable<string>; quantity: number; currentPeriodEnd: Nullable<number>; cancelAtPeriodEnd: boolean };
export type BillingEntitlement = SnapshotArgs["entitlements"][number];

/** The component's functions as the app sees them: `components.manteqBilling` after `app.use(manteqBilling)`. */
export type ManteqBillingComponent = {
  state: {
    applySnapshot: FunctionReference<"mutation", "internal", SnapshotArgs, { applied: boolean }>;
    forgetCustomer: FunctionReference<"mutation", "internal", { customerId: string }, null>;
    getCustomer: FunctionReference<"query", "internal", { reference: string }, BillingCustomer | null>;
    listSubscriptions: FunctionReference<"query", "internal", { reference: string }, BillingSubscription[]>;
    listEntitlements: FunctionReference<"query", "internal", { reference: string }, BillingEntitlement[]>;
    can: FunctionReference<"query", "internal", { reference: string; feature: string }, boolean>;
  };
};

type RunQueryCtx = Pick<GenericQueryCtx<GenericDataModel>, "runQuery">;
type ActionCtx = Pick<GenericActionCtx<GenericDataModel>, "runQuery" | "runMutation">;
type Who = string | Pick<BillingSubject, "kind" | "id">;

export type ManteqBillingOptions = {
  /** A server-side Manteq API key. Read it from the deployment's environment variables. */
  apiKey: string;
  /** The webhook endpoint's signing secret (whsec_...). Needed only for `webhook`. */
  webhookSecret?: string;
  /** Oldest webhook timestamp accepted, in seconds. Default 300. Widen it only for a sandbox whose virtual clock runs ahead. */
  webhookToleranceSeconds?: number;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Same as `createBilling`: turns a subject into the customer's external reference. */
  reference?: (subject: Pick<BillingSubject, "kind" | "id">) => string;
};

/**
 * Reactive billing state for Convex apps. Reads come from the component's
 * tables, so queries that call `can` or `subscriptions` re-run when a webhook
 * changes the customer's state. Writes go through the Manteq API.
 */
export class ManteqBilling {
  readonly manteq: Manteq;
  readonly billing: ReturnType<typeof createBilling>;
  private readonly reference: (subject: Pick<BillingSubject, "kind" | "id">) => string;

  constructor(private readonly component: ManteqBillingComponent, private readonly options: ManteqBillingOptions) {
    this.manteq = new Manteq({ apiKey: options.apiKey, baseUrl: options.baseUrl, fetch: options.fetch });
    this.reference = options.reference ?? defaultReference;
    this.billing = createBilling(this.manteq, { reference: this.reference });
  }

  private ref(who: Who) {
    return typeof who === "string" ? who : this.reference(who);
  }

  customer(ctx: RunQueryCtx, who: Who) {
    return ctx.runQuery(this.component.state.getCustomer, { reference: this.ref(who) });
  }

  subscriptions(ctx: RunQueryCtx, who: Who) {
    return ctx.runQuery(this.component.state.listSubscriptions, { reference: this.ref(who) });
  }

  entitlements(ctx: RunQueryCtx, who: Who) {
    return ctx.runQuery(this.component.state.listEntitlements, { reference: this.ref(who) });
  }

  /** True only when the synced state grants the feature. Unknown customers and expired grants are false. */
  can(ctx: RunQueryCtx, who: Who, feature: string) {
    return ctx.runQuery(this.component.state.can, { reference: this.ref(who), feature });
  }

  /** Reads the customer's current state from Manteq and stores it. Safe to repeat; an older read never overwrites a newer one. */
  async refresh(ctx: ActionCtx, customerIdOrReference: string) {
    const syncedAt = Date.now();
    const { customer: { deleted, ...customer }, ...rest } = await readBillingState(this.manteq, customerIdOrReference);
    // A deleted customer leaves nothing behind in your deployment.
    if (deleted) {
      await ctx.runMutation(this.component.state.forgetCustomer, { customerId: customer.id });
      return { applied: true };
    }
    const snapshot: SnapshotArgs = { syncedAt, customer, ...rest };
    return ctx.runMutation(this.component.state.applySnapshot, snapshot);
  }

  /** Customer on signup: call from an action after `subjectFromConvexIdentity(await ctx.auth.getUserIdentity())`. */
  async ensureCustomer(ctx: ActionCtx, subject: BillingSubject) {
    const customer = await this.billing.ensureCustomer(subject);
    await this.refresh(ctx, customer.id);
    return customer;
  }

  /**
   * Organization billing. `role` must come from your own membership table,
   * read on the server; only owners and admins may create the organization's customer.
   */
  async ensureOrganizationCustomer(ctx: ActionCtx, organization: { id: string; email: string; name: string | null }, role: string) {
    if (role !== "owner" && role !== "admin") throw new Error("Only an organization owner or admin can manage its billing.");
    return this.ensureCustomer(ctx, { kind: "organization", ...organization });
  }

  /** Seats on membership change: call when a member joins or leaves an organization. */
  async syncSeat(ctx: ActionCtx, organizationId: string, member: string, action: "add" | "remove") {
    const result = await this.billing.syncSeat({ kind: "organization", id: organizationId }, member, action);
    if (result.changed.length) await this.refresh(ctx, this.reference({ kind: "organization", id: organizationId }));
    return result;
  }

  /**
   * The webhook endpoint. Mount it in convex/http.ts:
   * `http.route({ path: "/manteq/webhook", method: "POST", handler: httpAction(billing.webhook) })`.
   * Forged or stale deliveries get 400; a failed refresh gets 500 so Manteq retries.
   */
  webhook = (ctx: ActionCtx, request: Request): Promise<Response> => {
    const secret = this.options.webhookSecret;
    if (!secret) return Promise.resolve(new Response("webhook secret not configured", { status: 500 }));
    return convexWebhookHandler<ActionCtx>({
      secret,
      toleranceSeconds: this.options.webhookToleranceSeconds,
      onEvent: async (c, event) => {
        const customerId = await customerForEvent(this.manteq, event);
        if (customerId) await this.refresh(c, customerId);
      },
    })(ctx, request);
  };
}
