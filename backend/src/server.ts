import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { prisma } from './db/prisma.js';
import { reconcileStalePendingOrders } from './modules/payments/reconcile.service.js';

const app = createApp();

let reconcileTimer: NodeJS.Timeout | null = null;

const server = app.listen(env.PORT, () => {
  logger.info(`RetroPods API server running on http://localhost:${env.PORT}`, {
    env: env.NODE_ENV,
    paymentProvider: env.PAYMENT_GATEWAY_PROVIDER,
    paymentEnv: env.PAYMENT_ENV,
  });

  // Periodically check orders stuck in PENDING > 15m in long-running Node processes
  if (env.NODE_ENV !== 'test' && process.env.VERCEL !== '1') {
    reconcileTimer = setInterval(() => {
      reconcileStalePendingOrders(15).catch((err) => {
        logger.warn('Scheduled pending-order reconciliation failed', {
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      });
    }, 5 * 60 * 1000);
    reconcileTimer.unref();
  }
});

async function gracefulShutdown(signal: string) {
  logger.info(`Received ${signal}; closing RetroPods server...`);
  if (reconcileTimer) clearInterval(reconcileTimer);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
