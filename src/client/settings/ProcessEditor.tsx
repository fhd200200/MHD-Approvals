import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  Radio,
  Select,
  Space,
  Steps,
  Switch,
  Typography,
} from "antd";
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ApiError,
  ApprovalsApi,
  Metadata,
  MetadataField,
  ProcessRow,
  RecordStatus,
} from "../api";
import { RECORD_STATUS_TEXT } from "../submit/options";
import { NS } from "../locale";
import { formatNumber, numberFormatError } from "../../shared/numbering";
import {
  LIST_VALUE,
  NO_VALUE,
  operatorsFor,
  defaultChannel,
  emptyForm,
  emptyStep,
  cancelGuardChoices,
  fieldChoices,
  isComparable,
  itemStatusChoices,
  missingStatusChoices,
  resultChoices,
  statusFieldDefinition,
  writableChoices,
  ITEM_STATUS_FIELD_NAME,
  ITEM_STATUS_VALUES,
  STATUS_FIELD_NAME,
  STATUS_VALUES,
  toFormValues,
  toProcessInput,
  usesMatrixInitiators,
  type FormResult,
  type FormStep,
  type FormValues,
  type Operator,
} from "./form";

const AGREEMENT_LABELS: Record<FormStep["agreement"], string> = {
  all: "All reviewers must approve",
  any: "One approval is enough",
  sequence: "In order, one after another",
};

const OPERATOR_LABELS: Record<Operator, string> = {
  eq: "equals",
  ne: "does not equal",
  gt: "greater than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  in: "is one of",
  notIn: "is not one of",
  empty: "is empty",
  notEmpty: "is not empty",
};

/** Form fields checked before leaving each section. */
const SECTION_FIELDS: Array<Array<string | (string | number)[]>> = [
  ["title", "collectionName", "mode", "itemsField", "titleField"],
  ["matrix", "steps"],
  [],
  [],
];

/** The section holding a form field (by its top-level name), for showing its error. */
function sectionOf(name: Array<string | number> | undefined): number {
  const top = name?.[0];
  const index = SECTION_FIELDS.findIndex((fields) =>
    fields.some((f) => (Array.isArray(f) ? f[0] : f) === top),
  );
  return index < 0 ? 0 : index;
}

interface Props {
  api: ApprovalsApi;
  metadata: Metadata;
  /** The process being edited, or null for a new one. */
  process: ProcessRow | null;
  onClose: () => void;
  onSaved: () => void;
  /** Loads the collections and fields again (after the editor adds a field). */
  onMetadataChanged?: () => Promise<void>;
}

