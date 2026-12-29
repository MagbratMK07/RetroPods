import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { prisma } from '../../db/prisma.js';
import { dispatchOrderNotifications } from '../../integrations/notifications/notification.dispatcher.js';
import { getPaymentGateway } from '../../integrations/payments/gatewayFactory.js';
import type { GatewayProviderName } from '../../integrations/payments/types.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from '../../utils/errors.js';
import {
  calculateOrderTotals,
  getEffectiveVariantPrice,
  type PaymentMethodType,
  validateDeliveryCoverage,
} from '../../utils/pricing.js';
import { generateOrderNumber, normalizeIndianPhone } from '../../utils/slug.js';

export class OversellError extends Error {
  constructor(public readonly sku: string) {
    super(`Insufficient stock for SKU ${sku}`);
  }
}

export function hashGuestToken(rawToken: string): string {
  return crypto.createHmac('sha256', env.OTP_HMAC_SECRET).update(rawToken).digest('hex');
}

export interface CheckoutLineInput {
  variantId: string;
  quantity: number;
}

export async function validateAndPriceLines(
  lines: CheckoutLineInput[],
  paymentMethod: PaymentMethodType
) {
  if (lines.length === 0) {
    throw new BadRequestError('Your checkout items list is empty.', 'EMPTY_CHECKOUT');
  }

  // Merge duplicate variantIds safely
  const mergedMap = new Map<string, number>();
  for (const l of lines) {
    mergedMap.set(l.variantId, (mergedMap.get(l.variantId) ?? 0) + l.quantity);
  }
  const mergedLines = Array.from(mergedMap.entries()).map(([variantId, quantity]) => ({
    variantId,
    quantity,
  }));

  const variantIds = mergedLines.map((l) => l.variantId);
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: variantIds } },
    include: {
      product: {
        include: {
          category: { select: { name: true } },
          images: { orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }] },
        },
      },
    },
  });

  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const settings = await prisma.storeSettings.findUnique({ where: { id: 'default' } });
  if (!settings) {
    throw new Error('Store settings missing. Run database seed.');
  }

  const resolvedItems = mergedLines.map((line) => {
    const v = variantMap.get(line.variantId);
    if (!v || !v.isActive || v.product.status !== 'PUBLISHED') {
      throw new NotFoundError('One or more selected items are no longer available.');
    }
    if (v.stock <= 0) {
      throw new BadRequestError(
        `${v.product.name} (${v.storageCapacity} ${v.color}) is OUT OF STOCK.`,
        'OUT_OF_STOCK'
      );
    }
    if (line.quantity > v.stock) {
      throw new BadRequestError(
        `Only ${v.stock} unit(s) available for ${v.product.name} (${v.storageCapacity} ${v.color}).`,
        'INSUFFICIENT_STOCK'
      );
    }
    const unitPriceInr = getEffectiveVariantPrice(v);
    return {
      variant: v,
      quantity: line.quantity,
      unitPriceInr,
      lineTotalInr: unitPriceInr * line.quantity,
    };
  });

  const pricing = calculateOrderTotals(
    resolvedItems.map((i) => ({ unitPriceInr: i.unitPriceInr, quantity: i.quantity })),
    paymentMethod,
    settings
  );

  return { resolvedItems, pricing, settings };
}

export interface InitiateCheckoutInput {
  userId?: string;
  idempotencyKey: string;
  source: 'CART' | 'BUY_NOW';
  items: CheckoutLineInput[];
  paymentMethod: PaymentMethodType;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingLine1: string;
  shippingLine2?: string | null;
  shippingLandmark?: string | null;
  shippingCity: string;
  shippingState: string;
  shippingPinCode: string;
  acceptedNoReturnPolicy: boolean;
  notes?: string | null;
  preferredProvider?: GatewayProviderName;
  publicOrigin?: string;
}

