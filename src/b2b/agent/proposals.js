// What a prepare_* tool proposes, built from the app's current state each time the
// panel draws it (so it follows the data, and the merchant's edits to it).
//
// A proposal never changes anything itself. It is a list of the screens' own actions
// (store.jsx): `applySteps` (Apply — the same actions the merchant's clicks would
// dispatch, run in one go) and `editorSteps` (open the app's own editor with it filled
// in). Its preview runs those actions on the state as it is (runAgentSteps), so what
// it shows — before/after, who is affected, and what the store's own rules turn down
// — is what applying it does.
import { money } from '../format.js';
import { newBaseBuilder, newQuantityBuilder, newRule } from '../builders.js';
import { quoteToBasePricing } from '../dbHelpers.js';
import { runAgentSteps } from '../store.jsx';
import { COLLECTIONS } from '../data/constants.js';
import {
  TODAY,
  kindOf,
  slotIds,
  resolveDetail,
  productVariants,
  withContractPricing,
  policyById,
  policyUsage,
  hasOwnSlot,
  pricingLocationsLabel,
  baseInScope,
  quantityInScope,
  ruleTypeLabel,
  ruleValuesSummary,
  ruleAdjustmentLabel,
} from '../pricing.js';
import {
  liveContractPricing,
  isContractTerm,
  contractOf,
  contractsGiving,
  withStagedTerms,
  isLive,
  PAST_STATUSES,
  canEndAgreement,
  canCancelAgreement,
  canDeleteAgreement,
  endRequestOf,
  sellerBusyOf,
  pendingVersionOf,
  proposalState,
  cancelRequestOf,
  liveChangeRequestOf,
  latestRequestOf,
  declineOf,
  extendedEndDate,
  pendingNote,
} from '../agreements.js';
import { locationLimits, limitSummary, limitState, newLimit, newProductRule, normalizeLimit, productRules, limitTargetsLabel, limitKey, canReview, isD2CLimit, PERIODS } from '../limits.js';
import { registrationDuplicates, isD2CRegistration, registrationLabel } from '../registrations.js';
import { PAYMENT_TERM_OPTIONS, ORDER_SUBMISSION, TAX_SETTINGS, ROLE_OPTIONS } from '../components/LocationModals.jsx';
import { isHeld, heldReason } from '../components/HeldOrders.jsx';
import { LIVE } from '../live/shopifyLive.js';
import {
  ToolError,
  liveLocations,
  companyById,
  needCompany,
  needLocation,
  needPricing,
  needLimit,
  needContract,
  findProduct,
  pricingCalc,
  pricingProducts,
  pricingHolders,
  shopifyDirectory,
} from './tools.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const RULES = [
  { value: 'decrease', label: 'Decrease' },
  { value: 'increase', label: 'Increase' },
  { value: 'set', label: 'Set price' },
  { value: 'keep', label: 'Shopify price' },
];
const VALUE_TYPES = [
  { value: 'percentage', label: '%' },
  { value: 'amount', label: 'Amount' },
];
const adjText = (r) =>
  !r || r.rule === 'keep' || !Number(r.value)
    ? 'Shopify price'
    : r.rule === 'set'
      ? `Set to ${r.value_type === 'amount' || r.valueType === 'amount' ? money(r.value) : `${r.value}%`}`
      : `${(r.value_type || r.valueType) === 'amount' ? money(r.value) : `${r.value}%`} ${r.rule === 'increase' ? 'over' : 'off'}`;
const fromApi = (a) => ({ rule: a.rule, valueType: a.value_type ?? a.valueType ?? 'percentage', value: Number(a.value) });
const returnToOf = (state) => ({ view: state.view, selectedCompany: state.selectedCompany, companyTab: state.companyTab, selectedLocation: state.selectedLocation });

// ── Who's affected ───────────────────────────────────────────────────────────
// The companies a change can reprice: their pricing lists changed, or they hold a
// pricing that changed, or a contract's pricing there did.
function touchedCompanies(before, after) {
  const was = new Map((before.policies || []).map((p) => [p.id, JSON.stringify(p)]));
  const changed = new Set();
  (after.policies || []).forEach((p) => was.get(p.id) !== JSON.stringify(p) && changed.add(p.id));
  (before.policies || []).forEach((p) => !(after.policies || []).some((x) => x.id === p.id) && changed.add(p.id));
  const slots = (c) => JSON.stringify([c?.pricing, (c?.locations || []).map((l) => l.pricing)]);
  const holds = (c) => !!c && ['base', 'quantity'].some((k) => [c, ...(c.locations || [])].some((h) => slotIds(h, k).some((id) => changed.has(id))));
  const contracts = (db) => JSON.stringify(liveContractPricing(db));
  // A contract's pricing, or the store's default pricing, can reach any company.
  const allMoved = contracts(before) !== contracts(after) || JSON.stringify(before.defaults || {}) !== JSON.stringify(after.defaults || {});
  return (after.companies || [])
    .filter((c) => {
      const b = companyById(before, c.id);
      return allMoved || slots(b) !== slots(c) || holds(b) || holds(c);
    })
    .map((c) => c.id);
}
// Every price that differs between two states, at the companies a change touches.
function priceChanges(before, after) {
  const ids = touchedCompanies(before, after);
  const products = (after.products || []).slice(0, 400);
  const prices = (db) =>
    withContractPricing(liveContractPricing(db), () => {
      const out = new Map();
      ids.forEach((cid) => {
        const c = companyById(db, cid);
        if (!c) return;
        const locs = liveLocations(c);
        (locs.length ? locs : [null]).forEach((l) =>
          products.forEach((p) =>
            productVariants(p).forEach((v) => out.set(`${cid}|${l?.id || ''}|${v.id}`, { c, l, p, v, r: resolveDetail(c, p, db.policies, v, l) })),
          ),
        );
      });
      return out;
    });
  const was = prices(before);
  const now = prices(after);
  const rows = [];
  now.forEach((x, key) => {
    const b = was.get(key);
    if (!b || b.r.price === x.r.price) return;
    rows.push({
      company: x.c.name,
      location: x.l?.name || null,
      product: `${x.p.title}${productVariants(x.p).length > 1 ? ` · ${x.v.title}` : ''}`,
      before: b.r.price,
      after: x.r.price,
      shopify: x.v.list ?? x.p.list,
      by: x.r.decidedBy,
    });
  });
  const where = new Set(rows.map((r) => `${r.company}|${r.location}`));
  return {
    rows,
    companies: new Set(rows.map((r) => r.company)).size,
    locations: where.size,
    products: new Set(rows.map((r) => r.product)).size,
  };
}
function priceImpact(changes) {
  const { rows } = changes;
  const summary = rows.length
    ? `${s(rows.length, 'price')} change at ${s(changes.locations, 'location')} of ${s(changes.companies, 'company', 'companies')} · ${s(changes.products, 'product')}`
    : 'No price changes for any company';
  return {
    summary,
    columns: ['Where', 'Product', 'Before', 'After'],
    rows: rows.slice(0, 40).map((r) => [r.location ? `${r.location} · ${r.company}` : r.company, r.product, money(r.before), money(r.after)]),
    more: Math.max(0, rows.length - 40),
  };
}
// The preview: the state after the steps, and what the store said (its toast).
function preview(state, steps) {
  const next = runAgentSteps(state, steps);
  return { next, toast: next.toast !== state.toast ? next.toast : null };
}
function refused(state, p) {
  if (p.next.db !== state.db) return null;
  return p.toast && /^Part of /.test(p.toast) ? p.toast : 'Nothing would change.';
}
const dupIds = (db) => {
  const seen = new Set();
  return [...(db.policies || []), ...(db.limits || [])].map((x) => x.id).filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
};

// ── Editable fields ──────────────────────────────────────────────────────────
const at = (params, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), params);
function put(params, path, value) {
  const next = clone(params);
  const keys = path.split('.');
  let o = next;
  keys.slice(0, -1).forEach((k) => {
    if (o[k] == null || typeof o[k] !== 'object') o[k] = {};
    o = o[k];
  });
  if (value === undefined) delete o[keys.at(-1)];
  else o[keys.at(-1)] = value;
  return next;
}
// The three inputs of an adjustment at `path` (whole object written; `current` fills
// the parts not set yet).
function adjustmentFields(params, path, label, current) {
  const now = { rule: current.rule || 'decrease', value_type: current.valueType || current.value_type || 'percentage', value: Number(current.value) || 0, ...(at(params, path) || {}) };
  const set = (k) => (p, v) => put(p, path, { ...now, [k]: k === 'value' ? Number(v) : v });
  return [
    { id: `${path}.rule`, label: `${label}`, type: 'select', options: RULES, value: now.rule, set: set('rule') },
    { id: `${path}.value_type`, label: 'Unit', type: 'select', options: VALUE_TYPES, value: now.value_type, set: set('value_type'), hidden: now.rule === 'keep' },
    { id: `${path}.value`, label: 'Value', type: 'number', value: now.value, set: set('value'), hidden: now.rule === 'keep' },
  ];
}
// Which of a company's locations: all of them (and ones added later), or the ticked ones.
function locationsField(c, params, path = 'location_ids') {
  const locs = liveLocations(c);
  if (locs.length < 2) return [];
  const picked = at(params, path);
  return [
    {
      id: path,
      label: 'Locations',
      type: 'checklist',
      options: locs.map((l) => ({ value: l.id, label: l.name })),
      value: picked?.length ? picked : locs.map((l) => l.id),
      set: (p, v) => put(p, path, v.length && v.length < locs.length ? v : undefined),
    },
  ];
}
// A list the merchant can untick items of (`exclude` keeps them as options).
function includeField(id, label, items, params) {
  if (!items.length) return [];
  const out = params.exclude || [];
  return [
    {
      id,
      label,
      type: 'checklist',
      options: items.map((x) => ({ value: x.id, label: x.name })),
      value: items.filter((x) => !out.includes(x.id)).map((x) => x.id),
      set: (p, v) => put(p, 'exclude', [...out.filter((x) => !items.some((i) => i.id === x)), ...items.filter((i) => !v.includes(i.id)).map((i) => i.id)]),
    },
  ];
}
const included = (params, list) => list.filter((x) => !(params.exclude || []).includes(x.id));
// Each quantity break's value, editable.
const breakFields = (list, path) =>
  (list || []).map((b, i) => ({
    id: `${path}.${i}`,
    label: `${b.from}${b.to ? `–${b.to}` : '+'} units: ${b.value_type === 'amount' ? 'amount' : '%'} off`,
    type: 'number',
    value: Number(b.value) || 0,
    set: (p, v) => put(p, `${path}.${i}.value`, Number(v)),
  }));

// ── prepare_pricing_change ───────────────────────────────────────────────────
function changedPricing(p, ch, db) {
  const next = clone(p);
  if (ch.name != null && String(ch.name).trim()) next.name = String(ch.name).trim();
  if (ch.priority != null) next.priority = Math.max(0, Math.min(99, Math.round(Number(ch.priority) || 0)));
  if (ch.status) next.status = ch.status;
  if (ch.adjustment) {
    if (kindOf(p) !== 'base') throw new ToolError(`${p.name} is a quantity pricing: it has quantity breaks, not a default adjustment.`);
    const a = fromApi(ch.adjustment);
    Object.assign(next, { pricingRule: a.rule, valueType: a.valueType, value: a.value });
  }
  (ch.rule_values || []).forEach((r) => {
    const i = Number(r.rule_number) - 1;
    const rule = next.conditionalRules?.[i];
    if (!rule) throw new ToolError(`${p.name} has no rule ${r.rule_number} (it has ${(p.conditionalRules || []).length}).`);
    next.conditionalRules[i] = { ...rule, ...(r.rule ? { rule: r.rule } : {}), ...(r.value_type ? { valueType: r.value_type } : {}), value: Number(r.value) };
  });
  (ch.variant_prices || []).forEach((v) => {
    if (kindOf(p) !== 'base') throw new ToolError(`${p.name} is a quantity pricing: variant prices are for base pricing.`);
    const a = fromApi(v);
    next.variantAdjustments = { ...(next.variantAdjustments || {}), [v.variant_id]: { rule: a.rule, valueType: a.valueType, value: a.value } };
    next.explicitEnabled = true;
  });
  // Rules by their number now: delete some, reorder the rest, then add new ones last.
  const rules = (next.conditionalRules || []).map((r, i) => ({ r, n: i + 1 }));
  const known = (n) => {
    if (!rules.some((x) => x.n === Number(n))) throw new ToolError(`${p.name} has no rule ${n} (it has ${rules.length}).`);
    return Number(n);
  };
  const gone = (ch.delete_rule_numbers || []).map(known);
  let kept = rules.filter((x) => !gone.includes(x.n));
  if (ch.rule_order?.length) {
    const order = ch.rule_order.map(known);
    if (order.length !== kept.length || kept.some((x) => !order.includes(x.n))) throw new ToolError(`rule_order lists every rule kept, once: ${kept.map((x) => x.n).join(', ')}.`);
    kept = order.map((n) => kept.find((x) => x.n === n));
  }
  if (ch.add_rules?.length && kindOf(p) !== 'base') throw new ToolError(`${p.name} is a quantity pricing: conditional rules are for base pricing.`);
  if (gone.length || ch.rule_order?.length || ch.add_rules?.length) next.conditionalRules = [...kept.map((x) => x.r), ...(ch.add_rules || []).map((r, i) => ruleFromApi(db, r, `New rule ${i + 1}`))];
  if (ch.products) Object.assign(next, scopeOf(db, ch.products));
  if (ch.quantity_breaks) {
    if (kindOf(p) !== 'quantity') throw new ToolError(`${p.name} is a base pricing: quantity breaks are for quantity pricing.`);
    next.volumeRanges = breaksOf(ch.quantity_breaks);
  }
  if ('start_date' in ch) next.startDate = ch.start_date || '';
  if ('end_date' in ch) Object.assign(next, { endDate: ch.end_date || '', hasEndDate: !!ch.end_date });
  return next;
}

