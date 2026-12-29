import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { prisma } from '../../db/prisma.js';
import { getPaymentGateway } from '../../integrations/payments/gatewayFactory.js';
import type { GatewayProviderName } from '../../integrations/payments/types.js';
import { optionalCustomerAuth } from '../../middleware/auth.js';
import { getHttpsRequestOrigin, validateBody } from '../../middleware/security.js';
import { BadRequestError, NotFoundError, UnauthorizedError, asyncHandler } from '../../utils/errors.js';
import {
  captureVerifiedPayment,
  recordFailedPayment,
  retryOrderPayment,
} from '../checkout/checkout.service.js';
import { reconcileStalePendingOrders } from './reconcile.service.js';

export const paymentsRouter = Router();

const verifySchema = z.object({
  gatewayOrderId: z.string().min(3),
  gatewayPaymentId: z.string().optional(),
  signature: z.string().optional(),
});

// Never trusts frontend success claims alone: always verifies HMAC signature & server-to-server gateway state
paymentsRouter.post(
  '/verify',
  validateBody(verifySchema),
  asyncHandler(async (req, res) => {
    const { gatewayOrderId, gatewayPaymentId, signature } = req.body as z.infer<typeof verifySchema>;
    const tx = await prisma.paymentTransaction.findUnique({
      where: { gatewayOrderId },
      include: { order: true },
    });
    if (!tx) {
      throw new NotFoundError('Payment transaction not found.');
    }

    if (tx.status === 'CAPTURED') {
      return res.json({
        success: true,
        data: {
          alreadyProcessed: true,
          verified: true,
          paid: true,
          orderNumber: tx.order.orderNumber,
          orderStatus: tx.order.orderStatus,
          paymentStatus: tx.order.paymentStatus,
        },
      });
    }

    const gateway = getPaymentGateway(tx.provider as GatewayProviderName);
    const verification = await gateway.verifyCallback({
      gatewayOrderId,
      gatewayPaymentId,
      signature,
    });

    if (!verification.verified) {
      throw new UnauthorizedError(
        `Payment verification failed (${verification.statusText}).`,
        'PAYMENT_VERIFICATION_FAILED'
      );
    }

    if (verification.failed) {
      await recordFailedPayment(gatewayOrderId, verification.statusText);
      const updatedOrder = await prisma.order.findUnique({
        where: { id: tx.orderId },
        select: { orderNumber: true, orderStatus: true, paymentStatus: true },
      });
      return res.json({
        success: true,
        data: {
          verified: true,
          paid: false,
          pending: false,
          failed: true,
          statusText: verification.statusText,
          orderNumber: updatedOrder?.orderNumber ?? tx.order.orderNumber,
          orderStatus: updatedOrder?.orderStatus ?? tx.order.orderStatus,
          paymentStatus: updatedOrder?.paymentStatus ?? 'FAILED',
          message: 'Payment failed or was cancelled before completion. No inventory was deducted.',
        },
      });
    }

    if (verification.pending || !verification.paid) {
      return res.status(202).json({
        success: true,
        data: {
          verified: true,
          paid: false,
          pending: true,
          failed: false,
          statusText: verification.statusText,
          orderNumber: tx.order.orderNumber,
          orderStatus: tx.order.orderStatus,
          paymentStatus: tx.order.paymentStatus,
          message: 'Payment processing at your bank. Waiting for final confirmation.',
        },
      });
    }

    const captured = await captureVerifiedPayment({
      gatewayOrderId,
      gatewayPaymentId: verification.gatewayPaymentId,
      verifiedAmountInr: verification.amountInr,
      signatureVerified: true,
      webhookVerified: false,
      rawSummary: verification.rawSummary,
    });

        res.json({
      success: true,
      data: {
        alreadyProcessed: captured.alreadyProcessed,
        verified: true,
        paid: true,
        pending: false,
        failed: false,
        orderNumber: captured.order.orderNumber,
        orderStatus: captured.order.orderStatus,
        paymentStatus: captured.order.paymentStatus,
      },
    });
  })
);

