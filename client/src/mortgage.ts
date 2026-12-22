// Mortgage estimate math (Dec 12, 2026, BoomTown/CINC/BoldTrail detail
// standard). Pure client math, no feed/AI: every input is either the
// listing price/HOA fee from the feed or a user-editable assumption the
// UI labels as an estimate. Never a loan quote.
export interface MortgageInput {
  price: number;
  downPayment: number; // dollars
  ratePct: number; // annual %
  termYears: number;
  taxMonthly: number;
  insuranceMonthly: number;
  hoaMonthly: number;
}
export interface MortgageBreakdown {
  loanAmount: number;
  principalInterest: number;
  taxMonthly: number;
  insuranceMonthly: number;
  hoaMonthly: number;
  totalMonthly: number;
}
export function monthlyPayment(input: MortgageInput): MortgageBreakdown | null {
  const { price, downPayment, ratePct, termYears } = input;
  if (!(price > 0) || !(downPayment >= 0) || downPayment >= price) return null;
  if (!(ratePct >= 0) || ratePct > 30 || ![15, 20, 30].includes(termYears)) return null;
  const extras = [input.taxMonthly, input.insuranceMonthly, input.hoaMonthly];
  if (extras.some((v) => !(v >= 0) || v > 100000)) return null;
  const loanAmount = price - downPayment;
  const n = termYears * 12;
  const r = ratePct / 1200;
  const principalInterest = r === 0 ? loanAmount / n
    : (loanAmount * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  return {
    loanAmount,
    principalInterest,
    taxMonthly: input.taxMonthly,
    insuranceMonthly: input.insuranceMonthly,
    hoaMonthly: input.hoaMonthly,
    totalMonthly: principalInterest + input.taxMonthly + input.insuranceMonthly + input.hoaMonthly,
  };
}
// Convert a feed AssociationFee + frequency to monthly. Unknown/absent
// frequency returns assumedMonthly=true so the UI can say so honestly.
export function hoaMonthly(fee: unknown, frequency: unknown): { monthly: number; assumedMonthly: boolean } {
  const amount = Number(fee);
  if (!(amount > 0)) return { monthly: 0, assumedMonthly: false };
  const f = String(frequency || '').toLowerCase();
  if (f.includes('quarter')) return { monthly: amount / 3, assumedMonthly: false };
  if (f.includes('semi') || f.includes('half')) return { monthly: amount / 6, assumedMonthly: false };
  if (f.includes('annual') || f.includes('year')) return { monthly: amount / 12, assumedMonthly: false };
  if (f.includes('week')) return { monthly: (amount * 52) / 12, assumedMonthly: false };
  if (f.includes('month')) return { monthly: amount, assumedMonthly: false };
  return { monthly: amount, assumedMonthly: true };
}
