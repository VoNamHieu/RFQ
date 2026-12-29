import React, { useState } from 'react';
import { useStore } from '../store.jsx';
import { fmtDay, nextAgreements, overlaps, takenOver, joinAnd, agreementScopeLabel, cancelRequestOf, entryKey, unapprovedState, responseKey, shownWhenOver } from '../agreements.js';
import { Modal } from '../../shared/wc.jsx';
import { partLabel } from '../contractGroups.js';
import { versionChanges, changeCount } from '../portalContracts.js';

// Pieces a contract is shown with — on the company's Contract tab, in the contract
// editor and in a version (ContractVersionModal).

// A key fact under the contract's title: a small tile with an icon and label, and
// anything that goes with the value under it (`children`, e.g. Dates' renewal reminder).
export function Fact({ icon, label, value, children = null }) {
  return (
    <s-box background="subdued" borderRadius="base" padding="small">
      <s-stack gap="small-400">
        <s-stack direction="inline" gap="small-300" alignItems="center">
          <s-icon type={icon} color="subdued" size="small" />
          <s-text color="subdued" fontSize="small">
            {label}
          </s-text>
        </s-stack>
        <s-text fontWeight="semibold">{value}</s-text>
        {children}
      </s-stack>
    </s-box>
  );
}

// One kind of term (base pricing, quantity pricing, order limits) as a bordered
// list: a header with its count (and `action`: the contract editor's Add), then a
// row per term — name over its detail, a side badge (a base pricing's priority) and
// `actions` (the contract editor's Edit and Remove; `onOpen`: the name opens it too),
// `lead` before the name (a version's priority number) and under it `expanded` (a
// version's settings for it).
export function TermGroup({ icon, title, rows, action = null }) {
  return (
    <s-box border="base" borderRadius="base" overflow="hidden">
      <s-box background="subdued" paddingBlock="small-300" paddingInline="small">
        <s-grid gridTemplateColumns="minmax(0, 1fr) auto" alignItems="center" gap="small-200">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-icon type={icon} color="subdued" />
            <s-text fontWeight="semibold">{title}</s-text>
            <s-badge>{String(rows.length)}</s-badge>
          </s-stack>
          {action || <span />}
        </s-grid>
      </s-box>
      {rows.length ? (
        rows.map((r) => (
          <React.Fragment key={r.key}>
            <s-divider />
            <s-box paddingBlock="small-200" paddingInline="small">
              <s-stack gap="small-200">
              <s-grid gridTemplateColumns={r.lead ? 'auto minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto'} alignItems="center" gap="small">
                {r.lead || null}
                <s-stack gap="small-500">
                  {r.onOpen ? (
                    <s-link tone="neutral" onClick={r.onOpen}>
                      <s-text fontWeight="medium">{r.name}</s-text>
                    </s-link>
                  ) : (
                    <s-text fontWeight="medium">{r.name}</s-text>
                  )}
                  <s-text color="subdued" fontSize="small">
                    {r.detail}
                  </s-text>
                </s-stack>
                {r.side || r.actions ? (
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    {r.side ? <s-badge>{r.side}</s-badge> : null}
                    {r.actions}
                  </s-stack>
                ) : (
                  <span />
                )}
              </s-grid>
              {r.expanded || null}
              </s-stack>
            </s-box>
          </React.Fragment>
        ))
      ) : (
        <>
          <s-divider />
          <s-box paddingBlock="small-200" paddingInline="small">
            <s-text color="subdued">None</s-text>
          </s-box>
        </>
      )}
    </s-box>
  );
}

// Lists that grow over time (version history, past contracts) show the newest
// SHOWN; the link shows the rest, and hides them again.
export const SHOWN = 3;
export function ShowAllLink({ total, all, onToggle }) {
  return total > SHOWN ? <s-link onClick={onToggle}>{all ? 'Show less' : `Show all (${total})`}</s-link> : null;
}