// ── Products, quantity breaks, conditional rules, dates ──────────────────────
// What a pricing (or a product limit's rule) covers: { type: 'all' | 'products' |
// 'collections', products: [SKU or title], collections: [names] }.
function scopeOf(db, spec, label = 'Products') {
  if (!spec || spec.type === 'all') return { scopeType: 'all' };
  if (spec.type === 'collections') {
    const cols = [...new Set(spec.collections || [])];
    if (!cols.length) throw new ToolError(`${label}: say which collections.`);
    const unknown = cols.filter((c) => !COLLECTIONS[c]);
    if (unknown.length) throw new ToolError(`No collection is called ${unknown.map((x) => `"${x}"`).join(', ')}. Collections: ${Object.keys(COLLECTIONS).slice(0, 40).join(', ')}.`);
    return { scopeType: 'collection', selectedCollections: cols, collection: cols[0] };
  }
  if (spec.type === 'products') {
    const skus = [...new Set((spec.products || []).map((x) => findProduct(db, x).product.sku))];
    if (!skus.length) throw new ToolError(`${label}: say which products.`);
    return { scopeType: 'products', selectedProducts: skus };
  }
  throw new ToolError(`${label}: type is all, products or collections.`);
}
function breaksOf(list) {
  if (!Array.isArray(list) || !list.length) throw new ToolError('Give the quantity breaks.');
  return list.map((b) => ({
    from: Math.round(Number(b.from)),
    to: b.to == null || b.to === '' ? null : Math.round(Number(b.to)),
    valueType: b.value_type || 'percentage',
    value: Number(b.value) || 0,
  }));
}
function breakChecks(ranges, out) {
  ranges.forEach((r, i) => {
    const n = `Break ${i + 1}`;
    if (!(r.from >= 1)) out.push({ tone: 'critical', text: `${n}: it starts at a quantity of 1 or more.` });
    if (r.to != null && r.to < r.from) out.push({ tone: 'critical', text: `${n}: it ends before it starts.` });
    if (r.to == null && i < ranges.length - 1) out.push({ tone: 'critical', text: `${n} has no end, so the breaks after it never apply.` });
    const prev = ranges[i - 1];
    if (prev && prev.to != null && r.from <= prev.to) out.push({ tone: 'critical', text: `${n} overlaps break ${i}.` });
    if (prev && prev.to != null && r.from > prev.to + 1) out.push({ tone: 'warning', text: `Quantities ${prev.to + 1}–${r.from - 1} get no break.` });
    if (r.value < 0) out.push({ tone: 'critical', text: `${n}: the value can't be negative.` });
    if (r.valueType === 'percentage' && r.value > 100) out.push({ tone: 'critical', text: `${n}: a discount can't be over 100%.` });
  });
}
const RULE_FIELDS = ['all', 'collection', 'vendor', 'tag', 'productType'];
const PRODUCT_FIELD = { vendor: (p) => [p.vendor], productType: (p) => [p.productType], tag: (p) => p.tags || [] };
function ruleFromApi(db, r, label) {
  const field = r.applies_to?.field || 'all';
  if (!RULE_FIELDS.includes(field)) throw new ToolError(`${label}: applies_to.field is one of ${RULE_FIELDS.join(', ')}.`);
  const values = field === 'all' ? [] : [...new Set(r.applies_to.values || [])];
  if (field !== 'all' && !values.length) throw new ToolError(`${label}: say which ${field} values.`);
  if (field === 'collection') {
    const unknown = values.filter((c) => !COLLECTIONS[c]);
    if (unknown.length) throw new ToolError(`${label}: no collection is called ${unknown.map((x) => `"${x}"`).join(', ')}.`);
  }
  if (PRODUCT_FIELD[field]) {
    const unknown = values.filter((v) => !(db.products || []).some((p) => PRODUCT_FIELD[field](p).includes(v)));
    if (unknown.length) throw new ToolError(`${label}: no product has the ${field} ${unknown.map((x) => `"${x}"`).join(', ')}.`);
  }
  if (!r.rule || r.rule === 'keep') throw new ToolError(`${label}: a rule changes the price (decrease, increase or set).`);
  return { ...newRule(field), conditions: [{ field, operator: 'is', values }], rule: r.rule, valueType: r.value_type || 'percentage', value: Number(r.value) || 0 };
}
const ruleLine = (r, i) => `${i + 1}. ${ruleTypeLabel(r)}: ${ruleValuesSummary(r)} → ${ruleAdjustmentLabel(r)}`;
const rulesText = (list) => (list || []).map(ruleLine).join(' · ') || 'None';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function dateChecks(start, end, out) {
  if (start && !DAY.test(start)) out.push({ tone: 'critical', text: `Start date ${start} isn't a date (YYYY-MM-DD).` });
  if (end && !DAY.test(end)) out.push({ tone: 'critical', text: `End date ${end} isn't a date (YYYY-MM-DD).` });
  if (start && end && end < start) out.push({ tone: 'critical', text: 'It ends before it starts.' });
  if (end && end < TODAY) out.push({ tone: 'warning', text: `It ends in the past (${end}).` });
}
const datesText = (x) => (x.startDate && x.startDate > TODAY ? `From ${x.startDate}` : 'From now') + (x.endDate ? ` to ${x.endDate}` : ', no end');
function adjustmentChecks(list, out) {
  list.forEach(({ label, a }) => {
    if (!a || a.rule === 'keep') return;
    if (!(Number(a.value) >= 0)) out.push({ tone: 'critical', text: `${label}: the value can't be negative.` });
    else if (a.rule === 'decrease' && a.valueType === 'percentage' && Number(a.value) > 100) out.push({ tone: 'critical', text: `${label}: a discount can't be over 100%.` });
    else if (a.rule === 'decrease' && a.valueType === 'percentage' && Number(a.value) === 100) out.push({ tone: 'warning', text: `${label}: 100% off makes products free.` });
  });
}

function pricingChange(state, params) {
  const db = state.db;
  const p = needPricing(db, params.pricing_id);
  const ch = params.changes || {};
  const next = changedPricing(p, ch, db);
  const ag = isContractTerm(p) ? contractOf(db, p.id) : null;
  const company = params.apply_to === 'company' ? needCompany(db, params.company_id) : null;
  const locIds = company && params.location_ids?.length ? params.location_ids.map((id) => needLocation(company, id).id) : null;
  const kind = kindOf(p);
  const heldHere = company && [company, ...liveLocations(company)].some((h) => slotIds(h, kind).includes(p.id));
  const editorSteps = ag
    ? [{ type: 'OPEN_EDITOR', policy: next }]
    : [
        { type: 'OPEN_EDITOR', policy: next, context: company ? { mode: 'edit', companyId: company.id } : null },
        ...(company && locIds ? [{ type: 'EDITOR_CONTEXT_PATCH', patch: { locationIds: locIds, applyLater: false } }] : []),
        ...(company && !locIds && !heldHere ? [{ type: 'EDITOR_CONTEXT_PATCH', patch: { locationIds: null, applyLater: true } }] : []),
      ];
  const applySteps = ag ? null : [...editorSteps, { type: 'SAVE_EDITOR' }];

  const validation = [];
  const compare = [];
  const row = (label, a, b) => a !== b && compare.push({ label, before: a, after: b });
  row('Name', p.name, next.name);
  row('Priority', String(Number(p.priority) || 0), String(Number(next.priority) || 0));
  row('Status', p.status || 'Active', next.status || 'Active');
  if (kind === 'base') row('Default', adjText({ rule: p.pricingRule, valueType: p.valueType, value: p.value }), adjText({ rule: next.pricingRule, valueType: next.valueType, value: next.value }));
  if (ch.delete_rule_numbers?.length || ch.rule_order?.length || ch.add_rules?.length) row('Rules', rulesText(p.conditionalRules), rulesText(next.conditionalRules));
  else (next.conditionalRules || []).forEach((r, i) => row(`Rule ${i + 1}`, adjText(p.conditionalRules?.[i]), adjText(r)));
  row('Products', pricingProducts(p, db), pricingProducts(next, db));
  if (kind === 'quantity') row('Quantity breaks', pricingCalc(p, db), pricingCalc(next, db));
  row('Dates', datesText(p), datesText(next));
  Object.entries(next.variantAdjustments || {}).forEach(([vid, a]) => row(`Variant ${vid}`, adjText((p.variantAdjustments || {})[vid]), adjText(a)));
  adjustmentChecks(
    [
      ...(ch.adjustment ? [{ label: 'Default', a: { rule: next.pricingRule, valueType: next.valueType, value: next.value } }] : []),
      ...(ch.rule_values || []).map((r) => ({ label: `Rule ${r.rule_number}`, a: next.conditionalRules[Number(r.rule_number) - 1] })),
      ...(ch.variant_prices || []).map((v) => ({ label: v.variant_id, a: fromApi(v) })),
      ...(ch.add_rules || []).map((r, i) => ({ label: `New rule ${i + 1}`, a: fromApi(r) })),
    ],
    validation,
  );
  if (ch.quantity_breaks) breakChecks(next.volumeRanges, validation);
  if ('start_date' in ch || 'end_date' in ch) dateChecks(next.startDate, next.endDate, validation);
  (ch.variant_prices || []).forEach((v) => {
    if (!(db.products || []).some((pr) => productVariants(pr).some((x) => x.id === v.variant_id))) validation.push({ tone: 'critical', text: `No product has the variant ${v.variant_id}.` });
  });

  let impact = null;
  if (ag) {
    validation.push({ tone: 'info', text: `${p.name} is part of contract ${ag.number}: it changes only in the contract editor, as a new version of the contract.` });
  } else {
    const pv = preview(state, applySteps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    if (pv.toast === 'Pricing forked') {
      const fork = (pv.next.db.policies || []).find((x) => !(db.policies || []).some((y) => y.id === x.id));
      validation.push({
        tone: 'info',
        text: heldHere
          ? `Others also have ${p.name}: ${company.name} gets its own copy${fork ? `, “${fork.name}”` : ''}, and the others keep it as it is.`
          : `${company.name} doesn't have ${p.name} yet: it gets its own copy${fork ? `, “${fork.name}”` : ''}.`,
      });
      if (fork) compare.push({ label: 'Who has it', before: policyUsage(p, db), after: `${company.name}: a copy` });
    } else if (!company) {
      const holders = pricingHolders(db, p);
      if (holders.length > 1) validation.push({ tone: 'info', text: `Changes it for everyone who has it: ${holders.map((h) => h.company).join(', ')}.` });
    }
    if (next.status === 'Inactive' && p.status !== 'Inactive') validation.push({ tone: 'warning', text: 'Turned off, it stops applying everywhere it is assigned.' });
    if (dupIds(pv.next.db).length > dupIds(db).length) validation.push({ tone: 'critical', text: `The copy would get an id already in use (${dupIds(pv.next.db).at(-1)}). Make it in the pricing editor instead.` });
    if (!why) {
      const changes = priceChanges(db, pv.next.db);
      impact = priceImpact(changes);
      const over = changes.rows.filter((r) => r.after > r.shopify).length;
      if (over) validation.push({ tone: 'warning', text: `${s(over, 'price')} would be above the Shopify price.` });
    }
  }

  const fields = [
    ...(kind === 'base' && (ch.adjustment || !(ch.rule_values || []).length) ? adjustmentFields(params, 'changes.adjustment', 'Default', next.pricingRule ? { rule: next.pricingRule, valueType: next.valueType, value: next.value } : {}) : []),
    ...(ch.rule_values || []).map((r, i) => ({
      id: `rule${r.rule_number}`,
      label: `Rule ${r.rule_number} value`,
      type: 'number',
      value: Number(r.value),
      set: (pp, v) => put(pp, `changes.rule_values.${i}.value`, Number(v)),
    })),
    ...(ch.variant_prices || []).map((v, i) => ({ id: `variant${i}`, label: `${v.variant_id} value`, type: 'number', value: Number(v.value), set: (pp, val) => put(pp, `changes.variant_prices.${i}.value`, Number(val)) })),
    ...(ch.priority != null ? [{ id: 'priority', label: 'Priority', type: 'number', value: Number(ch.priority), set: (pp, v) => put(pp, 'changes.priority', Number(v)) }] : []),
    ...breakFields(ch.quantity_breaks, 'changes.quantity_breaks'),
    ...('start_date' in ch ? [{ id: 'start', label: 'Starts', type: 'date', value: ch.start_date || '', set: (pp, v) => put(pp, 'changes.start_date', v || null) }] : []),
    ...('end_date' in ch ? [{ id: 'end', label: 'Ends', type: 'date', value: ch.end_date || '', set: (pp, v) => put(pp, 'changes.end_date', v || null) }] : []),
    ...(company && !ag ? locationsField(company, params) : []),
  ];

  return {
    title: `Change “${p.name}”${company ? ` for ${company.name}` : ''}`,
    subtitle: ag ? `Contract ${ag.number}` : company ? 'Only this company' : 'Everyone who has it',
    mode: ag ? 'editor' : 'apply',
    applySteps,
    editorSteps,
    editorLabel: ag ? `Open in ${ag.number}’s editor` : 'Open in pricing editor',
    compare,
    impact,
    validation,
    fields,
  };
}

// ── prepare_pricing_for_company ──────────────────────────────────────────────
function pricingForCompany(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const locIds = params.location_ids?.length ? params.location_ids.map((id) => needLocation(c, id).id) : null;
  const all = (params.pricing_ids || []).map((id) => needPricing(db, id));
  if (!all.length) throw new ToolError('Say which pricing to give.');
  const sources = included(params, all);
  const mode = params.mode === 'copy' ? 'copy' : 'assign';
  const validation = [];
  const compare = [];
  const steps = [];
  const d2c = sources.filter((p) => p.audienceType === 'd2c');
  d2c.forEach((p) => validation.push({ tone: 'warning', text: `${p.name} is a customer (D2C) pricing: it isn't given to companies, so it's left out.` }));
  const usable = sources.filter((p) => p.audienceType !== 'd2c');

  if (mode === 'assign') {
    const inContract = usable.filter(isContractTerm);
    inContract.forEach((p) => validation.push({ tone: 'warning', text: `${p.name} is part of contract ${contractOf(db, p.id)?.number || ''}: it can only be copied, so it's left out. Switch to an independent copy to include it.` }));
    const give = usable.filter((p) => !isContractTerm(p));
    give.forEach((p) => {
      const held = [c, ...liveLocations(c)].some((h) => slotIds(h, kindOf(p)).includes(p.id));
      if (held) validation.push({ tone: 'info', text: `${c.name} already has ${p.name}${locIds ? ' on some locations' : ''}.` });
    });
    ['base', 'quantity'].forEach((kind) => {
      const ids = give.filter((p) => kindOf(p) === kind).map((p) => p.id);
      if (!ids.length) return;
      steps.push(
        { type: 'OPEN_ASSIGN', companyId: c.id, mode: 'add', kind },
        { type: 'ASSIGN_SET', ids },
        ...(locIds ? [{ type: 'ASSIGN_PATCH', patch: { applyTo: 'some', locationIds: locIds, applyLater: false } }] : []),
        { type: 'ASSIGN_CONFIRM' },
      );
    });
    if (give.length) validation.push({ tone: 'info', text: 'Shared: a later change to this pricing changes it for every company that has it.' });
  } else {
    usable.forEach((src) => {
      const copy = clone(src);
      delete copy.id;
      delete copy.contractId;
      delete copy.forContracts;
      copy.type = 'Account-specific';
      copy.name = (usable.length === 1 && params.copy_name) || `${c.name} ${src.name}`;
      if (params.copy_adjustment && kindOf(src) === 'base') {
        const a = fromApi(params.copy_adjustment);
        Object.assign(copy, { pricingRule: a.rule, valueType: a.valueType, value: a.value });
      }
      steps.push(
        { type: 'OPEN_EDITOR', policy: copy, context: { mode: kindOf(src) === 'quantity' ? 'add-quantity' : 'add-base', companyId: c.id, ...(locIds ? { locationIds: locIds, applyLater: false } : {}) } },
        { type: 'SAVE_EDITOR' },
      );
      compare.push({ label: copy.name, before: `${src.name}: ${pricingCalc(src, db)}`, after: `New copy: ${pricingCalc({ ...src, ...copy }, db)}` });
      if (isContractTerm(src)) validation.push({ tone: 'info', text: `${src.name} comes from contract ${contractOf(db, src.id)?.number || ''}: the copy is a regular pricing, outside any contract.` });
      if (src.status === 'Inactive') validation.push({ tone: 'warning', text: `${src.name} is turned off, and so will its copy be.` });
    });
    if (params.copy_adjustment) adjustmentChecks([{ label: 'Copy', a: fromApi(params.copy_adjustment) }], validation);
    if (usable.length) validation.push({ tone: 'info', text: 'Independent: the copy can be changed without touching the original.' });
  }

  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    if (dupIds(pv.next.db).length > dupIds(db).length) validation.push({ tone: 'critical', text: `A copy would get an id already in use (${dupIds(pv.next.db).at(-1)}). Make it in the pricing editor instead.` });
    if (!why) {
      if (mode === 'assign') usable.filter((p) => !isContractTerm(p)).forEach((p) => compare.push({ label: `Who has ${p.name}`, before: policyUsage(p, db), after: policyUsage(p, pv.next.db) }));
      impact = priceImpact(priceChanges(db, pv.next.db));
    }
  } else validation.push({ tone: 'critical', text: 'Nothing to give.' });

  const fields = [
    {
      id: 'mode',
      label: 'How',
      type: 'select',
      options: [
        { value: 'assign', label: 'Share the same pricing' },
        { value: 'copy', label: 'Independent copy' },
      ],
      value: mode,
      set: (p, v) => put(p, 'mode', v),
    },
    ...includeField('pricing', 'Pricing', all, params),
    ...(mode === 'copy' && usable.length === 1 ? [{ id: 'copy_name', label: 'Copy name', type: 'text', value: params.copy_name || `${c.name} ${usable[0].name}`, set: (p, v) => put(p, 'copy_name', v) }] : []),
    ...(mode === 'copy' && usable.some((p) => kindOf(p) === 'base') && params.copy_adjustment
      ? adjustmentFields(params, 'copy_adjustment', 'Copy’s default', {})
      : []),
    ...locationsField(c, params),
  ];
  const names = usable.map((p) => p.name);
  return {
    title: `${mode === 'copy' ? 'Copy' : 'Give'} ${names.length === 1 ? `“${names[0]}”` : s(names.length, 'pricing', 'pricing')} ${mode === 'copy' ? 'for' : 'to'} ${c.name}`,
    subtitle: `${mode === 'copy' ? 'Independent copy' : 'Same pricing, shared'} · ${locIds ? s(locIds.length, 'location') : 'All locations'}`,
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields,
  };
}

