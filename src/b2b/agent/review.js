// The review of a run (the changes one answer of the agent made — useAgent.js).
// The rule for rejecting one change of a run:
//   1. The data goes back to what it was just before that change.
//   2. Each later change of the run that is still in force is made again on top, in
//      order, from what the agent asked for. Whatever it creates keeps the id it had,
//      so the changes after it still find it.
//   3. A later change that can't be made again, or comes out different (another title
//      or other "after" values), built on the rejected one: it is undone with it.
// It only works on the data exactly as the run left it (`run.after`).
import { buildProposal } from './proposals.js';
import { runAgentSteps } from '../store.jsx';

// What a change comes out as: the same again means it didn't build on a rejected one.
export const sigOf = (built) => `${built.title}|${(built.compare || []).map((c) => `${c.label}:${c.after}`).join('|')}`;

// The records a change created (those the app numbers itself).
const NUMBERED = ['policies', 'limits', 'agreements'];
export function createdIds(before, after) {
  return NUMBERED.flatMap((kind) => {
    const had = new Set((before[kind] || []).map((x) => x.id));
    return (after[kind] || []).filter((x) => !had.has(x.id)).map((x) => x.id);
  });
}

// `db` with the records just created (`made`) under the ids they had (`kept`), or null
// when an id is taken.
function withIds(db, base, made, kept) {
  if (made.length !== kept.length) return null;
  if (made.every((id, i) => id === kept[i])) return db;
  const taken = new Set(NUMBERED.flatMap((kind) => (base[kind] || []).map((x) => x.id)));
  if (kept.some((id) => taken.has(id)) || new Set(kept).size !== kept.length) return null;
  let text = JSON.stringify(db);
  // Through names no id has, so one swap can't run into the next.
  made.forEach((id, i) => {
    text = text.split(JSON.stringify(id)).join(JSON.stringify(`\u0000swap${i}`));
  });
  kept.forEach((id, i) => {
    text = text.split(JSON.stringify(`\u0000swap${i}`)).join(JSON.stringify(id));
  });
  return JSON.parse(text);
}

// The run without its change `k`: { tasks, db }, or null when it can't be rejected.
// tasks: [{ itemId, proposal, before, sig, created, rejected? }] — `rejected` is
// 'rejected' (by the merchant) or 'dependent' (undone with a rejected one).
export function rejectInRun(state, run, k) {
  if (!run || k < 0 || !run.tasks[k] || run.tasks[k].rejected || state.db !== run.after) return null;
  let cur = { ...state, db: run.tasks[k].before };
  const tasks = run.tasks.map((t, i) => {
    if (i < k || t.rejected) return t;
    if (i === k) return { ...t, rejected: 'rejected' };
    let db = null;
    try {
      const built = buildProposal(cur, t.proposal);
      if (!built.blocked && built.applySteps && sigOf(built) === t.sig) {
        const next = runAgentSteps(cur, built.applySteps);
        if (next.db !== cur.db) db = withIds(next.db, cur.db, createdIds(cur.db, next.db), t.created);
      }
    } catch {
      // It no longer builds: it needed the rejected change.
    }
    if (!db) return { ...t, rejected: 'dependent' };
    const before = cur.db;
    cur = { ...cur, db };
    return { ...t, before };
  });
  // As the store would take it (a rule of the app's may refuse the result).
  if (runAgentSteps(state, [{ type: 'AGENT_REVIEW', db: cur.db }]).db !== cur.db) return null;
  return { tasks, db: cur.db };
}
