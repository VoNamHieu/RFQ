// The agent's tools, run in the merchant's browser on the store's data the app has
// loaded, with the app's own engines (pricing.js, limits.js, agreements.js) — the same
// answers the screens give. Each returns { data, ui }: `data` goes back to the model
// (compact JSON), `ui` is what the panel shows (components.jsx). The tools' names and
// inputs are declared on the server (api/_agent/definition.js).
import { money } from '../format.js';
import {
  TODAY,
  kindOf,
  policyById,
  slotIds,
  hasOwnSlot,
  companyBaseEntries,
  companyQuantityEntries,
  basePriceableNow,
  baseInScope,
  quantityInScope,
  resolveDetail,
  policyPriceBreakdown,
  productVariants,
  scopeLabel,
  policyUsage,
  policyStatus,
  pricingLocationsLabel,
  locationCatalog,
  companyPricingStatus,
  basePricingProductsLabel,
  basePricingCalculationLabel,
  ruleTypeLabel,
  ruleValuesSummary,
  ruleAdjustmentLabel,
} from '../pricing.js';
import { agreementDatesLabel, contractOf, pendingNote, activeAt, isContractTerm } from '../agreements.js';
import { LIMIT_KINDS, locationLimits, limitState, limitSummary, limitTargetsLabel, cartProblems, spentSoFar } from '../limits.js';
import { shopifyCompanies } from '../data/directory.js';
import { registrationDuplicates, registrationLabel, fullName, REG_STATUS } from '../registrations.js';
import { heldOrders, heldReason } from '../components/HeldOrders.jsx';
import { buildProposal } from './proposals.js';

const MAX_ROWS = 60;

export class ToolError extends Error {}

// ── Lookups ──────────────────────────────────────────────────────────────────
const lc = (s) => String(s ?? '').toLowerCase();
export const liveLocations = (c) => (c?.locations || []).filter((l) => l.status !== 'Deleted');
export const companyById = (db, id) => (db.companies || []).find((c) => c.id === id) || null;
export function needCompany(db, id) {
  const c = companyById(db, id);
  if (!c) throw new ToolError(`No company has the id "${id}". Use find_companies to get ids.`);
  return c;
}
export function needLocation(c, id, { optional = false } = {}) {
  const locs = liveLocations(c);
  if (!id) {
    if (optional || !locs.length) return null;
    if (locs.length === 1) return locs[0];
    throw new ToolError(`${c.name} has ${locs.length} locations (${locs.map((l) => `${l.name} = ${l.id}`).join(', ')}): give location_id.`);
  }
  const l = locs.find((x) => x.id === id);
  if (!l) throw new ToolError(`${c.name} has no location "${id}". Its locations: ${locs.map((x) => `${x.name} = ${x.id}`).join(', ') || 'none'}.`);
  return l;
}
export function needPricing(db, id) {
  const p = policyById(db.policies, id);
  if (!p) throw new ToolError(`No pricing has the id "${id}". Use find_pricing to get ids.`);
  return p;
}
export function needLimit(db, id) {
  const l = (db.limits || []).find((x) => x.id === id);
  if (!l) throw new ToolError(`No order limit has the id "${id}". Use find_order_limits to get ids.`);
  return l;
}
export function needContract(db, id) {
  const a = (db.agreements || []).find((x) => x.id === id || x.number === id);
  if (!a) throw new ToolError(`No contract "${id}". Use find_contracts.`);
  return a;
}
// A product by SKU, variant id, or (part of) its title: { product, variants } — the
// variant named, or all of them.
export function findProduct(db, text) {
  const products = db.products || [];
  const t = lc(text).trim();
  if (!t) throw new ToolError('Say which product.');
  for (const p of products) {
    const v = productVariants(p).find((x) => lc(x.id) === t);
    if (v) return { product: p, variants: lc(p.sku) === t ? productVariants(p) : [v] };
  }
  const bySku = products.find((p) => lc(p.sku) === t);
  if (bySku) return { product: bySku, variants: productVariants(bySku) };
  const byTitle = products.filter((p) => lc(p.title).includes(t));
  if (byTitle.length === 1) return { product: byTitle[0], variants: productVariants(byTitle[0]) };
  if (byTitle.length > 1) {
    const exact = byTitle.find((p) => lc(p.title) === t);
    if (exact) return { product: exact, variants: productVariants(exact) };
    throw new ToolError(`"${text}" matches ${byTitle.length} products: ${byTitle.slice(0, 8).map((p) => `${p.title} (${p.sku})`).join('; ')}. Give the SKU.`);
  }
  throw new ToolError(`No product matches "${text}". Use find_products.`);
}

// ── Labels ───────────────────────────────────────────────────────────────────
const contractNo = (db, id) => contractOf(db, id)?.number || null;
// Where a pricing stands at a holder, in the engine's words (basePriceableNow).
function gateReason(p) {
  if (p.status === 'Inactive') return 'Turned off';
  if (p.startDate && p.startDate > TODAY) return `Starts ${p.startDate}`;
  if (p.endDate && p.endDate < TODAY) return `Ended ${p.endDate}`;
  return null;
}
const adjustmentOf = (r) =>
  !r || r.rule === 'keep' || !Number(r.value)
    ? 'Shopify price'
    : r.rule === 'set'
      ? `Set to ${r.valueType === 'amount' ? money(r.value) : `${r.value}%`}`
      : `${r.valueType === 'amount' ? money(r.value) : `${r.value}%`} ${r.rule === 'increase' ? 'over' : 'off'}`;
export const pricingCalc = (p, db) =>
  kindOf(p) === 'quantity'
    ? (p.volumeRanges || []).map((r) => `${r.from}${r.to ? `–${r.to}` : '+'}: ${r.valueType === 'amount' ? money(r.value) : `${r.value}%`} off`).join(' · ') || 'No breaks'
    : basePricingCalculationLabel(p, db.products || []);
