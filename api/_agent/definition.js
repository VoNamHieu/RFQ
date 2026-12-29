// The agent's tools, as the front end reads them (src/b2b/agent/sidekickTools.js). The
// agent's instructions and its endpoint (api/agent.js) are the backend's: not in this repo.
//
// The tools run in the merchant's browser, on the store's data the app has loaded
// (src/b2b/agent/tools.js): each result is shown there as an interactive table, card
// or proposal, and comes back here as a tool_result.

const id = (description) => ({ type: 'string', description });
const ids = (description) => ({ type: 'array', items: { type: 'string' }, description });
const adjustment = {
  type: 'object',
  description: 'A price adjustment.',
  properties: {
    rule: { type: 'string', enum: ['decrease', 'increase', 'set', 'keep'], description: 'decrease = discount, increase = raise, set = fixed price, keep = Shopify price.' },
    value_type: { type: 'string', enum: ['percentage', 'amount'] },
    value: { type: 'number' },
  },
  required: ['rule', 'value_type', 'value'],
  additionalProperties: false,
};

const date = (description) => ({ type: ['string', 'null'], description: `YYYY-MM-DD${description ? `. ${description}` : ''}` });
const products = {
  type: 'object',
  description: 'Which products: all of them, chosen products (SKU or title), or collections (by name).',
  properties: {
    type: { type: 'string', enum: ['all', 'products', 'collections'] },
    products: ids('type products: SKUs or titles.'),
    collections: ids('type collections: collection names.'),
  },
  required: ['type'],
  additionalProperties: false,
};
const quantityBreaks = {
  type: 'array',
  description: 'Quantity breaks in order, e.g. 1–9 0%, 10–49 5%, 50+ 10% (to null = and up). Each is a discount off the price.',
  items: {
    type: 'object',
    properties: { from: { type: 'integer', minimum: 1 }, to: { type: ['integer', 'null'] }, value_type: { type: 'string', enum: ['percentage', 'amount'] }, value: { type: 'number' } },
    required: ['from', 'to', 'value_type', 'value'],
    additionalProperties: false,
  },
};
const newRules = {
  type: 'array',
  description: 'Conditional rules (base pricing): products matching applies_to get this adjustment instead of the default. The first matching rule wins.',
  items: {
    type: 'object',
    properties: {
      applies_to: {
        type: 'object',
        properties: { field: { type: 'string', enum: ['all', 'collection', 'vendor', 'tag', 'productType'] }, values: ids('Collection names, vendors, tags or product types.') },
        required: ['field'],
        additionalProperties: false,
      },
      ...adjustment.properties,
    },
    required: ['applies_to', 'rule', 'value_type', 'value'],
    additionalProperties: false,
  },
};
const address = {
  type: 'object',
  description: 'Only the parts to change.',
  properties: Object.fromEntries(['first_name', 'last_name', 'company', 'address1', 'address2', 'city', 'postal', 'country', 'phone'].map((k) => [k, { type: 'string', ...(k === 'country' ? { description: 'Two-letter code, e.g. VN.' } : {}) }])),
  additionalProperties: false,
};
const setting = (description) => ({ type: ['number', 'null'], description });
const productRules = {
  type: 'array',
  description: 'Product limit rules: which products, and their minimum, maximum and pack size (null = not set).',
  items: {
    type: 'object',
    properties: { products, min: setting('Minimum quantity.'), max: setting('Maximum quantity.'), increment: setting('Pack size: buy in multiples of it.') },
    required: ['products'],
    additionalProperties: false,
  },
};
const limitSettings = {
  name: { type: 'string' },
  status: { type: 'string', enum: ['Active', 'Inactive'] },
  max_action: { type: 'string', enum: ['block', 'review'], description: 'Over a maximum: block checkout, or send the order to the merchant for review.' },
  period: { type: 'string', enum: ['order', 'week', 'month'], description: 'Order limits: the maximum order value counts each order, or every order in a week or month.' },
  min_value: setting('Order limits: minimum order value. null removes it.'),
  max_value: setting('Order limits: maximum order value.'),
  min_qty: setting('Order limits: minimum total quantity.'),
  max_qty: setting('Order limits: maximum total quantity.'),
  product_rules: { ...productRules, description: `${productRules.description} Replaces all its rules.` },
  applies_to: {
    type: 'object',
    description: 'Who it applies to: store-wide, or these companies (all their locations) and/or single locations.',
    properties: {
      store_wide: { type: 'boolean' },
      company_ids: ids('Companies.'),
      locations: { type: 'array', items: { type: 'object', properties: { company_id: { type: 'string' }, location_id: { type: 'string' } }, required: ['company_id', 'location_id'], additionalProperties: false } },
    },
    additionalProperties: false,
  },
  message: { type: 'string', description: 'Shown to buyers when the limit stops them.' },
  start_date: date('null = from now.'),
  end_date: date('null = no end.'),
};