// What happened, as a version history entry's note says it: "Started", "Activated",
// "Ended · approved by buyer" — the changes after it left out (what the version changed
// opens from its row). A note that's only changes (Save as version, a location added,
// one moved to another contract…) reads Updated. Sends and the buyers' answers to them
// read in the version's box of sends instead (versionRows), when it has one.
const EVENT = /^(Sent to buyer|Approved by buyer|Declined by buyer|Activated|Started)/;
const CLOSING = /^(Ended|Cancelled|Expired|Replaced by)/;
const ANSWER = /^(Sent to buyer|Approved by buyer|Declined by buyer)/;
function eventOf(note = '') {
  if (!note) return '';
  if (CLOSING.test(note)) return note;
  const first = note.split(' · ')[0];
  return EVENT.test(first) ? first : 'Updated';
}
// An entry that is a send to the buyers: a version sent for their approval (`unapproved:
// 'sent'`, logSentVersion), or a contract proposal as sent (its Sent to buyer entry).
const isSend = (h) => h.unapproved === 'sent' || (!h.unapproved && !!h.snapshot && /^Sent to buyer/.test(h.note || ''));
// A new version's send: its status — Awaiting buyer, Approved, Declined or Withdrawn (by
// the seller before they answered; Expired: an old one's) — and the day it was settled,
// as its version history reads (unapprovedState).
const SEND_STATUS = { 'Waiting for buyer': 'Awaiting buyer', 'Sent to buyer': 'Approved', Declined: 'Declined', Expired: 'Expired', Withdrawn: 'Withdrawn' };
function sendStatus(ag, list, h) {
  const newer = list.slice(0, list.indexOf(h)).reverse();
  const state = ag ? unapprovedState(ag, h) : null;
  const end = newer.find((x) => x.version === h.version && (x.snapshot || x.unapproved === 'declined' || x.unapproved === 'expired' || x.unapproved === 'withdrawn'));
  return { status: SEND_STATUS[state] || null, at: state === 'Waiting for buyer' ? null : end?.date || null };
}
// A contract proposal's send, as its buyers had it, oldest first: each ends Approved
// (they approved it) or Declined (they asked for a revised offer, or to cancel it) —
// or, the latest, Awaiting buyer while they haven't answered. The seller declining their
// request puts the same offer back to them: a new send of it from that day (`derived`,
// nothing changed in it). (A proposal sent again before sends were kept on their own —
// its later revisions' answers on this entry — reads the same, from that revision on.)
// [{ date, status, at, derived }].
const PROPOSAL_ANSWERS = ['approve', 'decline', 'changes', 'cancel'];
function proposalSends(ag, list, h) {
  const newer = list.slice(0, list.indexOf(h)).reverse();
  const rev = h.revision || 0;
  const nextSend = newer.find((x) => x.version === h.version && isSend(x));
  const until = nextSend ? nextSend.revision || 0 : Infinity;
  const inRange = (r) => r.version === h.version && (r.revision || 0) >= rev && (r.revision || 0) < until;
  const answers = (ag?.buyerResponses || []).filter((r) => inRange(r) && PROPOSAL_ANSWERS.includes(r.kind));
  const when = (x) => x.time || x.at || '';
  // Where a send starts: this one; a later revision of it with answers (sent again
  // before sends were kept); each request the seller declined (the offer back to them).
  const starts = [{ at: h.date, rev, derived: false }];
  [...new Set(answers.map((r) => r.revision || 0))]
    .filter((n) => n > rev)
    .forEach((n) => {
      const u = (ag.sellerUpdates || []).find((x) => x.version === h.version && x.revision === n);
      starts.push({ at: u?.at || when(answers.find((r) => (r.revision || 0) === n)), rev: n, derived: true });
    });
  answers
    .filter((r) => r.kind === 'changes' || r.kind === 'cancel')
    .forEach((r) => {
      const d = (ag.declines || []).find((x) => x.responseKey === responseKey(r));
      if (d && !starts.some((x) => x.at === when(d) && x.rev === (r.revision || 0))) starts.push({ at: when(d), rev: r.revision || 0, derived: true });
    });
  starts.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  // Each answer to the send it answered: the latest one of its revision before it.
  const settled = starts.map(() => null);
  answers.forEach((r) => {
    let i = -1;
    starts.forEach((x, j) => {
      if (x.rev === (r.revision || 0) && String(x.at) <= when(r)) i = j;
    });
    if (i >= 0 && !settled[i]) settled[i] = r;
  });
  const approvedLater = newer.find((x) => x.version === h.version && /^Approved by buyer/.test(x.note || ''));
  return starts.map((x, i) => {
    const r = settled[i];
    const date = String(x.at).slice(0, 10);
    if (r) return { date, status: r.kind === 'approve' ? 'Approved' : 'Declined', at: r.at || null, derived: x.derived };
    // The merchant withdrew it before they answered (agreements.js withdrawProposal).
    const w = list.find((y) => y.proposalWithdrawn && y.version === h.version && (y.revision || 0) === x.rev && String(y.date) >= date);
    if (w) return { date, status: 'Withdrawn', at: w.date, derived: x.derived };
    const last = i === starts.length - 1;
    const status = !last || nextSend ? 'Declined' : ag?.status === 'Proposed' ? 'Awaiting buyer' : approvedLater ? 'Approved' : null;
    return { date, status, at: status === 'Approved' ? approvedLater.date : null, derived: x.derived };
  });
}
// The version history, a group per version, the newest first. A version is one its
// buyers approved (or the seller saved); the sends up to it — ones declined, then the one
// approved — are in it, each with its status, the day it was settled and what it changed
// against the version in use when it went out (`changesOf(snap, prev)`). The one not
// approved yet (sent, or declined since) is on top, numbered as the version it becomes:
// Proposed. Its other entries (Started, Activated, Ended…) read under it. A version
// without sends shows what it changed against the one before it.
// (Numbers declined before a declined version kept its number have their sends under
// the version that came after them.)
function versionRows(ag, history, changesOf) {
  const list = history;
  const top = ag?.version || Math.max(0, ...list.map((h) => h.version || 0));
  const live = ag?.status === 'Active' || ag?.status === 'Scheduled';
  const nums = [...new Set(list.map((h) => h.version))].sort((a, b) => a - b);
  const declinedOnly = (v) => list.filter((h) => h.version === v).every((h) => h.unapproved);
  const NEXT = ag?.pending?.version || top + 1;
  const home = (v) => {
    if (v > top) return NEXT;
    if (!declinedOnly(v)) return v;
    return nums.find((n) => n > v && n <= top && !declinedOnly(n)) ?? NEXT;
  };
  const groups = [];
  list.forEach((h) => {
    const key = home(h.version);
    let g = groups.find((x) => x.version === key);
    if (!g) groups.push((g = { version: key, entries: [] }));
    g.entries.push(h);
  });
  // The version in use when a send went out: the newest version before it that kept a
  // snapshot — not another send its buyers didn't approve.
  const baseOf = (h) => list.slice(list.indexOf(h) + 1).find((x) => x.snapshot && !x.unapproved) || null;
  const rows = groups
    .sort((a, b) => b.version - a.version)
    .map((g) => {
      const proposed = (g.version > top && live) || (ag?.status === 'Proposed' && g.version === top);
      // Newest first; a proposal's send the seller put back to its buyers is a send of its
      // own each time (proposalSends), the same offer — nothing changed in it.
      const sends = g.entries.filter(isSend).flatMap((h) => {
        const base = baseOf(h);
        const changed = base && changesOf ? changesOf(h.snapshot, base.snapshot) : null;
        if (h.unapproved === 'sent') return [{ entry: h, key: entryKey(h), date: h.date, latest: true, ...sendStatus(ag, list, h), base, changed }];
        const parts = proposalSends(ag, list, h);
        return parts
          .map((p, i) => ({ entry: h, key: i ? `${entryKey(h)}#${i}` : entryKey(h), date: p.date, latest: i === parts.length - 1, status: p.status, at: p.at, base, changed: p.derived ? null : changed }))
          .reverse();
      });
      const open = (g.version > top ? null : g.entries.find((h) => h.snapshot && !h.unapproved)) || g.entries.find((h) => h.snapshot) || null;
      const events = g.entries
        .filter((h) => !isSend(h) && !h.unapproved && !h.proposalWithdrawn && !(sends.length && ANSWER.test(h.note || '')))
        // A location joining or leaving it reads as it says ("Added HaiPhong", "Hanoi moved
        // to CT-1002"): not a version of its own (agreements.js logLocations).
        .map((h) => ({ text: h.location ? h.note : eventOf(h.note), date: h.date }))
        .filter((e) => e.text);
      return { version: g.version, entries: g.entries, proposed, badge: proposed ? 'Proposed' : live && g.version === top ? 'In use' : null, sends, open, events };
    });
  return rows.map((r, i) => {
    const prev = r.sends.length ? null : rows.slice(i + 1).find((x) => x.open && !x.open.unapproved && x.version <= top);
    return { ...r, changed: r.open && prev && changesOf ? changesOf(r.open.snapshot, prev.open.snapshot) : null, prevVersion: prev?.version ?? null };
  });
}

