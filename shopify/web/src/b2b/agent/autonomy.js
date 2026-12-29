// Which changes are made without asking first (by the in-app agent and by Sidekick),
// and which wait for the merchant.
// Changes that can't be taken back wait: deleting for good, deciding an order request
// or a registration, ending, cancelling or deleting a contract.
export function needsConfirm({ tool, params }) {
  if (['prepare_pricing_delete', 'prepare_limit_delete', 'prepare_order_decision', 'prepare_registration_decision'].includes(tool)) return true;
  if (tool === 'prepare_contract_action') return ['end', 'request_end', 'cancel', 'delete'].includes(params?.action);
  return tool === 'prepare_registration_form' && params?.action === 'delete';
}
