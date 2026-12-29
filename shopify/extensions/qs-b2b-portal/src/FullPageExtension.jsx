import '@shopify/ui-extensions/preact';
import {render, Fragment} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import {answerContract, getRegistrationStatus, loadOrders, loadPortal} from './api.js';

// The B2B Portal (customer-account.page.render), as the prototype's: who the buyer
// purchases for and the terms that apply (Business account), the contract they buy
// under, and their orders — the ones sent to the seller for review among them — in
// one list. A placed order opens Shopify's order page (with its Request a quote
// action); an order request opens its own page here.
export default async () => {
  render(<PortalPage />, document.body);
};

const numId = (gid) => String(gid || '').split('/').pop();

function money(price) {
  if (!price) return '—';
  return new Intl.NumberFormat(undefined, {style: 'currency', currency: price.currencyCode}).format(Number(price.amount));
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'}).format(new Date(value));
}

function openQuotes(params = {}) {
  const query = new URLSearchParams(params).toString();
  shopify.navigation.navigate(`extension:qs-b2b-quotes/${query ? `?${query}` : ''}`);
}

function PortalPage() {
  const purchasingCompany = shopify.authenticatedAccount.purchasingCompany.value;
  const company = purchasingCompany?.company;
  const location = purchasingCompany?.location;

  const [account, setAccount] = useState(null); // {email, orders} from the Customer Account API
  const [portal, setPortal] = useState(null); // {business, contract, requests} from the app's backend
  const [registration, setRegistration] = useState(null);
  const [error, setError] = useState('');
  // An order request opened from Orders, by its id.
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    let active = true;
    setAccount(null);
    setPortal(null);
    setError('');
    setOpenId(null);
    loadOrders()
      .then((value) => active && setAccount(value))
      .catch((err) => {
        if (!active) return;
        setAccount({email: null, orders: []});
        setError(err.message || 'We couldn’t load your orders.');
      });
    if (location) {
      loadPortal(location.id)
        .then((value) => active && setPortal(value))
        .catch(() => {
          if (!active) return;
          setPortal({business: null, contract: null, requests: []});
          setError('We couldn’t load your business account.');
        });
    }
    if (!company) {
      getRegistrationStatus().then((value) => active && setRegistration(value)).catch(() => active && setRegistration({status: 'none'}));
    }
    return () => {
      active = false;
    };
  }, [company?.id, location?.id]);

  // Once they approve a proposal it's activated (Scheduled or Active): the portal's data
  // again, so it moves to its Upcoming contract or Contract card. Any other answer too,
  // so what needs them, at the top, follows it.
  const refreshPortal = () => {
    if (location) loadPortal(location.id).then(setPortal).catch(() => {});
  };

  const loading = !account || (location && !portal);
  const items = loading ? [] : portalItems(account.orders, portal?.requests || [], location);
  const open = openId && items.find((it) => it.request?.id === openId);
  if (open) {
    return <RequestPage item={open} email={account.email} business={portal?.business} onBack={() => setOpenId(null)} />;
  }

  const needs = [portal?.proposal, portal?.contract, portal?.upcoming].find((c) => c?.action) || null;
  // Shopify gives the extension the company's and location's ids; their names come from the backend.
  const names = portal?.company ? `${portal.company}${portal.location ? ` · ${portal.location}` : ''}` : '';
  const subheading = company ? names : 'Quotes, business pricing and purchasing in one place';

  return (
    <s-page heading="B2B Portal" subheading={subheading} inlineSize="base">
      <s-button slot="primary-action" variant="primary" onClick={() => openQuotes()}>
        View all quotes
      </s-button>
      <s-button slot="secondary-actions" onClick={() => shopify.navigation.navigate('shopify:customer-account/orders')}>
        View orders
      </s-button>
      <s-button slot="secondary-actions" onClick={() => shopify.navigation.navigate('shopify:customer-account/profile')}>
        Business profile
      </s-button>

      <s-stack direction="block" gap="base">
        {error ? <s-banner tone="critical">{error}</s-banner> : null}

        {/* What needs them: the contract waiting for their approval, or the seller's
            request to end one (the backend's `action` / `actionText`), at the top of the
            page. */}
        {company && needs ? (
          <s-section>
            <s-stack direction="inline" gap="small-200" justifyContent="center" alignItems="center">
              <s-text>{needs.actionText}</s-text>
            </s-stack>
          </s-section>
        ) : null}

        {company
          ? <BusinessAccount names={names} business={portal?.business} loading={!portal} />
          : <BusinessRegistration registration={registration} />}

        {/* Its contracts in one section — the Active one, the next one scheduled and
            one sent for approval — each a collapsible part, the one changed last first
            (`lastUpdate`; on the same day, in that order) and open. */}
        {company && (portal?.contract || portal?.upcoming || portal?.proposal || portal?.past?.length) ? (
          <s-section heading="Contracts">
            <s-stack direction="block" gap="base">
              {contractParts(portal, location?.id, refreshPortal).map((part, n) => (
                <Fragment key={part.key}>{part.render(n === 0)}</Fragment>
              ))}
            </s-stack>
          </s-section>
        ) : null}

        <PortalOrders items={items} loading={loading} locationName={portal?.location} hasRequests={(portal?.requests || []).length > 0} onOpen={setOpenId} />
      </s-stack>
    </s-page>
  );
}

// The Contracts section's parts, the one changed last first (the backend's
// `lastUpdate`, a date or time); on the same day, Contract, then Upcoming, then the
// proposal — then the ones that are over (`past`). `render(open)`: the part, open or not.
function contractParts(portal, locationId, refreshPortal) {
  // A new version of one of their contracts waiting for them goes on that contract's card
  // (its Version dropdown): one card per contract.
  const updates = [portal.proposal].filter((p) => p?.update);
  const waitingFor = (c) => (c ? updates.find((u) => u.number === c.number) || null : null);
  const merged = new Set([portal.contract, portal.upcoming].map(waitingFor).filter(Boolean));
  const latest = (c) => [c?.lastUpdate, waitingFor(c)?.lastUpdate].filter(Boolean).map(String).sort().pop() || '';
  const parts = [
    portal.contract && {
      key: `contract-${portal.contract.number}`,
      at: latest(portal.contract),
      render: (open) => <Contract contract={portal.contract} waiting={waitingFor(portal.contract)} locationId={locationId} onAnswered={refreshPortal} open={open} />,
    },
    portal.upcoming && {
      key: `upcoming-${portal.upcoming.number}`,
      at: latest(portal.upcoming),
      render: (open) => (
        <UpcomingContract
          contract={portal.upcoming}
          waiting={waitingFor(portal.upcoming)}
          locationId={locationId}
          locationName={portal.location}
          onApproved={refreshPortal}
          onAnswered={refreshPortal}
          open={open}
        />
      ),
    },
    portal.proposal && !merged.has(portal.proposal) && {
      key: `proposal-${portal.proposal.number}-${portal.proposal.version}`,
      at: portal.proposal.lastUpdate,
      render: (open) => (
        <UpcomingContract
          contract={portal.proposal}
          locationId={locationId}
          locationName={portal.location}
          proposal
          onApproved={refreshPortal}
          onAnswered={refreshPortal}
          open={open}
        />
      ),
    },
  ].filter(Boolean);
  const at = (p) => String(p.at || '');
  // Then the ones that are over but stay (one they approved, or that was in force), the
  // one that ended last first: read-only.
  const past = (portal.past || []).map((c) => ({
    key: `past-${c.number}`,
    render: (open) => <Contract contract={c} ids={`past-${c.number}`.toLowerCase().replace(/[^a-z0-9-]/g, '-')} locationId={locationId} over open={open} />,
  }));
  return [...parts.map((p, i) => ({...p, i})).sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : a.i - b.i)), ...past];
}

function BusinessAccount({names, business, loading}) {
  const terms = [
    {label: 'Pricing', value: business?.pricing},
    {label: 'Payment terms', value: business?.paymentTerms},
    {label: 'Ordering', value: business?.ordering},
  ].filter((term) => term.value);

  return (
    <s-section>
      <s-stack direction="block" gap="base">
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-heading>Business account</s-heading>
          {business?.pricingActive ? <s-badge>Company pricing active</s-badge> : null}
        </s-stack>
        {names ? <s-text color="subdued">{`Purchasing for ${names}`}</s-text> : null}
        {loading ? <s-spinner accessibilityLabel="Loading your business account" /> : null}
        {terms.length ? (
          <s-query-container>
            {/* One equal column per term, so they fill the row; stacked on narrow screens. */}
            <s-grid gridTemplateColumns={`@container (inline-size > 480px) ${terms.map(() => '1fr').join(' ')}, 1fr`} gap="base">
              {terms.map((term) => (
                <s-stack key={term.label} direction="block" gap="small-300">
                  <s-text color="subdued">{term.label}</s-text>
                  <s-text type="strong">{term.value}</s-text>
                </s-stack>
              ))}
            </s-grid>
          </s-query-container>
        ) : null}
        {/* The weekly or monthly maximum in force at the location, whatever sets it (the
            contract's order limit or one outside it): its quota, as the Contract card shows. */}
        {business?.quota ? <Quota quota={business.quota} note={business.quota.contract ? `From contract ${business.quota.contract}` : null} /> : null}
        {/* What it buys under outside its contract: its own pricing and order limits. */}
        {business ? <TermBoxes terms={business.regular || {pricing: [], limits: [], limitDetails: []}} ids="own" /> : null}
      </s-stack>
    </s-section>
  );
}

// A contract's terms, or what the location buys under outside its contract (the
// backend's business.regular), always as two boxes: Pricing — "Base pricing" and
// "Quantity pricing" — beside Order limits — "Order limit" and "Product limit". Each
// line's View details lists what it has (PricingList, LimitList), or says it has none.
// `ids`: its modals' prefix; `number`: the contract's, for their headings.
function TermBoxes({terms, ids, number = null}) {
  // A pricing with nothing to show (no rule) isn't listed.
  const shows = (p) => !!terms.details?.[p];
  const kinds = pricingKinds(terms);
  const cards = terms.limitDetails || [];
  const box = (label, lines) => (
    <s-stack direction="block" gap="small-200">
      <s-text color="subdued">{label}</s-text>
      <s-box border="base" borderRadius="base" padding="base">
        <s-stack direction="block" gap="base">
          {lines.map(([title, modal], i) => (
            <s-stack key={modal} direction="block" gap="base">
              {i ? <s-divider /> : null}
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base" alignItems="center">
                <s-text type="strong">{title}</s-text>
                <s-link command="--show" commandFor={modal}>
                  View details
                </s-link>
              </s-grid>
            </s-stack>
          ))}
        </s-stack>
      </s-box>
    </s-stack>
  );
  return (
    <>
      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size > 400px) 1fr 1fr, 1fr" gap="base">
          {box('Pricing', [
            ['Base pricing', `${ids}-base-pricing`],
            ['Quantity pricing', `${ids}-quantity-pricing`],
          ])}
          {box('Order limits', [
            ['Order limit', `${ids}-order-limits`],
            ['Product limit', `${ids}-product-limits`],
          ])}
        </s-grid>
      </s-query-container>
      <PricingList id={`${ids}-base-pricing`} title="Base pricing" number={number} names={kinds.base.filter(shows)} contract={terms} previews />
      <PricingList id={`${ids}-quantity-pricing`} title="Quantity pricing" number={number} names={kinds.quantity.filter(shows)} contract={terms} />
      <LimitList id={`${ids}-order-limits`} title="Order limits" number={number} cards={cards.filter((c) => c.kind === 'order')} />
      <LimitList id={`${ids}-product-limits`} title="Product limits" number={number} cards={cards.filter((c) => c.kind !== 'order')} />
    </>
  );
}

