// Prototype-only UI simulation (?case=locations): Mekong Building Supply with one
// contract made for its three locations, each keeping its own snapshot (see
// contractGroups.js): Hanoi Active on version 2, Saigon Proposed with its buyer's
// request for changes, Danang Scheduled. Seeded as one record per location under the
// same number; the contract logic isn't built yet. Dates are set around `today`, so it
// reads the same in the demo (its anchor date) and inside Shopify (the real date).
// `number` / `companyId`: ones not taken where it's added.
const DAY = 24 * 60 * 60 * 1000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);
const plusDays = (d, n) => iso(at(d) + n * DAY);
const monthStart = (d, n) => {
  const x = new Date(at(d));
  return iso(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1));
};
const yearOn = (start) => {
  const x = new Date(at(start));
  return iso(Date.UTC(x.getUTCFullYear() + 1, x.getUTCMonth(), 0));
};
const dayLabel = (d) => new Date(at(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const inherit = () => ({ mode: 'inherit' });
const set = (value) => ({ mode: 'set', value });
const pricing = (id, name, priority, value) => ({
  id, name, type: 'Reusable', status: 'Active', audienceType: 'b2b', priority, priceKind: 'base', scopeType: 'all', collection: 'All B2B products', selectedProducts: [],
  pricingRule: 'decrease', valueType: 'percentage', value, variantAdjustments: {}, explicitEnabled: false, conditionalRules: [], validityType: 'evergreen', startDate: '', endDate: '',
  forContracts: true,
});
const limit = (id, locationKeys = []) => ({
  id, createdAt: '2025-11-12', name: 'Wholesale minimum', kind: 'order', status: 'Active', maxAction: 'review',
  settings: { minValue: set(500), maxValue: set(20000), minQty: inherit(), maxQty: inherit() },
  storeWide: false, companyIds: [], locationKeys, contractAt: {}, message: '', forContracts: true,
});

export function locationCase({ today, number = 'CT-1001', companyId = 'c10' }) {
  const begun = monthStart(today, -4);
  const later = monthStart(today, 2);
  const sent = plusDays(today, -6);
  const v2 = plusDays(today, -48);
  const site = (id, name, address1, city, postal) => ({
    id, name, shipping: { company: 'Mekong Building Supply', address1, address2: '', city, postal, country: 'VN', phone: '' },
    ordering: 'Buys directly', terms: 'Net 30', lastOrder: null, buyers: 1,
  });
  const hanoi = site('l101', 'Hanoi', '18 Ly Thuong Kiet', 'Hanoi', '100000');
  const saigon = site('l102', 'Saigon', '45 Nguyen Hue', 'Ho Chi Minh City', '700000');
  const danang = site('l103', 'Danang', '9 Bach Dang', 'Da Nang', '550000');
  const hn = `${companyId}::l101`;
  // Hanoi is running: its pricing is on Hanoi's own list, its limit on Hanoi.
  hanoi.pricing = { base: [{ id: 'pct1001-hn-1', priority: 3 }, { id: 'pct1001-hn-2', priority: 9 }], quantity: null };
  const say = (version, on, kind, who, email, message = '') => ({ number, version, revision: 0, kind, message, buyer: who, email, at: on, time: `${on}T03:15:00.000Z` });
  const minh = ['Nguyen Minh', 'minh@mekongbuild.vn'];
  const an = ['Tran An', 'an@mekongbuild.vn'];
  const hoa = ['Le Hoa', 'hoa@mekongbuild.vn'];
  const v1Hn = { base: ['pct1001-hn-1'], quantity: [], limits: ['olct1001-hn'] };
  const v2Hn = { base: ['pct1001-hn-1', 'pct1001-hn-2'], quantity: [], limits: ['olct1001-hn'] };
  const sg = { base: ['pct1001-sg-1'], quantity: [], limits: ['olct1001-sg'] };
  const dn = { base: ['pct1001-dn-1'], quantity: [], limits: ['olct1001-dn'] };
  const shared = { number, name: 'Wholesale 2026', companyId, approval: true, applyLater: false, revision: 0 };
  return {
    company: {
      id: companyId, name: 'Mekong Building Supply', mainContact: 'Nguyen Minh', source: 'Merchant created',
      pricing: { base: null, quantity: null }, revenue: 0,
      locations: [hanoi, saigon, danang],
      contacts: [
        { name: minh[0], email: minh[1], role: 'Location admin', access: 'Buys directly', locations: 'Hanoi' },
        { name: an[0], email: an[1], role: 'Location admin', access: 'Buys directly', locations: 'Saigon' },
        { name: hoa[0], email: hoa[1], role: 'Location admin', access: 'Buys directly', locations: 'Danang' },
      ],
      quotes: [], exceptions: [], activity: [],
    },
    policies: [
      pricing('pct1001-hn-1', 'Volume Tier A', 3, 12),
      pricing('pct1001-hn-2', 'Seasonal 2026', 9, 22),
      pricing('pct1001-sg-1', 'Volume Tier A', 3, 12),
      pricing('pct1001-dn-1', 'Volume Tier A', 3, 12),
    ],
    limits: [limit('olct1001-hn', [hn]), limit('olct1001-sg'), limit('olct1001-dn')],
    agreements: [
      {
        ...shared, id: 'ag1001-hn', locationIds: ['l101'], status: 'Active', version: 2, startDate: begun, endDate: yearOn(begun), updatedAt: `${v2}T03:15:00.000Z`,
        terms: v2Hn,
        pricingAdded: { base: Object.fromEntries(v2Hn.base.map((id) => [id, { company: false, locations: [{ id: 'l101', created: true, inherited: false }] }])), quantity: {} },
        limitsAdded: { 'olct1001-hn': { companyIds: [], locationKeys: [hn] } },
        buyerResponses: [say(1, plusDays(begun, -9), 'approve', ...minh), say(2, v2, 'approve', ...minh)],
        history: [
          { version: 2, date: v2, note: 'Approved by buyer · Added Seasonal 2026', terms: v2Hn },
          { version: 1, date: begun, note: 'Started' },
          { version: 1, date: plusDays(begun, -9), note: `Approved by buyer, starts ${dayLabel(begun)}` },
          { version: 1, date: plusDays(begun, -11), note: 'Sent to buyer', terms: v1Hn },
        ],
      },
      {
        ...shared, id: 'ag1001-sg', locationIds: ['l102'], status: 'Proposed', version: 1, startDate: later, endDate: yearOn(later), updatedAt: `${plusDays(today, -3)}T03:15:00.000Z`,
        terms: sg,
        buyerResponses: [say(1, plusDays(today, -3), 'changes', ...an, 'Can Saigon get 15% off instead of 12%? We order more than Hanoi.')],
        history: [{ version: 1, date: sent, note: 'Sent to buyer', terms: sg }],
      },
      {
        ...shared, id: 'ag1001-dn', locationIds: ['l103'], status: 'Scheduled', version: 1, startDate: later, endDate: yearOn(later), updatedAt: `${plusDays(today, -4)}T03:15:00.000Z`,
        terms: dn,
        buyerResponses: [say(1, plusDays(today, -4), 'approve', ...hoa)],
        history: [
          { version: 1, date: plusDays(today, -4), note: `Approved by buyer, starts ${dayLabel(later)}` },
          { version: 1, date: sent, note: 'Sent to buyer', terms: dn },
        ],
      },
    ],
  };
}

// Inside Shopify, opened with ?case=locations: the simulation joins the store's app
// records for this visit only (main.jsx keeps it from being saved). A number and a
// company id the store's records don't use.
export function withLocationCase(appData, today) {
  const kept = appData?.db || {};
  const taken = new Set((kept.agreements || []).map((a) => a.number));
  let n = 1001;
  while (taken.has(`CT-${n}`)) n += 1;
  const sim = locationCase({ today, number: `CT-${n}`, companyId: 'sim-locations' });
  return {
    ...(appData || {}),
    db: {
      ...kept,
      companies: [...(kept.companies || []), sim.company],
      policies: [...(kept.policies || []), ...sim.policies],
      limits: [...(kept.limits || []), ...sim.limits],
      agreements: [...(kept.agreements || []), ...sim.agreements],
    },
  };
}
