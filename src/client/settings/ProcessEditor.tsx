import {
  Alert,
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
import type { ApiError, ApprovalsApi, Metadata, ProcessRow } from "../api";
import { NS } from "../locale";
import { formatNumber, numberFormatError } from "../../shared/numbering";
import {
  LIST_VALUE,
  NO_VALUE,
  operatorsFor,
  defaultChannel,
  emptyForm,
  emptyStep,
  fieldChoices,
  toFormValues,
  toProcessInput,
  type FormStep,
  type FormValues,
  type Operator,
} from "./form";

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
  [],
  ["steps"],
  [],
  [],
];

interface Props {
  api: ApprovalsApi;
  metadata: Metadata;
  /** The process being edited, or null for a new one. */
  process: ProcessRow | null;
  onClose: () => void;
  onSaved: () => void;
}

export function ProcessEditor({ api, metadata, process, onClose, onSaved }: Props) {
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
  const fieldOptions = (list: typeof fields) =>
    list.map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }));
  const userOptions = metadata.users.map((u) => ({ value: u.id, label: u.name }));
  const required = [{ required: true, message: t("Required.") }];

  const sections = [t("Source"), t("Initiators"), t("Steps"), t("Notifications"), t("Review")];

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
    } catch {
      setSection(0);
      return;
    }
    setSaving(true);
    try {
      await api.saveProcess(process?.id, toProcessInput(values, fields));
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
          {v.initiatorUserIds.length === 0 && v.initiatorRoles.length === 0
            ? t("Anyone who can view the record")
            : [...v.initiatorUserIds.map(userName), ...v.initiatorRoles].join("، ")}
        </Descriptions.Item>
        {v.steps.map((s, i) => (
          <Descriptions.Item key={s.id} label={`${i + 1}. ${s.title}`}>
            {s.agreement === "all" ? t("All reviewers must approve") : t("One approval is enough")}
            {" — "}
            {[
              ...(s.reviewerSource !== "field" ? s.reviewerIds.map(userName) : []),
              ...(s.reviewerSource !== "users" && s.reviewerField ? [s.reviewerField] : []),
            ].join("، ")}
            {s.conditions.length > 0 ? ` — ${s.conditions.length} ${t("Conditions")}` : ""}
          </Descriptions.Item>
        ))}
        <Descriptions.Item label={t("Notification channel")}>
          {v.notificationChannel ?? t("No notifications")}
        </Descriptions.Item>
        <Descriptions.Item label={t("Request number format")}>
          {v.numberFormat?.trim() || "#1, #2…"}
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
              onChange={() => form.setFieldsValue({ itemsField: undefined, titleField: undefined })}
            />
          </Form.Item>
          <Form.Item
            name="mode"
            label={t("Mode")}
            extra={t("Decide on the whole record, or on each line item separately.")}
          >
            <Radio.Group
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
              <Select options={fieldOptions(choices.itemsFields)} />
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
          <Typography.Paragraph type="secondary">
            {t("Leave both empty to let anyone who can view the record submit it.")}
          </Typography.Paragraph>
          <Form.Item name="initiatorUserIds" label={t("Users")}>
            <Select mode="multiple" optionFilterProp="label" options={userOptions} />
          </Form.Item>
          <Form.Item name="initiatorRoles" label={t("Roles")}>
            <Select
              mode="multiple"
              optionFilterProp="label"
              options={metadata.roles.map((r) => ({ value: r.name, label: r.title || r.name }))}
            />
          </Form.Item>
        </div>

        <div hidden={section !== 2}>
          <Form.List
            name="steps"
            rules={[
              {
                validator: async (_, steps: FormStep[]) => {
                  if (!steps?.length) throw new Error(t("Add at least one step."));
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

        <div hidden={section !== 3}>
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
          <Form.Item name="enabled" label={t("Enable the process")} valuePropName="checked">
            <Switch />
          </Form.Item>
        </div>

        <div hidden={section !== 4}>{section === 4 && summary()}</div>
      </Form>
    </Drawer>
  );
}

interface StepCardProps {
  index: number;
  name: number;
  canRemove: boolean;
  onRemove: () => void;
  userOptions: Array<{ value: string; label: string }>;
  reviewerFields: Array<{ value: string; label: string }>;
  conditionFields: Array<{ value: string; label: string; type: string }>;
}

function StepCard({
  index,
  name,
  canRemove,
  onRemove,
  userOptions,
  reviewerFields,
  conditionFields,
}: StepCardProps) {
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<FormValues>();
  const source = Form.useWatch(["steps", name, "reviewerSource"], form);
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
      <Form.Item name={[name, "agreement"]} label={t("Agreement")}>
        <Radio.Group
          options={[
            { value: "all", label: t("All reviewers must approve") },
            { value: "any", label: t("One approval is enough") },
          ]}
        />
      </Form.Item>
      <Form.Item name={[name, "reviewerSource"]} label={t("Reviewers")}>
        <Radio.Group
          options={[
            { value: "users", label: t("Specific users") },
            { value: "field", label: t("A user field on the record") },
            { value: "both", label: t("Both") },
          ]}
        />
      </Form.Item>
      {source !== "users" && (
        <Form.Item name={[name, "reviewerField"]} label={t("Reviewer field")} rules={required}>
          <Select options={reviewerFields} />
        </Form.Item>
      )}
      {source !== "field" && (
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
    | Operator
    | undefined;
  const fieldName = Form.useWatch(["steps", step, "conditions", name, "field"], form) as
    | string
    | undefined;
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
