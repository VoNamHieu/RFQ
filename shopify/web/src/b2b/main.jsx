import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/wc.css';
import { StoreProvider } from './store.jsx';
import { App } from './App.jsx';
import { LIVE, fetchStore, buildLiveDb } from './live/shopifyLive.js';
import { withLocationCase } from './data/locationCase.js';
import { withProposalCase } from './data/proposalCase.js';
import { TODAY } from './pricing.js';

const root = createRoot(document.getElementById('root'));
const start = (live = null) =>
  root.render(
    <StoreProvider live={live}>
      <App />
    </StoreProvider>,
  );

// Inside Shopify admin the app opens on the store's records, read first. Opened with
// ?case=locations (the per-location contract UI simulation, data/locationCase.js) or
// ?case=proposals (the Version history design, data/proposalCase.js), its demo records
// join them for this visit, and nothing is saved to the store while they're there
// (`simulation`, StoreProvider).
const CASE = new URLSearchParams(window.location.search).get('case');
const SIMULATION = LIVE && (CASE === 'locations' || CASE === 'proposals');
if (LIVE) {
  root.render(
    <s-page>
      <s-stack alignItems="center" padding="large-500">
        <s-spinner accessibilityLabel="Loading your store’s data" />
      </s-stack>
    </s-page>,
  );
  fetchStore()
    .then((store) => {
      if (SIMULATION) store.appData = CASE === 'proposals' ? withProposalCase(store.appData, TODAY) : withLocationCase(store.appData, TODAY);
      start({ db: buildLiveDb(store), installationId: store.installationId, currency: store.currency, simulation: SIMULATION });
    })
    .catch((e) =>
      root.render(
        <s-page>
          <s-banner tone="critical" heading="Couldn’t load your store’s data">
            {e.message}
          </s-banner>
        </s-page>,
      ),
    );
} else {
  start();
}
