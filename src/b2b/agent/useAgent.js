// The agent's conversation and its loop, run here in the browser: the merchant's
// message goes to /api/agent/ (which asks Claude), the tools Claude calls run on the
// app's current state (tools.js), their results go back, until Claude answers.
//
// `messages` is the conversation exactly as Claude returned it (thinking blocks
// included) — only ever appended to, never edited. `items` is what the panel shows.
// Both last for the browser tab's session, so moving between the app's pages keeps it.
//
// Three modes, the merchant's choice (the panel's Mode button, kept for this browser).
// Ask first: every change waits on its card for the merchant's Apply. Plan: Claude
// first lays out what it would do and changes nothing; once the merchant approves the
// plan, it carries it out as in Auto. Auto: the agent
// acts on its own: a change that can be undone is made as soon as Claude
// prepares it (its card shows it applied, with Undo), and Claude goes on to the next
// step. A change that can't be taken back, or one finished in an editor, waits on its
// card for the merchant (autonomy.js).
//
// Review: the changes one answer made are a run. After the answer a Review button opens
// them on one screen (ReviewScreen.jsx), each to approve or reject. Rejecting one puts
// the data back to before it and makes the later changes of the run again on top; a
// later change that no longer comes out the same (it built on the rejected one) is
// undone with it. Runs live in memory: after a reload, or once anything else changes
// the data, the review can only be read.
import { useCallback, useEffect, useRef, useState } from 'react';
import { runTool } from './tools.js';
import { buildProposal } from './proposals.js';
import { needsConfirm } from './autonomy.js';
import { runAgentSteps } from '../store.jsx';
import { sigOf, createdIds, rejectInRun } from './review.js';
import { agentContext, contextNote } from './context.js';

const KEY = 'qs-b2b-agent-v1';
const MODE_KEY = 'qs-b2b-agent-mode';
export const MODES = ['auto', 'plan', 'ask'];
function loadMode() {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    return MODES.includes(saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
}
// Tool rounds in one answer before it stops (a loop that never settles).
const MAX_ROUNDS = 14;
// Tools that end the answer: what they show waits for the merchant.
const WAITS = ['suggest_next_actions', 'confirm_company'];

function load() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (saved && Array.isArray(saved.messages) && Array.isArray(saved.items)) return saved;
  } catch {
    // Nothing saved, or unreadable: a new conversation.
  }
  return { messages: [], items: [] };
}

async function askAgent(messages) {
  const token = window.shopify?.idToken ? await window.shopify.idToken() : null;
  const res = await fetch('/api/agent/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ messages }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON (a gateway page): the status says enough.
  }
  if (!res.ok) throw new Error(body?.error || `The agent didn’t answer (${res.status}).`);
  return body;
}

// The conversation without the merchant's last message (and what followed it). Tool
// results sent along with that message stay: their calls are still in the conversation.
function withoutLastAsk(msgs) {
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (m.role !== 'user' || !Array.isArray(m.content) || !m.content.some((b) => b.type === 'text')) continue;
    const results = m.content.filter((b) => b.type === 'tool_result');
    return results.length ? [...msgs.slice(0, i), { role: 'user', content: results }] : msgs.slice(0, i);
  }
  return [];
}

let itemSeq = 0;
const newId = () => `i${Date.now().toString(36)}${(itemSeq += 1)}`;

// Until the app's state has taken a change in (tools read it right after).
const settled = (ref, before) =>
  new Promise((resolve) => {
    const started = Date.now();
    const check = () => (ref.current.db !== before || Date.now() - started > 1500 ? resolve() : setTimeout(check, 20));
    check();
  });