// Reconciles gateway status when user exits checkout (Back button / tab close / popup dismiss)
paymentsRouter.post(
  '/check-exit',
  validateBody(z.object({ gatewayOrderId: z.string().min(3) })),
  asyncHandler(async (req, res) => {
    const { gatewayOrderId } = req.body as { gatewayOrderId: string };
    const tx = await prisma.paymentTransaction.findUnique({
      where: { gatewayOrderId },
      include: { order: true },
    });
    if (!tx) {
      return res.json({ success: true, data: { ignored: true } });
    }
    if (tx.status === 'CAPTURED') {
      return res.json({
        success: true,
        data: { paid: true, pending: false, failed: false, orderNumber: tx.order.orderNumber },
      });
    }

    const gateway = getPaymentGateway(tx.provider as GatewayProviderName);
    const verification = await gateway.verifyCallback({ gatewayOrderId });
    if (!verification.verified) {
      return res.status(202).json({
        success: true,
        data: { verified: false, paid: false, pending: true, failed: false },
      });
    }

    if (verification.paid) {
      const captured = await captureVerifiedPayment({
        gatewayOrderId,
        gatewayPaymentId: verification.gatewayPaymentId,
        verifiedAmountInr: verification.amountInr,
        signatureVerified: true,
        webhookVerified: false,
        rawSummary: verification.rawSummary,
      });
      return res.json({
        success: true,
        data: {
          verified: true,
          paid: true,
          pending: false,
          failed: false,
          orderNumber: captured.order.orderNumber,
        },
      });
    }

    if (verification.pending) {
      return res.status(202).json({
        success: true,
        data: {
          verified: true,
          paid: false,
          pending: true,
          failed: false,
          orderNumber: tx.order.orderNumber,
        },
      });
    }

    await recordFailedPayment(gatewayOrderId, `Checkout exit check: ${verification.statusText}`);
    return res.json({
      success: true,
      data: {
        verified: true,
        paid: false,
        pending: false,
        failed: true,
        orderNumber: tx.order.orderNumber,
        paymentStatus: 'FAILED',
      },
    });
  })
);

paymentsRouter.post(
  '/retry',
  optionalCustomerAuth,
  validateBody(
    z.object({
      orderNumber: z.string().min(4).max(60),
      token: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { orderNumber, token } = req.body as { orderNumber: string; token?: string };
    const result = await retryOrderPayment({
      orderNumber,
      userId: req.customer?.id,
      guestToken: token,
      publicOrigin: getHttpsRequestOrigin(req) ?? undefined,
    });
    res.json({ success: true, data: result });
  })
);

paymentsRouter.post(
  '/reconcile-stale',
  asyncHandler(async (req, res) => {
    if (env.CRON_SECRET) {
      const expectedAuth = `Bearer ${env.CRON_SECRET}`;
      if (req.headers.authorization !== expectedAuth) {
        throw new UnauthorizedError('Unauthorized scheduled reconciliation call.', 'CRON_UNAUTHORIZED');
      }
    } else if (req.headers['x-vercel-cron'] !== '1') {
      throw new UnauthorizedError('CRON_SECRET must be configured for reconciliation calls.', 'CRON_UNAUTHORIZED');
    }

    const summary = await reconcileStalePendingOrders(15);
    res.json({ success: true, data: summary });
  })
);

paymentsRouter.post(
  '/webhook/:provider',
  asyncHandler(async (req, res) => {
    const providerParam = req.params.provider?.toLowerCase();
    if (providerParam !== 'cashfree' && providerParam !== 'razorpay') {
      throw new BadRequestError('Unsupported payment webhook provider.');
    }
    const provider = providerParam as GatewayProviderName;
    const gateway = getPaymentGateway(provider);
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));

    const event = gateway.verifyWebhook(rawBody, req.headers);
    if (!event.signatureValid) {
      logger.warn('Rejected payment webhook with invalid HMAC signature', { provider });
      throw new UnauthorizedError('Invalid webhook signature.', 'INVALID_WEBHOOK_SIGNATURE');
    }

    if (event.eventType === 'PAYMENT_CAPTURED' && event.gatewayOrderId) {
      await captureVerifiedPayment({
        gatewayOrderId: event.gatewayOrderId,
        gatewayPaymentId: event.gatewayPaymentId,
        verifiedAmountInr: event.amountInr,
        signatureVerified: true,
        webhookVerified: true,
        rawSummary: event.rawSummary,
      });
    } else if (event.eventType === 'PAYMENT_FAILED' && event.gatewayOrderId) {
      await recordFailedPayment(event.gatewayOrderId, 'Gateway webhook reported failure');
    } else if (event.eventType === 'REFUND_PROCESSED') {
      if (event.gatewayOrderId || event.gatewayPaymentId) {
        const tx = await prisma.paymentTransaction.findFirst({
          where: event.gatewayOrderId
            ? { gatewayOrderId: event.gatewayOrderId }
            : { gatewayPaymentId: event.gatewayPaymentId },
        });
        if (tx) {
          await prisma.$transaction([
            prisma.paymentTransaction.update({
              where: { id: tx.id },
              data: {
                status: 'REFUNDED',
                refundId: event.refundId ?? tx.refundId,
                refundAmountInr: event.amountInr ?? tx.amountInr,
              },
            }),
            prisma.order.update({
              where: { id: tx.orderId },
              data: {
                paymentStatus: 'REFUNDED',
                refundedAmountInr: event.amountInr ?? tx.amountInr,
              },
            }),
          ]);
        }
      }
    }

    res.json({ success: true, received: true });
  })
);
