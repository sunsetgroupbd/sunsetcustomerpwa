// Official investment package specifications for Sunset Group divisions (100% English)
export interface DivisionPackageSpec {
  name: 'Bronze' | 'Silver' | 'Gold' | 'Platinum';
  price: number;
  bookingMoney: number;
  units: number;
  sharesText: string;
  space?: string;
  perks: string;
}

export const DIVISION_PACKAGES: Record<string, DivisionPackageSpec[]> = {
  // 1. The Deck – Cox's Bazar (DECK)
  DECK: [
    {
      name: 'Bronze',
      price: 580000,
      bookingMoney: 150000,
      units: 1,
      sharesText: '1x Unit',
      space: 'Luxury Suite Share (120 Rooms / G+11)',
      perks: '7 Days Stay / Profit · 100% Saf-Kabala Deed Ownership · Halal Profit',
    },
    {
      name: 'Silver',
      price: 1700000,
      bookingMoney: 450000,
      units: 3,
      sharesText: '3x Units',
      space: 'Luxury Suite Share (120 Rooms / G+11)',
      perks: '21 Days Stay / Profit · 100% Saf-Kabala Deed Ownership · Halal Profit',
    },
    {
      name: 'Gold',
      price: 2700000,
      bookingMoney: 750000,
      units: 5,
      sharesText: '5x Units',
      space: 'Luxury Suite Share (120 Rooms / G+11)',
      perks: '35 Days Stay / Profit · 100% Saf-Kabala Deed Ownership · Halal Profit',
    },
    {
      name: 'Platinum',
      price: 5300000,
      bookingMoney: 1050000,
      units: 10,
      sharesText: '10x Units',
      space: 'Luxury Suite Share (120 Rooms / G+11)',
      perks: '70 Days Stay / Profit · 100% Saf-Kabala Deed Ownership · Halal Profit',
    },
  ],

  // 2. Sun Care Hospital & Diagnostic Center Ltd. (SCH)
  SCH: [
    {
      name: 'Bronze',
      price: 350000,
      bookingMoney: 100000,
      units: 1,
      sharesText: '1x Unit',
      space: '2.464 sft Total (Land 0.264 + Constr. 2.2 sft)',
      perks: '20 Nominated Persons Receive At-Cost Healthcare Services',
    },
    {
      name: 'Silver',
      price: 1020000,
      bookingMoney: 300000,
      units: 3,
      sharesText: '3x Units',
      space: '7.392 sft Total (Land 0.792 + Constr. 6.6 sft)',
      perks: '60 Nominated Persons Receive At-Cost Healthcare Services',
    },
    {
      name: 'Gold',
      price: 1650000,
      bookingMoney: 500000,
      units: 5,
      sharesText: '5x Units',
      space: '12.32 sft Total (Land 1.32 + Constr. 11 sft)',
      perks: '100 Nominated Persons Receive At-Cost Healthcare Services',
    },
    {
      name: 'Platinum',
      price: 3200000,
      bookingMoney: 800000,
      units: 10,
      sharesText: '10x Units',
      space: '24.64 sft Total (Land 2.64 + Constr. 22 sft)',
      perks: '200 Nominated Persons Receive At-Cost Healthcare Services',
    },
  ],

  // 3. Dhaka Fantasy Island - DFI (DFI)
  DFI: [
    {
      name: 'Bronze',
      price: 350000,
      bookingMoney: 100000,
      units: 1,
      sharesText: '1x Unit',
      space: '14 sft Total (Land 4 + Constr. 10 sft)',
      perks: '3 Days Stay · 10% Resort Discount',
    },
    {
      name: 'Silver',
      price: 1020000,
      bookingMoney: 300000,
      units: 3,
      sharesText: '3x Units',
      space: '42 sft Total (Land 12 + Constr. 30 sft)',
      perks: '10 Days Stay · 15% Resort Discount',
    },
    {
      name: 'Gold',
      price: 1650000,
      bookingMoney: 500000,
      units: 5,
      sharesText: '5x Units',
      space: '70 sft Total (Land 20 + Constr. 50 sft)',
      perks: '17 Days Stay · 20% Resort Discount',
    },
    {
      name: 'Platinum',
      price: 3200000,
      bookingMoney: 800000,
      units: 10,
      sharesText: '10x Units',
      space: '140 sft Total (Land 40 + Constr. 100 sft)',
      perks: '36 Days Stay · 25% Resort Discount',
    },
  ],

  // 4. Sunset Kuakata Hotel & Resort (SKH)
  SKH: [
    {
      name: 'Bronze',
      price: 570000,
      bookingMoney: 150000,
      units: 1,
      sharesText: '1x Unit',
      space: '28 sft Total (Land 8 + Constr. 20 sft)',
      perks: '10 Days Stay · 40% Resort Discount',
    },
    {
      name: 'Silver',
      price: 1680000,
      bookingMoney: 450000,
      units: 3,
      sharesText: '3x Units',
      space: '84 sft Total (Land 24 + Constr. 60 sft)',
      perks: '33 Days Stay · 50% Resort Discount',
    },
    {
      name: 'Gold',
      price: 2750000,
      bookingMoney: 750000,
      units: 5,
      sharesText: '5x Units',
      space: '140 sft Total (Land 40 + Constr. 100 sft)',
      perks: '56 Days Stay · 60% Resort Discount',
    },
    {
      name: 'Platinum',
      price: 5400000,
      bookingMoney: 1200000,
      units: 10,
      sharesText: '10x Units',
      space: '280 sft Total (Land 80 + Constr. 200 sft)',
      perks: '112 Days Stay · 60% Resort Discount',
    },
  ],

  // 5. Super Combo (SPC) - 4-in-1 Investment
  SPC: [
    {
      name: 'Bronze',
      price: 1240000,
      bookingMoney: 300000,
      units: 1,
      sharesText: '1x Unit',
      space: '44.464 sft Total',
      perks: '13 Days Stay (Kuakata 10d + DFI 3d) · 20 Persons Healthcare · ৳5L Life Insurance Cover',
    },
    {
      name: 'Silver',
      price: 3630000,
      bookingMoney: 700000,
      units: 3,
      sharesText: '3x Units',
      space: '133.392 sft Total',
      perks: '43 Days Stay (Kuakata 33d + DFI 10d) · 60 Persons Healthcare · ৳15L Life Insurance Cover',
    },
    {
      name: 'Gold',
      price: 5900000,
      bookingMoney: 1000000,
      units: 5,
      sharesText: '5x Units',
      space: '222.32 sft Total',
      perks: '73 Days Stay (Kuakata 56d + DFI 17d) · 100 Persons Healthcare · ৳25L Life Insurance Cover',
    },
    {
      name: 'Platinum',
      price: 11500000,
      bookingMoney: 1700000,
      units: 10,
      sharesText: '10x Units',
      space: '444.64 sft Total',
      perks: '148 Days Stay (Kuakata 112d + DFI 36d) · 200 Persons Healthcare · ৳50L Life Insurance Cover',
    },
  ],
};

// Fallback if business code not matched
export const DEFAULT_PACKAGES: DivisionPackageSpec[] = [
  { name: 'Bronze', price: 350000, bookingMoney: 100000, units: 1, sharesText: '1x Unit', space: '2.464 sft', perks: 'Bronze Ownership' },
  { name: 'Silver', price: 1020000, bookingMoney: 300000, units: 3, sharesText: '3x Units', space: '7.392 sft', perks: 'Silver Ownership' },
  { name: 'Gold', price: 1650000, bookingMoney: 500000, units: 5, sharesText: '5x Units', space: '12.32 sft', perks: 'Gold Ownership' },
  { name: 'Platinum', price: 3200000, bookingMoney: 800000, units: 10, sharesText: '10x Units', space: '24.64 sft', perks: 'Platinum Ownership' },
];

export const getDivisionPackages = (businessCode?: string): DivisionPackageSpec[] => {
  const code = (businessCode || '').toUpperCase().trim();
  return DIVISION_PACKAGES[code] || DEFAULT_PACKAGES;
};

