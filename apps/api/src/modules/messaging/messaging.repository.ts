import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, DbExecutor } from '../../kernel/database.service';
import { normalizeArabic } from '../../kernel/text';
import { MessagePolicy, RebacService, VISIBLE_STATUSES_SQL } from '../authorization/rebac.service';
import {
  ConversationCursor,
  ConversationRow,
  MessageRow,
  MessagingFolder,
  ParticipantRequestStatus,
  ParticipantRow,
} from './messaging.types';

export interface ConversationListRow {
  conversation_id: string | number;
  conversation_type: 'direct' | 'group';
  viewer_request_status: ParticipantRequestStatus;
  unread_count: number;
  last_activity_at: string | Date;
  last_activity_msg_id: string | number;
  peer_id: string | number;
  peer_username: string;
  peer_full_name: string;
  peer_avatar_media_id: string | number | null;
  peer_account_status: string;
  peer_request_status: ParticipantRequestStatus;
  peer_last_read_message_id: string | number;
  peer_who_can_message: MessagePolicy | null;
  is_friend: boolean;
  last_msg_body: string | null;
  last_msg_sender_id: string | number | null;
}

interface IndexedPageRow {
  conversation_id: string | number;
  viewer_request_status: ParticipantRequestStatus;
  unread_count: number;
  last_activity_at: string | Date;
  last_activity_msg_id: string | number;
  peer_user_id: string | number;
}

interface HydratedPeerMetaRow {
  conversation_id: string | number;
  peer_id: string | number;
  peer_username: string;
  peer_full_name: string;
  peer_avatar_media_id: string | number | null;
  peer_account_status: string;
  peer_request_status: ParticipantRequestStatus;
  peer_last_read_message_id: string | number;
  peer_who_can_message: MessagePolicy | null;
  is_friend: boolean;
}

interface HydratedLastMessageRow {
  id: string | number;
  body_text: string | null;
  sender_user_id: string | number;
}

/**
 * Pure SQL repository for normalized messaging tables (`conversations`,
 * `conversation_participants`, `messages`, `message_deletions`).
 * Contains ZERO business policy decisions; supports both root `DatabaseService` and `tx`.
 */
