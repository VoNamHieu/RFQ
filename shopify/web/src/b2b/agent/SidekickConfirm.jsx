// The app's own dialog for a change Sidekick asked for that can't be taken back
// (useSidekick.js): what changes, its impact and warnings, and Confirm / Cancel.
import React from 'react';
import { useStore } from '../store.jsx';
import { Modal } from '../../shared/wc.jsx';
import { buildProposal } from './proposals.js';

export function SidekickConfirm({ sidekick }) {
  const { state } = useStore();
  const { pending, busy, confirm, cancel } = sidekick;
  if (!pending) return null;
  let built;
  try {
    built = buildProposal(state, pending);
  } catch (e) {
    built = { title: 'This change can’t be made', compare: [], validation: [{ tone: 'critical', text: e.message }], blocked: true, impactText: '' };
  }
  return (
    <Modal onClose={cancel} heading={built.title}>
      <s-stack gap="small">
        <s-paragraph>Sidekick asked for this change. It can’t be undone.</s-paragraph>
        {built.compare?.length ? (
          <s-unordered-list>
            {built.compare.map((c) => (
              <s-list-item key={c.label}>
                {c.label}: {c.before} → {c.after}
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : null}
        {built.impactText ? <s-paragraph>{built.impactText}</s-paragraph> : null}
        {built.validation.map((v) => (
          <s-banner key={v.text} tone={v.tone === 'critical' ? 'critical' : v.tone === 'warning' ? 'warning' : 'info'}>
            {v.text}
          </s-banner>
        ))}
      </s-stack>
      <s-button slot="primary-action" variant="primary" tone="critical" loading={busy || undefined} disabled={built.blocked || busy || undefined} onClick={confirm}>
        Confirm
      </s-button>
      <s-button slot="secondary-actions" onClick={cancel}>
        Cancel
      </s-button>
    </Modal>
  );
}