export const pricingProducts = (p, db) => (kindOf(p) === 'base' ? basePricingProductsLabel(p, db.products || []) : scopeLabel(p));
// Who has a pricing: each company that does, and on which of its locations.
export function pricingHolders(db, p) {
  const kind = kindOf(p);
  return (db.companies || [])
    .filter((c) => slotIds(c, kind).includes(p.id) || liveLocations(c).some((l) => slotIds(l, kind).includes(p.id)))
    .map((c) => ({ company_id: c.id, company: c.name, locations: pricingLocationsLabel(c, kind, p.id) }));
}
const limitLevelText = (x) => (x.contract ? `Contract ${x.contract}` : { location: 'Location', company: 'Company', store: 'Store-wide' }[x.level] || x.level);
const contractLocations = (db, ag) => {
  const c = companyById(db, ag.companyId);
  if (!ag.locationIds) return 'All locations';
  return ag.locationIds.map((id) => liveLocations(c).find((l) => l.id === id)?.name || id).join(', ');
};
const termNames = (db, ids, isLimit) => (ids || []).map((id) => (isLimit ? (db.limits || []).find((l) => l.id === id)?.name : policyById(db.policies, id)?.name) || id);

// ── Read tools ───────────────────────────────────────────────────────────────
// The company's contacts the query names (by name or email).
const contactsMatching = (c, q) => (q ? (c.contacts || []).filter((ct) => lc(ct.email).includes(q) || lc(ct.name).includes(q)) : []);
function findCompanies(db, { query }) {
  const q = lc(query).trim();
  const list = (db.companies || []).filter(
    (c) => !q || lc(c.name).includes(q) || liveLocations(c).some((l) => lc(l.name).includes(q)) || contactsMatching(c, q).length,
  );
  const rows = list.slice(0, MAX_ROWS).map((c) => {
    const contracts = (db.agreements || []).filter((a) => a.companyId === c.id && !['Expired', 'Ended', 'Cancelled', 'Declined'].includes(a.status));
    const who = contactsMatching(c, q);
    return {
      id: c.id,
      name: c.name,
      locations: liveLocations(c).map((l) => ({ id: l.id, name: l.name })),
      pricing_status: companyPricingStatus(c, db.policies, db.defaults).label,
      contracts: contracts.map((a) => ({ id: a.id, number: a.number, status: a.status })),
      ...(who.length ? { matched_contacts: who.map((ct) => ({ name: ct.name, email: ct.email, location: ct.locations || null })) } : {}),
    };
  });
  return {
    data: { companies: rows, total: list.length },
    ui: {
      type: 'table',
      kind: 'company',
      title: q ? `Companies matching “${query}”` : 'Companies',
      columns: [
        { key: 'name', label: 'Company' },
        { key: 'locations', label: 'Locations' },
        { key: 'pricing', label: 'Pricing' },
        { key: 'contracts', label: 'Contracts' },
        ...(rows.some((r) => r.matched_contacts) ? [{ key: 'contact', label: 'Contact' }] : []),
      ],
      rows: rows.map((r) => ({
        id: r.id,
        label: r.name,
        cells: {
          name: r.name,
          locations: r.locations.map((l) => l.name).join(', ') || '—',
          pricing: r.pricing_status,
          contracts: r.contracts.map((a) => `${a.number} · ${a.status}`).join(', ') || '—',
          contact: (r.matched_contacts || []).map((ct) => ct.email || ct.name).join(', ') || '—',
        },
      })),
      empty: 'No company matches.',
    },
  };
}

// ── Companies in Shopify ─────────────────────────────────────────────────────
// Each company in the store's Shopify (the Add company list's source), the app
// company it's linked to, and its locations not in the app yet — matched as the Add
// company list matches them (by id or name).
export function shopifyDirectory(state) {
  return shopifyCompanies(state.shopifyNewLocations).map((shp) => {
    const linked = (state.db.companies || []).find((c) => c.shopifyCompanyId === shp.id || c.name === shp.name) || null;
    const has = (l) => (linked?.locations || []).some((x) => x.id === l.id || x.name === l.name);
    return { shp, linked, remaining: (shp.locations || []).filter((l) => !has(l)) };
  });
}
export const directoryState = (r) => (!r.linked ? 'Not in the app' : r.remaining.length ? `In the app, ${r.remaining.length} location${r.remaining.length === 1 ? '' : 's'} not added` : 'In the app');

function findShopifyCompanies(db, { query, include_added }, state) {
  const q = lc(query).trim();
  const list = shopifyDirectory(state).filter(
    (r) =>
      (include_added || !r.linked || r.remaining.length) &&
      (!q || [r.shp.name, ...(r.shp.locations || []).map((l) => l.name), ...(r.shp.contacts || []).flatMap((c) => [c.name, c.email])].some((x) => lc(x).includes(q))),
  );
  const rows = list.slice(0, MAX_ROWS).map((r) => ({
    id: r.shp.id,
    name: r.shp.name,
    in_app: directoryState(r),
    app_company_id: r.linked?.id || null,
    locations_not_in_app: r.remaining.map((l) => ({ id: l.id, name: l.name, payment_terms: l.terms, ordering: l.ordering })),
    contacts: (r.shp.contacts || []).map((c) => ({ name: c.name, email: c.email, role: c.role || null, location: c.location || null })),
  }));
  return {
    data: { shopify_companies: rows, total: list.length, note: 'Companies in Shopify. prepare_add_companies brings them into the app with their locations and contacts.' },
    ui: {
      type: 'table',
      kind: 'shopify_company',
      title: q ? `Shopify companies matching “${query}”` : 'Shopify companies not in the app',
      columns: [
        { key: 'name', label: 'Company' },
        { key: 'locations', label: 'Locations to add' },
        { key: 'contacts', label: 'Contacts' },
        { key: 'state', label: 'In the app' },
      ],
      rows: rows.map((r) => ({
        id: r.id,
        label: r.name,
        tone: r.locations_not_in_app.length ? null : 'subdued',
        cells: {
          name: r.name,
          locations: r.locations_not_in_app.map((l) => l.name).join(', ') || '—',
          contacts: [...new Set(r.contacts.map((c) => c.email || c.name))].join(', ') || '—',
          state: r.in_app,
        },
      })),
      empty: q ? 'No company in Shopify matches.' : 'Every company in Shopify is already in the app.',
    },
  };
}

