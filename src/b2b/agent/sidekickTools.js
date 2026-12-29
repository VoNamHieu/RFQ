// The app's tools as Shopify Sidekick sees them (qs-b2b-portal's sidekick-agent
// extension declares them in tools.json; useSidekick.js registers their handlers on
// the app page). For Sidekick a change tool does the change at once — no proposal, no
// panel — so each prepare_* tool is offered as apply_*.
// Sidekick allows 20 tools an app and 1 KB of input schema a tool, so the most used
// small ones are declared one by one and the rest go through list_more_tools /
// run_more_tool.
import { TOOLS as DEFS } from '../../../api/_agent/definition.js';

// Panel-only tools (buttons and a confirm card): Sidekick asks in its own chat.
const PANEL_ONLY = ['confirm_company', 'suggest_next_actions'];
export const LIST_MORE = 'list_more_tools';
export const RUN_MORE = 'run_more_tool';

const sidekickName = (name) => name.replace(/^prepare_/, 'apply_');
// The definitions in Sidekick's words: apply_* names, and no "proposal".
function forSidekick(def) {
  const { show_merchant: _drop, ...properties } = def.input_schema.properties || {};
  const change = def.name.startsWith('prepare_');
  const description = change ? `Does it at once, changing the app’s data: ${def.description.replace(/^Prepare /, '').replace(/,? as a proposal/g, '')}` : def.description;
  const text = JSON.stringify({ description, input_schema: { ...def.input_schema, properties } }).replace(/prepare_/g, 'apply_');
  return { name: sidekickName(def.name), tool: def.name, ...JSON.parse(text) };
}
const ALL = DEFS.filter((d) => !PANEL_ONLY.includes(d.name)).map(forSidekick);
const byName = Object.fromEntries(ALL.map((d) => [d.name, d]));
// Sidekick's name → the app tool behind it.
export const toolOf = (name) => byName[name]?.tool || null;

export const DIRECT = [
  'find_companies',
  'find_shopify_companies',
  'get_company',
  'find_pricing',
  'get_pricing',
  'find_products',
  'explain_price',
  'find_order_limits',
  'check_cart',
  'find_contracts',
  'get_contract',
  'find_order_requests',
  'find_registrations',
  'apply_add_companies',
  'apply_pricing_removal',
  'apply_contract',
];
export const MORE = ALL.map((d) => d.name).filter((n) => !DIRECT.includes(n));

// What list_more_tools answers: every other tool in one line, or one tool's input.
export function describeMore(name) {
  if (!name) return { tools: MORE.map((n) => ({ name: n, description: byName[n].description })) };
  if (!MORE.includes(name)) return { error: `No tool "${name}". Tools: ${MORE.join(', ')}.` };
  return { name, description: byName[name].description, input_schema: byName[name].input_schema };
}

const short = (text) => (text.length <= 512 ? text : `${text.slice(0, 509)}...`);

// tools.json of the sidekick-agent extension (scripts/sidekick-tools.mjs writes it).
export function sidekickToolsJson() {
  const $schema = 'https://extensions.shopifycdn.com/shopifycloud/schemas/v1/tool.json';
  return [
    ...DIRECT.map((n) => ({ $schema, name: n, description: short(byName[n].description), inputSchema: byName[n].input_schema })),
    {
      $schema,
      name: LIST_MORE,
      description: short(`List the app's other tools (${MORE.join(', ')}), or with name, one tool's input schema. Call it with the name before run_more_tool.`),
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'A tool to get the input schema of.' } }, required: [] },
    },
    {
      $schema,
      name: RUN_MORE,
      description: 'Run one of the app’s other tools (see list_more_tools) with its input. find_* tools read; apply_* tools change the app’s data at once.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', enum: MORE }, input: { type: 'object', description: 'The tool’s input, as list_more_tools describes it.' } },
        required: ['name'],
      },
    },
  ];
}