// ── prepare_pricing_removal ──────────────────────────────────────────────────
// Takes pricing off a company's lists with the company page's own Remove actions:
// the whole company (its list, which locations added later get, and every location
// keeping its own list) or only some locations (each one's own list; a location
// following the company's list gets its own copy of it without this pricing, as on
// the location page). The pricing itself isn't changed. Pricing an Active contract
// gives there comes off only through the contract, as the Remove button says.
function pricingRemoval(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const locs = c.locations || [];
  let locIds = params.location_ids?.length ? [...new Set(params.location_ids.map((id) => needLocation(c, id).id))] : null;
  if (locIds && liveLocations(c).every((l) => locIds.includes(l.id))) locIds = null;
  const all = (params.pricing_ids || []).map((id) => needPricing(db, id));
  if (!all.length) throw new ToolError('Say which pricing to remove.');
  const validation = [];
  const compare = [];
  const steps = [];
  const removed = [];
  let offCompanyList = false;
  // Where a location gets a pricing of its kind: its own list, else the company's.
  const holds = (l, kind, id) => (hasOwnSlot(l, kind) ? slotIds(l, kind) : slotIds(c, kind)).includes(id);

  included(params, all).forEach((p) => {
    const kind = kindOf(p);
    const held = contractsGiving(db, c, p.id, locIds);
    if (held.length) {
      validation.push({ tone: 'warning', text: `${p.name} comes from contract ${held.map((a) => a.number).join(', ')}: it comes off only by editing the contract, so it's left out.` });
      return;
    }
    const own = [];
    if (!locIds) {
      if (slotIds(c, kind).includes(p.id)) {
        own.push({ type: kind === 'quantity' ? 'REMOVE_COMPANY_QUANTITY' : 'REMOVE_COMPANY_BASE', companyId: c.id, policyId: p.id });
        offCompanyList = true;
      }
      locs.forEach((l) => hasOwnSlot(l, kind) && slotIds(l, kind).includes(p.id) && own.push({ type: 'REMOVE_LOCATION_PRICING', companyId: c.id, locationId: l.id, kind, policyId: p.id }));
    } else {
      locIds.forEach((id) => {
        const l = locs.find((x) => x.id === id);
        if (holds(l, kind, p.id)) own.push({ type: 'REMOVE_LOCATION_PRICING', companyId: c.id, locationId: id, kind, policyId: p.id });
      });
    }
    if (!own.length) {
      validation.push({ tone: 'warning', text: `${c.name} doesn't have ${p.name}${locIds ? ' at those locations' : ''}, so there's nothing to remove.` });
      return;
    }
    steps.push(...own);
    removed.push(p);
  });

  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      const after = (pv.next.db.companies || []).find((x) => x.id === c.id);
      removed.forEach((p) => compare.push({ label: `Where ${c.name} gets ${p.name}`, before: pricingLocationsLabel(c, kindOf(p), p.id), after: pricingLocationsLabel(after, kindOf(p), p.id) }));
      impact = priceImpact(priceChanges(db, pv.next.db));
      if (offCompanyList) validation.push({ tone: 'info', text: `Locations added to ${c.name} later won't get it either.` });
      validation.push({ tone: 'info', text: 'Only takes it off this company: the pricing itself isn’t changed, and anyone else who has it keeps it.' });
    }
  } else validation.push({ tone: 'critical', text: 'Nothing to remove.' });

  const names = removed.length ? removed.map((p) => p.name) : included(params, all).map((p) => p.name);
  return {
    title: `Remove ${names.length === 1 ? `“${names[0]}”` : s(names.length, 'pricing', 'pricing')} from ${c.name}`,
    subtitle: locIds ? locIds.map((id) => locs.find((l) => l.id === id)?.name).join(', ') : 'All locations',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields: [...includeField('pricing', 'Pricing', all, params), ...locationsField(c, params)],
  };
}

// Why a new pricing for a company changes no price there: the pricing that still
// prices a product it covers comes before it.
function comesBefore(after, c, locIds, draft) {
  const co = companyById(after, c.id);
  const loc = liveLocations(co).find((l) => !locIds || locIds.includes(l.id)) || null;
  const covers = (pr) => (kindOf(draft) === 'base' ? baseInScope(draft, pr) : quantityInScope(draft, pr));
  const pr = (after.products || []).find(covers);
  const ahead = pr ? withContractPricing(liveContractPricing(after), () => resolveDetail(co, pr, after.policies, productVariants(pr)[0], loc)) : null;
  const first = ahead?.policy && ahead.policy.name !== draft.name ? ahead.policy : null;
  const ag = first && isContractTerm(first) ? contractOf(after, first.id) : null;
  return {
    tone: 'warning',
    text: !pr
      ? 'It covers no product.'
      : first
        ? `It changes no prices now: ${first.name}${ag ? ` from Active contract ${ag.number}` : ` (priority ${first.priority})`} comes before it${loc ? ` at ${loc.name}` : ''}.${ag ? ' A contract’s pricing always comes first.' : ' A lower priority number puts it first.'}`
        : 'It changes no prices now: other pricing comes before it.',
  };
}

// ── prepare_new_pricing ──────────────────────────────────────────────────────
// A new base or quantity pricing, made as the pricing editor makes it (its new-pricing
// defaults): on all products, chosen products or collections, with conditional rules
// and dates if asked. For one company it goes to the company's locations on save (as
// from the company page); without one it's made in the pricing library, given to
// nobody yet (as from the Pricing screen with no one picked).
function newPricing(state, params) {
  const db = state.db;
  const c = params.company_id ? needCompany(db, params.company_id) : null;
  const locIds = c && params.location_ids?.length ? params.location_ids.map((id) => needLocation(c, id).id) : null;
  const kind = params.kind === 'quantity' ? 'quantity' : 'base';
  const validation = [];
  const draft = kind === 'quantity' ? newQuantityBuilder() : newBaseBuilder();
  let what;
  if (kind === 'base') {
    if (!params.adjustment) throw new ToolError('Say the adjustment (for example 20% off).');
    const a = fromApi(params.adjustment);
    Object.assign(draft, { pricingRule: a.rule, valueType: a.valueType, value: a.value });
    adjustmentChecks([{ label: 'Default', a }, ...(params.rules || []).map((r, i) => ({ label: `Rule ${i + 1}`, a: fromApi(r) }))], validation);
    draft.conditionalRules = (params.rules || []).map((r, i) => ruleFromApi(db, r, `Rule ${i + 1}`));
    what = adjText({ rule: a.rule, value_type: a.valueType, value: a.value });
  } else {
    if (params.rules?.length) throw new ToolError('Conditional rules are for base pricing.');
    draft.volumeRanges = breaksOf(params.quantity_breaks);
    breakChecks(draft.volumeRanges, validation);
    what = pricingCalc(draft, db);
  }
  // A new quantity pricing starts on picked products in the editor: with none named, all.
  Object.assign(draft, scopeOf(db, params.products || { type: 'all' }));
  if (params.start_date) draft.startDate = params.start_date;
  if (params.end_date) Object.assign(draft, { endDate: params.end_date, hasEndDate: true });
  dateChecks(params.start_date, params.end_date, validation);
  if (params.priority != null) draft.priority = Math.max(0, Math.min(99, Math.round(Number(params.priority) || 0)));
  const name = String(params.name || '').trim() || `${c ? `${c.name} ` : ''}${kind === 'quantity' ? 'quantity breaks' : what}`;
  draft.name = name;
  const context = c ? { mode: kind === 'quantity' ? 'add-quantity' : 'add-base', companyId: c.id, ...(locIds ? { locationIds: locIds, applyLater: false } : {}) } : null;
  const applySteps = [{ type: 'OPEN_EDITOR', policy: draft, context }, { type: 'SAVE_EDITOR' }];
  const compare = [
    { label: 'Name', before: '—', after: name },
    { label: kind === 'quantity' ? 'Quantity breaks' : 'Adjustment', before: '—', after: what },
    { label: 'Products', before: '—', after: pricingProducts(draft, db) },
    ...(draft.conditionalRules?.length ? [{ label: 'Rules', before: '—', after: rulesText(draft.conditionalRules) }] : []),
    { label: 'Who gets it', before: '—', after: c ? `${c.name} · ${locIds ? locIds.map((id) => liveLocations(c).find((l) => l.id === id)?.name).join(', ') : 'All locations'}` : 'Nobody yet' },
    { label: 'Priority', before: '—', after: String(draft.priority) },
    ...(params.start_date || params.end_date ? [{ label: 'Dates', before: '—', after: datesText(draft) }] : []),
  ];
  let impact = null;
  const pv = preview(state, applySteps);
  const why = refused(state, pv);
  if (why) validation.push({ tone: 'critical', text: why });
  else {
    if (dupIds(pv.next.db).length > dupIds(db).length) validation.push({ tone: 'critical', text: `It would get an id already in use (${dupIds(pv.next.db).at(-1)}). Make it in the pricing editor instead.` });
    if (!c) validation.push({ tone: 'info', text: 'Made in the pricing library: nobody gets it until you give it to companies.' });
    const changes = priceChanges(db, pv.next.db);
    impact = c ? priceImpact(changes) : null;
    if (c && !changes.rows.length && (kind === 'quantity' || (draft.pricingRule !== 'keep' && draft.value))) validation.push(comesBefore(pv.next.db, c, locIds, draft));
  }
  return {
    title: c ? `New ${kind} pricing for ${c.name}` : `New ${kind} pricing`,
    subtitle: `${kind === 'base' ? 'Base' : 'Quantity'} pricing · ${pricingProducts(draft, db)}`,
    mode: 'apply',
    applySteps,
    editorSteps: [{ type: 'OPEN_EDITOR', policy: draft, context }],
    editorLabel: 'Open in pricing editor',
    compare,
    impact,
    validation,
    fields: [
      { id: 'name', label: 'Name', type: 'text', value: params.name || name, set: (p, v) => put(p, 'name', v || undefined) },
      ...(kind === 'base' ? adjustmentFields(params, 'adjustment', 'Adjustment', {}) : breakFields(params.quantity_breaks, 'quantity_breaks')),
      { id: 'priority', label: 'Priority', type: 'number', value: draft.priority, set: (p, v) => put(p, 'priority', v === '' ? undefined : Number(v)) },
      ...(c ? locationsField(c, params) : []),
    ],
  };
}