// ── confirm_company ──────────────────────────────────────────────────────────
// One company for the merchant to confirm, with Yes / No: their answer is their next
// message. A company in the app, or one in Shopify not in the app yet.
function confirmCompany(db, { company_id, shopify_company_id, matched_by, question }, state) {
  let title;
  let lines;
  if (company_id) {
    const c = needCompany(db, company_id);
    title = c.name;
    lines = [
      { label: 'Locations', value: liveLocations(c).map((l) => l.name).join(', ') || '—' },
      { label: 'Contacts', value: [...new Set((c.contacts || []).map((ct) => (ct.email ? `${ct.name} · ${ct.email}` : ct.name)))].join(', ') || '—' },
      { label: 'Pricing', value: companyPricingStatus(c, db.policies, db.defaults).label },
    ];
  } else if (shopify_company_id) {
    const r = shopifyDirectory(state).find((x) => x.shp.id === shopify_company_id);
    if (!r) throw new ToolError(`No company in Shopify has the id "${shopify_company_id}".`);
    title = r.shp.name;
    lines = [
      { label: 'Locations', value: (r.shp.locations || []).map((l) => l.name).join(', ') || '—' },
      { label: 'Contacts', value: [...new Set((r.shp.contacts || []).map((ct) => (ct.email ? `${ct.name} · ${ct.email}` : ct.name)))].join(', ') || '—' },
      { label: 'In the app', value: directoryState(r) },
    ];
  } else throw new ToolError('Give company_id or shopify_company_id.');
  return {
    data: { shown_to_merchant: title, waiting_for: 'the merchant’s answer, in their next message' },
    ui: {
      type: 'confirm',
      title,
      subtitle: matched_by ? `Found by ${matched_by}` : null,
      lines,
      question: question || 'Is this the company?',
      options: [
        { label: 'Yes, this company', prompt: `Yes, ${title} is the company.` },
        { label: 'No', prompt: `No, ${title} isn't the company I mean.` },
      ],
    },
  };
}

// A holder's pricing of a kind, in resolution order, with where each stands.
function pricingAt(db, company, location, kind) {
  const own = !!location && hasOwnSlot(location, kind);
  const holder = own ? location : company;
  const entries = kind === 'base' ? companyBaseEntries(holder, db.policies) : companyQuantityEntries(holder, db.policies);
  return {
    source: own ? 'location' : 'company',
    list: entries.map((e) => {
      const gate = kind === 'base' ? (basePriceableNow(e.policy, holder) ? null : gateReason(e.policy)) : e.policy.status === 'Inactive' ? 'Turned off' : null;
      return {
        id: e.id,
        name: e.policy.name,
        priority: e.priority,
        from: e.byContract ? `Contract ${contractNo(db, e.id) || ''}`.trim() : own ? 'Location list' : 'Company list',
        state: gate || 'Applies',
        calculation: pricingCalc(e.policy, db),
        products: pricingProducts(e.policy, db),
      };
    }),
  };
}

function getCompany(db, { company_id }) {
  const c = needCompany(db, company_id);
  const locs = liveLocations(c);
  const locations = (locs.length ? locs : [null]).map((l) => {
    const base = pricingAt(db, c, l, 'base');
    const quantity = pricingAt(db, c, l, 'quantity');
    const limits = l
      ? locationLimits(db, c.id, l.id).map((x) => ({
          id: x.limit.id,
          name: x.limit.name,
          from: limitLevelText(x),
          rules: x.rules.map((r) => `${r.text}${r.replacedBy ? ` (replaced by ${r.replacedBy.name})` : ''}`),
        }))
      : [];
    return {
      id: l?.id || null,
      name: l?.name || c.name,
      ordering: l?.ordering,
      payment_terms: l?.terms,
      catalog: l ? locationCatalog(l, db.products).name : undefined,
      contract: l ? activeAt(db, c, l.id)?.number || null : null,
      base_pricing: base,
      quantity_pricing: quantity,
      order_limits: limits,
    };
  });
  const contracts = (db.agreements || []).filter((a) => a.companyId === c.id).map((a) => ({ id: a.id, number: a.number, name: a.name, status: a.status, dates: agreementDatesLabel(a), locations: contractLocations(db, a) }));
  const list = (x) => (x.list.length ? x.list.map((p) => `${p.name}${p.state !== 'Applies' ? ` (${p.state})` : ''}${p.from.startsWith('Contract') ? ` · ${p.from}` : ''}`).join(', ') : 'None');
  return {
    data: { id: c.id, name: c.name, auto_add_locations: !!c.autoAddLocations, locations, contracts },
    ui: {
      type: 'card',
      kind: 'company',
      id: c.id,
      title: c.name,
      subtitle: `${locs.length} location${locs.length === 1 ? '' : 's'} · ${companyPricingStatus(c, db.policies, db.defaults).label}`,
      sections: [
        ...locations.map((l) => ({
          heading: l.name,
          note: [l.contract ? `Contract ${l.contract}` : null, l.ordering, l.payment_terms].filter(Boolean).join(' · '),
          lines: [
            { label: `Base pricing (${l.base_pricing.source === 'location' ? 'own list' : 'company list'})`, value: list(l.base_pricing) },
            { label: `Quantity pricing (${l.quantity_pricing.source === 'location' ? 'own list' : 'company list'})`, value: list(l.quantity_pricing) },
            ...(l.id ? [{ label: 'Order limits', value: l.order_limits.map((x) => `${x.name} · ${x.from}`).join(', ') || 'None' }] : []),
          ],
        })),
        { heading: 'Contracts', lines: contracts.length ? contracts.map((a) => ({ label: `${a.number} · ${a.status}`, value: `${a.name || 'Untitled'} · ${a.dates || 'No dates'} · ${a.locations}` })) : [{ label: '', value: 'None' }] },
      ],
    },
  };
}