export function ProcessEditor({
  api,
  metadata,
  process,
  onClose,
  onSaved,
  onMetadataChanged,
}: Props) {
  const { t } = useTranslation(NS);
  const [form] = Form.useForm<FormValues>();
  const [section, setSection] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const initialValues = useMemo(
    () =>
      process ? toFormValues(process) : emptyForm(defaultChannel(metadata.notificationChannels)),
    [process, metadata.notificationChannels],
  );
  const channel = Form.useWatch("notificationChannel", form) as string | undefined;
  const numberFormat = (Form.useWatch("numberFormat", form) as string | undefined)?.trim();
  const numberPreview =
    numberFormat && !numberFormatError(numberFormat)
      ? formatNumber(numberFormat, 1, new Date())
      : null;

  const collectionName = Form.useWatch("collectionName", form) ?? initialValues.collectionName;
  const mode = Form.useWatch("mode", form) ?? initialValues.mode;
  const collection = metadata.collections.find((c) => c.name === collectionName);
  const fields = collection?.fields ?? [];
  const choices = fieldChoices(fields);
  const itemsField = Form.useWatch("itemsField", form) ?? initialValues.itemsField;
  const itemsLink = fields.find((f) => f.name === itemsField && f.type === "hasMany");
  const itemsCollection = metadata.collections.find((c) => c.name === itemsLink?.target);
  const fieldOptions = (list: typeof fields) =>
    list.map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }));
  const userOptions = metadata.users.map((u) => ({ value: u.id, label: u.name }));
  const useMatrix = !!Form.useWatch("useMatrix", form);
  const amendment = !!Form.useWatch("amendment", form);
  const statusField = Form.useWatch("statusField", form) as string | undefined;
  const linesField = Form.useWatch("linesField", form) as string | undefined;
  const linesCollection =
    mode === "items"
      ? itemsCollection
      : metadata.collections.find(
          (c) =>
            c.name === fields.find((f) => f.name === linesField && f.type === "hasMany")?.target,
        );
  const lockAfterApproval = !!Form.useWatch("lockAfterApproval", form);
  const owned = [statusField, Form.useWatch("revisionField", form) as string | undefined];
  const matrixCollection = Form.useWatch(["matrix", "collectionName"], form) as string | undefined;
  const matrixFields = metadata.collections.find((c) => c.name === matrixCollection)?.fields ?? [];
  const required = [{ required: true, message: t("Required.") }];

  const sections = [t("Source"), t("Initiators and steps"), t("Notifications"), t("Review")];

  const next = async () => {
    try {
      await form.validateFields(SECTION_FIELDS[section], { recursive: true });
      setSection((s) => Math.min(s + 1, sections.length - 1));
    } catch {
      // antd shows the messages next to the fields.
    }
  };

  const save = async () => {
    setError(null);
    let values: FormValues;
    try {
      // Every section stays mounted (only hidden), so this checks all of them.
      await form.validateFields();
      values = form.getFieldsValue(true) as FormValues;
    } catch (e) {
      // Show the section of the first field in error, where antd shows its message.
      const fields = (e as { errorFields?: Array<{ name: Array<string | number> }> }).errorFields;
      setSection(sectionOf(fields?.[0]?.name));
      return;
    }
    setSaving(true);
    try {
      await api.saveProcess(
        process?.id,
        toProcessInput(values, fields, linesCollection?.fields ?? []),
      );
      onSaved();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setSaving(false);
    }
  };

  const summary = () => {
    const v = form.getFieldsValue(true) as FormValues;
    const userName = (id: string) => metadata.users.find((u) => u.id === id)?.name ?? `#${id}`;
    const initiatorValueLabel = (values: FormValues) =>
      matrixFields
        .find((f) => f.name === values.matrix.participationField)
        ?.enum?.find((o) => String(o.value) === values.matrix.initiatorValue)?.label ??
      values.matrix.initiatorValue;
    return (
      <Descriptions column={1} size="small" bordered>
        <Descriptions.Item label={t("Title")}>{v.title}</Descriptions.Item>
        <Descriptions.Item label={t("Collection")}>
          {collection?.title ?? v.collectionName}
        </Descriptions.Item>
        <Descriptions.Item label={t("Mode")}>
          {v.mode === "items" ? `${t("Line items")} (${v.itemsField ?? ""})` : t("Whole record")}
        </Descriptions.Item>
        <Descriptions.Item label={t("Initiators")}>
          {usesMatrixInitiators(v)
            ? `${t("Approval matrix")}: ${v.matrix.participationField} = ${initiatorValueLabel(v)}`
            : v.initiatorUserIds.length === 0 && v.initiatorRoles.length === 0
              ? t("Anyone who can view the record")
              : [...v.initiatorUserIds.map(userName), ...v.initiatorRoles].join("، ")}
        </Descriptions.Item>
        {v.steps.map((s, i) => (
          <Descriptions.Item key={s.id} label={`${i + 1}. ${s.title}`}>
            {t(AGREEMENT_LABELS[s.agreement])}
            {" — "}
            {[
              ...(s.reviewerSource === "users" || s.reviewerSource === "both"
                ? s.reviewerIds.map(userName)
                : []),
              ...((s.reviewerSource === "field" || s.reviewerSource === "both") && s.reviewerField
                ? [s.reviewerField]
                : []),
              ...(s.reviewerSource === "matrix" ? [t("Approval matrix")] : []),
            ].join("، ")}
            {s.whenEmpty === "skip" ? ` — ${t("Skip this step")}` : ""}
            {s.conditions.length > 0 ? ` — ${s.conditions.length} ${t("Conditions")}` : ""}
          </Descriptions.Item>
        ))}
        <Descriptions.Item label={t("Notification channel")}>
          {v.notificationChannel ?? t("No notifications")}
        </Descriptions.Item>
        <Descriptions.Item label={t("Request number format")}>
          {v.numberFormat?.trim() || "#1, #2…"}
        </Descriptions.Item>
        <Descriptions.Item label={t("Approval status field")}>
          {v.statusField
            ? (fields.find((f) => f.name === v.statusField)?.title ?? v.statusField)
            : t("None")}
        </Descriptions.Item>
        {v.mode === "items" && (
          <Descriptions.Item label={t("Item status field")}>
            {v.itemStatusField
              ? (itemsCollection?.fields.find((f) => f.name === v.itemStatusField)?.title ??
                v.itemStatusField)
              : t("None")}
          </Descriptions.Item>
        )}
        {v.mode === "record" && (
          <Descriptions.Item label={t("Lines locked with the record")}>
            {v.linesField
              ? (fields.find((f) => f.name === v.linesField)?.title ?? v.linesField)
              : t("None")}
          </Descriptions.Item>
        )}
        <Descriptions.Item label={t("Fields that stay editable while locked")}>
          {[...v.writableRecord, ...v.writableLines].filter((w) => w.field).length || t("None")}
        </Descriptions.Item>
        <Descriptions.Item label={t("Fields set by the result")}>
          {v.resultFields.filter((r) => r.field).length || t("None")}
        </Descriptions.Item>
        {v.mode === "record" && (
          <Descriptions.Item label={t("Allow amending approved records")}>
            {v.amendment
              ? [
                  t("Yes"),
                  ...(v.fixedFields.length
                    ? [`${t("Fields that cannot change in an amendment")}: ${v.fixedFields.length}`]
                    : []),
                  ...(v.revisionField
                    ? [
                        `${t("Revision number field")}: ${
                          fields.find((f) => f.name === v.revisionField)?.title ?? v.revisionField
                        }`,
                      ]
                    : []),
                ].join(" — ")
              : t("No")}
          </Descriptions.Item>
        )}
        <Descriptions.Item label={t("Block cancelling while records exist in")}>
          {v.cancelGuard
            ? (cancelGuardChoices(metadata.collections, v.collectionName).find(
                (c) => c.value === v.cancelGuard,
              )?.label ?? v.cancelGuard)
            : t("None")}
        </Descriptions.Item>
      </Descriptions>
    );
  };

  return (
    <Drawer
      open
      width={760}
      title={process ? t("Edit process") : t("Add process")}
      onClose={onClose}
      destroyOnClose
      footer={
        <Space style={{ float: "right" }}>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          {section > 0 && <Button onClick={() => setSection((s) => s - 1)}>{t("Back")}</Button>}
          {section < sections.length - 1 ? (
            <Button type="primary" onClick={next}>
              {t("Next")}
            </Button>
          ) : (
            <Button type="primary" loading={saving} onClick={save} data-testid="mhd-save-process">
              {t("Save")}
            </Button>
          )}
        </Space>
      }
    >
      <Steps
        size="small"
        current={section}
        onChange={(s) => setSection(s)}
        items={sections.map((title) => ({ title }))}
        style={{ marginBottom: 24 }}
      />
      {error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={error.message}
          data-testid="mhd-process-error"
        />
      )}
      <Form form={form} layout="vertical" initialValues={initialValues} preserve>
        <div hidden={section !== 0}>
          <Form.Item name="title" label={t("Title")} rules={required}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="description" label={t("Description")}>
            <Input.TextArea maxLength={2000} autoSize={{ minRows: 2 }} />
          </Form.Item>
          <Form.Item
            name="collectionName"
            label={t("Collection")}
            extra={t("Records of this collection are submitted for approval.")}
            rules={required}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={metadata.collections.map((c) => ({
                value: c.name,
                label: `${c.title} (${c.name})`,
              }))}
              onChange={() =>
                form.setFieldsValue({
                  itemsField: undefined,
                  titleField: undefined,
                  statusField: undefined,
                  itemStatusField: undefined,
                  cancelGuard: undefined,
                  linesField: undefined,
                  revisionField: undefined,
                  writableRecord: [],
                  writableLines: [],
                  resultFields: [],
                  fixedFields: [],
                })
              }
            />
          </Form.Item>
          <Form.Item
            name="mode"
            label={t("Mode")}
            extra={t("Decide on the whole record, or on each line item separately.")}
          >
            <Radio.Group
              onChange={() =>
                form.setFieldsValue({
                  itemStatusField: undefined,
                  amendment: false,
                  linesField: undefined,
                  revisionField: undefined,
                  writableLines: [],
                  fixedFields: [],
                })
              }
              options={[
                { value: "record", label: t("Whole record") },
                { value: "items", label: t("Line items") },
              ]}
            />
          </Form.Item>
          {mode === "items" && (
            <Form.Item
              name="itemsField"
              label={t("Items field")}
              extra={t("The one-to-many field that holds the line items.")}
              rules={required}
            >
              <Select
                options={fieldOptions(choices.itemsFields)}
                onChange={() => form.setFieldsValue({ itemStatusField: undefined })}
              />
            </Form.Item>
          )}
          <Form.Item
            name="titleField"
            label={t("Title field")}
            extra={t("Shown as the request's title in lists.")}
            rules={required}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={fieldOptions(choices.titleFields)}
            />
          </Form.Item>
        </div>

        <div hidden={section !== 1}>
          <MatrixCard
            collections={metadata.collections.map((c) => ({
              value: c.name,
              label: `${c.title} (${c.name})`,
            }))}
            matrixFields={matrixFields}
            recordFields={fields}
          />
          <InitiatorsCard
            matrixFields={matrixFields}
            userOptions={userOptions}
            roleOptions={metadata.roles.map((r) => ({ value: r.name, label: r.title || r.name }))}
          />
          <Form.List
            name="steps"
            rules={[
              {
                validator: async (_, steps: FormStep[]) => {
                  if (!steps?.length) throw new Error(t("Add at least one step."));
                  if (steps.filter((s) => s.reviewerSource === "matrix").length > 1) {
                    throw new Error(
                      t("Only one step can take its reviewers from the approval matrix."),
                    );
                  }
                },
              },
            ]}
          >
            {(stepFields, { add, remove }, { errors }) => (
              <>
                {stepFields.map((stepField, index) => (
                  <StepCard
                    key={stepField.key}
                    index={index}
                    name={stepField.name}
                    canRemove={stepFields.length > 1}
                    onRemove={() => remove(stepField.name)}
                    userOptions={userOptions}
                    useMatrix={useMatrix}
                    reviewerFields={fieldOptions(choices.reviewerFields)}
                    conditionFields={choices.conditionFields.map((f) => ({
                      value: f.name,
                      label: `${f.title} (${f.name})`,
                      type: f.type,
                    }))}
                  />
                ))}
                <Form.ErrorList errors={errors} />
                <Button
                  type="dashed"
                  block
                  onClick={() => {
                    const ids = ((form.getFieldValue("steps") as FormStep[]) ?? []).map(
                      (s) => s.id,
                    );
                    add(emptyStep(ids));
                  }}
                >
                  {t("Add step")}
                </Button>
              </>
            )}
          </Form.List>
        </div>

        <div hidden={section !== 2}>
          <Form.Item
            name="notificationChannel"
            label={t("Notification channel")}
            extra={t(
              "Reviewers are notified when their step starts; the initiator when the request is completed or returned.",
            )}
          >
            <Select
              allowClear
              data-testid="mhd-notification-channel"
              placeholder={t("No notifications")}
              options={metadata.notificationChannels.map((c) => ({
                value: c.name,
                label: c.title,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="numberFormat"
            label={t("Request number format")}
            rules={[
              {
                validator: async (_rule, value?: string) => {
                  const error = value?.trim() ? numberFormatError(value.trim()) : null;
                  if (error) throw new Error(t(error));
                },
              },
            ]}
            extra={
              <>
                {t(
                  "Leave empty to number requests #1, #2… Tokens: {seq} or {seq:5} (the sequence, with 5 digits), {YYYY}, {YY}, {MM}. With a year or month in the format, the sequence restarts each year or month.",
                )}
                {numberPreview && (
                  <div data-testid="mhd-number-preview">
                    {t("First number:")} <strong>{numberPreview}</strong>
                  </div>
                )}
              </>
            }
          >
            <Input
              allowClear
              placeholder="LPO-{YYYY}-{seq:5}"
              data-testid="mhd-number-format"
              style={{ maxWidth: 320 }}
            />
          </Form.Item>
          {!channel && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              data-testid="mhd-no-channel-warning"
              message={t("Without a notification channel, no one is notified.")}
              description={
                metadata.notificationChannels.length === 0
                  ? t(
                      'Create a channel in Settings > Notification manager (type "In-app message"), then choose it here.',
                    )
                  : t("Choose a channel to tell reviewers when a request waits for them.")
              }
            />
          )}
          <Form.Item
            name="lockAfterApproval"
            label={t("Keep the record locked after approval")}
            extra={t("When off, an approved record can be edited again.")}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <LockSettings
            api={api}
            process={process}
            mode={mode}
            fields={fields}
            linesOptions={fieldOptions(choices.itemsFields)}
            linesFields={linesCollection?.fields ?? []}
            owned={owned}
            lockAfterApproval={lockAfterApproval}
          />
          <ResultFieldsSetting fields={resultChoices(fields, owned)} />
          <Form.Item
            name="customPage"
            label={t("Design the request page")}
            extra={t(
              "When on, the request page shows the page you design with the UI editor (open a request of this process and turn on the UI editor). When off, the built-in page is shown.",
            )}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <StatusFieldSetting
            kind={RECORD_STATUS}
            unused={amendment ? [] : ["in_amendment"]}
            api={api}
            process={process}
            collectionName={collectionName}
            fields={fields}
            options={fieldOptions(choices.statusFields)}
            onMetadataChanged={onMetadataChanged}
          />
          {mode === "items" && itemsCollection && (
            <StatusFieldSetting
              kind={ITEM_STATUS}
              api={api}
              process={process}
              collectionName={itemsCollection.name}
              fields={itemsCollection.fields}
              options={fieldOptions(itemStatusChoices(itemsCollection.fields))}
              onMetadataChanged={onMetadataChanged}
            />
          )}
          <FillStatusButton api={api} process={process} />
          <Form.Item
            name="cancelGuard"
            label={t("Block cancelling while records exist in")}
            extra={t(
              "Optional. Cancelling an approved request is refused while records of this collection point to the record, e.g. goods receipts of a purchase order. Lists the many-to-one fields of other collections that point to this collection.",
            )}
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t("None")}
              options={cancelGuardChoices(metadata.collections, collectionName)}
              data-testid="mhd-cancel-guard"
            />
          </Form.Item>
          {mode === "record" && (
            <>
              <Form.Item
                name="amendment"
                label={t("Allow amending approved records")}
                extra={t(
                  "Users who may submit with this process and whose role has the pm.mhd-approvals.amend permission can open an approved record for changes, with a reason, and send it for approval again. If the change is rejected, withdrawn or discarded, the record goes back to the approved version.",
                )}
                valuePropName="checked"
              >
                <Switch data-testid="mhd-amendment" />
              </Form.Item>
              {amendment && (
                <>
                  <Form.Item
                    name="fixedFields"
                    label={t("Fields that cannot change in an amendment")}
                    extra={t(
                      "Optional. For example the supplier, the project or the currency: an amendment changes quantities and prices, not who the order is for.",
                    )}
                  >
                    <Select
                      mode="multiple"
                      allowClear
                      optionFilterProp="label"
                      placeholder={t("None")}
                      options={fieldOptions(writableChoices(fields, owned))}
                      data-testid="mhd-fixed-fields"
                    />
                  </Form.Item>
                  {linesField && (
                    <Form.Item
                      name="keepApprovedLines"
                      label={t("Approved lines cannot be deleted in an amendment")}
                      extra={t(
                        "Lines of the approved version can be changed but not deleted; lines added in the amendment can. Turn off to allow deleting them.",
                      )}
                      valuePropName="checked"
                    >
                      <Switch data-testid="mhd-keep-approved-lines" />
                    </Form.Item>
                  )}
                  <Form.Item
                    name="revisionField"
                    label={t("Revision number field")}
                    extra={t(
                      "Optional. An integer field of the record that is set to the revision number (1, 2, …) when an amendment is approved. Only the approval process can change it.",
                    )}
                  >
                    <Select
                      allowClear
                      showSearch
                      optionFilterProp="label"
                      placeholder={t("None")}
                      options={fieldOptions(
                        choices.revisionFields.filter((f) => f.name !== statusField),
                      )}
                      data-testid="mhd-revision-field"
                    />
                  </Form.Item>
                </>
              )}
            </>
          )}
          <Form.Item name="enabled" label={t("Enable the process")} valuePropName="checked">
            <Switch />
          </Form.Item>
        </div>

        <div hidden={section !== 3}>{section === 3 && summary()}</div>
      </Form>
    </Drawer>
  );
}