// The version history as a timeline, a group per version, the newest first: its number
// (opens it) and its badge — Proposed (not approved yet: its dot dashed) or In use —
// then what else happened to it, each with its date, and its sends in a box: when each
// went out (opens it as sent), how many changes it made (opens What changed, as the B2B
// Portal's — portalContracts.js versionChanges — against the version in use then) and
// its status with the day it was settled. A version without sends has its changes at
// the right of its number. `ag`: the contract (its company, number, status and the
// version in use). `current`: the version being read (its dot filled, not a link) — a
// number (its latest entry with a snapshot) or an entry's key (entryKey); by default
// the newest. `aside`: at the right of its heading (the contract page's Activities log
// link). `title`: its heading (a contract with a snapshot per location names the
// location).
const ROW_TONE = { Proposed: 'attention', 'In use': 'success' };
const countLabel = (n) => `${n} change${n === 1 ? '' : 's'}`;
export function VersionTimeline({ ag = null, history, onView, current = null, aside = null, title = 'Version history' }) {
  const { state } = useStore();
  const company = ag ? (state.db.companies || []).find((c) => c.id === ag.companyId) || null : null;
  const rows = versionRows(ag, history, ag ? (snap, prev) => versionChanges(state.db, company, snap, prev) : null);
  const keyOf = (h) => (h ? entryKey(h) : null);
  const isOn = (r) =>
    current == null ? r === rows[0] : typeof current === 'string' ? r.entries.some((h) => entryKey(h) === current) : r.version === current && !!r.open;
  const [all, setAll] = useState(false);
  const [changes, setChanges] = useState(null); // { version, changed, prevVersion, sent? } whose What changed is open
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <s-stack gap="small">
      {aside ? (
        <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
          <s-heading>{title}</s-heading>
          {aside}
        </s-grid>
      ) : (
        <s-heading>{title}</s-heading>
      )}
      <div>
        {shown.map((r, i) => {
          const last = i === shown.length - 1;
          const on = isOn(r);
          // Read as itself (its number, not one of its sends).
          const reading = on && (typeof current === 'number' || current == null ? !r.proposed : keyOf(r.open) === current && !r.sends.some((s) => keyOf(s.entry) === current));
          const n = changeCount(r.changed);
          return (
            <div key={r.version} style={{ display: 'grid', gridTemplateColumns: '12px minmax(0, 1fr)', columnGap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    marginTop: 5,
                    borderRadius: '50%',
                    flex: '0 0 auto',
                    background: on ? 'var(--p-color-bg-fill-brand)' : 'var(--p-color-bg-surface)',
                    border: `2px ${r.proposed ? 'dashed' : 'solid'} ${on ? 'var(--p-color-bg-fill-brand)' : 'var(--p-color-input-border)'}`,
                  }}
                />
                {last ? null : <span style={{ flex: 1, width: 2, marginBlock: 4, background: 'var(--p-color-border)' }} />}
              </div>
              <div style={{ paddingBottom: last ? 0 : 16, minWidth: 0 }}>
                <s-stack gap="small-300">
                  <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
                    {r.open && !reading ? (
                      <s-link onClick={() => onView(r.version, r.proposed ? r.sends[0]?.entry || r.open : r.open)}>{`Version ${r.version}`}</s-link>
                    ) : (
                      <s-text fontWeight={reading ? 'semibold' : 'medium'}>{`Version ${r.version}`}</s-text>
                    )}
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      {n ? <s-link onClick={() => setChanges({ version: r.version, changed: r.changed, prevVersion: r.prevVersion })}>{countLabel(n)}</s-link> : null}
                      {r.badge ? <s-badge tone={ROW_TONE[r.badge]}>{r.badge}</s-badge> : null}
                    </s-stack>
                  </s-grid>
                  {r.events.map((e, j) => (
                    <s-grid key={j} gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
                      <s-text color="subdued" fontSize="small">
                        {e.text}
                      </s-text>
                      <s-text color="subdued" fontSize="small">
                        {fmtDay(e.date)}
                      </s-text>
                    </s-grid>
                  ))}
                  {r.sends.length ? (
                    <s-box border="base" borderRadius="base" overflow="hidden">
                      {r.sends.map((s, j) => {
                        // The one read: the latest send of the entry open (the same offer).
                        const mine = current != null && s.latest && keyOf(s.entry) === current;
                        const k = changeCount(s.changed);
                        return (
                          <React.Fragment key={s.key}>
                            {j ? <s-divider /> : null}
                            <s-box paddingBlock="small-300" paddingInline="small" background={mine ? 'subdued' : undefined}>
                              <s-stack gap="small-500">
                                <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
                                  {mine ? (
                                    <s-text fontWeight="semibold">{`Sent ${fmtDay(s.date)}`}</s-text>
                                  ) : (
                                    <s-link onClick={() => onView(s.entry.version, s.entry)}>{`Sent ${fmtDay(s.date)}`}</s-link>
                                  )}
                                  {k ? (
                                    <s-link onClick={() => setChanges({ version: r.version, changed: s.changed, prevVersion: s.base?.version ?? null, sent: s.date })}>
                                      {countLabel(k)}
                                    </s-link>
                                  ) : (
                                    <span />
                                  )}
                                </s-grid>
                                {s.status ? (
                                  <s-stack direction="inline" gap="small-200" alignItems="center">
                                    {/* Coloured only while it waits on the buyers. */}
                                    <s-badge tone={s.status === 'Awaiting buyer' ? 'attention' : undefined}>{s.status}</s-badge>
                                    {s.at ? (
                                      <s-text color="subdued" fontSize="small">
                                        {fmtDay(s.at)}
                                      </s-text>
                                    ) : null}
                                  </s-stack>
                                ) : null}
                              </s-stack>
                            </s-box>
                          </React.Fragment>
                        );
                      })}
                    </s-box>
                  ) : null}
                </s-stack>
              </div>
            </div>
          );
        })}
      </div>
      {/* Lined up with the entries' text, past the dots. */}
      <div style={{ paddingLeft: 24 }}>
        <ShowAllLink total={rows.length} all={all} onToggle={() => setAll(!all)} />
      </div>
      {changes ? (
        <Modal
          onClose={() => setChanges(null)}
          heading={`What changed in version ${changes.version}${changes.sent ? ` · sent ${fmtDay(changes.sent)}` : ag?.number ? ` · ${ag.number}` : ''}`}
        >
          <s-stack gap="base">
            {changes.prevVersion != null ? <s-text color="subdued">{`Compared with version ${changes.prevVersion}.`}</s-text> : null}
            <VersionChanged changed={changes.changed} />
          </s-stack>
          <s-button slot="secondary-actions" onClick={() => setChanges(null)}>
            Close
          </s-button>
        </Modal>
      ) : null}
    </s-stack>
  );
}