function findPricing(db, { query, company_id, location_id, kind }) {
  if (company_id) {
    const c = needCompany(db, company_id);
    const l = needLocation(c, location_id, { optional: true });
    const kinds = kind ? [kind] : ['base', 'quantity'];
    const rows = kinds.flatMap((k) => pricingAt(db, c, l, k).list.map((p, i) => ({ ...p, kind: k, order: i + 1 })));
    const where = l ? `${l.name} · ${c.name}` : c.name;
    return {
      data: {
        where,
        note: 'In the order prices are resolved, per kind: contract pricing first, then by priority (lower first). The first one that applies and covers a product prices it.',
        pricing: rows,
      },
      ui: {
        type: 'table',
        kind: 'pricing',
        title: `Pricing at ${where}`,
        note: 'In the order a price is worked out: contract pricing first, then by priority.',
        columns: [
          { key: 'order', label: '#' },
          { key: 'name', label: 'Pricing' },
          { key: 'calculation', label: 'Calculation' },
          { key: 'from', label: 'From' },
          { key: 'state', label: 'State' },
        ],
        rows: rows.map((r) => ({
          id: r.id,
          label: r.name,
          tone: r.state === 'Applies' ? null : 'subdued',
          cells: { order: `${r.kind === 'base' ? 'B' : 'Q'}${r.order}`, name: `${r.name} · P${r.priority}`, calculation: r.calculation, from: r.from, state: r.state },
        })),
        empty: 'No pricing here: buyers pay Shopify prices.',
      },
    };
  }
  const q = lc(query).trim();
  const list = (db.policies || []).filter((p) => (!kind || kindOf(p) === kind) && (!q || lc(p.name).includes(q)));
  const rows = list.slice(0, MAX_ROWS).map((p) => ({
    id: p.id,
    name: p.name,
    kind: kindOf(p),
    audience: p.audienceType === 'd2c' ? 'Customers' : 'B2B',
    status: policyStatus(p, db).label,
    priority: Number(p.priority) || 0,
    calculation: pricingCalc(p, db),
    products: pricingProducts(p, db),
    used_by: policyUsage(p, db),
    contract: isContractTerm(p) ? contractNo(db, p.id) : null,
  }));
  return {
    data: { pricing: rows, total: list.length },
    ui: {
      type: 'table',
      kind: 'pricing',
      title: q ? `Pricing matching “${query}”` : 'Pricing',
      columns: [
        { key: 'name', label: 'Pricing' },
        { key: 'calculation', label: 'Calculation' },
        { key: 'used', label: 'Used by' },
        { key: 'status', label: 'Status' },
      ],
      rows: rows.map((r) => ({
        id: r.id,
        label: r.name,
        cells: { name: `${r.name} · ${r.kind === 'base' ? 'Base' : 'Quantity'}`, calculation: r.calculation, used: r.contract ? `Contract ${r.contract}` : r.used_by, status: r.status },
      })),
      empty: 'No pricing matches.',
    },
  };
}

function getPricing(db, { pricing_id }) {
  const p = needPricing(db, pricing_id);
  const kind = kindOf(p);
  const productTitle = (vid) => {
    for (const pr of db.products || []) {
      const v = productVariants(pr).find((x) => x.id === vid);
      if (v) return `${pr.title}${productVariants(pr).length > 1 ? ` · ${v.title}` : ''}`;
    }
    return vid;
  };
  const rules = (p.conditionalRules || []).map((r, i) => ({ number: i + 1, applies_to: `${ruleTypeLabel(r)}: ${ruleValuesSummary(r)}`, rule: r.rule, value_type: r.valueType, value: r.value, label: ruleAdjustmentLabel(r) }));
  const variants = Object.entries(p.variantAdjustments || {}).map(([vid, a]) => ({ variant_id: vid, product: productTitle(vid), rule: a.rule, value_type: a.valueType, value: a.value, label: ruleAdjustmentLabel(a) }));
  const ag = isContractTerm(p) ? contractOf(db, p.id) : null;
  const holders = pricingHolders(db, p);
  const data = {
    id: p.id,
    name: p.name,
    kind,
    audience: p.audienceType === 'd2c' ? 'customers (D2C)' : 'B2B companies',
    status: policyStatus(p, db).label,
    priority: Number(p.priority) || 0,
    dates: p.startDate || p.endDate ? `${p.startDate || '…'} to ${p.endDate || 'no end'}` : 'No dates',
    products: pricingProducts(p, db),
    default_adjustment: kind === 'base' ? { rule: p.pricingRule, value_type: p.valueType, value: p.value, label: adjustmentOf({ rule: p.pricingRule, valueType: p.valueType, value: p.value }) } : undefined,
    conditional_rules: rules,
    variant_prices: variants,
    quantity_breaks: kind === 'quantity' ? p.volumeRanges || [] : undefined,
    contract: ag ? { id: ag.id, number: ag.number, status: ag.status } : null,
    holders,
    used_by: policyUsage(p, db),
  };
  return {
    data,
    ui: {
      type: 'card',
      kind: 'pricing',
      id: p.id,
      title: p.name,
      subtitle: `${kind === 'base' ? 'Base' : 'Quantity'} pricing · Priority ${data.priority} · ${data.status}${ag ? ` · Contract ${ag.number}` : ''}`,
      sections: [
        {
          heading: 'Calculation',
          lines: [
            { label: 'Products', value: data.products },
            ...(kind === 'base' ? [{ label: 'Default', value: data.default_adjustment.label }] : [{ label: 'Quantity breaks', value: pricingCalc(p, db) }]),
            ...rules.map((r) => ({ label: `Rule ${r.number} · ${r.applies_to}`, value: r.label })),
            ...variants.slice(0, 12).map((v) => ({ label: v.product, value: v.label })),
            ...(variants.length > 12 ? [{ label: '', value: `+${variants.length - 12} more variant prices` }] : []),
          ],
        },
        { heading: 'Who has it', lines: ag ? [{ label: `Contract ${ag.number}`, value: `${ag.status} · ${contractLocations(db, ag)}` }] : holders.length ? holders.map((h) => ({ label: h.company, value: h.locations })) : [{ label: '', value: data.used_by }] },
        { heading: 'Dates', lines: [{ label: '', value: data.dates }] },
      ],
    },
  };
}

