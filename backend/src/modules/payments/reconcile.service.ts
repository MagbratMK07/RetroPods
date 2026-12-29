import { logger } from '../../config/logger.js';
import { prisma } from '../../db/prisma.js';
import { getPaymentGateway } from '../../integrations/payments/gatewayFactory.js';
import type { GatewayProviderName } from '../../integrations/payments/types.js';
import { captureVerifiedPayment, recordFailedPayment } from '../checkout/checkout.service.js';

export interface ReconcileSummary {
  checked: number;
  markedPaid: number;
  markedFailed: number;
  stillPending: number;
  skippedUnverified: number;
  errors: number;
}

/**
 * Rechecks orders left in PENDING paymentStatus beyond cutoffMinutes (default 15m)
 * directly against the active payment gateway so dropped popups, Back navigation,
 * and closed tabs never leave stale "Pending" orders behind.
 */
export async function reconcileStalePendingOrders(cutoffMinutes = 15): Promise<ReconcileSummary> {
  const cutoff = new Date(Date.now() - Math.max(0, cutoffMinutes) * 60 * 1000);
  const staleOrders = await prisma.order.findMany({
    where: {
      paymentStatus: 'PENDING',
      createdAt: { lte: cutoff },
    },
    include: {
      payments: {
        orderBy: { createdAt: 'desc' },
      },
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });

  const summary: ReconcileSummary = {
    checked: staleOrders.length,
    markedPaid: 0,
    markedFailed: 0,
    stillPending: 0,
    skippedUnverified: 0,
    errors: 0,
  };

  for (const order of staleOrders) {
    try {
      const latestTx = order.payments[0];
      if (!latestTx || !latestTx.gatewayOrderId) {
        await prisma.order.update({
          where: { id: order.id },
          data: {
            paymentStatus: 'FAILED',
            timelineEvents: {
              create: {
                status: order.orderStatus,
                title: 'Payment Failed (Timeout)',
                description:
                  'No payment session was completed within 15 minutes; marked Failed automatically.',
                createdBy: 'SYSTEM',
              },
            },
          },
        });
        summary.markedFailed += 1;
        continue;
      }

      const gatewayOrderId = latestTx.gatewayOrderId;
      const gateway = getPaymentGateway(latestTx.provider as GatewayProviderName);
      if (!gateway.isConfigured()) {
        summary.skippedUnverified += 1;
        continue;
      }

      const verification = await gateway.verifyCallback({
        gatewayOrderId,
        gatewayPaymentId: latestTx.gatewayPaymentId ?? undefined,
      });

      if (!verification.verified) {
        summary.skippedUnverified += 1;
        continue;
      }

      if (verification.paid) {
        const res = await captureVerifiedPayment({
          gatewayOrderId,
          gatewayPaymentId: verification.gatewayPaymentId,
          verifiedAmountInr: verification.amountInr,
          signatureVerified: true,
          webhookVerified: false,
          rawSummary: verification.rawSummary,
        });
        if (!res.alreadyProcessed) {
          summary.markedPaid += 1;
        }
      } else if (verification.pending) {
        summary.stillPending += 1;
      } else {
        await recordFailedPayment(
          gatewayOrderId,
          `Reconciliation check (${cutoffMinutes}m+): ${verification.statusText}`
        );
        summary.markedFailed += 1;
      }
    } catch (err) {
      summary.errors += 1;
      logger.warn('Failed to reconcile stale pending order', {
        orderNumber: order.orderNumber,
        error: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  return summary;
}