// ── prepare_add_companies ────────────────────────────────────────────────────
// Brings companies that exist in Shopify into the app with the Add company list's
// own action: each with its locations not in the app yet (minus the ones left out)
// and the contacts at them, as ticking them there does. A company already in the
// app gets its missing locations. The very first company comes in on its own.
function companiesToAdd(state, params) {
  const dir = shopifyDirectory(state);
  const all = (params.shopify_company_ids || []).map((id) => {
    const r = dir.find((x) => x.shp.id === id);
    if (!r) throw new ToolError(`No company in Shopify has the id "${id}". Use find_shopify_companies to get ids.`);
    return r;
  });
  if (!all.length) throw new ToolError('Say which Shopify companies to add.');
  const out = params.exclude_location_ids || [];
  const autoAdd = params.auto_add_locations !== false;
  const validation = [];
  let picked = included(params, all.map((r) => ({ ...r, id: r.shp.id }))).filter((r) => {
    if (r.remaining.length) return true;
    validation.push({ tone: 'warning', text: `${r.shp.name} is already in the app with all its locations.` });
    return false;
  });
  if (!(state.db.companies || []).length && picked.length > 1) {
    validation.push({ tone: 'warning', text: `The first company comes in on its own: only ${picked[0].shp.name} is added now.` });
    picked = picked.slice(0, 1);
  }
  const rows = [];
  picked = picked.filter((r) => {
    const locs = r.remaining.filter((l) => !out.includes(l.id));
    if (!locs.length) {
      validation.push({ tone: 'warning', text: `${r.shp.name}: every location is left out, so it isn't added.` });
      return false;
    }
    locs.forEach((l) => {
      const people = (r.shp.contacts || []).filter((c) => c.location === l.name || (!r.linked && !c.location));
      rows.push([r.shp.name, l.name, people.map((c) => c.email || c.name).join(', ') || '—']);
    });
    return true;
  });

  const steps = picked.length
    ? [
        { type: 'OPEN_ADD_COMPANY' },
        {
          type: 'ADD_COMPANY_PATCH',
          patch: { selected: picked.map((r) => r.shp.id), unticked: Object.fromEntries(picked.map((r) => [r.shp.id, r.remaining.filter((l) => out.includes(l.id)).map((l) => l.id)])), autoAddLocations: autoAdd },
        },
        { type: 'ADD_COMPANY_CONFIRM' },
      ]
    : [];
  const compare = [];
  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      picked.forEach((r) => {
        const after = (pv.next.db.companies || []).find((c) => c.shopifyCompanyId === r.shp.id || c.name === r.shp.name);
        const was = r.linked ? `${s(liveLocations(r.linked).length, 'location')} · ${s((r.linked.contacts || []).length, 'contact')}` : 'Not in the app';
        compare.push({ label: r.shp.name, before: was, after: after ? `${s(liveLocations(after).length, 'location')} · ${s((after.contacts || []).length, 'contact')}` : was });
      });
      const nNew = picked.filter((r) => !r.linked).length;
      impact = {
        summary: [nNew && `${s(nNew, 'company', 'companies')} added`, picked.length > nNew && `${s(picked.length - nNew, 'company', 'companies')} get more locations`, s(rows.length, 'location')].filter(Boolean).join(' · '),
        columns: ['Company', 'Location', 'Contacts'],
        rows,
        more: 0,
      };
      validation.push({ tone: 'info', text: 'Contacts come in with their location. New locations get Shopify prices until you give them pricing.' });
      if (autoAdd) validation.push({ tone: 'info', text: 'Locations created on these companies in Shopify later join them in the app too.' });
    }
  } else validation.push({ tone: 'critical', text: 'Nothing to add.' });

  // The locations of the companies ticked above, to leave some out.
  const locOptions = all
    .filter((r) => !(params.exclude || []).includes(r.shp.id))
    .flatMap((r) => r.remaining.map((l) => ({ value: l.id, label: `${l.name} · ${r.shp.name}` })));
  const fields = [
    ...includeField('companies', 'Companies', all.map((r) => ({ id: r.shp.id, name: r.shp.name })), params),
    ...(locOptions.length > 1
      ? [
          {
            id: 'locations',
            label: 'Locations',
            type: 'checklist',
            options: locOptions,
            value: locOptions.map((o) => o.value).filter((id) => !out.includes(id)),
            set: (p, v) => put(p, 'exclude_location_ids', locOptions.map((o) => o.value).filter((id) => !v.includes(id))),
          },
        ]
      : []),
    { id: 'auto', label: 'Add locations created in Shopify later', type: 'checkbox', value: autoAdd, set: (p, v) => put(p, 'auto_add_locations', !!v) },
  ];
  const names = picked.map((r) => r.shp.name);
  return {
    title: names.length === 1 ? `Add “${names[0]}” from Shopify` : `Add ${s(names.length || all.length, 'company', 'companies')} from Shopify`,
    subtitle: 'With their locations and contacts',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields,
  };
}

// ── prepare_contract ─────────────────────────────────────────────────────────
function contractDraft(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const locIds = params.location_ids?.length ? params.location_ids.map((id) => needLocation(c, id).id) : null;
  const pricingAll = [...(params.base_pricing_ids || []), ...(params.quantity_pricing_ids || [])].map((id) => needPricing(db, id));
  const limitAll = (params.limit_ids || []).map((id) => needLimit(db, id));
  const validation = [];
  const pricing = included(params, pricingAll).filter((p) => {
    if (p.audienceType !== 'd2c') return true;
    validation.push({ tone: 'warning', text: `${p.name} is a customer (D2C) pricing: contracts are for companies, so it's left out.` });
    return false;
  });
  const limits = included(params, limitAll).filter((l) => {
    if (l.audienceType !== 'd2c') return true;
    validation.push({ tone: 'warning', text: `${l.name} is a customer (D2C) limit: it's left out.` });
    return false;
  });
  const base = pricing.filter((p) => kindOf(p) === 'base').map((p) => p.id);
  const quantity = pricing.filter((p) => kindOf(p) === 'quantity').map((p) => p.id);
  const start = params.start_date || null;
  const end = params.end_date || null;
  if (start && !DAY.test(start)) validation.push({ tone: 'critical', text: `Start date ${start} isn't a date (YYYY-MM-DD).` });
  if (end && !DAY.test(end)) validation.push({ tone: 'critical', text: `End date ${end} isn't a date (YYYY-MM-DD).` });
  if (start && end && end < start) validation.push({ tone: 'critical', text: 'It ends before it starts.' });
  if (start && start < TODAY) validation.push({ tone: 'warning', text: `It starts in the past (${start}).` });
  const patch = { ...(params.name ? { name: params.name } : {}), ...(start ? { startDate: start } : {}), ...(end ? { endDate: end } : {}), approval: !!params.buyer_must_approve };
  const editorSteps = [
    { type: 'OPEN_AGREEMENT_EDITOR', companyId: c.id, ...(locIds ? { locationIds: locIds } : {}), returnTo: returnToOf(state) },
    { type: 'AGREEMENT_EDITOR_PATCH', patch },
    ...(base.length ? [{ type: 'COPY_INTO_AGREEMENT', key: 'base', ids: base }] : []),
    ...(quantity.length ? [{ type: 'COPY_INTO_AGREEMENT', key: 'quantity', ids: quantity }] : []),
    ...(limits.length ? [{ type: 'COPY_INTO_AGREEMENT', key: 'limits', ids: limits.map((l) => l.id) }] : []),
  ];
  const pv = preview(state, editorSteps);
  const draft = pv.next.agreementEditor?.draft;
  if (!draft) validation.push({ tone: 'critical', text: 'The contract editor couldn’t open for this company.' });
  if (!pricing.length && !limits.length) validation.push({ tone: 'warning', text: 'It has no pricing or limits yet: add them in the editor.' });
  pricing.filter(isContractTerm).forEach((p) => validation.push({ tone: 'info', text: `${p.name} comes from contract ${contractOf(db, p.id)?.number || ''}: this contract gets its own copy.` }));
  validation.push({ tone: 'info', text: 'Each pricing and limit goes in as the contract’s own copy. The contract editor checks overlaps with other contracts when you save, send it to the buyers or activate it.' });
  const locName = (ids) => (ids ? ids.map((id) => liveLocations(c).find((l) => l.id === id)?.name || id).join(', ') : 'All locations');
  const compare = draft
    ? [
        { label: 'Contract', before: '—', after: `${draft.number}${draft.name ? ` · ${draft.name}` : ''}` },
        { label: 'Locations', before: '—', after: locName(draft.locationIds) },
        { label: 'Dates', before: '—', after: `${draft.startDate || 'Today'} to ${draft.endDate || 'no end date'}` },
        { label: 'Buyer must approve', before: '—', after: draft.approval ? 'Yes: goes to the buyers first' : 'No' },
        { label: 'Base pricing', before: '—', after: base.map((id) => policyById(db.policies, id)?.name).join(', ') || 'None' },
        { label: 'Quantity pricing', before: '—', after: quantity.map((id) => policyById(db.policies, id)?.name).join(', ') || 'None' },
        { label: 'Order limits', before: '—', after: limits.map((l) => l.name).join(', ') || 'None' },
      ]
    : [];
  const fields = [
    { id: 'name', label: 'Name', type: 'text', value: params.name || '', set: (p, v) => put(p, 'name', v || undefined) },
    { id: 'start', label: 'Starts', type: 'date', value: draft?.startDate || start || '', set: (p, v) => put(p, 'start_date', v || undefined) },
    { id: 'end', label: 'Ends', type: 'date', value: end || '', set: (p, v) => put(p, 'end_date', v || undefined) },
    { id: 'approval', label: 'Buyer must approve', type: 'checkbox', value: !!params.buyer_must_approve, set: (p, v) => put(p, 'buyer_must_approve', !!v) },
    ...locationsField(c, params),
    ...includeField('pricing', 'Pricing', pricingAll, params),
    ...includeField('limits', 'Order limits', limitAll, params),
  ];
  return {
    title: `New contract for ${c.name}`,
    subtitle: 'Finished in the contract editor',
    mode: 'editor',
    applySteps: null,
    editorSteps,
    editorLabel: 'Open in contract editor',
    compare,
    impact: { summary: `Applies at ${locName(locIds)} of ${c.name} once it's Active.`, rows: [], columns: [] },
    validation,
    fields,
  };
}

// ── Order limits: change, new, delete ────────────────────────────────────────
const LIMIT_FIELDS = { min_value: 'minValue', max_value: 'maxValue', min_qty: 'minQty', max_qty: 'maxQty' };
const LIMIT_LABELS = { min_value: 'Minimum order value', max_value: 'Maximum order value', min_qty: 'Minimum quantity', max_qty: 'Maximum quantity' };
const setting = (v) => (v == null || v === '' ? { mode: 'inherit' } : { mode: 'set', value: Number(v) });
const settingNum = (x) => (x?.mode === 'set' ? Number(x.value) : null);
const PERIOD_TEXT = { order: 'Each order', week: 'Every order in a week', month: 'Every order in a month' };
// A stored limit with the merchant's settings (`ch`, the tools' snake_case names) on it.
function withLimitSpec(db, l, ch) {
  const next = clone(l);
  const label = next.name || 'This limit';
  if (ch.name != null && String(ch.name).trim()) next.name = String(ch.name).trim();
  if (ch.status) next.status = ch.status;
  if (ch.max_action) next.maxAction = ch.max_action;
  if (ch.period) {
    if (next.kind !== 'order') throw new ToolError(`${label} is a product limit: a week or month counts an order limit's maximum order value.`);
    next.period = ch.period;
  }
  if ('message' in ch) next.message = ch.message || '';
  if ('start_date' in ch) next.startDate = ch.start_date || null;
  if ('end_date' in ch) next.endDate = ch.end_date || null;
  Object.entries(LIMIT_FIELDS).forEach(([k, f]) => {
    if (!(k in ch)) return;
    if (next.kind !== 'order') throw new ToolError(`${label} is a product limit: its quantities go in product_rules or product_rule_values.`);
    next.settings = { ...(next.settings || {}), [f]: setting(ch[k]) };
  });
  if (ch.product_rules || ch.product_rule_values) {
    if (next.kind !== 'product') throw new ToolError(`${label} is an order limit: product rules are for product limits.`);
    const rules = ch.product_rules
      ? ch.product_rules.map((r, i) => ({ ...newProductRule(), ...scopeOf(db, r.products, `Rule ${i + 1}`), min: setting(r.min), max: setting(r.max), increment: setting(r.increment) }))
      : clone(productRules(next));
    (ch.product_rule_values || []).forEach((r) => {
      const rule = rules[Number(r.rule_number) - 1];
      if (!rule) throw new ToolError(`${label} has no rule ${r.rule_number} (it has ${rules.length}).`);
      ['min', 'max', 'increment'].forEach((f) => f in r && (rule[f] = setting(r[f])));
    });
    next.rules = rules;
  }
  if (ch.applies_to) {
    if (isD2CLimit(next)) throw new ToolError(`${label} is for customers (D2C): who it applies to is set in the order limit editor.`);
    const t = ch.applies_to;
    if (t.store_wide) Object.assign(next, { storeWide: true, companyIds: [], locationKeys: [] });
    else {
      const companyIds = [...new Set((t.company_ids || []).map((id) => needCompany(db, id).id))];
      const locationKeys = [...new Set((t.locations || []).map((x) => {
        const c = needCompany(db, x.company_id);
        return limitKey(c.id, needLocation(c, x.location_id).id);
      }))];
      if (!companyIds.length && !locationKeys.length) throw new ToolError('applies_to: store_wide, or company_ids and/or locations.');
      Object.assign(next, { storeWide: false, companyIds, locationKeys });
    }
  }
  return next;
}
function limitChecks(next, out) {
  const n = (f) => settingNum(next.settings?.[f]);
  if (next.kind === 'order') {
    Object.values(LIMIT_FIELDS).forEach((f) => n(f) != null && n(f) < 0 && out.push({ tone: 'critical', text: 'A limit can’t be negative.' }));
    if (n('minValue') != null && n('maxValue') != null && n('minValue') > n('maxValue')) out.push({ tone: 'critical', text: 'The minimum order value is over the maximum.' });
    if (n('minQty') != null && n('maxQty') != null && n('minQty') > n('maxQty')) out.push({ tone: 'critical', text: 'The minimum quantity is over the maximum.' });
    if (next.period && next.period !== 'order') {
      if (!PERIODS.includes(next.period)) out.push({ tone: 'critical', text: 'Weekly and monthly maximums aren’t available in this app.' });
      else if (n('maxValue') == null) out.push({ tone: 'warning', text: 'A week or month counts only the maximum order value, and it has none.' });
    }
  } else {
    productRules(next).forEach((r, i) => {
      const [mn, mx, inc] = [settingNum(r.min), settingNum(r.max), settingNum(r.increment)];
      if ([mn, mx, inc].some((x) => x != null && x < 0)) out.push({ tone: 'critical', text: `Rule ${i + 1}: a quantity can’t be negative.` });
      if (mn != null && mx != null && mn > mx) out.push({ tone: 'critical', text: `Rule ${i + 1}: the minimum is over the maximum.` });
      if (inc != null && inc === 0) out.push({ tone: 'critical', text: `Rule ${i + 1}: a pack size is 1 or more.` });
    });
  }
  if (next.maxAction === 'review' && !canReview(next)) out.push({ tone: 'critical', text: 'A customer (D2C) limit’s maximum can’t go for review.' });
  dateChecks(next.startDate, next.endDate, out);
}
const limitText = (l, db) => ({
  Name: l.name || '—',
  Rules: limitSummary(l, db),
  'Applies to': limitTargetsLabel(l, db),
  Status: l.status === 'Inactive' ? 'Off' : 'On',
  'Over the maximum': l.maxAction === 'review' ? 'Sent for review' : 'Blocks checkout',
  ...(l.kind === 'order' ? { Counts: PERIOD_TEXT[l.period] || PERIOD_TEXT.order } : {}),
  Dates: (l.startDate ? `From ${l.startDate}` : 'From now') + (l.endDate ? ` to ${l.endDate}` : ', no end'),
  'Message to buyers': l.message || '—',
});
// Where a limit is in force, before and after: each location it reaches either time.
function limitReach(before, after, id) {
  const rows = [];
  (after.companies || []).forEach((c) =>
    liveLocations(c).forEach((loc) => {
      const text = (db0) => {
        const x = companyById(db0, c.id) ? locationLimits(db0, c.id, loc.id).find((y) => y.limit.id === id) : null;
        return x ? x.rules.map((r) => `${r.text}${r.replacedBy ? ` (replaced by ${r.replacedBy.name})` : ''}`).join(' · ') || 'No rules' : 'Not in force';
      };
      const [a, b] = [text(before), text(after)];
      if (a !== 'Not in force' || b !== 'Not in force') rows.push([`${loc.name} · ${c.name}`, a, b]);
    }),
  );
  return { summary: rows.length ? `Reaches ${s(rows.length, 'location')}` : 'Reaches no location', columns: ['Where', 'Before', 'After'], rows: rows.slice(0, 40), more: Math.max(0, rows.length - 40) };
}
// Editable fields for what the merchant asked to set (the keys in `ch`, at `path`).
function limitFields(params, path, ch, next) {
  const get = (k) => at(params, path ? `${path}.${k}` : k);
  const key = (k) => (path ? `${path}.${k}` : k);
  return [
    ...('name' in ch ? [{ id: 'name', label: 'Name', type: 'text', value: get('name') || '', set: (p, v) => put(p, key('name'), v) }] : []),
    ...('status' in ch ? [{ id: 'status', label: 'Status', type: 'select', options: [{ value: 'Active', label: 'On' }, { value: 'Inactive', label: 'Off' }], value: next.status, set: (p, v) => put(p, key('status'), v) }] : []),
    ...('max_action' in ch
      ? [{ id: 'max_action', label: 'Over the maximum', type: 'select', options: [{ value: 'block', label: 'Block checkout' }, { value: 'review', label: 'Send for review' }], value: next.maxAction, set: (p, v) => put(p, key('max_action'), v) }]
      : []),
    ...('period' in ch && PERIODS.length > 1 ? [{ id: 'period', label: 'Counts', type: 'select', options: PERIODS.map((x) => ({ value: x, label: PERIOD_TEXT[x] })), value: next.period, set: (p, v) => put(p, key('period'), v) }] : []),
    ...Object.keys(LIMIT_FIELDS)
      .filter((k) => k in ch)
      .map((k) => ({ id: k, label: LIMIT_LABELS[k], type: 'number', value: get(k) ?? '', set: (p, v) => put(p, key(k), v === '' ? null : Number(v)) })),
    ...(ch.product_rules || []).flatMap((r, i) =>
      ['min', 'max', 'increment'].filter((f) => f in r).map((f) => ({ id: `r${i}${f}`, label: `Rule ${i + 1} ${f === 'increment' ? 'pack size' : f}`, type: 'number', value: r[f] ?? '', set: (p, v) => put(p, key(`product_rules.${i}.${f}`), v === '' ? null : Number(v)) })),
    ),
    ...(ch.product_rule_values || []).flatMap((r, i) =>
      ['min', 'max', 'increment'].filter((f) => f in r).map((f) => ({ id: `v${i}${f}`, label: `Rule ${r.rule_number} ${f === 'increment' ? 'pack size' : f}`, type: 'number', value: r[f] ?? '', set: (p, v) => put(p, key(`product_rule_values.${i}.${f}`), v === '' ? null : Number(v)) })),
    ),
    ...('start_date' in ch ? [{ id: 'start', label: 'Starts', type: 'date', value: get('start_date') || '', set: (p, v) => put(p, key('start_date'), v || null) }] : []),
    ...('end_date' in ch ? [{ id: 'end', label: 'Ends', type: 'date', value: get('end_date') || '', set: (p, v) => put(p, key('end_date'), v || null) }] : []),
    ...('message' in ch ? [{ id: 'message', label: 'Message to buyers', type: 'text', value: get('message') || '', set: (p, v) => put(p, key('message'), v) }] : []),
  ];
}

