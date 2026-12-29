// The agent's workspace: a side panel beside the app's screens (inside Shopify admin
// only). Context (what it's working on), the conversation with its interactive
// results, suggested actions, and the message box.
import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { agentContext } from './context.js';
import { MODES } from './useAgent.js';

const MODE_LABEL = { auto: 'Mode: Auto', plan: 'Mode: Plan', ask: 'Mode: Ask first' };
const MODE_INTRO = {
  auto: 'In Auto mode it makes the changes you ask for itself; you can undo the last one.',
  plan: 'In Plan mode it first shows what it would do; it makes the changes once you approve the plan.',
  ask: 'Nothing changes until you apply it.',
};
import { AgentItem, Suggestions } from './components.jsx';
import './agent.css';

export function AgentPanel({ agent, wide, onWide, onClose }) {
  const { state } = useStore();
  const ctx = agentContext(state);
  const [text, setText] = useState('');
  // Rows picked in result tables ("Use selected"), sent with the next message.
  const [selection, setSelection] = useState([]);
  const logRef = useRef(null);
  const inputRef = useRef(null);
  const { items, busy, error } = agent;

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, busy, error]);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const send = (t = text) => {
    if (!String(t).trim() || busy) return;
    agent.send(t, selection);
    setText('');
    setSelection([]);
  };
  const use = (rows) => {
    setSelection((now) => [...now.filter((x) => !rows.some((r) => r.id === x.id && r.kind === x.kind)), ...rows]);
    inputRef.current?.focus();
  };
  // Items after the merchant's last message: their buttons can still be used.
  const lastUser = items.map((it) => it.role).lastIndexOf('user');

  return (
    <aside className={`ag-panel${wide ? ' ag-panel--wide' : ''}`} aria-label="Agent">
      <header className="ag-panel__head">
        <div className="ag-panel__title">
          <s-icon type="magic" />
          <span>Agent</span>
        </div>
        <div className="ag-panel__tools">
          {items.length ? (
            <s-button variant="tertiary" icon="compose" accessibilityLabel="New conversation" disabled={busy || undefined} onClick={agent.reset} />
          ) : null}
          <s-button variant="tertiary" icon={wide ? 'minimize' : 'maximize'} accessibilityLabel={wide ? 'Narrower' : 'Wider'} onClick={onWide} />
          <s-button variant="tertiary" icon="x" accessibilityLabel="Close agent" onClick={onClose} />
        </div>
      </header>
      <div className="ag-context">
        <span className="ag-context__label">Working on</span>
        <span className="ag-context__value">{ctx.label || 'Whole app'}</span>
        <span className="ag-context__mode">
          <s-button variant="tertiary" disabled={busy || undefined} onClick={() => agent.setMode(MODES[(MODES.indexOf(agent.mode) + 1) % MODES.length])}>
            {MODE_LABEL[agent.mode]}
          </s-button>
        </span>
      </div>

      <div className="ag-log" ref={logRef}>
        {!items.length ? (
          <div className="ag-intro">
            <p>Ask about pricing, companies, contracts and order limits, or start from one of these. {MODE_INTRO[agent.mode]}</p>
            <Suggestions actions={ctx.suggestions} onPick={send} disabled={busy} />
          </div>
        ) : (
          items.map((it, i) => <AgentItem key={it.id} item={it} onUpdate={agent.updateItem} onUse={use} onPick={send} onReview={agent.setReviewing} busy={busy} fresh={i > lastUser} />)
        )}
        {busy ? (
          <div className="ag-msg ag-msg--agent ag-busy">
            <s-spinner size="base" accessibilityLabel="Working" />
            <span>Working…</span>
          </div>
        ) : null}
        {error ? (
          <div className="ag-msg ag-msg--error">
            {error}
            {agent.canRetry ? (
              <s-button variant="tertiary" onClick={agent.retry}>
                Try again
              </s-button>
            ) : null}
          </div>
        ) : null}
      </div>

      <footer className="ag-compose">
        {selection.length ? (
          <div className="ag-selection">
            {selection.map((s) => (
              <span key={`${s.kind}${s.id}`} className="ag-tag">
                {s.label}
                <button type="button" aria-label={`Remove ${s.label}`} onClick={() => setSelection((now) => now.filter((x) => x !== s))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="ag-compose__row">
          <textarea
            ref={inputRef}
            rows={2}
            value={text}
            placeholder={selection.length ? 'What should I do with these?' : 'Ask the agent…'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <s-button variant="primary" disabled={busy || !text.trim() || undefined} onClick={() => send()}>
            Send
          </s-button>
        </div>
      </footer>
    </aside>
  );
}