// What a version changed against the one before it, as the B2B Portal's What changed:
// the contract's own changes (name, dates, where it applies), then a row per term it
// added, removed or changed, with its group and how it changed; a changed one opens to
// the settings lines that changed, the old value struck through.
export function VersionChanged({ changed }) {
  const [opened, setOpened] = useState([]); // changed terms showing their lines
  const flip = (i) => setOpened((is) => (is.includes(i) ? is.filter((x) => x !== i) : [...is, i]));
  if (!changed.contract.length && !changed.terms.length) return <s-text color="subdued">No changes to the contract’s terms.</s-text>;
  const rows = [
    ...changed.contract.map((c) => (
      <s-grid key={c.label} gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
        <s-text>{c.label}</s-text>
        <s-stack direction="inline" gap="small-200">
          <s-text color="subdued">
            <s>{c.before}</s>
          </s-text>
          <s-text fontWeight="semibold">{c.value}</s-text>
        </s-stack>
      </s-grid>
    )),
    ...changed.terms.map((t, i) => {
      const open = opened.includes(i);
      const lines = t.lines.length;
      const head = (
        <s-grid gridTemplateColumns={lines ? 'auto minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto'} gap="small" alignItems="center">
          {lines ? <s-icon type={open ? 'chevron-down' : 'chevron-right'} /> : null}
          <s-stack gap="small-500">
            <s-text>{t.name}</s-text>
            <s-text color="subdued" fontSize="small">
              {t.was ? `${t.group} · was ${t.was}` : t.group}
            </s-text>
          </s-stack>
          <s-badge tone={t.change === 'Removed' ? 'critical' : undefined}>{lines ? `${t.change} · ${lines}` : t.change}</s-badge>
        </s-grid>
      );
      return (
        <s-stack key={`t-${i}`} gap="small-200">
          {lines ? (
            <s-clickable onClick={() => flip(i)} accessibilityLabel={`${open ? 'Hide' : 'Show'} what changed in ${t.name}`}>
              {head}
            </s-clickable>
          ) : (
            head
          )}
          {open ? t.lines.map((l, j) => <ChangedLine key={j} line={l} />) : null}
        </s-stack>
      );
    }),
  ];
  return (
    <s-box border="base" borderRadius="base" overflow="hidden">
      {rows.map((row, i) => (
        <React.Fragment key={i}>
          {i ? <s-divider /> : null}
          <s-box paddingBlock="small-200" paddingInline="small">
            {row}
          </s-box>
        </React.Fragment>
      ))}
    </s-box>
  );
}

