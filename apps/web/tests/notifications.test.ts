import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  NOTIFICATION_TYPES as SHARED_NOTIFICATION_TYPES,
  REALTIME_EVENT_TYPES,
  REALTIME_PROTOCOL_VERSION,
} from '@yamna/shared';
import {
  formatNotificationText,
  LEGACY_NOTIFICATION_TYPE_ALIASES,
  NOTIFICATION_TYPES as WEB_NOTIFICATION_TYPES,
  NotificationItem,
  normalizeNotificationType,
} from '../src/lib/notifications';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function makeItem(
  notificationType: string,
  payload: Record<string, unknown> = {},
  isMandatory = false,
): NotificationItem {
  return {
    id: '1',
    notificationType,
    isMandatory,
    actor: isMandatory ? null : { id: '2', username: 'khalid_ye', fullName: 'خالد السقاف' },
    payload,
    readAt: null,
    createdAt: new Date().toISOString(),
  };
}

const tests: { name: string; fn: () => void }[] = [];
function it(name: string, fn: () => void) {
  tests.push({ name, fn });
}

it('1. Frontend and backend both consume centralized @yamna/shared contracts with zero stale JS artifacts', () => {
  assert.equal(WEB_NOTIFICATION_TYPES, SHARED_NOTIFICATION_TYPES, 'Frontend must re-export @yamna/shared NOTIFICATION_TYPES');
  assert.equal(REALTIME_PROTOCOL_VERSION, 1);
  assert.equal(REALTIME_EVENT_TYPES.NOTIFICATION_CREATED, 'notification.created');

  const backendPath = path.join(REPO_ROOT, 'apps/api/src/modules/notifications/notification-types.ts');
  const backendSource = fs.readFileSync(backendPath, 'utf8');
  assert.ok(
    backendSource.includes("from '@yamna/shared'"),
    'Backend notification-types.ts must import directly from @yamna/shared',
  );

  // Confirm stale generated files in packages/shared/src were removed
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'packages/shared/src/index.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'packages/shared/src/index.js.map')), false);
});

it('2. Every canonical NotificationType formats cleanly in both Arabic and English (never falls back to raw code)', () => {
  const payloads: Record<string, Record<string, unknown>> = {
    [WEB_NOTIFICATION_TYPES.POST_REACTION]: { postId: '10', reactionType: 'love' },
    [WEB_NOTIFICATION_TYPES.GROUP_JOIN_APPROVED]: { groupId: '4', groupName: 'مطورو صنعاء' },
    [WEB_NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT]: { ip: '198.51.100.7' },
  };

  for (const type of Object.values(WEB_NOTIFICATION_TYPES)) {
    const mandatory = type === WEB_NOTIFICATION_TYPES.SECURITY_LOGIN_ALERT;
    const item = makeItem(type, payloads[type] ?? {}, mandatory);

    const textAr = formatNotificationText(item, true);
    const textEn = formatNotificationText(item, false);

    assert.equal(normalizeNotificationType(type), type);
    assert.ok(!textAr.includes(`إشعار (${type})`), `Arabic formatter fell back to raw code for "${type}": ${textAr}`);
    assert.ok(
      !textEn.includes(`Notification (${type})`),
      `English formatter fell back to raw code for "${type}": ${textEn}`,
    );
    assert.ok(textAr.length > 10);
    assert.ok(textEn.length > 10);
  }

  // Verify post_reaction includes localized reaction label when provided
  const loveAr = formatNotificationText(
    makeItem(WEB_NOTIFICATION_TYPES.POST_REACTION, { postId: '1', reactionType: 'love' }),
    true,
  );
  assert.ok(loveAr.includes('حب ❤️'), `Expected Arabic reaction label in "${loveAr}"`);

  const groupAr = formatNotificationText(
    makeItem(WEB_NOTIFICATION_TYPES.GROUP_JOIN_APPROVED, { groupName: 'مطورو صنعاء' }),
    true,
  );
  assert.ok(groupAr.includes('مطورو صنعاء'));
});

it('3. Backward-compatible legacy aliases resolve identically to their canonical notification types', () => {
  for (const [legacy, canonical] of Object.entries(LEGACY_NOTIFICATION_TYPE_ALIASES)) {
    assert.equal(normalizeNotificationType(legacy), canonical);
    assert.equal(
      formatNotificationText(makeItem(legacy), true),
      formatNotificationText(makeItem(canonical), true),
      `Legacy AR alias "${legacy}" must match canonical "${canonical}"`,
    );
    assert.equal(
      formatNotificationText(makeItem(legacy), false),
      formatNotificationText(makeItem(canonical), false),
      `Legacy EN alias "${legacy}" must match canonical "${canonical}"`,
    );
  }
});

it('4. Unknown future notification types degrade gracefully without throwing', () => {
  const unknown = makeItem('future_custom_notice');
  assert.equal(normalizeNotificationType('future_custom_notice'), null);
  assert.ok(formatNotificationText(unknown, true).includes('future_custom_notice'));
  assert.ok(formatNotificationText(unknown, false).includes('future_custom_notice'));
});

it('5. Hardcoded online presence indicators are absent from FeedContentPanel.tsx and SocialHubPanels.tsx', () => {
  const checkedFiles = [
    'apps/web/src/components/FeedContentPanel.tsx',
    'apps/web/src/components/SocialHubPanels.tsx',
  ];

  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(
      !/<Avatar\b[^>]*\bonline(?:\s*=\s*\{?\s*true\s*\}?|\s|\/|>)/.test(src),
      `Hardcoded Avatar online presence indicator found in ${rel}`,
    );
    assert.ok(
      !src.includes('الأصدقاء النشطون') && !src.includes('Active Friends'),
      `Hardcoded active/online presence heading found in ${rel}`,
    );
  }
});

let passed = 0;
for (const t of tests) {
  try {
    t.fn();
    passed += 1;
    console.log(`  PASS  ${t.name}`);
  } catch (err) {
    console.error(`  FAIL  ${t.name}`);
    console.error(err);
    process.exit(1);
  }
}
console.log(`\nFrontend Notifications & Presence Safety Suite: ${passed}/${tests.length} passed.`);
