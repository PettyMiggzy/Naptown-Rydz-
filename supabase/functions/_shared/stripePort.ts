import type Stripe from 'npm:stripe@17';
import type { DbPort, StripePort } from './payments.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export function stripePort(stripe: Stripe): StripePort {
  return {
    createPaymentIntent: (params, idempotencyKey) =>
      stripe.paymentIntents.create(params as unknown as Stripe.PaymentIntentCreateParams, { idempotencyKey }),
    capturePaymentIntent: (id, params, idempotencyKey) =>
      stripe.paymentIntents.capture(id, params as unknown as Stripe.PaymentIntentCaptureParams, { idempotencyKey }),
    cancelPaymentIntent: (id, idempotencyKey) => stripe.paymentIntents.cancel(id, {}, { idempotencyKey }),
    retrievePaymentIntent: (id) => stripe.paymentIntents.retrieve(id),
    createTransfer: (params, idempotencyKey) =>
      stripe.transfers.create(params as unknown as Stripe.TransferCreateParams, { idempotencyKey }),
  };
}

export function dbPort(client: SupabaseClient): DbPort {
  return {
    async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
      const { data, error } = await client.rpc(fn, args);
      if (error) throw new Error(`${fn}: ${error.message}`);
      return data as T;
    },
  };
}