function limitChange(state, params) {
  const db = state.db;
  const l = needLimit(db, params.limit_id);
  const ch = params.changes || {};
  const next = withLimitSpec(db, l, ch);
  const ag = isContractTerm(l) ? contractOf(db, l.id) : null;
  const editorSteps = ag ? [{ type: 'OPEN_LIMIT_EDITOR', limit: next }] : [{ type: 'OPEN_LIMIT_EDITOR', limit: next, returnTo: returnToOf(state) }];
  const applySteps = ag ? null : [...editorSteps, { type: 'SAVE_LIMIT' }];
  const validation = [];
  limitChecks(next, validation);
  if (ag && ch.applies_to) validation.push({ tone: 'critical', text: `${l.name} is part of contract ${ag.number}: it applies where the contract does.` });
  const compare = [];
  const was = limitText(l, db);
  Object.entries(limitText(next, db)).forEach(([k, v]) => was[k] !== v && compare.push({ label: k, before: was[k], after: v }));

  let impact = null;
  if (ag) validation.push({ tone: 'info', text: `${l.name} is part of contract ${ag.number}: it changes only in the contract editor, as a new version of the contract.` });
  else {
    const pv = preview(state, applySteps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      impact = limitReach(db, pv.next.db, l.id);
      if (next.status === 'Inactive' && limitState(l) === 'Active' && impact.rows.length) validation.push({ tone: 'warning', text: `Turned off, it stops applying at ${s(impact.rows.length, 'location')}.` });
    }
  }
  return {
    title: `Change order limit “${l.name}”`,
    subtitle: ag ? `Contract ${ag.number}` : '',
    mode: ag ? 'editor' : 'apply',
    applySteps,
    editorSteps,
    editorLabel: ag ? `Open in ${ag.number}’s editor` : 'Open in order limit editor',
    compare,
    impact,
    validation,
    fields: limitFields(params, 'changes', ch, next),
  };
}

// A new order or product limit, saved as the order limit editor saves one.
function newLimitProposal(state, params) {
  const db = state.db;
  const kind = params.kind === 'product' ? 'product' : 'order';
  if (kind === 'product' && !params.product_rules?.length) throw new ToolError('A product limit needs product_rules (which products, and their quantities).');
  const next = withLimitSpec(db, normalizeLimit({ ...newLimit(kind), ...(kind === 'product' ? { rules: [] } : {}) }), params);
  if (!next.name) next.name = limitSummary(next, db);
  const validation = [];
  limitChecks(next, validation);
  const none = kind === 'order' ? Object.values(LIMIT_FIELDS).every((f) => settingNum(next.settings?.[f]) == null) : productRules(next).every((r) => ['min', 'max', 'increment'].every((f) => settingNum(r[f]) == null));
  if (none) validation.push({ tone: 'critical', text: kind === 'order' ? 'Set a minimum or maximum.' : 'Set a minimum, maximum or pack size.' });
  if (!params.applies_to) validation.push({ tone: 'info', text: 'Store-wide: it reaches every company.' });
  const editorSteps = [{ type: 'OPEN_LIMIT_EDITOR', limit: next, returnTo: returnToOf(state) }];
  const applySteps = [...editorSteps, { type: 'SAVE_LIMIT' }];
  const compare = Object.entries(limitText(next, db)).map(([k, v]) => ({ label: k, before: '—', after: v }));
  let impact = null;
  const pv = preview(state, applySteps);
  const why = refused(state, pv);
  if (why) validation.push({ tone: 'critical', text: why });
  else {
    const made = (pv.next.db.limits || []).find((x) => !(db.limits || []).some((y) => y.id === x.id));
    if (made) impact = limitReach(db, pv.next.db, made.id);
  }
  return {
    title: `New ${kind} limit “${next.name}”`,
    subtitle: kind === 'order' ? 'Order limit' : 'Product limit',
    mode: 'apply',
    applySteps,
    editorSteps,
    editorLabel: 'Open in order limit editor',
    compare,
    impact,
    validation,
    fields: limitFields(params, '', { name: 1, ...params }, next),
  };
}

// Deletes order limits, as the Order limits list's Delete does. A contract's own
// limits go only with their contract.
function limitDelete(state, params) {
  const db = state.db;
  const all = (params.limit_ids || []).map((id) => needLimit(db, id));
  if (!all.length) throw new ToolError('Say which limits to delete.');
  const validation = [];
  const picked = included(params, all).filter((l) => {
    if (!isContractTerm(l)) return true;
    validation.push({ tone: 'warning', text: `${l.name} is part of contract ${contractOf(db, l.id)?.number || ''}: it goes only by editing the contract, so it's left out.` });
    return false;
  });
  const steps = picked.map((l) => ({ type: 'DELETE_LIMIT', id: l.id }));
  const compare = picked.map((l) => ({ label: l.name, before: `${limitSummary(l, db)} · ${limitTargetsLabel(l, db)}`, after: 'Deleted' }));
  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      const rows = picked.flatMap((l) => limitReach(db, pv.next.db, l.id).rows.map((r) => [r[0], l.name, r[1]]));
      impact = { summary: rows.length ? `Stops applying at ${s(new Set(rows.map((r) => r[0])).size, 'location')}` : 'Applies nowhere now', columns: ['Where', 'Limit', 'Now'], rows: rows.slice(0, 40), more: Math.max(0, rows.length - 40) };
      validation.push({ tone: 'warning', text: 'Deleted for good: turning it off keeps it to use again.' });
    }
  } else validation.push({ tone: 'critical', text: 'Nothing to delete.' });
  return {
    title: `Delete ${picked.length === 1 ? `“${picked[0].name}”` : s(picked.length || all.length, 'order limit')}`,
    subtitle: '',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields: includeField('limits', 'Order limits', all, params),
  };
}

// ── Pricing: delete, give to many, store default, locations added later ──────
// Deletes pricing, as the Pricing screen's Delete does: it comes off every company and
// location. A contract's own pricing goes only with its contract.
function pricingDelete(state, params) {
  const db = state.db;
  const all = (params.pricing_ids || []).map((id) => needPricing(db, id));
  if (!all.length) throw new ToolError('Say which pricing to delete.');
  const validation = [];
  const picked = included(params, all).filter((p) => {
    if (!isContractTerm(p)) return true;
    validation.push({ tone: 'warning', text: `${p.name} is part of contract ${contractOf(db, p.id)?.number || ''}: it goes only by editing the contract, so it's left out.` });
    return false;
  });
  const steps = picked.map((p) => ({ type: 'DELETE_POLICY', id: p.id }));
  const compare = picked.map((p) => ({ label: p.name, before: policyUsage(p, db), after: 'Deleted' }));
  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      impact = priceImpact(priceChanges(db, pv.next.db));
      picked.forEach((p) => {
        if (db.defaults?.b2bPolicyId === p.id || db.defaults?.wholesalePolicyId === p.id) validation.push({ tone: 'warning', text: `${p.name} is a store default pricing (Settings): pick another default there.` });
      });
      validation.push({ tone: 'warning', text: 'Deleted for good, for everyone who has it: turning it off keeps it to use again.' });
    }
  } else validation.push({ tone: 'critical', text: 'Nothing to delete.' });
  return {
    title: `Delete ${picked.length === 1 ? `“${picked[0].name}”` : s(picked.length || all.length, 'pricing', 'pricing')}`,
    subtitle: '',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields: includeField('pricing', 'Pricing', all, params),
  };
}

// One pricing to several companies (all their locations) and/or single locations, as
// the Pricing screen's Assign does. The same pricing, shared.
function pricingAssignMany(state, params) {
  const db = state.db;
  const p = needPricing(db, params.pricing_id);
  const companies = [...new Set(params.company_ids || [])].map((id) => needCompany(db, id));
  const locs = (params.locations || []).map((x) => {
    const c = needCompany(db, x.company_id);
    const l = needLocation(c, x.location_id);
    return { id: limitKey(c.id, l.id), name: `${l.name} · ${c.name}`, c, l };
  });
  if (!companies.length && !locs.length) throw new ToolError('Say which companies or locations get it.');
  const validation = [];
  if (isContractTerm(p)) validation.push({ tone: 'critical', text: `${p.name} is part of contract ${contractOf(db, p.id)?.number || ''}: it can only be copied (prepare_pricing_for_company, copy).` });
  if (p.audienceType === 'd2c') validation.push({ tone: 'critical', text: `${p.name} is a customer (D2C) pricing: it isn't given to companies.` });
  const kind = kindOf(p);
  const cs = included(params, companies);
  const ls = included(params, locs);
  cs.forEach((c) => [c, ...liveLocations(c)].some((h) => slotIds(h, kind).includes(p.id)) && validation.push({ tone: 'info', text: `${c.name} already has ${p.name} (at least on some locations).` }));
  const steps = validation.some((v) => v.tone === 'critical')
    ? []
    : [
        ...(cs.length ? [{ type: 'MULTI_ASSIGN', policyId: p.id, targetType: 'company', ids: cs.map((c) => c.id) }] : []),
        ...(ls.length ? [{ type: 'MULTI_ASSIGN', policyId: p.id, targetType: 'location', ids: ls.map((x) => x.id) }] : []),
      ];
  const compare = [];
  let impact = null;
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      compare.push({ label: `Who has ${p.name}`, before: policyUsage(p, db), after: policyUsage(p, pv.next.db) });
      impact = priceImpact(priceChanges(db, pv.next.db));
      validation.push({ tone: 'info', text: 'Shared: a later change to this pricing changes it for everyone who has it.' });
    }
  } else if (!validation.some((v) => v.tone === 'critical')) validation.push({ tone: 'critical', text: 'Nothing to give.' });
  return {
    title: `Give “${p.name}” to ${s(cs.length + ls.length, cs.length && !ls.length ? 'company' : 'place', cs.length && !ls.length ? 'companies' : 'places')}`,
    subtitle: 'Same pricing, shared · all their locations',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields: [...includeField('companies', 'Companies', companies, params), ...includeField('locations', 'Locations', locs, params)],
  };
}

