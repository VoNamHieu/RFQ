import React, { createContext, useContext, useEffect, useReducer } from 'react';
import { shopifyCompanies } from './data/directory.js';
import { policyUsageCount, slotIds, hasOwnSlot, TODAY, setContractPricing } from './pricing.js';
import { newRule, newBaseBuilder, newQuantityBuilder, builderDraft } from './builders.js';
import { buildInitialState } from './initialState.js';
import { saveLive, fetchBuyerEvents } from './live/shopifyLive.js';
import { newLimit, normalizeLimit, upgradeLimits, toDraft, turnLimitOn } from './limits.js';
import { versionFlags } from '../shared/versions.js';
import {
  newAgreement,
  applyAgreement,
  unapplyAgreement,
  agreementChanges,
  isLive,
  liveStatus,
  fmtDay,
  addVersion,
  logProposalUpdate,
  closeAgreement,
  takeEffect,
  handOver,
  defaultStartDate,
  duplicateAgreement,
  liveContractPricing,
  newlyBroken,
  recordContractNumber,
  stampContractLimits,
  joinLaterLocations,
  settleAddedWhileWaiting,
  isContractTerm,
  contractOf,
  noStagedTerms,
  withStagedTerms,
  copyTerms,
  saveStagedTerms,
  dropOwnTerms,
  sameTerm,
  asContractPricing,
  asContractLimit,
  newLimitId,
  declineOf,
  openChangeRequests,
  responseKey,
  canDeleteAgreement,
  canCancelAgreement,
  cancelRequestOf,
  latestRequestOf,
  liveChangeRequestOf,
  sellerBusyOf,
  declinedSendOf,
  withdrawProposal,
  changesToAnswer,
  canEndAgreement,
  endRequestOf,
  pendingVersionOf,
  pendingDraft,
  sendPendingVersion,
  editorStartOf,
  draftFromEntry,
  entryKey,
  editedOf,
  editedFields,
  editorBaseOf,
  newContractPricingId,
  proposalState,
  approvedTakeovers,
  PAST_STATUSES,
  withdrawVersion,
} from './agreements.js';
import { todayISO, registrationDuplicates, isD2CRegistration } from './registrations.js';
import {
  clone,
  companySlotArray,
  locationSlotArray,
  addPricingToLocations,
  addCompanySlot,
  removeCompanySlot,
  demoPolicyId,
  recomputeBuyers,
  applyQuotePricingTransfer,
  injectOrderRequests,
  storefrontHeldOrders,
} from './dbHelpers.js';
import { publishOrderLimits, publishedOrderLimits, publishContracts, publishHeldOrders, readOrderRequests, removeOrderRequests, readInvoiceCheckouts, removeInvoiceCheckouts, readBuyerEvents, ORDER_LIMITS_KEY, ORDER_REQUESTS_KEY, INVOICE_CHECKOUTS_KEY, BUYER_EVENTS_KEY } from '../shared/persistence.js';
import { publishablePortalContracts } from './portalContracts.js';
import { applyBuyerEvents } from './buyerEvents.js';

// The B2B god file rebuilt #app from a single `state` on every action. Here that
// is a reducer over a view state machine + the mutable demo db. The db helpers,
// builders and initial-state assembly live in sibling modules (dbHelpers.js,
// builders.js, initialState.js).

// Re-exported so screens keep one import surface (e.g. BuildFromQuotes needs newBaseBuilder).
export { newRule, newBaseBuilder, newQuantityBuilder } from './builders.js';

// ----- "Who this pricing serves" (god-file assignmentAdapter) -----
const locKey = (companyId, locationId) => `${companyId}::${locationId}`;
// Does this location get the pricing — its own list if it has one, else the company's.
// Read-only (slotIds / hasOwnSlot never normalize in place).
const locationHolds = (c, l, kind, policyId) => (hasOwnSlot(l, kind) ? slotIds(l, kind) : slotIds(c, kind)).includes(policyId);

// ----- Companies from Shopify -----
// A Shopify location as it joins the app — it follows the company's pricing until
// given its own.
const fromShopifyLocation = (l) => ({
  id: l.id, name: l.name, terms: l.terms, ordering: l.ordering, buyers: 0, lastOrder: '—',
  pricing: { base: null, quantity: null },
});
// Names for the locations the Prototype card creates in Shopify.
const NEW_LOCATION_NAMES = ['Hue', 'Nha Trang', 'Vung Tau', 'Bien Hoa', 'Quy Nhon', 'Vinh', 'Thai Nguyen', 'Da Lat', 'Buon Ma Thuot', 'Nam Dinh'];

// Read a saved policy's current assignment back into builder fields, so opening it
// shows who it serves and re-saving preserves that unless the merchant changes it.
// A company whose every location gets it is a company pick; otherwise its
// locations that get it are location picks.
function seedAssignment(policy, db) {
  const kind = policy.priceKind === 'quantity' ? 'quantity' : 'base';
  if (policy.audienceType !== 'd2c') {
    const b2bCompanyIds = [];
    const b2bLocationKeys = [];
    // Locations added later get it when a company with locations holds it itself
    // (on all its locations or some). Off until picked.
    let laterFor = 0;
    (db.companies || []).forEach((c) => {
      const locs = c.locations || [];
      const held = locs.filter((l) => locationHolds(c, l, kind, policy.id));
      if (locs.length && slotIds(c, kind).includes(policy.id)) laterFor += 1;
      if (locs.length ? held.length === locs.length : slotIds(c, kind).includes(policy.id)) b2bCompanyIds.push(c.id);
      else held.forEach((l) => b2bLocationKeys.push(locKey(c.id, l.id)));
    });
    const b2bApplyLater = laterFor > 0;
    return { b2bCompanyIds, b2bLocationKeys, b2bApplyLater, customerTarget: 'none', assignmentTargetIds: [] };
  }
  const tags = (db.tagPricing || []).filter((t) => t.defaultPolicyId === policy.id).map((t) => t.id);
  const none = { b2bCompanyIds: [], b2bLocationKeys: [] };
  if (tags.length) return { ...none, customerTarget: 'tags', assignmentTargetIds: tags };
  const specific = (db.customers || []).filter((cu) => cu.policyId === policy.id).map((cu) => cu.id);
  if (specific.length) return { ...none, customerTarget: 'specific', assignmentTargetIds: specific };
  if (db.defaults?.wholesalePolicyId === policy.id) return { ...none, customerTarget: 'all', assignmentTargetIds: [] };
  return { ...none, customerTarget: 'none', assignmentTargetIds: [] };
}

// Make exactly the `wanted` locations of a company (with locations) get a pricing;
// with any wanted, `later` says whether locations added later get it too.
// Only touches a company whose pick actually changes, so re-saving an unchanged
// pick never reshapes where the pricing is stored.
function syncCompanyLocations(c, kind, policyId, wanted, priority, later = true) {
  const locs = c.locations || [];
  const ensure = (list) => {
    if (!list.some((e) => e.id === policyId)) list.push({ id: policyId, priority: priority || list.length + 1 });
  };
  const all = locs.every(wanted);
  const atCompany = later && locs.some(wanted);
  const unchanged = locs.every((l) => wanted(l) === locationHolds(c, l, kind, policyId));
  if (unchanged && slotIds(c, kind).includes(policyId) === atCompany) return;
  if (all && atCompany) {
    // Every location: the company holds it (locations added later get it too),
    // and so does any location keeping its own list.
    addCompanySlot(c, kind, policyId, priority);
    locs.forEach((l) => hasOwnSlot(l, kind) && ensure(locationSlotArray(c, l, kind)));
    return;
  }
  // Some locations (or all of today's, not later ones): each ticked one holds it in
  // its own list (starting from what it inherited — copied before the company lets
  // go), the company doesn't.
  locs.forEach((l) => wanted(l) && ensure(locationSlotArray(c, l, kind)));
  if (atCompany) {
    // Some, and locations added later: the company holds it, and each unticked one
    // keeps its own list without it.
    locs.forEach((l) => {
      if (wanted(l)) return;
      locationSlotArray(c, l, kind);
      removeCompanySlot(l, kind, policyId);
    });
    addCompanySlot(c, kind, policyId, priority);
    return;
  }
  removeCompanySlot(c, kind, policyId);
  locs.forEach((l) => !wanted(l) && hasOwnSlot(l, kind) && removeCompanySlot(l, kind, policyId));
}

// Push the builder's assignment choices into the db on save. B2B syncs exactly
// which locations get this pricing (of its kind); D2C sets the chosen customer /
// tag / global target. A full sync — unticking removes the pricing — and it is
// cleared from the other audience so a policy is never assigned as both.
function applyAssignment(db, policyId, b) {
  const kind = b.priceKind === 'quantity' ? 'quantity' : 'base';
  const audience = b.audienceType === 'd2c' ? 'd2c' : 'b2b';

  if (audience !== 'b2b') {
    (db.companies || []).forEach((c) => {
      [c, ...(c.locations || [])].forEach((holder) => {
        if (!holder.pricing) return;
        removeCompanySlot(holder, 'quantity', policyId);
        removeCompanySlot(holder, 'base', policyId);
      });
    });
    // Nor the store-wide B2B default ("All Companies").
    if (db.defaults?.b2bPolicyId === policyId) db.defaults.b2bPolicyId = null;
  }
  if (audience !== 'd2c') {
    (db.customers || []).forEach((cu) => { if (cu.policyId === policyId) cu.policyId = null; });
    (db.tagPricing || []).forEach((t) => { if (t.defaultPolicyId === policyId) t.defaultPolicyId = null; });
    if (db.defaults?.wholesalePolicyId === policyId) db.defaults.wholesalePolicyId = null;
  }

  if (audience === 'b2b') {
    const wantCompany = new Set(b.b2bCompanyIds || []);
    const wantLoc = new Set(b.b2bLocationKeys || []);
    (db.companies || []).forEach((c) => {
      const locs = c.locations || [];
      if (!locs.length) {
        const holds = slotIds(c, kind).includes(policyId);
        if (wantCompany.has(c.id) && !holds) addCompanySlot(c, kind, policyId, b.priority);
        else if (!wantCompany.has(c.id) && holds) removeCompanySlot(c, kind, policyId);
        return;
      }
      syncCompanyLocations(c, kind, policyId, (l) => wantCompany.has(c.id) || wantLoc.has(locKey(c.id, l.id)), b.priority, b.b2bApplyLater === true);
    });
    return;
  }

  const target = b.customerTarget || 'none';
  const ids = new Set(b.assignmentTargetIds || []);
  (db.customers || []).forEach((cu) => {
    if (target === 'specific') cu.policyId = ids.has(cu.id) ? policyId : cu.policyId === policyId ? null : cu.policyId;
    else if (cu.policyId === policyId) cu.policyId = null;
  });
  (db.tagPricing || []).forEach((t) => {
    if (target === 'tags') t.defaultPolicyId = ids.has(t.id) ? policyId : t.defaultPolicyId === policyId ? null : t.defaultPolicyId;
    else if (t.defaultPolicyId === policyId) t.defaultPolicyId = null;
  });
  db.defaults = db.defaults || {};
  if (['all', 'logged_in', 'logged_out'].includes(target)) db.defaults.wholesalePolicyId = policyId;
  else if (db.defaults.wholesalePolicyId === policyId) db.defaults.wholesalePolicyId = null;
}

// Approve = activate the buyer as the main contact of a new Company (a D2C
// registration becomes a customer instead — see approveAsCustomer). Duplicates are
// resolved first (see registrationDuplicates / joinRegistration). Mutates `db`.
function approveRegistration(db, reg) {
  const name = `${reg.firstName} ${reg.lastName}`.trim();
  const when = new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
  let n = db.companies.length + 1;
  while (db.companies.some((c) => c.id === `c${n}`)) n += 1;
  const id = `c${n}`;
  const company = {
    id,
    name: reg.company,
    mainContact: name,
    source: 'Registration form',
    pricing: { base: [], quantity: null },
    revenue: 0,
    // One starting location with the same defaults normalizeDb gives seeded ones.
    locations: [{
      id: `${id}-l1`, name: 'Head office', terms: 'Not set', ordering: 'Buys directly', buyers: 1, lastOrder: '—',
      status: 'Active', paymentTerms: 'No payment terms', purchasingMode: 'DIRECT', externalId: '',
      shipping: { country: reg.country || '', address1: '', address2: '', city: '', postal: '', phone: '' },
      billingSameAsShipping: true, editableShipping: false, taxId: reg.taxId || '', taxSettings: 'collect',
      pricing: { base: null, quantity: null },
    }],
    contacts: [{ name, email: reg.email, role: 'Location admin', access: 'Buys directly', locations: 'Head office' }],
    quotes: [],
    exceptions: [],
    activity: [{ when, what: `Created from ${name}'s B2B registration` }],
    orders: [],
  };
  db.companies.push(company);
  Object.assign(reg, { status: 'approved', decidedAt: todayISO(), companyId: company.id });
}

