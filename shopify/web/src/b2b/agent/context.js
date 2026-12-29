// What the merchant has open, for the agent: the screen and its object (company,
// location, pricing, contract, order limit), as a chip in the panel, a note to the
// model each turn, and the use cases worth suggesting there.
import { TODAY } from '../pricing.js';

const companyOf = (state, id = state.selectedCompany) => (state.db.companies || []).find((c) => c.id === id) || null;

// { kind, label, text, suggestions: [{ label, prompt }] }
export function agentContext(state) {
  const db = state.db;
  // Editors open on top of a screen come first: they're what the merchant is on.
  if (state.agreementEditor?.draft) {
    const d = state.agreementEditor.draft;
    const c = companyOf(state, d.companyId);
    const name = `${d.number}${d.name ? ` · ${d.name}` : ''}`;
    return {
      kind: 'contract',
      label: `Contract ${name}${c ? ` · ${c.name}` : ''}`,
      text: `Contract editor open on ${d.id ? `contract id ${d.id}` : 'a new contract'} (${name}${c ? `, company ${c.name} id ${c.id}` : ''}).`,
      suggestions: [
        d.id && { label: 'Explain this contract', prompt: `Explain contract ${d.number}: its terms, where and when it applies, and anything waiting on it.` },
        c && { label: 'Same terms for another company', prompt: `Prepare a contract like ${d.number} for another company.` },
      ].filter(Boolean),
    };
  }
  if (state.builder) {
    const b = state.builder;
    return {
      kind: 'pricing',
      label: `Pricing ${b.name || 'New pricing'}`,
      text: `Pricing editor open on ${b.id ? `pricing id ${b.id}` : 'a new pricing'} (“${b.name || 'New pricing'}”).`,
      suggestions: b.id
        ? [
            { label: 'Who has this pricing?', prompt: `Who has the pricing “${b.name}” and what does it do?` },
            { label: 'Change its discount', prompt: `I want to change the discount of “${b.name}”.` },
            { label: 'Copy it for a company', prompt: `Use “${b.name}” for another company.` },
          ]
        : [],
    };
  }
  if (state.limitEditor?.draft) {
    const l = state.limitEditor.draft;
    return {
      kind: 'limit',
      label: `Order limit ${l.name || 'New limit'}`,
      text: `Order limit editor open on ${l.id ? `limit id ${l.id}` : 'a new limit'} (“${l.name || 'New limit'}”).`,
      suggestions: l.id ? [{ label: 'Where does it apply?', prompt: `Where does the order limit “${l.name}” apply, and does another limit replace it anywhere?` }] : [],
    };
  }
  const c = companyOf(state);
  if (state.view === 'location' && c) {
    const l = (c.locations || []).find((x) => x.id === state.selectedLocation);
    if (l) {
      const where = `${l.name} · ${c.name}`;
      return {
        kind: 'location',
        label: where,
        text: `Location page open: ${l.name} (location id ${l.id}) of company ${c.name} (id ${c.id}).`,
        suggestions: [
          { label: 'What pricing applies here?', prompt: `What pricing applies at ${where}, and in what order?` },
          { label: 'Why this price?', prompt: `A buyer at ${where} gets a price they didn't expect. Help me find out why.` },
          { label: 'Why can’t they check out?', prompt: `A buyer at ${where} can't check out. Help me find out why.` },
        ],
      };
    }
  }
  if (['company', 'quote', 'order'].includes(state.view) && c) {
    return {
      kind: 'company',
      label: c.name,
      text: `Company page open: ${c.name} (id ${c.id}).`,
      suggestions: [
        { label: 'What pricing does it get?', prompt: `What pricing does ${c.name} get at each location?` },
        { label: 'Same pricing for another company', prompt: `Use ${c.name}'s pricing for another company.` },
        { label: 'Contract from its terms', prompt: `Prepare a contract for ${c.name} from the pricing and order limits it has now.` },
      ],
    };
  }
  const screen =
    {
      pricing: 'Pricing list',
      terms: 'Orders & rules (contracts, order limits)',
      agreements: 'Contracts',
      limits: 'Order limits',
      customers: 'B2B companies list',
    }[state.view] || null;
  return {
    kind: 'app',
    label: null,
    text: screen ? `${screen} screen open.` : 'No company, pricing or contract open.',
    suggestions: [
      { label: 'Change a company’s pricing', prompt: 'Show me the pricing a company gets, so I can change a discount.' },
      { label: 'Copy pricing to a company', prompt: 'I want to give one company the same pricing as another.' },
      { label: 'Build a contract', prompt: 'Help me put together a contract from pricing and order limits we already have.' },
      { label: 'Why this price / no checkout?', prompt: 'A buyer gets an unexpected price or can’t check out. Help me find out why.' },
    ],
  };
}

// The note sent to the model with the merchant's message.
export function contextNote(state, ctx, { selection, events, mode } = {}) {
  const lines = [`Today: ${TODAY}.`, `Mode: ${['ask', 'plan'].includes(mode) ? mode : 'auto'}.`, ctx.text];
  if (selection?.length) lines.push(`Merchant selected: ${selection.map((x) => `${x.label} (${x.kind} id ${x.id})`).join('; ')}.`);
  if (events?.length) lines.push(...events.map((e) => `Merchant action: ${e}`));
  return `<app_context>\n${lines.join('\n')}\n</app_context>`;
}
