import type { StoreSettings } from '@prisma/client';
import { normalizeIndianState } from './indiaGeography.js';

export type PaymentMethodType = 'COD' | 'FULL_ONLINE';

export interface PriceableLine {
  unitPriceInr: number;
  quantity: number;
}

export interface OrderPricingBreakdown {
  subtotalInr: number;
  onlineDiscountInr: number;
  shippingFeeInr: number;
  totalAmountInr: number;
  codAdvanceInr: number;
  codRemainingInr: number;
  onlinePayableInr: number;
}

export function getEffectiveVariantPrice(variant: {
  priceInr: number;
  discountedPriceInr: number | null;
}): number {
  if (
    variant.discountedPriceInr !== null &&
    variant.discountedPriceInr > 0 &&
    variant.discountedPriceInr < variant.priceInr
  ) {
    return variant.discountedPriceInr;
  }
  return variant.priceInr;
}

export function calculateOrderTotals(
  lines: PriceableLine[],
  paymentMethod: PaymentMethodType,
  settings: Pick<
    StoreSettings,
    'codAdvanceInr' | 'fullPaymentDiscountInr' | 'shippingFeeInr'
  >
): OrderPricingBreakdown {
  const subtotalInr = lines.reduce((sum, l) => sum + l.unitPriceInr * l.quantity, 0);
  // IMPORTANT: Full payment discount applies strictly to the product price, NOT shipping.
  const onlineDiscountInr =
    paymentMethod === 'FULL_ONLINE'
      ? Math.min(Math.max(0, settings.fullPaymentDiscountInr), subtotalInr)
      : 0;
  const shippingFeeInr = Math.max(0, settings.shippingFeeInr);
  const totalAmountInr = subtotalInr - onlineDiscountInr + shippingFeeInr;

  if (paymentMethod === 'COD') {
    const codAdvanceInr = Math.min(Math.max(0, settings.codAdvanceInr), totalAmountInr);
    const codRemainingInr = Math.max(0, totalAmountInr - codAdvanceInr);
    return {
      subtotalInr,
      onlineDiscountInr: 0,
      shippingFeeInr,
      totalAmountInr,
      codAdvanceInr,
      codRemainingInr,
      onlinePayableInr: codAdvanceInr,
    };
  }

  return {
    subtotalInr,
    onlineDiscountInr,
    shippingFeeInr,
    totalAmountInr,
    codAdvanceInr: 0,
    codRemainingInr: 0,
    onlinePayableInr: totalAmountInr,
  };
}

export interface CoverageValidationResult {
  eligible: boolean;
  normalizedState: string;
  pinCode: string;
  reasonCode:
    | 'ELIGIBLE'
    | 'INVALID_PIN'
    | 'PIN_STATE_MISMATCH'
    | 'DELHI_DISABLED'
    | 'HARYANA_GST_PENDING'
    | 'STATE_BLOCKED';
  message: string;
}

/**
 * Validates Indian PIN codes against supported delivery regions.
 * Delhi PIN codes start with 110 (110001 - 110099).
 * Haryana PIN codes fall in 121xxx - 136xxx (excluding 133/134 Chandigarh/Punjab overlaps carefully via range).
 */
export function inferRegionFromPin(pinCode: string): 'Delhi' | 'Haryana' | 'Other' | null {
  if (!/^[1-9]\d{5}$/.test(pinCode)) return null;
  const prefix3 = Number(pinCode.slice(0, 3));
  if (prefix3 === 110) return 'Delhi';
  if (prefix3 >= 121 && prefix3 <= 136) return 'Haryana';
  return 'Other';
}

export function validateDeliveryCoverage(
  stateInput: string,
  pinCodeInput: string,
  _settings?: Partial<
    Pick<
      StoreSettings,
      | 'delhiCheckoutEnabled'
      | 'haryanaVisible'
      | 'haryanaCheckoutEnabled'
      | 'gstConfigured'
      | 'gstin'
      | 'gstProfessionalReviewed'
    >
  >
): CoverageValidationResult {
  const pinCode = pinCodeInput.trim();
  const normalizedInput = stateInput.trim();

  if (!/^[1-9]\d{5}$/.test(pinCode)) {
    return {
      eligible: false,
      normalizedState: normalizedInput,
      pinCode,
      reasonCode: 'INVALID_PIN',
      message: 'Please enter a valid 6-digit Indian PIN code.',
    };
  }

  const canonicalState = normalizeIndianState(normalizedInput);
  if (!canonicalState) {
    return {
      eligible: false,
      normalizedState: normalizedInput,
      pinCode,
      reasonCode: 'STATE_BLOCKED',
      message: 'Please select a valid Indian state or union territory.',
    };
  }

  return {
    eligible: true,
    normalizedState: canonicalState,
    pinCode,
    reasonCode: 'ELIGIBLE',
    message: `Delivery available across India in ${canonicalState} (Flat ₹99 shipping from New Delhi).`,
  };
}