// An email belongs to one Company only: take the buyer off the Company they're a
// contact at before they land in another one. Mutates `db`.
function removeContactFrom(db, company, email, movedTo) {
  const c = db.companies.find((x) => x.id === company.id);
  if (!c) return;
  const key = (email || '').trim().toLowerCase();
  const leaving = (c.contacts || []).find((ct) => (ct.email || '').trim().toLowerCase() === key);
  if (!leaving) return;
  c.contacts = c.contacts.filter((ct) => ct !== leaving);
  recomputeBuyers(c);
  if (c.mainContact === leaving.name) c.mainContact = c.contacts[0]?.name || '';
  const when = new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
  c.activity = [{ when, what: `${leaving.name} moved to ${movedTo} from a B2B registration` }, ...(c.activity || [])];
}

// Merge a registration's buyer into an existing Company, at the picked location and
// role: added as a contact, or — already one there — their location / role updated.
// No new Company. Mutates `db`; returns the Company.
function joinRegistration(db, reg, companyId, locationId, role) {
  const target = db.companies.find((c) => c.id === companyId);
  if (!target) return null;
  const name = `${reg.firstName} ${reg.lastName}`.trim();
  const when = new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit' });
  const loc = (target.locations || []).find((l) => l.id === locationId) || (target.locations || [])[0] || null;
  const email = (reg.email || '').trim().toLowerCase();
  target.contacts = target.contacts || [];
  const existing = target.contacts.find((ct) => (ct.email || '').trim().toLowerCase() === email);
  if (existing) {
    Object.assign(existing, { role: role || existing.role, locations: loc?.name || existing.locations, access: loc?.ordering || existing.access });
    target.activity = [{ when, what: `${existing.name}'s access updated from a B2B registration` }, ...(target.activity || [])];
  } else {
    target.contacts.push({ name, email: reg.email, role: role || 'Ordering only', access: loc?.ordering || 'Buys directly', locations: loc?.name || '' });
    target.activity = [{ when, what: `${name} added from a B2B registration` }, ...(target.activity || [])];
  }
  recomputeBuyers(target);
  Object.assign(reg, { status: 'approved', decidedAt: todayISO(), companyId: target.id, mergedInto: target.id });
  return target;
}

// Approve into a new Company; an existing Shopify customer with the email is
// reused as its main contact (never a second customer). Mutates `db`.
function approveReusingCustomer(db, reg, customer) {
  approveRegistration(db, reg);
  const created = db.companies.find((c) => c.id === reg.companyId);
  if (created && customer) created.activity[0].what += ` (existing customer ${customer.name})`;
  reg.linkedCustomerId = customer ? customer.id : null;
}

// A D2C registration (no company name): the buyer becomes a Shopify customer in no
// company — an existing customer with the email is reused (never a second one).
// Mutates `db`.
function approveAsCustomer(db, reg, customer) {
  let cu = customer;
  if (!cu) {
    let n = (db.customers || []).length + 1;
    while ((db.customers || []).some((c) => c.id === `w${n}`)) n += 1;
    cu = { id: `w${n}`, name: `${reg.firstName} ${reg.lastName}`.trim(), email: reg.email, status: 'Active', source: 'Registration form', tags: [], policyId: null, lastOrder: '—', orders: 0 };
    db.customers = [...(db.customers || []), cu];
  }
  Object.assign(reg, { status: 'approved', decidedAt: todayISO(), customerId: cu.id, linkedCustomerId: customer ? customer.id : null });
}

// The contract editor on `ag` (a copy, nothing staged yet) — on the latest version in its
// version history (editorStartOf): the version waiting for its buyers, when it has one
// (pendingVersionOf), with that version's pricing and limits staged, or one they
// declined since the version in force. `loaded`: the version history entry it's on.
// `returnTo`: where closing it goes — by default the page it was opened from.
// A Draft (saved, never activated or sent) is still new: its company can be picked.
function openContractEditor(state, ag, returnTo = { view: state.view, selectedCompany: state.selectedCompany, companyTab: state.companyTab, selectedLocation: state.selectedLocation }) {
  const start = editorStartOf(ag);
  return { ...state, view: 'agreements', agreementEditor: withEditorStart({ ...start, returnTo, ...(ag.status === 'Draft' ? { pickCompany: true } : {}) }) };
}
// The contract editor as it opened or was last saved: `pristine` (editedOf) tells
// unsaved edits apart — the save bar shows while there are some — and `base` is what
// Discard goes back to.
function withEditorStart(ed) {
  return { ...ed, pristine: editedOf(ed), base: { draft: clone(ed.draft), staged: clone(ed.staged || null), loaded: ed.loaded ?? null } };
}
// After Send to buyer or Save as version the editor stays, on the contract as saved;
// closing it still goes back where it was opened from (`returnTo`).
function editorAfterSave(state, ag) {
  return withEditorStart({ ...editorStartOf(ag), returnTo: state.agreementEditor?.returnTo || null });
}

// The pricing editor's edits (its pricing, and the company's locations picked for it),
// to tell unsaved ones apart: as it opened (`builderStart`) and as it is now.
function pricingEdits(builder, ctx) {
  return { builder: clone(builder), locationIds: clone(ctx?.locationIds ?? null), applyLater: ctx?.applyLater ?? null };
}
export const pricingEdited = (state) =>
  !!state.builder && !!state.builderStart && JSON.stringify(pricingEdits(state.builder, state.editorContext)) !== JSON.stringify(state.builderStart);
export const limitEdited = (state) => !!state.limitEditor?.start && JSON.stringify(state.limitEditor.draft) !== JSON.stringify(state.limitEditor.start);

