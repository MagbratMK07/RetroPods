import {
  CheckCircle2,
  Clock,
  FileText,
  Package,
  RefreshCw,
  ShoppingCart,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useStore } from '../context/StoreContext';
import { apiRequest } from '../lib/api';
import { formatInr, formatStatusLabel, getPaymentBadgeClasses } from '../lib/format';
import {
  launchGatewayCheckout,
  verifyPaymentWithServer,
  type GatewayPaymentPayload,
} from '../lib/paymentRunner';
import type { Order } from '../types/api';

export function CheckoutStatusPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { clearCart } = useStore();
  const orderNumber = searchParams.get('orderNumber') || '';
  const gatewayOrderId = searchParams.get('order_id') || '';
  const guestToken = searchParams.get('token') || '';

  const [order, setOrder] = useState<Order | null>(null);
  const [statusMessage, setStatusMessage] = useState('Verifying payment with gateway...');
  const [state, setState] = useState<'loading' | 'paid' | 'pending' | 'failed'>('loading');
  const [retrying, setRetrying] = useState(false);

  const loadStatus = useCallback(async () => {
    setState('loading');
    setStatusMessage('Verifying payment with gateway...');
    try {
      let resolvedState: 'paid' | 'pending' | 'failed' | null = null;
      let latestMsg = '';

      if (gatewayOrderId) {
        const verify = await verifyPaymentWithServer(gatewayOrderId);
        if (verify.paid) {
          resolvedState = 'paid';
          latestMsg = 'Payment verified & inventory reserved.';
          await clearCart().catch(() => {});
        } else if (verify.failed) {
          resolvedState = 'failed';
          latestMsg =
            verify.message ||
            'Payment failed or was cancelled before completion. Your cart items have been kept.';
        } else {
          resolvedState = 'pending';
          latestMsg =
            verify.message ||
            'Payment processing at your bank. Please wait a moment and check again.';
        }
      }

      if (orderNumber) {
        const tokenQs = guestToken ? `?token=${encodeURIComponent(guestToken)}` : '';
        const orderRes = await apiRequest<{ order: Order }>(
          `/orders/${encodeURIComponent(orderNumber)}${tokenQs}`
        );
        setOrder(orderRes.order);
        const ps = orderRes.order.paymentStatus;
        if (['ADVANCE_PAID', 'FULLY_PAID', 'COD_BALANCE_PENDING'].includes(ps)) {
          resolvedState = 'paid';
          latestMsg = 'Payment confirmed & order queued for processing.';
        } else if (ps === 'FAILED' || orderRes.order.orderStatus === 'CANCELLED') {
          resolvedState = 'failed';
          latestMsg =
            latestMsg ||
            'Payment failed or was cancelled before completion. No inventory was deducted and your cart was kept.';
        } else if (!resolvedState) {
          resolvedState = 'pending';
          latestMsg = 'Payment processing — waiting for confirmation from Cashfree.';
        }
      }

      setState(resolvedState ?? 'pending');
      setStatusMessage(latestMsg || 'Payment processing.');
    } catch (err) {
      setState('failed');
      setStatusMessage(err instanceof Error ? err.message : 'Unable to verify payment status.');
    }
  }, [gatewayOrderId, orderNumber, guestToken, clearCart]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleRetryPayment = async () => {
    if (!orderNumber) return;
    setRetrying(true);
    try {
      const retryData = await apiRequest<{
        orderNumber: string;
        payment: GatewayPaymentPayload;
      }>('/payments/retry', {
        method: 'POST',
        body: JSON.stringify({
          orderNumber,
          ...(guestToken ? { token: guestToken } : {}),
        }),
      });

      const verifyRes = await launchGatewayCheckout({
        orderNumber: retryData.orderNumber,
        payment: retryData.payment,
        guestAccessToken: guestToken || null,
      });

      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('orderNumber', retryData.orderNumber);
      nextParams.set('order_id', retryData.payment.gatewayOrderId);
      setSearchParams(nextParams, { replace: true });

      if (verifyRes.paid) {
        await clearCart().catch(() => {});
      }
      await loadStatus();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to retry payment.');
    } finally {
      setRetrying(false);
    }
  };

  const tokenQs = guestToken ? `?token=${encodeURIComponent(guestToken)}` : '';

  return (
    <div className="max-w-2xl mx-auto px-4 py-16">
      <div className="rounded-3xl border border-neutral-200 bg-white p-8 shadow-subtle text-center space-y-5">
        {state === 'loading' && <Clock className="w-12 h-12 text-brand-blue mx-auto animate-spin" />}
        {state === 'paid' && <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto" />}
        {state === 'pending' && <Clock className="w-14 h-14 text-amber-500 mx-auto" />}
        {state === 'failed' && <XCircle className="w-14 h-14 text-red-600 mx-auto" />}

        <div>
          <p className="text-xs font-mono uppercase tracking-widest text-neutral-500">
            Order {orderNumber || 'Status'}
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-brand-black">
            {state === 'paid'
              ? 'Order Confirmed'
              : state === 'pending'
                ? 'Payment processing'
                : state === 'failed'
                  ? 'Payment Failed'
                  : 'Confirming Payment...'}
          </h1>
          <p className="mt-2 text-sm text-neutral-600">{statusMessage}</p>
        </div>

        {order && (
          <div className="text-left rounded-2xl bg-[#FBFBFD] border border-neutral-200 p-5 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-neutral-500">Order Status</span>
              <span className="font-semibold">{formatStatusLabel(order.orderStatus)}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-neutral-500">Payment Status</span>
              <span
                className={`px-2.5 py-0.5 rounded-full font-semibold ${getPaymentBadgeClasses(
                  order.paymentStatus
                )}`}
              >
                {order.paymentStatus === 'PENDING'
                  ? 'Payment processing'
                  : formatStatusLabel(order.paymentStatus)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-500">Online Paid</span>
              <span className="font-semibold">{formatInr(order.onlinePaidInr)}</span>
            </div>
            {order.codRemainingInr > 0 && state === 'paid' && (
              <div className="flex justify-between text-brand-orange font-semibold">
                <span>Remaining COD at Delivery</span>
                <span>{formatInr(order.codRemainingInr)}</span>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          {state === 'failed' && orderNumber && (
            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetryPayment()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-brand-blue hover:bg-brand-blue-dark text-white text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
              {retrying ? 'Opening Payment...' : 'Retry payment'}
            </button>
          )}

          {state === 'pending' && (
            <button
              type="button"
              onClick={() => void loadStatus()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold"
            >
              <RefreshCw className="w-4 h-4" /> Refresh Payment Status
            </button>
          )}

          {state === 'failed' && (
            <Link
              to="/cart"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white border border-neutral-300 text-brand-black text-xs font-semibold"
            >
              <ShoppingCart className="w-4 h-4" /> Back to Cart
            </Link>
          )}

          {state === 'paid' && orderNumber && (
            <>
              <Link
                to={`/track/${encodeURIComponent(orderNumber)}${tokenQs}`}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-brand-blue text-white text-xs font-semibold"
              >
                <Package className="w-4 h-4" /> Track Order
              </Link>
              <Link
                to={`/receipt/${encodeURIComponent(orderNumber)}${tokenQs}`}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white border border-neutral-300 text-brand-black text-xs font-semibold"
              >
                <FileText className="w-4 h-4" /> View Order Receipt
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
