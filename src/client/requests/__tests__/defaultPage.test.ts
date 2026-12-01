import { describe, expect, it } from "vitest";
import { detailsFieldNames, itemColumnNames, type ClientField } from "../defaultPage";

const collection = (name: string, fields: ClientField[]) => ({
  name,
  getFields: () => fields,
  getField: (n: string) => fields.find((f) => f.name === n),
});

describe("default request page", () => {
  const subcontractors = collection("subcontractors", [
    { name: "id", type: "bigInt", interface: "id", options: { primaryKey: true } },
    { name: "subcontractor_code", type: "string", interface: "input" },
    { name: "phone", type: "string", interface: "phone" },
    { name: "trades", type: "array", interface: "multipleSelect" },
    { name: "supplier", type: "belongsTo", interface: "m2o", target: "suppliers" },
    { name: "supplierId", type: "bigInt", interface: null, options: { isForeignKey: true } },
    { name: "contacts", type: "hasMany", interface: "o2m", target: "contacts" },
    { name: "createdAt", type: "date", interface: "createdAt" },
    { name: "createdBy", type: "belongsTo", interface: "createdBy", target: "users" },
    { name: "createdById", type: "bigInt", interface: null, options: { isForeignKey: true } },
    { name: "sort", type: "sort", interface: null },
  ]);

  it("shows the record's business fields in the details block", () => {
    expect(detailsFieldNames(subcontractors)).toEqual([
      "subcontractor_code",
      "phone",
      "trades",
      "supplier",
    ]);
  });

  it("shows the items' business fields, without the link back to the record", () => {
    const contacts = collection("contacts", [
      { name: "id", type: "bigInt", interface: "id", options: { primaryKey: true } },
      { name: "name", type: "string", interface: "input" },
      { name: "email", type: "string", interface: "email" },
      { name: "subcontractor", type: "belongsTo", interface: "m2o", target: "subcontractors" },
      { name: "subcontractorId", type: "bigInt", interface: null, options: { isForeignKey: true } },
      { name: "updatedAt", type: "date", interface: "updatedAt" },
    ]);
    expect(itemColumnNames(contacts, "subcontractors")).toEqual(["name", "email"]);
  });
});