// The store-wide default pricing (Settings): B2B, for companies and locations with no
// pricing of their own; wholesale, for signed-in customers outside a company.
function defaultPricing(state, params) {
  const db = state.db;
  const d2c = params.audience === 'd2c';
  const key = d2c ? 'wholesalePolicyId' : 'b2bPolicyId';
  const label = d2c ? 'Default wholesale pricing' : 'Default B2B pricing';
  const p = params.pricing_id ? needPricing(db, params.pricing_id) : null;
  const validation = [];
  if (p && d2c && p.audienceType !== 'd2c') validation.push({ tone: 'critical', text: `${p.name} is a B2B pricing: the wholesale default is a customer (D2C) pricing.` });
  if (p && !d2c && (p.audienceType === 'd2c' || kindOf(p) === 'quantity' || isContractTerm(p))) validation.push({ tone: 'critical', text: `${p.name} can't be the B2B default: it's a B2B base pricing outside any contract.` });
  const was = policyById(db.policies, db.defaults?.[key])?.name || 'None';
  const steps = [{ type: 'SET_DEFAULT_POLICY', key, value: p?.id || null }];
  let impact = null;
  if (!validation.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else impact = d2c ? null : priceImpact(priceChanges(db, pv.next.db));
  }
  return {
    title: `${label}: ${p?.name || 'None'}`,
    subtitle: d2c ? 'Signed-in customers outside a company' : 'Companies and locations with no pricing of their own',
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare: [{ label, before: was, after: p?.name || 'None' }].filter((r) => r.before !== r.after),
    impact,
    validation,
    fields: [],
  };
}

// A company's switches: whether locations created on it in Shopify later join it in the
// app, and whether locations added later get each pricing (its Pricing tab).
function companySettings(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const steps = [];
  const validation = [];
  if ('auto_add_locations' in params) steps.push({ type: 'SET_AUTO_ADD_LOCATIONS', companyId: c.id, on: !!params.auto_add_locations });
  const later = (params.later_locations || []).map((x) => ({ p: needPricing(db, x.pricing_id), on: !!x.on }));
  later.forEach(({ p, on }) => steps.push({ type: 'SET_PRICING_APPLY_LATER', companyId: c.id, kind: kindOf(p), policyId: p.id, on }));
  if (!steps.length) throw new ToolError('Say what to set: auto_add_locations and/or later_locations.');
  const compare = [];
  const pv = preview(state, steps);
  const why = refused(state, pv);
  if (why) validation.push({ tone: 'critical', text: why });
  const after = companyById(pv.next.db, c.id);
  const yes = (b) => (b ? 'Yes' : 'No');
  if ('auto_add_locations' in params) compare.push({ label: 'Add locations created in Shopify later', before: yes(c.autoAddLocations), after: yes(after.autoAddLocations) });
  later.forEach(({ p }) => compare.push({ label: `Locations added later get ${p.name}`, before: yes(slotIds(c, kindOf(p)).includes(p.id)), after: yes(slotIds(after, kindOf(p)).includes(p.id)) }));
  later.forEach(({ p }) => {
    if (!liveLocations(c).some((l) => (hasOwnSlot(l, kindOf(p)) ? slotIds(l, kindOf(p)) : slotIds(c, kindOf(p))).includes(p.id))) validation.push({ tone: 'warning', text: `${c.name} doesn't have ${p.name} on any location.` });
  });
  return {
    title: `Settings for ${c.name}`,
    subtitle: '',
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare: compare.filter((r) => r.before !== r.after),
    impact: null,
    validation,
    fields: [
      ...('auto_add_locations' in params ? [{ id: 'auto', label: 'Add locations created in Shopify later', type: 'checkbox', value: !!params.auto_add_locations, set: (p, v) => put(p, 'auto_add_locations', !!v) }] : []),
      ...later.map(({ p, on }, i) => ({ id: `later${i}`, label: `Locations added later get ${p.name}`, type: 'checkbox', value: on, set: (pp, v) => put(pp, `later_locations.${i}.on`, !!v) })),
    ],
  };
}

