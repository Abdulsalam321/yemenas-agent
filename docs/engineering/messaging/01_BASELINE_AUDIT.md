# التدقيق الأساسي لوحدة الرسائل والمحادثات — مشروع يمنا (YAMNA)

**الوثيقة:** `docs/engineering/messaging/01_BASELINE_AUDIT.md`  
**المرحلة:** `COMMAND 00 — YAMNA MESSAGING BASELINE AUDIT`  
**تاريخ التدقيق:** 2026-11-23  
**نطاق العمل:** فحص قرائي شامل (Read-Only) لوحدة الرسائل والمحادثات قبل أي تصميم معماري أو تعديل برمجي.  
**القرار الختامي المختصر:** **`READY FOR ARCHITECTURE`** (مع شرطَين حوكميَّين قبل بدء التنفيذ البرمجي — راجع القسم 12).

---

## 1. ملخص تنفيذي وحالة الجذر والاعتماديات

### 1.1 فحص جذر المشروع وحالة Git والتغييرات المحلية
- **المسار الجذري:** `c:\xampp\htdocs\the end`
- **بنية المستودع:** مستودع أحادي (Monorepo) عبر `npm workspaces` يضم ثلاث حزم:
  - [`packages/shared`](file:///c:/xampp/htdocs/the%20end/packages/shared/package.json) (`@yamna/shared`)
  - [`apps/api`](file:///c:/xampp/htdocs/the%20end/apps/api/package.json) (`@yamna/api`)
  - [`apps/web`](file:///c:/xampp/htdocs/the%20end/apps/web/package.json) (`@yamna/web`)
- **حالة Git الفعلية (تم التحقق عبر `git rev-parse` و`git status` و`git branch -a`):**
  - **المشروع ليس مستودع Git حاليًا** — جميع أوامر Git أعادت:  
    `fatal: not a git repository (or any of the parent directories): .git`
  - يوجد ملف [`.gitignore`](file:///c:/xampp/htdocs/the%20end/.gitignore) في الجذر، لكن لا يوجد مجلد `.git` ولا فروع ولا سجل تعديلات محلي.
  - **أثر ذلك:** لا توجد إمكانية حالية لحساب `git diff` أو التراجع الآلي عن التغييرات. تم الحفاظ على جميع ملفات المستخدم المحلية والملفات البيئية (`.env`، `.data/`) دون أي مساس.

### 1.2 التقنيات والإصدارات والاعتماديات الفعلية (من `package.json` و`package-lock.json`)
- **بيئة التشغيل المقاسة:** `Node.js v18.20.4`، `npm 10.7.0`، نظام التشغيل `Windows`.
- **الاعتماديات المثبّتة فعليًا في `package-lock.json`:**

| الحزمة / التقنية | النطاق في `package.json` | الإصدار الفعلي المثبّت (`package-lock.json`) | الدور الفعلي في المراسلات |
| :--- | :--- | :--- | :--- |
| `@nestjs/core` / `@nestjs/common` / `@nestjs/websockets` | `^10.4.7` | `10.4.22` | خادم REST + بوابة WebSocket |
| `next` | `14.2.35` | `14.2.35` | تطبيق الويب (App Router بصفحة واحدة `page.tsx`) |
| `react` / `react-dom` | `^18.3.1` | `18.3.1` | واجهة المستخدم |
| `typescript` | `^5.6.3` | `5.9.3` | التدقيق النوعي |
| `socket.io` / `socket.io-client` | `^4.8.1` | `4.8.1` | البث الفوري `/realtime` (خادم وعميل) |
| `@tanstack/react-query` | `^5.62.7` | `5.62.7` | إدارة حالة الخادم والتخزين المؤقت والمزامنة |
| `pg` | `^8.13.1` | `8.23.1` | سائق PostgreSQL الإنتاجي + `LISTEN/NOTIFY` |
| `@electric-sql/pglite` | `^0.2.15` | `0.2.17` | PostgreSQL مدمج (WASM) للتطوير المحلي والاختبارات |
| `zod` | `^3.23.8` | `3.25.76` | التحقق من مدخلات `POST /messages/:peerUserId` |
| `express` / `helmet` | `^4.21.1` / `^7.1.0` | `4.22.3` / `7.2.0` | طبقة HTTP وترويسات الأمان |
| `jsonwebtoken` / `@node-rs/argon2` | `^9.0.2` / `^2.0.2` | `9.0.3` / `2.2.2` | توقيع JWT (HS256) وتشفير كلمات المرور |
| Redis | **غير مثبّت** | — | لا يوجد Redis في النظام (Pub/Sub بالذاكرة أو `pg_notify`) |

---

## 2. البنية الحالية بالتفصيل

### 2.1 التوضع المعماري في الخادم الخلفي (`apps/api`)
- لا توجد وحدة مستقلة باسم `messaging` في [`apps/api/src/modules/`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts).
- منطق الرسائل المباشرة مدمج بالكامل داخل وحدة عامة تُدعى **`social-hub`** تجمع **4 نطاقات غير مترابطة** في متحكّم واحد وخدمة واحدة وملف مخططات واحد:
  1. القصص (`stories`)
  2. المنشورات المحفوظة (`saved_posts`)
  3. الفعاليات والمناسبات (`events` + `event_rsvps`)
  4. **الرسائل المباشرة (`direct_messages`)** — في الأسطر [`368–560`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L368-L560) من `SocialHubService` والأسطر [`86–111`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts#L86-L111) من `SocialHubController`.
- جميع المتحكمات والخدمات مُسجّلة بشكل مسطّح (Flat Registration) داخل [`AppModule`](file:///c:/xampp/htdocs/the%20end/apps/api/src/app.module.ts#L49-L144) دون وحدات NestJS فرعية معزولة (لا يوجد `social-hub.module.ts`).

### 2.2 التوضع المعماري في الواجهة الأمامية (`apps/web`)
- يحتوي مجلد `apps/web/src/app/` على **ثلاثة ملفات فقط**:
  - [`layout.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/layout.tsx) (يغلّف التطبيق بـ `QueryProvider` ثم `RealtimeProvider`، ويضبط `html lang="ar" dir="rtl"` افتراضيًا)
  - [`page.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx) (صفحة أحادية ضخمة بـ 1974 سطرًا تدير التنقل عبر `useState<AppNavTab>('feed')`)
  - [`globals.css`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/globals.css) (ملف أنماط واحد بـ 4742 سطرًا)
- **لا توجد مسارات URL مخصصة للرسائل** (مثل `/messages` أو `/messages/[peerId]`). الوصول إلى الرسائل يتم حصريًا عبر حالة React المحلية `memberTab === 'messages'` و`activeChatPeer` داخل [`page.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L149).
- مكوّن [`MessagesPanel`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L46-L331) مدمج داخل [`SocialHubPanels.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx) إلى جانب `EventsPanel` و`SavedPostsPanel`.

### 2.3 الفجوة بين الوثائق التصميمية السابقة والواقع الفعلي المُنفَّذ
تتضمن وثائق المشروع المرجعية ([`BUSINESS_RULES.md`](file:///c:/xampp/htdocs/the%20end/BUSINESS_RULES.md#L152-L159) و[`DATABASE_DESIGN.md`](file:///c:/xampp/htdocs/the%20end/DATABASE_DESIGN.md#L195-L200)) تصميمًا مستقبليًا لمرحلة R6 لم يُنفَّذ بعد، بينما الواقع الفعلي الموجود في الترحيل `005` هو نسخة أولية بسيطة (MVP):

| القدرة | المذكور في `BUSINESS_RULES.md` / `DATABASE_DESIGN.md` | الواقع الفعلي المُنفَّذ في الكود اليوم |
| :--- | :--- | :--- |
| نموذج البيانات | 4 جداول: `conversations`، `conversation_participants`، `messages`، `message_deletions` | جدول واحد فقط: `direct_messages` (1:1 نصّي فقط) |
| المحادثات الجماعية | دعم حتى 100 عضو (`BR-MSG-01`) | **غير موجودة** (1:1 فقط) |
| طلبات المراسلة (`message_requests`) | عزل غير الأصدقاء دون إظهار `read_at` أو الكتابة حتى القبول (`BR-MSG-02`) | **غير منفّذة** رغم وجود القيمة الافتراضية في DB والواجهة |
| حالات التسليم | `sent` / `delivered` / `read` (`BR-MSG-03`) | يوجد `read_at` فقط في DB والحدث `dm.read`، **ولا يُعرض في الواجهة** |
| المرفقات والردود والحذف | `media_asset_id`، `reply_to_message_id`، حذف لدي/للجميع خلال 15 دقيقة | **غير موجودة** (نص خام فقط حتى 2000 حرف، بلا تعديل أو حذف أو مرفقات أو ردود) |
| كتم/أرشفة/تثبيت/بحث داخل المحادثات | `muted_until` وغيرها | **غير موجودة** |

---

## 3. الملفات والمكونات المرتبطة بالمراسلة

| الطبقة | الملف | الدور الدقيق في المراسلة |
| :--- | :--- | :--- |
| **العقود المشتركة** | [`packages/shared/src/realtime.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/realtime.ts#L13-L106) | تعريف `DM_CREATED` و`DM_READ` و`DM_TYPING` وحمولاتها (`RealtimeDirectMessagePayload`, `RealtimeDmReadPayload`, `RealtimeDmTypingPayload`) |
| **العقود المشتركة** | [`packages/shared/src/notifications.ts`](file:///c:/xampp/htdocs/the%20end/packages/shared/src/notifications.ts#L11) | تعريف `NOTIFICATION_TYPES.DIRECT_MESSAGE_RECEIVED` (دون فئة `messages` في `NotificationCategory`) |
| **قاعدة البيانات** | [`apps/api/src/db/migrations/005_social_hub_home_features.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/005_social_hub_home_features.sql#L72-L87) | إنشاء جدول `direct_messages` وفهرسَي `idx_dm_pair_created` و`idx_dm_recipient_unread` |
| **قاعدة البيانات** | [`apps/api/src/db/migrations/002_r2_social_graph_privacy.sql`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/002_r2_social_graph_privacy.sql#L9-L100) | جداول `user_privacy_settings` (`who_can_message`, `show_online_presence`) و`friendships` و`blocks` |
| **الخادم الخلفي (API)** | [`apps/api/src/modules/social-hub/social-hub.controller.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.controller.ts#L86-L111) | نقاط النهاية الثلاث: `GET messages/conversations`، `GET messages/:peerUserId`، `POST messages/:peerUserId` |
| **الخادم الخلفي (المنطق)** | [`apps/api/src/modules/social-hub/social-hub.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L368-L560) | تنفيذ `sendMessage` و`listConversations` و`getThread` |
| **الخادم الخلفي (التحقق)** | [`apps/api/src/modules/social-hub/social-hub.schemas.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.schemas.ts#L33-L37) | مخطط Zod: `sendMessageSchema` (`bodyText` من 1 إلى 2000 حرف، `.strict()`) |
| **الصلاحيات والخصوصية** | [`apps/api/src/modules/authorization/rebac.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/authorization/rebac.service.ts#L131-L293) | فحص وجود الحساب وحالته، الحظر الثنائي (`resolveVisibleTarget`, `blockFilterSql`, `isBlockedEitherWay`)، وإعدادات الخصوصية |
| **المصادقة والجلسات** | [`apps/api/src/modules/authorization/auth.guard.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/authorization/auth.guard.ts) و[`session-authenticator.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/authorization/session-authenticator.service.ts) | التحقق الموحّد لـ HTTP وWebSocket (JWT + `security_version` + `user_sessions` + حالة الحساب) |
| **البث الفوري (خادم)** | [`apps/api/src/modules/realtime/realtime.gateway.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L1019-L1097) | معالج `dm:typing`، العزل عبر `user:{userId}`، بث الأحداث، الإخلاء عند الحظر (`handleRoomEviction`) |
| **ناقل الأحداث وPub/Sub** | [`domain-event-bus.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/domain-event-bus.service.ts)، [`realtime-pubsub.adapter.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime-pubsub.adapter.ts)، [`pg-listen-notify.adapter.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/pg-listen-notify.adapter.ts) | النشر بعد الالتزام (`publishAfterCommit`) مع محوّل الذاكرة الافتراضي أو `pg_notify` متعدد النسخ |
| **الإشعارات والحسابات** | [`notifications.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/notifications/notifications.service.ts#L94-L220)، [`social-graph.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social/social-graph.service.ts#L898-L940)، [`identity.service.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/identity/identity.service.ts#L1569-L1616) | إصدار إشعار `direct_message_received`، الحظر الثنائي، وإزالة هوية الحساب |
| **الواجهة الأمامية (المكوّن)** | [`apps/web/src/components/SocialHubPanels.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L22-L331) | مكوّن `MessagesPanel` (قائمة المحادثات، دليل 15 مستخدمًا، نافذة الدردشة، نموذج الإرسال) |
| **الواجهة الأمامية (التكامل)** | [`apps/web/src/app/page.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L319-L335)، [`AppSidebar.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/AppSidebar.tsx#L166-L174)، [`FeedContentPanel.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/FeedContentPanel.tsx#L1193-L1225)، [`SocialPrivacyPanel.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialPrivacyPanel.tsx#L915-L926) | عدّاد غير المقروء المشترك في الشريط العلوي والجانبي، نقاط الدخول `onOpenChatWith`، وإعداد `whoCanMessage` |
| **البث والتخزين المؤقت (عميل)** | [`query-keys.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/query-keys.ts#L28-L32)، [`query-client.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/query-client.ts)، [`realtime-client.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-client.ts#L240-L289)، [`realtime-recovery.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-recovery.ts#L368-L404)، [`RealtimeProvider.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/RealtimeProvider.tsx) | مفاتيح الكاش، تحديث `dm.created`/`dm.read`، حالة الكتابة `typingPeers`، والاسترداد عبر `sinceId` |
| **الأنماط والترجمة** | [`globals.css`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/globals.css#L3100-L3158)، [`notifications.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/notifications.ts#L73-L74)، [`format.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/format.ts) | أنماط `.hm-chat-*` و`.split-sidebar-layout`، صياغة إشعار الرسالة، وتنسيق الوقت النسبي |

---

## 4. تدفق البيانات والاعتماديات

### 4.1 مسار إرسال وقراءة واسترداد الرسالة من الواجهة إلى قاعدة البيانات

```mermaid
sequenceDiagram
    participant UI as "MessagesPanel (React / TQ v5)"
    participant API as "apiRequest + AuthSessionManager"
    participant CTRL as "SocialHubController + AuthGuard"
    participant SVC as "SocialHubService"
    participant DB as "PostgreSQL / PGlite"
    participant BUS as "DomainEventBus + PubSub"
    participant GW as "RealtimeGateway (/realtime)"
    participant PEER as "Peer RealtimeClient + TQ Cache"

    UI->>API: POST /api/v1/messages/:peerId { bodyText }
    API->>CTRL: Bearer JWT + Accept-Language
    CTRL->>SVC: sendMessage(auth, peerId, bodyText)
    SVC->>DB: ReBAC (user + block + friendships + privacy)
    SVC->>DB: INSERT INTO direct_messages (بدون Transaction!)
    SVC->>DB: NotificationsService.emit (INSERT notifications + push + notification.created)
    SVC->>BUS: publishAfterCommit(undefined, user:sender & user:peer, dm.created)
    BUS->>GW: handlePubSubMessage -> emit realtime:event
    GW-->>PEER: dm.created -> تحديث thread cache + invalidate conversations
    GW-->>UI: dm.created (مُزال التكرار بـ msg.id وeventId)
    SVC-->>UI: 201 Created { ok: true, data: DirectMessageDto }
    UI->>UI: setQueryData(thread) + invalidate(conversations)
```

### 4.2 مسار الكتابة اللحظية (`dm:typing`) والاسترداد (`sinceId`)
1. **حالة الكتابة:** عند تغيّر حقل الإدخال في `MessagesPanel`، يستدعي `emitTyping(peerId, true)` ← يطبّق العميل تقييدًا (Throttle) بـ `450ms` ويرسل Socket.IO `dm:typing` ← يتحقق `RealtimeGateway.handleDmTyping` من المصادقة وتقييد الخادم (`400ms`) والحظر الثنائي وسياسة `friends_only` ← يبث `dm.typing` إلى `user:{targetId}` فقط ← يحتفظ `RealtimeProvider` بمؤقت انتهاء عرض `3500ms` ويُزيله فور وصول `dm.created`.
2. **فتح المحادثة والقراءة التلقائية:** استدعاء `GET /api/v1/messages/:peerUserId` ينفّذ فورًا `UPDATE direct_messages SET read_at = NOW()` لجميع الرسائل الواردة غير المقروءة من الطرف المقابل، ثم يبث `dm.read` لغرفتَي الطرفين، ثم يعيد `SELECT ... ORDER BY id ASC LIMIT 100`.
3. **الاسترداد بعد الانقطاع (`RealtimeRecoveryCoordinator`):** عند `reconnect` أو `visibilitychange` أو `online` (مع دمج `750ms`)، يجلب `GET /messages/:peerId?sinceId=<maxMsgId>` لجميع خيوط `['messages', 'thread']` المخزنة في الكاش ويدمجها تصاعديًا بـ `BigInt` ثم يبطل كاش `conversations`.

### 4.3 خريطة الاعتماديات المتبادلة والتشابك (Coupling)
- `SocialHubService` يحقن 6 تبعيات: `DatabaseService`، `AuthorizationService`، `RebacService`، **`ContentService`** (مطلوب للمنشورات المحفوظة فقط، لا علاقة له بالرسائل!)، `NotificationsService`، `DomainEventBus`.
- `page.tsx` و`MessagesPanel` يشتركان في مفتاح الكاش نفسه `queryKeys.messages.conversations()` لتفادي تكرار الطلبات بين الشريط العلوي وصفحة الرسائل (مثبّت في الاختبار `query-layer.test.ts`).
- نقطتا دخول أخريان تستدعيان `openChatWith(peer)` في `page.tsx`:
  - عمود جهات الاتصال في [`FeedContentPanel.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/FeedContentPanel.tsx#L1216) (يمرّر `avatarMediaId`).
  - زر «رسالة» في ملف العضو داخل [`SocialPrivacyPanel.tsx`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialPrivacyPanel.tsx#L920) (**يسقط `avatarMediaId`**).

---

## 5. عقود APIs والأحداث الفورية الحالية

### 5.1 نقاط النهاية REST (تحت البادئة العالمية `/api/v1` + غلاف `ResponseEnvelopeInterceptor`)

| الطريقة والمسار | الحراس والتحقق | المخرجات الناجحة | رموز الخطأ الممكنة |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/messages/conversations` | `AuthGuard` + `assertAccountCanPerform('read')` | `200 OK`: `{ ok: true, data: ConversationSummaryDto[], meta: { requestId, unreadCount } }` (حد أقصى 30 محادثة) | `401 AUTH_*`, `403 ACCOUNT_*` |
| `GET /api/v1/messages/:peerUserId` (+ اختياري `?sinceId=`) | `AuthGuard` + `parseIdParam` + `parseOptionalSinceId` + `resolveVisibleTarget` | `200 OK`: `{ ok: true, data: DirectMessageDto[], meta: { requestId } }` (حد أقصى 100 رسالة، **يغيّر حالة DB بتحديث `read_at`**) | `400 VALIDATION_ERROR`, `401`, `403 ACCOUNT_*`, `404 NOT_FOUND` (غير موجود أو محظور أو حساب غير مرئي) |
| `POST /api/v1/messages/:peerUserId` | `AuthGuard` + `assertAccountCanPerform('write')` + `sendMessageSchema` (`bodyText`: `trim().min(1).max(2000)`, `.strict()`) + `resolveVisibleTarget` + فحص `friends_only` | `201 Created`: `{ ok: true, data: DirectMessageDto, meta: { requestId } }` | `400 VALIDATION_ERROR`, `401`, `403 ACCOUNT_RESTRICTED`, `403 MESSAGING_FRIENDS_ONLY`, `404 NOT_FOUND`, `409 SELF_MESSAGE_FORBIDDEN` |

- **نقاط مساندة مستخدمة في صفحة الرسائل:**
  - `GET /api/v1/profiles?limit=15` — تُستخدم لملء قائمة «بدء محادثة جديدة» (تعيد أحدث 15 حسابًا مرئيًا غير محظور، دون بحث أو ترقيم صفحات).
  - `PATCH /api/v1/privacy/settings` — تعديل `whoCanMessage` (`'everyone' | 'friends_only' | 'message_requests'`) و`showOnlinePresence`.

### 5.2 أشكال DTOs الحالية
```ts
// ConversationSummaryDto
{
  peer: { id: string; username: string; fullName: string; avatarMediaId: string | null };
  lastMessage: string;
  lastMessageAt: string; // ISO-8601
  lastMessageBySelf: boolean;
  unreadCount: number;
}

// DirectMessageDto
{
  id: string;
  senderUserId: string;
  recipientUserId: string;
  bodyText: string;
  readAt: string | null; // ISO-8601 | null
  createdAt: string;     // ISO-8601
}
```

### 5.3 عقود WebSocket (`/realtime` — Socket.IO)
- **المصادقة:** حصريًا عبر `socket.handshake.auth.token` (مرفوض في URL query). الغرف التلقائية: `user:{userId}` و`session:{sessionId}`. لا توجد غرف خاصة بالمحادثات (`conversation:*`).
- **الأحداث المرتبطة بالمراسلة:**
  - `dm:typing` (Client → Server): `{ recipientUserId: string, isTyping: boolean }` → Ack `{ ok: true, data: { delivered: boolean } }`.
  - `realtime:event` (Server → Client, Envelope v1: `{ eventId, type, version: 1, occurredAt, entityId, actorId, payload }`):
    - `dm.created` → يُبث إلى `user:{senderId}` و`user:{recipientId}`.
    - `dm.read` → يُبث إلى `user:{readerId}` و`user:{peerId}` بحمولة `{ peerUserId, readerUserId, readAt, markedCount }`.
    - `dm.typing` → يُبث إلى `user:{targetId}` فقط بحمولة `{ senderUserId, recipientUserId, isTyping }`.
    - `presence.changed` → للأصدقاء المتبادلين المفعّلين لـ `show_online_presence = TRUE` فقط.
    - `session.revoked` → فصل فوري عند إبطال الجلسة أو انتهاء JWT.

---

## 6. قاعدة البيانات والعلاقات والفهارس والاستعلامات

### 6.1 المخطط الفعلي (`005_social_hub_home_features.sql`)
```sql
CREATE TABLE IF NOT EXISTS direct_messages (
  id BIGSERIAL PRIMARY KEY,
  sender_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body_text TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dm_not_self CHECK (sender_user_id <> recipient_user_id),
  CONSTRAINT chk_dm_non_empty CHECK (LENGTH(TRIM(body_text)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_dm_pair_created
  ON direct_messages (LEAST(sender_user_id, recipient_user_id), GREATEST(sender_user_id, recipient_user_id), id DESC);
CREATE INDEX IF NOT EXISTS idx_dm_recipient_unread
  ON direct_messages (recipient_user_id, read_at) WHERE read_at IS NULL;
```

### 6.2 العلاقات مع الجداول الأخرى
- `direct_messages.sender_user_id` و`recipient_user_id` → `users(id) ON DELETE CASCADE`.
- تعتمد استعلامات المراسلة قرائيًا على: `users` (`account_status`), `blocks` (`blocker_user_id`, `blocked_user_id`), `friendships` (`user_one_id < user_two_id`), `user_privacy_settings` (`who_can_message`, `show_online_presence`).
- الكتابة الجانبية في `sendMessage()` تُدرج صفًا في `notifications` (`notification_type = 'direct_message_received'`, `payload_json = { preview }`).
- **إزالة هوية الحساب (`IdentityService.anonymizeAccount`):** عند حذف الحساب نهائيًا يتحول `account_status` إلى `'deleted_anonymized'` ولا يُحذف الصف من `users`، بالتالي **تبقى صفوف `direct_messages` ونصوص الرسائل الصريحة مخزّنة في القاعدة دون إخفاء أو حذف** (مع أنها تُحجب عن العرض بفلتر `VISIBLE_STATUSES_SQL` و`resolveVisibleTarget`).

### 6.3 تحليل الفهارس وأداء الاستعلامات
1. **فهرس `idx_dm_pair_created` غير مستخدم فعليًا في الاستعلامات (Expression Index Mismatch):**
   - الفهرس مُعرَّف بالتعبيرات `(LEAST(sender_user_id, recipient_user_id), GREATEST(sender_user_id, recipient_user_id), id DESC)`.
   - استعلام `getThread` ([`social-hub.service.ts:544-545`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L544-L545)) يكتب `WHERE (sender_user_id = $1 AND recipient_user_id = $2) OR (sender_user_id = $2 AND recipient_user_id = $1)` دون استخدام `LEAST/GREATEST`، فلا يستطيع مخطّط PostgreSQL مطابقة فهرس التعبير.
   - استعلام `listConversations` ([`social-hub.service.ts:462`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L462)) يكتب `WHERE dm.sender_user_id = $1 OR dm.recipient_user_id = $1` ولا يوجد فهرس على `(sender_user_id, id DESC)` أو `(recipient_user_id, id DESC)`، فيفرض مسحًا تسلسليًا (`Seq Scan`) + فرزًا نافذيًا `ROW_NUMBER()` عبر كل رسائل المستخدم + استعلامًا فرعيًا مترابطًا (`correlated subquery`) لحساب `unread_cnt` لكل محادثة.
2. **خلل اقتطاع الرسائل الأحدث (`ORDER BY id ASC LIMIT 100`):**
   - في `getThread` ([`social-hub.service.ts:547-548`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L547-L548)) عند التحميل الابتدائي (`sinceId IS NULL`)، يُرجع الاستعلام **أقدم 100 رسالة فقط** ويخفي نهائيًا الرسائل رقم 101 فما فوق! ولا يوجد أي ترقيم صفحات خلفي (`beforeId`/`cursor`).
3. **غياب الذرية المعاملاتية (Missing Transaction Boundary):**
   - `sendMessage()` ينفّذ `INSERT INTO direct_messages` ثم `notifications.emit(...)` ثم `eventBus.publishAfterCommit(undefined, ...)` كعمليات منفصلة ذاتية الالتزام (Auto-Commit) بدلًا من `this.db.transaction(...)`. في حال فشل خطوة الإشعار بعد نجاح الإدراج تبقى الرسالة محفوظة دون إشعار ودون حدث `dm.created`.
   - كما أن `getThread()` ينفّذ `UPDATE` (تحديد القراءة) ثم `SELECT` خارج معاملة واحدة.
4. **حد `LIMIT 30` ثابت لقائمة المحادثات وعدّاد `totalUnread` غير دقيق:**
   - `listConversations()` يقتطع النتيجة عند 30 محادثة دون cursor pagination، ويحسب `totalUnread` بجمع `unreadCount` لتلك الـ 30 محادثة فقط ([`social-hub.service.ts:477-481`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L477-L481)). أي رسائل غير مقروءة في المحادثة #31 فأكثر تسقط من العدّاد.

---

## 7. نظام المصادقة والجلسات والحظر وصلاحيات الوصول

| البوابة الأمنية | الحالة الفعلية | التفاصيل والأدلة |
| :--- | :--- | :--- |
| **مصادقة HTTP وWebSocket** | **سليمة وموحّدة** | كل من `AuthGuard` و`RealtimeGateway.authenticateHandshake` يستدعيان `SessionAuthenticatorService.authenticateAccessToken()` (HS256 + `security_version` + `user_sessions` + حالة الحساب). تجديد الرموز في العميل محمي بقفل أحادي المسار عبر التبويبات (`AuthSessionManager`). |
| **بوابة حالة الحساب (`AuthorizationService`)** | **مفعّلة** | الحسابات `suspended` / `deleted_anonymized` / `deactivated` / `pending_verification` ممنوعة كليًا. الحساب `restricted` مسموح له بالقراءة (`listConversations`, `getThread`) وممنوع من الإرسال (`sendMessage` يتحقق من `'write'`). **ثغرة طفيفة:** `handleDmTyping` في `RealtimeGateway` لا يفحص `assertAccountCanPerform(auth, 'write')` للحساب المقيّد (`restricted`). |
| **الحظر الثنائي (`RebacService`)** | **مفعّل في REST و`dm:typing`، ناقص في الإخلاء اللحظي** | `resolveVisibleTarget` و`blockFilterSql` يعيدان `404 NOT_FOUND` غير مميّز (يمنع كشف حالة الحظر). لكن عند تنفيذ حظر جديد في [`SocialGraphService.block`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social/social-graph.service.ts#L933-L937)، يقوم [`RealtimeGateway.handleRoomEviction`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L847-L859) بإخلاء غرف المنشورات والريلز وإطفاء الحضور فقط، **ولا يرسل `cache.purge` لمسح كاش المحادثات أو إغلاق خيط الدردشة المفتوح** في المتصفح. |
| **سياسة الخصوصية `who_can_message`** | **منفّذة جزئيًا (فجوة حرجة)** | القيمة الافتراضية لكل حساب جديد هي `'message_requests'` ([`002_r2_social_graph_privacy.sql:13`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/002_r2_social_graph_privacy.sql#L13)) وتظهر كخيار مستقل في [`SocialPrivacyPanel.tsx:1698`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialPrivacyPanel.tsx#L1698)، لكن الكود الخلفي في [`sendMessage`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L381) و[`handleDmTyping`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L1074) يفحص `=== 'friends_only'` فقط، مما يجعل `'message_requests'` تسمح لأي غريب بالإرسال المباشر إلى الصندوق الوارد واستلام إيصال القراءة والكتابة تمامًا مثل `'everyone'`. |
| **حدود المعدل (Rate Limiting)** | **غائبة تمامًا على REST** | لا يوجد أي استدعاء لـ `RateLimitService` في `POST /messages/:peerUserId` (بعكس التسجيل/OTP وطلبات الصداقة والمتابعة)، مما يفتح باب الإغراق (DM Spam / Flooding). يوجد تقييد `400ms` فقط على `dm:typing`. |
| **خصوصية الإشعارات وتصنيفها** | **تصنيف خاطئ + تسريب مقتطف** | `sendMessage()` يُصدر إشعار `direct_message_received` تحت `category: 'friend_requests'` ([`social-hub.service.ts:409`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L409)) — أي أن إيقاف إشعارات «طلبات الصداقة» يوقف إشعارات الدفع للرسائل الخاصة! كما يُحفظ أول 80 حرفًا من نص الرسالة الخاصة في `notifications.payload_json`. |

---

## 8. آلية المزامنة الفورية، حالات الواجهة، وتوافق الأجهزة واللغات

### 8.1 البنية التحتية للمزامنة الفورية (متحقّق وجودها فعليًا)
- **WebSocket / Socket.IO:** فعّال ومُفعَّل عبر `YamnaSocketIoAdapter` و`RealtimeGateway` على المسار `/realtime`، مع `RealtimeClientManager` (عدّ مراجع آمن لـ React 18 StrictMode مع مهلة `120ms`، إعادة اتصال أسّية عشوائية `1s–30s`، تجديد JWT ديناميكي قبل الاتصال، إزالة تكرار `SeenEventIdDeduplicator` بسعة 500، وحارس إصدار `StaleEventVersionGuard`).
- **Event Bus & Pub/Sub:** `DomainEventBus` + `InProcessPubSubAdapter` (افتراضي) + `PgListenNotifyAdapter` (`REALTIME_PUBSUB=pg_notify` مع سقف `7500` بايت تحت حد PostgreSQL البالغ 8KB).
- **TanStack Query v5:** مُهيّأ في `QueryProvider` (`staleTime: 30s`, `gcTime: 5m`, `retry <= 1` لأخطاء 5xx فقط، `refetchOnWindowFocus: false`, `refetchOnReconnect: true`). مفتاح `queryKeys.messages.conversations()` مشترك بدون طلب مكرر بين الشريط العلوي و`MessagesPanel`.
- **عيب خطير في الاسترداد التلقائي (`RealtimeRecoveryCoordinator`):**
  - في [`realtime-recovery.ts:369-382`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-recovery.ts#L369-L382)، عند عودة التبويب للرؤية (`visibilitychange`) أو إعادة الاتصال، يمر المنسّق على **كل خيط محادثة مخزّن في كاش TanStack Query** (ويبقى في الكاش لمدة 5 دقائق حتى لو غادر المستخدم صفحة الرسائل أو انتقل لمحادثة أخرى!) ويستدعي `GET /messages/${peerId}?sinceId=...`.
  - لأن `GET /messages/:peerUserId` يعلّم الرسائل كمقروءة تلقائيًا حتى مع `sinceId`، يؤدي تبديل تبويب المتصفح إلى **تعليم رسائل محادثات خلفية كمقروءة بصمت** وإرسال `dm.read` للطرف الآخر دون أن يقرأها المستخدم!

### 8.2 فحص حالات التحميل والأخطاء والفراغ وإعادة المحاولة في `MessagesPanel`
- **حالات التحميل (`isLoading` / `isFetching`):** **غير مُعالجة نهائيًا.** أثناء تحميل `conversationsQuery` يظهر نص الفراغ المضلل («لا توجد محادثات بعد»)، وأثناء تحميل `threadQuery` يظهر نص «أرسل أول رسالة إلى...» بدل هيكل تحميل (`Skeleton`).
- **حالات الأخطاء وإعادة المحاولة:** لا توجد أي واجهة خطأ مضمّنة أو زر «إعادة المحاولة» (`refetch()`). الأخطاء تُحوّل فقط إلى Toast علوي في `page.tsx`، بل إن خطأ `directoryQuery.error` **مُهمَل كليًا** دون أي إشعار.
- **التحديث التفاؤلي وحالة الإرسال:** لا يوجد إرسال تفاؤلي (`Optimistic UI`) ولا حالة «جاري الإرسال / فشل الإرسال / إعادة الإرسال» على مستوى الفقاعة. فشل الطلب يعرض Toast فقط.
- **التمرير التلقائي (Auto-Scroll):** لا يوجد `useRef` أو `scrollIntoView` على `.hm-chat-stream`؛ عند فتح محادثة طويلة أو وصول/إرسال رسالة جديدة لا يتمرر العرض تلقائيًا لأسفل.
- **إيصالات القراءة:** رغم تحديث `m.readAt` في الكاش لحظيًا عبر `dm.read`، لا يعرض JSX في [`SocialHubPanels.tsx:294-304`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L294-L304) أي علامة قراءة (`✓` / `✓✓` / «تمت القراءة»).
- **حقل الإدخال:** يستخدم `<input>` أحادي السطر بلا دعم `Shift+Enter` وبلا `maxLength={2000}` ولا عدّاد أحرف.

### 8.3 فحص الهاتف والحاسوب والعربية (RTL) والإنجليزية (LTR)
> **تنبيه شفافية إلزامي:** تم استدعاء وكيل المتصفح (`browser` subagent) لفحص التطبيق الحي على `http://localhost:3000` عبر المصفوفة الكاملة (حاسوب/هاتف × عربي/إنجليزي)، إلا أن خادم **`chrome_devtools` MCP غير متاح/غير محمّل** في بيئة التنفيذ الحالية؛ لذا لم تُسجَّل مشاهدات بصرية حيّة من المتصفح، وتم الاعتماد بدقة على التدقيق الساكن لملفات TSX وCSS، مع إدراج النقاط البصرية الحيّة صراحةً في قسم «الملاحظات غير المؤكدة».

- **الحاسوب (`>= 768px` حتى `1920px+` في [`globals.css`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/globals.css#L3517-L3760)):**
  - يتحول `.split-sidebar-layout` إلى عمودين: عمود جانبي (`275px` → `290px` → `310px` → `330px`) + نافذة الدردشة `minmax(0, 1fr)`.
  - الشريط العلوي (`hm-top-tabs`) والشريط الجانبي (`AppSidebar`) يعرضان تبويب الرسائل مع عدّاد `unreadMessagesCount` — لكن **دون سقف `99+`** (بعكس عدّاد الإشعارات الذي يطبّق `99+` في [`page.tsx:1045`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L1045)).
- **الهاتف (`< 768px` في [`globals.css:178-184`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/globals.css#L178-L184)):**
  - يتحول `.split-sidebar-layout` إلى عمود واحد (`grid-template-columns: minmax(0, 1fr)`) يعرض `<aside>` (قائمة المحادثات + قائمة 15 عضوًا من الدليل كاملةً!) **فوق** `.hm-chat-card` في نفس الصفحة دائمًا.
  - **لا يوجد تبديل Master-Detail على الهاتف ولا زر رجوع لقائمة المحادثات**؛ عند نقر المستخدم على محادثة، تظل قائمة المحادثات والدليل تشغل أعلى الشاشة ولا ينتقل التركيز تلقائيًا إلى نافذة الدردشة أسفل الصفحة.
  - ارتفاع `.hm-chat-stream` مقيد بـ `max-height: 52dvh` ثابت؛ وزر الرسائل على الهاتف موجود في الشريط العلوي (`fb-mobile-search-btn`) وليس في الشريط السفلي (`mobile-bottom-nav`)، كما يفتقر عدّاده لسقف `9+` (بعكس الإشعارات في [`page.tsx:1112`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L1112)).
- **العربية (RTL) والإنجليزية (LTR):**
  - يبدّل [`page.tsx:182-186`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L182-L186) السمتين `document.documentElement.lang` و`dir` ديناميكيًا (`rtl`/`ltr`).
  - تستخدم فقاعات الدردشة خصائص CSS منطقية سليمة (`justify-content: flex-end/flex-start`, `border-end-end-radius`, `border-end-start-radius`, `padding-inline-end`) وتترجم جميع نصوص `MessagesPanel` عبر `ar ? '...' : '...'` (لا تعتمد على `DICT` في `i18n.ts`).
  - **ملاحظتان مؤكدتان في i18n/RTL:** (1) أيقونة [`SendIcon`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/Icons.tsx#L167-L174) ثابتة الاتجاه نحو اليمين الأعلى دون قلب أفقي في RTL. (2) لا يوجد في [`apps/web/src/lib/i18n.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/i18n.ts) أي مفاتيح ترجمة موحّدة للرسائل؛ جميع النصوص مضمّنة يدويًا في JSX.

---

## 9. المشكلات المؤكدة والملاحظات غير المؤكدة

### 9.1 المشكلات المؤكدة (مثبتة بالأدلة من الكود والمخططات)

| # | الخطورة | التصنيف | المشكلة المؤكدة | الدليل المرجعي |
| :--- | :---: | :--- | :--- | :--- |
| **C-01** | **حرجة** | قاعدة البيانات / API | `getThread()` يستخدم `ORDER BY id ASC LIMIT 100` دون pagination خلفي؛ بعد تجاوز 100 رسالة في المحادثة يختفي كل ما هو أحدث من الرسالة #100 عند الفتح الأولي. | [`social-hub.service.ts:547-548`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L547-L548) |
| **C-02** | **حرجة** | الأمان والخصوصية | سياسة الخصوصية الافتراضية `who_can_message = 'message_requests'` غير منفّذة في الخادم وتعمل تمامًا كـ `'everyone'` (تسمح بالإرسال المباشر + `read_at` + `dm:typing` لغير الأصدقاء)، بما يخالف `BR-MSG-02` وتوقعات المستخدم من واجهة الإعدادات. | [`002_r2_social_graph_privacy.sql:13`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/002_r2_social_graph_privacy.sql#L13)، [`social-hub.service.ts:380-389`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L380-L389)، [`realtime.gateway.ts:1074`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L1074) |
| **C-03** | **حرجة** | المزامنة / دلالات HTTP | استدعاء `GET /messages/:peerId?sinceId=` في `RealtimeRecoveryCoordinator` يعيد جلب كل المحادثات المخزّنة في الكاش (حتى غير المفتوحة حاليًا لمدة 5 دقائق) ويُجري الخادم `UPDATE read_at = NOW()` كأثر جانبي على `GET`، فيُعلّم رسائل غير مقروءة كمقروءة بصمت! | [`realtime-recovery.ts:369-382`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-recovery.ts#L369-L382)، [`social-hub.service.ts:508-513`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L508-L513) |
| **C-04** | **عالية** | الأداء والفهارس | فهرس `idx_dm_pair_created` (`LEAST/GREATEST`) لا يتطابق مع شروط `WHERE` في `getThread` و`listConversations`؛ لا توجد فهارس على `(sender_user_id, id DESC)` أو `(recipient_user_id, id DESC)`، وتُحسب المحادثات بـ `ROW_NUMBER()` + subquery مترابطة + `LIMIT 30` مع عدّاد `totalUnread` غير مكتمل. | [`005_social_hub_home_features.sql:84-87`](file:///c:/xampp/htdocs/the%20end/apps/api/src/db/migrations/005_social_hub_home_features.sql#L84-L87)، [`social-hub.service.ts:451-495`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L451-L495) |
| **C-05** | **عالية** | الأمان (مكافحة الإغراق) | غياب تام لأي Rate Limiting على `POST /api/v1/messages/:peerUserId`. | [`social-hub.service.ts:372-436`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L372-L436) |
| **C-06** | **عالية** | سلامة المعاملات | `sendMessage()` لا يجمع `INSERT direct_messages` و`notifications.emit()` و`publishAfterCommit()` داخل `this.db.transaction(...)` (خطر تشتت الحالة بين DB والإشعارات والبث الفوري). | [`social-hub.service.ts:391-433`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L391-L433) |
| **C-07** | **عالية** | الأمان والخصوصية اللحظية | الحظر الثنائي (`SocialGraphService.block`) لا يبث `cache.purge` لنطاق المحادثات؛ فتبقى رسائل الطرف المحظور ظاهرة في كاش الواجهة حتى إعادة الجلب. | [`realtime.gateway.ts:847-859`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/realtime/realtime.gateway.ts#L847-L859)، [`realtime-client.ts:570-585`](file:///c:/xampp/htdocs/the%20end/apps/web/src/lib/realtime-client.ts#L570-L585) |
| **C-08** | **عالية** | تجربة الهاتف والواجهة | غياب نمط Master-Detail على الهاتف (`<768px`) وغياب زر الرجوع، وغياب Auto-Scroll لأسفل المحادثة، وغياب حالات التحميل (`Skeleton`) وحالات الخطأ/إعادة المحاولة المضمّنة، وغياب التوجيه بالمسارات (`/messages`). | [`SocialHubPanels.tsx:200-329`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L200-L329)، [`globals.css:178-184`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/globals.css#L178-L184) |
| **C-09** | **متوسطة** | التصميم المعماري | تشابك الرسائل داخل `SocialHubController` / `SocialHubService` / `SocialHubPanels.tsx` مع القصص والمحفوظات والفعاليات + حقن `ContentService` غير الضروري للرسائل. | [`social-hub.service.ts:59-67`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L59-L67) |
| **C-10** | **متوسطة** | الإشعارات والخصوصية | إرسال إشعار الرسالة تحت فئة خاطئة `category: 'friend_requests'`، وحفظ مقتطف 80 حرفًا من نص الرسالة في `notifications.payload_json`، وعدم فتح المحادثة عند النقر على إشعار الرسالة في القائمة المنسدلة. | [`social-hub.service.ts:405-411`](file:///c:/xampp/htdocs/the%20end/apps/api/src/modules/social-hub/social-hub.service.ts#L405-L411)، [`page.tsx:1158-1164`](file:///c:/xampp/htdocs/the%20end/apps/web/src/app/page.tsx#L1158-L1164) |
| **C-11** | **متوسطة** | وظائف المراسلة الأساسية | غياب عرض إيصالات القراءة في UI، غياب البحث في المحادثات والمستخدمين (قائمة ثابتة لـ 15 عضوًا فقط)، غياب `maxLength={2000}` والكتابة متعددة الأسطر، غياب الحذف/التعديل/الردود/المرفقات/المحادثات الجماعية. | [`SocialHubPanels.tsx:240-325`](file:///c:/xampp/htdocs/the%20end/apps/web/src/components/SocialHubPanels.tsx#L240-L325) |
| **C-12** | **منخفضة** | تفاصيل الواجهة والتكامل | (أ) `SocialPrivacyPanel.tsx:920` لا يمرر `avatarMediaId` إلى `onOpenChatWith`. (ب) `handleDmTyping` لا يمنع الحساب `restricted`. (ج) عدّاد `unreadMessagesCount` بلا سقف `99+`/`9+`. (د) الخاصية `onUnreadChanged` في `MessagesPanel` ميتة ولا تُمرّر. (هـ) `directoryQuery.error` غير معالج. (و) بقاء صفوف `direct_messages` بعد `anonymizeAccount`. (ز) `SendIcon` لا ينقلب في RTL. | مواضع متعددة موثّقة في الأقسام 4–8 |
| **C-13** | **عالية (تشغيلية)** | الحوكمة وإدارة الشيفرة | غياب مستودع Git (`.git`) في جذر المشروع يمنع التتبع والـ diff والتراجع الآمن قبل بدء التعديلات. | ناتج `git status` في القسم 1.1 |

### 9.2 الملاحظات غير المؤكدة (تتطلب تحققًا حيًّا في بيئة التشغيل)
1. **التجربة البصرية والتفاعلية الحية (Desktop/Mobile × AR/EN):** لم تُختبر فعليًا في المتصفح بسبب عدم توفر خادم `chrome_devtools` MCP؛ وعليه لم يُقَس فعليًا `scrollWidth`، وتأثير لوحة المفاتيح الافتراضية على `52dvh`، وتداخل العناصر على الشاشات الصغيرة (`320px–375px`)، وحالة اتصال WebSocket في بيئة المتصفح الحية.
2. **خطط التنفيذ الفعلية على PostgreSQL إنتاجي بحجم بيانات كبير:** تحليل عدم استخدام `idx_dm_pair_created` يستند إلى قواعد مطابقة فهارس التعبيرات في PostgreSQL، ولم يُشغَّل `EXPLAIN ANALYZE` على خادم PostgreSQL إنتاجي مملوء بعشرات الآلاف من الرسائل.
3. **سلوك ضغط الحمولة في `PgListenNotifyAdapter` للرسائل العربية الطويلة:** رسالة عربية بطول 2000 حرف تستهلك ~3800–4500 بايت UTF-8 قبل تغليف JSON، وهو أقل من سقف `7500` بايت، لكن لم يُقَس فعليًا سيناريو رسالة قصوى مع عدة غرف عبر `pg_notify` حي.

---

## 10. نتائج الاختبارات الفعلية

تم تنفيذ جميع الاختبارات الآمنة (قرائية بالكامل؛ PostgreSQL في الذاكرة `memory://` دون تعديل أي ملف في مساحة العمل):

### 10.1 التدقيق النوعي (`tsc --noEmit`)
- `npm --workspace=@yamna/shared run typecheck` → **PASS** (0 أخطاء)
- `npm --workspace=@yamna/api run typecheck` → **PASS** (0 أخطاء)
- `npm --workspace=@yamna/web run typecheck` → **PASS** (0 أخطاء)

### 10.2 اختبارات الخادم الخلفي (`apps/api` — Jest)
- **التشغيل المستهدف لوحدة الرسائل والمزامنة:**
  - `src/test/r4b.social-hub.spec.ts` — **PASS** (4/4)
  - `src/test/p2.realtime-gateway.spec.ts` — **PASS** (6/6) — زمن توصيل DM المقاس: `single=27.5ms`, `burst15 p50=22.0ms, p95=25.8ms`
  - `src/test/p4.recovery-scalability.spec.ts` — **PASS** (7/7)
  - `src/test/p0b.notifications-privacy.spec.ts` — **PASS** (3/3)
  - **المجموع المستهدف:** **4/4 حزم، 20/20 اختبارًا ناجحًا** (`36.272s`).
- **التشغيل الكامل لخط الأساس (`apps/api`):**
  - **15/15 حزمة Jest، 80/80 اختبارًا ناجحًا** (`93.244s`) — زمن توصيل DM المقاس: `single=29.3ms`, `burst15 p50=27.0ms, p95=35.6ms`.

### 10.3 اختبارات الواجهة الأمامية (`apps/web/tests/*.test.ts` عبر `tsx`)
| الملف | النتيجة الفعلية | تغطية المراسلات |
| :--- | :---: | :--- |
| [`realtime-client.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/realtime-client.test.ts) | **8 / 8 PASS** | `dm.created` (dedup)، `dm.read`، استهلاك `useRealtime()` في `MessagesPanel` |
| [`p4-recovery.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/p4-recovery.test.ts) | **6 / 6 PASS** | استرداد `sinceId` لـ `/messages/:peerId`، دمج بدون تكرار، مسح الكاش عند `403/404` |
| [`query-layer.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/query-layer.test.ts) | **8 / 8 PASS** | مشاركة كاش `messages.conversations()` بين الشريط العلوي و`MessagesPanel` |
| [`notifications.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/notifications.test.ts) | **5 / 5 PASS** | تنسيق `direct_message_received` بالعربية والإنجليزية |
| [`auth-session.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/auth-session.test.ts) | **12 / 12 PASS** | تدوير الرموز والتنسيق بين التبويبات وتسجيل الخروج |
| [`media-cache.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/media-cache.test.ts) | **8 / 8 PASS** | كاش الصور (`Avatar`) وتنظيف الذاكرة |
| [`p3-social-realtime.test.ts`](file:///c:/xampp/htdocs/the%20end/apps/web/tests/p3-social-realtime.test.ts) | **7 / 7 PASS** | أحداث الشبكة الاجتماعية وفحص الإصدار وإزالة التكرار |
| **المجموع الكلي للاختبارات الآلية** | **134 / 134 PASS** | **80 خادم + 54 واجهة + 3/3 typecheck** |

### 10.4 فجوات التغطية الاختبارية المؤكدة
لا توجد حاليًا أي اختبارات تغطي: (1) محادثة تضم أكثر من 100 رسالة، (2) أكثر من 30 محادثة وحساب `totalUnread`، (3) سياسة `whoCanMessage = 'friends_only'` أو `'message_requests'`، (4) منع الحساب `restricted` من الإرسال، (5) خطأ `409 SELF_MESSAGE_FORBIDDEN`، (6) اختبارات مكوّنات React لـ `MessagesPanel`، (7) اختبارات E2E للمتصفح (الهاتف/الحاسوب × RTL/LTR).

---

## 11. المخاطر والآثار الجانبية المحتملة على بقية النظام

1. **خطر كسر وظائف `SocialHub` الأخرى أثناء الفصل:** فصل وحدة المراسلة عن `SocialHubController` و`SocialHubService` و`SocialHubPanels.tsx` قد يؤثر على القصص والمحفوظات والفعاليات إذا لم تُبقَ العقود والمسارات القديمة متوافقة أو تُفصل بعناية.
2. **خطر كسر اختبارات خط الأساس عند فصل القراءة عن `GET`:** الاختبارات [`r4b.social-hub.spec.ts:188-198`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/r4b.social-hub.spec.ts#L188-L198) و[`p2.realtime-gateway.spec.ts:417-426`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p2.realtime-gateway.spec.ts#L417-L426) و[`p4.recovery-scalability.spec.ts`](file:///c:/xampp/htdocs/the%20end/apps/api/src/test/p4.recovery-scalability.spec.ts) تفترض أن `GET /api/v1/messages/:peerUserId` يعلّم الرسائل كمقروءة. أي تغيير في سلوك القراءة (مثل نقطة نهاية صريحة `POST .../read` أو تعطيل التعليم التلقائي عند `?sinceId=`) يجب أن يحافظ على التوافق العكسي أو يحدّث العقود والاختبارات باتساق محكم.
3. **خطر كسر الكاش المشترك مع الشريط العلوي (`page.tsx` و`AppSidebar`):** الشريط العلوي يعتمد على `queryKeys.messages.conversations()` وقراءة `meta.unreadCount` مباشرة. تغيير شكل استجابة `/messages/conversations` أو مفتاح الكاش دون تحديث `page.tsx` و`realtime-client.ts` سيكسر عدّاد الرسائل الفوري ويزيد عدد طلبات الشبكة.
4. **خطر إشعارات الدفع والتفضيلات:** إضافة فئة `messages` إلى `NotificationCategory` و`notification_preferences` تتطلب ترحيلًا متوافقًا مع `packages/shared/src/notifications.ts` و`NotificationsService` وواجهة الإشعارات في `page.tsx`.
5. **غياب Git:** أي تعديل لاحق قبل تهيئة Git يرفع خطر فقدان العمل أو صعوبة تتبع الانحدارات.

---

## 12. قائمة التغييرات المطلوبة مرتبة حسب الأولوية والقرار الختامي

### الأولوية P0 — إصلاحات بنيوية وأمنية حرجة (أساس المعمارية)
1. **فصل وحدة المراسلة المعمارية (`messaging` module)** في الخادم والواجهة (مقابل فك الاقتران من `social-hub`)، مع تصميم مخطط قاعدة بيانات معياري يدعم `conversations` و`conversation_participants` و`messages` و`message_deletions` (متسقًا مع `DATABASE_DESIGN.md` و`BUSINESS_RULES.md`) أو خطة ترحيل خالية من فقدان البيانات من `direct_messages`.
2. **إصلاح اقتطاع الرسائل وترقيم الصفحات ثنائي الاتجاه:** دعم `cursor`/`beforeId` (الأحدث أولًا مع إعادة الترتيب للعرض) إلى جانب `sinceId`، وإصلاح `listConversations` بترقيم صفحات وعدّاد `totalUnread` دقيق غير مقيّد بـ `LIMIT 30`، وإصلاح الفهارس لتطابق الاستعلامات الفعلية.
3. **إصلاح دلالات القراءة والاسترداد:** فصل تعليم القراءة إلى إجراء صريح (`POST .../read` مع `lastReadMessageId`) ومنع `RealtimeRecoveryCoordinator` من تعليم محادثات غير نشطة كمقروءة أثناء الاسترداد الخلفي.
4. **تنفيذ سياسة `who_can_message = 'message_requests'` بالكامل (`BR-MSG-02`)** (عزل طلبات غير الأصدقاء، إخفاء `read_at` و`dm:typing` حتى القبول/الرفض).
5. **تغليف عمليات الكتابة في معاملات ACID (`this.db.transaction`)** + ربط `publishAfterCommit(tx, ...)` بـ `tx` الفعلي + إضافة **Rate Limiting** على إرسال الرسائل + بث `cache.purge` لنطاق المحادثات عند `bilateral_block`.

### الأولوية P1 — تجربة المستخدم وجودة الواجهة والأداء
6. **تصميم تجربة هاتف وحاسوب متكاملة:** Master-Detail على الهاتف مع زر رجوع، مسارات URL حقيقية أو مزامنة عنوان متسقة، Auto-Scroll ذكي (يحترم موقع القراءة عند التصفح للأعلى)، حالات `Skeleton` للتحميل، حالات خطأ مع زر إعادة المحاولة، وارسال تفاؤلي مع إعادة إرسال الرسالة الفاشلة.
7. **إكمال أساسيات المراسلة اليومية:** عرض إيصالات التسليم والقراءة (`sent`/`delivered`/`read`)، البحث في المحادثات والمستخدمين، حقل إدخال متعدد الأسطر بحد 2000 حرف، وتصحيح فئة إشعارات الرسائل + التنقل المباشر إلى المحادثة عند النقر على الإشعار.
8. **إصلاح التفاصيل المؤكدة:** تمرير `avatarMediaId` من `SocialPrivacyPanel`، منع `restricted` في `dm:typing`، سقف `99+`/`9+` لعدّاد الرسائل، قلب `SendIcon` في RTL، توحيد مفاتيح `i18n`، وسياسة واضحة لبيانات `direct_messages` عند `anonymizeAccount`.

### الأولوية P2 — التوسع التنافسي (مرحلة لاحقة بعد استقرار P0/P1)
9. دعم المرفقات (`media_asset_id` عبر `MediaService` الموجود)، الرد على رسالة (`reply_to_message_id`)، الحذف لدي / للجميع خلال 15 دقيقة (`BR-MSG-03`)، كتم/أرشفة المحادثات، والمحادثات الجماعية (`BR-MSG-01`).

---

### القرار الختامي

## **`READY FOR ARCHITECTURE`**

**الأسباب:**
1. **اكتمال الرؤية الهندسية بنسبة 100% على مستوى الشيفرة والمخططات:** تم فحص وتتبع جميع طبقات وحدة المراسلة من React/TanStack Query/Socket.IO حتى NestJS/ReBAC/DomainEventBus/PostgreSQL وتوثيق جميع العقود والفجوات بأدلة ملفات وأسطر دقيقة.
2. **ثبات خط الأساس البرمجي والاختباري:** جميع الاختبارات الآلية الحالية تعمل وتنجح بنسبة **100%** (**15/15 حزمة خادم — 80/80 اختبارًا**، **7/7 حزم واجهة — 54/54 اختبارًا**، **3/3 تدقيق نوعي بدون أخطاء**)، مع بنية P0–P4 فورية مستقرة (Socket.IO، `DomainEventBus`، `PgListenNotifyAdapter`، `RealtimeRecoveryCoordinator`).
3. **عدم وجود أي عائق يمنع وضع التصميم المعماري (Phase 01 Architecture):** جميع المشكلات المكتشفة (C-01 إلى C-13) مفهومة الجذور ويمكن معالجتها مباشرة ضمن وثيقة التصميم المعماري القادمة.

**شرطان حوكميّان إلزاميان قبل الانتقال لاحقًا إلى التنفيذ البرمجي (لا يعيقان التصميم المعماري):**
1. **تهيئة Git وأخذ لقطة مرجعية (Baseline Commit)** في جذر المشروع قبل تعديل أي سطر برمجي.
2. **استكمال الفحص البصري التفاعلي الحيّ عبر المتصفح** (حاسوب/هاتف × عربي/إنجليزي) فور استعادة اتصال خادم `chrome_devtools` MCP للتحقق من الملاحظات البصرية غير المؤكدة.