function reducer(state, action) {
  switch (action.type) {
    case 'NAVIGATE': {
      // A "View …" link's way back (`backTo`, companyLayout.jsx) lasts while its list is
      // open; going anywhere else drops it.
      const backTo = action.patch && 'backTo' in action.patch ? action.patch.backTo : action.view === state.view ? state.backTo || null : null;
      return { ...state, view: action.view, ...(action.patch || {}), backTo };
    }
    case 'OPEN_COMPANY':
      // `location` opens the Orders filtered to that location (`quotesLocation` the Quotes
      // page), `filter` a full page on a
      // subset, `backTo` gives that page a way back (a location's held-orders banner).
      return {
        ...state,
        view: 'company',
        selectedCompany: action.id,
        companyTab: action.tab || 'pricing',
        ordersLocation: action.location || 'all',
        quotesLocation: action.quotesLocation || 'all',
        companyListFilter: action.filter || null,
        backTo: action.backTo || null,
      };
    // An order's page in the app (screens/OrderDetail.jsx); `backTo` returns to where it
    // was opened from (a company's Orders, its full page, a location's order history).
    case 'OPEN_ORDER':
      return {
        ...state,
        view: 'order',
        selectedCompany: action.companyId,
        selectedOrder: { companyId: action.companyId, orderId: action.orderId },
        backTo: action.backTo || null,
      };
    case 'SET_COMPANY_TAB':
      // `filter` opens a full page (View all) on a subset: 'waiting' quotes, orders for 'review'.
      return { ...state, companyTab: action.tab, companyListFilter: action.filter || null, quotesLocation: 'all', backTo: null };
    // ----- Registrations (storefront form submissions) -----
    // Picking a template in the form builder creates the registration form.
    case 'CREATE_REGISTRATION_FORM':
      return { ...state, db: { ...state.db, hasRegistrationForm: true, registrationFormPublished: false, registrationFormOff: false } };
    // Adding the form to a storefront place (Theme Editor) publishes it — app home shows Draft until then.
    case 'PUBLISH_REGISTRATION_FORM':
      return { ...state, db: { ...state.db, registrationFormPublished: true } };
    // "Turn form off" in the builder: buyers can't apply until it's turned back on. Where
    // it's published is kept, so turning it on goes straight back to Live (or Draft).
    // Deleting the form: buyers can no longer apply and it comes off every place; the
    // submissions stay. A new form starts from the template (its saved config is cleared
    // by the builder). Back to the registrations list.
    case 'DELETE_REGISTRATION_FORM':
      return {
        ...state,
        db: { ...state.db, hasRegistrationForm: false, registrationFormPublished: false, registrationFormOff: false },
        view: 'registrations',
        formEntry: null,
        toast: 'Form deleted',
      };
    case 'SET_REGISTRATION_FORM_OFF':
      return { ...state, db: { ...state.db, registrationFormOff: action.off }, toast: action.off ? 'Form turned off' : 'Form turned on' };
    case 'SET_HOME_GUIDE':
      return { ...state, homeGuideHidden: action.hidden };
    case 'OPEN_REGISTRATION':
      return { ...state, view: 'registration', selectedRegistration: action.id };
    case 'SET_REGISTRATION_FILTER':
      return { ...state, registrationFilter: action.filter };
    case 'SET_REGISTRATION_SEARCH':
      return { ...state, registrationSearch: action.value };
    case 'SET_REGISTRATION_SORT':
      return { ...state, registrationSort: action.value };
    // One registration, into the Company the merchant picked (null → new Company).
    case 'APPROVE_REGISTRATION': {
      const db = clone(state.db);
      const reg = (db.registrations || []).find((r) => r.id === action.id);
      if (!reg || reg.status !== 'pending') return state;
      // Matches need the merchant's choice: a new Company is created only when they
      // pick it (case 2 — the contact moves there; case 3 — same name allowed).
      // Case 1 (same email, same company) is merge or decline only. The page shows
      // those choices instead of Approve, so a match does nothing here.
      const d = registrationDuplicates(db, reg);
      // D2C: a Shopify customer, no company. A company contact becomes one only when the
      // merchant picks it (createNew) — they leave the company.
      if (isD2CRegistration(reg)) {
        if (d.blocking && !action.createNew) return state;
        if (d.contactOf) removeContactFrom(db, d.contactOf, reg.email, 'D2C');
        approveAsCustomer(db, reg, d.customer);
        return { ...state, db, toast: 'Registration approved' };
      }
      if (d.kind === 'same' || ((d.kind === 'contact' || d.kind === 'company') && !action.createNew)) {
        return state;
      }
      // A contact elsewhere moves to the new Company (an email belongs to one Company).
      if (d.contactOf) removeContactFrom(db, d.contactOf, reg.email, reg.company);
      approveReusingCustomer(db, reg, d.customer);
      return { ...state, db, toast: 'Registration approved' };
    }
    // Merge into an existing Company (the email's, or the same-name one) at a location + role.
    case 'MERGE_REGISTRATION': {
      const db = clone(state.db);
      const reg = (db.registrations || []).find((r) => r.id === action.id);
      if (!reg || reg.status !== 'pending') return state;
      const d = registrationDuplicates(db, reg);
      if (!d.mergeTargets.some((c) => c.id === action.companyId)) return state;
      // Joining a different Company than the one they're a contact at moves them.
      const moving = d.contactOf && d.contactOf.id !== action.companyId;
      const targetName = db.companies.find((c) => c.id === action.companyId)?.name;
      if (moving) removeContactFrom(db, d.contactOf, reg.email, targetName);
      joinRegistration(db, reg, action.companyId, action.locationId, action.role);
      return { ...state, db, toast: 'Registration merged' };
    }
    // Bulk: each buyer gets a new Company (D2C buyers: a customer), reusing an existing customer; registrations
    // matching an existing contact or company name are skipped (open one to choose).
    case 'APPROVE_REGISTRATIONS': {
      const db = clone(state.db);
      const regs = (db.registrations || []).filter((r) => action.ids.includes(r.id) && r.status === 'pending');
      // One by one, so two in the same batch for the same new company don't both create it.
      // Matches are skipped (the confirm modal says so).
      const ok = [];
      regs.forEach((reg) => {
        const d = registrationDuplicates(db, reg);
        if (d.blocking) return;
        if (isD2CRegistration(reg)) approveAsCustomer(db, reg, d.customer);
        else approveReusingCustomer(db, reg, d.customer);
        ok.push(reg);
      });
      return { ...state, db, toast: ok.length === 1 ? '1 registration approved' : `${ok.length} registrations approved` };
    }
    case 'DECLINE_REGISTRATIONS': {
      const db = clone(state.db);
      const today = todayISO();
      const regs = (db.registrations || []).filter((r) => action.ids.includes(r.id) && r.status === 'pending');
      regs.forEach((reg) => Object.assign(reg, { status: 'declined', decidedAt: today }));
      return { ...state, db, toast: regs.length === 1 ? 'Registration declined' : `${regs.length} registrations declined` };
    }
    // Removes the submissions only — Companies created by approving them stay.
    case 'DELETE_REGISTRATIONS': {
      const db = clone(state.db);
      const before = (db.registrations || []).length;
      db.registrations = (db.registrations || []).filter((r) => !action.ids.includes(r.id));
      const n = before - db.registrations.length;
      const leave = state.view === 'registration' && action.ids.includes(state.selectedRegistration);
      return {
        ...state,
        db,
        ...(leave ? { view: 'registrations', selectedRegistration: null } : {}),
        toast: n === 1 ? 'Registration deleted' : `${n} registrations deleted`,
      };
    }
    case 'OPEN_QUOTE':
      return { ...state, view: 'quote', selectedQuote: action.id };
    case 'OPEN_LOCATION':
      return { ...state, view: 'location', selectedCompany: action.companyId, selectedLocation: action.locationId };
    case 'ASSIGN_BUYER': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const l = c?.locations?.find((x) => x.id === action.locationId);
      const ct = c?.contacts?.find((x) => x.email === action.email);
      if (c && l && ct) {
        ct.locations = l.name;
        if (action.role) ct.role = action.role;
        recomputeBuyers(c);
      }
      return { ...state, db, toast: 'Buyer assigned' };
    }
    case 'UNASSIGN_BUYER': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const ct = c?.contacts?.find((x) => x.email === action.email);
      if (c && ct) {
        ct.locations = '';
        recomputeBuyers(c);
      }
      return { ...state, db, toast: 'Buyer removed' };
    }
    // Locations tab → Add location: the company's Shopify locations not in the app
    // yet. Each comes with the contacts at it (a contact already here without a
    // location gets it back) and follows the company's pricing.
    case 'ADD_SHOPIFY_LOCATIONS': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const shp = c && shopifyCompanies(state.shopifyNewLocations).find((s) => s.id === c.shopifyCompanyId || s.name === c.name);
      if (!shp) return state;
      const has = (l) => (c.locations || []).some((x) => x.id === l.id || x.name === l.name);
      const picked = (shp.locations || []).filter((l) => (action.shopifyLocationIds || []).includes(l.id) && !has(l));
      if (!picked.length) return state;
      const names = picked.map((l) => l.name);
      c.contacts = c.contacts || [];
      (shp.contacts || [])
        .filter((sc) => names.includes(sc.location))
        .forEach((sc) => {
          const known = c.contacts.find((ct) => ct.email === sc.email);
          if (!known) c.contacts.push({ name: sc.name, email: sc.email, role: sc.role, access: sc.access, locations: sc.location });
          else if (!known.locations) known.locations = sc.location;
        });
      const added = picked.map((l) => ({ ...fromShopifyLocation(l), buyers: c.contacts.filter((ct) => ct.locations === l.name).length }));
      // They join the company's contracts that apply to locations added later.
      joinLaterLocations(db, c, added);
      return { ...state, db, toast: added.length === 1 ? 'Location added' : `${added.length} locations added` };
    }
    // Removes locations from the app only (Shopify keeps them, unless already deleted
    // there): their pricing goes with them, and order limits / agreements / contacts
    // stop pointing at them.
    case 'DELETE_LOCATIONS': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      if (!c) return state;
      const ids = action.locationIds || [];
      const names = (c.locations || []).filter((l) => ids.includes(l.id)).map((l) => l.name);
      c.locations = (c.locations || []).filter((l) => !ids.includes(l.id));
      (c.contacts || []).forEach((ct) => {
        if (names.includes(ct.locations)) ct.locations = '';
      });
      db.limits = (db.limits || []).map((l) => ({
        ...l,
        locationKeys: (l.locationKeys || []).filter((k) => !ids.some((id) => k === `${c.id}::${id}`)),
      }));
      db.agreements = (db.agreements || []).map((a) =>
        a.companyId === c.id && a.locationIds ? { ...a, locationIds: a.locationIds.filter((id) => !ids.includes(id)) } : a
      );
      // A live contract for some locations that has none left ends.
      db.agreements.forEach((a) => {
        if (a.companyId === c.id && isLive(a) && Array.isArray(a.locationIds) && !a.locationIds.length) closeAgreement(db, a, 'Ended', 'Ended');
      });
      const leaveDetail = state.view === 'location' && ids.includes(state.selectedLocation);
      return {
        ...state,
        db,
        ...(leaveDetail ? { view: 'company', companyTab: 'locations', selectedLocation: null } : {}),
        toast: ids.length === 1 ? 'Location deleted' : `${ids.length} locations deleted`,
      };
    }
    // Live edit of a location's fields (general / shipping / commerce settings).
    case 'SET_LOCATION_FIELD': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const l = c?.locations?.find((x) => x.id === action.locationId);
      if (l) Object.assign(l, action.patch);
      return { ...state, db, ...(action.silent ? {} : { toast: 'Location updated' }) };
    }
    case 'OPEN_PRICE_BOARD':
      // `locationId`: opened from a location's page, it starts on that location.
      return { ...state, priceBoard: { companyId: action.companyId, locationId: action.locationId || null } };
    case 'CLOSE_PRICE_BOARD':
      return { ...state, priceBoard: null };
    // ----- Assign / swap base pricing -----
    case 'OPEN_ASSIGN':
      // applyTo / locationIds: from a company page, add to all its locations or some.
      return {
        ...state,
        assign: {
          companyId: action.companyId,
          locationId: action.locationId || null,
          mode: action.mode,
          kind: action.kind || 'base',
          swapId: action.swapId || null,
          selectedIds: [],
          applyTo: 'all',
          applyLater: false, // locations added later get it too (off until ticked)
          locationIds: [],
        },
      };
    // Editor context tweaks made inside the editor (e.g. which of the company's
    // locations a new pricing goes to).
    case 'EDITOR_CONTEXT_PATCH':
      return { ...state, editorContext: { ...(state.editorContext || {}), ...action.patch } };
    case 'ASSIGN_PATCH':
      return { ...state, assign: { ...state.assign, ...action.patch } };
    case 'ASSIGN_SET':
      // The picker's OptionList returns the full selection; add is multi (base and
      // quantity alike), swap is single (allowMultiple off ⇒ at most one id).
      return { ...state, assign: { ...state.assign, selectedIds: action.ids || [] } };
    case 'CLOSE_ASSIGN':
      return { ...state, assign: null };
    case 'ASSIGN_CONFIRM': {
      const a = state.assign;
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === a.companyId);
      const ids = a.selectedIds || [];
      // Assigning to a location (from its page) writes the location's own list;
      // adding from a company page goes to all its locations or the picked ones.
      const loc = a.locationId ? c?.locations?.find((x) => x.id === a.locationId) : null;
      const kind = a.kind === 'quantity' ? 'quantity' : 'base';
      if (c && ids.length && !a.locationId && a.mode !== 'swap') {
        const locIds = a.applyTo === 'some' ? a.locationIds || [] : null;
        // All locations (picked from 2+) always includes locations added later.
        const later = (locIds === null && (c.locations || []).length > 1) || a.applyLater === true;
        ids.forEach((id) => {
          const pol = db.policies.find((p) => p.id === id);
          addPricingToLocations(c, kind, id, pol?.priority, locIds, later);
        });
      } else if (c && ids.length && (!a.locationId || loc)) {
        const list = loc ? locationSlotArray(c, loc, kind) : companySlotArray(c, kind);
        if (a.mode === 'swap') {
          const pol = db.policies.find((p) => p.id === ids[0]);
          const idx = list.findIndex((e) => e.id === a.swapId);
          if (idx >= 0) list[idx] = { id: ids[0], priority: pol?.priority ?? list[idx].priority };
        } else {
          // Multi-select: add each picked pricing that isn't already assigned.
          ids.forEach((id) => {
            if (!list.some((e) => e.id === id)) {
              const pol = db.policies.find((p) => p.id === id);
              list.push({ id, priority: pol?.priority ?? list.length + 1 });
            }
          });
        }
      }
      return { ...state, db, assign: null, toast: a.mode === 'swap' ? 'Pricing swapped' : 'Pricing assigned' };
    }
    // Remove one pricing from a location (from its page). Inherited pricing is
    // copied into the location's own list first, so only this one goes.
    case 'REMOVE_LOCATION_PRICING': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const loc = c?.locations?.find((x) => x.id === action.locationId);
      if (loc) {
        const list = locationSlotArray(c, loc, action.kind);
        loc.pricing[action.kind] = list.filter((e) => e.id !== action.policyId);
      }
      return { ...state, db, toast: `${action.kind === 'quantity' ? 'Quantity' : 'Base'} pricing removed` };
    }
    case 'REMOVE_COMPANY_QUANTITY': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      if (c) removeCompanySlot(c, 'quantity', action.policyId);
      return { ...state, db, toast: 'Quantity pricing removed' };
    }
    // Whether locations added later get a pricing (the switch on the company's
    // Pricing tab, with auto-add locations on). Today's locations keep what they have.
    case 'SET_PRICING_APPLY_LATER': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const locs = c?.locations || [];
      const holders = locs.filter((l) => locationHolds(c, l, action.kind, action.policyId)).map((l) => l.id);
      if (!holders.length) return state;
      const priority = [c, ...locs]
        .map((h) => (Array.isArray(h.pricing?.[action.kind]) ? h.pricing[action.kind] : []).find((e) => e.id === action.policyId))
        .find(Boolean)?.priority;
      syncCompanyLocations(c, action.kind, action.policyId, (l) => holders.includes(l.id), priority, action.on);
      return { ...state, db, toast: action.on ? 'Auto-apply turned on' : 'Auto-apply turned off' };
    }
    // ----- Assign one policy to many targets (companies / customers / tags / global) -----
    case 'OPEN_MULTI_ASSIGN':
      return { ...state, assignMulti: { policyId: action.policyId } };
    case 'CLOSE_MULTI_ASSIGN':
      return { ...state, assignMulti: null };
    case 'MULTI_ASSIGN': {
      const db = clone(state.db);
      const pol = db.policies.find((p) => p.id === action.policyId);
      if (!pol) return { ...state, assignMulti: null };
      const kind = pol.priceKind === 'quantity' ? 'quantity' : 'base';
      const ids = action.ids || [];
      if (action.targetType === 'company') {
        ids.forEach((id) => {
          const c = db.companies.find((x) => x.id === id);
          if (c) addPricingToLocations(c, kind, pol.id, pol.priority);
        });
      } else if (action.targetType === 'location') {
        ids.forEach((key) => {
          const [cid, lid] = key.split('::');
          const c = db.companies.find((x) => x.id === cid);
          const l = c?.locations?.find((x) => x.id === lid);
          if (!l) return;
          const list = locationSlotArray(c, l, kind);
          if (!list.some((e) => e.id === pol.id)) list.push({ id: pol.id, priority: pol.priority || list.length + 1 });
        });
      } else if (action.targetType === 'customer') {
        ids.forEach((id) => {
          const cu = (db.customers || []).find((x) => x.id === id);
          if (cu) cu.policyId = pol.id;
        });
      } else if (action.targetType === 'tag') {
        ids.forEach((id) => {
          const t = (db.tagPricing || []).find((x) => x.id === id);
          if (t) t.defaultPolicyId = pol.id;
        });
      } else if (action.targetType === 'global') {
        db.defaults = { ...(db.defaults || {}), [pol.audienceType === 'd2c' ? 'wholesalePolicyId' : 'b2bPolicyId']: pol.id };
      }
      return { ...state, db, assignMulti: null, toast: 'Pricing assigned' };
    }
    // ----- Add-company wizard -----
    // Add Shopify companies: pick one or more, add them — pricing is set afterwards.
    // selected: shopifyCompanyIds — each comes with its locations not in the app yet that
    // are ticked (all of them, unless unticked: { [shopifyCompanyId]: locationIds }).
    // "Automatically add new locations" starts ticked.
    case 'OPEN_ADD_COMPANY':
      return { ...state, addCompany: { selected: [], unticked: {}, search: '', autoAddLocations: true } };
    case 'ADD_COMPANY_PATCH':
      return { ...state, addCompany: { ...state.addCompany, ...action.patch } };
    case 'CLOSE_ADD_COMPANY':
      return { ...state, addCompany: null };
    case 'ADD_COMPANY_CONFIRM': {
      const ac = state.addCompany;
      const directory = shopifyCompanies(state.shopifyNewLocations);
      const db = clone(state.db);
      // The ticked locations not in the app yet come in, each with the contacts at it (a
      // contact with no location comes with the company). New locations follow the
      // company's pricing until given their own. With auto-add ticked, locations
      // created on the company in Shopify later join it too (SHOPIFY_LOCATION_CREATED);
      // the choice applies to every picked company, already-added ones included.
      const autoAdd = !!ac.autoAddLocations;
      const added = []; // { id, isNew, n }
      // The first company is added on its own (the picker allows one).
      const ids = db.companies.length === 0 ? (ac.selected || []).slice(0, 1) : ac.selected || [];
      ids.forEach((shopifyId) => {
        const shp = directory.find((s) => s.id === shopifyId);
        if (!shp) return;
        // Already in the app (added before with some locations): add the rest to it.
        const existing = db.companies.find((c) => c.shopifyCompanyId === shp.id || c.name === shp.name);
        const has = (l) => (existing?.locations || []).some((x) => x.id === l.id || x.name === l.name);
        const off = (ac.unticked || {})[shp.id] || [];
        const picked = (shp.locations || []).filter((l) => !has(l) && !off.includes(l.id));
        if (!picked.length) return;
        const contactsAt = (names, withUnplaced) =>
          (shp.contacts || [])
            .filter((c) => names.includes(c.location) || (withUnplaced && !c.location))
            .map((c) => ({ name: c.name, email: c.email, role: c.role, access: c.access, locations: c.location }));
        if (existing) {
          // They join the company's contracts that apply to locations added later.
          joinLaterLocations(db, existing, picked.map(fromShopifyLocation));
          existing.autoAddLocations = autoAdd;
          const known = new Set((existing.contacts || []).map((c) => c.email));
          existing.contacts = [...(existing.contacts || []), ...contactsAt(picked.map((l) => l.name), false).filter((c) => !known.has(c.email))];
          added.push({ id: existing.id, isNew: false, n: picked.length });
          return;
        }
        let seq = db.companies.length + 1;
        while (db.companies.some((c) => c.id === `c${seq}`)) seq += 1;
        const id = `c${seq}`;
        const contacts = contactsAt(picked.map((l) => l.name), true);
        db.companies.push({
          id,
          name: shp.name,
          mainContact: contacts[0]?.name || '',
          source: 'Company application',
          pricing: { base: null, quantity: null },
          revenue: 0,
          locations: picked.map(fromShopifyLocation),
          autoAddLocations: autoAdd,
          contacts,
          quotes: [],
          exceptions: [],
          activity: [],
          orders: [],
          shopifyCompanyId: shp.id,
        });
        added.push({ id, isNew: true, n: picked.length });
      });
      if (!added.length) return state;
      // Back on the company list, the added ones first (recentCompanyIds) — with the
      // tab and search cleared so none is filtered out.
      const toList = {
        addCompany: null,
        view: 'customers',
        listFilter: 'all',
        companySearch: '',
        recentCompanyIds: added.map((a) => a.id),
      };
      // The very first company lands on its Pricing tab to set it up (the empty
      // states there offer Add base / quantity pricing); after that, the list.
      if (state.db.companies.length === 0) {
        return { ...state, db, addCompany: null, view: 'company', selectedCompany: added[0].id, companyTab: 'pricing', toast: 'Company added' };
      }
      if (added.length === 1) {
        const [a] = added;
        const toast = a.isNew ? 'Company added' : `${a.n} location${a.n === 1 ? '' : 's'} added`;
        return { ...state, db, ...toList, toast };
      }
      const nNew = added.filter((a) => a.isNew).length;
      const toast = nNew === added.length ? `${nNew} companies added` : `${added.length} companies updated`;
      return { ...state, db, ...toList, toast };
    }
    case 'SET_AUTO_ADD_LOCATIONS': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      if (c) c.autoAddLocations = action.on;
      return { ...state, db, toast: action.on ? 'Auto-add turned on' : 'Auto-add turned off' };
    }
    // Prototype: a location is created on a company in Shopify (the
    // company_locations/create webhook). It joins the Shopify directory; if the
    // company is in the app with auto-add on, it joins the company too.
    case 'SHOPIFY_LOCATION_CREATED': {
      const shp = shopifyCompanies(state.shopifyNewLocations).find((s) => s.id === action.shopifyId);
      if (!shp) return state;
      const created = state.shopifyNewLocations[shp.id] || [];
      const taken = new Set((shp.locations || []).map((l) => l.name));
      const name = NEW_LOCATION_NAMES.find((n) => !taken.has(n)) || `Location ${shp.locations.length + 1}`;
      const loc = { id: `${shp.id}_new${created.length + 1}`, name, terms: 'Net 30', ordering: 'Buys directly' };
      const shopifyNewLocations = { ...state.shopifyNewLocations, [shp.id]: [...created, loc] };
      const linked = state.db.companies.find((c) => c.shopifyCompanyId === shp.id || c.name === shp.name);
      if (!linked || !linked.autoAddLocations) return { ...state, shopifyNewLocations, toast: 'Location created' };
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === linked.id);
      // It joins the company's contracts that apply to locations added later.
      joinLaterLocations(db, c, [fromShopifyLocation(loc)]);
      c.activity = [{ when: 'Today', what: `${name} added automatically from Shopify` }, ...(c.activity || [])];
      return { ...state, db, shopifyNewLocations, toast: 'Location added' };
    }
    case 'SET_LIST_FILTER':
      return { ...state, listFilter: action.filter };
    case 'SET_COMPANY_SEARCH':
      return { ...state, companySearch: action.value };
    // Picking a sort order ends the "just added first" pinning.
    case 'SET_COMPANY_SORT':
      return { ...state, companySortField: action.field, companySortDir: action.dir, recentCompanyIds: [] };
    // One company (id) or several at once (ids, the list's bulk Delete).
    case 'DELETE_COMPANY': {
      const ids = action.ids || [action.id];
      const db = clone(state.db);
      db.companies = db.companies.filter((c) => !ids.includes(c.id));
      db.quotes = (db.quotes || []).filter((q) => !ids.includes(q.company));
      db.limits = (db.limits || []).map((l) => ({
        ...l,
        companyIds: (l.companyIds || []).filter((id) => !ids.includes(id)),
        locationKeys: (l.locationKeys || []).filter((k) => !ids.some((id) => k.startsWith(`${id}::`))),
      }));
      // Its contracts go, and with them their own pricing and limits.
      (db.agreements || []).filter((a) => ids.includes(a.companyId)).forEach((ag) => dropOwnTerms(db, ag, []));
      db.agreements = (db.agreements || []).filter((a) => !ids.includes(a.companyId));
      const goList = ids.includes(state.selectedCompany);
      return {
        ...state,
        db,
        ...(goList ? { view: 'customers', selectedCompany: db.companies[0]?.id || null } : {}),
        toast: ids.length === 1 ? 'Company deleted' : `${ids.length} companies deleted`,
      };
    }
    // Base pricing pagination
    case 'BASE_SEARCH':
      return { ...state, basePricingSearch: action.value, basePage: 1 };
    case 'BASE_PAGE_SIZE':
      return { ...state, basePageSize: action.size, basePage: 1 };
    case 'BASE_PAGE':
      return { ...state, basePage: action.page };
    // ----- Pricing editor -----
    case 'OPEN_EDITOR': {
      // A contract's own pricing opened from a company or location page is edited in
      // its contract: the contract editor opens, with the pricing editor on top.
      if (action.policy && isContractTerm(action.policy) && !action.context?.contractTerm) {
        const ag = contractOf(state.db, action.policy.id);
        if (!ag) return state;
        const next = reducer(openContractEditor(state, ag), { type: 'OPEN_EDITOR', policy: action.policy, context: { mode: 'edit', contractTerm: true } });
        // From a location page, closing the pricing goes back there (see CLOSE_EDITOR).
        return state.view === 'location' ? { ...next, editorContext: { ...next.editorContext, fromLocation: true } } : next;
      }
      // `context.contractTerm`: one of the contract editor's own pricing (a new one is
      // Contract: its dates, status and who it serves don't apply — the contract decides).
      const forContract = !!action.context?.contractTerm;
      const builder = action.policy
        ? {
            // God-file appearanceEditor defaults for older policies that lack them.
            appearanceTitle: 'Wholesale pricing',
            appearanceLabel: 'Special price',
            ...clone(action.policy),
            ...(forContract ? {} : seedAssignment(action.policy, state.db)),
          }
        : action.kind === 'quantity'
        ? newQuantityBuilder()
        : newBaseBuilder();
      if (!action.policy && forContract) builder.forContracts = true;
      // Editing from a company page: "Who this pricing serves" starts from the
      // company's locations that get it now (null = all of them).
      let editorContext = action.context || null;
      if (forContract) editorContext = { mode: editorContext.mode || 'edit', contractTerm: true };
      else if (action.policy?.id && editorContext?.companyId && !editorContext.locationId) {
        const c = state.db.companies.find((x) => x.id === editorContext.companyId);
        const locs = c?.locations || [];
        const kind = action.policy.priceKind === 'quantity' ? 'quantity' : 'base';
        const held = locs.filter((l) => locationHolds(c, l, kind, action.policy.id));
        const all = held.length === locs.length;
        // Held at the company: locations added later get it (on all locations or some).
        // All locations means later ones too, so every location without later ones
        // shows as Specific locations, all ticked.
        const later = slotIds(c, kind).includes(action.policy.id);
        editorContext = { ...editorContext, locationIds: all && later ? null : held.map((l) => l.id), applyLater: later };
      }
      return {
        ...state,
        builder,
        // As it opened: what Discard goes back to, and what tells unsaved edits apart
        // (pricingEdited) — the save bar shows while there are some.
        builderStart: pricingEdits(builder, editorContext),
        pricingBuilderTab: 'settings', // always land on Settings when the editor opens
        ruleEdit: null,
        addRuleMenu: false,
        editorContext,
      };
    }
    // Discard (save bar): back to the pricing as it opened.
    case 'DISCARD_EDITOR': {
      const start = state.builderStart;
      if (!start || !state.builder) return state;
      return {
        ...state,
        builder: clone(start.builder),
        ruleEdit: null,
        addRuleMenu: false,
        editorContext: state.editorContext ? { ...state.editorContext, locationIds: clone(start.locationIds), applyLater: start.applyLater } : state.editorContext,
      };
    }
    case 'SET_BUILDER_TAB':
      return { ...state, pricingBuilderTab: action.tab };
    case 'CLOSE_EDITOR': {
      // A contract's pricing opened from a location page: the contract editor it opened in
      // closes too, back to that location.
      const back = state.editorContext?.fromLocation ? { ...(state.agreementEditor?.returnTo || {}), agreementEditor: null } : {};
      return { ...state, ...back, builder: null, ruleEdit: null, addRuleMenu: false, editorContext: null };
    }
    case 'BUILDER_PATCH':
      return { ...state, builder: { ...state.builder, ...action.patch } };
    // `missing`: opened by Save on a rule with nothing picked — its editor says so.
    case 'SET_RULE_EDIT':
      return { ...state, ruleEdit: action.index, addRuleMenu: false, ruleMissing: !!action.missing };
    case 'TOGGLE_ADD_RULE_MENU':
      return { ...state, addRuleMenu: action.open != null ? action.open : !state.addRuleMenu };
    case 'ADD_RULE': {
      const rules = [...(state.builder.conditionalRules || []), newRule(action.field)];
      return { ...state, builder: { ...state.builder, conditionalRules: rules }, ruleEdit: rules.length - 1, addRuleMenu: false, ruleMissing: false };
    }
    case 'UPDATE_RULE': {
      const rules = (state.builder.conditionalRules || []).map((r, i) =>
        i === action.index ? { ...r, ...action.patch } : r,
      );
      return { ...state, builder: { ...state.builder, conditionalRules: rules } };
    }
    case 'DELETE_RULE': {
      const rules = (state.builder.conditionalRules || []).filter((_, i) => i !== action.index);
      let ruleEdit = state.ruleEdit;
      if (ruleEdit === action.index) ruleEdit = null;
      else if (ruleEdit != null && ruleEdit > action.index) ruleEdit -= 1;
      return { ...state, builder: { ...state.builder, conditionalRules: rules }, ruleEdit };
    }
    case 'MOVE_RULE': {
      const rules = [...(state.builder.conditionalRules || [])];
      const { from, to } = action;
      if (from < 0 || from >= rules.length || to < 0 || to >= rules.length || from === to) return state;
      const edited = state.ruleEdit != null ? rules[state.ruleEdit] : null;
      const [it] = rules.splice(from, 1);
      rules.splice(to, 0, it);
      const ruleEdit = edited ? rules.indexOf(edited) : state.ruleEdit;
      return { ...state, builder: { ...state.builder, conditionalRules: rules }, ruleEdit: ruleEdit >= 0 ? ruleEdit : null };
    }
    case 'SAVE_EDITOR': {
      const b = state.builder;
      const draft = builderDraft(b);
      // The editor shows the error on the Name field.
      if (!draft.name || !draft.name.trim()) return state;
      const db = clone(state.db);
      const existing = db.policies.find((p) => p.id === b.id);
      const closed = { builder: null, ruleEdit: null, addRuleMenu: false, editorContext: null };
      // One of the contract editor's own pricing: staged there, saved with the contract.
      // A new one goes into its base or quantity pricing. Saved unchanged, nothing changes.
      if (state.editorContext?.contractTerm) {
        const ed = state.agreementEditor;
        if (!ed) return { ...state, ...closed };
        const all = withStagedTerms(state.db, ed.staged);
        const before = b.id ? all.policies.find((p) => p.id === b.id) : null;
        const start = before && builderDraft({ appearanceTitle: 'Wholesale pricing', appearanceLabel: 'Special price', ...clone(before) });
        // Opened from a location page (see OPEN_EDITOR) and Done with nothing changed: back to
        // that location, as Cancel does. A change stays in the contract editor, to be saved there.
        const back = state.editorContext.fromLocation ? { ...(ed.returnTo || {}), agreementEditor: null } : {};
        if (before && sameTerm(start, draft)) return { ...state, ...back, ...closed };
        const term = { ...asContractPricing({ ...newBaseBuilder(), ...(before || {}), ...draft }), id: before ? before.id : newContractPricingId(all) };
        const key = term.priceKind === 'quantity' ? 'quantity' : 'base';
        const staged = { ...ed.staged, policies: { ...ed.staged.policies, [term.id]: term } };
        const terms = before ? ed.draft.terms : { ...ed.draft.terms, [key]: [...ed.draft.terms[key], term.id] };
        return { ...state, agreementEditor: { ...ed, staged, draft: { ...ed.draft, terms } }, ...closed, toast: before ? 'Pricing updated' : 'Pricing added' };
      }
      // A contract's own pricing is edited only in its contract (see OPEN_EDITOR).
      if (isContractTerm(draft)) return { ...state, ...closed };
      if (!existing) {
        const id = `pN${db.policies.length + 1}`;
        db.policies.push({ ...newBaseBuilder(), ...draft, id });
        // Created from a Company page → land in that Company's slot (existing
        // behavior). From the Pricing library → apply the "Who this pricing serves"
        // choices the merchant made in the builder.
        if (state.editorContext?.companyId) {
          const c = db.companies.find((x) => x.id === state.editorContext.companyId);
          const kind = draft.priceKind === 'quantity' ? 'quantity' : 'base';
          const loc = state.editorContext.locationId ? c?.locations?.find((x) => x.id === state.editorContext.locationId) : null;
          // From a Location page → that location's own list.
          if (loc) {
            const list = locationSlotArray(c, loc, kind);
            if (!list.some((e) => e.id === id)) list.push({ id, priority: draft.priority || list.length + 1 });
          } else if (c) {
            // All locations always includes locations added later.
            const allLocs = state.editorContext.locationIds == null && (c.locations || []).length > 0;
            addPricingToLocations(c, kind, id, draft.priority, state.editorContext.locationIds, allLocs || state.editorContext.applyLater === true);
          }
        } else {
          applyAssignment(db, id, draft);
        }
        return { ...state, db, builder: null, ruleEdit: null, addRuleMenu: false, editorContext: null, toast: 'Pricing saved' };
      }
      // Editing an existing profile. If it is SHARED (assigned beyond the company
      // we are editing from) and we are editing from a company scope, fork an
      // account-specific copy so the edit does not silently change every assignee
      // — unless the merchant explicitly chose "apply to all" (action.applyToAll).
      const scopeCompany = state.editorContext?.companyId
        ? db.companies.find((x) => x.id === state.editorContext.companyId)
        : null;
      // Opened from a Location page: "here" is that location (its own list).
      const scopeLoc =
        scopeCompany && state.editorContext.locationId
          ? (scopeCompany.locations || []).find((x) => x.id === state.editorContext.locationId)
          : null;
      const kind = existing.priceKind === 'quantity' ? 'quantity' : 'base';
      const usage = policyUsageCount({ id: b.id }, db);
      // Holders "here": the location, or the company and its locations (from a
      // company page it can sit on some locations only).
      const holds = (h) => slotIds(h, kind).includes(b.id);
      const scopeLocs = scopeCompany && !scopeLoc ? scopeCompany.locations || [] : [];
      const hereCount = scopeLoc ? (holds(scopeLoc) ? 1 : 0) : scopeCompany ? (holds(scopeCompany) ? 1 : 0) + scopeLocs.filter(holds).length : 0;
      const sharedElsewhere = usage - hereCount > 0;
      // From a company or location page, "Who this pricing serves" picks which of the
      // company's locations get it (null = all).
      const pickLocations = scopeLocs.length > 0;
      const picked = state.editorContext?.locationIds ?? null;
      const wanted = (l) => !picked || picked.includes(l.id);
      // All locations always includes locations added later.
      const later = (pickLocations && picked === null) || state.editorContext?.applyLater === true;
      if (scopeCompany && sharedElsewhere && !action.applyToAll) {
        const fork = JSON.parse(JSON.stringify(existing));
        Object.assign(fork, draft, { id: demoPolicyId(db), type: 'Account-specific' });
        if (fork.name === existing.name) fork.name = `${(scopeLoc || scopeCompany).name} ${existing.name}`;
        db.policies.push(fork);
        if (scopeLoc) {
          // The copy takes the original's place in this location's own list.
          const list = locationSlotArray(scopeCompany, scopeLoc, kind);
          const idx = list.findIndex((e) => e.id === existing.id);
          if (idx >= 0) list[idx] = { id: fork.id, priority: list[idx].priority };
          else list.push({ id: fork.id, priority: draft.priority || list.length + 1 });
        } else if (pickLocations) {
          // The copy takes the original's place across this company, on the picked locations.
          [scopeCompany, ...scopeLocs].forEach((h) => removeCompanySlot(h, kind, existing.id));
          syncCompanyLocations(scopeCompany, kind, fork.id, wanted, draft.priority, later);
        } else {
          removeCompanySlot(scopeCompany, kind, existing.id);
          addCompanySlot(scopeCompany, kind, fork.id, draft.priority);
        }
        return { ...state, db, builder: null, ruleEdit: null, addRuleMenu: false, editorContext: null, toast: 'Pricing forked' };
      }
      Object.assign(existing, draft, { id: existing.id });
      // Library edit (not scoped to a Company) → sync the assignment choices.
      if (!state.editorContext?.companyId) applyAssignment(db, existing.id, draft);
      else if (pickLocations) syncCompanyLocations(scopeCompany, kind, existing.id, wanted, draft.priority, later);
      return { ...state, db, builder: null, ruleEdit: null, addRuleMenu: false, editorContext: null, toast: 'Pricing saved' };
    }
    // ----- Pricing library actions -----
    case 'DELETE_POLICY': {
      const db = clone(state.db);
      db.policies = db.policies.filter((p) => p.id !== action.id);
      db.companies.forEach((c) => {
        [c, ...(c.locations || [])].forEach((holder) => {
          if (!holder.pricing) return;
          removeCompanySlot(holder, 'base', action.id);
          removeCompanySlot(holder, 'quantity', action.id);
        });
      });
      // Running contracts can't lose it (see newlyBroken): it's deleted only outside them.
      return { ...state, db, toast: 'Pricing deleted' };
    }
    case 'TOGGLE_POLICY_STATUS': {
      const db = clone(state.db);
      const p = db.policies.find((x) => x.id === action.id);
      // A contract pricing has no status of its own.
      if (p && isContractTerm(p)) return state;
      if (p) p.status = p.status === 'Inactive' ? 'Active' : 'Inactive';
      return { ...state, db, toast: p && p.status === 'Inactive' ? 'Pricing turned off' : 'Pricing turned on' };
    }
    // Store-wide default pricing (All Companies / All customers) — consulted by
    // the resolution engine when no company/customer pricing matches
    // (resolvePricing / companyNeedsPrice).
    case 'SET_DEFAULT_POLICY': {
      const db = clone(state.db);
      db.defaults = { ...(db.defaults || {}), [action.key]: action.value || null };
      return { ...state, db, toast: 'Default pricing updated' };
    }
    // "Show the app with no data": clear app-owned records (companies, pricing,
    // customers, tags, defaults, quotes, registrations, the registration form) to reveal the fresh-install empty states;
    // toggling off restores the sample data (legacy setEmptyMode / demoBackup).
    case 'SET_EMPTY_MODE': {
      if (action.on && !state.emptyMode) {
        const emptyBackup = state.db;
        const db = clone(state.db);
        db.companies = [];
        db.policies = [];
        db.customers = [];
        db.tagPricing = [];
        db.quotes = [];
        db.limits = [];
        db.agreements = [];
        db.registrations = [];
        db.hasRegistrationForm = false;
        db.registrationFormPublished = false;
        db.registrationFormOff = false;
        db.defaults = { b2bPolicyId: null, wholesalePolicyId: null };
        return { ...state, db, emptyBackup, emptyMode: true, view: 'customers', selectedCompany: null, toast: 'Sample data hidden' };
      }
      if (!action.on && state.emptyMode) {
        return { ...state, db: state.emptyBackup || state.db, emptyBackup: null, emptyMode: false, view: 'customers', toast: 'Sample data restored' };
      }
      return state;
    }
    // ----- Base pricing card actions -----
    case 'REMOVE_COMPANY_BASE': {
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      if (c && Array.isArray(c.pricing.base)) {
        c.pricing.base = c.pricing.base.filter((e) => e.id !== action.policyId);
      }
      return { ...state, db, toast: 'Base pricing removed' };
    }
    // ----- Build from closed quotes -----
    case 'OPEN_BUILD_QUOTES':
      return { ...state, buildQuotes: action.payload };
    case 'CLOSE_BUILD_QUOTES':
      return { ...state, buildQuotes: null };
    case 'BUILD_QUOTES_PATCH':
      return { ...state, buildQuotes: { ...state.buildQuotes, ...action.patch } };
    // Dev: simulate a merchant without the RFQ app (closed quotes come from it).
    case 'SET_RFQ_INSTALLED':
      return { ...state, db: { ...state.db, rfqAppInstalled: action.installed } };
    case 'APPLY_BUILD_QUOTES': {
      const db = clone(state.db);
      const companyId = state.buildQuotes?.companyId;
      const co = db.companies.find((c) => c.id === companyId);
      const lines = (action.rows || [])
        .filter((r) => Number(r.proposed) > 0)
        .map((r) => ({ sku: r.sku, quoted: Number(r.proposed) }));
      const loc = action.locationId ? co?.locations?.find((l) => l.id === action.locationId) : null;
      const transfer = {
        targetId: action.dest,
        newName: action.dest === '__new__' ? `${(co && co.name) || 'Company'}${loc ? ` · ${loc.name}` : ''} quote prices` : '',
        newPriority: 1,
        locationId: loc ? loc.id : null,
        // Build from quotes adds into the chosen pricing where it's used (the modal
        // warns first); the RFQ handoff still forks a shared pricing.
        updateShared: !!action.updateShared,
      };
      // Same engine as the RFQ→B2B handoff: create a scoped base, or merge into
      // the chosen base — forking it first if it is shared with other companies.
      // With a location, it lands in that location's own base list.
      const msg = applyQuotePricingTransfer(db, companyId, lines, transfer) || 'Prices unchanged';
      return { ...state, db, buildQuotes: null, toast: msg };
    }
    // Order limits changed in another window (the full app, or the one docked in
    // the storefront).
    case 'SYNC_LIMITS':
      return { ...state, db: { ...state.db, limits: action.limits } };
    // An order request just sent from the storefront (in another tab).
    case 'SYNC_ORDER_REQUESTS': {
      const db = clone(state.db);
      injectOrderRequests(db, action.requests);
      return { ...state, db };
    }
    // Buyers' answers sent from the storefront's B2B Portal while this app is open.
    // The contract open in the editor, over now (its buyers approved cancelling or ending
    // it, or declined it): the editor closes — it can't be changed or activated again.
    case 'SYNC_BUYER_EVENTS': {
      const db = clone(state.db);
      if (!applyBuyerEvents(db, action.events)) return state;
      const open = state.agreementEditor?.draft?.id && (db.agreements || []).find((a) => a.id === state.agreementEditor.draft.id);
      const over = !!open && PAST_STATUSES.includes(open.status);
      return { ...state, db, ...(over ? { ...(state.agreementEditor.returnTo || {}), agreementEditor: null } : {}) };
    }
    // ----- Orders held by an order maximum sent for review (order limits) -----
    // Approving sends the buyer an invoice for the held draft order: it stays a
    // draft order ('Invoice sent') until they check out from it (INVOICE_CHECKOUTS).
    // Declining cancels it (the buyer is told, and can change the order and submit it
    // again) — with the merchant's message to the buyer, if they wrote one (`declineMessage`).
    case 'APPROVE_ORDER':
    case 'DECLINE_ORDER': {
      const approve = action.type === 'APPROVE_ORDER';
      const db = clone(state.db);
      const c = db.companies.find((x) => x.id === action.companyId);
      const o = c?.orders?.find((x) => x.id === action.orderId);
      if (!o) return state;
      const message = !approve && action.message ? action.message : null;
      Object.assign(o, approve ? { status: 'Invoice sent', shopifyStatus: 'Draft order' } : { status: 'Declined', shopifyStatus: 'Cancelled', declineMessage: message });
      c.activity = [{ when: 'Today', what: `Order ${o.id} ${approve ? 'approved after review, invoice sent to the buyer' : `declined after review${message ? ', with a message to the buyer' : ''}`}` }, ...(c.activity || [])];
      return { ...state, db, toast: approve ? `Order ${o.id} approved · invoice sent` : `Order ${o.id} declined` };
    }
    // The buyer checked out from the invoice (on the storefront): the draft order
    // becomes a real order.
    case 'INVOICE_CHECKOUTS': {
      const db = clone(state.db);
      let placed = 0;
      db.companies.forEach((c) => (c.orders || []).forEach((o) => {
        if (o.status !== 'Invoice sent' || !action.ids.includes(o.id)) return;
        Object.assign(o, { status: 'Unfulfilled', shopifyStatus: 'Unfulfilled' });
        c.activity = [{ when: 'Today', what: `Order ${o.id} placed by the buyer from the invoice` }, ...(c.activity || [])];
        placed++;
      }));
      return placed ? { ...state, db } : state;
    }
    // ----- Agreements (see agreements.js) -----
    // The editor is a page in the Agreements view; opened from a company's
    // Agreement tab (or a location page) it goes back there on save or cancel. A new
    // one from a location page starts with only that location (`locationIds`). A new
    // one from Contracts has no company yet: the company is picked in the editor
    // (`pickCompany`).
    case 'OPEN_AGREEMENT_EDITOR': {
      // Duplicate: a new contract with another one's terms and locations.
      const source = action.duplicateOf && (state.db.agreements || []).find((a) => a.id === action.duplicateOf);
      if (source) {
        if (!state.db.companies.some((c) => c.id === source.companyId)) return state;
        const { draft, staged } = duplicateAgreement(state.db, source);
        return { ...state, view: 'agreements', agreementEditor: withEditorStart({ draft, staged, returnTo: action.returnTo || null }) };
      }
      const found = action.agreementId && (state.db.agreements || []).find((a) => a.id === action.agreementId);
      // One that's over (Cancelled, Ended, Expired, Declined) isn't opened in the editor:
      // it's read-only.
      if (found) return PAST_STATUSES.includes(found.status) ? state : openContractEditor(state, found, action.returnTo || null);
      if (!action.companyId) {
        return { ...state, view: 'agreements', agreementEditor: withEditorStart({ draft: newAgreement(state.db, null), staged: noStagedTerms(), returnTo: action.returnTo || null, pickCompany: true }) };
      }
      const company = state.db.companies.find((c) => c.id === action.companyId);
      if (!company) return state;
      const fresh = newAgreement(state.db, company);
      // Picking every location counts as all (see LocationScopePicker). Its start date
      // follows the Active contracts at those locations. "Automatically apply this
      // contract to locations added later" stays on, as for any new contract.
      if (action.locationIds && action.locationIds.length < (company.locations || []).length) {
        fresh.locationIds = action.locationIds;
        fresh.startDate = defaultStartDate(state.db, company.id, fresh.locationIds);
      }
      return { ...state, view: 'agreements', agreementEditor: withEditorStart({ draft: fresh, staged: noStagedTerms(), returnTo: action.returnTo || null }) };
    }
    // A version picked in the contract editor's Version history: the editor goes on from
    // it (draftFromEntry) — what was edited and not saved goes (the editor asks first).
    // Picking it is only viewing it: the editor starts from it (withEditorStart), so no
    // save bar — Send to buyer (or Save as version) goes on from it as it is, when it
    // differs from the version in force; edited, the save bar shows, and Discard comes
    // back to it.
    case 'LOAD_AGREEMENT_VERSION': {
      const ed = state.agreementEditor;
      const ag = ed && (state.db.agreements || []).find((a) => a.id === ed.draft.id);
      const h = ag && (ag.history || []).find((x) => x.snapshot && entryKey(x) === action.key);
      if (!h) return state;
      const loaded = draftFromEntry(ag, h);
      delete loaded.draft.unsent;
      return { ...state, agreementEditor: withEditorStart({ ...ed, ...loaded }) };
    }
    // Discard (save bar): back to the contract as it opened or was last saved.
    case 'AGREEMENT_EDITOR_DISCARD': {
      const ed = state.agreementEditor;
      if (!ed?.base) return state;
      return { ...state, agreementEditor: { ...ed, draft: clone(ed.base.draft), staged: clone(ed.base.staged), loaded: ed.base.loaded } };
    }
    // Save (save bar): what's edited is kept as the contract's saved changes (`unsent`,
    // see agreements.js editorStartOf) — nothing applies and its buyers don't see it. A
    // new one is kept as a Draft. The editor stays, now as saved: Activate, Save as
    // version or Send to buyer go on from it.
    case 'SAVE_AGREEMENT_DRAFT': {
      const ed = state.agreementEditor;
      if (!ed) return state;
      const db = clone(state.db);
      const draft = clone(ed.draft);
      delete draft.unsent;
      const staged = clone(ed.staged || noStagedTerms());
      const at = new Date().toISOString();
      const unsent = { fields: editedFields(draft), staged, at };
      let ag = draft.id ? (db.agreements || []).find((a) => a.id === draft.id) : null;
      if (!ag) {
        draft.id = `ag${Date.now()}`;
        while ((db.agreements || []).some((a) => a.id === draft.id)) draft.id += 'x';
        ag = { ...draft, status: 'Draft', updatedAt: at, unsent };
        db.agreements = [...(db.agreements || []), ag];
        // Its number is given out for good, even if it's deleted later.
        recordContractNumber(db, ag);
      } else if (ag.status === 'Draft') {
        // The list reads a Draft as it was last saved.
        Object.assign(ag, clone(unsent.fields), { updatedAt: at, unsent });
      } else if (editedOf({ draft, staged }) === editedOf(editorBaseOf(ag))) {
        // Back as it is: nothing unsent.
        delete ag.unsent;
      } else ag.unsent = unsent;
      const now = { ...ed, draft: { ...ed.draft, id: ag.id }, staged: ed.staged || noStagedTerms() };
      return { ...state, db, agreementEditor: withEditorStart(now), toast: `${ag.number} saved` };
    }
    case 'AGREEMENT_EDITOR_PATCH':
      return { ...state, agreementEditor: { ...state.agreementEditor, draft: { ...state.agreementEditor.draft, ...action.patch } } };
    // "Copy existing": the picked pricing or limits (`ids`, in the terms' `key`) go into
    // the contract as its own copies, staged until it's saved.
    case 'COPY_INTO_AGREEMENT': {
      const ed = state.agreementEditor;
      if (!ed || !action.ids.length) return state;
      const draft = clone(ed.draft);
      const staged = clone(ed.staged || noStagedTerms());
      copyTerms(state.db, draft, staged, action.key, action.ids);
      const n = action.ids.length;
      const noun = action.key === 'limits' ? `limit${n === 1 ? '' : 's'}` : 'pricing';
      return { ...state, agreementEditor: { ...ed, draft, staged }, toast: `${n} ${noun} copied` };
    }
    case 'CLOSE_AGREEMENT_EDITOR':
      return { ...state, ...(state.agreementEditor?.returnTo || {}), agreementEditor: null };
    // Save the editor's draft (or `action.draft`). A new one goes in force — Active, or
    // Scheduled until its start date; saving a live one applies its terms now: the
    // previous version's terms come off, the new ones go on, as a new version. One
    // starting now takes its locations over from the Active ones there.
    case 'SAVE_AGREEMENT': {
      const db = clone(state.db);
      const draft = clone(action.draft || state.agreementEditor.draft);
      // The pricing and limits edited in the editor go in with it.
      const staged = action.draft ? null : state.agreementEditor?.staged;
      draft.name = (draft.name || '').trim();
      draft.updatedAt = new Date().toISOString();
      // What was saved and not activated goes with it (it's activated now).
      delete draft.unsent;
      let prev = draft.id ? (db.agreements || []).find((a) => a.id === draft.id) : null;
      // A Draft (saved, never activated or sent) goes in as a new one, in its place.
      if (prev?.status === 'Draft') {
        db.agreements = db.agreements.filter((a) => a.id !== prev.id);
        prev = null;
      }
      // One that's over (cancelled, ended…) isn't activated again.
      if (PAST_STATUSES.includes(prev?.status)) return state;
      // One its buyers must approve goes to them instead (SEND_PROPOSAL).
      if (isLive(prev) && prev.approval) return state;
      // Not over a contract its buyers approved (approvedTakeovers) unless saved with Buyer
      // must approve: they'd have to approve that.
      if (!draft.approval && approvedTakeovers(withStagedTerms(state.db, staged), draft, prev, prev?.status === 'Active').length) return state;
      const wasLive = isLive(prev);
      // A proposal the buyer approved is activated as the version they saw: no new
      // version unless its terms changed.
      const activating = prev?.status === 'Proposed';
      // Saved with Buyer must approve, it stays on.
      if (prev?.approval) draft.approval = true;
      if (!draft.id) {
        draft.id = `ag${Date.now()}`;
        // Unique even when saved within the same millisecond as another.
        while ((db.agreements || []).some((a) => a.id === draft.id)) draft.id += 'x';
      }
      db.agreements = prev ? db.agreements.map((a) => (a.id === draft.id ? draft : a)) : [...(db.agreements || []), draft];
      // Its number is given out for good, even if it's deleted later.
      if (!prev) recordContractNumber(db, draft);
      // A proposal activated: locations added while it waited for its buyers are worked
      // out again now (as when they approve it).
      if (activating) settleAddedWhileWaiting(db, draft, prev.addedWhileWaiting);
      saveStagedTerms(db, draft, staged);
      // Live terms come off first; they go back on if it's (still) in its dates.
      if (prev?.status === 'Active') unapplyAgreement(db, prev);
      // Over Active or Scheduled contracts at its locations (the Overlaps box): those
      // locations are its from its start date, or today once it has started.
      handOver(db, draft, prev?.status === 'Active');
      const status = liveStatus(draft);
      if (status === 'Scheduled') draft.status = 'Scheduled';
      else if (prev?.status === 'Active') applyAgreement(db, draft);
      else takeEffect(db, draft);
      const note = wasLive ? agreementChanges(prev, draft, db, state.db) : status === 'Scheduled' ? `Activated, starts ${fmtDay(draft.startDate)}` : 'Activated';
      // A proposal activated keeps its version (it wasn't activated before); new terms
      // with it go in its Activities log (logProposalUpdate).
      if (activating) {
        const changes = agreementChanges(prev, draft, db, state.db);
        if (changes) logProposalUpdate(db, draft, changes);
        draft.history = [{ version: draft.version, date: TODAY, note }, ...(draft.history || [])];
      } else addVersion(db, draft, note);
      // Its own pricing and limits taken out in the editor go.
      dropOwnTerms(db, draft);
      // Saved as a version (Save and apply): the editor stays. Activated, it closes.
      const stays = wasLive && !action.draft;
      const returnTo = action.draft || stays ? {} : state.agreementEditor?.returnTo || {};
      const toast = wasLive ? `Version ${draft.version} saved` : draft.status === 'Scheduled' ? `${draft.number} scheduled` : `${draft.number} activated`;
      return { ...state, db, ...returnTo, agreementEditor: action.draft ? state.agreementEditor : stays ? editorAfterSave(state, draft) : null, toast };
    }
    // Send to buyer (Buyer must approve this contract ticked in its editor): the contract
    // goes to its buyers to approve as a new version, Proposed — nothing of it applies.
    // A new one gets its number; a Proposed one goes again (their answer to the last
    // version no longer counts); a Scheduled one they didn't have to approve goes back to
    // them and won't start until they approve it and it's activated.
    case 'SEND_PROPOSAL': {
      const db = clone(state.db);
      const draft = clone(state.agreementEditor.draft);
      const staged = state.agreementEditor?.staged;
      draft.name = (draft.name || '').trim();
      draft.updatedAt = new Date().toISOString();
      // What was saved and not sent goes with it (it's sent now). Sent again, it covers
      // the locations it's sent with now, ones added while the last send waited included.
      delete draft.unsent;
      delete draft.addedWhileWaiting;
      let prev = draft.id ? (db.agreements || []).find((a) => a.id === draft.id) : null;
      // A proposal the merchant withdrew (a Draft now: withdrawProposal) goes again as that
      // proposal — its version, a new send of it, in its place.
      const withdrawn = prev?.status === 'Draft' && prev.withdrawnProposal ? prev : null;
      // A Draft (saved, never activated or sent) goes as a new one, in its place.
      if (prev?.status === 'Draft') {
        if (!withdrawn) db.agreements = db.agreements.filter((a) => a.id !== prev.id);
        prev = null;
      }
      // One that's over (cancelled, ended…) isn't sent again.
      if (PAST_STATUSES.includes(prev?.status)) return state;
      // A send its buyers declined isn't sent again as it was (declinedSendOf).
      if ((prev || withdrawn) && declinedSendOf(prev || withdrawn, draft, withStagedTerms(state.db, staged), state.db)) return state;
      // Over a contract its buyers approved (approvedTakeovers), it goes to them as any
      // other: approving it, they approve the takeover too (activateApproved hands over).
      // Sent in answer to their requests for changes (changesToAnswer): the merchant's
      // message, when they add one, goes with each — the seller's reply the buyers read in
      // their B2B Portal (Activities log).
      const message = String(action.message || '').trim();
      const time = `${TODAY}T${new Date().toISOString().slice(11)}`;
      const replies = prev && message ? changesToAnswer(prev).map((x) => ({ responseKey: responseKey(x), version: x.version, at: TODAY, time, message })) : [];
      // No request of theirs to answer: the message goes with what's sent (`sentMessages`),
      // their Seller's message on its card.
      const sent = (version) => (message && !replies.length ? [{ version, at: TODAY, time, message }] : []);
      // A Scheduled or Active one saved with Buyer must approve: the change waits for its
      // buyers as its next version; the version they approved stays (scheduled, or in
      // force) until they approve the new one.
      if (isLive(prev) && prev.approval) {
        // One thing at a time: not while your request to end it, or theirs to cancel it, waits
        // — nor while the version sent waits for their answer (sent again only in answer
        // to their request for changes).
        if (endRequestOf(prev) || cancelRequestOf(prev) || (prev.pending && proposalState(pendingVersionOf(prev)) === 'waiting')) return state;
        if (replies.length) prev.replies = [...(prev.replies || []), ...replies];
        sendPendingVersion(prev, draft, staged, withStagedTerms(state.db, staged), state.db);
        // What was saved and not sent is sent now.
        if (prev.pending) delete prev.unsent;
        if (prev.pending) prev.sentMessages = [...(prev.sentMessages || []), ...sent(pendingVersionOf(prev).version)];
        return { ...state, db, agreementEditor: editorAfterSave(state, prev), toast: `Version ${pendingVersionOf(prev).version} sent to buyer` };
      }
      if (prev && prev.status !== 'Proposed' && prev.status !== 'Scheduled') return state;
      // A proposal waiting for their answer isn't sent again until they answer (one thing at
      // a time): their request for changes opens it again.
      if (prev?.status === 'Proposed' && proposalState(prev) === 'waiting') return state;
      draft.approval = true;
      if (replies.length) draft.replies = [...(prev.replies || []), ...replies];
      const was = prev || withdrawn;
      draft.sentMessages = [...(was?.sentMessages || []), ...sent(prev?.status === 'Proposed' || withdrawn ? was.version || 1 : (prev?.version || 0) + 1)];
      if (!draft.id) {
        draft.id = `ag${Date.now()}`;
        while ((db.agreements || []).some((a) => a.id === draft.id)) draft.id += 'x';
      }
      db.agreements = was ? db.agreements.map((a) => (a.id === draft.id ? draft : a)) : [...(db.agreements || []), draft];
      if (!prev) recordContractNumber(db, draft);
      saveStagedTerms(db, draft, staged);
      // Not going live: what it would take over is worked out again when it's activated.
      delete draft.takesOver;
      draft.status = 'Proposed';
      delete draft.withdrawnProposal;
      // A withdrawn one: against what was sent (its Draft keeps the merchant's edits since).
      const sentBefore = withdrawn ? { ...withdrawn, ...clone(withdrawn.withdrawnProposal.sent.fields) } : was;
      const changes = was ? agreementChanges(sentBefore, draft, db, state.db) : '';
      // Not activated yet (Proposed): sent again it keeps its version — the change goes in
      // its Activities log (logProposalUpdate). A new one, or a Scheduled one going back
      // to its buyers, is a new version.
      if (prev?.status === 'Proposed' || withdrawn) logProposalUpdate(db, draft, changes, true);
      else addVersion(db, draft, prev ? `Sent to buyer again${changes ? ` · ${changes}` : ''}` : 'Sent to buyer');
      dropOwnTerms(db, draft);
      return { ...state, db, agreementEditor: editorAfterSave(state, draft), toast: `${draft.number} sent to buyer` };
    }
    // Decline request: the merchant turns down the buyer's latest request for changes
    // to a Proposed contract, with a reply they see in their B2B Portal. The contract
    // stays as it is (same version) and waits for the buyer to answer again. A Scheduled
    // or Active one's request (liveChangeRequestOf): the version they approved stays.
    case 'DECLINE_CHANGES': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      // Or their request for changes to an Active one's version waiting for them.
      const asked = pendingVersionOf(ag) || ag;
      const r = latestRequestOf(asked);
      const message = String(action.message || '').trim();
      const open = asked?.status === 'Proposed' ? r?.kind === 'changes' && !declineOf(asked) : !!liveChangeRequestOf(asked);
      if (!open || !message) return state;
      // Every request for changes still waiting (they can send several), with the same
      // reply. `time`: when (the B2B Portal lists the contract changed last first).
      const time = `${TODAY}T${new Date().toISOString().slice(11)}`;
      ag.declines = [...(ag.declines || []), ...openChangeRequests(asked).map((x) => ({ responseKey: responseKey(x), version: asked.version, at: TODAY, time, message }))];
      // The editor open on it keeps its declines, so saving from it doesn't drop them.
      const editor = state.agreementEditor?.draft.id === ag.id ? { ...state.agreementEditor, draft: { ...state.agreementEditor.draft, declines: ag.declines } } : state.agreementEditor;
      return { ...state, db, agreementEditor: editor, toast: 'Request declined' };
    }
    // Ending takes the agreement's terms off the company; it stays as history. A
    // scheduled one hasn't been applied yet: it's cancelled before it starts — not one
    // its buyers approved (canEndAgreement).
    case 'END_AGREEMENT': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      // One saved with Buyer must approve isn't ended by hand: its buyers approve ending it
      // (REQUEST_END).
      // A Scheduled one they approved is asked to be cancelled the same way.
      if (!canEndAgreement(ag) || ag.approval) return state;
      // One that hasn't started is cancelled (Cancel contract): it never starts.
      const scheduled = ag.status === 'Scheduled';
      closeAgreement(db, ag, scheduled ? 'Cancelled' : 'Ended', scheduled ? 'Cancelled before it started' : 'Ended');
      return { ...state, db, toast: `${ag.number} ${scheduled ? 'cancelled' : 'ended'}` };
    }
    // End contract on an Active one saved with Buyer must approve: the merchant asks its
    // buyers to end it, with why (they see it in their B2B Portal). It stays in force until
    // they answer: approved, it ends right away; declined, it stays (agreements.js
    // endRequestOf).
    case 'REQUEST_END': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      const message = String(action.message || '').trim();
      // One thing at a time: not while a request of theirs or a new version waits. A
      // Scheduled one they approved is asked to be cancelled the same way (`cancel`).
      if (!isLive(ag) || !ag.approval || sellerBusyOf(ag) || !message) return state;
      const cancel = ag.status === 'Scheduled';
      // `time` on the app's day, as the buyers' answers are stamped (their Activities log).
      ag.endRequests = [...(ag.endRequests || []), { version: ag.version, revision: ag.revision || 0, at: TODAY, time: `${TODAY}T${new Date().toISOString().slice(11)}`, message, ...(cancel ? { cancel: true } : {}) }];
      return { ...state, db, toast: cancel ? 'Cancel request sent to buyer' : 'End request sent to buyer' };
    }
    // Withdraw end request: the merchant takes back their request to end it while its
    // buyers haven't answered (agreements.js endRequestOf) — it stays in force, and their
    // B2B Portal no longer asks them.
    case 'WITHDRAW_END_REQUEST': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      const req = endRequestOf(ag);
      if (!req) return state;
      req.withdrawnAt = `${TODAY}T${new Date().toISOString().slice(11)}`;
      return { ...state, db, toast: req.cancel ? 'Cancel request withdrawn' : 'End request withdrawn' };
    }
    // Withdraw version N: the merchant takes back the new version waiting for its buyers
    // while they haven't answered it (agreements.js withdrawVersion) — the version they
    // approved stays, their B2B Portal no longer asks them, and the editor opens on it as
    // sent, to go on from.
    // Withdraw proposal: back to Draft before its buyers answer it (withdrawProposal).
    case 'WITHDRAW_PROPOSAL': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      if (!withdrawProposal(db, ag, `${TODAY}T${new Date().toISOString().slice(11)}`)) return state;
      const editing = state.agreementEditor?.draft?.id === ag.id;
      return { ...state, db, ...(editing ? { agreementEditor: editorAfterSave(state, ag) } : {}), toast: `${ag.number} withdrawn` };
    }
    case 'WITHDRAW_VERSION': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      const v = pendingVersionOf(ag);
      if (!v || proposalState(v) !== 'waiting') return state;
      withdrawVersion(ag, `${TODAY}T${new Date().toISOString().slice(11)}`);
      const editing = state.agreementEditor?.draft?.id === ag.id;
      return { ...state, db, ...(editing ? { agreementEditor: editorAfterSave(state, ag) } : {}), toast: `Version ${v.version} withdrawn` };
    }
    // Extend: a new end date, same terms, as the next version. One saved with Buyer must
    // approve goes to its buyers first, as its next version: the version they approved
    // stays until they approve it — not approved by its end date, it expires then
    // (syncContractDates).
    case 'RENEW_AGREEMENT': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      if (!isLive(ag) || !action.endDate) return state;
      if (ag.approval) {
        // Not while their request, a version sent to them or your request to end it waits
        // (one thing at a time).
        if (sellerBusyOf(ag)) return state;
        // Nor as an extension its buyers declined, unchanged (declinedSendOf).
        if (declinedSendOf(ag, { ...pendingDraft(ag), endDate: action.endDate }, db)) return state;
        const staged = ag.pending ? ag.pending.staged : null;
        sendPendingVersion(ag, { ...pendingDraft(ag), endDate: action.endDate }, staged, withStagedTerms(db, staged), db, { extension: true });
        // Sent with a message (optional): their Seller's message on its card.
        const message = String(action.message || '').trim();
        if (message && ag.pending) ag.sentMessages = [...(ag.sentMessages || []), { version: pendingVersionOf(ag).version, at: TODAY, time: `${TODAY}T${new Date().toISOString().slice(11)}`, message }];
        return { ...state, db, toast: `Version ${pendingVersionOf(ag).version} sent to buyer` };
      }
      ag.endDate = action.endDate;
      addVersion(db, ag, `Extended until ${fmtDay(action.endDate)}`);
      return { ...state, db, toast: `${ag.number} extended` };
    }
    // Decline request (to cancel it): the merchant turns down its buyers' request to cancel a contract
    // that hasn't started (Proposed or Scheduled), with a note they see in their B2B
    // Portal. It goes back to the status it had before the request (Awaiting buyer or
    // Scheduled), at the same version.
    case 'REJECT_CANCELLATION': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      const r = cancelRequestOf(ag);
      const message = String(action.message || '').trim();
      if (!r || !message) return state;
      // `time`: when (the B2B Portal lists the contract changed last first).
      ag.declines = [...(ag.declines || []), { responseKey: responseKey(r), version: ag.version, at: TODAY, time: `${TODAY}T${new Date().toISOString().slice(11)}`, message }];
      // The editor open on it keeps its declines, so saving from it doesn't drop them.
      const editor = state.agreementEditor?.draft.id === ag.id ? { ...state.agreementEditor, draft: { ...state.agreementEditor.draft, declines: ag.declines } } : state.agreementEditor;
      return { ...state, db, agreementEditor: editor, toast: 'Request declined' };
    }
    // Cancel contract: its buyers asked to cancel a contract that hasn't started — it's
    // Cancelled right away (kept as history; none of its terms apply), and it leaves
    // their B2B Portal. Only while their request is open (canCancelAgreement). An Active
    // one (End contract, at their request) is Ended right away.
    case 'CANCEL_AGREEMENT': {
      const db = clone(state.db);
      const ag = (db.agreements || []).find((a) => a.id === action.id);
      if (!canCancelAgreement(ag)) return state;
      // An Active one has started: it ends, at their request (End contract), right away.
      const started = ag.status === 'Active';
      closeAgreement(db, ag, started ? 'Ended' : 'Cancelled', started ? 'Ended at the buyer’s request' : 'Cancelled at the buyer’s request');
      return {
        ...state,
        db,
        // Cancelled from its editor: the editor closes, back where it was opened from.
        ...(state.agreementEditor?.draft.id === action.id ? { ...(state.agreementEditor.returnTo || {}), agreementEditor: null } : {}),
        toast: `${ag.number} ${started ? 'ended' : 'cancelled'}`,
      };
    }
    // Its own pricing and limits go with it. Only a Draft, or one cancelled before it
    // started (canDeleteAgreement).
    case 'DELETE_AGREEMENT': {
      const ag = (state.db.agreements || []).find((a) => a.id === action.id);
      if (!canDeleteAgreement(ag)) return state;
      const db = { ...state.db, agreements: state.db.agreements.filter((a) => a.id !== ag.id) };
      dropOwnTerms(db, ag, []);
      return {
        ...state,
        db,
        // Deleted from its editor: the editor closes, back where it was opened from.
        ...(state.agreementEditor?.draft.id === action.id ? { ...(state.agreementEditor.returnTo || {}), agreementEditor: null } : {}),
        toast: 'Contract deleted',
      };
    }
    // ----- Order limits -----
    // The editor is a page in the Order limits view. Opened from somewhere else (a
    // location's Order limits card), it goes back there on save or cancel.
    // `contractTerm`: one of the contract editor's own limits (staged there, see SAVE_LIMIT).
    case 'OPEN_LIMIT_EDITOR': {
      // A contract's own limit opened from a location page is edited in its contract:
      // the contract editor opens, with the limit editor on top.
      if (action.limit && isContractTerm(action.limit) && !action.contractTerm) {
        const ag = contractOf(state.db, action.limit.id);
        if (!ag) return state;
        return reducer(openContractEditor(state, ag), { type: 'OPEN_LIMIT_EDITOR', limit: action.limit, returnTo: { view: 'agreements' }, contractTerm: true });
      }
      const draft = action.limit ? toDraft(action.limit) : { ...newLimit(action.kind), ...(action.preset || {}) };
      // `start`: as it opened — what Discard goes back to (the save bar shows while it differs).
      return { ...state, view: 'limits', limitChooser: null, limitEditor: { draft, start: clone(draft), returnTo: action.returnTo || null, contractTerm: !!action.contractTerm } };
    }
    case 'DISCARD_LIMIT_EDITOR':
      return state.limitEditor?.start ? { ...state, limitEditor: { ...state.limitEditor, draft: clone(state.limitEditor.start) } } : state;
    case 'LIMIT_EDITOR_PATCH':
      return { ...state, limitEditor: { ...state.limitEditor, draft: { ...state.limitEditor.draft, ...action.patch } } };
    case 'CLOSE_LIMIT_EDITOR':
      return { ...state, ...(state.limitEditor?.returnTo || {}), limitEditor: null };
    case 'SAVE_LIMIT': {
      const limit = normalizeLimit(state.limitEditor.draft);
      const isNew = !limit.id;
      // One of the contract editor's own limits: staged there, saved with the contract.
      // A new one goes into its order limits. Saved unchanged, nothing changes.
      if (state.limitEditor.contractTerm) {
        const ed = state.agreementEditor;
        const back = { ...(state.limitEditor.returnTo || {}), limitEditor: null };
        if (!ed) return { ...state, ...back };
        const all = withStagedTerms(state.db, ed.staged);
        const before = isNew ? null : all.limits.find((l) => l.id === limit.id);
        if (before && sameTerm(normalizeLimit(before), limit)) return { ...state, ...back };
        const term = normalizeLimit({ ...asContractLimit(limit), id: before ? before.id : newLimitId(all), createdAt: before?.createdAt || TODAY });
        const staged = { ...ed.staged, limits: { ...ed.staged.limits, [term.id]: term } };
        const terms = before ? ed.draft.terms : { ...ed.draft.terms, limits: [...ed.draft.terms.limits, term.id] };
        return { ...state, ...back, agreementEditor: { ...ed, staged, draft: { ...ed.draft, terms } }, toast: before ? 'Limit updated' : 'Limit added' };
      }
      if (isNew) Object.assign(limit, { id: `ol${Date.now()}`, createdAt: TODAY });
      // Latest updates on the Order limits list: saved or turned on/off.
      limit.updatedAt = TODAY;
      const limits = state.db.limits || [];
      const before = limits.find((l) => l.id === limit.id);
      // Saved from off to on, it's the newest limit, as when turned on in the list.
      const next = isNew
        ? [...limits, limit]
        : before && before.status !== 'Active' && limit.status === 'Active'
          ? turnLimitOn(limits, limit)
          : limits.map((l) => (l.id === limit.id ? limit : l));
      return { ...state, db: { ...state.db, limits: next }, ...(state.limitEditor.returnTo || {}), limitEditor: null, toast: isNew ? 'Order limit created' : 'Order limit saved' };
    }
    case 'DELETE_LIMIT': {
      // Running contracts can't lose it (see newlyBroken): it's deleted only outside them.
      const db = { ...state.db, limits: (state.db.limits || []).filter((l) => l.id !== action.id) };
      const editing = state.limitEditor?.draft.id === action.id;
      return { ...state, db, ...(editing ? { ...(state.limitEditor.returnTo || {}), limitEditor: null } : {}), toast: 'Order limit deleted' };
    }
    case 'TOGGLE_LIMIT_STATUS': {
      const all = state.db.limits || [];
      const limit = all.find((l) => l.id === action.id);
      // A contract limit has no status of its own.
      if (limit && isContractTerm(limit)) return state;
      const on = !!limit && limit.status !== 'Active';
      // Turned back on, it's the newest limit (turnLimitOn).
      const limits = on ? turnLimitOn(all, { ...limit, updatedAt: TODAY }) : all.map((l) => (l.id === action.id ? { ...l, status: 'Inactive', updatedAt: TODAY } : l));
      return { ...state, db: { ...state.db, limits }, toast: on ? 'Limit turned on' : 'Limit turned off' };
    }
    // ----- The agent (agent/): what it prepared goes through the screens' own actions -----
    // `steps`: those actions, run in order. Applied: only the data changes (the screen
    // stays), and the change can be undone until anything else changes the data.
    // `open`: opened in the app's own editor instead — the screens as the steps leave them.
    case 'AGENT_RUN': {
      const s = runAgentSteps(state, action.steps);
      // Opened in an editor: its steps' own toasts ("1 limit copied") would tell only part of it.
      if (action.open) return { ...s, toast: action.toast || s.toast };
      if (s.db === state.db) return { ...state, toast: s.toast || state.toast };
      return { ...state, db: s.db, toast: action.toast || s.toast, agentLast: { id: action.id, before: state.db, after: s.db } };
    }
    case 'AGENT_UNDO': {
      const last = state.agentLast;
      if (!last || last.id !== action.id) return state;
      if (state.db !== last.after) return { ...state, toast: 'Can’t undo: something else changed since' };
      return { ...state, db: last.before, agentLast: null, toast: 'Change undone' };
    }
    // A change of the agent's rejected in its review: the data without it (useAgent.js).
    case 'AGENT_REVIEW':
      return { ...state, db: action.db, agentLast: null, toast: action.toast || 'Change rejected' };
    case 'TOAST':
      return { ...state, toast: action.message };
    case 'CLEAR_TOAST':
      return { ...state, toast: null };
    default:
      return state;
  }
}