function findProducts(db, { query }) {
  const q = lc(query).trim();
  const list = (db.products || []).filter(
    (p) =>
      !q ||
      lc(p.title).includes(q) ||
      lc(p.sku).includes(q) ||
      lc(p.vendor).includes(q) ||
      lc(p.productType).includes(q) ||
      (p.tags || []).some((t) => lc(t) === q) ||
      productVariants(p).some((v) => lc(v.id).includes(q)),
  );
  const rows = list.slice(0, 30).map((p) => ({
    sku: p.sku,
    title: p.title,
    vendor: p.vendor,
    type: p.productType,
    variants: productVariants(p).map((v) => ({ id: v.id, title: v.title, price: v.list ?? p.list })),
  }));
  return {
    data: { products: rows, total: list.length },
    ui: {
      type: 'table',
      kind: 'product',
      title: `Products matching “${query}”`,
      columns: [
        { key: 'title', label: 'Product' },
        { key: 'variants', label: 'Variants · Shopify price' },
        { key: 'vendor', label: 'Vendor' },
      ],
      rows: rows.map((r) => ({
        id: r.sku,
        label: r.title,
        cells: { title: `${r.title} · ${r.sku}`, variants: r.variants.map((v) => `${v.title} ${money(v.price)}`).join(', '), vendor: r.vendor || '—' },
      })),
      empty: 'No product matches.',
    },
  };
}

function explainPrice(db, { company_id, location_id, product }) {
  const c = needCompany(db, company_id);
  const l = needLocation(c, location_id);
  const { product: pr, variants } = findProduct(db, product);
  const where = l ? `${l.name} · ${c.name}` : c.name;
  const notes = [];
  const steps = [];
  let decided = null;
  ['base', 'quantity'].forEach((kind) => {
    const own = !!l && hasOwnSlot(l, kind);
    const holder = own ? l : c;
    const entries = kind === 'base' ? companyBaseEntries(holder, db.policies) : companyQuantityEntries(holder, db.policies);
    if (own && kind === 'base') notes.push(`${l.name} has its own base pricing list, so ${c.name}'s company list doesn't apply there.`);
    entries.forEach((e) => {
      const p = e.policy;
      const from = e.byContract ? `Contract ${contractNo(db, p.id) || ''}`.trim() : own ? 'Location list' : 'Company list';
      const step = { id: p.id, name: p.name, kind, priority: e.priority, from };
      if (decided) return steps.push({ ...step, status: 'unreached', detail: `Not reached: ${decided.name} already prices it` });
      const gate = kind === 'base' ? (basePriceableNow(p, holder) ? null : gateReason(p)) : p.status === 'Inactive' ? 'Turned off' : null;
      if (gate) return steps.push({ ...step, status: 'skipped', detail: gate });
      const covers = kind === 'base' ? baseInScope(p, pr) : quantityInScope(p, pr);
      if (!covers) return steps.push({ ...step, status: 'skipped', detail: `Doesn't cover this product (${pricingProducts(p, db)})` });
      decided = p;
      return steps.push({ ...step, status: 'decides', detail: e.byContract ? 'Applies first: an Active contract gives it here' : 'First one in order that applies and covers this product' });
    });
  });
  const cat = l ? locationCatalog(l, db.products) : null;
  if (cat && l.catalog && !cat.skus.includes(pr.sku)) notes.push(`${pr.title} isn't in ${l.name}'s catalog (${cat.name}): its buyers can't buy it.`);
  const contract = l ? activeAt(db, c, l.id) : null;
  if (contract) notes.push(`Contract ${contract.number} is Active here: its pricing comes before every other.`);
  if (!decided) notes.push('No pricing here covers this product, so buyers pay the Shopify price.');
  const prices = variants.slice(0, 8).map((v) => {
    const r = resolveDetail(c, pr, db.policies, v, l);
    const b = decided ? policyPriceBreakdown(decided, pr, v) : null;
    const how = !b
      ? 'Shopify price'
      : b.override != null
        ? `Fixed price for this variant in ${decided.name}`
        : b.rule
          ? `Rule ${b.rule.index + 1} of ${decided.name} (${ruleTypeLabel(decided.conditionalRules[b.rule.index])}: ${ruleValuesSummary(decided.conditionalRules[b.rule.index])}, ${ruleAdjustmentLabel(decided.conditionalRules[b.rule.index])})`
          : `Default of ${decided.name} (${adjustmentOf({ rule: decided.pricingRule, valueType: decided.valueType, value: decided.value })})`;
    return { variant_id: v.id, variant: v.title, shopify_price: v.list ?? pr.list, price: r.price, decided_by: r.decidedBy, how };
  });
  return {
    data: { where, product: { sku: pr.sku, title: pr.title }, prices, order: steps, notes },
    ui: {
      type: 'explain',
      title: `${pr.title} at ${where}`,
      prices: prices.map((x) => ({ label: variants.length > 1 ? x.variant : pr.title, before: money(x.shopify_price), value: money(x.price), detail: x.how })),
      steps,
      notes,
    },
  };
}

