import type { CosmeticConditionType } from '../types/api';

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatCondition(condition: 'NEW' | 'PRE_OWNED'): string {
  return condition === 'NEW' ? 'Brand New' : 'Pre-Owned';
}

export function formatCosmetic(cosmetic?: CosmeticConditionType | null): string {
  switch (cosmetic) {
    case 'LIKE_NEW':
      return 'Like New';
    case 'EXCELLENT':
      return 'Excellent';
    case 'GOOD':
      return 'Good';
    case 'FAIR':
      return 'Fair';
    default:
      return 'Inspected';
  }
}

export function formatStatusLabel(status: string): string {
  return status
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function buildWhatsAppLink(whatsappNumber: string, message: string): string {
  let digits = whatsappNumber.replace(/\D/g, '') || '919999999999';
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    digits = `91${digits}`;
  }
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export function optimizeImageUrl(url: string, width = 800): string {
  if (!url) return url;
  if (url.startsWith('https://res.cloudinary.com/') && url.includes('/image/upload/')) {
    const [, suffix] = url.split('/image/upload/');
    if (suffix && !suffix.startsWith('f_auto') && !suffix.startsWith('w_')) {
      return url.replace('/image/upload/', `/image/upload/f_auto,q_auto:good,w_${width},c_limit/`);
    }
  }
  return url;
}

export function formatDate(iso: string | Date): string {
  return new Date(iso).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
