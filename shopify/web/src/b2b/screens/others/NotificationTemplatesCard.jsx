import React, { useState } from 'react';
import { Tabs, useWcId } from '../../../shared/wc.jsx';

// "Notification templates" card: every notification email in one list, a tab per
// group (Registrations, and in the version with order limits and contracts, Order
// requests and Contracts). Each row: its title with who gets it (recipientOf) beside
// it and when it's sent under them, and on the right its on/off switch and edit icon.
// The switch is disabled until a sender email is connected.
export function NotificationTemplatesCard({
  groups,
  notifications,
  isConnected,
  recipientOf,
  onToggleNotification,
  onEditNotification,
}) {
  const uid = useWcId('oth-notif');
  const [groupId, setGroupId] = useState(groups[0]?.id);
  const groupIndex = Math.max(0, groups.findIndex((g) => g.id === groupId));
  const items = groups[groupIndex].items;
  const isToggleDisabled = !isConnected;

  // A bordered card: its title at the top inside it, then the tabs, then a row per
  // notification, split by hairlines.
  return (
    <section>
      <div className="cd-card">
      <div className="oth-card-head">
        <h2 className="cd-section__title">Notification templates</h2>
      </div>
      <Tabs
        tabs={groups.map((g) => ({ id: g.id, content: g.label, badge: String(g.items.length) }))}
        selected={groupIndex}
        onSelect={(i) => setGroupId(groups[i].id)}
      />
      <div className="oth-divider" />

      {items.map((item) => {
        const isEnabled = notifications[item.key];
        const to = recipientOf(item);
        const editTip = `${uid}-${item.key}-edit`;

        return (
          <div key={item.key} className="oth-notif-row">
            {/* Its title with who gets it beside it, and when it's sent under them. */}
            <div className="oth-notif-row__text">
              <div className="oth-notif-row__title">
                <s-text fontWeight="semibold">{item.title}</s-text>
                {to.badges.map((b) => (
                  <s-badge key={b}>{b}</s-badge>
                ))}
              </div>
              <s-text color="subdued">{item.description}</s-text>
            </div>
            {/* On/off switch (disabled while disconnected) and the edit icon button. */}
            <div className="oth-notif-row__actions">
              <s-switch
                accessibilityLabel={`Turn ${item.title} on or off`}
                checked={isEnabled}
                disabled={isToggleDisabled}
                onChange={(e) => {
                  if (e.currentTarget.checked !== isEnabled) onToggleNotification(item.key);
                }}
              />
              <s-button
                variant="tertiary"
                icon="edit"
                accessibilityLabel={`Edit ${item.title}`}
                interestFor={editTip}
                onClick={() => onEditNotification(item)}
              />
              <s-tooltip id={editTip}>Click to edit</s-tooltip>
            </div>
          </div>
        );
      })}
      </div>
    </section>
  );
}