export async function initiateCheckout(input: InitiateCheckoutInput) {
  if (!input.acceptedNoReturnPolicy) {
    throw new BadRequestError(
      'You must acknowledge the No-Return Policy and product condition terms before checkout.',
      'POLICY_ACCEPTANCE_REQUIRED'
    );
  }

  // Idempotency check: prevent duplicate orders for the same checkout submission
  const existingOrder = await prisma.order.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    include: {
      items: true,
      payments: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });

  if (existingOrder) {
    const latestPay = existingOrder.payments[0];
    if (latestPay) {
      return {
        reusedIdempotentOrder: true,
        order: existingOrder,
        payment: {
          provider: latestPay.provider,
          environment: latestPay.environment,
          gatewayOrderId: latestPay.gatewayOrderId,
          paymentSessionId: latestPay.gatewaySessionId,
          publicKeyId:
            latestPay.provider === 'razorpay' ? env.RAZORPAY_KEY_ID || undefined : undefined,
          amountInr: latestPay.amountInr,
          amountSubunit: latestPay.amountInr * 100,
          currency: 'INR',
        },
        guestAccessToken: null,
      };
    }
    // Previous initialization failed before a payment session existed; release key so retry succeeds
    await prisma.order.update({
      where: { id: existingOrder.id },
      data: { idempotencyKey: `${existingOrder.idempotencyKey}__stale_${Date.now()}` },
    });
  }

  const { resolvedItems, pricing, settings } = await validateAndPriceLines(
    input.items,
    input.paymentMethod
  );

  const coverage = validateDeliveryCoverage(
    input.shippingState,
    input.shippingPinCode,
    settings
  );
  if (!coverage.eligible) {
    throw new BadRequestError(coverage.message, coverage.reasonCode);
  }

  const providerName = input.preferredProvider ?? env.PAYMENT_GATEWAY_PROVIDER;
  const gateway = getPaymentGateway(providerName);

  // Verify gateway configuration BEFORE creating a permanent order
  if (!gateway.isConfigured()) {
    // Calling createOrder or checking isConfigured throws ServiceUnavailableError cleanly
    throw new ConflictError(
      `Active payment gateway (${gateway.provider}) credentials are not configured in environment variables yet. Configure ${gateway.provider.toUpperCase()} sandbox keys in backend/.env to process payments.`,
      'PAYMENT_GATEWAY_NOT_CONFIGURED'
    );
  }

  const orderNumber = generateOrderNumber();
  const normalizedPhone = normalizeIndianPhone(input.customerPhone);
  const rawGuestToken = input.userId ? null : crypto.randomBytes(24).toString('hex');
  const guestTokenHash = rawGuestToken ? hashGuestToken(rawGuestToken) : null;

  const gstApplied =
    settings.gstConfigured && Boolean(settings.gstin && settings.gstin.trim().length === 15);

  const createdOrder = await prisma.order.create({
    data: {
      orderNumber,
      userId: input.userId ?? null,
      guestAccessTokenHash: guestTokenHash,
      idempotencyKey: input.idempotencyKey,
      customerName: input.customerName.trim(),
      customerEmail: input.customerEmail.trim().toLowerCase(),
      customerPhone: normalizedPhone,
      shippingLine1: input.shippingLine1.trim(),
      shippingLine2: input.shippingLine2?.trim() || null,
      shippingLandmark: input.shippingLandmark?.trim() || null,
      shippingCity: input.shippingCity.trim(),
      shippingState: coverage.normalizedState,
      shippingPinCode: coverage.pinCode,
      paymentMethod: input.paymentMethod,
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      subtotalInr: pricing.subtotalInr,
      onlineDiscountInr: pricing.onlineDiscountInr,
      shippingFeeInr: pricing.shippingFeeInr,
      totalAmountInr: pricing.totalAmountInr,
      codAdvanceInr: pricing.codAdvanceInr,
      codRemainingInr: pricing.codRemainingInr,
      onlinePayableInr: pricing.onlinePayableInr,
      onlinePaidInr: 0,
      acceptedNoReturnPolicy: true,
      policyAcceptedAt: new Date(),
      gstApplied,
      gstinUsed: gstApplied ? settings.gstin : null,
      receiptTitle: gstApplied ? 'TAX INVOICE' : 'ORDER RECEIPT',
      source: input.source,
      notes: input.notes?.trim() || null,
      items: {
        create: resolvedItems.map((row) => ({
          productId: row.variant.productId,
          variantId: row.variant.id,
          productNameSnapshot: row.variant.product.name,
          categoryNameSnapshot: row.variant.product.category.name,
          generationSnapshot: row.variant.product.generation,
          skuSnapshot: row.variant.sku,
          conditionSnapshot: row.variant.condition,
          storageSnapshot: row.variant.storageCapacity,
          colorSnapshot: row.variant.color,
          batteryHealthPctSnapshot: row.variant.batteryHealthPct,
          cosmeticConditionSnapshot: row.variant.cosmeticCondition,
          defectsSnapshot: row.variant.defectsOrIssues,
          functionalSnapshot: row.variant.functionalCondition,
          warrantySnapshot: row.variant.product.warrantyDuration,
          imageUrlSnapshot: row.variant.product.images[0]?.url ?? null,
          unitPriceInr: row.unitPriceInr,
          quantity: row.quantity,
          lineTotalInr: row.lineTotalInr,
        })),
      },
      timelineEvents: {
        create: {
          status: 'PENDING',
          title: 'Order Placed',
          description:
            input.paymentMethod === 'COD'
              ? `Order created with COD. ₹${pricing.codAdvanceInr} online advance pending verification.`
              : `Order created with Full Online Payment (₹${pricing.onlineDiscountInr} product discount applied).`,
          createdBy: input.userId ? 'CUSTOMER' : 'SYSTEM',
        },
      },
    },
    include: { items: true },
  });

  const purpose = input.paymentMethod === 'COD' ? 'COD_ADVANCE' : 'FULL_PAYMENT';
  const resolvedAppUrl = input.publicOrigin?.startsWith('https://')
    ? input.publicOrigin
    : env.APP_URL;
  const resolvedBackendUrl = input.publicOrigin?.startsWith('https://')
    ? input.publicOrigin
    : env.BACKEND_URL;

  let gatewayOrder;
  try {
    gatewayOrder = await gateway.createOrder({
      internalOrderId: createdOrder.id,
      orderNumber: createdOrder.orderNumber,
      amountInr: pricing.onlinePayableInr,
      purpose,
      customer: {
        id: input.userId ?? `guest_${createdOrder.orderNumber}`,
        name: createdOrder.customerName,
        email: createdOrder.customerEmail,
        phone: createdOrder.customerPhone,
      },
      returnUrl: `${resolvedAppUrl}/checkout/status?orderNumber=${encodeURIComponent(
        createdOrder.orderNumber
      )}${rawGuestToken ? `&token=${encodeURIComponent(rawGuestToken)}` : ''}`,
      notifyUrl: `${resolvedBackendUrl}/api/payments/webhook/${gateway.provider}`,
    });
  } catch (err) {
    // Cleanly mark transaction failed and free idempotencyKey so customer can retry; stock was never decremented!
    await prisma.order.update({
      where: { id: createdOrder.id },
      data: {
        orderStatus: 'CANCELLED',
        cancelledAt: new Date(),
        idempotencyKey: `${createdOrder.idempotencyKey}__failed_${Date.now()}`,
        timelineEvents: {
          create: {
            status: 'CANCELLED',
            title: 'Payment Session Initialization Failed',
            description: err instanceof Error ? err.message : 'Payment gateway error',
            createdBy: 'SYSTEM',
          },
        },
      },
    });
    throw err;
  }

  await prisma.paymentTransaction.create({
    data: {
      orderId: createdOrder.id,
      provider: gatewayOrder.provider,
      environment: gatewayOrder.environment,
      gatewayOrderId: gatewayOrder.gatewayOrderId,
      gatewaySessionId: gatewayOrder.paymentSessionId ?? null,
      amountInr: gatewayOrder.amountInr,
      currency: 'INR',
      purpose,
      status: 'CREATED',
    },
  });

  // Notify asynchronously without blocking response
  dispatchOrderNotifications('ORDER_CREATED', createdOrder).catch(() => {});

  return {
    reusedIdempotentOrder: false,
    order: createdOrder,
    payment: gatewayOrder,
    guestAccessToken: rawGuestToken,
  };
}

