import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { getPlatformStripe, isStripeConfigured } from '../../lib/stripe';
import { logger } from '../../lib/logger';
import { BeeMinutesService } from './beeMinutesService';

export type BeePackId = 'p250' | 'p500' | 'p1000';

export const BEE_BULK_PACKS: Record<
  BeePackId,
  { id: BeePackId; minutes: number; priceCents: number; name: string }
> = {
  p250: { id: 'p250', minutes: 250, priceCents: 4500, name: 'Bee Extra Minutes — 250 min' },
  p500: { id: 'p500', minutes: 500, priceCents: 8000, name: 'Bee Extra Minutes — 500 min' },
  p1000: { id: 'p1000', minutes: 1000, priceCents: 14000, name: 'Bee Extra Minutes — 1,000 min' },
};

export const PAYG_MID_CYCLE_THRESHOLD_CENTS = 2500; // $25.00
export const PAYG_MIN_SETTLEMENT_CENTS = 50; // $0.50 Stripe USD minimum

function getFrontendOrigin(): string {
  const raw = env.FRONTEND_APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173';
  return raw.replace(/\/+$/, '');
}

function getPriceIdForPack(packId: BeePackId): string | undefined {
  if (packId === 'p250') return env.STRIPE_BEE_PRICE_P250 || undefined;
  if (packId === 'p500') return env.STRIPE_BEE_PRICE_P500 || undefined;
  if (packId === 'p1000') return env.STRIPE_BEE_PRICE_P1000 || undefined;
  return undefined;
}

export function isBeeStripePackKind(kind: unknown): boolean {
  return kind === 'bee_minute_pack' || kind === 'bee_card_setup' || kind === 'bee_payg_settlement';
}