/** What differs between the record's status field and the items' status field. */
interface StatusFieldKind {
  /** The form field holding the setting. */
  name: "statusField" | "itemStatusField";
  /** The name and title of the field the editor creates. */
  fieldName: string;
  fieldTitle: string;
  values: readonly RecordStatus[];
  label: string;
  extra: string;
  createLabel: string;
  /** Test ids: "mhd-status-field" or "mhd-item-status-field", and so on. */
  testId: "" | "item-";
}

const RECORD_STATUS: StatusFieldKind = {
  name: "statusField",
  fieldName: STATUS_FIELD_NAME,
  fieldTitle: "Approval status",
  values: STATUS_VALUES,
  label: "Approval status field",
  extra:
    "Optional. A text or select field of the record that always holds its latest request's status (in_review, approved, partially_approved, rejected, returned, withdrawn, cancelled, and in_amendment while an approved record is amended), so that you can filter, sort and report on it. Only the approval process can change it.",
  createLabel: "Add an approval status field",
  testId: "",
};

const ITEM_STATUS: StatusFieldKind = {
  name: "itemStatusField",
  fieldName: ITEM_STATUS_FIELD_NAME,
  fieldTitle: "Item status",
  values: ITEM_STATUS_VALUES,
  label: "Item status field",
  extra:
    "Optional. A text or select field of the line items that holds each item's status (in_review, approved, rejected, returned, withdrawn, cancelled), so that you can filter and report on the items, e.g. the approved items still to be received. Only the approval process can change it.",
  createLabel: "Add an item status field",
  testId: "item-",
};