export async function captureVerifiedPayment(params: {
  gatewayOrderId: string;
  gatewayPaymentId?: string;
  verifiedAmountInr?: number;
  signatureVerified: boolean;
  webhookVerified: boolean;
  rawSummary?: Record<string, unknown>;
}) {
  const result = await (async () => {
    try {
      return await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        const paymentTx = await tx.paymentTransaction.findUnique({
          where: { gatewayOrderId: params.gatewayOrderId },
          include: {
            order: {
              include: { items: true },
            },
          },
        });

        if (!paymentTx) {
          throw new NotFoundError('Payment transaction not found for gateway order.');
        }

        // Idempotent guard: already captured or payment already completed on the order
        if (paymentTx.status === 'CAPTURED') {
          return {
            alreadyProcessed: true,
            oversold: false,
            order: paymentTx.order,
            paymentTx,
          };
        }

        if (
          params.verifiedAmountInr !== undefined &&
          params.verifiedAmountInr !== paymentTx.amountInr
        ) {
          throw new BadRequestError(
            `Payment amount mismatch (expected ₹${paymentTx.amountInr}, received ₹${params.verifiedAmountInr}).`,
            'PAYMENT_AMOUNT_MISMATCH'
          );
        }

        // Only skip if order was explicitly cancelled by admin/customer AFTER payment, not merely a previously FAILED attempt recovering via late webhook
        if (paymentTx.order.orderStatus === 'CANCELLED' && paymentTx.order.paymentStatus !== 'FAILED') {
          return {
            alreadyProcessed: true,
            oversold: false,
            order: paymentTx.order,
            paymentTx,
          };
        }

        // Atomic stock deduction ONLY on verified payment capture
        if (!paymentTx.order.stockDeducted) {
          for (const item of paymentTx.order.items) {
            if (!item.variantId) {
              throw new OversellError(item.skuSnapshot);
            }
            const dec = await tx.productVariant.updateMany({
              where: {
                id: item.variantId,
                isActive: true,
                stock: { gte: item.quantity },
              },
              data: {
                stock: { decrement: item.quantity },
              },
            });
            if (dec.count === 0) {
              throw new OversellError(item.skuSnapshot);
            }
            if (item.productId) {
              await tx.product.update({
                where: { id: item.productId },
                data: { salesCount: { increment: item.quantity } },
              });
            }
          }
        }

        const wasPreviouslyFailed =
          paymentTx.status === 'FAILED' || paymentTx.order.paymentStatus === 'FAILED';

        const updatedPaymentTx = await tx.paymentTransaction.update({
          where: { id: paymentTx.id },
          data: {
            status: 'CAPTURED',
            gatewayPaymentId: params.gatewayPaymentId ?? paymentTx.gatewayPaymentId,
            signatureVerified: paymentTx.signatureVerified || params.signatureVerified,
            webhookVerified: paymentTx.webhookVerified || params.webhookVerified,
            gatewayResponseJson: params.rawSummary ? JSON.stringify(params.rawSummary) : null,
            paidAt: new Date(),
          },
        });

        const nextPaymentStatus =
          paymentTx.order.paymentMethod === 'COD' ? 'ADVANCE_PAID' : 'FULLY_PAID';

        const updatedOrder = await tx.order.update({
          where: { id: paymentTx.orderId },
          data: {
            orderStatus: 'CONFIRMED',
            paymentStatus: nextPaymentStatus,
            onlinePaidInr: paymentTx.amountInr,
            stockDeducted: true,
            cancelledAt: null,
            timelineEvents: {
              create: {
                status: 'CONFIRMED',
                title: wasPreviouslyFailed ? 'Late Payment Confirmed' : 'Payment Confirmed',
                description: wasPreviouslyFailed
                  ? `Late payment success verified (${params.gatewayOrderId}); upgraded from Failed to Paid (₹${paymentTx.amountInr}).`
                  : paymentTx.order.paymentMethod === 'COD'
                    ? `Verified ₹${paymentTx.amountInr} COD advance online. Remaining ₹${paymentTx.order.codRemainingInr} due on delivery.`
                    : `Verified full online payment of ₹${paymentTx.amountInr}.`,
                createdBy: params.webhookVerified ? 'GATEWAY_WEBHOOK' : 'SYSTEM',
              },
            },
          },
          include: { items: true, timelineEvents: { orderBy: { createdAt: 'asc' } } },
        });

        // Clear purchased cart items if order originated from cart
        if (paymentTx.order.source === 'CART' && paymentTx.order.userId) {
          const variantIds = paymentTx.order.items
            .map((i) => i.variantId)
            .filter((id): id is string => Boolean(id));
          if (variantIds.length > 0) {
            await tx.cartItem.deleteMany({
              where: {
                userId: paymentTx.order.userId,
                variantId: { in: variantIds },
              },
            });
          }
        }

        return {
          alreadyProcessed: false,
          oversold: false,
          order: updatedOrder,
          paymentTx: updatedPaymentTx,
        };
      });
    } catch (err) {
      if (err instanceof OversellError) {
        logger.warn('Simultaneous purchase race detected during payment capture; initiating refund', {
          gatewayOrderId: params.gatewayOrderId,
          sku: err.sku,
        });
        const paymentTx = await prisma.paymentTransaction.findUnique({
          where: { gatewayOrderId: params.gatewayOrderId },
          include: { order: true },
        });
        if (paymentTx) {
          const gateway = getPaymentGateway(paymentTx.provider as GatewayProviderName);
          const refundRes = await gateway.initiateRefund({
            gatewayOrderId: params.gatewayOrderId,
            gatewayPaymentId: params.gatewayPaymentId ?? paymentTx.gatewayPaymentId,
            amountInr: paymentTx.amountInr,
            refundReference: `OVERSELL_${paymentTx.order.orderNumber}`,
            reason: `Stock exhausted for ${err.sku} during simultaneous checkout.`,
          });

          await prisma.$transaction([
            prisma.paymentTransaction.update({
              where: { id: paymentTx.id },
              data: {
                status: refundRes.initiated ? 'REFUNDED' : 'REFUND_PENDING',
                gatewayPaymentId: params.gatewayPaymentId ?? paymentTx.gatewayPaymentId,
                refundId: refundRes.refundId ?? null,
                refundAmountInr: refundRes.initiated ? paymentTx.amountInr : 0,
              },
            }),
            prisma.order.update({
              where: { id: paymentTx.orderId },
              data: {
                orderStatus: 'CANCELLED',
                paymentStatus: refundRes.initiated ? 'REFUNDED' : 'ADVANCE_PAID',
                refundedAmountInr: refundRes.initiated ? paymentTx.amountInr : 0,
                cancelledAt: new Date(),
                timelineEvents: {
                  create: {
                    status: 'CANCELLED',
                    title: 'Order Cancelled — Stock Exhausted',
                    description: refundRes.initiated
                      ? `Another buyer completed checkout first. Automatic refund initiated (${refundRes.refundId}).`
                      : `Another buyer completed checkout first. Refund pending (${refundRes.message}).`,
                    createdBy: 'SYSTEM',
                  },
                },
              },
            }),
          ]);
        }
        throw new ConflictError(
          `Sorry, ${err.sku} just sold out to a simultaneous buyer. Your payment was NOT kept and a refund has been initiated.`,
          'OVERSELL_REFUND_INITIATED'
        );
      }
      throw err;
    }
  })();

  if (!result.alreadyProcessed && !result.oversold) {
    dispatchOrderNotifications('PAYMENT_CONFIRMED', result.order).catch(() => {});
  }

  return result;
}