function findOrderLimits(db, { query, company_id, location_id }) {
  if (company_id && location_id) {
    const c = needCompany(db, company_id);
    const l = needLocation(c, location_id);
    const list = locationLimits(db, c.id, l.id);
    const where = `${l.name} · ${c.name}`;
    const rows = list.map((x) => ({
      id: x.limit.id,
      name: x.limit.name,
      kind: LIMIT_KINDS[x.limit.kind]?.label || x.limit.kind,
      from: limitLevelText(x),
      over_maximum: x.limit.maxAction === 'review' ? 'Sent for review' : 'Blocks checkout',
      rules: x.rules.map((r) => ({ text: r.text, replaced_by: r.replacedBy?.name || null, partly_replaced: (r.partly || []).map((p) => `${p.label} by ${p.by.name}`) })),
    }));
    return {
      data: {
        where,
        note: "Order: a contract's limit outranks the location's, then the company's, then store-wide; at the same level the newest wins. A replaced rule doesn't apply.",
        limits: rows,
      },
      ui: {
        type: 'table',
        kind: 'limit',
        title: `Order limits at ${where}`,
        note: 'Strongest first: contract, location, company, store-wide.',
        columns: [
          { key: 'name', label: 'Limit' },
          { key: 'rules', label: 'Rules' },
          { key: 'from', label: 'From' },
        ],
        rows: rows.map((r) => ({
          id: r.id,
          label: r.name,
          cells: {
            name: `${r.name} · ${r.over_maximum}`,
            rules: r.rules.map((x) => `${x.text}${x.replaced_by ? ` — replaced by ${x.replaced_by}` : ''}${x.partly_replaced.length ? ` — ${x.partly_replaced.join(', ')}` : ''}`).join(' · '),
            from: r.from,
          },
        })),
        empty: 'No order limits reach this location.',
      },
    };
  }
  const q = lc(query).trim();
  const c = company_id ? needCompany(db, company_id) : null;
  const list = (db.limits || []).filter(
    (x) => (!q || lc(x.name).includes(q)) && (!c || (x.companyIds || []).includes(c.id) || (x.locationKeys || []).some((k) => k.startsWith(`${c.id}::`)) || x.storeWide || Object.keys(x.contractAt || {}).some((k) => k.startsWith(`${c.id}::`))),
  );
  const rows = list.slice(0, MAX_ROWS).map((x) => ({
    id: x.id,
    name: x.name,
    kind: LIMIT_KINDS[x.kind]?.label || x.kind,
    state: limitState(x),
    targets: isContractTerm(x) ? `Contract ${contractNo(db, x.id) || ''}`.trim() : limitTargetsLabel(x, db),
    rules: limitSummary(x, db),
    over_maximum: x.maxAction === 'review' ? 'Sent for review' : 'Blocks checkout',
  }));
  return {
    data: { limits: rows, total: list.length },
    ui: {
      type: 'table',
      kind: 'limit',
      title: c ? `Order limits for ${c.name}` : 'Order limits',
      columns: [
        { key: 'name', label: 'Limit' },
        { key: 'rules', label: 'Rules' },
        { key: 'targets', label: 'Applies to' },
        { key: 'state', label: 'State' },
      ],
      rows: rows.map((r) => ({ id: r.id, label: r.name, tone: r.state === 'Active' ? null : 'subdued', cells: { name: r.name, rules: r.rules, targets: r.targets, state: r.state } })),
      empty: 'No order limit matches.',
    },
  };
}

function checkCart(db, { company_id, location_id, lines }) {
  const c = needCompany(db, company_id);
  const l = needLocation(c, location_id);
  if (!Array.isArray(lines) || !lines.length) throw new ToolError('Give the cart lines.');
  const items = lines.map((x) => {
    const { product, variants } = findProduct(db, x.product);
    const v = variants[0];
    const qty = Math.max(1, Math.round(Number(x.quantity) || 1));
    const price = resolveDetail(c, product, db.policies, v, l).price;
    return { sku: product.sku, title: product.title, variant: v.title, qty, price, total: Math.round(price * qty * 100) / 100 };
  });
  const subtotal = Math.round(items.reduce((s, x) => s + x.total, 0) * 100) / 100;
  const orders = (c.orders || []).filter((o) => !o.locationId || o.locationId === l.id);
  const spent = spentSoFar(orders, TODAY);
  const problems = cartProblems(db, c.id, l.id, items.map((x) => ({ sku: x.sku, title: x.title, qty: x.qty })), subtotal, spent);
  const levels = new Map(locationLimits(db, c.id, l.id).map((x) => [x.limit.id, limitLevelText(x)]));
  const out = problems.map((p) => ({
    effect: p.type === 'review' ? 'Can go as an order request (review)' : 'Blocks checkout',
    message: p.message,
    limit_id: p.limit?.id,
    limit: p.limit?.name,
    from: levels.get(p.limit?.id) || null,
    period: p.period,
  }));
  const where = `${l.name} · ${c.name}`;
  return {
    data: { where, lines: items, subtotal, ordered_this_week: spent.week, ordered_this_month: spent.month, problems: out, can_check_out: !out.length },
    ui: {
      type: 'explain',
      title: `Cart at ${where} · ${money(subtotal)}`,
      prices: items.map((x) => ({ label: `${x.title}${x.variant && x.variant !== 'Default' ? ` · ${x.variant}` : ''} × ${x.qty}`, value: money(x.total), detail: `${money(x.price)} each` })),
      steps: out.length
        ? out.map((p) => ({ id: p.limit_id, name: p.limit || 'Limit', from: p.from || '', status: p.effect.startsWith('Blocks') ? 'blocks' : 'review', detail: `${p.effect}: ${p.message}` }))
        : [{ name: 'Order limits', status: 'decides', detail: 'Nothing stops this cart: it can check out.' }],
      notes: spent.week || spent.month ? [`Already ordered here: ${money(spent.week)} this week, ${money(spent.month)} this month (counted by weekly and monthly maximums).`] : [],
    },
  };
}

function contractBrief(db, a) {
  const c = companyById(db, a.companyId);
  return {
    id: a.id,
    number: a.number,
    name: a.name || 'Untitled',
    company_id: a.companyId,
    company: c?.name || '—',
    status: a.status,
    waiting: pendingNote(a) || null,
    dates: agreementDatesLabel(a) || 'No dates',
    locations: contractLocations(db, a),
    terms: { base: termNames(db, a.terms?.base), quantity: termNames(db, a.terms?.quantity), limits: termNames(db, a.terms?.limits, true) },
    term_ids: { base: a.terms?.base || [], quantity: a.terms?.quantity || [], limits: a.terms?.limits || [] },
  };
}