// A kind of limits (Business account's "Order limit" or "Product limit", its View
// details), listed as the Activities log lists answers: each limit's name and line —
// and the contract whose limit applies instead — opening (›) its rules on their own
// screen. Without any, it says so.
function LimitList({id, title, number = null, cards}) {
  const [open, setOpen] = useState(null); // the limit open, by its place in `cards`
  const card = open == null ? null : cards[open];
  return (
    <s-modal id={id} heading={card ? card.name : number ? `${title} · ${number}` : title} size={card ? 'large' : undefined} onAfterHide={() => setOpen(null)}>
      {card ? (
        <LimitTable detail={card} />
      ) : cards.length ? (
        <s-stack direction="block" gap="base">
          {cards.map((c, i) => {
            const opens = !!c.rows?.length;
            const row = (
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base" alignItems="center">
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">{c.name}</s-text>
                  <s-text color="subdued">{c.text}</s-text>
                  {c.replacedBy ? <s-text color="subdued">{`Replaced by contract ${c.replacedBy}`}</s-text> : null}
                </s-stack>
                {opens ? <s-icon type="chevron-right" /> : <s-box />}
              </s-grid>
            );
            return (
              <s-stack key={`${i}-${c.name}`} direction="block" gap="base">
                {i ? <s-divider /> : null}
                {opens ? (
                  <s-clickable onClick={() => setOpen(i)} accessibilityLabel={`Open ${c.name}`}>
                    {row}
                  </s-clickable>
                ) : (
                  row
                )}
              </s-stack>
            );
          })}
        </s-stack>
      ) : (
        <s-text color="subdued">{`No ${title.toLowerCase()}.`}</s-text>
      )}
      {card ? (
        <s-button slot="secondary-actions" onClick={() => setOpen(null)}>
          {`Back to ${title.toLowerCase()}`}
        </s-button>
      ) : null}
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// A weekly or monthly maximum's quota on the Contract card, under its number and
// dates (or on Business account when the order limit isn't a contract's): what the
// location has ordered this period against the maximum, as a progress bar, and what's
// left of it (red once a maximum that blocks is used up).
// `note` beside "Ordered this week" (Business account: the contract that sets it).
function Quota({quota, note = null}) {
  const money = (n) => new Intl.NumberFormat('en-US', {style: 'currency', currency: quota.currency || 'USD'}).format(n).replace(/\.00$/, '');
  const used = `${money(quota.spent)} of ${money(quota.cap)}`;
  return (
    <s-stack direction="block" gap="small-200">
      <s-stack direction="inline" justifyContent="space-between" gap="base">
        <s-stack direction="inline" gap="small-200">
          <s-text>{`Ordered this ${quota.period}`}</s-text>
          {note ? <s-text color="subdued">{note}</s-text> : null}
        </s-stack>
        <s-text color="subdued">{used}</s-text>
      </s-stack>
      {/* Never 0: with no value Shopify's bar is indeterminate and animates. A sliver
          of the maximum reads as empty. */}
      <s-progress
        value={Math.max(Math.min(quota.spent, quota.cap), quota.cap / 1e6)}
        max={quota.cap}
        tone={!quota.review && quota.left <= 0 ? 'critical' : 'auto'}
        accessibilityLabel={`${used} ordered this ${quota.period}`}
      />
      <s-text color="subdued">{`${money(quota.left)} left this ${quota.period}${quota.review ? ' before review' : ''}`}</s-text>
    </s-stack>
  );
}

// A contract in Contracts, framed: its header — title, where it stands (a badge, given
// `status`), its number and dates, and a chevron — opens and closes the rest.
// `open`: open at first.
// `tag`: a second badge — a request of theirs awaiting the seller, or the seller's
// request to end it.
// `note`: a line under its number and dates, outside what opens the card (it can hold a
// link). Its badges are always on one row, the title's (under it on a narrow screen): the
// title is cut to leave them room (titleRoom), its `suffix` kept whole; cut, hovering the
// header shows it uncut, in a tooltip (`tipId`: its id), and screen readers read it uncut.
function ContractPart({title, suffix = null, status, tag = null, meta, note = null, tipId = null, open = false, children}) {
  const [isOpen, setOpen] = useState(open);
  const fullTitle = cardTitle(title, suffix);
  const shownTitle = cardTitle(title, suffix, titleRoom([status, tag].filter(Boolean)));
  const tip = tipId && shownTitle !== fullTitle ? tipId : undefined;
  return (
    <s-box border="base" borderRadius="base" padding="base">
      <s-stack direction="block" gap="base">
        <s-stack direction="block" gap="small-300">
          <s-query-container>
            <s-clickable interestFor={tip} onClick={() => setOpen(!isOpen)} accessibilityLabel={`${isOpen ? 'Hide' : 'Show'} ${fullTitle.toLowerCase()} ${meta}`}>
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base" alignItems="center">
                <s-stack direction="block" gap="small-300">
                  <s-grid gridTemplateColumns="@container (inline-size > 480px) auto max-content, 1fr" justifyContent="start" gap="small-200" alignItems="center">
                    <s-heading>{shownTitle}</s-heading>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      {status ? <s-badge>{status}</s-badge> : null}
                      {tag ? <s-badge>{tag}</s-badge> : null}
                    </s-stack>
                  </s-grid>
                  <s-text color="subdued">{meta}</s-text>
                </s-stack>
                <s-icon type={isOpen ? 'chevron-up' : 'chevron-down'} />
              </s-grid>
            </s-clickable>
            {tip ? <s-tooltip id={tip}>{fullTitle}</s-tooltip> : null}
          </s-query-container>
          {note}
        </s-stack>
        {isOpen ? (
          <>
            <s-divider />
            {children}
          </>
        ) : null}
      </s-stack>
    </s-box>
  );
}

// A contract's pricings by kind (the backend's contractRules): its base and its
// quantity pricings — on its card, each kind one line listed in its View details
// (PricingList) — and `listed`, both; any other keeps its own line.
function pricingKinds(contract) {
  const base = contract.pricing.filter((p) => (contract.basePricing || []).includes(p));
  const quantity = contract.pricing.filter((p) => !base.includes(p) && (contract.quantityPricing || []).includes(p));
  return {base, quantity, listed: [...base, ...quantity]};
}

// The seller declined their request (for changes, or to cancel it): a banner on top of
// the card saying so, the seller's reply opened from its link (`messageId`: its modal,
// SellerMessage). They can close it (✕, dismissible); closed,
// it isn't shown again for that decline — kept in the extension's storage (this
// browser: shopify.storage), read before it shows so it doesn't flash.
const DISMISSED_KEY = 'dismissedDeclines';
function DeclinedBanner({number, m, messageId}) {
  const key = `${number}@${m.time || m.at}`;
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    let active = true;
    shopify.storage
      .read(DISMISSED_KEY)
      .then((list) => active && setHidden(Array.isArray(list) && list.includes(key)))
      .catch(() => active && setHidden(false));
    return () => {
      active = false;
    };
  }, [key]);
  const dismiss = () => {
    setHidden(true);
    shopify.storage
      .read(DISMISSED_KEY)
      .then((list) => shopify.storage.write(DISMISSED_KEY, [...(Array.isArray(list) ? list : []), key]))
      .catch(() => {});
  };
  if (hidden) return null;
  return (
    <s-banner
      tone="info"
      heading={`${m.kind === 'declined-cancel' ? 'The seller declined your cancellation request' : 'The seller declined your request for changes'} · ${m.at}`}
      dismissible
      onDismiss={dismiss}
    >
      <s-link command="--show" commandFor={messageId}>
        Seller’s message
      </s-link>
    </s-banner>
  );
}

