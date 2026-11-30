# خطة إعادة بناء MHD Approvals من الصفر (v1.0, NocoBase 2.x, Client V2 فقط)

## Context

النسخة الحالية (alpha.8، ~13.6 ألف سطر) اتبنت مع Codex وفيها بجز كتير، خصوصًا في **الواجهة/المصمم** و**منطق الاعتماد**. أسباب التعقيد الرئيسية اللي شفناها في الكود:

- دعم V1 + V2 مع مصممين لكل واحد (Legacy `LayoutDesigner` + Native) ⇒ 4 مسارات عرض لنفس الطلب (`src/client/native-classic.tsx`، `src/ui/native-modern.tsx`، `RequestDetails.tsx`، `ApprovalViewDesigner.tsx`).
- طبقة "Synthetic snapshot resources" (`src/server/native-view.ts`، `src/ui/native-data.ts`، `common/native-view.ts`) بتحاول تخلّي بلوكات NocoBase تقرأ JSON snapshot كأنه Collection — أكبر مصدر للبجز.
- الحالة كلها في JSON واحد (`RequestState`: items/decisions/events جوه الطلب) + Mutex عام لكل العمليات ⇒ منطق صعب يتختبر ومشاكل تزامن.
- `server/index.ts` (1129 سطر) و`service.ts` (1475 سطر) فيهم كل حاجة.

**قرارات المستخدم:** V2 فقط • MVP يشمل: اعتماد بنود (Line items) + سجل كامل + قفل السجل + إشعارات وWorkflow • عرض الطلب بـ **Native designer** • **Repo جديد** (القديم مايتلمسش) • مستوى **احترافي**: حماية قوية + سهولة استخدام + توثيق بالصور والخطوات.

## الـ Repo الجديد

- المستخدم ينشئ repo فاضي على GitHub (اقتراح: `fhd200200/nocobase-plugin-mhd-approvals`) — أنا ماقدرش أنشئ repo بنفسي من هنا.
- أضيفه للجلسة بـ `add_repo` (access: push)، وأشتغل على branch تطوير وأفتح PRs لكل مرحلة.
- القديم `Nocobase-MHD-Approvals` يفضل مرجع للقراءة فقط.
- من أول يوم: `LICENSE` (يتحدد مع المستخدم)، `SECURITY.md`، `CONTRIBUTING.md`، `CHANGELOG.md` (Keep a Changelog + SemVer)، issue/PR templates، Conventional Commits.

## الفكرة المحورية (اللي بتبسّط كل حاجة)

بدل ما نعمل snapshot مزيّف للبلوكات، **البلوكات الأصلية تقرأ السجل الحقيقي مباشرة**، وده آمن لأن السجل وبنوده **مقفولين** طول المراجعة، وبعد الاعتماد/الاعتماد الجزئي بيفضلوا مقفولين (افتراضيًا، قابل للإعداد). يعني القيمة اللي المراجع شايفها = القيمة اللي اتقدمت = القيمة اللي اتعتمدت.

- الـ JSON snapshot بيتحفظ برضه للـ audit فقط (يظهر في Timeline كـ "Submitted data")، مش للعرض.
- الإضافة بتضيف **بلوكات وأكشنز وأعمدة V2 خاصة بيها** جوه صفحة/Popup NocoBase عادية مربوطة بالسجل الأصلي.

## المعمارية

### 1) البيانات (Collections داخلية، normalized)