// A settings line a version changed: its text (a line without a value, its old text
// struck through above it) and, under it, its section and how it changed; its value on
// the right, the old one struck through before it.
function ChangedLine({ line }) {
  const removed = line.change === 'Removed';
  const whole = line.value == null;
  const deco = (text) => (removed ? <s>{text}</s> : text);
  return (
    <s-box border="base" borderRadius="base" paddingBlock="small-300" paddingInline="small">
      <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200">
        <s-stack gap="small-500">
          {whole && line.before ? (
            <s-text color="subdued">
              <s>{line.before}</s>
            </s-text>
          ) : null}
          <s-text>{deco(line.text)}</s-text>
          <s-text color="subdued" fontSize="small">
            {[line.section, line.note, line.change].filter(Boolean).join(' · ')}
          </s-text>
        </s-stack>
        {whole ? (
          <span />
        ) : (
          <s-stack direction="inline" gap="small-200">
            {line.before ? (
              <s-text color="subdued">
                <s>{line.before}</s>
              </s-text>
            ) : null}
            <s-text fontWeight={removed ? undefined : 'semibold'}>{deco(line.value)}</s-text>
          </s-stack>
        )}
      </s-grid>
    </s-box>
  );
}

// Activities log (its link beside Version history on the contract page): everything
// between the merchant and the company's buyers on the contract, as their B2B Portal
// lists it (portalContracts.js activitiesOf), newest first, from the merchant's side —
// the buyers' answers (Approved, Changes requested, Cancellation requested) with the
// version, who and the date, and the merchant's updates before it was activated
// (Updated by you). A request opens on its own screen: where it stands, the buyer's
// message and the merchant's reply — a decline's, or the message sent with the
// contract. One modal switching screens, as the B2B Portal's.
// Your request to end it (End requested by you, with why) and their answer to it.
const ACTIVITY_TITLE = {
  approve: 'Approved',
  changes: 'Changes requested',
  cancel: 'Cancellation requested',
  updated: 'Updated by you',
  decline: 'Version declined',
  'end-request': 'End requested by you',
  'end-approve': 'Ending approved',
  'end-decline': 'Ending declined',
  'end-withdrawn': 'End request withdrawn',
  'end-lapsed': 'Request lapsed',
};
// The same for your request to cancel one that hadn't started (`cancel`).
const CANCEL_ASK_TITLE = {
  'end-request': 'Cancel requested by you',
  'end-approve': 'Cancellation approved',
  'end-decline': 'Cancellation declined',
  'end-withdrawn': 'Cancel request withdrawn',
  'end-lapsed': 'Cancel request lapsed: it started',
};
// A request opens on its own screen, and their reason for declining to end it.
const opensOwn = (a) => a.kind === 'changes' || a.kind === 'cancel' || ((a.kind === 'end-decline' || a.kind === 'decline') && !!a.message);
// `closedDeclined`: a proposal its buyers declined for good — its decline reads Declined.
export function ActivitiesLogModal({ number, activities, closedDeclined = false, onClose }) {
  const [shown, setShown] = useState(null); // the request open, by its place in the list
  const q = shown == null ? null : activities[shown];
  const title = (a) => (a.cancel && CANCEL_ASK_TITLE[a.kind]) || (closedDeclined && a.kind === 'decline' ? 'Declined' : ACTIVITY_TITLE[a.kind]) || 'Request';
  const by = (a) => a.buyer || a.email || '';
  // The Portal's statuses, from the merchant's side (as the Buyer note words them).
  const declined = (a) => a.status === 'Declined';
  const status = (a) => (a.status === 'Updated by seller' ? 'Updated by you' : a.status);
  const replyLabel = (a) => (declined(a) ? 'Your reply' : 'Your message');
  return (
    <Modal onClose={onClose} heading={q ? `${title(q)} · ${number}` : `Activities log · ${number}`}>
      {q ? (
        <s-stack gap="base">
          {status(q) ? (
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-text color="subdued">Status</s-text>
              <s-badge>{status(q)}</s-badge>
            </s-stack>
          ) : null}
          <s-stack gap="small-400">
            <s-text color="subdued">{[`Message from ${by(q) || 'the buyer'}`, fmtDay(q.at)].filter(Boolean).join(' · ')}</s-text>
            <s-paragraph>{q.message}</s-paragraph>
          </s-stack>
          {q.reply ? (
            <s-stack gap="small-400">
              <s-text color="subdued">{[replyLabel(q), fmtDay(q.reply.at)].filter(Boolean).join(' · ')}</s-text>
              <s-paragraph>{q.reply.message}</s-paragraph>
            </s-stack>
          ) : null}
        </s-stack>
      ) : (
        <s-stack gap="small">
          {activities.map((a, i) => {
            const opens = opensOwn(a);
            const sub =
              a.kind === 'updated' || a.kind === 'end-request'
                ? [a.version ? `Version ${a.version}` : null, a.note || 'Sent again']
                : [a.version ? `Version ${a.version}` : null, by(a) ? `By ${by(a)}` : null];
            return (
              <React.Fragment key={i}>
                {i ? <s-divider /> : null}
                <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="start">
                  <s-stack gap="small-500">
                    {opens ? <s-link onClick={() => setShown(i)}>{title(a)}</s-link> : <s-text fontWeight="medium">{title(a)}</s-text>}
                    <s-text color="subdued">{sub.filter(Boolean).join(' · ')}</s-text>
                  </s-stack>
                  <s-text color="subdued" fontSize="small">
                    {fmtDay(a.at)}
                  </s-text>
                </s-grid>
              </React.Fragment>
            );
          })}
        </s-stack>
      )}
      {q ? (
        <s-button slot="secondary-actions" onClick={() => setShown(null)}>
          Back to activities
        </s-button>
      ) : null}
      <s-button slot="secondary-actions" onClick={onClose}>
        Close
      </s-button>
    </Modal>
  );
}

