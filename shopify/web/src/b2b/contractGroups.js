// Prototype — UI simulation only (?case=locations). A contract is made for a company,
// and each of its locations keeps its own snapshot (dates, terms, status, versions,
// buyer answers). Until that logic is built, the demo seeds each location's snapshot as
// its own record under the contract's number; these helpers group them for display
// (the Contracts list, the company and location pages, the contract page's Location
// picker). Everything else still treats each record as a contract of its own.
import { statusLabel, pendingNote } from './agreements.js';

const STATUS_ORDER = ['Active', 'Proposed', 'Scheduled', 'Draft', 'Expired', 'Ended', 'Cancelled', 'Declined'];

// The location a record is for: its one location, or null.
export function locationOf(company, ag) {
  const ids = ag?.locationIds || [];
  return ids.length === 1 ? (company?.locations || []).find((l) => l.id === ids[0]) || null : null;
}

// `ag`'s contract: its records — the same company and number, one location each — in
// the company's location order. Just `ag` for a contract on its own.
export function partsOf(db, ag) {
  if (!ag) return [];
  const company = (db.companies || []).find((c) => c.id === ag.companyId);
  const same = (db.agreements || []).filter((a) => a.companyId === ag.companyId && a.number === ag.number && a.status !== 'Draft');
  if (same.length < 2 || same.some((a) => !locationOf(company, a))) return [ag];
  const at = (a) => (company.locations || []).findIndex((l) => l.id === a.locationIds[0]);
  return [...same].sort((a, b) => at(a) - at(b));
}

// Is it a contract whose locations each keep their own snapshot?
export const isPerLocation = (db, ag) => partsOf(db, ag).length > 1;

// "CT-1001 at Saigon" for one location's snapshot; else its number.
export function partLabel(db, ag) {
  if (!isPerLocation(db, ag)) return ag.number;
  const company = (db.companies || []).find((c) => c.id === ag.companyId);
  return `${ag.number} at ${locationOf(company, ag)?.name || 'this location'}`;
}

// A list of records as one entry per contract (its records together), in the order
// they come: [[record, …], …].
export function contractGroups(list) {
  const groups = new Map();
  list.forEach((a) => {
    const key = `${a.companyId}|${a.number}`;
    groups.set(key, [...(groups.get(key) || []), a]);
  });
  return [...groups.values()];
}

// How many of its locations are in each status: [{ status, count }].
export function statusCounts(parts) {
  const counts = {};
  parts.forEach((a) => {
    counts[a.status] = (counts[a.status] || 0) + 1;
  });
  return STATUS_ORDER.filter((s) => counts[s]).map((status) => ({ status, count: counts[status] }));
}

// One location's status as it reads beside its name: "Proposed · Changes requested".
export const partStatusText = (ag) => [statusLabel(ag), pendingNote(ag)].filter(Boolean).join(' · ');