export class BeeStripeService {
  static async ensureStripeCustomerForOrg(orgId: string): Promise<string> {
    if (!isStripeConfigured()) {
      throw new Error('Stripe is not configured on this server.');
    }
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { id: true, name: true, email: true, stripe_customer_id: true },
    });
    if (!org) {
      throw new Error('Organization not found');
    }
    if (org.stripe_customer_id) {
      return org.stripe_customer_id;
    }

    const stripe = getPlatformStripe();
    const customer = await stripe.customers.create({
      name: org.name || undefined,
      email: org.email || undefined,
      metadata: { organizationId: org.id },
    });

    await prisma.organization.update({
      where: { id: org.id },
      data: { stripe_customer_id: customer.id },
    });
    return customer.id;
  }

  static async createBulkPackCheckoutSession(orgId: string, packId: BeePackId): Promise<string> {
    const pack = BEE_BULK_PACKS[packId];
    if (!pack) {
      throw new Error(`Invalid minute pack: ${packId}`);
    }

    const customerId = await this.ensureStripeCustomerForOrg(orgId);
    const stripe = getPlatformStripe();
    const frontendOrigin = getFrontendOrigin();
    const configuredPriceId = getPriceIdForPack(packId);

    const lineItem = configuredPriceId
      ? { price: configuredPriceId, quantity: 1 }
      : {
          price_data: {
            currency: 'usd',
            unit_amount: pack.priceCents,
            product_data: {
              name: pack.name,
              metadata: { pack_id: pack.id, minutes: String(pack.minutes) },
            },
          },
          quantity: 1,
        };

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer: customerId,
      line_items: [lineItem],
      payment_intent_data: {
        setup_future_usage: 'off_session',
        metadata: {
          kind: 'bee_minute_pack',
          organizationId: orgId,
          packId: pack.id,
          minutes: String(pack.minutes),
        },
      },
      metadata: {
        kind: 'bee_minute_pack',
        organizationId: orgId,
        packId: pack.id,
        minutes: String(pack.minutes),
      },
      success_url: `${frontendOrigin}/bee?usage=pack_success`,
      cancel_url: `${frontendOrigin}/bee?usage=pack_cancelled`,
    });

    if (!session.url) {
      throw new Error('Stripe Checkout session did not return a URL');
    }
    return session.url;
  }

  static async createCardSetupCheckoutSession(orgId: string): Promise<string> {
    const customerId = await this.ensureStripeCustomerForOrg(orgId);
    const stripe = getPlatformStripe();
    const frontendOrigin = getFrontendOrigin();

    const session = await stripe.checkout.sessions.create({
      mode: 'setup',
      customer: customerId,
      payment_method_types: ['card'],
      setup_intent_data: {
        metadata: {
          kind: 'bee_card_setup',
          organizationId: orgId,
        },
      },
      metadata: {
        kind: 'bee_card_setup',
        organizationId: orgId,
      },
      success_url: `${frontendOrigin}/bee?usage=card_saved`,
      cancel_url: `${frontendOrigin}/bee?usage=card_cancelled`,
    });

    if (!session.url) {
      throw new Error('Stripe Checkout setup session did not return a URL');
    }
    return session.url;
  }

  static async createBillingPortalSession(orgId: string): Promise<string> {
    const customerId = await this.ensureStripeCustomerForOrg(orgId);
    const stripe = getPlatformStripe();
    const frontendOrigin = getFrontendOrigin();

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${frontendOrigin}/bee`,
    });
    return session.url;
  }

  private static async saveOrgDefaultCardFromPaymentMethodId(
    orgId: string,
    customerId: string | undefined,
    paymentMethodId: string
  ) {
    const stripe = getPlatformStripe();
    const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
    const brand = pm.card?.brand || null;
    const last4 = pm.card?.last4 || null;

    if (customerId) {
      await stripe.customers.update(customerId, {
        invoice_settings: { default_payment_method: paymentMethodId },
      });
    }

    await prisma.organization.update({
      where: { id: orgId },
      data: {
        ...(customerId ? { stripe_customer_id: customerId } : {}),
        stripe_default_payment_method_id: paymentMethodId,
        bee_card_brand: brand,
        bee_card_last4: last4,
      },
    });

    await prisma.beeMinuteAccount.updateMany({
      where: { organization_id: orgId, payg_payment_failed: true },
      data: { payg_payment_failed: false },
    });
  }

  static async settleUnbilledPayg(
    orgId: string,
    options?: { minChargeCents?: number }
  ): Promise<{ charged: boolean; amountCents: number; paymentIntentId?: string }> {
    if (!isStripeConfigured()) {
      return { charged: false, amountCents: 0 };
    }
    const minCents = options?.minChargeCents ?? PAYG_MID_CYCLE_THRESHOLD_CENTS;

    const [org, acct] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: orgId },
        select: {
          id: true,
          stripe_customer_id: true,
          stripe_default_payment_method_id: true,
        },
      }),
      prisma.beeMinuteAccount.findUnique({
        where: { organization_id: orgId },
      }),
    ]);

    if (!org?.stripe_customer_id || !org.stripe_default_payment_method_id || !acct) {
      return { charged: false, amountCents: 0 };
    }

    const unbilledCents = Math.max(
      0,
      acct.payg_used_cents_this_period - acct.payg_billed_cents_this_period
    );
    if (unbilledCents < minCents || unbilledCents < PAYG_MIN_SETTLEMENT_CENTS) {
      return { charged: false, amountCents: 0 };
    }

    const stripe = getPlatformStripe();
    const idempotencyKey = `bee-payg-${orgId}-${acct.period_start.toISOString()}-${acct.payg_billed_cents_this_period}-${unbilledCents}`;

    try {
      const pi = await stripe.paymentIntents.create(
        {
          amount: unbilledCents,
          currency: 'usd',
          customer: org.stripe_customer_id,
          payment_method: org.stripe_default_payment_method_id,
          off_session: true,
          confirm: true,
          description: `Bee Pay-as-you-go minutes settlement (${acct.period_start.toISOString().slice(0, 10)})`,
          metadata: {
            kind: 'bee_payg_settlement',
            organizationId: orgId,
            settledCents: String(unbilledCents),
          },
        },
        { idempotencyKey }
      );

      if (pi.status === 'succeeded') {
        await prisma.beeMinuteAccount.update({
          where: { organization_id: orgId },
          data: {
            payg_billed_cents_this_period: { increment: unbilledCents },
            payg_payment_failed: false,
          },
        });
        return { charged: true, amountCents: unbilledCents, paymentIntentId: pi.id };
      }

      return { charged: false, amountCents: unbilledCents, paymentIntentId: pi.id };
    } catch (err: any) {
      logger.error(`[BeeStripe] Off-session PAYG settlement failed for org ${orgId}:`, err?.message || err);
      await prisma.beeMinuteAccount.update({
        where: { organization_id: orgId },
        data: { payg_payment_failed: true },
      });
      return { charged: false, amountCents: 0 };
    }
  }

  /**
   * Handles Stripe platform webhook events for Bee minutes & PAYG.
   * Returns `{ handled: true, duplicate?: boolean }` if this was a Bee event,
   * or `{ handled: false }` so normal Connect/invoice webhook handling proceeds.
   */
  static async handleBeeWebhookEvent(event: {
    id: string;
    type: string;
    data: { object: any };
  }): Promise<{ handled: boolean; duplicate?: boolean }> {
    const obj = event.data?.object || {};
    const meta = obj.metadata || {};
    const kind = meta.kind;

    if (!isBeeStripePackKind(kind)) {
      return { handled: false };
    }

    const orgId = typeof meta.organizationId === 'string' ? meta.organizationId.trim() : '';
    if (!orgId) {
      logger.warn(`[BeeStripe] Ignoring Bee webhook ${event.id} (${event.type}): missing organizationId`);
      return { handled: true };
    }

    if (event.type === 'checkout.session.completed') {
      if (kind === 'bee_minute_pack') {
        if (obj.payment_status !== 'paid') {
          return { handled: true };
        }
        const packId = String(meta.packId || '') as BeePackId;
        const pack = BEE_BULK_PACKS[packId];
        const minutes = pack?.minutes || Number(meta.minutes) || 0;
        if (minutes <= 0) {
          logger.warn(`[BeeStripe] Invalid minutes on checkout session ${obj.id}`);
          return { handled: true };
        }

        await BeeMinutesService.ensureAccount(orgId);

        const result = await prisma.$transaction(async (tx) => {
          const existing = await tx.beeMinuteLedger.findUnique({
            where: { stripe_checkout_session_id: String(obj.id) },
          });
          if (existing) {
            return { duplicate: true };
          }

          const piId = typeof obj.payment_intent === 'string' ? obj.payment_intent : obj.payment_intent?.id || null;
          await tx.beeMinuteLedger.create({
            data: {
              organization_id: orgId,
              type: 'bulk_add',
              bucket: 'bulk',
              minutes_delta: new Prisma.Decimal(minutes),
              cents_delta: 0,
              actor: 'stripe',
              reason: `Purchased ${minutes} extra minutes (${packId || 'pack'})`,
              stripe_checkout_session_id: String(obj.id),
              stripe_payment_intent_id: piId,
            },
          });

          await tx.beeMinuteAccount.update({
            where: { organization_id: orgId },
            data: {
              bulk_minutes_balance: { increment: new Prisma.Decimal(minutes) },
            },
          });

          await tx.stripeEvent.create({
            data: {
              stripe_event_id: event.id,
              event_type: event.type,
            },
          }).catch(() => {});

          return { duplicate: false };
        });

        // If Stripe saved a payment method via setup_future_usage, capture it for PAYG convenience
        if (typeof obj.payment_intent === 'string' && isStripeConfigured()) {
          try {
            const pi = await getPlatformStripe().paymentIntents.retrieve(obj.payment_intent);
            const pmId = typeof pi.payment_method === 'string' ? pi.payment_method : pi.payment_method?.id;
            const custId = typeof obj.customer === 'string' ? obj.customer : undefined;
            if (pmId) {
              await this.saveOrgDefaultCardFromPaymentMethodId(orgId, custId, pmId);
            }
          } catch {
            // non-fatal
          }
        }

        return { handled: true, duplicate: result.duplicate };
      }

      if (kind === 'bee_card_setup') {
        const setupIntentId =
          typeof obj.setup_intent === 'string' ? obj.setup_intent : obj.setup_intent?.id;
        const custId = typeof obj.customer === 'string' ? obj.customer : undefined;
        if (setupIntentId && isStripeConfigured()) {
          const si = await getPlatformStripe().setupIntents.retrieve(setupIntentId);
          const pmId = typeof si.payment_method === 'string' ? si.payment_method : si.payment_method?.id;
          if (pmId) {
            await this.saveOrgDefaultCardFromPaymentMethodId(orgId, custId, pmId);
          }
        }
        await prisma.stripeEvent.create({
          data: {
            stripe_event_id: event.id,
            event_type: event.type,
          },
        }).catch(() => {});
        return { handled: true };
      }
    }

    if (event.type === 'setup_intent.succeeded' && kind === 'bee_card_setup') {
      const pmId = typeof obj.payment_method === 'string' ? obj.payment_method : obj.payment_method?.id;
      const custId = typeof obj.customer === 'string' ? obj.customer : undefined;
      if (pmId && isStripeConfigured()) {
        await this.saveOrgDefaultCardFromPaymentMethodId(orgId, custId, pmId);
      }
      await prisma.stripeEvent.create({
        data: {
          stripe_event_id: event.id,
          event_type: event.type,
        },
      }).catch(() => {});
      return { handled: true };
    }

    if (event.type === 'payment_intent.payment_failed' && kind === 'bee_payg_settlement') {
      await prisma.beeMinuteAccount.updateMany({
        where: { organization_id: orgId },
        data: { payg_payment_failed: true },
      });
      await prisma.stripeEvent.create({
        data: {
          stripe_event_id: event.id,
          event_type: event.type,
        },
      }).catch(() => {});
      return { handled: true };
    }

    if (event.type === 'payment_intent.succeeded' && kind === 'bee_payg_settlement') {
      await prisma.beeMinuteAccount.updateMany({
        where: { organization_id: orgId, payg_payment_failed: true },
        data: { payg_payment_failed: false },
      });
      await prisma.stripeEvent.create({
        data: {
          stripe_event_id: event.id,
          event_type: event.type,
        },
      }).catch(() => {});
      return { handled: true };
    }

    return { handled: true };
  }
}