// End contract, confirmed — from the company's Contract tab, the Contracts list and
// the contract editor (`onDone`: after it's ended). Ending an Active one takes its
// terms off right away (Scheduled ones at its locations still start); ending a
// Scheduled one, it never starts (the Active ones it would have taken over from stay).
// An Active one saved with Buyer must approve isn't ended here: its buyers are asked to
// end it, with why (REQUEST_END) — it ends once they approve. Nothing else waits then
// (one thing at a time).
export function EndContractModal({ ag, onClose, onDone }) {
  const { state, dispatch } = useStore();
  const [reason, setReason] = useState('');
  const company = state.db.companies.find((c) => c.id === ag.companyId);
  if (!company) return null;
  // Where its terms come off: the company, or the locations it has.
  const where = agreementScopeLabel(company, ag) === 'All locations' ? company.name : agreementScopeLabel(company, ag);
  // Its buyers asked to cancel it: it ends now, at their request — not asked again.
  if (ag.status === 'Active' && cancelRequestOf(ag)) {
    return (
      <Modal onClose={onClose} heading={`End ${partLabel(state.db, ag)}?`}>
        <s-paragraph>
          {`${company.name}’s buyers asked to cancel it. It ends now, at their request: its pricing and order limits come off ${where} right away. You can’t undo this.`}
        </s-paragraph>
        <s-button
          slot="primary-action"
          variant="primary"
          tone="critical"
          onClick={() => {
            dispatch({ type: 'CANCEL_AGREEMENT', id: ag.id });
            onClose();
            onDone?.();
          }}
        >
          End contract
        </s-button>
        <s-button slot="secondary-actions" onClick={onClose}>
          Cancel
        </s-button>
      </Modal>
    );
  }
  // Saved with Buyer must approve: they approve ending it — or cancelling one that hasn't
  // started (it won't start) — in their B2B Portal (REQUEST_END).
  if ((ag.status === 'Active' || ag.status === 'Scheduled') && ag.approval) {
    const cancel = ag.status === 'Scheduled';
    return (
      <Modal onClose={onClose} heading={`Ask to ${cancel ? 'cancel' : 'end'} ${partLabel(state.db, ag)}?`}>
        <s-stack gap="small">
          <s-paragraph>
            {cancel
              ? `${company.name}’s buyers approve cancelling it in their B2B Portal. Approved, it won’t start; if they don’t answer by ${fmtDay(ag.startDate)}, it starts as it is.`
              : `${company.name}’s buyers approve ending it in their B2B Portal. It stays in force until they do; then its pricing and order limits come off ${where} right away.`}
          </s-paragraph>
          <s-text-area label={cancel ? 'Why cancel it' : 'Why end it'} details="They see it in their B2B Portal." rows={3} value={reason} onInput={(e) => setReason(e.currentTarget.value)} />
        </s-stack>
        <s-button
          slot="primary-action"
          variant="primary"
          tone="critical"
          disabled={!reason.trim()}
          onClick={() => {
            dispatch({ type: 'REQUEST_END', id: ag.id, message: reason });
            onClose();
          }}
        >
          Send to buyer
        </s-button>
        <s-button slot="secondary-actions" onClick={onClose}>
          Cancel
        </s-button>
      </Modal>
    );
  }
  const stillStarting = nextAgreements(state.db, company.id).filter((n) => n.status === 'Scheduled' && n.id !== ag.id && overlaps(company, n, ag));
  const staying = ag.status === 'Scheduled' ? takenOver(state.db, ag) : [];
  return (
    <Modal onClose={onClose} heading={`${ag.status === 'Scheduled' ? 'Cancel' : 'End'} ${partLabel(state.db, ag)}?`}>
      <s-stack gap="small">
        <s-paragraph>
          {ag.status === 'Active'
            ? `Its pricing and order limits come off ${where} right away. Anything assigned outside the contract stays.${stillStarting
                .map((n) => ` ${n.number} still starts on ${fmtDay(n.startDate)}.`)
                .join('')}`
            : `It won’t start on ${fmtDay(ag.startDate)}, and nothing changes for ${company.name}${
                staying.length ? `: ${joinAnd(staying.map((a) => a.number))} ${staying.length === 1 ? 'stays' : 'stay'} in place` : ''
              }.`}
        </s-paragraph>
      </s-stack>
      <s-button
        slot="primary-action"
        variant="primary"
        tone="critical"
        onClick={() => {
          dispatch({ type: 'END_AGREEMENT', id: ag.id });
          onClose();
          onDone?.();
        }}
      >
        {ag.status === 'Scheduled' ? 'Cancel contract' : 'End contract'}
      </s-button>
      <s-button slot="secondary-actions" onClick={onClose}>
        Cancel
      </s-button>
    </Modal>
  );
}