export async function recordFailedPayment(gatewayOrderId: string, reason?: string) {
  const paymentTx = await prisma.paymentTransaction.findUnique({
    where: { gatewayOrderId },
    include: { order: true },
  });
  if (!paymentTx) return { updated: false };

  const paidStatuses = new Set([
    'ADVANCE_PAID',
    'FULLY_PAID',
    'COD_BALANCE_PENDING',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
  ]);

  // Never downgrade an already captured or paid order
  if (paymentTx.status === 'CAPTURED' || paidStatuses.has(paymentTx.order.paymentStatus)) {
    return { updated: false, alreadyPaid: true };
  }

  // Idempotent guard if already recorded as FAILED
  if (paymentTx.status === 'FAILED' && paymentTx.order.paymentStatus === 'FAILED') {
    return { updated: false, alreadyFailed: true };
  }

  const nextDescription =
    reason ?? 'Payment was declined, cancelled, or not completed; inventory was not reduced.';

  await prisma.$transaction([
    prisma.paymentTransaction.update({
      where: { id: paymentTx.id },
      data: {
        status: 'FAILED',
        gatewayResponseJson: reason ? JSON.stringify({ reason }) : paymentTx.gatewayResponseJson,
      },
    }),
    prisma.order.update({
      where: { id: paymentTx.orderId },
      data: {
        paymentStatus: 'FAILED',
        timelineEvents: {
          create: {
            status: paymentTx.order.orderStatus,
            title: 'Payment Failed',
            description: nextDescription,
            createdBy: 'SYSTEM',
          },
        },
      },
    }),
  ]);

  return { updated: true, orderNumber: paymentTx.order.orderNumber };
}