/**
 * A status field the plugin keeps up to date: the record's (the latest request's status) or,
 * in line items mode, the items' (each item's status). The editor can add a ready select
 * field, and add the choices a select field is missing.
 */
function StatusFieldSetting({
  kind,
  api,
  process,
  collectionName,
  fields,
  options,
  onMetadataChanged,
  unused = [],
}: {
  kind: StatusFieldKind;
  /** Values the process never writes: no choice is asked for them. */
  unused?: readonly RecordStatus[];
  api: ApprovalsApi;
  process: ProcessRow | null;
  /** The collection holding the field: the record's, or the items'. */
  collectionName: string | undefined;
  fields: MetadataField[];
  options: Array<{ value: string; label: string }>;
  onMetadataChanged?: () => Promise<void>;
}) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const form = Form.useFormInstance<FormValues>();
  const value = Form.useWatch(kind.name, form) as string | undefined;
  const [busy, setBusy] = useState<"create" | "choices" | null>(null);
  const field = fields.find((f) => f.name === value);
  const missing = missingStatusChoices(field, kind.values, unused);
  const existing = fields.find((f) => f.name === kind.fieldName);
  const previous = process?.[kind.name];
  const id = (what: string) => `mhd-${what.replace("{}", kind.testId)}`;

  const create = async () => {
    if (!collectionName) return;
    setBusy("create");
    try {
      await api.createField(
        collectionName,
        statusFieldDefinition(
          t(kind.fieldTitle),
          (s) => t(RECORD_STATUS_TEXT[s]),
          kind.fieldName,
          kind.values,
        ),
      );
      await onMetadataChanged?.();
      form.setFieldsValue({ [kind.name]: kind.fieldName });
      message.success(t("The field was added."));
    } catch (e) {
      message.error((e as ApiError).message ?? t("Something went wrong."));
    } finally {
      setBusy(null);
    }
  };

  const addChoices = async () => {
    if (!collectionName || !value) return;
    setBusy("choices");
    try {
      await api.addFieldChoices(
        collectionName,
        value,
        missing.map((s) => ({ value: s, label: t(RECORD_STATUS_TEXT[s]) })),
      );
      await onMetadataChanged?.();
      message.success(t("The choices were added."));
    } catch (e) {
      message.error((e as ApiError).message ?? t("Something went wrong."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Form.Item name={kind.name} label={t(kind.label)} extra={t(kind.extra)}>
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder={t("None")}
          options={options}
          data-testid={id("{}status-field")}
        />
      </Form.Item>
      {!existing && collectionName && (
        <Space wrap style={{ marginTop: -12, marginBottom: 16 }}>
          <Button
            size="small"
            loading={busy === "create"}
            onClick={create}
            data-testid={id("create-{}status-field")}
          >
            {t(kind.createLabel)}
          </Button>
        </Space>
      )}
      {missing.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          data-testid={id("{}status-choices-warning")}
          message={t("This select field has no choice for: {{values}}", {
            values: missing.join(", "),
          })}
          description={t(
            "The status is still saved, but it is shown as the raw value. Add the missing choices with the button, or in the collection manager.",
          )}
          action={
            <Button
              size="small"
              loading={busy === "choices"}
              onClick={addChoices}
              data-testid={id("add-{}status-choices")}
            >
              {t("Add the missing choices")}
            </Button>
          }
        />
      )}
      {previous && previous !== value && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t("The values already written to the previous field stay as they are.")}
        />
      )}
    </>
  );
}