| Collection                | الغرض                                                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mhdApprovalProcesses`    | تعريف الـ Process: collection، mode (`record`/`items`)، itemsField، titleField، initiators، steps، notificationChannel، lockAfterApproval، enabled، revision                            |
| `mhdApprovalRequests`     | طلب: processId، processRevision، **stepsSnapshot (JSON مجمد)**، sourceCollection، sourceKey، title، initiatorId، status، currentStep، version، previousRequestId، snapshot (audit JSON) |
| `mhdApprovalRequestItems` | بند لكل طلب: requestId، sourceKey، status (`pending/approved/rejected`)، finalStep                                                                                                      |
| `mhdApprovalTasks`        | مهمة لكل (request, step, reviewer): status (`pending/done/skipped`) ⇒ "My pending approvals" تبقى query بسيطة بـ index                                                                  |
| `mhdApprovalDecisions`    | قرار لكل (item أو record، step، reviewer): approve/reject + comment. **Unique index** يمنع التكرار على مستوى الـ DB                                                                     |
| `mhdApprovalEvents`       | Timeline: submitted/decided/advanced/completed/returned/withdrawn/resubmitted                                                                                                           |
| `mhdApprovalLocks`        | (collection, key) فريد ⇒ requestId. Unique index = منع الإرسال المزدوج                                                                                                                  |
| `mhdApprovalOutbox`       | إشعارات وأحداث Workflow بعد الـ commit مع retry                                                                                                                                         |

الـ unique constraints بتستبدل الـ Mutex العام. التزامن: transaction + `SELECT ... FOR UPDATE` على صف الطلب + `version` (optimistic) للقرارات.

### 2) محرك الاعتماد (pure، بدون DB)

`src/server/engine/` — دوال نقية متختبرة 100%:

- `resolveSteps(process, record)` ⇒ steps مطابقة الشروط + reviewers (ثابتين أو من حقل). صفر steps أو صفر reviewers = خطأ، مش auto-approve.
- `applyDecision(state, decision)` ⇒ new state + events. قواعد **All / Any** لكل بند، البند المرفوض يخرج، الانتقال للمرحلة التالية لما كل البنود المتبقية تتحسم، النتيجة النهائية `approved/rejected/partially_approved`.
- `canSubmit(history)` ⇒ سياسة إعادة الإرسال (In Review/Approved تمنع؛ Returned/Rejected يعيد إرسالها صاحبها بنفس الـ Process).
- Whole record = حالة خاصة بـ "بند واحد افتراضي" ⇒ نفس الكود لا ازدواج.
- اختبارات table-driven + property tests (fast-check) للحالات: All/Any، رفض كل البنود، مراحل متعددة، reviewer في مرحلتين، تكرار القرار.

### 3) السيرفر (طبقات صغيرة)

```
src/server/
  plugin.ts            // load/install، تسجيل الـ resource والـ hooks فقط
  collections/*.ts
  engine/*.ts          // pure
  repo/*.ts            // قراءة/كتابة الجداول (transactional)
  actions/*.ts         // ملف لكل action: submit, decide, return, withdraw, resubmit, list, get, processes CRUD
  locks.ts             // DB hooks على collections المصدر (update/destroy/bulk + تغيير FK للبنود)
  acl.ts               // snippets: pm.mhd-approvals.configure, listAll + فحص المشاركين
  notifications.ts     // Outbox ⇒ Notification Manager
  workflow/            // optional: trigger "Approval completed" + node "Submit for approval"
```

- كل action ≤ ~150 سطر، وبيتحقق من الصلاحيات عبر ACL الأصلي لـ NocoBase (قراءة السجل المصدر بصلاحيات المستخدم).
- القفل: الـ hooks بترفض أي تعديل لسجل/بند عليه lock نشط؛ الـ lock يتشال عند return/withdraw/reject (ويفضل عند approved لو `lockAfterApproval`).

### 4) Client V2 (FlowModel فقط)

```
src/client-v2/
  plugin.tsx
  settings/            // صفحة إعداد الـ Processes (antd Form عادي، wizard بسيط: Source → Steps → Notifications → Publish)
  models/
    ApprovalActionsBlockModel      // Approve/Reject/Return/Withdraw للسجل الكامل + comment
    ApprovalTimelineBlockModel     // تاريخ القرارات
    ApprovalStatusFieldModel       // عمود "Approval status" لجدول البنود
    ApproveSelectedActionModel / RejectSelectedActionModel  // أكشنز على Table البنود تستخدم الصفوف المختارة
    SubmitForApprovalActionModel   // أكشن على صف/Details السجل المصدر
    ApprovalListBlockModel         // جدول "My pending / My requests / All" بفلاتر محفوظة
  api.ts
```

- **صفحة مراجعة الطلب** = Popup/Page V2 أصلية مربوطة بـ `sourceCollection` + `filterByTk=sourceKey`. الأدمن يصممها بالمصمم الأصلي (Details + Table للـ association + بلوكات الإضافة). تصميم واحد لكل Process يتحفظ في الـ FlowModel tree الأصلي (مفيش documents خاصة بينا).
- عند الفتح بنمرر `approvalRequestId` في الـ context، وبلوكات/أكشنز الإضافة تقرأه.
- مفيش V1، مفيش Legacy designer، مفيش synthetic resources.

### 5) قرارات صريحة لتجنّب بجز النسخة القديمة

- مصدر حقيقة واحد لكل حاجة (مفيش layout قديم + native جنب بعض).
- الواجهة مبتعرفش منطق الاعتماد: السيرفر بيرجّع `allowedActions` لكل طلب، والزراير بتتعرض منها.
- كل action في السيرفر يتختبر integration على PostgreSQL + MySQL قبل أي UI.
- ممنوع fallback صامت: أي حالة غير مدعومة ترجع خطأ واضح.

### 6) الحماية (Security by design)

- **Server هو المرجع الوحيد:** كل action يعيد التحقق من: تسجيل الدخول، إن المستخدم reviewer في المرحلة الحالية، إن البند pending، إن الـ `version` مطابق. الواجهة مجرد عرض.
- **ACL الأصلي لـ NocoBase:** قراءة السجل المصدر والبنود بصلاحيات المستخدم وdata scope بتاعه؛ اللي مايقدرش يشوف السجل مايقدرش يشوف الطلب.
- **حماية التخزين الداخلي:** أي وصول مباشر لـ `mhdApproval*` collections عبر REST يترفض 403؛ الوصول بس من resource `mhdApprovals`.
- **Validation صارم للمدخلات:** schema (zod) لكل action؛ IDs، طول التعليقات (حد أقصى)، عدد البنود (≤1000)، عدد المراحل.
- **Least privilege:** snippets منفصلة: `configure` (إعداد)، `listAll` (رؤية الكل)؛ المراجع العادي يشوف طلباته ومهامه بس.
- **منع التلاعب:** القرارات immutable (unique index + مفيش update/delete actions)؛ الـ steps مجمدة في الطلب وقت الإرسال، تعديل الـ Process مايأثرش على طلبات شغالة.
- **القفل:** hooks على create/update/destroy/bulk + تغيير FK البند + إضافة بند جديد للطلب؛ الكتابة بدون transaction على collection مصدر مقفولة تترفض.
- **حقول حساسة:** password/token وحقول hidden ممنوع تتحفظ في الـ snapshot أو تظهر في الإشعارات.
- **Audit:** كل حدث في `mhdApprovalEvents` بالـ actor والوقت والـ IP (اختياري).
- **منع التنفيذ المزدوج:** كل action بياخد `version` الطلب، والضغط المزدوج أو الطلب القديم بيترفض بـ 409 (اتنفذ بدل `Idempotency-Key`). الإرسال المزدوج بيمنعه الـ unique index على الأقفال.
- **مراجعة أمنية** قبل كل إصدار (`/security-review`) + `npm audit` في CI + Dependabot.
- اختبارات أمنية صريحة: مستخدم مش reviewer يحاول decide، reviewer مرحلة 2 يحاول في مرحلة 1، تعديل سجل مقفول عبر API، قراءة طلب بدون صلاحية على السجل، crafted payloads.

### 7) سهولة الاستخدام (UX)

- **Wizard إعداد** بخطوات واضحة: المصدر → من يقدّم → المراحل → الإشعارات → مراجعة ونشر، مع **Preview** لمسار الاعتماد على سجل حقيقي قبل النشر.
- **"Create review page" بضغطة:** الإضافة تولّد صفحة مراجعة V2 افتراضية جاهزة (Details + Items table + Actions + Timeline) والأدمن يعدّلها بالمصمم الأصلي لو حب — مش يبدأ من صفحة فاضية.
- **"Approvals" menu جاهز:** صفحة فيها تبويبات: Pending my approval (بعدّاد)، My requests، History، All (للمخوّلين).
- رسائل خطأ مفهومة بتقول المشكلة والحل (مثلًا "السجل مقفول لأنه تحت مراجعة الطلب #123").
- حالة الاعتماد تظهر كـ Badge ملوّن على صف السجل المصدر.
- دعم i18n: إنجليزي + عربي (RTL) من البداية.

### 8) التوثيق بالصور والخطوات

- موقع توثيق (`docs/` بـ VitePress، ينشر على GitHub Pages) بالعربي والإنجليزي:
  - Quick start (5 دقايق): تثبيت → أول Process → أول اعتماد.
  - دليل الأدمن: كل خطوة في الـ Wizard بصورة مرقّمة.
  - دليل المراجع والمقدِّم.
  - سيناريوهات كاملة: LPO بالبنود، Supplier سجل كامل، مراحل بشروط مبلغ.
  - الصلاحيات والأمان، Workflow، FAQ واستكشاف الأخطاء.
- **الصور تتولّد تلقائيًا** من Playwright أثناء الـ browser tests (`docs/screenshots/*.png`) ⇒ دايمًا متحدثة مع الواجهة، مع أسهم/ترقيم على الخطوات. + GIF قصير لتدفق الاعتماد.

## مراحل التنفيذ

0. **Spike (يوم-يومين):** تثبيت NocoBase 2.2.x محليًا، التأكد من APIs الـ V2 المتاحة فعلًا: إضافة BlockModel/ActionModel لـ Table، `getSelectedRows`، تمرير context للـ popup، تسجيل models في `/admin`. أي API مش موجودة نعدّل التصميم قبل ما نكتب كود.
1. **Skeleton في الـ repo الجديد:** package.json بإصدار `1.0.0-alpha.1`، TypeScript strict، ESLint + Prettier، esbuild build، vitest، GitHub Actions (lint, typecheck, unit, integration PG/MySQL, browser, `npm audit`)، الملفات الاحترافية (LICENSE/SECURITY/CHANGELOG...).
2. **Engine + unit tests** (pure).
3. **Collections + repo + actions + locks + ACL** + integration tests (سكربتات `scripts/integration.mjs` الحالية نعيد استخدام فكرتها مع Docker compose `dev/compose.databases.yml`).
4. **Notifications Outbox + Workflow bridge.**
5. **Client V2:** settings → Submit action → review popup blocks → list block.
6. **Browser tests (Playwright):** تدفق كامل: إعداد Process → إرسال → اعتماد جزئي متعدد المراحل → قفل → إعادة إرسال.
   6.5 **Security review + hardening** للمراحل كلها.
7. **Migration (اختياري):** لو فيه بيانات alpha حقيقية على السيرفر، سكربت ينقل الـ processes والطلبات المنتهية للجداول الجديدة. (محتاجين نعرف إذا ده مطلوب.)
8. **التوثيق الكامل بالصور** (VitePress عربي/إنجليزي، صور من Playwright) وإصدار `.tgz` على GitHub Releases مع SHA256.

## ملفات قديمة ممكن نستفيد من أفكارها (مش نسخ)

- `src/common/engine.ts` — قواعد All/Any والنتائج (نعيد كتابتها نقية مع اختبارات).
- `src/server/guards.ts` — أنواع الـ hooks اللي محتاجة قفل.
- `src/server/permissions.ts` — فحص صلاحية السجل بالـ ACL.
- `scripts/build.mjs`, `scripts/package.mjs`, `dev/compose.databases.yml` — البناء والتغليف وبيئة قواعد البيانات.

## التحقق

- `npm test` (engine unit + property tests).
- `npm run test:integration` على PostgreSQL وMySQL: submit/decide/return/withdraw/resubmit، قرارات متزامنة (نفس الـ reviewer مرتين، reviewer-ين في نفس اللحظة)، كتابة على سجل مقفول، صلاحيات.
- Playwright على NocoBase 2.2.x V2: التصميم بالسحب والحفظ وإعادة التحميل، Approve Selected/Reject Selected، ظهور Partially Approved.
- تثبيت الـ `.tgz` من Plugin Manager على نسخة نظيفة.
