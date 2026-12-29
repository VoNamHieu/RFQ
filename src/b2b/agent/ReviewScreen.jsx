// The review of what one answer of the agent changed (useAgent.js): a full screen with
// one section a change — what it was before and after, its impact — and Approve /
// Reject on each. Rejecting undoes that change.
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.jsx';
import { Compare, Impact } from './components.jsx';

export function ReviewScreen({ agent }) {
  const { state } = useStore();
  const [failed, setFailed] = useState(null);
  const runId = agent.reviewing;
  if (!runId) return null;
  const entry = agent.items.find((it) => it.ui?.type === 'review' && it.ui.runId === runId);
  const run = agent.runs[runId];
  const tasks = (entry?.ui.taskIds || []).map((id) => agent.items.find((it) => it.id === id)).filter(Boolean);
  // Rejecting works on the data exactly as the run left it.
  const live = !!run && state.db === run.after;
  const close = () => {
    setFailed(null);
    agent.setReviewing(null);
  };
  const reject = (id) => setFailed(agent.reject(runId, id) ? null : id);

  return createPortal(
    <div className="ag-review" role="dialog" aria-modal="true" aria-label="Review changes">
      <header className="ag-review__head">
        <h2>
          Review {tasks.length} change{tasks.length === 1 ? '' : 's'}
        </h2>
        <s-button onClick={close}>Done</s-button>
      </header>
      <div className="ag-review__body">
        {!live ? <div className="ag-result ag-tone--info">These changes can only be read here now: the data changed since they were made, or the page was reloaded. Change them on the app’s screens.</div> : null}
        {tasks.map((item, i) => {
          const view = item.snapshot || {};
          const undone = item.status === 'undone';
          const open = !undone && item.review !== 'approved';
          return (
            <section key={item.id} className="ag-review__task">
              <header className="ag-review__task-head">
                <div>
                  <span className="ag-review__step">Change {i + 1}</span>
                  <h3>{view.title}</h3>
                  {view.subtitle ? <p>{view.subtitle}</p> : null}
                </div>
                {undone ? <s-badge>{item.review === 'dependent' ? 'Undone with a rejected change' : 'Rejected'}</s-badge> : item.review === 'approved' ? <s-badge tone="success">Approved</s-badge> : <s-badge tone="attention">To review</s-badge>}
              </header>
              <Compare rows={view.compare} />
              <Impact impact={view.impact} />
              {failed === item.id ? <div className="ag-result ag-tone--critical">It couldn’t be rejected here. Change it on the app’s screens.</div> : null}
              {open ? (
                <div className="ag-review__actions">
                  <s-button variant="primary" onClick={() => agent.approve(item.id)}>
                    Approve
                  </s-button>
                  <s-button tone="critical" disabled={!live || undefined} onClick={() => reject(item.id)}>
                    Reject
                  </s-button>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