@Injectable()
export class MessagingRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RebacService) private readonly rebac: RebacService,
  ) { }

  async findDirectConversationByPairKey(
    directPairKey: string,
    exec: DbExecutor = this.db,
  ): Promise<ConversationRow | null> {
    const res = await exec.query<ConversationRow>(
      `SELECT id, conversation_type, direct_pair_key, title, created_by,
              last_message_id, last_message_at, created_at, updated_at
       FROM conversations
       WHERE direct_pair_key = $1 AND conversation_type = 'direct'`,
      [directPairKey],
    );
    return res.rows[0] ?? null;
  }

  async findConversationById(
    conversationId: string,
    exec: DbExecutor = this.db,
  ): Promise<ConversationRow | null> {
    const res = await exec.query<ConversationRow>(
      `SELECT id, conversation_type, direct_pair_key, title, created_by,
              last_message_id, last_message_at, created_at, updated_at
       FROM conversations
       WHERE id = $1`,
      [conversationId],
    );
    return res.rows[0] ?? null;
  }

  async lockConversationById(
    conversationId: string,
    exec: DbExecutor,
  ): Promise<ConversationRow | null> {
    const res = await exec.query<ConversationRow>(
      `SELECT id, conversation_type, direct_pair_key, title, created_by,
              last_message_id, last_message_at, created_at, updated_at
       FROM conversations
       WHERE id = $1
       FOR UPDATE`,
      [conversationId],
    );
    return res.rows[0] ?? null;
  }

  async findParticipant(
    conversationId: string,
    userId: string,
    exec: DbExecutor = this.db,
  ): Promise<ParticipantRow | null> {
    const res = await exec.query<ParticipantRow>(
      `SELECT conversation_id, user_id, peer_user_id, role, request_status, request_responded_at,
              last_read_message_id, last_read_at, unread_count, last_activity_msg_id, last_activity_at, joined_at
       FROM conversation_participants
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    return res.rows[0] ?? null;
  }

  async findConversationParticipants(
    conversationId: string,
    exec: DbExecutor = this.db,
  ): Promise<ParticipantRow[]> {
    const res = await exec.query<ParticipantRow>(
      `SELECT conversation_id, user_id, peer_user_id, role, request_status, request_responded_at,
              last_read_message_id, last_read_at, unread_count, last_activity_msg_id, last_activity_at, joined_at
       FROM conversation_participants
       WHERE conversation_id = $1
       ORDER BY user_id ASC`,
      [conversationId],
    );
    return res.rows;
  }

  async lockConversationParticipants(
    conversationId: string,
    exec: DbExecutor,
  ): Promise<ParticipantRow[]> {
    const res = await exec.query<ParticipantRow>(
      `SELECT conversation_id, user_id, peer_user_id, role, request_status, request_responded_at,
              last_read_message_id, last_read_at, unread_count, last_activity_msg_id, last_activity_at, joined_at
       FROM conversation_participants
       WHERE conversation_id = $1
       ORDER BY user_id ASC
       FOR UPDATE`,
      [conversationId],
    );
    return res.rows;
  }

  async lockParticipantForUpdate(
    conversationId: string,
    userId: string,
    exec: DbExecutor,
  ): Promise<ParticipantRow | null> {
    const res = await exec.query<ParticipantRow>(
      `SELECT conversation_id, user_id, peer_user_id, role, request_status, request_responded_at,
              last_read_message_id, last_read_at, unread_count, last_activity_msg_id, last_activity_at, joined_at
       FROM conversation_participants
       WHERE conversation_id = $1 AND user_id = $2
       FOR UPDATE`,
      [conversationId, userId],
    );
    return res.rows[0] ?? null;
  }

  /**
   * Race-safe conversation creation & serialization lock (R-13 + R-16).
   * Uses the exact PostgreSQL 16 partial-index conflict target `WHERE conversation_type = 'direct'`.
   */
  async ensureAndLockDirectConversation(
    directPairKey: string,
    createdByUserId: string,
    exec: DbExecutor,
  ): Promise<ConversationRow> {
    await exec.query(
      `INSERT INTO conversations (
         conversation_type, direct_pair_key, title, created_by, last_message_at, created_at, updated_at
       )
       VALUES ('direct', $1, NULL, $2, NOW(), NOW(), NOW())
       ON CONFLICT (direct_pair_key) WHERE conversation_type = 'direct' DO NOTHING`,
      [directPairKey, createdByUserId],
    );

    const locked = await exec.query<ConversationRow>(
      `SELECT id, conversation_type, direct_pair_key, title, created_by,
              last_message_id, last_message_at, created_at, updated_at
       FROM conversations
       WHERE direct_pair_key = $1 AND conversation_type = 'direct'
       FOR UPDATE`,
      [directPairKey],
    );
    return locked.rows[0];
  }

  /**
   * Ensures both direct participants exist and acquires FOR UPDATE locks in ascending
   * `user_id` order to eliminate deadlocks under concurrent bidirectional sends.
   */
  async ensureAndLockDirectParticipants(
    conversationId: string,
    senderUserId: string,
    recipientUserId: string,
    recipientInitialStatus: ParticipantRequestStatus,
    exec: DbExecutor,
  ): Promise<{ senderRow: ParticipantRow; recipientRow: ParticipantRow }> {
    await exec.query(
      `INSERT INTO conversation_participants (
         conversation_id, user_id, peer_user_id, role, request_status,
         last_read_message_id, unread_count, last_activity_msg_id, last_activity_at, joined_at
       )
       VALUES
         ($1, $2, $3, 'owner', 'accepted', 0, 0, 0, NOW(), NOW()),
         ($1, $3, $2, 'member', $4, 0, 0, 0, NOW(), NOW())
       ON CONFLICT (conversation_id, user_id) DO NOTHING`,
      [conversationId, senderUserId, recipientUserId, recipientInitialStatus],
    );

    const lockedRows = await this.lockConversationParticipants(conversationId, exec);
    const senderRow = lockedRows.find((r) => String(r.user_id) === senderUserId)!;
    const recipientRow = lockedRows.find((r) => String(r.user_id) === recipientUserId)!;
    return { senderRow, recipientRow };
  }

  /**
   * Automatic friendship promotion (04 §2.5): promotes only `request_status` to `'accepted'`
   * without touching `last_read_message_id`, `last_read_at`, or `unread_count`.
   */
  async promoteParticipantsToAccepted(
    conversationId: string,
    exec: DbExecutor = this.db,
  ): Promise<void> {
    await exec.query(
      `UPDATE conversation_participants
       SET request_status = 'accepted',
           request_responded_at = COALESCE(request_responded_at, NOW())
       WHERE conversation_id = $1 AND request_status <> 'accepted'`,
      [conversationId],
    );
  }

  async updateParticipantRequestStatus(
    conversationId: string,
    userId: string,
    status: 'accepted' | 'declined',
    resetUnread: boolean,
    exec: DbExecutor,
  ): Promise<{ respondedAt: string }> {
    const res = await exec.query<{ request_responded_at: string | Date }>(
      `UPDATE conversation_participants
       SET request_status = $3,
           request_responded_at = NOW(),
           unread_count = CASE WHEN $4::boolean THEN 0 ELSE unread_count END
       WHERE conversation_id = $1 AND user_id = $2
       RETURNING request_responded_at`,
      [conversationId, userId, status, resetUnread],
    );
    return { respondedAt: new Date(res.rows[0].request_responded_at).toISOString() };
  }

  async findMessageByIdempotencyKey(
    conversationId: string,
    senderUserId: string,
    clientMessageId: string,
    exec: DbExecutor = this.db,
  ): Promise<MessageRow | null> {
    const res = await exec.query<MessageRow>(
      `SELECT id, conversation_id, sender_user_id, body_text, client_message_id, legacy_read_at, created_at
       FROM messages
       WHERE conversation_id = $1
         AND sender_user_id = $2
         AND client_message_id = $3`,
      [conversationId, senderUserId, clientMessageId],
    );
    return res.rows[0] ?? null;
  }

  async countSenderMessagesInConversation(
    conversationId: string,
    senderUserId: string,
    exec: DbExecutor = this.db,
  ): Promise<number> {
    const res = await exec.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt
       FROM messages
       WHERE conversation_id = $1 AND sender_user_id = $2`,
      [conversationId, senderUserId],
    );
    return Number(res.rows[0].cnt);
  }

  async countSenderMessagesByConversationIds(
    senderUserId: string,
    conversationIds: string[],
    exec: DbExecutor = this.db,
  ): Promise<Map<string, number>> {
    if (conversationIds.length === 0) return new Map();
    const res = await exec.query<{ conversation_id: string | number; cnt: string | number }>(
      `SELECT conversation_id, COUNT(*) AS cnt
       FROM messages
       WHERE sender_user_id = $1
         AND conversation_id = ANY($2::bigint[])
       GROUP BY conversation_id`,
      [senderUserId, conversationIds],
    );
    return new Map(res.rows.map((r) => [String(r.conversation_id), Number(r.cnt)]));
  }

  async insertMessage(
    params: {
      conversationId: string;
      senderUserId: string;
      bodyText: string | null;
      clientMessageId: string | null;
      replyToMessageId?: string | null;
      messageType?: string;
      structuredPayloadJson?: Record<string, unknown> | null;
      mediaAssetId?: string | null;
    },
    exec: DbExecutor,
  ): Promise<MessageRow> {
    const normalizedAr = params.bodyText ? normalizeArabic(params.bodyText) : null;
    const messageType = params.messageType ?? 'text';
    const res = await exec.query<MessageRow>(
      `INSERT INTO messages (
         conversation_id, sender_user_id, message_type, body_text, body_normalized_ar,
         structured_payload_json, client_message_id, reply_to_message_id, media_asset_id
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
       RETURNING id, conversation_id, sender_user_id, message_type, body_text, structured_payload_json,
                 client_message_id, reply_to_message_id, legacy_read_at, edited_at, edit_version,
                 deleted_for_everyone_at, deleted_for_everyone_by, has_legal_hold, created_at`,
      [
        params.conversationId,
        params.senderUserId,
        messageType,
        params.bodyText,
        normalizedAr,
        params.structuredPayloadJson ? JSON.stringify(params.structuredPayloadJson) : null,
        params.clientMessageId,
        params.replyToMessageId ?? null,
        params.mediaAssetId ?? null,
      ],
    );
    return res.rows[0];
  }

  async updateConversationAndParticipantsOnMessage(
    params: {
      conversationId: string;
      recipientUserId: string;
      messageId: string;
      createdAtIso: string;
    },
    exec: DbExecutor,
  ): Promise<void> {
    await exec.query(
      `UPDATE conversations
       SET last_message_id = $2,
           last_message_at = $3,
           updated_at = NOW()
       WHERE id = $1`,
      [params.conversationId, params.messageId, params.createdAtIso],
    );

    await exec.query(
      `UPDATE conversation_participants
       SET last_activity_msg_id = $2,
           last_activity_at = $3,
           unread_count = CASE
             WHEN user_id = $4::bigint THEN unread_count + 1
             ELSE unread_count
           END
       WHERE conversation_id = $1`,
      [params.conversationId, params.messageId, params.createdAtIso, params.recipientUserId],
    );
  }

  /**
   * Builds the indexed O(LIMIT) keyset-paginated query over `conversation_participants`
   * backed directly by `idx_conv_part_inbox_order (user_id, request_status, last_activity_at DESC, conversation_id DESC)`
   * with ZERO `Sort` nodes via 3-branch `UNION ALL -> Merge Append` (REV-01) and PD-01 Option A
   * support for historical accepted anonymized threads (REV-02, excluded from `q` search & requests).
   */
  buildInboxPageQuery(params: {
    userId: string;
    folder: MessagingFolder;
    unreadOnly: boolean;
    queryText: string | null;
    cursor: ConversationCursor | null;
    limit: number;
  }): { sql: string; sqlParams: unknown[] } {
    const friendExistsSql = `EXISTS (
      SELECT 1 FROM friendships f
      WHERE f.user_one_id = LEAST($1::bigint, cp.peer_user_id)
        AND f.user_two_id = GREATEST($1::bigint, cp.peer_user_id)
    )`;
    const blockSql = this.rebac.blockFilterSql('cp.peer_user_id', '$1::bigint');

    const sqlParams: unknown[] = [params.userId];
    const sharedTailClauses: string[] = [
      `cp.peer_user_id IS NOT NULL`,
      `cp.last_activity_msg_id > 0`,
      blockSql,
    ];

    if (params.unreadOnly) {
      sharedTailClauses.push(`cp.unread_count > 0`);
    }

    if (params.cursor) {
      sqlParams.push(params.cursor.lastActivityAt, params.cursor.conversationId);
      const tsIdx = sqlParams.length - 1;
      const idIdx = sqlParams.length;
      // Row-value comparison pushes cleanly into B-tree (last_activity_at DESC, conversation_id DESC)
      sharedTailClauses.push(
        `(cp.last_activity_at, cp.conversation_id) < ($${tsIdx}::timestamptz, $${idIdx}::bigint)`,
      );
    }

    // When Arabic-normalized search `q` is provided, fetch a bounded superset ordered by index
    // and filter deterministically with `normalizeArabic` (matches DiscoveryService Arabic normalization).
    const fetchLimit = params.queryText ? Math.min(params.limit * 10 + 50, 500) : params.limit + 1;
    sqlParams.push(fetchLimit);
    const limitIdx = sqlParams.length;

    const selectCols = `
      cp.conversation_id,
      cp.request_status AS viewer_request_status,
      cp.unread_count,
      cp.last_activity_at,
      cp.last_activity_msg_id,
      cp.peer_user_id`;

    const tailSql = sharedTailClauses.join('\n          AND ');
    const visibleUserExistsSql = `EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = cp.peer_user_id
        AND u.account_status IN ${VISIBLE_STATUSES_SQL}
    )`;

    if (params.folder === 'requests') {
      const sql = `SELECT${selectCols}
       FROM conversation_participants cp
       WHERE cp.user_id = $1::bigint
         AND cp.request_status = 'pending_request'
         AND ${visibleUserExistsSql}
         AND NOT ${friendExistsSql}
         AND ${tailSql}
       ORDER BY cp.last_activity_at DESC, cp.conversation_id DESC
       LIMIT $${limitIdx}`;
      return { sql, sqlParams };
    }

    // Approved PD-01 Option A (REV-02): Include historical accepted conversations with `deleted_anonymized`
    // peers in the primary inbox, while strictly excluding them from search (`queryText`) and requests.
    // Keeping the user-status predicate as a simple correlated `EXISTS` preserves pure incremental
    // `Index Scan(idx_conv_part_inbox_order)` + `Merge Append` with ZERO `Sort` nodes (REV-01)!
    const acceptedPeerUserExistsSql = params.queryText
      ? visibleUserExistsSql
      : `EXISTS (
          SELECT 1 FROM users u
          WHERE u.id = cp.peer_user_id
            AND u.account_status IN ('active', 'restricted', 'deleted_anonymized')
        )`;

    const sql = `(
        SELECT${selectCols}
        FROM conversation_participants cp
        WHERE cp.user_id = $1::bigint
          AND cp.request_status = 'accepted'
          AND ${acceptedPeerUserExistsSql}
          AND ${tailSql}
        ORDER BY cp.last_activity_at DESC, cp.conversation_id DESC
        LIMIT $${limitIdx}
      )
      UNION ALL
      (
        SELECT${selectCols}
        FROM conversation_participants cp
        WHERE cp.user_id = $1::bigint
          AND cp.request_status = 'pending_request'
          AND ${friendExistsSql}
          AND ${visibleUserExistsSql}
          AND ${tailSql}
        ORDER BY cp.last_activity_at DESC, cp.conversation_id DESC
        LIMIT $${limitIdx}
      )
      UNION ALL
      (
        SELECT${selectCols}
        FROM conversation_participants cp
        WHERE cp.user_id = $1::bigint
          AND cp.request_status = 'declined'
          AND ${friendExistsSql}
          AND ${visibleUserExistsSql}
          AND ${tailSql}
        ORDER BY cp.last_activity_at DESC, cp.conversation_id DESC
        LIMIT $${limitIdx}
      )
      ORDER BY last_activity_at DESC, conversation_id DESC
      LIMIT $${limitIdx}`;

    return { sql, sqlParams };
  }

  /**
   * Lists conversations for `folder = 'inbox'` (accepted) or `folder = 'requests'` (pending_request)
   * using 2-step indexed keyset pagination (`idx_conv_part_inbox_order`, zero `Sort`) followed by
   * bounded parallel batch hydration of `users`, `peer_cp`, `user_privacy_settings`, `friendships`,
   * and `messages` strictly for the winning `<= limit + 1` rows (REV-01 + REV-02).
   */
  async listParticipantConversations(
    params: {
      userId: string;
      folder: MessagingFolder;
      unreadOnly: boolean;
      queryText: string | null;
      cursor: ConversationCursor | null;
      limit: number;
    },
    exec: DbExecutor = this.db,
  ): Promise<ConversationListRow[]> {
    const { sql, sqlParams } = this.buildInboxPageQuery(params);
    const pageRes = await exec.query<IndexedPageRow>(sql, sqlParams);
    const pageRows = pageRes.rows;

    if (pageRows.length === 0) {
      return [];
    }

    const convIds = pageRows.map((r) => String(r.conversation_id));
    const msgIds = Array.from(
      new Set(
        pageRows
          .map((r) => String(r.last_activity_msg_id))
          .filter((id) => id !== '0'),
      ),
    );

    const [peerMetaRes, lastMsgRes] = await Promise.all([
      exec.query<HydratedPeerMetaRow>(
        `SELECT
           peer_cp.conversation_id,
           u.id AS peer_id,
           u.username AS peer_username,
           u.full_name AS peer_full_name,
           u.avatar_media_id AS peer_avatar_media_id,
           u.account_status AS peer_account_status,
           peer_cp.request_status AS peer_request_status,
           peer_cp.last_read_message_id AS peer_last_read_message_id,
           ups.who_can_message AS peer_who_can_message,
           EXISTS (
             SELECT 1 FROM friendships f
             WHERE f.user_one_id = LEAST($1::bigint, peer_cp.user_id)
               AND f.user_two_id = GREATEST($1::bigint, peer_cp.user_id)
           ) AS is_friend
         FROM conversation_participants peer_cp
         JOIN users u ON u.id = peer_cp.user_id
         LEFT JOIN user_privacy_settings ups ON ups.user_id = peer_cp.user_id
         WHERE peer_cp.conversation_id = ANY($2::bigint[])
           AND peer_cp.user_id <> $1::bigint`,
        [params.userId, convIds],
      ),
      msgIds.length > 0
        ? exec.query<HydratedLastMessageRow>(
          `SELECT id, body_text, sender_user_id
             FROM messages
             WHERE id = ANY($1::bigint[])`,
          [msgIds],
        )
        : Promise.resolve({ rows: [] as HydratedLastMessageRow[] }),
    ]);

    const peerMetaByConv = new Map(
      peerMetaRes.rows.map((r) => [String(r.conversation_id), r]),
    );
    const lastMsgById = new Map(lastMsgRes.rows.map((r) => [String(r.id), r]));

    let hydrated: ConversationListRow[] = [];
    for (const row of pageRows) {
      const peerMeta = peerMetaByConv.get(String(row.conversation_id));
      if (!peerMeta) continue;
      // PD-01 Option A: Only historical accepted conversations with deleted_anonymized peers are shown;
      // unaccepted outgoing requests to a subsequently deleted peer are excluded cleanly.
      if (
        peerMeta.peer_account_status === 'deleted_anonymized' &&
        peerMeta.peer_request_status !== 'accepted'
      ) {
        continue;
      }
      const lastMsg = lastMsgById.get(String(row.last_activity_msg_id));
      hydrated.push({
        conversation_id: row.conversation_id,
        conversation_type: 'direct',
        viewer_request_status: row.viewer_request_status,
        unread_count: row.unread_count,
        last_activity_at: row.last_activity_at,
        last_activity_msg_id: row.last_activity_msg_id,
        peer_id: peerMeta.peer_id,
        peer_username: peerMeta.peer_username,
        peer_full_name: peerMeta.peer_full_name,
        peer_avatar_media_id: peerMeta.peer_avatar_media_id,
        peer_account_status: peerMeta.peer_account_status,
        peer_request_status: peerMeta.peer_request_status,
        peer_last_read_message_id: peerMeta.peer_last_read_message_id,
        peer_who_can_message: peerMeta.peer_who_can_message,
        is_friend: Boolean(peerMeta.is_friend),
        last_msg_body: lastMsg?.body_text ?? null,
        last_msg_sender_id: lastMsg?.sender_user_id ?? null,
      });
    }

    if (params.queryText) {
      const needle = normalizeArabic(params.queryText);
      if (needle) {
        hydrated = hydrated.filter(
          (r) =>
            r.peer_account_status !== 'deleted_anonymized' &&
            (normalizeArabic(r.peer_full_name).includes(needle) ||
              normalizeArabic(r.peer_username).includes(needle)),
        );
      }
      return hydrated.slice(0, params.limit + 1);
    }

    return hydrated;
  }

  /**
   * Computes global accurate `totalUnread` across ALL accepted visible non-blocked conversations
   * (including historical accepted anonymized threads per PD-01 Option A, backed by `idx_conv_part_user_unread`)
   * and global `pendingRequestsCount` (backed by `idx_conv_part_inbox_order`).
   */
  async computeInboxAndRequestCounters(
    userId: string,
    exec: DbExecutor = this.db,
  ): Promise<{ totalUnread: number; pendingRequestsCount: number }> {
    const friendExistsSql = `EXISTS (
      SELECT 1 FROM friendships f
      WHERE f.user_one_id = LEAST($1::bigint, cp.peer_user_id)
        AND f.user_two_id = GREATEST($1::bigint, cp.peer_user_id)
    )`;

    const [unreadRes, reqRes] = await Promise.all([
      exec.query<{ total_unread: string | number }>(
        `SELECT COALESCE(SUM(cp.unread_count), 0) AS total_unread
         FROM conversation_participants cp
         JOIN conversations c ON c.id = cp.conversation_id
         JOIN users u ON u.id = cp.peer_user_id
         WHERE cp.user_id = $1::bigint
           AND c.conversation_type = 'direct'
           AND c.last_message_id IS NOT NULL
           AND (cp.request_status = 'accepted' OR ${friendExistsSql})
           AND cp.unread_count > 0
           AND (
             u.account_status IN ${VISIBLE_STATUSES_SQL}
             OR (
               u.account_status = 'deleted_anonymized'
               AND cp.request_status = 'accepted'
               AND EXISTS (
                 SELECT 1 FROM conversation_participants pcp
                 WHERE pcp.conversation_id = cp.conversation_id
                   AND pcp.user_id = cp.peer_user_id
                   AND pcp.request_status = 'accepted'
               )
             )
           )
           AND ${this.rebac.blockFilterSql('cp.peer_user_id', '$1::bigint')}`,
        [userId],
      ),
      exec.query<{ pending_count: string | number }>(
        `SELECT COUNT(*) AS pending_count
         FROM conversation_participants cp
         JOIN conversations c ON c.id = cp.conversation_id
         JOIN users u ON u.id = cp.peer_user_id
         WHERE cp.user_id = $1::bigint
           AND cp.request_status = 'pending_request'
           AND NOT ${friendExistsSql}
           AND c.last_message_id IS NOT NULL
           AND u.account_status IN ${VISIBLE_STATUSES_SQL}
           AND ${this.rebac.blockFilterSql('cp.peer_user_id', '$1::bigint')}`,
        [userId],
      ),
    ]);

    return {
      totalUnread: Number(unreadRes.rows[0].total_unread),
      pendingRequestsCount: Number(reqRes.rows[0].pending_count),
    };
  }

  /**
   * Keyset-paginated messages query backed by `idx_messages_conv_id_desc`:
   *  - Initial / `beforeId`: `ORDER BY id DESC LIMIT limit + 1`
   *  - `sinceId`:            `ORDER BY id ASC  LIMIT limit + 1`
   */
  async listMessages(
    params: {
      conversationId: string;
      viewerUserId?: string;
      limit: number;
      beforeId: string | null;
      sinceId: string | null;
    },
    exec: DbExecutor = this.db,
  ): Promise<MessageRow[]> {
    const selectCols = `m.id, m.conversation_id, m.sender_user_id, m.message_type, m.body_text,
                        m.structured_payload_json, m.client_message_id, m.reply_to_message_id,
                        m.legacy_read_at, m.edited_at, m.edit_version, m.deleted_for_everyone_at,
                        m.deleted_for_everyone_by, m.has_legal_hold, m.created_at`;
    const notDeletedForSelf = params.viewerUserId
      ? `AND NOT EXISTS (
           SELECT 1 FROM message_deletions md
           WHERE md.message_id = m.id AND md.user_id = $2::bigint
         )`
      : '';

    if (params.sinceId) {
      if (params.viewerUserId) {
        const res = await exec.query<MessageRow>(
          `SELECT ${selectCols}
           FROM messages m
           WHERE m.conversation_id = $1 AND m.id > $3::bigint ${notDeletedForSelf}
           ORDER BY m.id ASC
           LIMIT $4`,
          [params.conversationId, params.viewerUserId, params.sinceId, params.limit + 1],
        );
        return res.rows;
      }
      const res = await exec.query<MessageRow>(
        `SELECT ${selectCols}
         FROM messages m
         WHERE m.conversation_id = $1 AND m.id > $2::bigint
         ORDER BY m.id ASC
         LIMIT $3`,
        [params.conversationId, params.sinceId, params.limit + 1],
      );
      return res.rows;
    }

    if (params.beforeId) {
      if (params.viewerUserId) {
        const res = await exec.query<MessageRow>(
          `SELECT ${selectCols}
           FROM messages m
           WHERE m.conversation_id = $1 AND m.id < $3::bigint ${notDeletedForSelf}
           ORDER BY m.id DESC
           LIMIT $4`,
          [params.conversationId, params.viewerUserId, params.beforeId, params.limit + 1],
        );
        return res.rows;
      }
      const res = await exec.query<MessageRow>(
        `SELECT ${selectCols}
         FROM messages m
         WHERE m.conversation_id = $1 AND m.id < $2::bigint
         ORDER BY m.id DESC
         LIMIT $3`,
        [params.conversationId, params.beforeId, params.limit + 1],
      );
      return res.rows;
    }

    if (params.viewerUserId) {
      const res = await exec.query<MessageRow>(
        `SELECT ${selectCols}
         FROM messages m
         WHERE m.conversation_id = $1 ${notDeletedForSelf}
         ORDER BY m.id DESC
         LIMIT $3`,
        [params.conversationId, params.viewerUserId, params.limit + 1],
      );
      return res.rows;
    }

    const res = await exec.query<MessageRow>(
      `SELECT ${selectCols}
       FROM messages m
       WHERE m.conversation_id = $1
       ORDER BY m.id DESC
       LIMIT $2`,
      [params.conversationId, params.limit + 1],
    );
    return res.rows;
  }

  async findIncomingMessageById(
    conversationId: string,
    readerUserId: string,
    messageId: string,
    exec: DbExecutor,
  ): Promise<{ id: string } | null> {
    const res = await exec.query<{ id: string | number }>(
      `SELECT id
       FROM messages
       WHERE id = $1 AND conversation_id = $2 AND sender_user_id <> $3`,
      [messageId, conversationId, readerUserId],
    );
    return res.rows[0] ? { id: String(res.rows[0].id) } : null;
  }

  async findMaxIncomingMessageId(
    conversationId: string,
    readerUserId: string,
    exec: DbExecutor,
  ): Promise<string | null> {
    const res = await exec.query<{ max_id: string | number | null }>(
      `SELECT MAX(id) AS max_id
       FROM messages
       WHERE conversation_id = $1 AND sender_user_id <> $2`,
      [conversationId, readerUserId],
    );
    return res.rows[0]?.max_id !== null && res.rows[0]?.max_id !== undefined
      ? String(res.rows[0].max_id)
      : null;
  }

  /**
   * Atomically advances `last_read_message_id`, recalculates `unread_count` from actual
   * remaining unread incoming messages (`id > targetMessageId`), and returns exact `markedCount`.
   * Must be called while holding FOR UPDATE lock on the reader's `conversation_participants` row.
   */
  async advanceReadWatermark(
    params: {
      conversationId: string;
      readerUserId: string;
      prevLastReadMessageId: string;
      targetMessageId: string;
    },
    exec: DbExecutor,
  ): Promise<{ readAt: string; markedCount: number; unreadCount: number }> {
    const countsRes = await exec.query<{ marked_cnt: string | number; remaining_unread: string | number }>(
      `SELECT
         COUNT(*) FILTER (WHERE id > $3::bigint AND id <= $4::bigint) AS marked_cnt,
         COUNT(*) FILTER (WHERE id > $4::bigint) AS remaining_unread
       FROM messages
       WHERE conversation_id = $1 AND sender_user_id <> $2`,
      [
        params.conversationId,
        params.readerUserId,
        params.prevLastReadMessageId,
        params.targetMessageId,
      ],
    );

    const markedCount = Number(countsRes.rows[0].marked_cnt);
    const unreadCount = Number(countsRes.rows[0].remaining_unread);

    const upd = await exec.query<{ last_read_at: string | Date }>(
      `UPDATE conversation_participants
       SET last_read_message_id = $3::bigint,
           last_read_at = NOW(),
           unread_count = $4
       WHERE conversation_id = $1 AND user_id = $2
       RETURNING last_read_at`,
      [params.conversationId, params.readerUserId, params.targetMessageId, unreadCount],
    );

    return {
      readAt: new Date(upd.rows[0].last_read_at).toISOString(),
      markedCount,
      unreadCount,
    };
  }
}