/**
 * Fills the status fields (the record's and the items') for records that already have
 * requests. Offered once the process is saved with the fields as they are in the form.
 */
function FillStatusButton({ api, process }: { api: ApprovalsApi; process: ProcessRow | null }) {
  const { t } = useTranslation(NS);
  const { message, modal } = App.useApp();
  const form = Form.useFormInstance<FormValues>();
  const statusField = Form.useWatch("statusField", form) as string | undefined;
  const itemStatusField = Form.useWatch("itemStatusField", form) as string | undefined;
  const mode = Form.useWatch("mode", form) as FormValues["mode"] | undefined;
  const [busy, setBusy] = useState(false);
  const items = mode === "items" ? itemStatusField : undefined;
  if (!process || (!statusField && !items)) return null;
  const saved =
    (process.statusField ?? undefined) === statusField &&
    (process.itemStatusField ?? undefined) === items;

  const fill = () => {
    modal.confirm({
      title: t("Fill the fields for existing records?"),
      content: t(
        "Records that already have requests get the status of their latest request, and their items the status of each item in that request. Records and items without requests are not changed, and no workflow runs.",
      ),
      onOk: async () => {
        setBusy(true);
        try {
          const result = await api.backfillStatus(process.id);
          message.success(
            items
              ? t("{{count}} records and {{items}} items updated.", {
                  count: result.updated,
                  items: result.items,
                })
              : t("{{count}} records updated.", { count: result.updated }),
          );
        } catch (e) {
          message.error((e as ApiError).message ?? t("Something went wrong."));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <Space wrap style={{ marginBottom: 16 }}>
      <Button
        size="small"
        disabled={!saved}
        loading={busy}
        onClick={fill}
        title={saved ? undefined : t("Save the process first.")}
        data-testid="mhd-fill-status-field"
      >
        {t("Fill for existing records")}
      </Button>
    </Space>
  );
}

/**
 * Who may submit: from the approval matrix (rows whose participation field holds the
 * initiator value) when the process uses one, otherwise fixed users and roles.
 */
function InitiatorsCard({
  matrixFields,
  userOptions,
  roleOptions,
}: {
  matrixFields: MetadataField[];
  userOptions: Array<{ value: string; label: string }>;
  roleOptions: Array<{ value: string; label: string }>;
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const useMatrix = !!Form.useWatch("useMatrix", form);
  const participation = Form.useWatch(["matrix", "participationField"], form) as string | undefined;
  const field = matrixFields.find((f) => f.name === participation);
  const fromMatrix = useMatrix && !!participation;
  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={t("Who can submit")}
      data-testid="mhd-initiators-card"
    >
      {useMatrix && (
        <Space wrap align="start">
          <Form.Item
            name={["matrix", "participationField"]}
            label={t("Participation field")}
            extra={t("Leave empty to choose users and roles instead.")}
          >
            <Select
              allowClear
              style={{ width: 220 }}
              options={matrixFields
                .filter(isComparable)
                .map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }))}
              onChange={() => form.setFieldValue(["matrix", "initiatorValue"], undefined)}
            />
          </Form.Item>
          <Form.Item
            name={["matrix", "initiatorValue"]}
            label={t("Value for initiators")}
            rules={
              participation ? [{ required: true, whitespace: true, message: t("Required.") }] : []
            }
          >
            {field?.enum?.length ? (
              <Select
                style={{ width: 220 }}
                options={field.enum.map((o) => ({ value: String(o.value), label: o.label }))}
              />
            ) : (
              <Input style={{ width: 220 }} disabled={!participation} />
            )}
          </Form.Item>
        </Space>
      )}
      {fromMatrix ? (
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          {t(
            "The users of the matching rows with this value can submit the record (several rows: any of them). A record without such a row cannot be submitted. These rows never review.",
          )}
        </Typography.Paragraph>
      ) : (
        <>
          <Typography.Paragraph type="secondary">
            {t("Leave both empty to let anyone who can view the record submit it.")}
          </Typography.Paragraph>
          <Form.Item name="initiatorUserIds" label={t("Users")}>
            <Select mode="multiple" optionFilterProp="label" options={userOptions} />
          </Form.Item>
          <Form.Item name="initiatorRoles" label={t("Roles")} style={{ marginBottom: 0 }}>
            <Select mode="multiple" optionFilterProp="label" options={roleOptions} />
          </Form.Item>
        </>
      )}
    </Card>
  );
}

interface StepCardProps {
  index: number;
  name: number;
  canRemove: boolean;
  onRemove: () => void;
  userOptions: Array<{ value: string; label: string }>;
  useMatrix: boolean;
  reviewerFields: Array<{ value: string; label: string }>;
  conditionFields: Array<{ value: string; label: string; type: string }>;
}

const NUMERIC_TYPES = new Set(["integer", "bigInt", "float", "double", "decimal"]);

/**
 * Process-wide approval matrix: the collection listing who reviews what, which rows
 * belong to this process (document type, active), how a row matches the record, and
 * which fields hold the user and the order.
 */
function MatrixCard({
  collections,
  matrixFields,
  recordFields,
}: {
  collections: Array<{ value: string; label: string }>;
  matrixFields: MetadataField[];
  recordFields: MetadataField[];
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const enabled = !!Form.useWatch("useMatrix", form);
  const typeFieldName = Form.useWatch(["matrix", "typeField"], form) as string | undefined;
  const required = [{ required: true, message: t("Required.") }];
  const label = (f: MetadataField) => ({ value: f.name, label: `${f.title} (${f.name})` });
  const comparable = (list: MetadataField[]) => list.filter(isComparable).map(label);
  const typeField = matrixFields.find((f) => f.name === typeFieldName);
  return (
    <Card size="small" style={{ marginBottom: 16 }} data-testid="mhd-matrix-card">
      <Form.Item
        name="useMatrix"
        label={t("Approval matrix")}
        valuePropName="checked"
        extra={t(
          "A table that lists who reviews what (for example per project). A step can then take its reviewers from it.",
        )}
        style={{ marginBottom: enabled ? 16 : 0 }}
      >
        <Switch data-testid="mhd-matrix-switch" />
      </Form.Item>
      {enabled && (
        <>
          <Form.Item name={["matrix", "collectionName"]} label={t("Table")} rules={required}>
            <Select showSearch optionFilterProp="label" options={collections} />
          </Form.Item>
          <Space wrap align="start">
            <Form.Item name={["matrix", "typeField"]} label={t("Document type field")}>
              <Select allowClear style={{ width: 220 }} options={comparable(matrixFields)} />
            </Form.Item>
            <Form.Item
              name={["matrix", "typeValue"]}
              label={t("Document type of this process")}
              rules={typeFieldName ? required : []}
            >
              {typeField?.enum?.length ? (
                <Select
                  style={{ width: 220 }}
                  options={typeField.enum.map((o) => ({ value: String(o.value), label: o.label }))}
                />
              ) : (
                <Input style={{ width: 220 }} disabled={!typeFieldName} />
              )}
            </Form.Item>
          </Space>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {t("Rows must match the record on these fields (for example Project = Project).")}
          </Typography.Paragraph>
          <Form.List name={["matrix", "matches"]}>
            {(items, { add, remove }) => (
              <div style={{ margin: "8px 0 16px" }}>
                {items.map((item) => (
                  <Space key={item.key} align="start" wrap style={{ display: "flex" }}>
                    <Form.Item name={[item.name, "matrixField"]} rules={required}>
                      <Select
                        placeholder={t("Table field")}
                        style={{ width: 220 }}
                        options={comparable(matrixFields)}
                      />
                    </Form.Item>
                    <span style={{ lineHeight: "32px" }}>=</span>
                    <Form.Item name={[item.name, "recordField"]} rules={required}>
                      <Select
                        placeholder={t("Record field")}
                        style={{ width: 220 }}
                        options={comparable(recordFields)}
                      />
                    </Form.Item>
                    <Button type="link" danger onClick={() => remove(item.name)}>
                      {t("Delete")}
                    </Button>
                  </Space>
                ))}
                <div>
                  <Button size="small" onClick={() => add({})}>
                    {t("Add match")}
                  </Button>
                </div>
              </div>
            )}
          </Form.List>
          <Space wrap align="start">
            <Form.Item name={["matrix", "userField"]} label={t("User field")} rules={required}>
              <Select
                style={{ width: 220 }}
                options={matrixFields.filter((f) => f.target === "users").map(label)}
              />
            </Form.Item>
            <Form.Item name={["matrix", "activeField"]} label={t("Active field")}>
              <Select
                allowClear
                style={{ width: 220 }}
                options={matrixFields.filter((f) => f.type === "boolean").map(label)}
              />
            </Form.Item>
            <Form.Item name={["matrix", "orderField"]} label={t("Order field")}>
              <Select
                allowClear
                style={{ width: 220 }}
                options={matrixFields.filter((f) => NUMERIC_TYPES.has(f.type)).map(label)}
              />
            </Form.Item>
          </Space>
        </>
      )}
    </Card>
  );
}

function StepCard({
  index,
  name,
  canRemove,
  onRemove,
  userOptions,
  useMatrix,
  reviewerFields,
  conditionFields,
}: StepCardProps) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const source = Form.useWatch(["steps", name, "reviewerSource"], form);
  const agreement = Form.useWatch(["steps", name, "agreement"], form);
  const useMatrixOrder = !!Form.useWatch(["matrix", "orderField"], form);
  const required = [{ required: true, message: t("Required.") }];
  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={`${index + 1}`}
      extra={
        canRemove && (
          <Button type="link" danger onClick={onRemove}>
            {t("Delete")}
          </Button>
        )
      }
    >
      <Form.Item name={[name, "id"]} hidden>
        <Input />
      </Form.Item>
      <Form.Item name={[name, "title"]} label={t("Step title")} rules={required}>
        <Input maxLength={100} />
      </Form.Item>
      <Form.Item
        name={[name, "agreement"]}
        label={t("Agreement")}
        extra={
          agreement === "sequence"
            ? source === "matrix"
              ? useMatrixOrder
                ? t(
                    "Reviewers decide in the order of the matrix's order field; rows with the same number decide together. The next one gets the request when the one before has approved.",
                  )
                : t(
                    "Set the order field of the approval matrix: without it, all reviewers decide together.",
                  )
              : t(
                  "Reviewers decide one after another, in the order below. The next one gets the request when the one before has approved.",
                )
            : undefined
        }
      >
        <Radio.Group
          options={(["all", "any", "sequence"] as const).map((value) => ({
            value,
            label: t(AGREEMENT_LABELS[value]),
          }))}
          data-testid="mhd-step-agreement"
        />
      </Form.Item>
      <Form.Item name={[name, "reviewerSource"]} label={t("Reviewers")}>
        <Radio.Group
          options={[
            { value: "users", label: t("Specific users") },
            { value: "field", label: t("A user field on the record") },
            { value: "both", label: t("Both") },
            { value: "matrix", label: t("From the approval matrix"), disabled: !useMatrix },
          ]}
        />
      </Form.Item>
      {source === "matrix" && (
        <Typography.Paragraph type="secondary" data-testid="mhd-step-matrix-note">
          {t(
            "The users of the matrix rows that match the record review this step (initiator rows excepted).",
          )}
        </Typography.Paragraph>
      )}
      <Form.Item name={[name, "whenEmpty"]} label={t("If no reviewer is found")}>
        <Radio.Group
          options={[
            { value: "fail", label: t("Refuse the submission") },
            { value: "skip", label: t("Skip this step") },
          ]}
        />
      </Form.Item>
      {(source === "field" || source === "both") && (
        <Form.Item name={[name, "reviewerField"]} label={t("Reviewer field")} rules={required}>
          <Select options={reviewerFields} />
        </Form.Item>
      )}
      {(source === "users" || source === "both") && (
        <Form.Item
          name={[name, "reviewerIds"]}
          label={t("Users")}
          rules={[
            {
              required: true,
              type: "array",
              min: 1,
              message: t("Choose reviewers or a reviewer field."),
            },
          ]}
        >
          <Select mode="multiple" optionFilterProp="label" options={userOptions} />
        </Form.Item>
      )}
      {agreement === "sequence" && (source === "users" || source === "both") && (
        <ReviewerOrder step={name} userOptions={userOptions} />
      )}
      <Typography.Text type="secondary">
        {t("The step applies only when every condition matches. No conditions: it always applies.")}
      </Typography.Text>
      <Form.List name={[name, "conditions"]}>
        {(conditionItems, { add, remove }) => (
          <div style={{ marginTop: 8 }}>
            {conditionItems.map((c) => (
              <ConditionRow
                key={c.key}
                step={name}
                name={c.name}
                fields={conditionFields}
                onRemove={() => remove(c.name)}
              />
            ))}
            <Button size="small" onClick={() => add({ operator: "eq" })}>
              {t("Add condition")}
            </Button>
          </div>
        )}
      </Form.List>
    </Card>
  );
}