export function useAgent(state, dispatch) {
  const [convo, setConvo] = useState(load);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [mode, setModeState] = useState(loadMode);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const setMode = useCallback((next) => {
    setModeState(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Not kept: it lasts until the page reloads.
    }
  }, []);
  // Tools run on the state as it is when they're called, not when the turn began.
  const stateRef = useRef(state);
  stateRef.current = state;
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;
  const convoRef = useRef(convo);
  convoRef.current = convo;
  // What the merchant did with proposals since the last message (applied, undone,
  // opened in an editor), told to the agent with the next one.
  const events = useRef([]);

  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(convo));
    } catch {
      // Too big for the session's storage: it lasts until the page reloads.
    }
  }, [convo]);

  const commit = (next) => {
    convoRef.current = next;
    setConvo(next);
  };

  // The changes this answer has made so far (a run in the making), and the finished runs.
  const making = useRef([]);
  const [runs, setRuns] = useState({});
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const [reviewing, setReviewing] = useState(null);

  // A change Claude prepared: made at once when it can be undone, else left on its card
  // for the merchant. `told`: what Claude hears; `patch`: the card's state.
  const act = async (proposal, itemId) => {
    const now = stateRef.current;
    const built = buildProposal(now, proposal);
    const waits = (why) => ({ patch: {}, told: { applied: false, waits_for_merchant: why } });
    if (built.blocked) return waits('A check blocks it (see validation).');
    if (built.mode === 'editor' || !built.applySteps) return waits('It is finished in the app’s editor: the merchant opens it from the card and saves there.');
    if (needsConfirm(proposal) || built.remote) return waits('It can’t be taken back: the merchant applies it from the card.');
    const after = runAgentSteps(now, built.applySteps);
    if (after.db === now.db) return { patch: {}, told: { applied: false, note: after.toast || 'Nothing changed.' } };
    dispatchRef.current({ type: 'AGENT_RUN', id: itemId, steps: built.applySteps });
    await settled(stateRef, now.db);
    const snapshot = { title: built.title, subtitle: built.subtitle, compare: built.compare, impact: built.impact ? { ...built.impact, rows: built.impact.rows } : null, undoable: true };
    making.current.push({ itemId, proposal, before: now.db, sig: sigOf(built), created: createdIds(now.db, after.db) });
    return { patch: { status: 'applied', snapshot }, told: { applied: true } };
  };

  // Ask until Claude answers, running the tools it calls.
  const loop = useCallback(async () => {
    setBusy(true);
    setError(null);
    making.current = [];
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const res = await askAgent(convoRef.current.messages);
        if (res.stop_reason === 'refusal') {
          // Declined: that message is taken back so the conversation can go on.
          commit({ messages: withoutLastAsk(convoRef.current.messages), items: [...convoRef.current.items, { id: newId(), role: 'error', text: 'The agent can’t help with that request. Try asking another way.' }] });
          return;
        }
        const content = res.content || [];
        const shown = [];
        content.forEach((b) => {
          if (b.type === 'text' && b.text.trim()) shown.push({ id: newId(), role: 'assistant', text: b.text });
        });
        const calls = content.filter((b) => b.type === 'tool_use');
        const results = [];
        // One after another: each runs on the data the one before it left.
        for (const b of calls) {
          const r = runTool(stateRef.current, b.name, b.input);
          const item = r.ui ? { id: newId(), role: 'tool', tool: b.name, ui: r.ui } : null;
          let told = r.content;
          if (!r.isError && r.ui?.type === 'proposal' && modeRef.current !== 'ask') {
            const made = await act(r.ui.proposal, item.id);
            Object.assign(item, made.patch);
            told = JSON.stringify({ ...JSON.parse(r.content), ...made.told });
          }
          if (item) shown.push(item);
          results.push({ type: 'tool_result', tool_use_id: b.id, content: told, ...(r.isError ? { is_error: true } : {}) });
        }
        const messages = [...convoRef.current.messages, { role: 'assistant', content }];
        if (results.length) messages.push({ role: 'user', content: results });
        commit({ messages, items: [...convoRef.current.items, ...shown] });
        // Only next steps or a question to confirm were shown: the answer is done, and
        // it waits for the merchant. Their results go along with the next message.
        if (calls.length && calls.every((b) => WAITS.includes(b.name))) return;
        if (res.stop_reason === 'tool_use' && results.length) continue;
        if (res.stop_reason === 'pause_turn') continue;
        if (res.stop_reason === 'max_tokens') setError('The answer was cut off. Ask it to go on.');
        return;
      }
      setError('The agent took too many steps. Ask again, more narrowly.');
    } catch (e) {
      setError(e.message || 'The agent didn’t answer.');
    } finally {
      // What this answer changed, to review in one place.
      const tasks = making.current;
      making.current = [];
      if (tasks.length) {
        const runId = newId();
        setRuns((now) => ({ ...now, [runId]: { tasks, after: stateRef.current.db } }));
        commit({ ...convoRef.current, items: [...convoRef.current.items, { id: newId(), role: 'tool', tool: 'review', ui: { type: 'review', runId, taskIds: tasks.map((t) => t.itemId) } }] });
      }
      setBusy(false);
    }
  }, []);

  const send = useCallback(
    (text, selection = []) => {
      const t = String(text || '').trim();
      if (!t || busy) return;
      const ctx = agentContext(stateRef.current);
      const note = contextNote(stateRef.current, ctx, { selection, events: events.current, mode: modeRef.current });
      events.current = [];
      const msgs = convoRef.current.messages;
      // A tool_result turn left by an answer that didn't finish: the message joins it.
      const last = msgs[msgs.length - 1];
      const content = [{ type: 'text', text: `${note}\n\n${t}` }];
      const messages = last?.role === 'user' ? [...msgs.slice(0, -1), { role: 'user', content: [...(Array.isArray(last.content) ? last.content : [{ type: 'text', text: last.content }]), ...content] }] : [...msgs, { role: 'user', content }];
      commit({ messages, items: [...convoRef.current.items, { id: newId(), role: 'user', text: t, selection }] });
      loop();
    },
    [busy, loop],
  );

  // After an error, ask again from where it stopped (the last message is the merchant's
  // or the tools' results).
  const retry = useCallback(() => {
    const msgs = convoRef.current.messages;
    if (!busy && msgs.length && msgs[msgs.length - 1].role === 'user') loop();
  }, [busy, loop]);

  const reset = useCallback(() => {
    events.current = [];
    setError(null);
    commit({ messages: [], items: [] });
  }, []);

  // A proposal's edits and outcome, kept on its item (`patch`), and what the agent hears.
  const updateItem = useCallback((id, patch, event) => {
    if (event) events.current.push(event);
    commit({ ...convoRef.current, items: convoRef.current.items.map((it) => (it.id === id ? { ...it, ...patch } : it)) });
  }, []);

  // Review: a change kept as it is.
  const approve = useCallback((itemId) => {
    commit({ ...convoRef.current, items: convoRef.current.items.map((it) => (it.id === itemId ? { ...it, review: 'approved' } : it)) });
  }, []);
  // Review: a change rejected (the rule: review.js). False when it can't be done.
  const reject = useCallback((runId, itemId) => {
    const run = runsRef.current[runId];
    const now = stateRef.current;
    const out = rejectInRun(now, run, run ? run.tasks.findIndex((t) => t.itemId === itemId) : -1);
    if (!out) return false;
    const { tasks } = out;
    const cur = { db: out.db };
    const step = { type: 'AGENT_REVIEW', db: out.db };
    dispatchRef.current(step);
    setRuns((all) => ({ ...all, [runId]: { tasks, after: cur.db } }));
    const gone = tasks.filter((t, i) => t.rejected && !run.tasks[i].rejected);
    const titleOf = (id) => convoRef.current.items.find((it) => it.id === id)?.snapshot?.title || id;
    gone.forEach((t) => events.current.push(`In the review, ${t.rejected === 'dependent' ? 'undone because it built on a rejected change' : 'rejected and undone'}: “${titleOf(t.itemId)}” (proposal ${t.proposal.id}).`));
    commit({ ...convoRef.current, items: convoRef.current.items.map((it) => (gone.some((t) => t.itemId === it.id) ? { ...it, status: 'undone', review: gone.find((t) => t.itemId === it.id).rejected } : it)) });
    return true;
  }, []);

  return { items: convo.items, busy, error, send, retry, reset, updateItem, mode, setMode, runs, reviewing, setReviewing, approve, reject, canRetry: !busy && !!error && convo.messages.at(-1)?.role === 'user' };
}