// The seller's message — with their request to end (or cancel) a contract, with a version
// they sent, or declining a request — on its own (Seller's message on the card).
function SellerMessage({id, number, at, message}) {
  return (
    <s-modal id={id} heading={`Seller’s message · ${number}`}>
      <s-stack direction="block" gap="small-300">
        <s-text color="subdued">{at ? `Message from the seller · ${at}` : 'Message from the seller'}</s-text>
        <s-text>{message}</s-text>
      </s-stack>
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// A contract's Version dropdown, while a new version of it waits for them: that one (to
// answer — shown first) or the version they approved (in force, or still starting on its
// date). One card per contract.
// `compact`: as wide as its column, the version picked by its number alone (the card's
// badge says where it stands); In force stays beside it in the list while the other's shown.
function VersionPicker({id, current, waiting, shown, onChange, running = false, compact = false}) {
  const standing = compact && shown === 'current' ? '' : ` · ${running ? 'In force' : `Starts ${current.start || 'on its date'}`}`;
  return (
    <s-box inlineSize={compact ? '100%' : '300px'}>
      <s-select id={id} label="Version" value={shown} onChange={(e) => onChange(/** @type {HTMLSelectElement} */ (e.currentTarget).value)}>
        <s-option value="new">{`Version ${waiting.version}`}</s-option>
        <s-option value="current">{`Version ${current.version}${standing}`}</s-option>
      </s-select>
    </s-box>
  );
}

// How many characters of a contract card's title fit on one row with its badges: the row
// is about 546px wide on a computer, a title's character 9.5px, a badge 12px and 6.3px a
// character, 8px between them. (By characters: s-heading has no line clamp here.)
const titleRoom = (badges) => Math.max(16, Math.floor((546 - badges.reduce((w, b) => w + 20 + b.length * 6.3, 0)) / 9.5));

// A contract card's title: its name and, with one, ` · suffix` ("Version 2"). Over `max`
// characters the name is cut with "…", to no less than 12; the suffix always shows whole.
function cardTitle(name, suffix = null, max = Infinity) {
  const end = suffix ? ` · ${suffix}` : '';
  const chars = Array.from(name.normalize('NFC'));
  const room = Math.max(12, max - end.length);
  return `${chars.length > room ? `${chars.slice(0, room - 1).join('').trimEnd()}…` : name}${end}`;
}

// A contract card's facts: Applied location, then its dates, in even columns — while a new
// version waits, after the Version dropdown (`picker`), on the same row. `where`: the
// backend's appliedLocations — 'all' or names, theirs first — as "All locations", "Hanoi"
// or "Hanoi and 3 more", all of them on hover (`id`: that tooltip's); not shown when the
// backend doesn't say. Inside an s-query-container.
function ContractFacts({id, where, dates, picker = null}) {
  const names = Array.isArray(where) ? where : [];
  const place = where === 'all' ? 'All locations' : names.length > 1 ? `${names[0]} and ${names.length - 1} more` : names[0];
  const placeFact = place ? (
    <s-stack direction="block" gap="small-300">
      <s-text color="subdued">Applied location</s-text>
      {names.length > 1 ? (
        <s-stack direction="inline">
          <s-clickable interestFor={id} accessibilityLabel={`Applied location: ${names.join(', ')}`}>
            <s-text type="strong">{place}</s-text>
          </s-clickable>
          <s-tooltip id={id}>{names.join(', ')}</s-tooltip>
        </s-stack>
      ) : (
        <s-text type="strong">{place}</s-text>
      )}
    </s-stack>
  ) : null;
  const dateFacts = dates.map((f) => (
    <s-stack key={f.label} direction="block" gap="small-300">
      <s-text color="subdued">{f.label}</s-text>
      <s-text type="strong">{f.value}</s-text>
    </s-stack>
  ));
  const columns = dates.length + (placeFact ? 1 : 0) + (picker ? 1 : 0);
  return (
    <s-grid
      gridTemplateColumns={columns > 2 ? `@container (inline-size > ${columns > 3 ? 520 : 480}px) ${Array(columns).fill('1fr').join(' ')}, 1fr 1fr` : '1fr 1fr'}
      gap="base"
      alignItems={picker ? 'center' : 'start'}
    >
      {picker}
      {placeFact}
      {dateFacts}
    </s-grid>
  );
}

// When a contract (or a version of it) starts and ends, as its card's facts.
const datesOf = (c) =>
  c.start || c.end || !c.dates
    ? [{label: 'Start date', value: c.start || '—'}, {label: 'End date', value: c.end || 'No end date'}]
    : [{label: 'Dates', value: c.dates}];

// Sends their answer on a contract (api/customer/contract-response.js) — `kind`, with a
// message, `requestAt` for their answer to the seller's request to end it — and says why
// when it couldn't (the backend's {error}): { send, sending (the kind being sent),
// error ({kind, text}) }. Sent, `onSent(kind, response)`.
function useAnswer(locationId, contract, onSent) {
  const [sending, setSending] = useState(null);
  const [error, setError] = useState(null);
  const send = async (kind, message = '', requestAt = null) => {
    setSending(kind);
    setError(null);
    try {
      const result = await answerContract(locationId, contract.number, contract.version, kind, message, contract.revision || 0, requestAt);
      onSent(kind, result.response);
    } catch (err) {
      let text = 'We couldn’t send your answer. Try again.';
      try {
        text = JSON.parse(err.message).error || text;
      } catch {
        // not JSON
      }
      setError({kind, text});
    } finally {
      setSending(null);
    }
  };
  return {send, sending, error};
}

// Their answer as the card shows it, kept up with what they send from it; the portal's
// data loaded again (after an answer) wins.
function useStanding(contract) {
  const [response, setResponse] = useState(contract.response || null);
  const [declined, setDeclined] = useState(contract.declined || null);
  useEffect(() => {
    setResponse(contract.response || null);
    setDeclined(contract.declined || null);
  }, [contract.response, contract.declined]);
  return {response, setResponse, declined, setDeclined};
}

// Request changes, Request cancellation (an Upcoming contract or the Contract) and
// Decline (a new version) — their modals, as the prototype's (a new contract's Decline,
// with its two choices, has its own). `modalRef` closes it once sent.
function MessageModal({id, modalRef, heading, label, value, setValue, error, sending, kind, critical = false, action = 'Send', required = true, note = null, onSend}) {
  return (
    <s-modal ref={modalRef} id={id} heading={heading}>
      <s-stack direction="block" gap="base">
        {error?.kind === kind ? <s-banner tone="critical">{error.text}</s-banner> : null}
        {note ? <s-text>{note}</s-text> : null}
        <s-text-area label={label} value={value} rows={required ? 4 : 3} onInput={(e) => setValue(e.target.value)} />
      </s-stack>
      <s-button
        slot="primary-action"
        variant="primary"
        tone={critical ? 'critical' : undefined}
        loading={sending === kind}
        disabled={(required && !value.trim()) || !!sending}
        onClick={onSend}
      >
        {action}
      </s-button>
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Cancel
      </s-button>
    </s-modal>
  );
}

// The company's contract with the seller (the B2B app → Contracts), laid out as
// Business account above it: its name, number, version and dates, then its pricing
// beside its order limits; Version history and Activities log are its links. As the
// prototype's storefront ContractCard:
//   One saved with Buyer must approve (`approval`) can be asked, under Request
//   adjustment, to change (Request changes) or to cancel (Request cancellation, with
//   why) — one kind at a time. It stays Active all along, with "Change request awaiting
//   review" / "Cancellation request awaiting review" beside it until the seller answers;
//   asked to change, Request adjustment is Request more changes meanwhile.
//   Not while a new version waits for them (`newVersion`: they answer that one on its own
//   card): Request adjustment is disabled ("Version 2 is waiting for your answer").
//   The seller asked to end it (`endAsked`; they can't end it on their own): "End
//   requested by seller", with their reason, until they answer —
//   Approve ending (it ends right away) or Decline (with why, if they want; it stays in
//   force). Meanwhile no requests.
// From the backend (api/customer/portal.js standing). `ids`: its modals' ids, unique on
// the page.
function Contract({contract, ids = 'contract', locationId, onAnswered = null, open = false, waiting = null, over = false}) {
  // A new version of it waiting for them (`waiting`): picked in its Version dropdown —
  // shown first — or the version in force. One card per contract.
  const [shown, setShown] = useState('new');
  // Its order limit's weekly or monthly maximum, with what's ordered (the backend's quotaAt).
  const quota = (contract.limitDetails || []).find((d) => d.quota)?.quota || null;
  const {response, setResponse, declined, setDeclined} = useStanding(contract);
  const [endAsked, setEndAsked] = useState(contract.endAsked || null);
  useEffect(() => setEndAsked(contract.endAsked || null), [contract.endAsked]);
  // Over (`over`: the B2B Portal keeps one they approved, or that was in force): read-only.
  const versionWaits = !over && !!contract.approval && !!contract.newVersion && !endAsked;
  const requestable = !over && !!contract.approval && !endAsked && !versionWaits;
  const cancelRequested = requestable && response?.kind === 'cancel' && !declined;
  const awaiting = requestable && response?.kind === 'changes' && !declined;
  const canAskChanges = requestable && !cancelRequested;
  const canAskCancel = requestable && !cancelRequested && !awaiting;
  const logId = contract.activities?.length ? `${ids}-activities` : null;
  const historyId = contract.history?.length ? `${ids}-history` : null;
  const name = contract.name || 'Contract';
  const newVersion = waiting && shown === 'new' ? `Version ${waiting.version}` : null;
  const waitingIds = waiting ? `${ids}-v${waiting.version}` : null;
  const where = (newVersion ? waiting : contract).appliedLocations;
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState(''); // why they want to cancel it
  const [why, setWhy] = useState(''); // why they decline ending it
  const changesModal = useRef(null);
  const cancelModal = useRef(null);
  const endApproveModal = useRef(null);
  const endDeclineModal = useRef(null);
  const {send, sending, error} = useAnswer(locationId, contract, (kind, sent) => {
    if (kind === 'end-approve' || kind === 'end-decline') {
      setEndAsked(null);
      setWhy('');
      (kind === 'end-approve' ? endApproveModal : endDeclineModal).current?.hideOverlay?.();
    } else {
      setResponse(sent);
      setDeclined(null);
      setMessage('');
      setReason('');
      (kind === 'changes' ? changesModal : cancelModal).current?.hideOverlay?.();
    }
    onAnswered?.();
  });
  return (
    <ContractPart
      // Its name as the title (the section says Contracts; its number is under it),
      // with the new version waiting for them while it's the one shown.
      title={name}
      suffix={newVersion}
      tipId={`${ids}-title`}
      // Over: how it ended (Ended, Expired, Cancelled). Else Active — not while the new
      // version waiting for them is the one shown: it has its own badges.
      status={contract.status || (waiting && shown === 'new' ? null : 'Active')}
      tag={
        waiting && shown === 'new'
          ? 'Awaiting your approval'
          : endAsked
            ? 'End requested by seller'
            : cancelRequested
              ? 'Cancellation request awaiting review'
              : awaiting
                ? 'Change request awaiting review'
                : null
      }
      meta={[
        // Its number; its dates are in the card (the shown version's).
        contract.number,
        // Over: when ("Ended Aug 21, 2026").
        contract.status && contract.closedOn ? `${contract.status} ${contract.closedOn}` : null,
        // A new version waiting for them, said so.
        waiting ? `Version ${waiting.version} is waiting for your approval.` : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      // The new version shown: how many changes it makes from the one they approved, with What changed beside.
      note={
        newVersion && waiting.changed ? (
          <>
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-text color="subdued">{`${changesText(changeCount(waiting.changed))} from version ${waiting.inForce || waiting.version - 1}`}</s-text>
              <s-link command="--show" commandFor={`${waitingIds}-version-changes`}>
                What changed
              </s-link>
            </s-stack>
            <ChangesModal id={`${waitingIds}-version-changes`} contract={waiting} versionCard />
          </>
        ) : null
      }
      open={open}
    >
      {/* A new version waiting: the Version dropdown and the facts of the version it shows, on one row. */}
      {waiting ? (
        <s-query-container>
          <ContractFacts
            id={`${ids}-locations`}
            where={where}
            dates={datesOf(newVersion ? waiting : contract)}
            picker={<VersionPicker id={`${ids}-version`} current={contract} waiting={waiting} running compact shown={shown} onChange={setShown} />}
          />
        </s-query-container>
      ) : null}
      {waiting && shown === 'new' ? (
        <UpcomingContract bare onContractCard proposal contract={waiting} ids={waitingIds} locationId={locationId} onApproved={onAnswered} onAnswered={onAnswered} />
      ) : (
      <>
      <s-stack direction="block" gap="base">
        {/* The seller declined their request: a box on top, which they can close, with a link to their reply. */}
        {contract.sellerMessage?.kind?.startsWith('declined') && !over ? <DeclinedBanner number={contract.number} m={contract.sellerMessage} messageId={`${ids}-seller-message`} /> : null}
        <s-query-container>
          <s-stack direction="block" gap="base">
            {/* Beside the Version dropdown while a new version waits. */}
            {waiting ? null : <ContractFacts id={`${ids}-locations`} where={where} dates={datesOf(contract)} />}
            {quota ? <Quota quota={quota} /> : null}
            {/* Pricing and Order limits, as Business account's. */}
            <TermBoxes terms={contract} ids={ids} number={contract.number} />
          </s-stack>
        </s-query-container>
        {awaiting || cancelRequested ? <s-text color="subdued">Your current terms still apply until the seller replies.</s-text> : null}
        {versionWaits ? <s-text color="subdued">{`Version ${contract.newVersion} is waiting for your answer.`}</s-text> : null}
        {/* The seller's message sent with it (not a decline: that's the box on top), said so, opened on its own. */}
        {contract.sellerMessage?.kind === 'sent' && !endAsked && !over ? (
          <s-paragraph color="subdued">
            {`The seller sent a message with this version on ${contract.sellerMessage.at}. `}
            <s-link command="--show" commandFor={`${ids}-seller-message`}>
              Seller’s message
            </s-link>
          </s-paragraph>
        ) : null}
        {endAsked ? (
          <s-paragraph color="subdued">
            {`The seller asked to end this contract on ${endAsked.at}. It stays in force until you answer.`}
            {/* Their reason, in its own modal. */}
            {endAsked.message ? (
              <>
                {' '}
                <s-link command="--show" commandFor={`${ids}-end-message`}>
                  Seller’s message
                </s-link>
              </>
            ) : null}
          </s-paragraph>
        ) : null}
        {/* At the bottom: Activities log and Version history at the left, its actions at the right. */}
        {endAsked || canAskChanges || canAskCancel || versionWaits ? (
          <CardActions logId={logId} historyId={historyId}>
            {endAsked ? (
              <>
                <s-button command="--show" commandFor={`${ids}-end-decline`} disabled={!!sending}>
                  Decline
                </s-button>
                <s-button variant="primary" command="--show" commandFor={`${ids}-end-approve`} disabled={!!sending}>
                  Approve ending
                </s-button>
              </>
            ) : awaiting ? (
              <s-button command="--show" commandFor={`${ids}-changes`} disabled={!!sending}>
                Request more changes
              </s-button>
            ) : canAskChanges || canAskCancel ? (
              <s-button commandFor={`${ids}-requests`} disabled={!!sending}>
                Request adjustment
              </s-button>
            ) : (
              <s-button disabled>Request adjustment</s-button>
            )}
          </CardActions>
        ) : (
          <CardLinks logId={logId} historyId={historyId} />
        )}
      </s-stack>
      {!awaiting && (canAskChanges || canAskCancel) ? (
        <s-menu id={`${ids}-requests`} accessibilityLabel="Contract requests">
          {canAskChanges ? (
            <s-button command="--show" commandFor={`${ids}-changes`}>
              Request changes
            </s-button>
          ) : null}
          {canAskCancel ? (
            <s-button tone="critical" command="--show" commandFor={`${ids}-cancel`}>
              Request cancellation
            </s-button>
          ) : null}
        </s-menu>
      ) : null}
      {/* Kept while they close after sending (their buttons are gone by then). */}
      {contract.approval ? (
        <>
          <MessageModal
            id={`${ids}-changes`}
            modalRef={changesModal}
            heading={`${awaiting ? 'Request more changes' : 'Request changes'} · ${contract.number}`}
            label="What should change?"
            value={message}
            setValue={setMessage}
            error={error}
            sending={sending}
            kind="changes"
            onSend={() => send('changes', message.trim())}
          />
          <MessageModal
            id={`${ids}-cancel`}
            modalRef={cancelModal}
            heading={`Request cancellation · ${contract.number}`}
            label="Why do you want to cancel it?"
            value={reason}
            setValue={setReason}
            error={error}
            sending={sending}
            kind="cancel"
            critical
            onSend={() => send('cancel', reason.trim())}
          />
        </>
      ) : null}
      {endAsked || sending === 'end-approve' || sending === 'end-decline' ? (
        <>
          {endAsked?.message ? <SellerMessage id={`${ids}-end-message`} number={contract.number} at={endAsked.at} message={endAsked.message} /> : null}
          <s-modal ref={endApproveModal} id={`${ids}-end-approve`} heading={`Approve ending ${contract.number}?`}>
            <s-stack direction="block" gap="base">
              {error?.kind === 'end-approve' ? <s-banner tone="critical">{error.text}</s-banner> : null}
              <s-text>Its prices and order limits stop applying right away.</s-text>
            </s-stack>
            <s-button slot="primary-action" variant="primary" loading={sending === 'end-approve'} disabled={!!sending} onClick={() => send('end-approve', '', endAsked?.time)}>
              Approve ending
            </s-button>
            <s-button slot="secondary-actions" command="--hide" commandFor={`${ids}-end-approve`}>
              Cancel
            </s-button>
          </s-modal>
          <MessageModal
            id={`${ids}-end-decline`}
            modalRef={endDeclineModal}
            heading={`Decline ending ${contract.number}?`}
            note="The contract stays in force."
            label="Message to the seller (optional)"
            value={why}
            setValue={setWhy}
            error={error}
            sending={sending}
            kind="end-decline"
            action="Decline"
            required={false}
            onSend={() => send('end-decline', why.trim(), endAsked?.time)}
          />
        </>
      ) : null}
      {contract.history?.length ? <ContractHistory id={`${ids}-history`} contract={contract} /> : null}
      {contract.sellerMessage ? <SellerMessage id={`${ids}-seller-message`} number={contract.number} at={contract.sellerMessage.at} message={contract.sellerMessage.message} /> : null}
      {contract.activities?.length ? <ActivityLog id={`${ids}-activities`} number={contract.number} activities={contract.activities} /> : null}
      </>
      )}
    </ContractPart>
  );
}

// A contract that hasn't started at the location, on its own card under the Contract
// card, laid out as it: its name and badge, its number, its dates,
// then its pricing beside its order limits, and its actions at the bottom. As the
// prototype's storefront NotStartedCard:
//   Upcoming contract (Scheduled, `proposal` false): it's agreed and starts on its date.
//     What the buyer pays once it starts: Base pricing's View details → Preview prices. One that needs their
//     approval can be asked, under Request adjustment, to change (Request changes) or to
//     cancel (Request cancellation, with why). Asked to change, it stays Scheduled, with
//     "Change request awaiting review" beside it until the seller answers. Not while a
//     new version waits for them (`newVersion`, on its own card): Request adjustment is
//     disabled ("Version 2 is waiting for your answer").
//   Contract proposal (Awaiting your approval): the seller sent it for the buyer to approve. They
//     answer it — Approve, or Decline: Send me a revised offer
//     (a request for changes, saying what should change) or I don't want this contract
//     (a request to cancel it, saying why: the seller cancels it or declines it) — for
//     the version they see. Asked for a revised offer: waiting for the seller, said so, and Request
//     more changes, until the seller answers. Approved, it's activated straight away (Scheduled, or Active
//     when it starts today): `onApproved` loads the portal again, so it moves to that
//     card. Sent again after they asked for a revised offer, What changed compares it
//     with the offer before (`changed`, `changedSince`).
//     A new version of a contract they approved (`update`) is approved or declined —
//     Decline with a message to the seller if they want:
//     it closes and they keep the version they approved (`running`: in force; else it
//     still starts on its date).
// From the backend (api/customer/portal.js notStartedContracts). `onAnswered`: after any
// other answer. `ids`: its modals' ids, unique on the page. `onContractCard`: shown on
// the Contract card — no What changed or dates (the card shows them).
function UpcomingContract({contract, ids: given = null, locationId, locationName, proposal = false, onApproved, onAnswered, open = false, bare = false, onContractCard = false, waiting = null}) {
  const ids = given || (proposal ? 'proposal' : 'upcoming');
  // A new version of it waiting for them (`waiting`): picked in its Version dropdown —
  // shown first — or the version they approved. One card per contract.
  const [shown, setShown] = useState('new');
  const {response, setResponse, declined, setDeclined} = useStanding(contract);
  // The seller asked to cancel this Upcoming contract (`endAsked`, as an Active one's
  // request to end it): "Cancellation requested by seller", with their
  // reason, until they answer — Approve cancellation (it won't start) or Decline (with
  // why, if they want; it still starts on its date). Meanwhile no requests.
  const [endAsked, setEndAsked] = useState(!proposal && contract.endAsked ? contract.endAsked : null);
  useEffect(() => setEndAsked(!proposal && contract.endAsked ? contract.endAsked : null), [contract.endAsked]);
  const versionWaits = !proposal && !!contract.approval && !!contract.newVersion && !endAsked;
  // A proposal — a new contract, or a new version of one they approved (`update`) — is
  // approved or declined (its two buttons). A new contract's
  // Decline asks for a revised offer (sent as a request for changes, saying what should
  // change) or to cancel it (they don't want it, saying why: the seller cancels it or
  // declines their request); a new version's keeps the one they approved.
  const versionCard = proposal && !!contract.update;
  // A proposal's request for changes (the revised offer they asked for), or an Upcoming
  // contract they approved: they can ask for changes.
  const changeable = proposal || (!!contract.approval && !versionWaits && !endAsked);
  // Their request for changes is with the seller: no Approve on a proposal; either way
  // its status stays, the request noted beside it.
  const awaiting = changeable && response?.kind === 'changes' && !declined;
  // On a new contract, they can add more to it meanwhile (Request more changes).
  const canAddChanges = proposal && !versionCard && awaiting;
  // They asked to cancel it: Cancellation requested, and no Approve, until the seller
  // rejects it. Cancelled by the seller, it leaves the B2B Portal.
  const cancelRequested = response?.kind === 'cancel' && !declined;
  // An Upcoming contract they approved (not a proposal: that one's declined).
  const canCancel = !proposal && !!contract.approval && !cancelRequested && !versionWaits && !endAsked;
  const canAskChanges = !proposal && changeable && !cancelRequested;
  const canAskCancel = canCancel && !awaiting;
  // Answering a proposal: Approve, or Decline it (not once declined: it closes).
  const answerable = proposal && response?.kind !== 'approve' && response?.kind !== 'decline' && !awaiting && !cancelRequested;
  // Every answer they sent on it, newest first (its Activities log).
  const [activities, setActivities] = useState(contract.activities || []);
  useEffect(() => setActivities(contract.activities || []), [contract.activities]);
  const logId = activities.length ? `${ids}-activities` : null;
  const [message, setMessage] = useState('');
  const [reason, setReason] = useState(''); // why they want to cancel it
  const [note, setNote] = useState(''); // their message to the seller when they decline a new version
  const [choice, setChoice] = useState(''); // a new contract declined: 'revise' (a revised offer) or 'end' (they don't want it: the seller cancels it)
  const [why, setWhy] = useState(''); // why they decline cancelling it (the seller asked)
  const changesModal = useRef(null);
  const cancelModal = useRef(null);
  const declineModal = useRef(null);
  const endApproveModal = useRef(null);
  const endDeclineModal = useRef(null);
  const {send, sending, error} = useAnswer(locationId, contract, (kind, sent) => {
    if (kind === 'end-approve' || kind === 'end-decline') {
      setEndAsked(null);
      setWhy('');
      (kind === 'end-approve' ? endApproveModal : endDeclineModal).current?.hideOverlay?.();
      onAnswered?.();
      return;
    }
    setResponse(sent);
    setDeclined(null);
    // Their new answer joins the log on top.
    setActivities((list) => [{...sent, version: contract.version, status: kind === 'approve' || kind === 'decline' ? null : 'Awaiting review', reply: null}, ...list]);
    setMessage('');
    setReason('');
    setNote('');
    setChoice('');
    // A new contract's Decline sends a request for changes (a revised offer) or to cancel it
    // from its own modal; more changes after it, from Request more changes'.
    ({changes: proposal && !canAddChanges ? declineModal : changesModal, cancel: proposal ? declineModal : cancelModal, decline: declineModal})[kind]?.current?.hideOverlay?.();
    // Approved, it's been activated: it moves to its Upcoming contract or Contract card.
    if (kind === 'approve') onApproved?.();
    else onAnswered?.();
  });
  // Its number is in the header.
  const facts = [
    {label: 'Start date', value: contract.start || '—'},
    {label: 'End date', value: contract.end || 'No end date'},
  ];
  const body = (
    <>
      <s-stack direction="block" gap="base">
        {/* The seller declined their request: a box on top, which they can close, with a link to their reply. */}
        {contract.sellerMessage?.kind?.startsWith('declined') ? <DeclinedBanner number={contract.number} m={contract.sellerMessage} messageId={`${ids}-seller-message`} /> : null}
        {contract.changed && !onContractCard ? (
          <s-stack direction="inline" justifyContent="end">
            <s-link command="--show" commandFor={`${ids}-version-changes`}>
              What changed
            </s-link>
          </s-stack>
        ) : null}
        <s-query-container>
          <s-stack direction="block" gap="base">
            {onContractCard ? null : <ContractFacts id={`${ids}-locations`} where={contract.appliedLocations} dates={facts} />}
            {/* Pricing and Order limits, as the Contract card's. */}
            <TermBoxes terms={contract} ids={ids} number={contract.number} />
          </s-stack>
        </s-query-container>
        {canAddChanges || (cancelRequested && !endAsked && !versionWaits) ? <s-text color="subdued">Waiting for the seller to reply to your request.</s-text> : null}
        {!proposal && awaiting ? <s-text color="subdued">{`The version you approved still starts on ${contract.start || 'its start date'}.`}</s-text> : null}
        {versionWaits ? <s-text color="subdued">{`Version ${contract.newVersion} is waiting for your answer.`}</s-text> : null}
        {/* The seller's message sent with it (not a decline: that's the box on top), said so, opened on its own. */}
        {contract.sellerMessage?.kind === 'sent' && !endAsked ? (
          <s-paragraph color="subdued">
            {`The seller sent a message with this version on ${contract.sellerMessage.at}. `}
            <s-link command="--show" commandFor={`${ids}-seller-message`}>
              Seller’s message
            </s-link>
          </s-paragraph>
        ) : null}
        {endAsked ? (
          <s-paragraph color="subdued">
            {`The seller asked to cancel this contract on ${endAsked.at}. It still starts on ${contract.start || 'its start date'} unless you approve.`}
            {/* Their reason, in its own modal. */}
            {endAsked.message ? (
              <>
                {' '}
                <s-link command="--show" commandFor={`${ids}-end-message`}>
                  Seller’s message
                </s-link>
              </>
            ) : null}
          </s-paragraph>
        ) : null}
        {/* At the bottom, under what they answer: Activities log at the left, its actions at
            the right. */}
        {error?.kind === 'approve' ? <s-banner tone="critical">{error.text}</s-banner> : null}
        <CardActions logId={logId}>
          {endAsked ? (
            <>
              <s-button command="--show" commandFor={`${ids}-end-decline`} disabled={!!sending}>
                Decline
              </s-button>
              <s-button variant="primary" command="--show" commandFor={`${ids}-end-approve`} disabled={!!sending}>
                Approve cancellation
              </s-button>
            </>
          ) : null}
          {/* Request changes and Request cancellation in one menu (s-menu, below); once they
              asked for changes, only more of them. */}
          {awaiting ? null : canAskChanges || canAskCancel ? (
            <s-button commandFor={`${ids}-requests`} disabled={!!sending}>
              Request adjustment
            </s-button>
          ) : versionWaits ? (
            <s-button disabled>Request adjustment</s-button>
          ) : null}
          {awaiting && !versionCard ? (
            <s-button command="--show" commandFor={`${ids}-changes`} disabled={!!sending}>
              Request more changes
            </s-button>
          ) : null}
          {answerable ? (
            <s-button command="--show" commandFor={`${ids}-decline`} disabled={!!sending}>
              Decline
            </s-button>
          ) : null}
          {answerable ? (
            <s-button variant="primary" loading={sending === 'approve'} disabled={!!sending} onClick={() => send('approve')}>
              Approve
            </s-button>
          ) : null}
        </CardActions>
      </s-stack>
      {!awaiting && (canAskChanges || canAskCancel) ? (
        <s-menu id={`${ids}-requests`} accessibilityLabel="Upcoming contract requests">
          {canAskChanges ? (
            <s-button command="--show" commandFor={`${ids}-changes`}>
              Request changes
            </s-button>
          ) : null}
          {canAskCancel ? (
            <s-button tone="critical" command="--show" commandFor={`${ids}-cancel`}>
              Request cancellation
            </s-button>
          ) : null}
        </s-menu>
      ) : null}
      {/* Kept while they close after sending (their buttons are gone by then). */}
      {canAddChanges || (!proposal && changeable) ? (
        <MessageModal
          id={`${ids}-changes`}
          modalRef={changesModal}
          heading={`${awaiting ? 'Request more changes' : 'Request changes'} · ${contract.number}`}
          label="What should change?"
          value={message}
          setValue={setMessage}
          error={error}
          sending={sending}
          kind="changes"
          onSend={() => send('changes', message.trim())}
        />
      ) : null}
      {!proposal && contract.approval ? (
        <MessageModal
          id={`${ids}-cancel`}
          modalRef={cancelModal}
          heading={`Request cancellation · ${contract.number}`}
          label="Why do you want to cancel it?"
          value={reason}
          setValue={setReason}
          error={error}
          sending={sending}
          kind="cancel"
          critical
          onSend={() => send('cancel', reason.trim())}
        />
      ) : null}
      {/* A new contract declined: for a revised offer (what should change), or not wanted (why: the seller cancels it). */}
      {proposal && !versionCard ? (
        <s-modal ref={declineModal} id={`${ids}-decline`} heading={`Decline ${contract.number}?`}>
          <s-stack direction="block" gap="base">
            {error?.kind === 'changes' || error?.kind === 'cancel' ? <s-banner tone="critical">{error.text}</s-banner> : null}
            <s-choice-list
              label="Why do you decline it?"
              labelAccessibilityVisibility="exclusive"
              name={`${ids}-decline-choice`}
              values={choice ? [choice] : []}
              onChange={(e) => setChoice(/** @type {any} */ (e.currentTarget).values?.[0] || '')}
            >
              <s-choice value="revise">
                Send me a revised offer
                <s-text slot="details">The seller can update it and send it again.</s-text>
              </s-choice>
              <s-choice value="end">
                I don’t want this contract
                <s-text slot="details">The seller cancels it once they agree.</s-text>
              </s-choice>
            </s-choice-list>
            <s-text-area
              label={choice === 'end' ? 'Why don’t you want it?' : 'What should the seller change?'}
              value={note}
              rows={3}
              onInput={(e) => setNote(e.target.value)}
            />
          </s-stack>
          <s-button
            slot="primary-action"
            variant="primary"
            loading={sending === 'changes' || sending === 'cancel'}
            disabled={!choice || !note.trim() || !!sending}
            onClick={() => send(choice === 'revise' ? 'changes' : 'cancel', note.trim())}
          >
            Decline
          </s-button>
          <s-button slot="secondary-actions" command="--hide" commandFor={`${ids}-decline`}>
            Cancel
          </s-button>
        </s-modal>
      ) : null}
      {versionCard ? (
        <MessageModal
          id={`${ids}-decline`}
          modalRef={declineModal}
          heading={`Decline version ${contract.version} · ${contract.number}?`}
          note={`You keep version ${contract.inForce || contract.version - 1}, the one you approved: ${contract.running ? 'it stays in force' : 'it still starts on its date'}. The seller sees your message.`}
          label="Message to the seller (optional)"
          value={note}
          setValue={setNote}
          error={error}
          sending={sending}
          kind="decline"
          action="Decline"
          required={false}
          onSend={() => send('decline', note.trim())}
        />
      ) : null}
      {endAsked || sending === 'end-approve' || sending === 'end-decline' ? (
        <>
          {endAsked?.message ? <SellerMessage id={`${ids}-end-message`} number={contract.number} at={endAsked.at} message={endAsked.message} /> : null}
          <s-modal ref={endApproveModal} id={`${ids}-end-approve`} heading={`Approve cancelling ${contract.number}?`}>
            <s-stack direction="block" gap="base">
              {error?.kind === 'end-approve' ? <s-banner tone="critical">{error.text}</s-banner> : null}
              <s-text>It won’t start, and none of its prices or order limits will apply.</s-text>
            </s-stack>
            <s-button slot="primary-action" variant="primary" loading={sending === 'end-approve'} disabled={!!sending} onClick={() => send('end-approve', '', endAsked?.time)}>
              Approve cancellation
            </s-button>
            <s-button slot="secondary-actions" command="--hide" commandFor={`${ids}-end-approve`}>
              Cancel
            </s-button>
          </s-modal>
          <MessageModal
            id={`${ids}-end-decline`}
            modalRef={endDeclineModal}
            heading={`Decline cancelling ${contract.number}?`}
            note={`It still starts on ${contract.start || 'its start date'}.`}
            label="Message to the seller (optional)"
            value={why}
            setValue={setWhy}
            error={error}
            sending={sending}
            kind="end-decline"
            action="Decline"
            required={false}
            onSend={() => send('end-decline', why.trim(), endAsked?.time)}
          />
        </>
      ) : null}
      {contract.sellerMessage ? <SellerMessage id={`${ids}-seller-message`} number={contract.number} at={contract.sellerMessage.at} message={contract.sellerMessage.message} /> : null}
      {activities.length ? <ActivityLog id={`${ids}-activities`} number={contract.number} activities={activities} /> : null}
      {/* A new version: what it changes against the version they approved. A contract
          proposal sent again (a revised offer): against the offer before it. */}
      {contract.changed && !onContractCard ? <ChangesModal id={`${ids}-version-changes`} contract={contract} versionCard={versionCard} /> : null}
    </>
  );
  // Inside its contract's card (a new version picked there): its content alone.
  if (bare) return body;
  return (
    <ContractPart
      // Its name, as the Contract card's; its badge says where it stands (Awaiting your approval, Scheduled).
      // A new contract sent for their approval says so after its name ("2027 · Contract proposal").
      title={contract.name || (proposal ? 'Contract proposal' : 'Upcoming contract')}
      suffix={proposal && !versionCard && contract.name ? 'Contract proposal' : null}
      tipId={`${ids}-title`}
      // Scheduled stays whatever they asked; a proposal is Awaiting your approval while it's
      // theirs to answer, not once they answered it. Their request is the tag beside it, in
      // the same words as on an Active one — and on a proposal, the seller's decline of it
      // (they answer it again).
      status={proposal ? (answerable ? 'Awaiting your approval' : null) : 'Scheduled'}
      tag={
        waiting
          ? `Version ${waiting.version} waiting for your approval`
          : endAsked
          ? 'Cancellation requested by seller'
          : cancelRequested
            ? 'Cancellation request awaiting review'
            : awaiting
              ? 'Change request awaiting review'
              : proposal && declined
                ? response?.kind === 'cancel'
                  ? 'Cancellation request declined'
                  : 'Change request declined'
                : null
      }
      meta={contract.number}
      open={open}
    >
      {waiting ? (
        <s-stack direction="inline" justifyContent="end">
          <VersionPicker id={`${ids}-version`} current={contract} waiting={waiting} shown={shown} onChange={setShown} />
        </s-stack>
      ) : null}
      {waiting && shown === 'new' ? (
        <UpcomingContract
          bare
          proposal
          contract={waiting}
          ids={`${ids}-v${waiting.version}`}
          locationId={locationId}
          locationName={locationName}
          onApproved={onApproved || onAnswered}
          onAnswered={onAnswered}
        />
      ) : (
        body
      )}
    </ContractPart>
  );
}

// A contract card's links: Activities log and Version history (the ids of their modals).
function CardLinks({logId = null, historyId = null}) {
  if (!logId && !historyId) return null;
  return (
    <s-stack direction="inline" gap="base">
      {logId ? (
        <s-link command="--show" commandFor={logId}>
          Activities log
        </s-link>
      ) : null}
      {historyId ? (
        <s-link command="--show" commandFor={historyId}>
          Version history
        </s-link>
      ) : null}
    </s-stack>
  );
}

// A contract card's bottom row: its actions at the right and, given them, its links at
// the left.
function CardActions({logId = null, historyId = null, children}) {
  const actions = (
    <s-stack direction="inline" justifyContent="end" gap="small-200">
      {children}
    </s-stack>
  );
  if (!logId && !historyId) return actions;
  return (
    <s-stack direction="inline" justifyContent="space-between" alignItems="center" gap="base">
      <CardLinks logId={logId} historyId={historyId} />
      {actions}
    </s-stack>
  );
}

// What changed, in its modal: a new version (`versionCard`) against the one they
// approved, or a contract proposal sent again against the offer before it.
function ChangesModal({id, contract, versionCard = false}) {
  return (
    <s-modal
      id={id}
      heading={versionCard ? `What changed in version ${contract.version} · ${contract.number}` : `What changed · ${contract.number}`}
      size="large"
    >
      <s-stack direction="block" gap="base">
        <s-text color="subdued">
          {versionCard ? `Compared with version ${contract.inForce || contract.version - 1}, the one you approved.` : `Compared with the offer sent on ${contract.changedSince}.`}
        </s-text>
        <VersionChanged changed={contract.changed} />
      </s-stack>
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// What each answer reads as in the Activities log.
// `updated`: the seller changed it before activating it (no new version; its note says what).
// `decline`: they declined a new version; `version-withdrawn`: the seller withdrew one
// before they answered it. `end-*`: the seller's request to end it (its note: why) and
// their answer. `*-declined`: the seller declined their request (withDeclines).
const ACTIVITY_TITLE = {
  approve: 'Approved',
  changes: 'Changes requested',
  cancel: 'Cancellation requested',
  'changes-declined': 'Change request declined',
  'cancel-declined': 'Cancellation request declined',
  updated: 'Updated by seller',
  decline: 'Declined',
  'version-withdrawn': 'Withdrawn by seller',
  'end-request': 'End requested by seller',
  'end-approve': 'Ending approved',
  'end-decline': 'Ending declined',
  'end-withdrawn': 'End request withdrawn',
  'end-lapsed': 'Request lapsed',
};
// The same for the seller's request to cancel one that hadn't started (`cancel`).
const CANCEL_ASK_TITLE = {
  'end-request': 'Cancellation requested by seller',
  'end-approve': 'Cancellation approved',
  'end-decline': 'Cancellation declined',
  'end-withdrawn': 'Cancellation request withdrawn',
  'end-lapsed': 'Cancellation request lapsed: it started',
};
const titleOf = (a) => (a.cancel && CANCEL_ASK_TITLE[a.kind]) || ACTIVITY_TITLE[a.kind] || 'Request';
// A request opens on its own screen — and a decline, theirs or the seller's, with its message.
const opensOwn = (a) => a.kind === 'changes' || a.kind === 'cancel' || ((a.seller || a.kind === 'end-decline' || a.kind === 'decline') && !!a.message);
// The log (newest first) with the seller's decline of a request on its own line (`seller`),
// just after the request: nothing else is answered until then. Requests for changes sent
// one after another are declined together, with one reply: one line, after the last.
const declinedTogether = (a, next) =>
  a.kind === 'changes' && next?.kind === 'changes' && next.status === 'Declined' && next.reply?.at === a.reply.at && next.reply?.message === a.reply.message;
const withDeclines = (activities) =>
  activities.flatMap((a, i) =>
    a.status === 'Declined' && a.reply && !declinedTogether(a, activities[i - 1])
      ? [{kind: `${a.kind}-declined`, seller: true, version: a.version, at: a.reply.at, message: a.reply.message}, a]
      : [a],
  );

// A contract's Activities log (its link beside the name on the Contract proposal and
// Upcoming contract cards; on the Contract card, beside Version history, or beside the
// actions while a new version waits): every answer its buyers sent, newest first —
// Approved, Changes requested, Cancellation requested — and the seller's decline of a
// request (By seller), with the version, who and the date. A request opens (›) on its own
// screen: where it stands, its message and, when
// the seller declined it, their reply. One modal switching screens, as Version history
// (a modal can't open another).
// From the backend (api/customer/portal.js activitiesOf).
function ActivityLog({id, number, activities}) {
  const [shown, setShown] = useState(null); // the activity open, by number
  // Numbered from the first one, so a new one doesn't renumber the rest.
  const lines = withDeclines(activities);
  const numbered = lines.map((a, i) => ({...a, n: lines.length - i}));
  const q = numbered.find((a) => a.n === shown && opensOwn(a));
  return (
    <s-modal id={id} heading={q ? `${titleOf(q)} · ${number}` : `Activities log · ${number}`} onAfterHide={() => setShown(null)}>
      {q ? (
        <RequestScreen request={q} />
      ) : (
        <s-stack direction="block" gap="base">
          {numbered.map((a, i) => {
            // A request opens on its own screen; an approval or a seller's change doesn't.
            const opens = opensOwn(a);
            const row = (
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto auto" gap="base" alignItems="center">
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">{titleOf(a)}</s-text>
                  <s-text color="subdued">
                    {a.kind === 'updated' || a.kind === 'end-request'
                      ? [a.version ? `Version ${a.version}` : null, a.note || 'Sent again'].filter(Boolean).join(' · ')
                      : [a.version ? `Version ${a.version}` : null, a.seller ? 'By seller' : a.mine ? 'By you' : a.by ? `By ${a.by}` : null].filter(Boolean).join(' · ')}
                  </s-text>
                </s-stack>
                {a.at ? <s-text color="subdued">{a.at}</s-text> : <s-box />}
                {opens ? <s-icon type="chevron-right" /> : <s-box />}
              </s-grid>
            );
            return (
              <s-stack key={a.n} direction="block" gap="base">
                {i ? <s-divider /> : null}
                {opens ? (
                  <s-clickable onClick={() => setShown(a.n)} accessibilityLabel={`Open ${titleOf(a).toLowerCase()} from ${a.at || ''}`}>
                    {row}
                  </s-clickable>
                ) : (
                  row
                )}
              </s-stack>
            );
          })}
        </s-stack>
      )}
      {q ? (
        <s-button slot="secondary-actions" onClick={() => setShown(null)}>
          Back to activities
        </s-button>
      ) : null}
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// One request on its own screen: where it stands, their message (who sent it and
// when) and the seller's reply when they declined it.
function RequestScreen({request: q}) {
  const from = q.seller ? 'Seller’s reply' : q.mine ? 'Your message' : `Message from ${q.by || 'your team'}`;
  return (
    <s-stack direction="block" gap="base">
      {q.status ? (
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-text color="subdued">Status</s-text>
          <s-badge>{q.status}</s-badge>
        </s-stack>
      ) : null}
      <s-stack direction="block" gap="small-300">
        <s-text color="subdued">{q.at ? `${from} · ${q.at}` : from}</s-text>
        <s-text>{q.message}</s-text>
      </s-stack>
      {q.reply ? (
        <s-stack direction="block" gap="small-300">
          <s-text color="subdued">{q.reply.at ? `Seller’s reply · ${q.reply.at}` : 'Seller’s reply'}</s-text>
          <s-text>{q.reply.message}</s-text>
        </s-stack>
      ) : null}
    </s-stack>
  );
}

// The contract's Version history (its button on the contract card): its versions,
// newest first — "Version 3", its note, how many changes, its date — each with a ›
// that opens that version on its own screen: What changed and Configuration as tabs.
// One modal switching screens, as a modal can't open another.
function ContractHistory({contract, id = 'contract-history'}) {
  const [shown, setShown] = useState(null); // the version open
  const v = contract.history.find((h) => h.version === shown && h.view);
  return (
    <s-modal
      id={id}
      heading={v ? `${contract.number} · ${v.view.name}` : `Version history · ${contract.number}`}
      size="large"
      onAfterHide={() => setShown(null)}
    >
      {v ? (
        <VersionScreen key={v.version} version={v} />
      ) : (
        <s-stack direction="block" gap="base">
          {contract.history.map((h, i) => {
            const n = changeCount(h.view?.changed);
            const head = (
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto auto" gap="base" alignItems="center">
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">{`Version ${h.version}`}</s-text>
                  {h.note ? <s-text color="subdued">{h.note}</s-text> : null}
                  {n ? (
                    <s-text color="subdued" type="small">
                      {changesText(n)}
                    </s-text>
                  ) : null}
                </s-stack>
                <s-text color="subdued">{h.date}</s-text>
                {h.view ? <s-icon type="chevron-right" /> : <s-box />}
              </s-grid>
            );
            return (
              <s-stack key={i} direction="block" gap="base">
                {i ? <s-divider /> : null}
                {h.view ? (
                  <s-clickable onClick={() => setShown(h.version)} accessibilityLabel={`Open version ${h.version}`}>
                    {head}
                  </s-clickable>
                ) : (
                  head
                )}
              </s-stack>
            );
          })}
        </s-stack>
      )}
      {v ? (
        <s-button slot="secondary-actions" onClick={() => setShown(null)}>
          Back to versions
        </s-button>
      ) : null}
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// How many changes a version made: each contract fact, each term added or removed,
// and each line of a changed term (its rename alone counts one).
const changeCount = (changed) =>
  changed ? changed.contract.length + changed.terms.reduce((n, t) => n + (t.change === 'Changed' ? Math.max(t.lines.length, 1) : 1), 0) : 0;
const changesText = (n) => `${n} change${n === 1 ? '' : 's'}`;

// One version on its own screen: What changed and Configuration as tabs.
function VersionScreen({version}) {
  const [tab, setTab] = useState('changes');
  return (
    <s-stack direction="block" gap="base">
      <s-stack direction="inline" gap="small-200">
        <s-press-button pressed={tab === 'changes'} onClick={() => setTab('changes')}>
          What changed
        </s-press-button>
        <s-press-button pressed={tab === 'config'} onClick={() => setTab('config')}>
          Configuration
        </s-press-button>
      </s-stack>
      {tab === 'changes' ? <VersionChanged changed={version.view.changed} /> : <VersionView version={version} />}
    </s-stack>
  );
}

// One version as the B2B admin's version view (ContractVersionModal) shows it: a box
// with its status, dates, where it applied and which version, then its Terms — Base
// pricing, Quantity pricing and Order limits, each with how many — a row per term
// (a pricing's priority number first, lowest first) with what it does in one line,
// and a chevron that opens its settings.
function VersionView({version}) {
  const view = version.view;
  const [opened, setOpened] = useState([]); // `${group}-${row}` showing their settings
  const toggle = (key) => setOpened((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  return (
    <s-stack direction="block" gap="base">
      <s-box border="base" borderRadius="base" padding="base">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 480px) 3fr 2fr, 1fr" gap="base">
            <VersionInfo label="Status">
              <s-badge>{view.status}</s-badge>
            </VersionInfo>
            <VersionInfo label="Dates">
              <s-text type="strong">{view.dates}</s-text>
            </VersionInfo>
            <VersionInfo label="Applies to">
              <s-text type="strong">{view.appliesTo}</s-text>
            </VersionInfo>
            <VersionInfo label="Version">
              <s-text type="strong">{`Version ${version.version}${view.latest ? ' (latest)' : ''}`}</s-text>
            </VersionInfo>
          </s-grid>
        </s-query-container>
      </s-box>
      <s-heading>Terms</s-heading>
      {view.groups.map((g, gi) => (
        <s-box key={g.title} border="base" borderRadius="base" overflow="hidden">
          <s-box background="subdued" paddingBlock="small-300" paddingInline="small">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-icon type={g.icon} />
              <s-text type="strong">{g.title}</s-text>
              <s-badge>{String(g.terms.length)}</s-badge>
            </s-stack>
          </s-box>
          {g.terms.length ? (
            g.terms.map((t, ti) => {
              const key = `${gi}-${ti}`;
              const open = opened.includes(key);
              return (
                <s-stack key={key} direction="block" gap="none">
                  <s-divider />
                  <s-box paddingBlock="small-200" paddingInline="small">
                    <s-stack direction="block" gap="small-200">
                      <s-grid gridTemplateColumns={t.priority != null ? 'auto minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto'} gap="small" alignItems="center">
                        {t.priority != null ? (
                          <s-box border="base" borderRadius="max" paddingInline="small-200" accessibilityLabel={`Priority ${t.priority}`}>
                            <s-text>{String(t.priority)}</s-text>
                          </s-box>
                        ) : null}
                        <s-stack direction="block" gap="small-500">
                          <s-text>{t.name}</s-text>
                          <s-text color="subdued" type="small">
                            {t.summary}
                          </s-text>
                        </s-stack>
                        {t.settings.length ? (
                          <s-clickable onClick={() => toggle(key)} accessibilityLabel={`${open ? 'Hide' : 'Show'} settings of ${t.name}`}>
                            <s-icon type={open ? 'chevron-up' : 'chevron-down'} />
                          </s-clickable>
                        ) : (
                          <s-box />
                        )}
                      </s-grid>
                      {open ? <TermSettings sections={t.settings} /> : null}
                    </s-stack>
                  </s-box>
                </s-stack>
              );
            })
          ) : (
            <s-stack direction="block" gap="none">
              <s-divider />
              <s-box paddingBlock="small-200" paddingInline="small">
                <s-text color="subdued">None</s-text>
              </s-box>
            </s-stack>
          )}
        </s-box>
      ))}
    </s-stack>
  );
}

// What a version changed against the one before it (its What changed tab): the
// contract's own changes (name, dates, where it applies), then a row per term it
// added, removed or changed, with its group, how it changed and how many lines. A
// changed term opens (collapsible) to the settings lines that changed, the old value
// struck through. The first version has none to compare with.
function VersionChanged({changed}) {
  const [opened, setOpened] = useState([]); // changed terms showing their lines
  const flip = (i) => setOpened((is) => (is.includes(i) ? is.filter((x) => x !== i) : [...is, i]));
  const row = (children, key, first) => (
    <s-stack key={key} direction="block" gap="none">
      {first ? null : <s-divider />}
      <s-box paddingBlock="small-200" paddingInline="small">
        {children}
      </s-box>
    </s-stack>
  );
  if (!changed) return <s-text color="subdued">The contract’s first version.</s-text>;
  if (!changed.contract.length && !changed.terms.length) return <s-text color="subdued">No changes to the contract’s terms.</s-text>;
  return (
    <s-box border="base" borderRadius="base" overflow="hidden">
      {changed.contract.map((c, i) =>
        row(
          <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200">
            <s-text>{c.label}</s-text>
            <s-stack direction="inline" gap="small-200">
              <s-text color="subdued" type="redundant">
                {c.before}
              </s-text>
              <s-text type="strong">{c.value}</s-text>
            </s-stack>
          </s-grid>,
          c.label,
          i === 0,
        ),
      )}
      {changed.terms.map((t, i) => {
        const open = opened.includes(i);
        const lines = t.lines.length;
        const head = (
          <s-grid gridTemplateColumns={lines ? 'auto minmax(0, 1fr) auto' : 'minmax(0, 1fr) auto'} gap="small" alignItems="center">
            {lines ? <s-icon type={open ? 'chevron-down' : 'chevron-right'} /> : null}
            <s-stack direction="block" gap="small-500">
              <s-text>{t.name}</s-text>
              <s-text color="subdued" type="small">
                {t.was ? `${t.group} · was ${t.was}` : t.group}
              </s-text>
            </s-stack>
            <s-badge tone={t.change === 'Removed' ? 'critical' : 'auto'}>{lines ? `${t.change} · ${lines}` : t.change}</s-badge>
          </s-grid>
        );
        return row(
          <s-stack direction="block" gap="small-200">
            {lines ? (
              <s-clickable onClick={() => flip(i)} accessibilityLabel={`${open ? 'Hide' : 'Show'} what changed in ${t.name}`}>
                {head}
              </s-clickable>
            ) : (
              head
            )}
            {open ? t.lines.map((l, j) => <ChangedLine key={j} line={l} />) : null}
          </s-stack>,
          `t-${i}`,
          i === 0 && !changed.contract.length,
        );
      })}
    </s-box>
  );
}

// A settings line a version changed: its text (a line without a value — a quantity
// pricing's Products — its old text struck through above it) and, under it, its section and how
// it changed; its value on the right, the old one struck through before it.
function ChangedLine({line}) {
  const removed = line.change === 'Removed';
  const whole = line.value == null;
  return (
    <s-box border="base" borderRadius="base" paddingBlock="small-300" paddingInline="small">
      <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200">
        <s-stack direction="block" gap="small-500">
          {whole && line.before ? (
            <s-text color="subdued" type="redundant">
              {line.before}
            </s-text>
          ) : null}
          <s-text type={removed ? 'redundant' : undefined}>{line.text}</s-text>
          <s-text color="subdued" type="small">
            {[line.section, line.note, line.change].filter(Boolean).join(' · ')}
          </s-text>
        </s-stack>
        {whole ? (
          <s-box />
        ) : (
          <s-stack direction="inline" gap="small-200">
            {line.before ? (
              <s-text color="subdued" type="redundant">
                {line.before}
              </s-text>
            ) : null}
            <s-text type={removed ? 'redundant' : 'strong'}>{line.value}</s-text>
          </s-stack>
        )}
      </s-grid>
    </s-box>
  );
}

// A fact in a version's box: a small label over its value.
function VersionInfo({label, children}) {
  return (
    <s-stack direction="block" gap="small-400">
      <s-text color="subdued" type="small">
        {label}
      </s-text>
      {children}
    </s-stack>
  );
}

// A pricing's or limit's settings, as the admin's: a block per section (Pricing
// rules, Product overrides…), a header, then each line with its note under it and
// its value on the right. A long section shows its first SETTINGS_SHOWN lines; Show
// all shows the rest.
const SETTINGS_SHOWN = 5;
function TermSettings({sections}) {
  const [all, setAll] = useState([]); // sections showing every line
  const flip = (label) => setAll((labels) => (labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label]));
  return (
    <s-stack direction="block" gap="small">
      {sections.map((sec) => (
        <s-box key={sec.label} border="base" borderRadius="base" overflow="hidden">
          <s-box background="subdued" paddingBlock="small-300" paddingInline="small">
            <s-text type="strong">{sec.label}</s-text>
          </s-box>
          {(all.includes(sec.label) ? sec.items : sec.items.slice(0, SETTINGS_SHOWN)).map((it, i) => (
            <s-stack key={i} direction="block" gap="none">
              <s-divider />
              <s-box paddingBlock="small-300" paddingInline="small">
                <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="small-200">
                  <s-stack direction="block" gap="small-500">
                    <s-text>{it.text}</s-text>
                    {it.note ? (
                      <s-text color="subdued" type="small">
                        {it.note}
                      </s-text>
                    ) : null}
                  </s-stack>
                  {it.value ? <s-text type="strong">{it.value}</s-text> : <s-box />}
                </s-grid>
              </s-box>
            </s-stack>
          ))}
          {sec.items.length > SETTINGS_SHOWN ? (
            <s-stack direction="block" gap="none">
              <s-divider />
              <s-box paddingBlock="small-300" paddingInline="small">
                <s-link onClick={() => flip(sec.label)}>{all.includes(sec.label) ? 'Show less' : `Show all (${sec.items.length})`}</s-link>
              </s-box>
            </s-stack>
          ) : null}
        </s-box>
      ))}
    </s-stack>
  );
}

// A limit's rules as a table: what each applies to (its kind under) and the limit.
function LimitTable({detail}) {
  return (
      <s-stack direction="block" gap="small-200">
        <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
          <s-text color="subdued">Applies to</s-text>
          <s-text color="subdued">Limit</s-text>
        </s-grid>
        {detail.rows.map((r, j) => (
          <s-stack key={j} direction="block" gap="small-200">
            <s-divider />
            <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
              <s-stack direction="block" gap="small-500">
                <s-text>{r.on}</s-text>
                {r.note ? (
                  <s-text color="subdued" type="small">
                    {r.note}
                  </s-text>
                ) : null}
              </s-stack>
              <s-text type="strong">{r.limit}</s-text>
            </s-grid>
          </s-stack>
        ))}
      </s-stack>
  );
}

// A pricing's rules as a table: what each covers and its price, then its own prices.
function RulesTable({details}) {
  const table = [...details.rows, ...details.own.map((o) => ({on: o.title, adjust: o.adjust}))];
  return (
    <s-stack direction="block" gap="small-200">
      <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
        <s-text color="subdued">Applies to</s-text>
        <s-text color="subdued">Price</s-text>
      </s-grid>
      {table.map((r, j) => (
        <s-stack key={`${j}-${r.on}`} direction="block" gap="small-200">
          <s-divider />
          <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
            <s-text>{r.on}</s-text>
            <s-text type="strong">{r.adjust}</s-text>
          </s-grid>
        </s-stack>
      ))}
    </s-stack>
  );
}

// A quantity pricing's rules in full, as the B2B app's version view words them
// (backend termSettings): its products, its quantity ranges with their discount, and
// the price the discount comes off — each a label over its lines.
function SettingsTable({sections}) {
  return (
    <s-stack direction="block" gap="large">
      {sections.map((s) => (
        <s-stack key={s.label} direction="block" gap="small-200">
          <s-text color="subdued">{s.label}</s-text>
          {s.items.map((it, j) => (
            <s-stack key={`${j}-${it.text}`} direction="block" gap="small-200">
              <s-divider />
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base">
                <s-stack direction="block" gap="small-300">
                  <s-text>{it.text}</s-text>
                  {it.note ? <s-text color="subdued">{it.note}</s-text> : null}
                </s-stack>
                {it.value ? <s-text type="strong">{it.value}</s-text> : <s-box />}
              </s-grid>
            </s-stack>
          ))}
        </s-stack>
      ))}
    </s-stack>
  );
}

// The contract's base or quantity pricings (the View details of its "Base pricing" or
// "Quantity pricing" line), listed as the Activities log lists answers: each with its
// rule, opening (›) its rules on their own screen. With `previews` (base pricing),
// Preview prices: on the list, the final price of every product they price; on a
// pricing, its own. One modal switching screens (a modal can't open another).
function PricingList({id, title, number, names, contract, previews = false}) {
  const [open, setOpen] = useState(null); // the pricing open, by its place in `names`
  const [showPrices, setShowPrices] = useState(false);
  const name = open == null ? null : names[open];
  const details = name ? contract.details?.[name] : null;
  const prices = previews ? (contract.prices || []).filter((e) => (name ? e.pricing === name : names.includes(e.pricing))) : [];
  const close = () => {
    setOpen(null);
    setShowPrices(false);
  };
  return (
    <s-modal
      id={id}
      heading={showPrices ? `Preview prices · ${name || title}` : name || (number ? `${title} · ${number}` : title)}
      size={name || showPrices ? 'large' : undefined}
      onAfterHide={close}
    >
      {showPrices ? (
        <PriceList entries={prices} empty="This pricing covers no products." />
      ) : name && details ? (
        details.sections ? <SettingsTable sections={details.sections} /> : <RulesTable details={details} />
      ) : !names.length ? (
        <s-text color="subdued">{`No ${title.toLowerCase()}.`}</s-text>
      ) : (
        <s-stack direction="block" gap="base">
          {names.map((p, i) => {
            const opens = !!contract.details?.[p];
            const row = (
              <s-grid gridTemplateColumns="minmax(0, 1fr) auto" gap="base" alignItems="center">
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">{p}</s-text>
                  {contract.rules?.[p] ? <s-text color="subdued">{contract.rules[p]}</s-text> : null}
                </s-stack>
                {opens ? <s-icon type="chevron-right" /> : <s-box />}
              </s-grid>
            );
            return (
              <s-stack key={`${i}-${p}`} direction="block" gap="base">
                {i ? <s-divider /> : null}
                {opens ? (
                  <s-clickable onClick={() => setOpen(i)} accessibilityLabel={`Open ${p}`}>
                    {row}
                  </s-clickable>
                ) : (
                  row
                )}
              </s-stack>
            );
          })}
        </s-stack>
      )}
      {showPrices ? (
        <s-button slot="secondary-actions" onClick={() => setShowPrices(false)}>
          {name ? 'Back to rules' : `Back to ${title.toLowerCase()}`}
        </s-button>
      ) : null}
      {name && !showPrices ? (
        <s-button slot="secondary-actions" onClick={close}>
          {`Back to ${title.toLowerCase()}`}
        </s-button>
      ) : null}
      {!showPrices && prices.length ? (
        <s-button slot="secondary-actions" onClick={() => setShowPrices(true)}>
          Preview prices
        </s-button>
      ) : null}
      <s-button slot="secondary-actions" command="--hide" commandFor={id}>
        Close
      </s-button>
    </s-modal>
  );
}

// A product in Preview prices: what the buyer pays and, under it, the store price
// struck through and how much off.
function PriceRow({e}) {
  return (
    <s-grid gridTemplateColumns="auto minmax(0, 1fr) auto" gap="base" alignItems="center">
      {e.image ? <s-product-thumbnail src={e.image} alt="" size="small" /> : <s-box />}
      <s-text>{e.title}</s-text>
      <s-stack direction="block" gap="small-300" alignItems="end">
        <s-text type="strong">{money(e.pays)}</s-text>
        {e.off ? (
          <s-stack direction="inline" gap="small-200">
            <s-text color="subdued" type="redundant">{money(e.store)}</s-text>
            <s-text color="subdued">{e.off > 0 ? `${e.off}% off` : `${-e.off}% over`}</s-text>
          </s-stack>
        ) : null}
      </s-stack>
    </s-grid>
  );
}

// Preview prices: each product with what the buyer pays and, under it, how much
// that is off the store price — search and sort as the B2B app's (its contract
// editor's). The contract's Preview prices and a pricing's (its View details).
const PREVIEW_SORTS = [
  {label: 'Product A–Z', value: 'title-asc'},
  {label: 'Product Z–A', value: 'title-desc'},
  {label: 'Store price: low to high', value: 'store-asc'},
  {label: 'Store price: high to low', value: 'store-desc'},
  {label: 'You pay: low to high', value: 'pays-asc'},
  {label: 'You pay: high to low', value: 'pays-desc'},
  {label: 'Biggest discount', value: 'off-desc'},
];

function PriceList({entries, empty}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('title-asc');
  const q = query.trim().toLowerCase();
  const filtered = q ? entries.filter((e) => e.title.toLowerCase().includes(q) || (e.sku || '').toLowerCase().includes(q)) : entries;
  const amount = (m) => Number(m.amount);
  const sorted = [...filtered].sort((a, b) => {
    switch (sort) {
      case 'title-desc': return b.title.localeCompare(a.title);
      case 'store-asc': return amount(a.store) - amount(b.store);
      case 'store-desc': return amount(b.store) - amount(a.store);
      case 'pays-asc': return amount(a.pays) - amount(b.pays);
      case 'pays-desc': return amount(b.pays) - amount(a.pays);
      case 'off-desc': return b.off - a.off;
      default: return a.title.localeCompare(b.title);
    }
  });

  return (
    <s-stack direction="block" gap="base">
      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size > 480px) 1fr 240px, 1fr" gap="base">
          <s-text-field label="Search products" value={query} onInput={(e) => setQuery(/** @type {HTMLInputElement} */ (e.currentTarget).value)} />
          <s-select label="Sort by" value={sort} onChange={(e) => setSort(/** @type {HTMLSelectElement} */ (e.currentTarget).value)}>
            {PREVIEW_SORTS.map((o) => (
              <s-option key={o.value} value={o.value}>
                {o.label}
              </s-option>
            ))}
          </s-select>
        </s-grid>
      </s-query-container>
      {sorted.length ? (
        <s-stack direction="block" gap="base">
          {sorted.map((e, i) => (
            <s-stack key={e.id} direction="block" gap="base">
              {i ? <s-divider /> : null}
              <PriceRow e={e} />
            </s-stack>
          ))}
        </s-stack>
      ) : (
        <s-text color="subdued">{entries.length ? `No products match “${query.trim()}”.` : empty}</s-text>
      )}
    </s-stack>
  );
}

// ── Orders ───────────────────────────────────────────────────────────────────
// The buyer's orders at this location and their order requests — orders over their
// limit sent to the seller for review — in one list, newest first, one card each
// (its products' images, status, number and total). An approved request waits for
// the buyer to complete checkout from the invoice the seller sent; paid, it's an
// order, marked as approved after review. The status views (All, Waiting for
// review, Fulfilled…, each with its count) show one status.
const STATUS_ORDER = ['Waiting for review', 'Awaiting checkout', 'Unfulfilled', 'Paid', 'Fulfilled', 'Declined', 'Cancelled'];
const statusRank = (status) => (STATUS_ORDER.includes(status) ? STATUS_ORDER.indexOf(status) : STATUS_ORDER.length);
const REQUEST_STATUS = {waiting: 'Waiting for review', invoiced: 'Awaiting checkout', approved: 'Unfulfilled', declined: 'Declined'};

function orderStatus(o) {
  if (o.cancelledAt) return 'Cancelled';
  if (o.fulfillmentStatus === 'FULFILLED') return 'Fulfilled';
  if (o.financialStatus === 'PAID') return 'Paid';
  return 'Unfulfilled';
}

function portalItems(orders, requests, location) {
  const here = (o) => !location || numId(o.purchasingEntity?.location?.id) === numId(location.id);
  const placed = orders.filter(here);
  // A paid request is its order: the order card says it was approved after review.
  const approvedFor = (o) => requests.find((r) => r.order && numId(r.order.id) === numId(o.id));
  return [
    ...placed.map((o) => {
      const request = approvedFor(o);
      return {
        key: o.id,
        title: `Order ${o.name}`,
        number: o.name,
        date: o.processedAt,
        status: orderStatus(o),
        total: o.totalPrice,
        images: o.lineItems.nodes.map((l) => l.image?.url || null),
        count: o.lineItems.nodes.length,
        note: request ? `Approved after review${request.reason ? ` · ${request.reason}` : ''}` : null,
        order: o,
      };
    }),
    ...requests
      .filter((r) => !(r.order && placed.some((o) => numId(o.id) === numId(r.order.id))))
      .map((r) => ({
        key: r.id,
        title: r.order ? `Order ${r.order.name}` : 'Order request',
        number: r.name,
        date: r.createdAt,
        status: REQUEST_STATUS[r.status] || REQUEST_STATUS.waiting,
        total: r.total,
        images: r.lines.map((l) => l.image),
        count: r.lines.length,
        note: r.reason,
        request: r,
      })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

function PortalOrders({items, loading, locationName, hasRequests, onOpen}) {
  const [view, setView] = useState('all');
  // The statuses there are, in order; a view whose last order left falls back to All.
  const statuses = [...new Set(items.map((it) => it.status))].sort((a, b) => statusRank(a) - statusRank(b));
  const current = statuses.includes(view) ? view : 'all';
  const shown = current === 'all' ? items : items.filter((it) => it.status === current);
  const viewButton = (id, label, n) => (
    <s-press-button key={id} pressed={current === id} onClick={() => setView(id)}>
      {`${label} ${n}`}
    </s-press-button>
  );
  const open = (it) => (it.request ? onOpen(it.request.id) : shopify.navigation.navigate(`shopify:customer-account/orders/${numId(it.order.id)}`));

  return (
    <s-section heading="Orders">
      <s-stack direction="block" gap="base">
        {loading ? <s-spinner accessibilityLabel="Loading orders" /> : null}
        {!loading && items.length === 0 ? <s-text color="subdued">No orders yet. Orders placed for your account will appear here.</s-text> : null}
        {!loading && items.length > 0 ? (
          <s-stack direction="block" gap="base">
            <s-text color="subdued">
              {`Open an order and choose Request a quote to reuse its products in a new quote request.${hasRequests ? ' Orders over your limit wait for the seller’s review before they’re placed.' : ''}`}
            </s-text>
            {statuses.length > 1 ? (
              <s-stack direction="inline" gap="small-200">
                {viewButton('all', 'All', items.length)}
                {statuses.map((st) => viewButton(st, st, items.filter((it) => it.status === st).length))}
              </s-stack>
            ) : null}
            {/* Scrolling inside the panel (about two rows of cards), not down the page. */}
            <s-scroll-box maxBlockSize="900px">
              <s-query-container>
                <s-grid gridTemplateColumns="@container (inline-size > 600px) 1fr 1fr 1fr, 1fr" gap="base">
                  {shown.map((it) => (
                    <OrderCard key={it.key} item={it} locationName={locationName} onOpen={() => open(it)} />
                  ))}
                </s-grid>
              </s-query-container>
            </s-scroll-box>
          </s-stack>
        ) : null}
      </s-stack>
    </s-section>
  );
}

// Up to four product images, the rest as "+N", as on Shopify's order cards.
function OrderImages({images, count}) {
  const shown = images.filter(Boolean).slice(0, 4);
  if (!shown.length) return null;
  return (
    <s-image-group totalItems={count}>
      {shown.map((src, i) => <s-image key={i} src={src} alt="" aspectRatio="1" objectFit="cover" borderRadius="base" />)}
    </s-image-group>
  );
}

function OrderCard({item, locationName, onOpen}) {
  const invoice = item.request?.invoiceUrl;
  return (
    <s-box border="base" borderRadius="base" padding="base">
      <s-stack direction="block" gap="base">
        <s-clickable onClick={onOpen} accessibilityLabel={`Open ${item.title}`}>
          <s-stack direction="block" gap="small-200">
            <OrderImages images={item.images} count={item.count} />
            <s-heading>{item.status}</s-heading>
            <s-text color="subdued">{`${item.number} · ${money(item.total)} ${item.total?.currencyCode || ''}`}</s-text>
            {locationName ? <s-text color="subdued">{locationName}</s-text> : null}
          </s-stack>
        </s-clickable>
        {invoice ? <s-button href={invoice} target="_blank">Complete checkout</s-button> : null}
      </s-stack>
    </s-box>
  );
}

// ── An order request's page ──────────────────────────────────────────────────
// Laid out like Shopify's order page: where it stands, its products and totals, then
// contact, address and payment. It was sent, not placed; an approved one is checked
// out from the seller's invoice.
const STATUS_DETAIL = {
  'Waiting for review': 'It’s over your limit, so the seller reviews it before it’s placed. You’ll get an email when they decide.',
  'Awaiting checkout': 'The seller approved it and emailed you an invoice. Complete checkout to place the order.',
  Unfulfilled: 'We’re preparing these items for shipping.',
  Declined: 'The seller declined it, so it wasn’t placed and you weren’t charged.',
};

function RequestPage({item, email, business, onBack}) {
  const r = item.request;
  const toCheckout = ['Waiting for review', 'Awaiting checkout'].includes(item.status);
  const shipTo = business?.shipTo || null;
  const info = [
    email && {label: 'Contact', lines: [email]},
    shipTo && {label: 'Ship to', lines: shipTo},
    business?.paymentTerms && {label: 'Payment', lines: [business.paymentTerms]},
    r.note && {label: 'Your note', lines: [r.note]},
  ].filter(Boolean);
  return (
    <s-page heading={item.title} subheading={`Sent ${formatDate(item.date)}`} inlineSize="large">
      <s-button slot="breadcrumb-actions" accessibilityLabel="Back to B2B Portal" onClick={onBack} />
      {r.invoiceUrl ? (
        <s-button slot="primary-action" variant="primary" href={r.invoiceUrl} target="_blank">
          Complete checkout
        </s-button>
      ) : null}

      <s-stack direction="block" gap="base">
        <s-section heading={item.status}>
          <s-stack direction="block" gap="small-200">
            <s-text color="subdued">{STATUS_DETAIL[item.status]}</s-text>
            {item.note ? <s-text color="subdued">{item.note}</s-text> : null}
            {r.message ? (
              <s-box background="subdued" borderRadius="base" padding="base">
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">Message from the seller</s-text>
                  <s-text>{r.message}</s-text>
                </s-stack>
              </s-box>
            ) : null}
          </s-stack>
        </s-section>

        <s-section>
          <s-stack direction="block" gap="base">
            {r.lines.map((l, i) => (
              <s-grid key={i} gridTemplateColumns="auto 1fr auto" gap="base" alignItems="center">
                {l.image ? <s-product-thumbnail src={l.image} alt="" totalItems={l.quantity} /> : <s-text>{`×${l.quantity}`}</s-text>}
                <s-text>{l.variantTitle ? `${l.title} (${l.variantTitle})` : l.title}</s-text>
                <s-text>{money(l.total)}</s-text>
              </s-grid>
            ))}
            <s-divider />
            <s-grid gridTemplateColumns="1fr auto" gap="small-200">
              <s-text>Subtotal</s-text>
              <s-text>{money(r.subtotal)}</s-text>
              {toCheckout ? <s-text>Shipping</s-text> : null}
              {toCheckout ? <s-text color="subdued">Calculated at checkout</s-text> : null}
              {toCheckout ? <s-text>Taxes</s-text> : null}
              {toCheckout ? <s-text color="subdued">Calculated at checkout</s-text> : null}
              <s-text type="strong">Total</s-text>
              <s-text type="strong">{`${r.total.currencyCode} ${money(r.total)}`}</s-text>
            </s-grid>
          </s-stack>
        </s-section>

        {info.length ? (
          <s-section>
            <s-stack direction="block" gap="base">
              {info.map((x) => (
                <s-grid key={x.label} gridTemplateColumns="8em 1fr" gap="base">
                  <s-text color="subdued">{x.label}</s-text>
                  <s-stack direction="block" gap="none">
                    {x.lines.map((line, i) => <s-text key={i}>{line}</s-text>)}
                  </s-stack>
                </s-grid>
              ))}
            </s-stack>
          </s-section>
        ) : null}
      </s-stack>
    </s-page>
  );
}

function BusinessRegistration({registration}) {
  if (!registration) {
    return <s-section><s-spinner accessibilityLabel="Loading business account status" /></s-section>;
  }

  if (registration.status === 'pending') {
    return (
      <s-section>
        <s-stack direction="block" gap="base">
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-heading>Business account</s-heading>
            <s-badge>Pending review</s-badge>
          </s-stack>
          <s-text>{registration.application?.legalName || 'Your business application'} is being reviewed.</s-text>
          <s-stack direction="inline" gap="base">
            <s-button onClick={() => shopify.navigation.navigate('extension:qs-b2b-registration')}>View application</s-button>
          </s-stack>
        </s-stack>
      </s-section>
    );
  }

  return (
    <s-section>
      <s-stack direction="block" gap="base">
        <s-heading>Buying for a business?</s-heading>
        <s-text>Apply for company pricing, volume pricing, and B2B purchasing.</s-text>
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" onClick={() => shopify.navigation.navigate('extension:qs-b2b-registration')}>
            Apply for business account
          </s-button>
        </s-stack>
      </s-stack>
    </s-section>
  );
}
