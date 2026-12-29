// Prototype-only UI design (?case=proposals): how the Version history reads when every
// send to the buyers stays in it. Delta Hardware Co. with CT-1100, Active on version 3,
// saved with Buyer must approve:
//   version 1  sent, approved, started
//   version 2  sent, approved
//   version 3  sent (declined), sent again (approved) — in use
//   version 4  proposed: sent (declined), sent again (declined), sent again (awaiting
//              buyer)
// A send isn't a version: the sends up to the one approved make one, numbered as the
// version it becomes. A new version of a contract they approved is approved or declined
// (no Request changes — that's a contract proposal's), so each send's status here is
// Awaiting buyer, Declined or Approved; a version's badge: Proposed, In use. UI only —
// `design` holds
// the rows as they read (components/ProposalDesign.jsx); nothing here is the contract
// logic. Dates are set around `today`, so it reads the same in the demo (its anchor
// date) and inside Shopify (the real date).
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

const pricing = (id, name, priority, value) => ({
  id, name, type: 'Reusable', status: 'Active', audienceType: 'b2b', priority, priceKind: 'base', scopeType: 'all', collection: 'All B2B products', selectedProducts: [],
  pricingRule: 'decrease', valueType: 'percentage', value, variantAdjustments: {}, explicitEnabled: false, conditionalRules: [], validityType: 'evergreen', startDate: '', endDate: '',
  forContracts: true,
});

// What a send changed against the version in use when it went out, as What changed
// reads it (portalContracts.js changedOf).
const tierA = (before, value) => ({
  name: 'Volume Tier A', was: null, group: 'Base pricing', change: 'Changed',
  lines: [{ section: 'Price', text: 'All B2B products', note: null, before, value, change: 'Changed' }],
});
const added = (name, group) => ({ name, was: null, group, change: 'Added', lines: [] });
const removed = (name, group) => ({ name, was: null, group, change: 'Removed', lines: [] });

export function proposalCase({ today, number = 'CT-1100', companyId = 'c11' }) {
  const start = monthStart(today, -6);
  const end = yearOn(start);
  const later = yearOn(plusDays(end, 1));
  const send = (id, version, sentOn, status, statusOn, against, changed) => ({ id, version, sent: sentOn, status, statusAt: statusOn, against, changed });
  const dates = (before, value) => ({ label: 'Dates', before: `${dayLabel(start)} to ${dayLabel(before)}`, value: `${dayLabel(start)} to ${dayLabel(value)}` });
  const site = {
    id: 'l111', name: 'Can Tho', shipping: { company: 'Delta Hardware Co.', address1: '12 Hoa Binh', address2: '', city: 'Can Tho', postal: '900000', country: 'VN', phone: '' },
    ordering: 'Buys directly', terms: 'Net 30', lastOrder: null, buyers: 1,
    pricing: { base: [{ id: 'pct1100-1', priority: 3 }, { id: 'pct1100-2', priority: 9 }], quantity: null },
  };
  const terms = { base: ['pct1100-1', 'pct1100-2'], quantity: [], limits: [] };
  const v1 = plusDays(start, -8);
  const v2 = plusDays(today, -94);
  const v3 = plusDays(today, -36);
  const design = {
    inForce: 3,
    badge: 'Version 4 awaiting buyer',
    statusNote: `Version 4 sent on ${dayLabel(plusDays(today, -2))}. Waiting for Delta Hardware Co.’s buyers.`,
    rows: [
      {
        key: 'v4',
        version: 4,
        proposed: true,
        title: 'Version 4',
        badge: 'Proposed',
        events: [],
        sends: [
          send('p3', 4, plusDays(today, -2), 'Awaiting buyer', null, 3, { contract: [dates(end, later)], terms: [added('Wholesale minimum', 'Order limits')] }),
          send('p2', 4, plusDays(today, -7), 'Declined', plusDays(today, -6), 3, {
            contract: [],
            terms: [added('Wholesale minimum', 'Order limits'), removed('Seasonal 2026', 'Base pricing')],
          }),
          send('p1', 4, plusDays(today, -12), 'Declined', plusDays(today, -11), 3, { contract: [], terms: [added('Wholesale minimum', 'Order limits')] }),
        ],
      },
      {
        key: 'v3',
        version: 3,
        title: 'Version 3',
        badge: 'In use',
        events: [],
        sends: [
          send('v3b', 3, plusDays(today, -37), 'Approved', v3, 2, { contract: [], terms: [tierA('12% off', '15% off')] }),
          send('v3a', 3, plusDays(today, -42), 'Declined', plusDays(today, -41), 2, { contract: [dates(end, later)], terms: [tierA('12% off', '18% off')] }),
        ],
      },
      {
        key: 'v2',
        version: 2,
        title: 'Version 2',
        events: [],
        sends: [send('v2a', 2, plusDays(today, -95), 'Approved', v2, 1, { contract: [], terms: [added('Seasonal 2026', 'Base pricing')] })],
      },
      {
        key: 'v1',
        version: 1,
        title: 'Version 1',
        events: [{ text: 'Started', date: start }],
        sends: [send('v1a', 1, plusDays(start, -10), 'Approved', v1, null, null)],
      },
    ],
  };
  return {
    company: {
      id: companyId, name: 'Delta Hardware Co.', mainContact: 'Vo Thanh', source: 'Merchant created',
      pricing: { base: null, quantity: null }, revenue: 0,
      locations: [site],
      contacts: [{ name: 'Vo Thanh', email: 'thanh@deltahardware.vn', role: 'Location admin', access: 'Buys directly', locations: 'Can Tho' }],
      quotes: [], exceptions: [], activity: [],
    },
    policies: [pricing('pct1100-1', 'Volume Tier A', 3, 15), pricing('pct1100-2', 'Seasonal 2026', 9, 22)],
    agreements: [
      {
        id: 'ag1100', number, name: 'Delta wholesale terms', companyId, locationIds: ['l111'], status: 'Active', version: 3, approval: true, applyLater: false, revision: 0,
        startDate: start, endDate: end, updatedAt: `${plusDays(today, -2)}T03:15:00.000Z`,
        terms,
        pricingAdded: { base: Object.fromEntries(terms.base.map((id) => [id, { company: false, locations: [{ id: 'l111', created: true, inherited: false }] }])), quantity: {} },
        limitsAdded: {},
        buyerResponses: [],
        history: [
          { version: 3, date: v3, note: 'Approved by buyer', terms },
          { version: 2, date: v2, note: 'Approved by buyer', terms },
          { version: 1, date: start, note: 'Started' },
          { version: 1, date: v1, note: `Approved by buyer, starts ${dayLabel(start)}`, terms },
        ],
        design,
      },
    ],
  };
}

// Inside Shopify, opened with ?case=proposals: the design joins the store's app records
// for this visit only (main.jsx keeps it from being saved). A number and a company id
// the store's records don't use.
export function withProposalCase(appData, today) {
  const kept = appData?.db || {};
  const taken = new Set((kept.agreements || []).map((a) => a.number));
  let n = 1100;
  while (taken.has(`CT-${n}`)) n += 1;
  const sim = proposalCase({ today, number: `CT-${n}`, companyId: 'sim-proposals' });
  return {
    ...(appData || {}),
    db: {
      ...kept,
      companies: [...(kept.companies || []), sim.company],
      policies: [...(kept.policies || []), ...sim.policies],
      agreements: [...(kept.agreements || []), ...sim.agreements],
    },
  };
}
