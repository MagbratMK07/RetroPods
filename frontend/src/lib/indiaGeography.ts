export const INDIA_STATES_AND_UTS: readonly string[] = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
] as const;

const STATE_ALIASES: Record<string, string> = {
  'delhi': 'Delhi',
  'new delhi': 'Delhi',
  'delhi ncr': 'Delhi',
  'nct of delhi': 'Delhi',
  'orissa': 'Odisha',
  'pondicherry': 'Puducherry',
  'uttaranchal': 'Uttarakhand',
  'jammu & kashmir': 'Jammu and Kashmir',
  'j&k': 'Jammu and Kashmir',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
  'dadra & nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra & nagar haveli and daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
};

const STATE_LOOKUP = new Map<string, string>(
  INDIA_STATES_AND_UTS.map((s) => [s.toLowerCase(), s])
);

export function normalizeIndianStateFrontend(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, ' ');
  const lower = cleaned.toLowerCase();
  return STATE_ALIASES[lower] ?? STATE_LOOKUP.get(lower) ?? cleaned;
}

const QUICK_PIN_PREFIX3: Record<string, { city: string; state: string }> = {
  '110': { city: 'New Delhi', state: 'Delhi' },
  '121': { city: 'Faridabad', state: 'Haryana' },
  '122': { city: 'Gurugram', state: 'Haryana' },
  '160': { city: 'Chandigarh', state: 'Chandigarh' },
  '201': { city: 'Noida', state: 'Uttar Pradesh' },
  '226': { city: 'Lucknow', state: 'Uttar Pradesh' },
  '302': { city: 'Jaipur', state: 'Rajasthan' },
  '380': { city: 'Ahmedabad', state: 'Gujarat' },
  '400': { city: 'Mumbai', state: 'Maharashtra' },
  '403': { city: 'Panaji', state: 'Goa' },
  '411': { city: 'Pune', state: 'Maharashtra' },
  '500': { city: 'Hyderabad', state: 'Telangana' },
  '560': { city: 'Bengaluru', state: 'Karnataka' },
  '600': { city: 'Chennai', state: 'Tamil Nadu' },
  '682': { city: 'Kochi', state: 'Kerala' },
  '700': { city: 'Kolkata', state: 'West Bengal' },
  '751': { city: 'Bhubaneswar', state: 'Odisha' },
  '781': { city: 'Guwahati', state: 'Assam' },
  '800': { city: 'Patna', state: 'Bihar' },
};

export function resolvePinQuickHint(pinCode: string): { city: string; state: string } | null {
  if (!/^[1-9]\d{5}$/.test(pinCode)) return null;
  return QUICK_PIN_PREFIX3[pinCode.slice(0, 3)] ?? null;
}