// Delete a contract, confirmed (canDeleteAgreement): a Draft, from its editor, or one
// cancelled before it started, from the Contracts list — one its buyers approved
// before it was cancelled leaves their B2B Portal (shownWhenOver).
export function DeleteContractModal({ ag, onClose }) {
  const { state, dispatch } = useStore();
  const company = state.db.companies.find((c) => c.id === ag.companyId);
  return (
    <Modal onClose={onClose} heading={`Delete ${partLabel(state.db, ag)}?`}>
      <s-paragraph>
        {ag.status === 'Cancelled'
          ? `${shownWhenOver(ag) ? 'Its buyers no longer see it, and it’s' : 'It’s'} removed with its history. Nothing changes for ${company?.name || 'the company'}.`
          : `It won’t start on ${fmtDay(ag.startDate)} and is removed with its history. Nothing changes for ${company?.name || 'the company'}.`}
      </s-paragraph>
      <s-button
        slot="primary-action"
        variant="primary"
        tone="critical"
        onClick={() => {
          dispatch({ type: 'DELETE_AGREEMENT', id: ag.id });
          onClose();
        }}
      >
        Delete contract
      </s-button>
      <s-button slot="secondary-actions" onClick={onClose}>
        Cancel
      </s-button>
    </Modal>
  );
}

// A pricing's priority as a small round number before its name — the order reads
// down the list.
export function PriorityNumber({ value }) {
  return (
    <span className="wc-priority" title={`Priority ${value}`} aria-label={`Priority ${value}`}>
      {value}
    </span>
  );
}
