import { apiRequest } from './api';

export interface GatewayPaymentPayload {
  provider: 'cashfree' | 'razorpay';
  environment: 'sandbox' | 'live';
  gatewayOrderId: string;
  paymentSessionId?: string;
  publicKeyId?: string;
  amountInr: number;
  amountSubunit: number;
  currency: 'INR';
}

export interface PaymentVerificationResponse {
  alreadyProcessed?: boolean;
  verified: boolean;
  paid: boolean;
  pending?: boolean;
  failed?: boolean;
  statusText?: string;
  orderNumber: string;
  orderStatus?: string;
  paymentStatus?: string;
  message?: string;
}

export interface ActivePaymentAttempt {
  gatewayOrderId: string;
  orderNumber: string;
  guestAccessToken?: string | null;
}

const ACTIVE_ATTEMPT_KEY = 'rp_active_payment_attempt';

declare global {
  interface Window {
    Cashfree?: (opts: { mode: 'sandbox' | 'production' }) => {
      checkout: (opts: { paymentSessionId: string; redirectTarget: string }) => Promise<unknown>;
    };
    Razorpay?: new (opts: Record<string, unknown>) => {
      open: () => void;
    };
  }
}

export function loadExternalScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load payment SDK: ${src}`));
    document.body.appendChild(s);
  });
}

export function getActivePaymentAttempt(): ActivePaymentAttempt | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_ATTEMPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActivePaymentAttempt>;
    if (!parsed.gatewayOrderId || !parsed.orderNumber) return null;
    return {
      gatewayOrderId: parsed.gatewayOrderId,
      orderNumber: parsed.orderNumber,
      guestAccessToken: parsed.guestAccessToken ?? null,
    };
  } catch {
    return null;
  }
}

export function clearActivePaymentAttempt(): void {
  try {
    sessionStorage.removeItem(ACTIVE_ATTEMPT_KEY);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function sendExitCheckBeacon(gatewayOrderId: string): void {
  const apiBase = import.meta.env.VITE_API_BASE_URL || '/api';
  const url = `${apiBase}/payments/check-exit`;
  const payload = JSON.stringify({ gatewayOrderId });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      credentials: 'include',
    });
  } catch {
    // Best-effort exit notification
  }
}

export function verifyPaymentWithServer(
  gatewayOrderId: string,
  extra?: { gatewayPaymentId?: string; signature?: string }
): Promise<PaymentVerificationResponse> {
  return apiRequest<PaymentVerificationResponse>('/payments/verify', {
    method: 'POST',
    body: JSON.stringify({
      gatewayOrderId,
      ...(extra?.gatewayPaymentId ? { gatewayPaymentId: extra.gatewayPaymentId } : {}),
      ...(extra?.signature ? { signature: extra.signature } : {}),
    }),
  });
}

/**
 * Opens the configured Cashfree or Razorpay modal, monitors Back-button / tab-close exits
 * with keepalive/sendBeacon verification against the server, and returns the verified
 * server-side outcome (`paid`, `pending`, or `failed`).
 */
export async function launchGatewayCheckout(params: {
  orderNumber: string;
  payment: GatewayPaymentPayload;
  guestAccessToken?: string | null;
  prefill?: { name: string; email: string; phone: string };
}): Promise<PaymentVerificationResponse> {
  const { orderNumber, payment, guestAccessToken, prefill } = params;

  try {
    sessionStorage.setItem(
      ACTIVE_ATTEMPT_KEY,
      JSON.stringify({
        gatewayOrderId: payment.gatewayOrderId,
        orderNumber,
        guestAccessToken: guestAccessToken ?? null,
      })
    );
  } catch {
    // Non-fatal
  }

  let finished = false;
  const notifyExitOnce = () => {
    if (finished) return;
    sendExitCheckBeacon(payment.gatewayOrderId);
  };

  window.addEventListener('pagehide', notifyExitOnce);
  window.addEventListener('popstate', notifyExitOnce);

  try {
    if (payment.provider === 'cashfree') {
      await loadExternalScript('https://sdk.cashfree.com/js/v3/cashfree.js');
      if (!window.Cashfree || !payment.paymentSessionId) {
        throw new Error('Cashfree checkout session did not initialize.');
      }
      const cf = window.Cashfree({
        mode: payment.environment === 'live' ? 'production' : 'sandbox',
      });
      await cf.checkout({
        paymentSessionId: payment.paymentSessionId,
        redirectTarget: '_modal',
      });
      finished = true;
      return await verifyPaymentWithServer(payment.gatewayOrderId);
    }

    await loadExternalScript('https://checkout.razorpay.com/v1/checkout.js');
    if (!window.Razorpay || !payment.publicKeyId) {
      throw new Error('Razorpay Checkout SDK failed to initialize.');
    }

    return await new Promise<PaymentVerificationResponse>((resolve, reject) => {
      const rzp = new window.Razorpay!({
        key: payment.publicKeyId,
        amount: payment.amountSubunit,
        currency: 'INR',
        name: 'RetroPods',
        description: `Order ${orderNumber}`,
        order_id: payment.gatewayOrderId,
        prefill: prefill
          ? { name: prefill.name, email: prefill.email, contact: prefill.phone }
          : undefined,
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          finished = true;
          try {
            const verified = await verifyPaymentWithServer(response.razorpay_order_id, {
              gatewayPaymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
            });
            resolve(verified);
          } catch (err) {
            reject(err);
          }
        },
        modal: {
          ondismiss: async () => {
            finished = true;
            try {
              const verified = await verifyPaymentWithServer(payment.gatewayOrderId);
              resolve(verified);
            } catch (err) {
              reject(err);
            }
          },
        },
        theme: { color: '#0071E3' },
      });
      rzp.open();
    });
  } finally {
    finished = true;
    window.removeEventListener('pagehide', notifyExitOnce);
    window.removeEventListener('popstate', notifyExitOnce);
    clearActivePaymentAttempt();
  }
}
