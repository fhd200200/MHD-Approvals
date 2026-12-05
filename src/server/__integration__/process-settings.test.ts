import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createWorld, idOf, type World } from "./helpers";

/** Saving a process: optional settings that the editor leaves out are cleared. */

let w: World;

beforeAll(async () => {
  w = await createWorld({ plugins: ["notification-manager"] });
  await w.app.db.getRepository("notificationChannels").create({
    values: { name: "ch", title: "Ch", notificationType: "in-app-message", options: {} },
  });
  await w.app.db.getRepository("collections.fields", "orders").create({
    values: { name: "state", type: "string", interface: "input" },
    context: {},
  });
});

afterAll(async () => {
  await w?.app.destroy();
});

describe("saving a process", () => {
  it("clears the optional settings a save leaves out", async () => {
    const root = await w.as("root");
    const bare = {
      title: "P",
      collectionName: "orders",
      mode: "items",
      itemsField: "lines",
      titleField: "code",
      steps: [{ id: "s", title: "S", agreement: "all", reviewerIds: [idOf(w.users.manager)] }],
    };
    const saved = await call(root, "saveProcess", {
      values: {
        ...bare,
        description: "About",
        notificationChannel: "ch",
        numberFormat: "X-{seq}",
        matrix: { collectionName: "orders", userField: "manager", matches: [] },
        statusField: "state",
        itemStatusField: "name",
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const id = (saved.data as { id: number }).id;

    // No requests yet: the mode can change too, and the items field goes with it.
    const { itemsField, ...record } = bare;
    expect(itemsField).toBe("lines");
    const again = await call(root, "saveProcess", { id, values: { ...record, mode: "record" } });
    expect(again.status, JSON.stringify(again.error)).toBe(200);

    const row = (await call(root, "getProcess", { id })).data as Record<string, unknown>;
    expect(row).toMatchObject({
      mode: "record",
      description: null,
      itemsField: null,
      notificationChannel: null,
      numberFormat: null,
      matrix: null,
      statusField: null,
      itemStatusField: null,
    });
  });
});
