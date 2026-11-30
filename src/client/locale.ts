/** i18next namespace of the plugin's texts. */
export const NS = "@mhd/plugin-approvals";

/** Arabic texts; the English text is the key (and the fallback). */
export const AR: Record<string, string> = {
  "MHD Approvals": "اعتمادات MHD",
  "Approval processes": "مسارات الاعتماد",
  "Add process": "إضافة مسار",
  "Edit process": "تعديل المسار",
  Title: "العنوان",
  Description: "الوصف",
  Collection: "الجدول",
  Mode: "طريقة الاعتماد",
  Steps: "المراحل",
  Enabled: "مفعّل",
  Actions: "إجراءات",
  Edit: "تعديل",
  Delete: "حذف",
  Cancel: "إلغاء",
  Save: "حفظ",
  Back: "السابق",
  Next: "التالي",
  "Whole record": "السجل بالكامل",
  "Line items": "بنود السجل",
  "No approval processes yet.": "لا توجد مسارات اعتماد بعد.",
  "Delete this process?": "حذف هذا المسار؟",
  "A process that has requests cannot be deleted. Disable it instead.":
    "لا يمكن حذف مسار له طلبات. يمكنك إيقافه بدلًا من ذلك.",
  "Saved.": "تم الحفظ.",
  "Deleted.": "تم الحذف.",
  Source: "المصدر",
  Initiators: "مقدّمو الطلبات",
  Notifications: "الإشعارات",
  Review: "المراجعة",
  "Records of this collection are submitted for approval.":
    "سجلات هذا الجدول هي التي تُرسَل للاعتماد.",
  "Decide on the whole record, or on each line item separately.":
    "الاعتماد على السجل بالكامل، أو على كل بند على حدة.",
  "Items field": "حقل البنود",
  "The one-to-many field that holds the line items.": "حقل (واحد إلى متعدد) الذي يحتوي على البنود.",
  "Title field": "حقل العنوان",
  "Shown as the request's title in lists.": "يظهر كعنوان للطلب في القوائم.",
  Users: "المستخدمون",
  Roles: "الأدوار",
  "Leave both empty to let anyone who can view the record submit it.":
    "اتركهما فارغين ليتمكن كل من يستطيع رؤية السجل من إرساله.",
  "Add step": "إضافة مرحلة",
  "Step title": "عنوان المرحلة",
  Agreement: "قاعدة الموافقة",
  "All reviewers must approve": "يجب موافقة جميع المراجعين",
  "One approval is enough": "تكفي موافقة واحدة",
  Reviewers: "المراجعون",
  "Specific users": "مستخدمون محددون",
  "A user field on the record": "حقل مستخدم في السجل",
  "Reviewer field": "حقل المراجع",
  Conditions: "الشروط",
  "The step applies only when every condition matches. No conditions: it always applies.":
    "تُطبَّق المرحلة فقط إذا تحققت كل الشروط. بدون شروط: تُطبَّق دائمًا.",
  "Add condition": "إضافة شرط",
  Field: "الحقل",
  Operator: "المعامل",
  Value: "القيمة",
  "Type a value and press Enter": "اكتب قيمة واضغط Enter",
  "Notification channel": "قناة الإشعارات",
  "No notifications": "بدون إشعارات",
  "Reviewers are notified when their step starts; the initiator when the request is completed or returned.":
    "يُشعَر المراجعون عند بدء مرحلتهم، ومقدّم الطلب عند اكتمال الطلب أو إعادته.",
  "Keep the record locked after approval": "إبقاء السجل مقفلًا بعد الاعتماد",
  "When off, an approved record can be edited again.":
    "عند الإيقاف، يمكن تعديل السجل المعتمد مرة أخرى.",
  "Enable the process": "تفعيل المسار",
  "Required.": "مطلوب.",
  "Add at least one step.": "أضف مرحلة واحدة على الأقل.",
  "Choose reviewers or a reviewer field.": "اختر مراجعين أو حقل مراجع.",
  "The collection and approval mode cannot change after requests exist.":
    "لا يمكن تغيير الجدول أو طريقة الاعتماد بعد وجود طلبات.",
  equals: "يساوي",
  "does not equal": "لا يساوي",
  "greater than": "أكبر من",
  "at least": "أكبر من أو يساوي",
  "less than": "أصغر من",
  "at most": "أصغر من أو يساوي",
  "is one of": "أحد القيم",
  "is not one of": "ليس أحد القيم",
  "is empty": "فارغ",
  "is not empty": "غير فارغ",
  "Loading…": "جارٍ التحميل…",
  "Something went wrong.": "حدث خطأ.",
  "Anyone who can view the record": "كل من يستطيع رؤية السجل",
  Always: "دائمًا",
  "Approval request": "طلب اعتماد",
  Both: "الاثنان معًا",
  "Enter a value.": "أدخل قيمة.",
};

/** Registers the texts with the application's i18next instance. */
export function registerLocale(i18n: {
  addResources: (lng: string, ns: string, resources: Record<string, string>) => unknown;
}) {
  i18n.addResources("ar-EG", NS, AR);
}