// The state after the agent's steps (the screens' own actions), as the store would
// make it — for its previews, and for AGENT_RUN. Pure: `state` isn't changed.
export function runAgentSteps(state, steps) {
  return (steps || []).reduce((s, a) => guardedReducer(s, a), state);
}

// A live contract's pricing and limits change only through it: any other action
// that would take one off where it applies, turn it off or delete it is turned
// down (the screens lock those actions first; this catches every other way).
const CONTRACT_ACTIONS = new Set(['SAVE_AGREEMENT', 'SEND_PROPOSAL', 'DECLINE_CHANGES', 'REJECT_CANCELLATION', 'CANCEL_AGREEMENT', 'SYNC_BUYER_EVENTS', 'END_AGREEMENT', 'REQUEST_END', 'WITHDRAW_END_REQUEST', 'WITHDRAW_VERSION', 'RENEW_AGREEMENT', 'DELETE_AGREEMENT', 'DELETE_COMPANY', 'DELETE_LOCATIONS', 'SET_EMPTY_MODE', 'SYNC_LIMITS']);
function checkedReducer(state, action) {
  const next = reducer(state, action);
  if (next.db === state.db || CONTRACT_ACTIONS.has(action.type) || !versionFlags().agreements) return next;
  const broken = newlyBroken(state.db, next.db);
  return broken.length ? { ...state, toast: `Part of ${broken[0].number} · edit the contract to change it` } : next;
}
// Where Active contracts give order limits follows every change (stampContractLimits).
function guardedReducer(state, action) {
  const next = checkedReducer(state, action);
  return next.db === state.db ? next : { ...next, db: stampContractLimits(next.db) };
}

