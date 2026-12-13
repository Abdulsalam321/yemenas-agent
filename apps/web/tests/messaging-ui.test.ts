import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildTimelineEntries,
  compareMessagesChronologically,
  formatUnreadBadge,
  generateClientMessageId,
  mergeMessagesChronologically,
} from '../src/features/messaging/messaging.utils';
import { DirectMessageItem } from '../src/features/messaging/types';

function makeMsg(overrides: Partial<DirectMessageItem> & { id: string }): DirectMessageItem {
  return {
    senderUserId: '1',
    recipientUserId: '2',
    bodyText: 'hello',
    readAt: null,
    createdAt: '2026-11-23T12:00:00.000Z',
    ...overrides,
  };
}

async function main() {
  const tests: Array<{ name: string; fn: () => void | Promise<void> }> = [];
  const test = (name: string, fn: () => void | Promise<void>) => tests.push({ name, fn });

  test('1. BigInt-safe chronological comparison orders > 2^53 numeric IDs accurately and keeps optimistic messages last', () => {
    const a = makeMsg({ id: '900719925474099300', createdAt: '2026-11-23T12:00:00.000Z' });
    const b = makeMsg({ id: '900719925474099301', createdAt: '2026-11-23T12:00:00.000Z' });
    const opt = makeMsg({ id: 'tmp_abc', localStatus: 'sending', createdAt: '2026-11-23T12:00:05.000Z' });
    assert.equal(compareMessagesChronologically(a, b), -1);
    assert.equal(compareMessagesChronologically(b, a), 1);
    assert.ok(compareMessagesChronologically(b, opt) < 0);
  });

  test('2. mergeMessagesChronologically replaces optimistic temp messages seamlessly by clientMessageId', () => {
    const optimistic = makeMsg({
      id: 'tmp_uuid-1111',
      clientMessageId: 'uuid-1111',
      bodyText: 'سلام',
      localStatus: 'sending',
      createdAt: '2026-11-23T12:01:00.000Z',
    });
    const committed = makeMsg({
      id: '501',
      clientMessageId: 'uuid-1111',
      bodyText: 'سلام',
      deliveryStatus: 'sent',
      createdAt: '2026-11-23T12:01:01.000Z',
    });

    const merged1 = mergeMessagesChronologically([optimistic], [committed]);
    assert.equal(merged1.length, 1);
    assert.equal(merged1[0].id, '501');
    assert.equal(merged1[0].localStatus, undefined);

    // Reverse order (socket arrived before local optimistic upsert)
    const merged2 = mergeMessagesChronologically([committed], [optimistic]);
    assert.equal(merged2.length, 1);
    assert.equal(merged2[0].id, '501');
  });

  test('3. buildTimelineEntries inserts date dividers and clusters consecutive same-sender messages within 3 minutes', () => {
    const msgs: DirectMessageItem[] = [
      makeMsg({ id: '10', senderUserId: '1', createdAt: '2026-11-22T10:00:00.000Z', bodyText: 'Day 1 - A' }),
      makeMsg({ id: '11', senderUserId: '1', createdAt: '2026-11-22T10:01:00.000Z', bodyText: 'Day 1 - B' }),
      makeMsg({ id: '12', senderUserId: '2', createdAt: '2026-11-22T10:01:30.000Z', bodyText: 'Day 1 - Reply' }),
      makeMsg({ id: '13', senderUserId: '1', createdAt: '2026-11-23T09:00:00.000Z', bodyText: 'Day 2 - Fresh' }),
    ];
    const timeline = buildTimelineEntries(msgs, '1', 'ar');

    // Should have 2 date separators + 4 message entries = 6 entries
    assert.equal(timeline.length, 6);
    assert.equal(timeline[0].kind, 'date');
    assert.equal(timeline[1].kind, 'message');
    assert.equal(timeline[2].kind, 'message');
    assert.equal(timeline[3].kind, 'message');
    assert.equal(timeline[4].kind, 'date');
    assert.equal(timeline[5].kind, 'message');

    if (timeline[1].kind === 'message' && timeline[2].kind === 'message' && timeline[3].kind === 'message') {
      assert.equal(timeline[1].mine, true);
      assert.equal(timeline[1].isFirstInGroup, true);
      assert.equal(timeline[1].isLastInGroup, false);
      assert.equal(timeline[1].showTime, false);

      assert.equal(timeline[2].mine, true);
      assert.equal(timeline[2].isFirstInGroup, false);
      assert.equal(timeline[2].isLastInGroup, true);
      assert.equal(timeline[2].showTime, true);

      assert.equal(timeline[3].mine, false);
      assert.equal(timeline[3].isFirstInGroup, true);
      assert.equal(timeline[3].isLastInGroup, true);
    }
  });

  test('4. formatUnreadBadge caps at 99+ and generateClientMessageId satisfies backend [a-zA-Z0-9_-]{8,64}', () => {
    assert.equal(formatUnreadBadge(3), '3');
    assert.equal(formatUnreadBadge(99), '99');
    assert.equal(formatUnreadBadge(145), '99+');
    const id = generateClientMessageId();
    assert.match(id, /^[a-zA-Z0-9_-]{8,64}$/);
  });

  test('5. Phase 2D-Finish: /messages & /messages/[peerId] routes, notification deep-links, messagesPush UI, monotonic delivered merge & red Reels highlight preserved', () => {
    // 5A. Monotonic deliveryStatus: REST 'sent' must never downgrade WS 'delivered' or 'read'
    const deliveredExisting = [makeMsg({ id: '501', deliveryStatus: 'delivered', deliveredAt: '2026-11-24T00:00:00Z' })];
    const staleRest = [makeMsg({ id: '501', deliveryStatus: 'sent' })];
    const merged = mergeMessagesChronologically(deliveredExisting, staleRest);
    assert.equal(merged[0].deliveryStatus, 'delivered');
    assert.equal(merged[0].deliveredAt, '2026-11-24T00:00:00Z');

    // 5B. App Router routes exist & page.tsx wires deep links + messagesPush + zero message text in URL
    const webRoot = path.resolve(__dirname, '..');
    assert.equal(fs.existsSync(path.join(webRoot, 'src/app/messages/page.tsx')), true);
    assert.equal(fs.existsSync(path.join(webRoot, 'src/app/messages/[peerId]/page.tsx')), true);

    const pageSrc = fs.readFileSync(path.join(webRoot, 'src/app/page.tsx'), 'utf8');
    assert.ok(pageSrc.includes("key: 'messagesPush'"), 'Notification preferences must expose messagesPush toggle');
    assert.ok(pageSrc.includes('onClickNotification'), 'Notification items must wire deep-link click handler');
    assert.ok(pageSrc.includes('NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED'), 'Must route DM notifications to Messages');
    assert.ok(pageSrc.includes("isRequest ? 'requests' : 'all'"), 'Message request notifications must open Requests folder');
    assert.ok(!pageSrc.includes('bodyText='), 'Never expose message text in URL query parameters');

    // 5C. Red Reels navigation highlight preserved in AppSidebar / globals.css
    const cssSrc = fs.readFileSync(path.join(webRoot, 'src/app/globals.css'), 'utf8');
    assert.ok(cssSrc.includes('#B20D3A') || cssSrc.includes('#b20d3a') || cssSrc.includes('reels'), 'Reels crimson highlight preserved');
  });

  let passed = 0;
  for (const t of tests) {
    await t.fn();
    console.log(`  PASS  ${t.name}`);
    passed += 1;
  }
  console.log(`\nMessaging UI Utilities Suite: ${passed}/${tests.length} passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
