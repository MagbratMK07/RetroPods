export interface IndianStateDefinition {
  name: string;
  type: 'STATE' | 'UT';
}

/**
 * Official list of all 28 States and 8 Union Territories of India (36 total).
 */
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
  'national capital territory of delhi': 'Delhi',
  'orissa': 'Odisha',
  'pondicherry': 'Puducherry',
  'uttaranchal': 'Uttarakhand',
  'jammu & kashmir': 'Jammu and Kashmir',
  'j&k': 'Jammu and Kashmir',
  'j and k': 'Jammu and Kashmir',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands',
  'andaman & nicobar': 'Andaman and Nicobar Islands',
  'andaman and nicobar': 'Andaman and Nicobar Islands',
  'a & n islands': 'Andaman and Nicobar Islands',
  'dadra & nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'dadra & nagar haveli and daman & diu': 'Dadra and Nagar Haveli and Daman and Diu',
  'dnh & dd': 'Dadra and Nagar Haveli and Daman and Diu',
};

const CANONICAL_BY_LOWER = new Map<string, string>(
  INDIA_STATES_AND_UTS.map((name) => [name.toLowerCase(), name])
);

export function normalizeIndianState(input: string): string | null {
  const cleaned = input.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (STATE_ALIASES[lower]) {
    return STATE_ALIASES[lower]!;
  }
  return CANONICAL_BY_LOWER.get(lower) ?? null;
}

export interface PinLookupResult {
  valid: boolean;
  pinCode: string;
  city: string;
  state: string;
  source: 'postal_api' | 'prefix_fallback';
}

const EXACT_PIN_MAP: Record<string, { city: string; state: string }> = {
  '396210': { city: 'Daman', state: 'Dadra and Nagar Haveli and Daman and Diu' },
  '396220': { city: 'Nani Daman', state: 'Dadra and Nagar Haveli and Daman and Diu' },
  '396230': { city: 'Silvassa', state: 'Dadra and Nagar Haveli and Daman and Diu' },
  '682555': { city: 'Kavaratti', state: 'Lakshadweep' },
};

const PREFIX3_CITY_STATE_MAP: Record<string, { city: string; state: string }> = {
  '110': { city: 'New Delhi', state: 'Delhi' },
  '121': { city: 'Faridabad', state: 'Haryana' },
  '122': { city: 'Gurugram', state: 'Haryana' },
  '141': { city: 'Ludhiana', state: 'Punjab' },
  '143': { city: 'Amritsar', state: 'Punjab' },
  '144': { city: 'Jalandhar', state: 'Punjab' },
  '160': { city: 'Chandigarh', state: 'Chandigarh' },
  '171': { city: 'Shimla', state: 'Himachal Pradesh' },
  '180': { city: 'Jammu', state: 'Jammu and Kashmir' },
  '190': { city: 'Srinagar', state: 'Jammu and Kashmir' },
  '194': { city: 'Leh', state: 'Ladakh' },
  '201': { city: 'Noida', state: 'Uttar Pradesh' },
  '208': { city: 'Kanpur', state: 'Uttar Pradesh' },
  '226': { city: 'Lucknow', state: 'Uttar Pradesh' },
  '248': { city: 'Dehradun', state: 'Uttarakhand' },
  '302': { city: 'Jaipur', state: 'Rajasthan' },
  '380': { city: 'Ahmedabad', state: 'Gujarat' },
  '395': { city: 'Surat', state: 'Gujarat' },
  '400': { city: 'Mumbai', state: 'Maharashtra' },
  '403': { city: 'Panaji', state: 'Goa' },
  '411': { city: 'Pune', state: 'Maharashtra' },
  '440': { city: 'Nagpur', state: 'Maharashtra' },
  '452': { city: 'Indore', state: 'Madhya Pradesh' },
  '462': { city: 'Bhopal', state: 'Madhya Pradesh' },
  '492': { city: 'Raipur', state: 'Chhattisgarh' },
  '500': { city: 'Hyderabad', state: 'Telangana' },
  '520': { city: 'Vijayawada', state: 'Andhra Pradesh' },
  '530': { city: 'Visakhapatnam', state: 'Andhra Pradesh' },
  '560': { city: 'Bengaluru', state: 'Karnataka' },
  '600': { city: 'Chennai', state: 'Tamil Nadu' },
  '605': { city: 'Puducherry', state: 'Puducherry' },
  '641': { city: 'Coimbatore', state: 'Tamil Nadu' },
  '682': { city: 'Kochi', state: 'Kerala' },
  '695': { city: 'Thiruvananthapuram', state: 'Kerala' },
  '700': { city: 'Kolkata', state: 'West Bengal' },
  '737': { city: 'Gangtok', state: 'Sikkim' },
  '744': { city: 'Sri Vijaya Puram', state: 'Andaman and Nicobar Islands' },
  '751': { city: 'Bhubaneswar', state: 'Odisha' },
  '781': { city: 'Guwahati', state: 'Assam' },
  '791': { city: 'Itanagar', state: 'Arunachal Pradesh' },
  '793': { city: 'Shillong', state: 'Meghalaya' },
  '795': { city: 'Imphal', state: 'Manipur' },
  '796': { city: 'Aizawl', state: 'Mizoram' },
  '797': { city: 'Kohima', state: 'Nagaland' },
  '799': { city: 'Agartala', state: 'Tripura' },
  '800': { city: 'Patna', state: 'Bihar' },
  '834': { city: 'Ranchi', state: 'Jharkhand' },
};