const StoreContext = createContext(null);
// How often the app inside Shopify admin picks up what buyers sent (StoreProvider).
const BUYER_EVENTS_EVERY = 20000;

// `live`: inside Shopify admin, the store's records ({ db, installationId, currency },
// live/shopifyLive.js) — every change is saved to the store, where the storefront
// reads it. Without it, the demo's, shared with the demo storefront through this
// browser's storage.
export function StoreProvider({ live = null, children }) {
  const [state, dispatch] = useReducer(guardedReducer, live, buildInitialState);
  // Live contracts' pricing applies first, on the contract's dates: the engine reads it
  // before this render.
  setContractPricing(liveContractPricing(state.db));
  // Inside Shopify admin: saved a moment after the last change (not the
  // sample-data-hidden state, which would wipe the app's records, nor the UI
  // simulation's demo records — main.jsx).
  useEffect(() => {
    if (!live || state.emptyMode || live.simulation) return undefined;
    const t = setTimeout(() => {
      saveLive(live.installationId, state.db, live.currency).catch((e) =>
        window.shopify?.toast?.show(`Couldn’t save to Shopify: ${e.message}`, { isError: true }),
      );
    }, 800);
    return () => clearTimeout(t);
  }, [live, state.db, state.emptyMode]);
  // Inside Shopify admin: what buyers send while the app is open (answers to contracts —
  // one they approved is activated) comes in every BUYER_EVENTS_EVERY ms and whenever
  // the app is looked at again, not only when it's opened.
  useEffect(() => {
    if (!live) return undefined;
    let busy = false;
    const pull = () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      fetchBuyerEvents()
        .then((events) => dispatch({ type: 'SYNC_BUYER_EVENTS', events }))
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    };
    const t = setInterval(pull, BUYER_EVENTS_EVERY);
    const onVisible = () => {
      if (document.visibilityState === 'visible') pull();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', pull);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', pull);
    };
  }, [live]);
  // Order limits reach the storefront (and other windows of this app); order
  // requests come back from it, even while this tab is open. A request the
  // merchant approved or declined is done, so it doesn't come back on reload (see
  // persistence.js). The sample-data-hidden state isn't saved.
  useEffect(() => {
    if (!live && !state.emptyMode) publishOrderLimits(state.db.limits || []);
  }, [live, state.db.limits, state.emptyMode]);
  // The B2B Portal's contract cards reach the buyer's account on the storefront the
  // same way (its Active and upcoming contracts, with their prices and history).
  useEffect(() => {
    if (!live && !state.emptyMode) publishContracts(publishablePortalContracts(state.db));
  }, [live, state.db.agreements, state.db.policies, state.db.limits, state.db.companies, state.db.products, state.emptyMode]);
  // …and so do the orders held for review, for the buyer's Orders on the B2B Portal.
  useEffect(() => {
    if (!live && !state.emptyMode) publishHeldOrders(storefrontHeldOrders(state.db));
  }, [live, state.db.companies, state.emptyMode]);
  useEffect(() => {
    if (live) return undefined;
    const onStorage = (e) => {
      if (e.key === ORDER_REQUESTS_KEY) dispatch({ type: 'SYNC_ORDER_REQUESTS', requests: readOrderRequests() });
      if (e.key === INVOICE_CHECKOUTS_KEY) dispatch({ type: 'INVOICE_CHECKOUTS', ids: readInvoiceCheckouts() });
      if (e.key === BUYER_EVENTS_KEY) dispatch({ type: 'SYNC_BUYER_EVENTS', events: readBuyerEvents() });
      if (e.key === ORDER_LIMITS_KEY && Array.isArray(publishedOrderLimits())) dispatch({ type: 'SYNC_LIMITS', limits: upgradeLimits(publishedOrderLimits()) });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  useEffect(() => {
    if (live) return;
    const done = state.db.companies.flatMap((c) => c.orders || []).filter((o) => o.requestId && o.status !== 'Needs review');
    if (done.length) removeOrderRequests(done.map((o) => o.requestId));
    // Invoice checkouts are done once their order is placed; one for an order that
    // isn't waiting on its invoice here (this app reloaded since) is dropped too.
    const invoiced = state.db.companies.flatMap((c) => c.orders || []).filter((o) => o.status === 'Invoice sent').map((o) => o.id);
    const checkouts = readInvoiceCheckouts();
    if (checkouts.length) removeInvoiceCheckouts(checkouts.filter((id) => !invoiced.includes(id)));
  }, [state.db.companies]);
  return <StoreContext.Provider value={{ state, dispatch }}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}

export const currentCompany = (state) =>
  state.db.companies.find((c) => c.id === state.selectedCompany) || null;
