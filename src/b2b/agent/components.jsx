// The agent panel's interactive results: what a tool returned (tools.js `ui`), drawn
// as a selectable table, an object card, a rule explanation, a proposal (editable
// configuration, before/after, impact, validation, apply / open in editor / undo) or
// suggested next actions.
import React, { useMemo, useState } from 'react';
import { useStore } from '../store.jsx';
import { buildProposal } from './proposals.js';
import { reviewRequest } from '../live/shopifyLive.js';

// What a proposal does in Shopify before its steps change the app's data (as the
// screen it comes from does): an order request approved or declined in Shopify.
async function runRemote(remote) {
  if (remote.kind === 'order_review') return reviewRequest(remote.order, remote.approve, remote.message);
  throw new Error(`Unknown step ${remote.kind}`);
}

// ── Text ─────────────────────────────────────────────────────────────────────
// The agent's replies: paragraphs, "- " lists, | tables | and **bold** — drawn as elements, never
// as HTML.
function inline(text) {
  return String(text)
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
    .map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part,
    );
}
const LIST = /^\s*([-*•]|\d+\.)\s+/;
const ROW = /^\s*\|.*\|\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
// Runs of lines of one kind: a list, a table, or plain text (blank lines end a run).
function textRuns(text) {
  const runs = [];
  String(text).trim().split('\n').forEach((line) => {
    const kind = !line.trim() ? null : ROW.test(line) ? 'table' : LIST.test(line) ? (/^\s*\d+\./.test(line) ? 'ol' : 'ul') : 'p';
    const last = runs[runs.length - 1];
    if (!kind) runs.push(null);
    else if (last && last.kind === kind) last.lines.push(line);
    else runs.push({ kind, lines: [line] });
  });
  return runs.filter(Boolean);
}
export function AgentText({ text }) {
  return (
    <div className="ag-text">
      {textRuns(text).map((run, i) => {
        if (run.kind === 'ul' || run.kind === 'ol') {
          const Tag = run.kind;
          return (
            <Tag key={i}>
              {run.lines.map((l, j) => (
                <li key={j}>{inline(l.replace(LIST, ''))}</li>
              ))}
            </Tag>
          );
        }
        if (run.kind === 'table') {
          // The |---|---| line under the header row isn't a row.
          const rows = run.lines.map(cells).filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));
          const [head, ...body] = rows;
          return (
            <div key={i} className="ag-text__table">
              <table>
                <thead>
                  <tr>
                    {head.map((c, j) => (
                      <th key={j}>{inline(c)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {body.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) => (
                        <td key={k}>{inline(c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={i}>
            {run.lines.map((l, j) => (
              <React.Fragment key={j}>
                {j ? <br /> : null}
                {inline(l.replace(/^#+\s*/, ''))}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function Block({ title, subtitle, badge, children }) {
  return (
    <section className="ag-block">
      {title ? (
        <header className="ag-block__head">
          <div>
            <h3 className="ag-block__title">{title}</h3>
            {subtitle ? <p className="ag-block__sub">{subtitle}</p> : null}
          </div>
          {badge}
        </header>
      ) : null}
      {children}
    </section>
  );
}

// ── Selectable table ─────────────────────────────────────────────────────────
const SELECTABLE = { company: 'company', shopify_company: 'Shopify company', pricing: 'pricing', limit: 'order limit', contract: 'contract', product: 'product' };
function ResultTable({ ui, item, onUpdate, onUse }) {
  const picked = item.picked || [];
  const kind = SELECTABLE[ui.kind];
  const toggle = (id) => onUpdate(item.id, { picked: picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id] });
  const all = ui.rows.length > 0 && picked.length === ui.rows.length;
  return (
    <Block title={ui.title} subtitle={ui.note}>
      {ui.rows.length ? (
        <div className="ag-table-scroll">
          <table className="ag-table">
            <thead>
              <tr>
                {kind ? (
                  <th className="ag-table__check">
                    <input type="checkbox" aria-label="Select all" checked={all} onChange={() => onUpdate(item.id, { picked: all ? [] : ui.rows.map((r) => r.id) })} />
                  </th>
                ) : null}
                {ui.columns.map((c) => (
                  <th key={c.key}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ui.rows.map((r) => (
                <tr key={r.id} className={`${picked.includes(r.id) ? 'is-picked' : ''} ${r.tone === 'subdued' ? 'is-subdued' : ''}`} onClick={kind ? () => toggle(r.id) : undefined}>
                  {kind ? (
                    <td className="ag-table__check">
                      <input type="checkbox" aria-label={`Select ${r.label}`} checked={picked.includes(r.id)} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} />
                    </td>
                  ) : null}
                  {ui.columns.map((c) => (
                    <td key={c.key}>{r.cells[c.key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="ag-empty">{ui.empty}</p>
      )}
      {kind && picked.length ? (
        <div className="ag-block__foot">
          <s-button
            variant="secondary"
            onClick={() => onUse(ui.rows.filter((r) => picked.includes(r.id)).map((r) => ({ id: r.id, label: r.label, kind })))}
          >
            Use {picked.length} selected
          </s-button>
        </div>
      ) : null}
    </Block>
  );
}

// ── Object card ──────────────────────────────────────────────────────────────
function ObjectCard({ ui }) {
  return (
    <Block title={ui.title} subtitle={ui.subtitle}>
      {ui.sections.map((s, i) => (
        <div className="ag-section" key={i}>
          <div className="ag-section__head">
            <span className="ag-section__title">{s.heading}</span>
            {s.note ? <span className="ag-section__note">{s.note}</span> : null}
          </div>
          <dl className="ag-lines">
            {s.lines.map((l, j) => (
              <div className="ag-line" key={j}>
                {l.label ? <dt>{l.label}</dt> : null}
                <dd>{l.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </Block>
  );
}

// ── Rule explanation ─────────────────────────────────────────────────────────
const STEP = {
  decides: { mark: '✓', label: 'Applies' },
  skipped: { mark: '–', label: 'Skipped' },
  unreached: { mark: '·', label: 'Not reached' },
  blocks: { mark: '!', label: 'Blocks' },
  review: { mark: '?', label: 'Review' },
};
function RuleExplanation({ ui }) {
  return (
    <Block title={ui.title}>
      {ui.prices?.length ? (
        <dl className="ag-prices">
          {ui.prices.map((p, i) => (
            <div className="ag-price" key={i}>
              <dt>{p.label}</dt>
              <dd>
                {p.before && p.before !== p.value ? <s className="ag-price__was">{p.before}</s> : null}
                <strong>{p.value}</strong>
                {p.detail ? <span className="ag-price__how">{p.detail}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {ui.steps?.length ? (
        <ol className="ag-steps">
          {ui.steps.map((s, i) => (
            <li key={i} className={`ag-step ag-step--${s.status}`}>
              <span className="ag-step__mark" aria-label={STEP[s.status]?.label}>
                {STEP[s.status]?.mark}
              </span>
              <span className="ag-step__body">
                <span className="ag-step__name">
                  {s.name}
                  {s.from ? <span className="ag-step__from"> · {s.from}</span> : null}
                </span>
                <span className="ag-step__detail">{s.detail}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {ui.notes?.length ? (
        <ul className="ag-notes">
          {ui.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : null}
    </Block>
  );
}

// ── Proposal ─────────────────────────────────────────────────────────────────
const TONE = { critical: 'critical', warning: 'warning', info: 'info', success: 'success' };
// A number box that keeps what's typed (an emptied box stays empty while a new value
// is typed) and follows the value when it changes from elsewhere.
function NumberInput({ value, onChange, disabled }) {
  const [text, setText] = useState(value ?? '');
  const shown = String(text) === '' ? (value === '' || value == null || Number(value) === 0 ? '' : value) : Number(text) === Number(value) ? text : value;
  return (
    <input
      type="number"
      step="any"
      value={shown ?? ''}
      disabled={disabled}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value);
      }}
    />
  );
}
function Field({ f, onChange, disabled }) {
  if (f.hidden) return null;
  if (f.type === 'checklist') {
    return (
      <fieldset className="ag-field ag-field--list" disabled={disabled}>
        <legend>{f.label}</legend>
        {f.options.map((o) => (
          <label key={o.value} className="ag-check">
            <input type="checkbox" checked={f.value.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...f.value, o.value] : f.value.filter((x) => x !== o.value))} />
            {o.label}
          </label>
        ))}
      </fieldset>
    );
  }
  if (f.type === 'checkbox') {
    return (
      <label className="ag-check ag-field">
        <input type="checkbox" checked={!!f.value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        {f.label}
      </label>
    );
  }
  return (
    <label className="ag-field">
      <span>{f.label}</span>
      {f.type === 'select' ? (
        <select value={f.value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : f.type === 'number' ? (
        <NumberInput value={f.value} disabled={disabled} onChange={onChange} />
      ) : (
        <input type={f.type === 'date' ? 'date' : 'text'} value={f.value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

export function Compare({ rows }) {
  if (!rows?.length) return null;
  return (
    <div className="ag-sub">
      <div className="ag-sub__title">Before and after</div>
      <table className="ag-table ag-compare">
        <thead>
          <tr>
            <th />
            <th>Before</th>
            <th>After</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{r.label}</th>
              <td className="ag-compare__was">{r.before}</td>
              <td className="ag-compare__now">{r.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Impact({ impact }) {
  const [open, setOpen] = useState(false);
  if (!impact) return null;
  return (
    <div className="ag-sub">
      <div className="ag-sub__title">Impact</div>
      <p className="ag-impact">{impact.summary}</p>
      {impact.rows?.length ? (
        <>
          <button type="button" className="ag-link" onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide details' : `Show ${impact.rows.length + (impact.more || 0)} change${impact.rows.length + (impact.more || 0) === 1 ? '' : 's'}`}
          </button>
          {open ? (
            <div className="ag-table-scroll">
              <table className="ag-table">
                <thead>
                  <tr>
                    {impact.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {impact.rows.map((r, i) => (
                    <tr key={i}>
                      {r.map((cell, j) => (
                        <td key={j}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {impact.more ? <p className="ag-empty">and {impact.more} more</p> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function Validation({ list }) {
  if (!list?.length) return null;
  return (
    <ul className="ag-validation">
      {list.map((v, i) => (
        <li key={i} className={`ag-validation__item ag-tone--${TONE[v.tone] || 'info'}`}>
          {v.text}
        </li>
      ))}
    </ul>
  );
}

function ProposalCard({ item, onUpdate }) {
  const { state, dispatch } = useStore();
  const proposal = item.ui.proposal;
  const params = item.params || proposal.params;
  const done = item.status && item.status !== 'cancelled' ? item.status : null;
  // Built again when the data (or the screen a contract editor would go back to) changes.
  const built = useMemo(() => {
    if (item.status) return null;
    try {
      return buildProposal(state, { ...proposal, params });
    } catch (e) {
      return { error: e.message };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.db, state.view, state.selectedCompany, state.selectedLocation, proposal, params, item.status]);

  const edited = !!item.params;
  const say = (what) => `${what} the proposal ${proposal.id} (“${built?.title || item.snapshot?.title}”)${edited ? ` after editing it to ${JSON.stringify(params)}` : ''}.`;
  const freeze = () => ({ title: built.title, subtitle: built.subtitle, compare: built.compare, impact: built.impact ? { ...built.impact, rows: built.impact.rows } : null });

  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const apply = async () => {
    if (built.remote) {
      setBusy(true);
      setFailed(null);
      try {
        await runRemote(built.remote);
      } catch (e) {
        setFailed(e.message);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    dispatch({ type: 'AGENT_RUN', id: item.id, steps: built.applySteps });
    onUpdate(item.id, { status: 'applied', snapshot: { ...freeze(), undoable: built.undoable !== false } }, say('Applied'));
  };
  const openEditor = () => {
    dispatch({ type: 'AGENT_RUN', open: true, steps: built.editorSteps, toast: 'Opened in the editor. Nothing is saved yet' });
    onUpdate(item.id, { status: 'opened', snapshot: freeze() }, `${say('Opened')} The app's editor is open with it; nothing is saved until the merchant saves there.`);
  };
  const cancel = () => onUpdate(item.id, { status: 'cancelled', snapshot: freeze() }, say('Cancelled'));
  const undoable = item.snapshot?.undoable !== false;
  const canUndo = undoable && item.status === 'applied' && state.agentLast?.id === item.id && state.agentLast.after === state.db;
  const undo = () => {
    dispatch({ type: 'AGENT_UNDO', id: item.id });
    onUpdate(item.id, { status: 'undone' }, `Undid the proposal ${proposal.id} (“${item.snapshot?.title}”): the data is back as it was before it.`);
  };

  if (built?.error) {
    return (
      <Block title="Proposal">
        <Validation list={[{ tone: 'critical', text: built.error }]} />
      </Block>
    );
  }
  const view = built || item.snapshot || {};
  const badge =
    item.status === 'applied' ? (
      <s-badge tone="success">Applied</s-badge>
    ) : item.status === 'opened' ? (
      <s-badge tone="info">Opened in editor</s-badge>
    ) : item.status === 'undone' ? (
      <s-badge>Undone</s-badge>
    ) : item.status === 'cancelled' ? (
      <s-badge>Cancelled</s-badge>
    ) : (
      <s-badge tone="attention">Not applied</s-badge>
    );
  return (
    <Block title={view.title} subtitle={view.subtitle} badge={badge}>
      {built && built.fields?.length ? (
        <div className="ag-fields">
          {built.fields.map((f) => (
            <Field key={f.id} f={f} onChange={(v) => onUpdate(item.id, { params: f.set(params, v) })} />
          ))}
        </div>
      ) : null}
      <Compare rows={view.compare} />
      <Impact impact={view.impact} />
      {built ? <Validation list={built.validation} /> : null}
      {failed ? <Validation list={[{ tone: 'critical', text: `Shopify didn’t take it: ${failed}` }]} /> : null}
      {done === 'applied' ? (
        <div className="ag-result ag-tone--success">
          <span>Applied to the store’s data.</span>
          {canUndo ? (
            <s-button variant="tertiary" onClick={undo}>
              Undo
            </s-button>
          ) : (
            <span className="ag-result__note">{undoable ? 'Undo is gone once something else changes.' : 'Done in Shopify: it can’t be undone here.'}</span>
          )}
        </div>
      ) : done === 'opened' ? (
        <div className="ag-result ag-tone--info">Opened in the app’s editor. Nothing is saved until you save there.</div>
      ) : done === 'undone' ? (
        <div className="ag-result">Undone: the data is back as it was.</div>
      ) : null}
      {built ? (
        <div className="ag-actions">
          {built.mode === 'apply' && built.applySteps ? (
            <s-button variant="primary" disabled={built.blocked || busy || undefined} loading={busy || undefined} onClick={apply}>
              Apply
            </s-button>
          ) : null}
          {built.editorSteps ? (
            <s-button variant={built.mode === 'editor' ? 'primary' : 'secondary'} disabled={(built.mode === 'editor' && built.blocked) || undefined} onClick={openEditor}>
              {built.editorLabel}
            </s-button>
          ) : null}
          <s-button variant="tertiary" onClick={cancel}>
            Cancel
          </s-button>
        </div>
      ) : null}
    </Block>
  );
}

// ── A lookup made on the way: one line, opened on demand ─────────────────────
function Lookup({ ui, item, onUpdate, onUse }) {
  const [open, setOpen] = useState(false);
  const inner = { ...item, ui: ui.inner };
  return (
    <div className="ag-lookup">
      <button type="button" className="ag-lookup__line" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <s-icon type="search" size="small" />
        <span className="ag-lookup__text">
          Looked up {ui.title}
          {ui.count != null ? ` · ${ui.count}` : ''}
        </span>
        <span className="ag-lookup__toggle">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open ? <AgentItem item={inner} onUpdate={onUpdate} onUse={onUse} /> : null}
    </div>
  );
}

// ── Confirm: is this the one? ────────────────────────────────────────────────
function ConfirmCard({ ui, onPick, active }) {
  return (
    <Block title={ui.title} subtitle={ui.subtitle}>
      <dl className="ag-lines ag-confirm__lines">
        {ui.lines.map((l, i) => (
          <div className="ag-line" key={i}>
            <dt>{l.label}</dt>
            <dd>{l.value}</dd>
          </div>
        ))}
      </dl>
      <div className="ag-confirm__ask">
        <span>{ui.question}</span>
        {active ? (
          <span className="ag-confirm__buttons">
            {ui.options.map((o, i) => (
              <s-button key={i} variant={i === 0 ? 'primary' : 'secondary'} onClick={() => onPick(o.prompt)}>
                {o.label}
              </s-button>
            ))}
          </span>
        ) : null}
      </div>
    </Block>
  );
}

// ── Suggested actions ────────────────────────────────────────────────────────
export function Suggestions({ actions, onPick, disabled }) {
  if (!actions?.length) return null;
  return (
    <div className="ag-suggest">
      {actions.map((a, i) => (
        <button key={i} type="button" className="ag-chip" disabled={disabled} onClick={() => onPick(a.prompt)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

// One item of the conversation.
// `fresh`: nothing was said after it, so its buttons can still be used.
export function AgentItem({ item, onUpdate, onUse, onPick, onReview, busy, fresh }) {
  if (item.role === 'user') {
    return (
      <div className="ag-msg ag-msg--user">
        {item.selection?.length ? <div className="ag-msg__sel">{item.selection.map((s) => s.label).join(', ')}</div> : null}
        {item.text}
      </div>
    );
  }
  if (item.role === 'assistant') {
    return (
      <div className="ag-msg ag-msg--agent">
        <AgentText text={item.text} />
      </div>
    );
  }
  if (item.role === 'error') return <div className="ag-msg ag-msg--error">{item.text}</div>;
  const ui = item.ui || {};
  switch (ui.type) {
    case 'table':
      return <ResultTable ui={ui} item={item} onUpdate={onUpdate} onUse={onUse} />;
    case 'card':
      return <ObjectCard ui={ui} />;
    case 'explain':
      return <RuleExplanation ui={ui} />;
    case 'proposal':
      return <ProposalCard item={item} onUpdate={onUpdate} />;
    case 'suggestions':
      // Only the latest answer's next steps can be picked.
      return fresh ? <Suggestions actions={ui.actions} onPick={onPick} disabled={busy} /> : null;
    case 'confirm':
      return <ConfirmCard ui={ui} onPick={onPick} active={fresh && !busy} />;
    case 'review':
      return (
        <Block title={`${ui.taskIds.length} change${ui.taskIds.length === 1 ? '' : 's'} made`} subtitle="Check each one, and reject any you don’t want.">
          <div className="ag-actions">
            <s-button variant="primary" onClick={() => onReview(ui.runId)}>
              Review
            </s-button>
          </div>
        </Block>
      );
    case 'lookup':
      return <Lookup ui={ui} item={item} onUpdate={onUpdate} onUse={onUse} />;
    case 'error':
      return <div className="ag-msg ag-msg--note">{ui.text}</div>;
    default:
      return null;
  }
}