function findContracts(db, { company_id, status }) {
  if (company_id) needCompany(db, company_id);
  const list = (db.agreements || []).filter((a) => (!company_id || a.companyId === company_id) && (!status || a.status === status));
  const rows = list.slice(0, MAX_ROWS).map((a) => contractBrief(db, a));
  return {
    data: { contracts: rows, total: list.length },
    ui: {
      type: 'table',
      kind: 'contract',
      title: 'Contracts',
      columns: [
        { key: 'number', label: 'Contract' },
        { key: 'company', label: 'Company' },
        { key: 'dates', label: 'Dates' },
        { key: 'status', label: 'Status' },
      ],
      rows: rows.map((r) => ({ id: r.id, label: `${r.number} ${r.name}`, cells: { number: `${r.number} · ${r.name}`, company: `${r.company} · ${r.locations}`, dates: r.dates, status: r.waiting ? `${r.status} · ${r.waiting}` : r.status } })),
      empty: 'No contract matches.',
    },
  };
}

function getContract(db, { contract_id }) {
  const a = needContract(db, contract_id);
  const b = contractBrief(db, a);
  const data = {
    ...b,
    buyer_must_approve: !!a.approval,
    version: a.version || 0,
    auto_add_locations: a.applyLater ?? !a.locationIds,
    history: (a.history || []).slice(0, 6).map((h) => ({ version: h.version, date: h.date, note: h.note })),
  };
  return {
    data,
    ui: {
      type: 'card',
      kind: 'contract',
      id: a.id,
      title: `${a.number} · ${b.name}`,
      subtitle: `${b.company} · ${a.status}${b.waiting ? ` · ${b.waiting}` : ''}`,
      sections: [
        { heading: 'Terms', lines: [{ label: 'Base pricing', value: b.terms.base.join(', ') || 'None' }, { label: 'Quantity pricing', value: b.terms.quantity.join(', ') || 'None' }, { label: 'Order limits', value: b.terms.limits.join(', ') || 'None' }] },
        { heading: 'Where and when', lines: [{ label: 'Locations', value: b.locations }, { label: 'Dates', value: b.dates }, { label: 'Buyer must approve', value: a.approval ? 'Yes' : 'No' }] },
        ...(data.history.length ? [{ heading: 'Versions', lines: data.history.map((h) => ({ label: `Version ${h.version} · ${h.date}`, value: h.note || '' })) }] : []),
      ],
    },
  };
}

// ── Order requests, registrations, quotes ────────────────────────────────────
function findOrderRequests(db, { company_id }) {
  if (company_id) needCompany(db, company_id);
  const list = heldOrders(db).filter((x) => !company_id || x.company.id === company_id);
  const rows = list.slice(0, MAX_ROWS).map(({ order, company, location }) => ({
    order_id: order.id,
    company_id: company.id,
    company: company.name,
    location_id: location?.id || null,
    location: location?.name || order.location || null,
    amount: order.amount || 0,
    date: order.date || null,
    reason: heldReason(order, db),
  }));
  return {
    data: { order_requests: rows, total: list.length, note: 'Orders an order maximum sent for the merchant’s review. prepare_order_decision approves (the buyer gets an invoice) or declines one.' },
    ui: {
      type: 'table',
      kind: 'order',
      title: 'Order requests waiting for review',
      columns: [
        { key: 'order', label: 'Order' },
        { key: 'where', label: 'Where' },
        { key: 'amount', label: 'Amount' },
        { key: 'reason', label: 'Why it waits' },
      ],
      rows: rows.map((r) => ({ id: r.order_id, label: r.order_id, cells: { order: `${r.order_id}${r.date ? ` · ${r.date}` : ''}`, where: `${r.location ? `${r.location} · ` : ''}${r.company}`, amount: money(r.amount), reason: r.reason } })),
      empty: 'No order is waiting for review.',
    },
  };
}

const MATCH_LABEL = { same: 'Already a contact there', contact: 'Contact at another company', company: 'Company name already in the app', customer: 'Existing Shopify customer' };
function findRegistrations(db, { status, query }) {
  const q = lc(query).trim();
  const list = (db.registrations || []).filter(
    (r) => (!status || r.status === status) && (!q || [r.company, r.email, fullName(r)].some((x) => lc(x).includes(q))),
  );
  const rows = list.slice(0, MAX_ROWS).map((r) => {
    const d = r.status === 'pending' ? registrationDuplicates(db, r) : null;
    return {
      id: r.id,
      company: r.company || null,
      buyer: fullName(r),
      email: r.email,
      status: r.status,
      submitted: r.submittedAt || null,
      match: d?.kind ? MATCH_LABEL[d.kind] : null,
      match_company: d?.contactOf?.name || d?.company?.name || null,
      merge_into: d ? d.mergeTargets.map((c) => ({ id: c.id, name: c.name })) : [],
      needs_choice: !!d?.blocking,
      message: r.message || null,
    };
  });
  return {
    data: {
      registrations: rows,
      total: list.length,
      form: !db.hasRegistrationForm ? 'none' : db.registrationFormOff ? 'off' : db.registrationFormPublished ? 'live' : 'draft',
      note: 'needs_choice: it matches a contact or company already in the app, so it is merged (into merge_into) or approved as new (create_new), not just approved.',
    },
    ui: {
      type: 'table',
      kind: 'registration',
      title: q ? `Registrations matching “${query}”` : status ? `${REG_STATUS[status]?.label || status} registrations` : 'Registrations',
      columns: [
        { key: 'who', label: 'Registration' },
        { key: 'email', label: 'Email' },
        { key: 'status', label: 'Status' },
        { key: 'match', label: 'Match' },
      ],
      rows: rows.map((r) => ({ id: r.id, label: r.company || r.buyer, cells: { who: `${registrationLabel({ ...r, firstName: r.buyer, lastName: '' })}${r.submitted ? ` · ${r.submitted}` : ''}`, email: r.email, status: REG_STATUS[r.status]?.label || r.status, match: r.match ? `${r.match}${r.match_company ? ` · ${r.match_company}` : ''}` : '—' } })),
      empty: 'No registration matches.',
    },
  };
}

