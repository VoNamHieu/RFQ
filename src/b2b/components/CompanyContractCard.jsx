import React from 'react';
import { useStore } from '../store.jsx';
import { openAgreements, proposedAgreements, canCreateAgreement, proposalState, PROPOSAL_LABEL, statusLabel, pendingNote } from '../agreements.js';
import { SummaryHoverCard, contractSummaryItems } from './SummaryHoverCard.jsx';
import { SideBlock, SideRow, BLOCK_HELP, backTo } from './companyLayout.jsx';
import { contractGroups, partsOf, locationOf, statusCounts, partStatusText } from '../contractGroups.js';

// A company's Contract block in the page's side column: its Active contract, the
// Scheduled ones set up to follow it, then the ones sent to its buyers to approve
// (Proposed, with where their answer stands), as chips. A chip opens the contract in
// its editor, hovering shows its status and Overview; ⊕ creates a new one for the
// company. The editor comes back here on save or cancel.
export function CompanyContractCard({ company }) {
  const { state, dispatch } = useStore();
  const contracts = [...openAgreements(state.db, company.id), ...proposedAgreements(state.db, company.id)];
  const returnTo = { view: 'company', selectedCompany: company.id, companyTab: 'agreement' };
  const open = (a) => dispatch({ type: 'OPEN_AGREEMENT_EDITOR', agreementId: a.id, returnTo });
  const create = () => dispatch({ type: 'OPEN_AGREEMENT_EDITOR', companyId: company.id, returnTo });
  // A Scheduled or Active one with a request waiting says so (pendingNote: "CT-302 ·
  // Version 2 awaiting buyer", "CT-302 · Changes requested", "CT-305 · Scheduled ·
  // Changes requested").
  const label = (a) =>
    a.status === 'Active'
      ? [a.number, pendingNote(a)].filter(Boolean).join(' · ')
      : a.status === 'Proposed'
        ? `${a.number} · ${PROPOSAL_LABEL[proposalState(a)]}`
        : [a.number, a.status, pendingNote(a)].filter(Boolean).join(' · ');
  // A contract whose locations each keep their own snapshot (contractGroups.js) is one
  // chip, its status counted by location: "CT-1001 · Active 1 · Proposed 1 · Scheduled 1".
  // Hovering lists each location's status; it opens on its first location.
  const chips = contractGroups(contracts).map((group) => (group.length > 1 && partsOf(state.db, group[0]).length === group.length ? partsOf(state.db, group[0]) : group));
  const groupLabel = (parts) => [parts[0].number, ...statusCounts(parts).map(({ status, count }) => `${status} ${count}`)].join(' · ');

  return (
    <SideBlock
      title="Contract"
      info={BLOCK_HELP.contract}
      actions={
        // A link to the Contracts list.
        <s-link
          onClick={() => dispatch({ type: 'NAVIGATE', view: 'agreements', patch: { agreementEditor: null, limitEditor: null, limitChooser: null, backTo: backTo(state, 'agreements', company) } })}
        >
          View all contracts
        </s-link>
      }
    >
      <SideRow>
        <s-stack direction="inline" gap="small-300" alignItems="center">
          {chips.map((parts) => {
            const a = parts[0];
            const perLocation = parts.length > 1;
            return (
              <SummaryHoverCard
                key={a.id}
                title={`${a.number} · ${a.name}`}
                status={perLocation ? null : statusLabel(a)}
                items={() => (perLocation ? parts.map((x) => ['location', locationOf(company, x)?.name || '—', partStatusText(x)]) : contractSummaryItems(a, company, state.db))}
              >
                {/* As the Pricing chips: Active green; otherwise grey, with its status. */}
                <button
                  type="button"
                  className={`cd-chip cd-chip--${parts.some((x) => x.status === 'Active') ? 'success' : 'neutral'}`}
                  onClick={() => open(a)}
                >
                  {perLocation ? groupLabel(parts) : label(a)}
                </button>
              </SummaryHoverCard>
            );
          })}
          <s-button
            icon="plus-circle"
            variant="tertiary"
            accessibilityLabel="Create contract"
            disabled={!canCreateAgreement(state.db, company.id)}
            onClick={create}
          />
        </s-stack>
      </SideRow>
    </SideBlock>
  );
}