// ── Pricing from closed quotes (Build from quotes) ───────────────────────────
// The latest Deal-Closed quote's price for each product, from all the company's
// locations or one, as the Build from quotes window lists them.
function quoteRows(db, c, locName) {
  const closed = (db.quotes || [])
    .filter((q) => q.company === c.id && q.status === 'Deal Closed' && (!locName || q.location === locName))
    .sort((a, b) => (a.updated || a.created || '').localeCompare(b.updated || b.created || ''));
  const map = {};
  closed.forEach((q) => (q.lines || []).forEach((l) => l.quoted != null && (map[l.sku] = { sku: l.sku, quoted: l.quoted, proposed: l.quoted, from: q.id, location: q.location })));
  return Object.values(map);
}
function pricingFromQuotes(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const l = params.location_id ? needLocation(c, params.location_id) : null;
  const validation = [];
  if (!db.rfqAppInstalled) validation.push({ tone: 'critical', text: 'Closed quotes come from the O:Request a Quote app, which isn’t installed on this store.' });
  const prices = new Map((params.prices || []).map((x) => [x.sku, Number(x.price)]));
  const rows = quoteRows(db, c, l?.name).map((r) => (prices.has(r.sku) ? { ...r, proposed: prices.get(r.sku) } : r));
  if (db.rfqAppInstalled && !rows.length) validation.push({ tone: 'critical', text: `${l ? l.name : c.name} has no closed quotes with prices.` });
  const out = params.exclude_skus || [];
  const chosen = rows.filter((r) => !out.includes(r.sku) && Number(r.proposed) > 0);
  const title = (sku) => (db.products || []).find((p) => p.sku === sku)?.title || sku;
  const into = params.into && params.into !== 'new' ? needPricing(db, params.into) : null;
  if (into && (kindOf(into) !== 'base' || isContractTerm(into))) validation.push({ tone: 'critical', text: `${into.name} can't take them: pick a base pricing outside any contract, or a new one.` });
  let applySteps = null;
  let editorSteps = null;
  if (chosen.length && !validation.length) {
    if (into) {
      applySteps = [
        { type: 'OPEN_BUILD_QUOTES', payload: { companyId: c.id, rows, source: l?.name || null, dest: into.id } },
        { type: 'APPLY_BUILD_QUOTES', companyId: c.id, dest: into.id, rows: chosen, updateShared: true },
      ];
      const others = pricingHolders(db, into).filter((h) => h.company_id !== c.id);
      if (others.length) validation.push({ tone: 'warning', text: `${into.name} is also used by ${others.map((h) => h.company).join(', ')}: these prices go in for them too.` });
    } else {
      const adjustments = Object.fromEntries(chosen.map((r) => [r.sku, { rule: 'set', valueType: 'amount', value: Number(r.proposed) }]));
      const policy = quoteToBasePricing(`${c.name}${l ? ` · ${l.name}` : ''} from closed quotes`, 1, adjustments);
      editorSteps = [{ type: 'OPEN_EDITOR', policy, context: { mode: 'add-base', companyId: c.id, locationIds: l ? [l.id] : null } }];
      applySteps = [...editorSteps, { type: 'SAVE_EDITOR' }];
      validation.push({ tone: 'info', text: 'A new pricing on just these products at priority 1: they get the quoted price, other products keep their pricing.' });
    }
  } else if (!validation.length) validation.push({ tone: 'critical', text: 'No product to price.' });
  let impact = null;
  if (applySteps) {
    const pv = preview(state, applySteps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else {
      const changes = priceChanges(db, pv.next.db);
      impact = priceImpact(changes);
      if (!into && !changes.rows.length) validation.push(comesBefore(pv.next.db, c, l ? [l.id] : null, applySteps[0].policy));
    }
  }
  return {
    title: into ? `Quoted prices into “${into.name}”` : `New pricing from ${c.name}’s closed quotes`,
    subtitle: `Quotes from ${l ? l.name : 'all locations'} · ${s(chosen.length, 'product')}`,
    mode: 'apply',
    applySteps,
    editorSteps,
    editorLabel: 'Open in pricing editor',
    compare: chosen.map((r) => ({ label: title(r.sku), before: `Quoted ${money(r.quoted)} (${r.from})`, after: money(r.proposed) })),
    impact,
    validation,
    fields: [
      ...(rows.length > 1
        ? [{ id: 'skus', label: 'Products', type: 'checklist', options: rows.map((r) => ({ value: r.sku, label: title(r.sku) })), value: rows.map((r) => r.sku).filter((x) => !out.includes(x)), set: (p, v) => put(p, 'exclude_skus', rows.map((r) => r.sku).filter((x) => !v.includes(x))) }]
        : []),
      ...chosen.map((r) => ({
        id: `price${r.sku}`,
        label: `${title(r.sku)} price`,
        type: 'number',
        value: Number(r.proposed),
        set: (p, v) => put(p, 'prices', [...(p.prices || []).filter((x) => x.sku !== r.sku), { sku: r.sku, price: Number(v) }]),
      })),
    ],
  };
}

// ── Contracts: edit one, and its lifecycle ───────────────────────────────────
// Opens a contract in its editor with the changes made there (dates, name, locations,
// Buyer must approve, terms added as its own copies or taken out). The merchant saves
// it as a new version, sends it to the buyers or activates it there.
function contractEdit(state, params) {
  const db = state.db;
  const ag = needContract(db, params.contract_id);
  if (PAST_STATUSES.includes(ag.status)) throw new ToolError(`${ag.number} is ${ag.status}: it's kept as history and can't be changed.`);
  const c = companyById(db, ag.companyId);
  const open = { type: 'OPEN_AGREEMENT_EDITOR', agreementId: ag.id, returnTo: returnToOf(state) };
  const start = preview(state, [open]).next.agreementEditor;
  if (!start) throw new ToolError(`${ag.number} can't be opened in the contract editor.`);
  const validation = [];
  const remove = params.remove_term_ids || [];
  const has = (id) => ['base', 'quantity', 'limits'].some((k) => (start.draft.terms?.[k] || []).includes(id));
  remove.filter((id) => !has(id)).forEach((id) => validation.push({ tone: 'warning', text: `${ag.number} has no term "${id}".` }));
  const patch = {
    ...(params.name != null ? { name: params.name } : {}),
    ...('start_date' in params ? { startDate: params.start_date || null } : {}),
    ...('end_date' in params ? { endDate: params.end_date || null } : {}),
    ...('buyer_must_approve' in params ? { approval: !!params.buyer_must_approve } : {}),
    ...('location_ids' in params ? { locationIds: params.location_ids?.length && params.location_ids.length < liveLocations(c).length ? params.location_ids.map((id) => needLocation(c, id).id) : null } : {}),
    ...(remove.length ? { terms: Object.fromEntries(['base', 'quantity', 'limits'].map((k) => [k, (start.draft.terms?.[k] || []).filter((id) => !remove.includes(id))])) } : {}),
  };
  dateChecks(patch.startDate, patch.endDate ?? start.draft.endDate, validation);
  const add = (key, list) => {
    const items = (list || []).map((id) => (key === 'limits' ? needLimit(db, id) : needPricing(db, id)));
    items.filter((x) => x.audienceType === 'd2c').forEach((x) => validation.push({ tone: 'warning', text: `${x.name} is for customers (D2C): it's left out.` }));
    const ok = items.filter((x) => x.audienceType !== 'd2c').map((x) => x.id);
    return ok.length ? [{ type: 'COPY_INTO_AGREEMENT', key, ids: ok }] : [];
  };
  const editorSteps = [
    open,
    ...(Object.keys(patch).length ? [{ type: 'AGREEMENT_EDITOR_PATCH', patch }] : []),
    ...add('base', params.add_base_pricing_ids),
    ...add('quantity', params.add_quantity_pricing_ids),
    ...add('limits', params.add_limit_ids),
  ];
  const ed = preview(state, editorSteps).next.agreementEditor;
  const view = (x) => {
    const all = withStagedTerms(db, x.staged);
    const names = (k) => (x.draft.terms?.[k] || []).map((id) => (k === 'limits' ? (all.limits || []).find((l) => l.id === id)?.name : policyById(all.policies, id)?.name) || id).join(', ') || 'None';
    const locs = x.draft.locationIds ? x.draft.locationIds.map((id) => liveLocations(c).find((l) => l.id === id)?.name || id).join(', ') : 'All locations';
    return {
      Name: x.draft.name || 'Untitled',
      Locations: locs,
      Dates: `${x.draft.startDate || 'Today'} to ${x.draft.endDate || 'no end date'}`,
      'Buyer must approve': x.draft.approval ? 'Yes' : 'No',
      'Base pricing': names('base'),
      'Quantity pricing': names('quantity'),
      'Order limits': names('limits'),
    };
  };
  const was = view(start);
  const compare = Object.entries(view(ed)).filter(([k, v]) => was[k] !== v).map(([k, v]) => ({ label: k, before: was[k], after: v }));
  if (!compare.length) validation.push({ tone: 'critical', text: 'Nothing would change.' });
  validation.push({
    tone: 'info',
    text: ag.status === 'Draft' || ag.status === 'Proposed' ? 'Finished in the contract editor: save it, send it to the buyers or activate it there.' : `Finished in the contract editor: it goes in as a new version of ${ag.number}${ag.approval ? ', sent to its buyers to approve' : ''}.`,
  });
  return {
    title: `Change ${ag.number}${ag.name ? ` · ${ag.name}` : ''}`,
    subtitle: `${c?.name || ''} · ${ag.status}`,
    mode: 'editor',
    applySteps: null,
    editorSteps,
    editorLabel: 'Open in contract editor',
    compare,
    impact: null,
    validation,
    fields: [
      ...('name' in params ? [{ id: 'name', label: 'Name', type: 'text', value: params.name || '', set: (p, v) => put(p, 'name', v) }] : []),
      ...('start_date' in params ? [{ id: 'start', label: 'Starts', type: 'date', value: params.start_date || '', set: (p, v) => put(p, 'start_date', v || null) }] : []),
      ...('end_date' in params ? [{ id: 'end', label: 'Ends', type: 'date', value: params.end_date || '', set: (p, v) => put(p, 'end_date', v || null) }] : []),
      ...('buyer_must_approve' in params ? [{ id: 'approval', label: 'Buyer must approve', type: 'checkbox', value: !!params.buyer_must_approve, set: (p, v) => put(p, 'buyer_must_approve', !!v) }] : []),
      ...('location_ids' in params && c ? locationsField(c, params) : []),
    ],
  };
}

// The contract screens' own buttons: end it, ask its buyers to end it, extend it,
// withdraw what waits on its buyers, cancel or decline at their request, delete it.
const CONTRACT_ACTIONS = {
  end: {
    type: 'END_AGREEMENT',
    label: (ag) => (ag.status === 'Scheduled' ? 'Cancel' : 'End'),
    why: (ag) =>
      ag.approval && isLive(ag)
        ? `${ag.number} was saved with Buyer must approve: its buyers approve ending it (request_end).`
        : !canEndAgreement(ag)
          ? ['Active', 'Scheduled'].includes(ag.status)
            ? `Not while something waits: ${pendingNote(ag) || 'its buyers'}.`
            : `${ag.number} is ${ag.status}: only an Active or Scheduled contract can be ended.`
          : null,
    note: (ag) => (ag.status === 'Scheduled' ? 'It never starts: none of its terms apply.' : 'Its pricing and limits stop applying now; it stays as history.'),
  },
  request_end: {
    type: 'REQUEST_END',
    label: () => 'Ask its buyers to end',
    message: true,
    why: (ag) =>
      !isLive(ag) || !ag.approval ? `Only an Active or Scheduled contract saved with Buyer must approve is ended by asking its buyers (use end).` : sellerBusyOf(ag) ? `Not while something waits: ${pendingNote(ag) || 'its buyers'}.` : null,
    note: () => 'It stays in force until its buyers answer in their B2B Portal: approved, it ends right away.',
  },
  withdraw_end_request: { type: 'WITHDRAW_END_REQUEST', label: () => 'Withdraw the end request', why: (ag) => (!endRequestOf(ag) ? 'No request to end it is waiting.' : null), note: () => 'It stays in force, and its buyers are no longer asked.' },
  withdraw_proposal: {
    type: 'WITHDRAW_PROPOSAL',
    label: () => 'Withdraw',
    why: (ag) => (ag.status !== 'Proposed' ? 'Only a proposal waiting for its buyers can be withdrawn.' : null),
    note: () => 'Back to Draft: its buyers are no longer asked.',
  },
  withdraw_version: {
    type: 'WITHDRAW_VERSION',
    label: () => 'Withdraw the new version',
    why: (ag) => (!pendingVersionOf(ag) || proposalState(pendingVersionOf(ag)) !== 'waiting' ? 'No new version is waiting for its buyers.' : null),
    note: () => 'The version they approved stays in force.',
  },
  extend: {
    type: 'RENEW_AGREEMENT',
    label: () => 'Extend',
    why: (ag, p) =>
      !isLive(ag)
        ? 'Only an Active or Scheduled contract can be extended.'
        : !(p.end_date || ag.endDate)
          ? `${ag.number} has no end date.`
          : ag.approval && sellerBusyOf(ag)
            ? `Not while something waits: ${pendingNote(ag) || 'its buyers'}.`
            : null,
    note: (ag) => (ag.approval ? 'Goes to its buyers to approve as its next version; the version they approved stays until then.' : 'Same terms, as its next version.'),
  },
  cancel: {
    type: 'CANCEL_AGREEMENT',
    label: (ag) => (ag.status === 'Active' ? 'End at the buyers’ request' : 'Cancel at the buyers’ request'),
    why: (ag) => (!canCancelAgreement(ag) ? 'Only while its buyers’ request to cancel it is open.' : null),
    note: () => 'Right away; it stays as history and leaves their B2B Portal.',
  },
  delete: { type: 'DELETE_AGREEMENT', label: () => 'Delete', why: (ag) => (!canDeleteAgreement(ag) ? 'Only a Draft, or one cancelled before it started, can be deleted.' : null), note: () => 'Its own pricing and limits go with it.' },
  decline_changes: {
    type: 'DECLINE_CHANGES',
    label: () => 'Decline the requested changes',
    message: true,
    why: (ag) => {
      const asked = pendingVersionOf(ag) || ag;
      const r = latestRequestOf(asked);
      const open = asked.status === 'Proposed' ? r?.kind === 'changes' && !declineOf(asked) : !!liveChangeRequestOf(asked);
      return open ? null : 'No request for changes is waiting.';
    },
    note: () => 'It stays as it is; its buyers see your reply.',
  },
  decline_cancellation: {
    type: 'REJECT_CANCELLATION',
    label: () => 'Decline the cancel request',
    message: true,
    why: (ag) => (!cancelRequestOf(ag) ? 'No request to cancel it is waiting.' : null),
    note: () => 'It goes back to how it was before their request; they see your reply.',
  },
};
function contractAction(state, params) {
  const db = state.db;
  const ag = needContract(db, params.contract_id);
  const def = CONTRACT_ACTIONS[params.action];
  if (!def) throw new ToolError(`action is one of ${Object.keys(CONTRACT_ACTIONS).join(', ')}.`);
  const message = String(params.message || '').trim();
  const endDate = params.action === 'extend' ? params.end_date || (ag.endDate ? extendedEndDate(ag) : null) : null;
  const validation = [];
  const why = def.why(ag, params);
  if (why) validation.push({ tone: 'critical', text: why });
  if (def.message && !message) validation.push({ tone: 'critical', text: 'Write the message: its buyers see it.' });
  if (endDate && ag.endDate && endDate <= ag.endDate) validation.push({ tone: 'critical', text: `The new end date must be after ${ag.endDate}.` });
  if (endDate) dateChecks(null, endDate, validation);
  const steps = [{ type: def.type, id: ag.id, ...(def.message || (params.action === 'extend' && message) ? { message } : {}), ...(endDate ? { endDate } : {}) }];
  const compare = [];
  let impact = null;
  if (!validation.some((v) => v.tone === 'critical')) {
    const pv = preview(state, steps);
    const no = refused(state, pv);
    if (no) validation.push({ tone: 'critical', text: no });
    else {
      const after = (pv.next.db.agreements || []).find((a) => a.id === ag.id);
      const row = (label, a, b) => a !== b && compare.push({ label, before: a, after: b });
      row('Status', ag.status, after ? after.status : 'Deleted');
      row('Waiting', pendingNote(ag) || '—', after ? pendingNote(after) || '—' : '—');
      row('Ends', ag.endDate || 'No end date', after ? after.endDate || 'No end date' : '—');
      row('Version', String(ag.version || 0), after ? String(after.version || 0) : '—');
      const changes = priceChanges(db, pv.next.db);
      if (changes.rows.length) impact = priceImpact(changes);
      validation.push({ tone: 'info', text: def.note(ag) });
    }
  }
  return {
    title: `${def.label(ag)} ${ag.number}${ag.name ? ` · ${ag.name}` : ''}`,
    subtitle: `${companyById(db, ag.companyId)?.name || ''} · ${ag.status}`,
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare,
    impact,
    validation,
    fields: [
      ...(def.message || params.action === 'extend' ? [{ id: 'message', label: def.message ? 'Message to its buyers' : 'Message to its buyers (optional)', type: 'text', value: params.message || '', set: (p, v) => put(p, 'message', v) }] : []),
      ...(params.action === 'extend' ? [{ id: 'end', label: 'New end date', type: 'date', value: endDate || '', set: (p, v) => put(p, 'end_date', v || undefined) }] : []),
    ],
  };
}

// ── Companies and locations in the app ───────────────────────────────────────
// Takes a company, or some of its locations, out of the app (the company list's and
// Locations tab's Delete): Shopify keeps them.
function companyRemoval(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const locIds = params.location_ids?.length ? [...new Set(params.location_ids.map((id) => needLocation(c, id).id))] : null;
  const steps = locIds ? [{ type: 'DELETE_LOCATIONS', companyId: c.id, locationIds: locIds }] : [{ type: 'DELETE_COMPANY', id: c.id }];
  const validation = [];
  const compare = [];
  const pv = preview(state, steps);
  const why = refused(state, pv);
  if (why) validation.push({ tone: 'critical', text: why });
  else {
    const name = (id) => liveLocations(c).find((l) => l.id === id)?.name || id;
    if (!locIds) {
      compare.push({ label: c.name, before: `In the app · ${s(liveLocations(c).length, 'location')}`, after: 'Not in the app' });
      const contracts = (db.agreements || []).filter((a) => a.companyId === c.id);
      if (contracts.length) validation.push({ tone: 'warning', text: `Its contracts go with it: ${contracts.map((a) => `${a.number} (${a.status})`).join(', ')}.` });
    } else {
      compare.push({ label: 'Locations', before: liveLocations(c).map((l) => l.name).join(', '), after: liveLocations(companyById(pv.next.db, c.id)).map((l) => l.name).join(', ') || 'None' });
      (pv.next.db.agreements || []).forEach((a) => {
        const was = (db.agreements || []).find((x) => x.id === a.id);
        if (was && was.status !== a.status) validation.push({ tone: 'warning', text: `${a.number} has no location left, so it ends.` });
      });
      if (LIVE && c.autoAddLocations) validation.push({ tone: 'warning', text: `Add locations created in Shopify later is on for ${c.name}: Shopify still has ${locIds.map(name).join(', ')}, so ${locIds.length === 1 ? 'it joins' : 'they join'} the app again the next time it opens. Turn that off first to keep ${locIds.length === 1 ? 'it' : 'them'} out.` });
    }
    const limits = (db.limits || []).filter((l) => (l.companyIds || []).includes(c.id) || (l.locationKeys || []).some((k) => k.startsWith(`${c.id}::`) && (!locIds || locIds.some((id) => k === `${c.id}::${id}`))));
    if (limits.length) validation.push({ tone: 'info', text: `Order limits stop pointing at ${locIds ? (locIds.length === 1 ? 'it' : 'them') : 'it'}: ${limits.map((l) => l.name).join(', ')}.` });
    validation.push({ tone: 'info', text: 'Taken out of the app only: Shopify keeps it, and it can be added again. Its pricing lists here go with it.' });
  }
  return {
    title: locIds ? `Remove ${s(locIds.length, 'location')} of ${c.name} from the app` : `Remove ${c.name} from the app`,
    subtitle: locIds ? locIds.map((id) => liveLocations(c).find((l) => l.id === id)?.name).join(', ') : '',
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare,
    impact: null,
    validation,
    fields: locIds ? locationsField(c, params) : [],
  };
}

// Puts a company contact at a location, with a role, or takes them off their location
// (the location page's Buyers).
function buyerChange(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const email = String(params.email || '').trim().toLowerCase();
  const ct = (c.contacts || []).find((x) => String(x.email || '').toLowerCase() === email);
  if (!ct) throw new ToolError(`${params.email} isn't a contact of ${c.name}. Its contacts: ${(c.contacts || []).map((x) => x.email || x.name).join(', ') || 'none'}.`);
  const l = params.location_id ? needLocation(c, params.location_id) : null;
  const role = params.role || ct.role || ROLE_OPTIONS[0];
  if (!ROLE_OPTIONS.includes(role)) throw new ToolError(`role is one of ${ROLE_OPTIONS.join(', ')}.`);
  const steps = [l ? { type: 'ASSIGN_BUYER', companyId: c.id, locationId: l.id, email: ct.email, role } : { type: 'UNASSIGN_BUYER', companyId: c.id, email: ct.email }];
  const validation = [];
  const compare = [];
  const pv = preview(state, steps);
  const after = (companyById(pv.next.db, c.id)?.contacts || []).find((x) => x.email === ct.email);
  if (after) {
    if ((ct.locations || '') !== (after.locations || '')) compare.push({ label: 'Location', before: ct.locations || 'None', after: after.locations || 'None' });
    if ((ct.role || '') !== (after.role || '')) compare.push({ label: 'Role', before: ct.role || '—', after: after.role || '—' });
  }
  if (!compare.length) validation.push({ tone: 'critical', text: 'Nothing would change.' });
  if (LIVE) validation.push({ tone: 'warning', text: 'Inside Shopify, contacts and their locations come from Shopify each time the app opens: this changes the app only, and Shopify’s own shows again next time.' });
  return {
    title: `${l ? `${ct.name || ct.email} to ${l.name}` : `Take ${ct.name || ct.email} off their location`}`,
    subtitle: c.name,
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare,
    impact: null,
    validation,
    fields: [
      { id: 'loc', label: 'Location', type: 'select', options: [{ value: '', label: 'None' }, ...liveLocations(c).map((x) => ({ value: x.id, label: x.name }))], value: l?.id || '', set: (p, v) => put(p, 'location_id', v || undefined) },
      ...(l ? [{ id: 'role', label: 'Role', type: 'select', options: ROLE_OPTIONS.map((x) => ({ value: x, label: x })), value: role, set: (p, v) => put(p, 'role', v) }] : []),
    ],
  };
}

// A location's details (the location page's General, Commerce settings, Shipping and
// Billing): the same fields, saved the same way.
const ADDRESS_KEYS = { first_name: 'firstName', last_name: 'lastName', company: 'company', address1: 'address1', address2: 'address2', city: 'city', postal: 'postal', country: 'country', phone: 'phone' };
const addressText = (a) => (a ? [[a.firstName, a.lastName].filter(Boolean).join(' '), a.company, a.address1, a.address2, a.city, a.postal, a.country].filter(Boolean).join(', ') || '—' : '—');
const LOCATION_FIELDS = {
  name: { key: 'name', label: 'Name', shopify: true },
  external_id: { key: 'externalId', label: 'Location ID' },
  payment_terms: { key: 'paymentTerms', label: 'Payment terms', options: PAYMENT_TERM_OPTIONS.map((x) => ({ value: x, label: x })), shopify: true },
  order_submission: { key: 'purchasingMode', label: 'Order submission', options: ORDER_SUBMISSION, shopify: true },
  editable_shipping: { key: 'editableShipping', label: 'Allow any one-time address', bool: true, shopify: true },
  tax_id: { key: 'taxId', label: 'Tax ID' },
  tax_settings: { key: 'taxSettings', label: 'Tax settings', options: TAX_SETTINGS },
};
function locationEdit(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const l = needLocation(c, params.location_id);
  const ch = params.changes || {};
  const patch = {};
  const fromShopify = [];
  Object.entries(LOCATION_FIELDS).forEach(([k, f]) => {
    if (!(k in ch)) return;
    const v = f.bool ? !!ch[k] : String(ch[k] ?? '').trim();
    if (f.options && !f.options.some((o) => o.value === v)) throw new ToolError(`${k} is one of ${f.options.map((o) => o.value).join(', ')}.`);
    if (k === 'name' && !v) throw new ToolError('A location needs a name.');
    patch[f.key] = v;
    if (f.shopify) fromShopify.push(f.label);
  });
  const address = (from, base) => ({ ...(base || {}), ...Object.fromEntries(Object.entries(ADDRESS_KEYS).filter(([k]) => k in from).map(([k, key]) => [key, String(from[k] ?? '').trim()])) });
  if (ch.shipping_address) {
    patch.shipping = address(ch.shipping_address, l.shipping);
    fromShopify.push('Shipping address');
  }
  if (ch.billing_address) Object.assign(patch, { billing: address(ch.billing_address, l.billing || l.shipping), billingSameAsShipping: false });
  if ('billing_same_as_shipping' in ch) patch.billingSameAsShipping = !!ch.billing_same_as_shipping;
  if (!Object.keys(patch).length) throw new ToolError('Say what to change.');
  const steps = [{ type: 'SET_LOCATION_FIELD', companyId: c.id, locationId: l.id, patch }];
  const label = (f, v) => (f.bool ? (v ? 'Yes' : 'No') : f.options?.find((o) => o.value === v)?.label || v || '—');
  const compare = [];
  Object.values(LOCATION_FIELDS).forEach((f) => f.key in patch && compare.push({ label: f.label, before: label(f, l[f.key]), after: label(f, patch[f.key]) }));
  if (patch.shipping) compare.push({ label: 'Shipping address', before: addressText(l.shipping), after: addressText(patch.shipping) });
  if (patch.billing) compare.push({ label: 'Billing address', before: l.billingSameAsShipping === false ? addressText(l.billing) : 'Same as shipping', after: addressText(patch.billing) });
  else if ('billingSameAsShipping' in patch) compare.push({ label: 'Billing address', before: l.billingSameAsShipping === false ? addressText(l.billing) : 'Same as shipping', after: patch.billingSameAsShipping ? 'Same as shipping' : addressText(l.billing) });
  const changed = compare.filter((r) => r.before !== r.after);
  const validation = changed.length ? [] : [{ tone: 'critical', text: 'Nothing would change.' }];
  if (LIVE && fromShopify.length) validation.push({ tone: 'warning', text: `Inside Shopify, ${fromShopify.join(', ').toLowerCase()} come${fromShopify.length === 1 ? 's' : ''} from Shopify each time the app opens: this changes the app only, and Shopify’s shows again next time.` });
  return {
    title: `Edit ${l.name}`,
    subtitle: c.name,
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    compare: changed,
    impact: null,
    validation,
    fields: Object.entries(LOCATION_FIELDS)
      .filter(([k]) => k in ch)
      .map(([k, f]) => ({ id: k, label: f.label, type: f.bool ? 'checkbox' : f.options ? 'select' : 'text', options: f.options, value: f.bool ? !!ch[k] : ch[k] ?? '', set: (p, v) => put(p, `changes.${k}`, v) })),
  };
}

// ── Order requests (orders a maximum sent for review) ────────────────────────
// Approve (the buyer gets an invoice for the draft order) or decline (cancelled, with
// an optional message to the buyer), as the order request's buttons do. Inside Shopify
// the draft order is invoiced or declined in Shopify first: that can't be undone here.
function orderDecision(state, params) {
  const db = state.db;
  const c = needCompany(db, params.company_id);
  const o = (c.orders || []).find((x) => x.id === params.order_id);
  if (!o) throw new ToolError(`${c.name} has no order "${params.order_id}". Use find_order_requests.`);
  if (!isHeld(o)) throw new ToolError(`${o.id} isn't waiting for review (it's ${o.status}).`);
  const approve = params.decision !== 'decline';
  const message = approve ? '' : String(params.message || '').trim();
  const steps = [approve ? { type: 'APPROVE_ORDER', companyId: c.id, orderId: o.id } : { type: 'DECLINE_ORDER', companyId: c.id, orderId: o.id, message }];
  const pv = preview(state, steps);
  const after = (companyById(pv.next.db, c.id)?.orders || []).find((x) => x.id === o.id);
  const remote = LIVE && o.draftId ? { kind: 'order_review', order: o, approve, message } : null;
  const validation = [
    { tone: 'info', text: approve ? 'The buyer gets an invoice for this order: it becomes an order when they pay.' : `It's cancelled: the buyer is told${message ? ', with your message,' : ''} and can change the order and send it again.` },
    ...(remote ? [{ tone: 'warning', text: `Done in Shopify right away (${approve ? 'the invoice is sent' : 'the draft order is declined'}): it can't be undone here.` }] : []),
  ];
  return {
    title: `${approve ? 'Approve' : 'Decline'} order ${o.id}`,
    subtitle: `${o.location || ''}${o.location ? ' · ' : ''}${c.name} · ${money(o.amount || 0)} · ${heldReason(o, db)}`,
    mode: 'apply',
    applySteps: steps,
    editorSteps: null,
    remote,
    undoable: !remote,
    compare: after ? [{ label: 'Status', before: o.status, after: after.status }] : [],
    impact: null,
    validation,
    fields: [
      { id: 'decision', label: 'Decision', type: 'select', options: [{ value: 'approve', label: 'Approve' }, { value: 'decline', label: 'Decline' }], value: approve ? 'approve' : 'decline', set: (p, v) => put(p, 'decision', v) },
      ...(approve ? [] : [{ id: 'message', label: 'Message to the buyer (optional)', type: 'text', value: params.message || '', set: (p, v) => put(p, 'message', v) }]),
    ],
  };
}

// ── Registrations and the registration form ──────────────────────────────────
const MATCH_TEXT = {
  same: (r, d) => `${r.email} is already a contact at ${d.contactOf.name}: merge it there, or decline it.`,
  contact: (r, d) => `${r.email} is a contact at ${d.contactOf.name}: merge it there, or create_new to move them to ${isD2CRegistration(r) ? 'no company (a customer)' : `a new ${r.company}`}.`,
  company: (r) => `A company called ${r.company} is already in the app: merge it there, or create_new for another company with that name.`,
};
function registrationDecision(state, params) {
  const db = state.db;
  const all = (params.registration_ids || []).map((id) => {
    const r = (db.registrations || []).find((x) => x.id === id);
    if (!r) throw new ToolError(`No registration "${id}". Use find_registrations.`);
    return r;
  });
  if (!all.length) throw new ToolError('Say which registrations.');
  const decision = params.decision;
  const validation = [];
  const pending = all.filter((r) => {
    if (r.status === 'pending' || decision === 'delete') return true;
    validation.push({ tone: 'warning', text: `${registrationLabel(r)} was already ${r.status}.` });
    return false;
  });
  let steps = [];
  if (decision === 'approve') {
    const ok = pending.filter((r) => {
      const d = registrationDuplicates(db, r);
      if (!d.blocking) return true;
      validation.push({ tone: 'warning', text: MATCH_TEXT[d.kind](r, d) });
      return false;
    });
    steps = ok.length === 1 ? [{ type: 'APPROVE_REGISTRATION', id: ok[0].id }] : ok.length ? [{ type: 'APPROVE_REGISTRATIONS', ids: ok.map((r) => r.id) }] : [];
  } else if (decision === 'create_new') {
    steps = pending
      .filter((r) => {
        const d = registrationDuplicates(db, r);
        if (d.kind !== 'same') return true;
        validation.push({ tone: 'warning', text: MATCH_TEXT.same(r, d) });
        return false;
      })
      .map((r) => ({ type: 'APPROVE_REGISTRATION', id: r.id, createNew: true }));
  } else if (decision === 'merge') {
    if (pending.length !== 1) throw new ToolError('Merge one registration at a time.');
    const r = pending[0];
    const d = registrationDuplicates(db, r);
    const target = d.mergeTargets.find((x) => x.id === params.company_id);
    if (!target) throw new ToolError(`${registrationLabel(r)} merges into ${d.mergeTargets.map((x) => `${x.name} (${x.id})`).join(', ') || 'no company: nothing matches it'}.`);
    const loc = params.location_id ? needLocation(target, params.location_id) : null;
    const role = params.role || ROLE_OPTIONS[0];
    if (!ROLE_OPTIONS.includes(role)) throw new ToolError(`role is one of ${ROLE_OPTIONS.join(', ')}.`);
    steps = [{ type: 'MERGE_REGISTRATION', id: r.id, companyId: target.id, locationId: loc?.id, role }];
  } else if (decision === 'decline') steps = pending.length ? [{ type: 'DECLINE_REGISTRATIONS', ids: pending.map((r) => r.id) }] : [];
  else if (decision === 'delete') {
    steps = [{ type: 'DELETE_REGISTRATIONS', ids: pending.map((r) => r.id) }];
    validation.push({ tone: 'info', text: 'Deletes the submissions only: companies made by approving them stay.' });
  } else throw new ToolError('decision is approve, create_new, merge, decline or delete.');
  const compare = [];
  if (steps.length) {
    const pv = preview(state, steps);
    const why = refused(state, pv);
    if (why) validation.push({ tone: 'critical', text: why });
    else
      all.forEach((r) => {
        const after = (pv.next.db.registrations || []).find((x) => x.id === r.id);
        const where = after?.companyId ? companyById(pv.next.db, after.companyId)?.name : after?.customerId ? 'Customer (no company)' : null;
        const now = after ? `${after.status}${where ? ` · ${where}` : ''}` : 'Deleted';
        if (now !== r.status) compare.push({ label: registrationLabel(r), before: r.status, after: now });
      });
  } else validation.push({ tone: 'critical', text: 'Nothing to do.' });
  const verb = { approve: 'Approve', create_new: 'Approve as new', merge: 'Merge', decline: 'Decline', delete: 'Delete' }[decision];
  return {
    title: `${verb} ${all.length === 1 ? registrationLabel(all[0]) : s(all.length, 'registration')}`,
    subtitle: all.length === 1 ? `${all[0].firstName} ${all[0].lastName} · ${all[0].email}` : '',
    mode: 'apply',
    applySteps: steps.length ? steps : null,
    editorSteps: null,
    compare,
    impact: null,
    validation,
    fields: [],
  };
}

// The storefront registration form: made and placed in the form builder (a template,
// then its fields; it goes live when added to the storefront there), turned off or on,
// or deleted.
function registrationForm(state, params) {
  const db = state.db;
  const has = !!db.hasRegistrationForm;
  const stateText = (d) => (!d.hasRegistrationForm ? 'No form' : d.registrationFormOff ? 'Off' : d.registrationFormPublished ? 'Live' : 'Draft (not on the storefront yet)');
  const validation = [];
  let applySteps = null;
  let editorSteps = null;
  const a = params.action;
  if (a === 'create' || a === 'edit') {
    if (a === 'create' && has) validation.push({ tone: 'critical', text: 'There is a form already: edit it instead.' });
    if (a === 'edit' && !has) validation.push({ tone: 'critical', text: 'There is no form yet: create one.' });
    editorSteps = [{ type: 'NAVIGATE', view: 'form', patch: { formEntry: a === 'create' ? 'create' : 'editor' } }];
    validation.push({ tone: 'info', text: 'Set it up in the form builder: it goes live when you add it to your storefront there.' });
  } else if (a === 'turn_off' || a === 'turn_on') {
    if (!has) validation.push({ tone: 'critical', text: 'There is no form yet.' });
    else if (!!db.registrationFormOff === (a === 'turn_off')) validation.push({ tone: 'critical', text: `It's ${a === 'turn_off' ? 'off' : 'on'} already.` });
    applySteps = [{ type: 'SET_REGISTRATION_FORM_OFF', off: a === 'turn_off' }];
    if (a === 'turn_off') validation.push({ tone: 'info', text: 'Buyers can’t apply until it’s turned back on; where it’s placed is kept.' });
  } else if (a === 'delete') {
    if (!has) validation.push({ tone: 'critical', text: 'There is no form.' });
    applySteps = [{ type: 'DELETE_REGISTRATION_FORM' }];
    validation.push({ tone: 'warning', text: 'Buyers can no longer apply and it comes off the storefront; the registrations stay.' });
  } else throw new ToolError('action is create, edit, turn_off, turn_on or delete.');
  const compare = [];
  if (applySteps && !validation.some((v) => v.tone === 'critical')) {
    const pv = preview(state, applySteps);
    compare.push({ label: 'Registration form', before: stateText(db), after: stateText(pv.next.db) });
  }
  return {
    title: { create: 'Create the registration form', edit: 'Edit the registration form', turn_off: 'Turn the registration form off', turn_on: 'Turn the registration form on', delete: 'Delete the registration form' }[a],
    subtitle: stateText(db),
    mode: applySteps ? 'apply' : 'editor',
    applySteps,
    editorSteps,
    editorLabel: 'Open the form builder',
    compare,
    impact: null,
    validation,
    fields: [],
  };
}

const BUILDERS = {
  prepare_pricing_change: pricingChange,
  prepare_pricing_for_company: pricingForCompany,
  prepare_pricing_removal: pricingRemoval,
  prepare_add_companies: companiesToAdd,
  prepare_new_pricing: newPricing,
  prepare_contract: contractDraft,
  prepare_limit_change: limitChange,
  prepare_new_limit: newLimitProposal,
  prepare_limit_delete: limitDelete,
  prepare_pricing_delete: pricingDelete,
  prepare_pricing_assign_many: pricingAssignMany,
  prepare_default_pricing: defaultPricing,
  prepare_company_settings: companySettings,
  prepare_pricing_from_quotes: pricingFromQuotes,
  prepare_contract_edit: contractEdit,
  prepare_contract_action: contractAction,
  prepare_company_removal: companyRemoval,
  prepare_buyer_change: buyerChange,
  prepare_location_edit: locationEdit,
  prepare_order_decision: orderDecision,
  prepare_registration_decision: registrationDecision,
  prepare_registration_form: registrationForm,
};

// The proposal as it stands on `state`: { title, subtitle, mode, applySteps,
// editorSteps, editorLabel, compare, impact, validation, fields, blocked, impactText }.
// Throws ToolError on input it can't use.
export function buildProposal(state, { tool, params }) {
  const fn = BUILDERS[tool];
  if (!fn) throw new ToolError(`Unknown proposal ${tool}.`);
  const p = fn(state, params || {});
  // A change to an existing pricing or limit that leaves every value as it is.
  if (['prepare_pricing_change', 'prepare_limit_change', 'prepare_default_pricing', 'prepare_company_settings'].includes(tool) && !p.compare?.length && !p.validation.some((v) => v.tone === 'critical')) {
    p.validation.unshift({ tone: 'critical', text: 'Nothing would change.' });
  }
  const blocked = p.validation.some((v) => v.tone === 'critical');
  return { ...p, blocked, impactText: p.impact?.summary || '' };
}