export async function retryOrderPayment(params: {
  orderNumber: string;
  userId?: string;
  guestToken?: string;
  publicOrigin?: string;
}) {
  const order = await prisma.order.findUnique({
    where: { orderNumber: params.orderNumber.toUpperCase() },
    include: {
      items: true,
      payments: { orderBy: { createdAt: 'desc' } },
    },
  });

  if (!order) {
    throw new NotFoundError('Order not found.');
  }

  const ownerMatch = Boolean(params.userId && order.userId === params.userId);
  const guestMatch = Boolean(
    order.guestAccessTokenHash &&
      params.guestToken &&
      crypto.timingSafeEqual(
        Buffer.from(order.guestAccessTokenHash, 'hex'),
        Buffer.from(hashGuestToken(params.guestToken), 'hex')
      )
  );
  if (!ownerMatch && !guestMatch) {
    throw new BadRequestError('Authorization required to retry payment for this order.', 'ORDER_ACCESS_DENIED');
  }

  const nonRetryablePaid = new Set([
    'ADVANCE_PAID',
    'FULLY_PAID',
    'COD_BALANCE_PENDING',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
  ]);
  if (nonRetryablePaid.has(order.paymentStatus)) {
    throw new ConflictError('Payment for this order has already succeeded.');
  }

  // Re-verify live stock before opening a fresh payment attempt
  for (const item of order.items) {
    if (!item.variantId) {
      throw new ConflictError(`${item.productNameSnapshot} is no longer available.`);
    }
    const variant = await prisma.productVariant.findUnique({
      where: { id: item.variantId },
      select: { isActive: true, stock: true },
    });
    if (!variant || !variant.isActive || variant.stock < item.quantity) {
      throw new ConflictError(
        `Insufficient stock to retry ${item.productNameSnapshot}.`,
        'INSUFFICIENT_STOCK'
      );
    }
  }

  const providerName = (order.payments[0]?.provider as GatewayProviderName) ?? env.PAYMENT_GATEWAY_PROVIDER;
  const gateway = getPaymentGateway(providerName);
  if (!gateway.isConfigured()) {
    throw new ConflictError(
      `Active payment gateway (${gateway.provider}) credentials are not configured.`,
      'PAYMENT_GATEWAY_NOT_CONFIGURED'
    );
  }

  const resolvedAppUrl = params.publicOrigin?.startsWith('https://')
    ? params.publicOrigin
    : env.APP_URL;
  const resolvedBackendUrl = params.publicOrigin?.startsWith('https://')
    ? params.publicOrigin
    : env.BACKEND_URL;

  const gatewayOrder = await gateway.createOrder({
    internalOrderId: order.id,
    orderNumber: order.orderNumber,
    amountInr: order.onlinePayableInr,
    purpose: order.paymentMethod === 'COD' ? 'COD_ADVANCE' : 'FULL_PAYMENT',
    customer: {
      id: order.userId ?? `guest_${order.orderNumber}`,
      name: order.customerName,
      email: order.customerEmail,
      phone: order.customerPhone,
    },
    returnUrl: `${resolvedAppUrl}/checkout/status?orderNumber=${encodeURIComponent(
      order.orderNumber
    )}${params.guestToken ? `&token=${encodeURIComponent(params.guestToken)}` : ''}`,
    notifyUrl: `${resolvedBackendUrl}/api/payments/webhook/${gateway.provider}`,
  });

  await prisma.$transaction([
    prisma.paymentTransaction.create({
      data: {
        orderId: order.id,
        provider: gatewayOrder.provider,
        environment: gatewayOrder.environment,
        gatewayOrderId: gatewayOrder.gatewayOrderId,
        gatewaySessionId: gatewayOrder.paymentSessionId ?? null,
        amountInr: gatewayOrder.amountInr,
        currency: 'INR',
        purpose: order.paymentMethod === 'COD' ? 'COD_ADVANCE' : 'FULL_PAYMENT',
        status: 'CREATED',
      },
    }),
    prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: 'PENDING',
        timelineEvents: {
          create: {
            status: order.orderStatus,
            title: 'Payment Retry Initiated',
            description: `New gateway session created (${gatewayOrder.gatewayOrderId}).`,
            createdBy: 'CUSTOMER',
          },
        },
      },
    }),
  ]);

  return {
    orderNumber: order.orderNumber,
    payment: gatewayOrder,
  };
}