const CITY_NAME_ALIASES: Record<string, string> = {
  'bangalore': 'Bengaluru',
  'bombay': 'Mumbai',
  'calcutta': 'Kolkata',
  'madras': 'Chennai',
  'gurgaon': 'Gurugram',
  'trivandrum': 'Thiruvananthapuram',
  'cochin': 'Kochi',
  'pondicherry': 'Puducherry',
  'kamrup metro': 'Guwahati',
  'kamrup metropolitan': 'Guwahati',
  'central delhi': 'New Delhi',
};

function cleanCityName(rawCity: string): string {
  const trimmed = rawCity.trim().replace(/\s+/g, ' ');
  return CITY_NAME_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

export function resolvePinPrefixFallback(pinCode: string): { city: string; state: string } {
  const exact = EXACT_PIN_MAP[pinCode];
  if (exact) return exact;

  const p3Str = pinCode.slice(0, 3);
  const p3Exact = PREFIX3_CITY_STATE_MAP[p3Str];
  if (p3Exact) return p3Exact;

  const p2 = Number(pinCode.slice(0, 2));
  const p3 = Number(p3Str);

  if (p2 === 11) return { city: 'New Delhi', state: 'Delhi' };
  if (p2 === 12 || p2 === 13) return { city: 'Gurugram', state: 'Haryana' };
  if (p2 >= 14 && p2 <= 16) return { city: 'Ludhiana', state: 'Punjab' };
  if (p2 === 17) return { city: 'Shimla', state: 'Himachal Pradesh' };
  if (p2 === 18 || p2 === 19) return { city: 'Srinagar', state: 'Jammu and Kashmir' };
  if ((p3 >= 244 && p3 <= 249) || p3 === 262 || p3 === 263) {
    return { city: 'Dehradun', state: 'Uttarakhand' };
  }
  if (p2 >= 20 && p2 <= 28) return { city: 'Lucknow', state: 'Uttar Pradesh' };
  if (p2 >= 30 && p2 <= 34) return { city: 'Jaipur', state: 'Rajasthan' };
  if (p2 >= 36 && p2 <= 39) return { city: 'Ahmedabad', state: 'Gujarat' };
  if (p2 >= 40 && p2 <= 44) return { city: 'Mumbai', state: 'Maharashtra' };
  if (p2 >= 45 && p2 <= 48) return { city: 'Bhopal', state: 'Madhya Pradesh' };
  if (p2 === 49) return { city: 'Raipur', state: 'Chhattisgarh' };
  if (p2 === 50) return { city: 'Hyderabad', state: 'Telangana' };
  if (p2 >= 51 && p2 <= 53) return { city: 'Visakhapatnam', state: 'Andhra Pradesh' };
  if (p2 >= 56 && p2 <= 59) return { city: 'Bengaluru', state: 'Karnataka' };
  if (p2 >= 60 && p2 <= 64) return { city: 'Chennai', state: 'Tamil Nadu' };
  if (p2 >= 67 && p2 <= 69) return { city: 'Kochi', state: 'Kerala' };
  if (p2 >= 70 && p2 <= 74) return { city: 'Kolkata', state: 'West Bengal' };
  if (p2 >= 75 && p2 <= 77) return { city: 'Bhubaneswar', state: 'Odisha' };
  if (p2 === 78) return { city: 'Guwahati', state: 'Assam' };
  if (p3 >= 790 && p3 <= 792) return { city: 'Itanagar', state: 'Arunachal Pradesh' };
  if (p3 >= 793 && p3 <= 794) return { city: 'Shillong', state: 'Meghalaya' };
  if (p3 === 795) return { city: 'Imphal', state: 'Manipur' };
  if (p3 === 796) return { city: 'Aizawl', state: 'Mizoram' };
  if (p3 >= 797 && p3 <= 798) return { city: 'Kohima', state: 'Nagaland' };
  if (p3 === 799) return { city: 'Agartala', state: 'Tripura' };
  if (p3 >= 814 && p3 <= 835) return { city: 'Ranchi', state: 'Jharkhand' };
  return { city: 'Patna', state: 'Bihar' };
}

export async function lookupIndianPinCode(pinInput: string): Promise<PinLookupResult | null> {
  const pinCode = pinInput.trim();
  if (!/^[1-9]\d{5}$/.test(pinCode)) {
    return null;
  }

  // Known metro/capital PIN prefixes resolve deterministically with zero external latency
  const exactOrMetro = EXACT_PIN_MAP[pinCode] ?? PREFIX3_CITY_STATE_MAP[pinCode.slice(0, 3)];
  if (exactOrMetro) {
    return {
      valid: true,
      pinCode,
      city: exactOrMetro.city,
      state: exactOrMetro.state,
      source: 'prefix_fallback',
    };
  }

  if (process.env.NODE_ENV !== 'test') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(`https://api.postalpincode.in/pincode/${pinCode}`, {
        signal: controller.signal,
      });
      if (response.ok) {
        const data = (await response.json()) as Array<{
          Status?: string;
          PostOffice?: Array<{ District?: string; Division?: string; State?: string }>;
        }>;
        const entry = data[0];
        const office = entry?.Status === 'Success' ? entry.PostOffice?.[0] : undefined;
        const normalizedState = office?.State ? normalizeIndianState(office.State) : null;
        if (office && normalizedState) {
          const rawCity = office.District || office.Division || '';
          const fallback = resolvePinPrefixFallback(pinCode);
          return {
            valid: true,
            pinCode,
            city: rawCity ? cleanCityName(rawCity) : fallback.city,
            state: normalizedState,
            source: 'postal_api',
          };
        }
      }
    } catch {
      // Fallback cleanly to deterministic postal prefix mapping
    } finally {
      clearTimeout(timer);
    }
  }

  const fallback = resolvePinPrefixFallback(pinCode);
  return {
    valid: true,
    pinCode,
    city: fallback.city,
    state: fallback.state,
    source: 'prefix_fallback',
  };
}
