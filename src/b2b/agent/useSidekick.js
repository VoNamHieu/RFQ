// Shopify Sidekick working the app on its own, without the in-app agent or its panel:
// while the app page is open, Sidekick calls the app's tools (App Bridge's
// shopify.tools). A find_* / get_* tool answers it; an apply_* tool makes the change at
// once with the app's own actions and answers with what changed. Changes that the app
// finishes in an editor (contracts, the registration form) open that editor filled in.
// A change that can't be taken back waits for the merchant in the app's own dialog
// (SidekickConfirm.jsx): it happens only when they confirm there.
import { useCallback, useEffect, useRef, useState } from 'react';
import { runTool } from './tools.js';
import { buildProposal } from './proposals.js';
import { runAgentSteps } from '../store.jsx';
import { reviewRequest } from '../live/shopifyLive.js';
import { needsConfirm } from './autonomy.js';
import { DIRECT, MORE, LIST_MORE, RUN_MORE, describeMore, toolOf } from './sidekickTools.js';

// Sidekick drops an answer over about 4,000 tokens.
const MAX_CHARS = 14000;

// Runs a built change with the app's own actions. Returns { error } or the result.
async function execute(now, send, proposal, built) {
  const after = runAgentSteps(now, built.applySteps);
  if (after.db === now.db) return { error: after.toast || 'Nothing changed.' };
  if (built.remote?.kind === 'order_review') {
    try {
      await reviewRequest(built.remote.order, built.remote.approve, built.remote.message);
    } catch (e) {
      return { error: `Shopify didn’t take it: ${e.message}` };
    }
  }
  send({ type: 'AGENT_RUN', id: proposal.id, steps: built.applySteps });
  return { done: true };
}

export function useSidekick(state, dispatch) {
  const live = useRef({});
  live.current = { state, dispatch };
  // The change waiting for the merchant in the confirm dialog.
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const cancel = useCallback(() => setPending(null), []);
  const confirm = useCallback(async () => {
    const proposal = pending;
    if (!proposal) return;
    const { state: now, dispatch: send } = live.current;
    setBusy(true);
    let result;
    try {
      const built = buildProposal(now, proposal);
      result = built.blocked ? { error: built.validation.find((v) => v.tone === 'critical')?.text } : await execute(now, send, proposal, built);
    } catch (e) {
      result = { error: e.message };
    }
    setBusy(false);
    setPending(null);
    if (result.error) send({ type: 'TOAST', message: result.error });
  }, [pending]);

  useEffect(() => {
    const api = window.shopify?.tools;
    if (!api?.register) return undefined;
    // A change: built from the input (the same checks the app's screens make), then run.
    const change = async (proposal) => {
      const { state: now, dispatch: send } = live.current;
      const built = buildProposal(now, proposal);
      const notes = built.validation.filter((v) => v.tone !== 'critical').map((v) => v.text);
      if (built.blocked) return { error: built.validation.filter((v) => v.tone === 'critical').map((v) => v.text).join(' ') };
      if (built.mode === 'editor' || !built.applySteps) {
        send({ type: 'AGENT_RUN', open: true, steps: built.editorSteps, toast: 'Opened in the editor. Nothing is saved yet' });
        return { done: false, opened_editor: true, title: built.title, note: 'The app’s editor is open, filled in. Nothing is saved yet: the merchant saves it there.' };
      }
      const what = {
        title: built.title,
        changes: (built.compare || []).map((c) => ({ what: c.label, before: c.before, after: c.after })),
        impact: built.impactText,
        ...(notes.length ? { notes } : {}),
      };
      if (needsConfirm(proposal)) {
        setPending(proposal);
        return { done: false, waiting_for_merchant: true, ...what, note: 'It can’t be taken back, so the app is asking the merchant to confirm in a dialog. It happens only when they click Confirm there: tell them to confirm in the app. Don’t say it is done.' };
      }
      const result = await execute(now, send, proposal, built);
      if (result.error) return result;
      return { done: true, ...what };
    };
    const run = async (name, input) => {
      const tool = toolOf(name);
      if (!tool) return describeMore(name || '?');
      const r = runTool(live.current.state, tool, input || {});
      if (r.isError) return { error: r.content };
      if (r.ui?.type === 'proposal') {
        try {
          return await change(r.ui.proposal);
        } catch (e) {
          return { error: e.message };
        }
      }
      return r.content.length > MAX_CHARS ? { truncated: true, note: 'Too long: search more narrowly.', result: r.content.slice(0, MAX_CHARS) } : JSON.parse(r.content);
    };
    const offs = [];
    // A tool Shopify refuses (not in the released extension yet) must not stop the app.
    const add = (name, handler) => {
      try {
        offs.push(api.register(name, handler));
      } catch {
        // Left out.
      }
    };
    DIRECT.forEach((name) => add(name, (input) => run(name, input)));
    add(LIST_MORE, async (input) => describeMore(input?.name));
    add(RUN_MORE, async (input) => (MORE.includes(input?.name) ? run(input.name, input.input) : describeMore(input?.name || '?')));
    return () =>
      offs.forEach((off) => {
        try {
          if (typeof off === 'function') off();
        } catch {
          // Already gone.
        }
      });
  }, []);

  return { pending, busy, confirm, cancel };
}