function findQuotes(db, { company_id, status }) {
  if (company_id) needCompany(db, company_id);
  const list = (db.quotes || []).filter((q) => (!company_id || q.company === company_id) && (!status || q.status === status));
  const title = (sku) => (db.products || []).find((p) => p.sku === sku)?.title || sku;
  const rows = list.slice(0, MAX_ROWS).map((q) => ({
    id: q.id,
    company_id: q.company,
    company: companyById(db, q.company)?.name || '—',
    location: q.location || null,
    buyer: q.buyer || null,
    status: q.status,
    updated: q.updated || q.created || null,
    lines: (q.lines || []).map((l) => ({ sku: l.sku, product: title(l.sku), quantity: l.qty, quoted_price: l.quoted ?? null })),
  }));
  return {
    data: { quotes: rows, total: list.length, rfq_app_installed: !!db.rfqAppInstalled, note: 'Quotes come from the O:Request a Quote app and are read-only here. Deal Closed quotes can become pricing (prepare_pricing_from_quotes).' },
    ui: {
      type: 'table',
      kind: 'quote',
      title: 'Quotes',
      columns: [
        { key: 'quote', label: 'Quote' },
        { key: 'where', label: 'Where' },
        { key: 'lines', label: 'Products' },
        { key: 'status', label: 'Status' },
      ],
      rows: rows.map((r) => ({
        id: r.id,
        label: r.id,
        cells: {
          quote: `${r.id}${r.updated ? ` · ${r.updated}` : ''}`,
          where: `${r.location ? `${r.location} · ` : ''}${r.company}`,
          lines: r.lines.map((l) => `${l.product} × ${l.quantity}${l.quoted_price != null ? ` @ ${money(l.quoted_price)}` : ''}`).join(', '),
          status: r.status,
        },
      })),
      empty: db.rfqAppInstalled ? 'No quote matches.' : 'Quotes come from the O:Request a Quote app, which isn’t installed.',
    },
  };
}

// ── Prepare tools: a proposal the merchant previews, edits and applies ────────
let proposalSeq = 0;
function prepare(tool) {
  return (db, input, state) => {
    const id = `pr${Date.now().toString(36)}${(proposalSeq += 1)}`;
    const proposal = { id, tool, params: JSON.parse(JSON.stringify(input || {})) };
    // Built here once so a bad input comes back to the model now, and so it hears
    // what the merchant will see (proposals.js builds it again on every render).
    const built = buildProposal(state, proposal);
    return {
      data: { proposal_id: id, shown_to_merchant: built.title, mode: built.mode, impact: built.impactText, validation: built.validation.map((v) => `${v.tone}: ${v.text}`) },
      ui: { type: 'proposal', proposal },
    };
  };
}

function suggestNextActions(db, { actions }) {
  const list = (actions || []).filter((a) => a && a.label && a.prompt).slice(0, 3);
  return { data: { shown: list.length }, ui: { type: 'suggestions', actions: list } };
}

const TOOLS = {
  find_companies: findCompanies,
  find_shopify_companies: findShopifyCompanies,
  get_company: getCompany,
  find_pricing: findPricing,
  get_pricing: getPricing,
  find_products: findProducts,
  explain_price: explainPrice,
  find_order_limits: findOrderLimits,
  check_cart: checkCart,
  find_contracts: findContracts,
  get_contract: getContract,
  prepare_pricing_change: prepare('prepare_pricing_change'),
  prepare_pricing_for_company: prepare('prepare_pricing_for_company'),
  prepare_pricing_removal: prepare('prepare_pricing_removal'),
  prepare_add_companies: prepare('prepare_add_companies'),
  prepare_new_pricing: prepare('prepare_new_pricing'),
  confirm_company: confirmCompany,
  prepare_contract: prepare('prepare_contract'),
  prepare_limit_change: prepare('prepare_limit_change'),
  find_order_requests: findOrderRequests,
  find_registrations: findRegistrations,
  find_quotes: findQuotes,
  ...Object.fromEntries(
    [
      'prepare_new_limit',
      'prepare_limit_delete',
      'prepare_pricing_delete',
      'prepare_pricing_assign_many',
      'prepare_default_pricing',
      'prepare_company_settings',
      'prepare_pricing_from_quotes',
      'prepare_contract_edit',
      'prepare_contract_action',
      'prepare_company_removal',
      'prepare_buyer_change',
      'prepare_location_edit',
      'prepare_order_decision',
      'prepare_registration_decision',
      'prepare_registration_form',
    ].map((n) => [n, prepare(n)]),
  ),
  suggest_next_actions: suggestNextActions,
};

// Run one tool call on the app's current state: { content (for the tool_result),
// isError, ui }.
export function runTool(state, name, input) {
  const fn = TOOLS[name];
  if (!fn) return { content: `Unknown tool ${name}.`, isError: true, ui: null };
  try {
    const { data, ui } = fn(state.db, input || {}, state);
    // A lookup made on the way shows folded into one line; the merchant can open it.
    const folded = ui && ['table', 'card', 'explain'].includes(ui.type) && !input?.show_merchant;
    return { content: JSON.stringify(data), isError: false, ui: folded ? { type: 'lookup', title: ui.title, count: ui.type === 'table' ? ui.rows.length : null, inner: ui } : ui };
  } catch (e) {
    const message = e instanceof ToolError ? e.message : `The tool failed: ${e.message}`;
    return { content: message, isError: true, ui: { type: 'error', text: message } };
  }
}