const TOOL_LIST = [
  {
    name: 'find_companies',
    description: 'List the companies in the app (optionally filtered), with their locations, pricing status and contracts. The query also matches a contact’s (buyer’s) name or email.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Part of a company or location name, or a contact’s name or email.' } }, additionalProperties: false },
  },
  {
    name: 'find_shopify_companies',
    description:
      'Find companies in the store’s Shopify that are not in the app yet, or have locations not in the app yet, with those locations and the company’s contacts (buyers). include_added also lists the ones fully in the app.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of a company or location name, or a contact’s name or email.' },
        include_added: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_company',
    description: "One company: its locations, which pricing each location gets (the company's list or its own), its contracts and the order limits in force at each location.",
    input_schema: { type: 'object', properties: { company_id: id('Company id from find_companies.') }, required: ['company_id'], additionalProperties: false },
  },
  {
    name: 'find_pricing',
    description:
      'List pricing. With company_id (and optionally location_id): the pricing that applies there, in the order it is resolved, with where each comes from (contract, company or location list). Without: the pricing library, optionally filtered by name or kind.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of a pricing name.' },
        company_id: { type: 'string' },
        location_id: { type: 'string' },
        kind: { type: 'string', enum: ['base', 'quantity'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_pricing',
    description: 'One pricing in full: adjustment, conditional rules, fixed variant prices, quantity breaks, products it covers, dates, status, and who has it (companies, locations, contracts).',
    input_schema: { type: 'object', properties: { pricing_id: { type: 'string' } }, required: ['pricing_id'], additionalProperties: false },
  },
  {
    name: 'find_products',
    description: "Find products by title, SKU, vendor, type or tag, with their variants (variant ids) and Shopify prices.",
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
  },
  {
    name: 'explain_price',
    description:
      'Explain the price a location of a company pays for a product (each variant): the price, which pricing and which part of it decided it, and why every other pricing there did not (inactive, out of dates, not covering the product, lower in order). Also says if the location cannot buy the product (catalog).',
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_id: { type: 'string', description: "Omit for a company without locations; otherwise required to be exact." },
        product: { type: 'string', description: 'SKU, variant id, or part of the product title.' },
      },
      required: ['company_id', 'product'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_order_limits',
    description:
      'List order limits. With company_id and location_id: the limits that reach that location, which one wins for each setting and which are replaced. Otherwise: all limits (optionally by name or company).',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string' }, company_id: { type: 'string' }, location_id: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'check_cart',
    description:
      "Check a cart for a location against the order limits in force there (as the storefront cart and checkout do): what blocks checkout, what goes for review, and which limit causes it. Uses the buyer's prices and what the location already ordered this week and month.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_id: { type: 'string' },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: { product: { type: 'string', description: 'SKU, variant id or title.' }, quantity: { type: 'integer', minimum: 1 } },
            required: ['product', 'quantity'],
            additionalProperties: false,
          },
        },
      },
      required: ['company_id', 'location_id', 'lines'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_contracts',
    description: 'List contracts, optionally for one company or with one status, with their dates, locations and terms.',
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        status: { type: 'string', enum: ['Draft', 'Proposed', 'Scheduled', 'Active', 'Expired', 'Ended', 'Cancelled', 'Declined'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_contract',
    description: "One contract in full: status, dates, locations, buyer approval, its pricing and limits, versions, and anything waiting on its buyers or the merchant.",
    input_schema: { type: 'object', properties: { contract_id: id('Contract id (not its CT number).') }, required: ['contract_id'], additionalProperties: false },
  },
  {
    name: 'prepare_pricing_change',
    description:
      "Prepare a change to an existing pricing (adjustment, rules, variant prices, quantity breaks, products, dates, name, priority, status), as a proposal the merchant previews (before/after prices, who is affected, validation) and applies. apply_to 'everyone' changes the pricing for everyone who has it; 'company' changes it for one company (and optionally only some of its locations) — if others also have it, the app makes a copy for that company. A contract's pricing can only be opened in its contract editor.",
    input_schema: {
      type: 'object',
      properties: {
        pricing_id: { type: 'string' },
        apply_to: { type: 'string', enum: ['everyone', 'company'] },
        company_id: { type: 'string', description: "Required with apply_to 'company'." },
        location_ids: ids("With apply_to 'company': only these locations get the changed pricing. Omit for all of them."),
        changes: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            priority: { type: 'integer', minimum: 0, maximum: 99 },
            status: { type: 'string', enum: ['Active', 'Inactive'] },
            adjustment: { ...adjustment, description: "The pricing's default adjustment (base pricing)." },
            rule_values: {
              type: 'array',
              description: 'New values for existing conditional rules, by their number (1 = first rule).',
              items: { type: 'object', properties: { rule_number: { type: 'integer', minimum: 1 }, ...adjustment.properties }, required: ['rule_number', 'value'], additionalProperties: false },
            },
            variant_prices: {
              type: 'array',
              description: 'Fixed adjustments for single variants (base pricing).',
              items: { type: 'object', properties: { variant_id: { type: 'string' }, ...adjustment.properties }, required: ['variant_id', 'rule', 'value_type', 'value'], additionalProperties: false },
            },
            delete_rule_numbers: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'Conditional rules to delete, by their current number.' },
            rule_order: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'The current numbers of the rules kept, in their new order.' },
            add_rules: { ...newRules, description: 'New conditional rules, added after the others.' },
            products: { ...products, description: 'The products it covers.' },
            quantity_breaks: { ...quantityBreaks, description: `${quantityBreaks.description} Replaces all its breaks (quantity pricing).` },
            start_date: date('null = from now.'),
            end_date: date('null = no end.'),
          },
          additionalProperties: false,
        },
      },
      required: ['pricing_id', 'apply_to', 'changes'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_pricing_for_company',
    description:
      "Prepare giving existing pricing to a company (or some of its locations), as a proposal. mode 'assign' gives the same pricing (shared); mode 'copy' makes an independent copy of each, optionally with a new adjustment. Contract pricing can only be copied.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string', description: 'The company that gets the pricing.' },
        location_ids: ids('Only these locations. Omit for all of them (and locations added later).'),
        pricing_ids: ids('The pricing to give.'),
        mode: { type: 'string', enum: ['assign', 'copy'] },
        copy_adjustment: { ...adjustment, description: "mode 'copy': a new default adjustment for the copies." },
        copy_name: { type: 'string', description: "mode 'copy' with one pricing: the copy's name." },
      },
      required: ['company_id', 'pricing_ids', 'mode'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_pricing_removal',
    description:
      "Prepare taking pricing off a company (its list, every location's own list, and locations added later) or off some of its locations, as a proposal. The pricing itself isn't changed and others who have it keep it. Pricing an Active contract gives can't be removed here, only through the contract.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_ids: ids('Only these locations. Omit for the whole company.'),
        pricing_ids: ids('The pricing to remove.'),
      },
      required: ['company_id', 'pricing_ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_add_companies',
    description:
      "Prepare bringing companies that exist in Shopify into the app, as a proposal (the app's Add company): each with its locations not in the app yet and the contacts at them. A company already in the app gets its missing locations.",
    input_schema: {
      type: 'object',
      properties: {
        shopify_company_ids: ids('Ids from find_shopify_companies.'),
        exclude_location_ids: ids('Locations to leave out (ids from find_shopify_companies). Omit to add all.'),
        auto_add_locations: { type: 'boolean', description: 'Locations created on these companies in Shopify later join them in the app too. Default true.' },
      },
      required: ['shopify_company_ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_contract',
    description:
      "Prepare a new contract for a company from existing pricing and order limits (each goes in as the contract's own copy). The merchant reviews it in the app's contract editor and saves, sends it to the buyers or activates it there.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_ids: ids('Only these locations. Omit for all of them.'),
        name: { type: 'string' },
        start_date: { type: 'string', description: 'YYYY-MM-DD. Omit for the earliest date it can start.' },
        end_date: { type: 'string', description: 'YYYY-MM-DD. Omit for no end date.' },
        buyer_must_approve: { type: 'boolean' },
        base_pricing_ids: ids('Base pricing to include.'),
        quantity_pricing_ids: ids('Quantity pricing to include.'),
        limit_ids: ids('Order limits to include.'),
      },
      required: ['company_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_limit_change',
    description:
      "Prepare a change to an existing order or product limit (on/off, values or quantities, product rules, who it applies to, week/month, dates, name, message, block or review), as a proposal. A contract's limit can only be opened in its contract editor.",
    input_schema: {
      type: 'object',
      properties: {
        limit_id: { type: 'string' },
        changes: {
          type: 'object',
          properties: {
            ...limitSettings,
            product_rule_values: {
              type: 'array',
              description: 'Product limits: new quantities for existing rules, by their number (1 = first).',
              items: { type: 'object', properties: { rule_number: { type: 'integer', minimum: 1 }, min: setting(), max: setting(), increment: setting() }, required: ['rule_number'], additionalProperties: false },
            },
          },
          additionalProperties: false,
        },
      },
      required: ['limit_id', 'changes'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_new_pricing',
    description:
      'Prepare a new pricing, as a proposal: base (an adjustment, optional conditional rules) or quantity (quantity breaks), on all products, chosen products or collections, with optional dates. For a company (or some of its locations) it goes to them; without company_id it is made in the pricing library for nobody yet.',
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string', description: 'Omit to make it in the pricing library only.' },
        location_ids: ids('Only these locations. Omit for all of them (and locations added later).'),
        kind: { type: 'string', enum: ['base', 'quantity'], description: 'Default base.' },
        name: { type: 'string', description: 'Omit for a name made from the company and the adjustment.' },
        adjustment: { ...adjustment, description: 'Base pricing: its default adjustment.' },
        rules: newRules,
        quantity_breaks: { ...quantityBreaks, description: `Quantity pricing. ${quantityBreaks.description}` },
        products: { ...products, description: 'The products it covers. Omit for all.' },
        priority: { type: 'integer', description: 'Lower applies first. Omit for the app’s default for a new pricing.' },
        start_date: date(),
        end_date: date(),
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_new_limit',
    description: 'Prepare a new order limit (order value or quantity minimum/maximum) or product limit (per-product minimum, maximum, pack size), as a proposal. Omit applies_to for store-wide.',
    input_schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['order', 'product'] }, ...limitSettings },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_limit_delete',
    description: "Prepare deleting order limits for good, as a proposal (turning one off keeps it). A contract's limits go only through the contract.",
    input_schema: { type: 'object', properties: { limit_ids: ids('Limits to delete.') }, required: ['limit_ids'], additionalProperties: false },
  },
  {
    name: 'prepare_pricing_delete',
    description: "Prepare deleting pricing for good, as a proposal: it comes off every company and location that has it. To take it off one company use prepare_pricing_removal; to stop it but keep it, set its status Inactive. A contract's pricing goes only through the contract.",
    input_schema: { type: 'object', properties: { pricing_ids: ids('Pricing to delete.') }, required: ['pricing_ids'], additionalProperties: false },
  },
  {
    name: 'prepare_pricing_assign_many',
    description: 'Prepare giving one existing pricing (shared, not a copy) to several companies (all their locations) and/or single locations at once, as a proposal.',
    input_schema: {
      type: 'object',
      properties: {
        pricing_id: { type: 'string' },
        company_ids: ids('Companies that get it on all their locations.'),
        locations: { type: 'array', items: { type: 'object', properties: { company_id: { type: 'string' }, location_id: { type: 'string' } }, required: ['company_id', 'location_id'], additionalProperties: false } },
      },
      required: ['pricing_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_default_pricing',
    description: "Prepare setting the store's default pricing (Settings), as a proposal: audience b2b = companies and locations with no pricing of their own (a B2B base pricing); d2c = signed-in customers outside a company (a customer pricing). pricing_id null clears it.",
    input_schema: {
      type: 'object',
      properties: { audience: { type: 'string', enum: ['b2b', 'd2c'] }, pricing_id: { type: ['string', 'null'] } },
      required: ['audience', 'pricing_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_company_settings',
    description: "Prepare a company's switches, as a proposal: whether locations created on it in Shopify later join it in the app (auto_add_locations), and whether locations added later get each of its pricing (later_locations).",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        auto_add_locations: { type: 'boolean' },
        later_locations: { type: 'array', items: { type: 'object', properties: { pricing_id: { type: 'string' }, on: { type: 'boolean' } }, required: ['pricing_id', 'on'], additionalProperties: false } },
      },
      required: ['company_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_pricing_from_quotes',
    description: "Prepare pricing from a company's Deal Closed quotes (Build from quotes), as a proposal: the latest quoted price per product, from all its locations or one, either as a new pricing on just those products (into 'new') or added into one of its base pricing.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_id: { type: 'string', description: "Only this location's quotes. Omit for all." },
        into: { type: 'string', description: "'new', or a base pricing id. Default new." },
        exclude_skus: ids('Products to leave out.'),
        prices: { type: 'array', description: 'Prices other than the quoted ones.', items: { type: 'object', properties: { sku: { type: 'string' }, price: { type: 'number' } }, required: ['sku', 'price'], additionalProperties: false } },
      },
      required: ['company_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_contract_edit',
    description:
      "Prepare a change to an existing contract (name, dates, locations, Buyer must approve, pricing and limits added as its own copies or taken out), opened in the contract editor for the merchant to save as a new version, send to the buyers or activate. Term ids come from get_contract (term_ids).",
    input_schema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        name: { type: 'string' },
        start_date: date(),
        end_date: date('null = no end.'),
        buyer_must_approve: { type: 'boolean' },
        location_ids: ids('Its locations. Empty for all of them.'),
        add_base_pricing_ids: ids('Base pricing to add (as its own copies).'),
        add_quantity_pricing_ids: ids('Quantity pricing to add.'),
        add_limit_ids: ids('Order limits to add.'),
        remove_term_ids: ids('Its own pricing or limits to take out (term_ids from get_contract).'),
      },
      required: ['contract_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_contract_action',
    description:
      "Prepare one of a contract's lifecycle actions, as a proposal: end (or cancel a Scheduled one not approved by buyers), request_end (one saved with Buyer must approve: ask its buyers, with a message), withdraw_end_request, withdraw_proposal (a Proposed one back to Draft), withdraw_version (a new version waiting for buyers), extend (new end date; one with Buyer must approve goes to them), cancel (at the buyers' request), delete (Draft or Cancelled), decline_changes and decline_cancellation (turn down the buyers' request, with a message).",
    input_schema: {
      type: 'object',
      properties: {
        contract_id: { type: 'string' },
        action: { type: 'string', enum: ['end', 'request_end', 'withdraw_end_request', 'withdraw_proposal', 'withdraw_version', 'extend', 'cancel', 'delete', 'decline_changes', 'decline_cancellation'] },
        end_date: date('extend: the new end date. Omit for one more term of the same length.'),
        message: { type: 'string', description: 'To its buyers (they see it in their B2B Portal). Needed for request_end, decline_changes and decline_cancellation.' },
      },
      required: ['contract_id', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_company_removal',
    description: 'Prepare taking a company, or some of its locations, out of the app, as a proposal. Shopify keeps them. A company goes with its contracts and pricing lists here.',
    input_schema: {
      type: 'object',
      properties: { company_id: { type: 'string' }, location_ids: ids('Only these locations. Omit for the whole company.') },
      required: ['company_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_buyer_change',
    description: "Prepare putting one of a company's contacts (buyers) at a location with a role, or taking them off their location (location_id omitted), as a proposal.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        email: { type: 'string', description: "The contact's email." },
        location_id: { type: 'string', description: 'Omit to take them off their location.' },
        role: { type: 'string', enum: ['Ordering only', 'Location admin'] },
      },
      required: ['company_id', 'email'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_location_edit',
    description: "Prepare a change to a location's details (name, location ID, payment terms, order submission, one-time addresses, tax ID and settings, shipping and billing addresses), as a proposal.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        location_id: { type: 'string' },
        changes: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            external_id: { type: 'string' },
            payment_terms: { type: 'string', enum: ['No payment terms', 'Due immediately', 'Due on receipt', 'Net 7', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'Net 90'] },
            order_submission: { type: 'string', enum: ['DIRECT', 'REQUIRE_APPROVAL'], description: 'DIRECT = orders submitted automatically; REQUIRE_APPROVAL = all orders as drafts for review.' },
            editable_shipping: { type: 'boolean', description: 'Allow any one-time shipping address.' },
            tax_id: { type: 'string' },
            tax_settings: { type: 'string', enum: ['collect', 'collect_unless_exempt', 'exempt'] },
            shipping_address: address,
            billing_address: address,
            billing_same_as_shipping: { type: 'boolean' },
          },
          additionalProperties: false,
        },
      },
      required: ['company_id', 'location_id', 'changes'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_order_requests',
    description: 'List order requests waiting for review (orders an order maximum sent to the merchant), with why each waits.',
    input_schema: { type: 'object', properties: { company_id: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'prepare_order_decision',
    description: 'Prepare approving (the buyer gets an invoice for it) or declining (cancelled, optional message to the buyer) an order request, as a proposal. Inside Shopify it is done in Shopify when applied and cannot be undone.',
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string' },
        order_id: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'decline'] },
        message: { type: 'string', description: 'decline: shown to the buyer.' },
      },
      required: ['company_id', 'order_id', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_registrations',
    description: "List B2B registrations (submissions of the storefront registration form), with whether each matches a contact or company already in the app, and the form's state.",
    input_schema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'approved', 'declined'] }, query: { type: 'string', description: 'Part of the company, buyer name or email.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_registration_decision',
    description:
      "Prepare a decision on registrations, as a proposal: approve (each becomes a new company, or a customer when it has no company name; ones matching a contact or company are skipped), create_new (approve as new even though it matches), merge (one registration into a company it matches: company_id from merge_into, optional location and role), decline, or delete.",
    input_schema: {
      type: 'object',
      properties: {
        registration_ids: ids('Registrations.'),
        decision: { type: 'string', enum: ['approve', 'create_new', 'merge', 'decline', 'delete'] },
        company_id: { type: 'string', description: 'merge: the company.' },
        location_id: { type: 'string', description: 'merge: their location.' },
        role: { type: 'string', enum: ['Ordering only', 'Location admin'] },
      },
      required: ['registration_ids', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_registration_form',
    description: 'Prepare an action on the storefront registration form, as a proposal: create or edit (opens the form builder, where it is set up and added to the storefront), turn_off, turn_on, or delete.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['create', 'edit', 'turn_off', 'turn_on', 'delete'] } },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_quotes',
    description: 'List quotes (from the O:Request a Quote app, read-only here), optionally for one company or status, with their products and quoted prices.',
    input_schema: { type: 'object', properties: { company_id: { type: 'string' }, status: { type: 'string', description: "e.g. 'Deal Closed'." } }, additionalProperties: false },
  },
  {
    name: 'confirm_company',
    description:
      "Show the merchant one company (in the app, or in Shopify and not in the app yet) and ask them to confirm it's the one they mean, with Yes and No buttons. Their answer comes as their next message: end your turn after calling it.",
    input_schema: {
      type: 'object',
      properties: {
        company_id: { type: 'string', description: 'A company in the app.' },
        shopify_company_id: { type: 'string', description: 'Or a company in Shopify (from find_shopify_companies).' },
        matched_by: { type: 'string', description: 'How you found it, e.g. "buyer an@mekongbuild.vn".' },
        question: { type: 'string', description: 'Short, e.g. "Is this the company?"' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'suggest_next_actions',
    description: 'Show the merchant up to three next steps as buttons. Each sends its prompt as if the merchant typed it.',
    input_schema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            properties: { label: { type: 'string', description: 'Short button text.' }, prompt: { type: 'string' } },
            required: ['label', 'prompt'],
            additionalProperties: false,
          },
        },
      },
      required: ['actions'],
      additionalProperties: false,
    },
  },
];

// Every read tool can show its result to the merchant in full (show_merchant), or
// folded into one line (the default: lookups made on the way).
const SHOW_MERCHANT = {
  type: 'boolean',
  description: 'true when this result is what the merchant asked to see. Leave it out for lookups you make on the way: they show folded into one line.',
};
const isRead = (name) => /^(find|get)_|^explain_price$|^check_cart$/.test(name);
export const TOOLS = TOOL_LIST.map((t) =>
  isRead(t.name) ? { ...t, input_schema: { ...t.input_schema, properties: { ...t.input_schema.properties, show_merchant: SHOW_MERCHANT } } } : t,
);
