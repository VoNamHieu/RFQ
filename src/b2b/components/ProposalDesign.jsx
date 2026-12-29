import React, { useState } from 'react';
import { Modal } from '../../shared/wc.jsx';
import { fmtDay } from '../agreements.js';
import { VersionChanged, ShowAllLink, SHOWN } from './ContractParts.jsx';

// Prototype-only UI design (?case=proposals, data/proposalCase.js): the Version history
// with every send to the buyers in it. A version, then the sends that led to it (ones
// they declined or asked to change, then the one they approved); the one not approved
// yet (Proposed) on top, numbered as the version it becomes. Each send opens on its
// own, has its own What changed (against the version in use when it went out) and its
// status as a badge, its date beside it. UI only: the rows are the seed's (`ag.design`);
// picking one only marks it, and the Overview's line (designShowing).
// `picked`: null (the version in use), { version } or { send }.
// A send's status — a new version's: Awaiting buyer, Declined or Approved — its badge
// coloured only while it waits on the buyers; the rest are history.
const sendTone = (s) => (s.status === 'Awaiting buyer' ? 'attention' : undefined);
const ROW_TONE = { Proposed: 'attention', 'In use': 'success' };
export function DesignTimeline({ ag, picked, onPick, aside = null, title = 'Version history' }) {
  const rows = ag.design.rows;
  const [all, setAll] = useState(false);
  const [changes, setChanges] = useState(null); // the send whose What changed is open
  const shown = all ? rows : rows.slice(0, SHOWN);
  const isPicked = (r) =>
    picked?.send ? r.sends.some((s) => s.id === picked.send) : picked?.version ? r.version === picked.version : r.version === ag.design.inForce;
  return (
    <s-stack gap="small">
      <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
        <s-heading>{title}</s-heading>
        {aside}
      </s-grid>
      <div>
        {shown.map((r, i) => {
          const last = i === shown.length - 1;
          const on = isPicked(r);
          const reading = on && !picked?.send;
          return (
            <div key={r.key} style={{ display: 'grid', gridTemplateColumns: '12px minmax(0, 1fr)', columnGap: 12 }}>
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
                    {/* A proposed one opens on its latest send. */}
                    {!reading ? (
                      <s-link onClick={() => onPick(r.proposed ? { send: r.sends[0].id } : r.version === ag.design.inForce ? null : { version: r.version })}>{r.title}</s-link>
                    ) : (
                      <s-text fontWeight="semibold">{r.title}</s-text>
                    )}
                    {r.badge ? <s-badge tone={ROW_TONE[r.badge]}>{r.badge}</s-badge> : <span />}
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
                  {/* Its sends, newest first: when it went out (opens it), how many changes
                      (opens What changed), and what the buyers did with it. */}
                  <s-box border="base" borderRadius="base" overflow="hidden">
                    {r.sends.map((s, j) => {
                      const mine = picked?.send === s.id;
                      return (
                        <React.Fragment key={s.id}>
                          {j ? <s-divider /> : null}
                          <s-box paddingBlock="small-300" paddingInline="small" background={mine ? 'subdued' : undefined}>
                            <s-stack gap="small-500">
                              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200" alignItems="center">
                                {mine ? (
                                  <s-text fontWeight="semibold">{`Sent ${fmtDay(s.sent)}`}</s-text>
                                ) : (
                                  <s-link onClick={() => onPick({ send: s.id })}>{`Sent ${fmtDay(s.sent)}`}</s-link>
                                )}
                                {s.changed ? <s-link onClick={() => setChanges(s)}>{countOf(s.changed)}</s-link> : <span />}
                              </s-grid>
                              <s-stack direction="inline" gap="small-200" alignItems="center">
                                <s-badge tone={sendTone(s)}>{s.status}</s-badge>
                                {s.statusAt ? (
                                  <s-text color="subdued" fontSize="small">
                                    {fmtDay(s.statusAt)}
                                  </s-text>
                                ) : null}
                              </s-stack>
                            </s-stack>
                          </s-box>
                        </React.Fragment>
                      );
                    })}
                  </s-box>
                </s-stack>
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ paddingLeft: 24 }}>
        <ShowAllLink total={rows.length} all={all} onToggle={() => setAll(!all)} />
      </div>
      {changes ? (
        <Modal onClose={() => setChanges(null)} heading={`What changed in version ${changes.version} · sent ${fmtDay(changes.sent)}`}>
          <s-stack gap="base">
            <s-text color="subdued">{`Compared with version ${changes.against}.`}</s-text>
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

const countOf = (changed) => {
  const n = changed.contract.length + changed.terms.reduce((k, t) => k + Math.max(t.lines.length, 1), 0);
  return `${n} change${n === 1 ? '' : 's'}`;
};

// The Overview's line for what's picked: a send, or a version not in use.
export function designShowing(ag, picked) {
  const inForce = `Version ${ag.design.inForce} is in use.`;
  if (picked?.version) return `Showing version ${picked.version}. ${inForce}`;
  if (!picked?.send) return null;
  const s = ag.design.rows.flatMap((r) => r.sends).find((x) => x.id === picked.send);
  return s ? `Showing version ${s.version} as sent on ${fmtDay(s.sent)} (${s.status.toLowerCase()}). ${inForce}` : null;
}