/** The fixed reviewers of a "sequence" step in turn order, with buttons to reorder them. */
function ReviewerOrder({
  step,
  userOptions,
}: {
  step: number;
  userOptions: Array<{ value: string; label: string }>;
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const ids = (Form.useWatch(["steps", step, "reviewerIds"], form) as string[] | undefined) ?? [];
  if (ids.length < 2) return null;
  const move = (from: number, to: number) => {
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    if (moved === undefined) return;
    next.splice(to, 0, moved);
    form.setFieldValue(["steps", step, "reviewerIds"], next);
  };
  return (
    <Form.Item label={t("Order of the users")}>
      <ol style={{ margin: 0, paddingInlineStart: 20 }} data-testid="mhd-step-reviewer-order">
        {ids.map((id, i) => (
          <li key={id} style={{ marginBottom: 4 }}>
            <Space>
              <span>{userOptions.find((o) => o.value === id)?.label ?? `#${id}`}</span>
              <Button
                size="small"
                disabled={i === 0}
                aria-label={t("Move up")}
                onClick={() => move(i, i - 1)}
              >
                ▲
              </Button>
              <Button
                size="small"
                disabled={i === ids.length - 1}
                aria-label={t("Move down")}
                onClick={() => move(i, i + 1)}
              >
                ▼
              </Button>
            </Space>
          </li>
        ))}
      </ol>
    </Form.Item>
  );
}

function ConditionRow({
  step,
  name,
  fields,
  onRemove,
}: {
  step: number;
  name: number;
  fields: Array<{ value: string; label: string; type: string }>;
  onRemove: () => void;
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const operator = Form.useWatch(["steps", step, "conditions", name, "operator"], form) as
    Operator | undefined;
  const fieldName = Form.useWatch(["steps", step, "conditions", name, "field"], form) as
    string | undefined;
  const operators = operatorsFor(fields.find((f) => f.value === fieldName)?.type);
  useEffect(() => {
    // A field that does not support the chosen operator switches to its first one.
    if (operator && !operators.includes(operator) && operators[0]) {
      form.setFieldValue(["steps", step, "conditions", name, "operator"], operators[0]);
    }
  }, [form, step, name, operator, operators]);
  return (
    <Space align="start" wrap style={{ display: "flex", marginBottom: 8 }}>
      <Form.Item
        name={[name, "field"]}
        rules={[{ required: true, message: t("Required.") }]}
        noStyle
      >
        <Select
          style={{ width: 200 }}
          placeholder={t("Field")}
          showSearch
          optionFilterProp="label"
          options={fields}
        />
      </Form.Item>
      <Form.Item name={[name, "operator"]} noStyle>
        <Select
          style={{ width: 170 }}
          options={operators.map((op) => ({ value: op, label: t(OPERATOR_LABELS[op]) }))}
        />
      </Form.Item>
      {operator && LIST_VALUE.includes(operator) ? (
        <Form.Item
          name={[name, "values"]}
          style={{ marginBottom: 0 }}
          rules={[{ required: true, type: "array", min: 1, message: t("Enter a value.") }]}
        >
          <Select
            mode="tags"
            open={false}
            style={{ width: 240 }}
            placeholder={t("Type a value and press Enter")}
          />
        </Form.Item>
      ) : (
        !(operator && NO_VALUE.includes(operator)) && (
          <Form.Item
            name={[name, "value"]}
            style={{ marginBottom: 0 }}
            rules={[{ required: true, whitespace: true, message: t("Enter a value.") }]}
          >
            <Input style={{ width: 200 }} placeholder={t("Value")} />
          </Form.Item>
        )
      )}
      <Button type="link" danger onClick={onRemove}>
        {t("Delete")}
      </Button>
    </Space>
  );
}

/**
 * What the lock covers: the record's lines (mode "record"), the fields that stay editable
 * on a locked record and on its lines (or items), and a button that locks the records
 * approved before.
 */
function LockSettings({
  api,
  process,
  mode,
  fields,
  linesOptions,
  linesFields,
  owned,
  lockAfterApproval,
}: {
  api: ApprovalsApi;
  process: ProcessRow | null;
  mode: FormValues["mode"];
  fields: MetadataField[];
  linesOptions: Array<{ value: string; label: string }>;
  /** The fields of the lines (mode "record") or of the items; empty without them. */
  linesFields: MetadataField[];
  /** Fields the process writes itself. */
  owned: Array<string | undefined>;
  lockAfterApproval: boolean;
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const itemStatusField = Form.useWatch("itemStatusField", form) as string | undefined;
  return (
    <Card
      size="small"
      style={{ marginBottom: 16 }}
      title={t("What the lock covers")}
      data-testid="mhd-lock-card"
    >
      {mode === "record" && (
        <Form.Item
          name="linesField"
          label={t("Lines locked with the record")}
          extra={t(
            "Optional. A one-to-many field of the record, such as the order's lines. Its lines are locked with the record (none can be changed, deleted or added), and saved and set back with it in an amendment.",
          )}
        >
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t("None")}
            options={linesOptions}
            onChange={() => form.setFieldsValue({ writableLines: [] })}
            data-testid="mhd-lines-field"
          />
        </Form.Item>
      )}
      <WritableList
        name="writableRecord"
        label={t("Fields of the record that stay editable while locked")}
        fields={writableChoices(fields, owned)}
        testId="mhd-writable-record"
      />
      {linesFields.length > 0 && (
        <WritableList
          name="writableLines"
          label={
            mode === "items"
              ? t("Fields of the items that stay editable while locked")
              : t("Fields of the lines that stay editable while locked")
          }
          fields={writableChoices(linesFields, [itemStatusField])}
          testId="mhd-writable-lines"
        />
      )}
      <Typography.Paragraph type="secondary">
        {t(
          "For example notes, or a status that may become Closed. Leave the values empty to allow any value. A save that changes nothing, and values NocoBase computes (formulas, dates of change), never count as a change.",
        )}
      </Typography.Paragraph>
      <LockApprovedButton api={api} process={process} lockAfterApproval={lockAfterApproval} />
    </Card>
  );
}

/** A list of fields that stay editable while locked, each to any value or to listed ones. */
function WritableList({
  name,
  label,
  fields,
  testId,
}: {
  name: "writableRecord" | "writableLines";
  label: string;
  fields: MetadataField[];
  testId: string;
}) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const rows = (Form.useWatch(name, form) as FormValues["writableRecord"] | undefined) ?? [];
  const required = [{ required: true, message: t("Required.") }];
  return (
    <Form.Item label={label} data-testid={testId}>
      <Form.List name={name}>
        {(items, { add, remove }) => (
          <>
            {items.map((item) => {
              const field = fields.find((f) => f.name === rows[item.name]?.field);
              return (
                <Space key={item.key} align="start" wrap style={{ display: "flex" }}>
                  <Form.Item name={[item.name, "field"]} rules={required}>
                    <Select
                      showSearch
                      optionFilterProp="label"
                      placeholder={t("Field")}
                      style={{ width: 220 }}
                      options={fields.map((f) => ({
                        value: f.name,
                        label: `${f.title} (${f.name})`,
                      }))}
                      onChange={() => form.setFieldValue([name, item.name, "values"], [])}
                    />
                  </Form.Item>
                  <Form.Item name={[item.name, "values"]}>
                    {field?.enum?.length ? (
                      <Select
                        mode="multiple"
                        allowClear
                        style={{ width: 260 }}
                        placeholder={t("Any value")}
                        options={field.enum.map((o) => ({
                          value: String(o.value),
                          label: o.label,
                        }))}
                      />
                    ) : (
                      <Select
                        mode="tags"
                        open={false}
                        disabled={!!field?.target}
                        style={{ width: 260 }}
                        placeholder={t("Any value")}
                      />
                    )}
                  </Form.Item>
                  <Button type="link" danger onClick={() => remove(item.name)}>
                    {t("Delete")}
                  </Button>
                </Space>
              );
            })}
            <Button size="small" onClick={() => add({ values: [] })}>
              {t("Add field")}
            </Button>
          </>
        )}
      </Form.List>
    </Form.Item>
  );
}

/**
 * Locks the records approved before the process kept them (or their lines) locked. Offered
 * once the process is saved with "Keep the record locked after approval".
 */
function LockApprovedButton({
  api,
  process,
  lockAfterApproval,
}: {
  api: ApprovalsApi;
  process: ProcessRow | null;
  lockAfterApproval: boolean;
}) {
  const { t } = useTranslation(NS);
  const { message, modal } = App.useApp();
  const [busy, setBusy] = useState(false);
  if (!process || !lockAfterApproval) return null;
  const saved = process.lockAfterApproval;

  const lock = () => {
    modal.confirm({
      title: t("Lock the records approved before?"),
      content: t(
        "Records whose latest request of this process is approved or cancelled, and that are not being amended, are locked as a new approval would lock them now (with their lines). Records locked by another request are left as they are.",
      ),
      onOk: async () => {
        setBusy(true);
        try {
          const result = await api.lockApproved(process.id);
          message.success(
            t("{{count}} records locked, {{skipped}} left as they are.", {
              count: result.locked,
              skipped: result.skipped,
            }),
          );
        } catch (e) {
          message.error((e as ApiError).message ?? t("Something went wrong."));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  return (
    <Button
      size="small"
      disabled={!saved}
      loading={busy}
      onClick={lock}
      title={saved ? undefined : t("Save the process first.")}
      data-testid="mhd-lock-approved"
    >
      {t("Lock records approved before")}
    </Button>
  );
}

/** Fields of the record set to a value when a request is approved or cancelled. */
function ResultFieldsSetting({ fields }: { fields: MetadataField[] }) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const rows = (Form.useWatch("resultFields", form) as FormResult[] | undefined) ?? [];
  const required = [{ required: true, message: t("Required.") }];
  return (
    <Form.Item
      label={t("Fields set by the result")}
      extra={t(
        "Optional. For example the order's status becomes Approved when its request is approved, and Cancelled when the approval is cancelled. Written with the decision; the record's workflows run.",
      )}
      data-testid="mhd-result-fields"
    >
      <Form.List name="resultFields">
        {(items, { add, remove }) => (
          <>
            {items.map((item) => {
              const field = fields.find((f) => f.name === rows[item.name]?.field);
              return (
                <Space key={item.key} align="start" wrap style={{ display: "flex" }}>
                  <Form.Item name={[item.name, "when"]}>
                    <Select
                      style={{ width: 160 }}
                      options={[
                        { value: "approved", label: t("When approved") },
                        { value: "cancelled", label: t("When cancelled") },
                      ]}
                    />
                  </Form.Item>
                  <Form.Item name={[item.name, "field"]} rules={required}>
                    <Select
                      showSearch
                      optionFilterProp="label"
                      placeholder={t("Field")}
                      style={{ width: 200 }}
                      options={fields.map((f) => ({
                        value: f.name,
                        label: `${f.title} (${f.name})`,
                      }))}
                      onChange={() =>
                        form.setFieldValue(["resultFields", item.name, "value"], undefined)
                      }
                    />
                  </Form.Item>
                  <Form.Item
                    name={[item.name, "value"]}
                    rules={[{ required: true, whitespace: true, message: t("Enter a value.") }]}
                  >
                    {field?.enum?.length ? (
                      <Select
                        style={{ width: 200 }}
                        options={field.enum.map((o) => ({
                          value: String(o.value),
                          label: o.label,
                        }))}
                      />
                    ) : field?.type === "boolean" ? (
                      <Select
                        style={{ width: 200 }}
                        options={[
                          { value: "true", label: t("Yes") },
                          { value: "false", label: t("No") },
                        ]}
                      />
                    ) : (
                      <Input style={{ width: 200 }} placeholder={t("Value")} />
                    )}
                  </Form.Item>
                  <Button type="link" danger onClick={() => remove(item.name)}>
                    {t("Delete")}
                  </Button>
                </Space>
              );
            })}
            <Button
              size="small"
              disabled={items.length >= 4}
              onClick={() =>
                add({
                  when: rows.some((r) => r.when === "approved") ? "cancelled" : "approved",
                })
              }
            >
              {t("Add field")}
            </Button>
          </>
        )}
      </Form.List>
    </Form.Item>
  );
}
