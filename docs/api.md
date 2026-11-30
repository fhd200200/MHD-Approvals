# API reference

All actions belong to the `mhdApprovals` resource and take a JSON body:

```
POST /api/mhdApprovals:<action>
{ ...values }
```

Every action requires a signed-in user. Input is validated strictly: unknown keys are rejected. Errors return the usual NocoBase error body with a stable `code`:

```json
{
  "errors": [
    {
      "message": "This request changed since you opened it. Reload and try again.",
      "code": "STALE_REQUEST"
    }
  ]
}
```

## Participant actions

| Action        | Values                                                                                    | Result                                                                       |
| ------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `submit`      | `processId`, `sourceKey`, `comment?`                                                      | `{ id, status, version }`                                                    |
| `decide`      | `requestId`, `version`, `decision` (`approve`/`reject`), `itemKeys?`, `comment?`          | `{ id, status, version }`                                                    |
| `return`      | `requestId`, `version`, `comment`                                                         | `{ id, status, version }`                                                    |
| `withdraw`    | `requestId`, `version`, `comment?`                                                        | `{ id, status, version }`                                                    |
| `get`         | `requestId`                                                                               | Full request: steps, items, decisions, events, snapshot, `permissions`       |
| `list`        | `view` (`pending`/`mine`/`involved`/`all`), `status?[]`, `processId?`, `page`, `pageSize` | NocoBase list: `data` rows and `meta.count`                                  |
| `eligibility` | `collectionName`, `sourceKey`                                                             | Latest request and, per enabled process, `canSubmit` and `reason`            |
| `statuses`    | `collectionName`, `sourceKeys[]` (≤ 200)                                                  | `{ [sourceKey]: { requestId, status } }`, only for records the user can view |

Rules:

- `decide` with `reject` and `return` require a comment.
- Line-item requests require `itemKeys`; whole-record requests take none.
- `version` must equal the request's current version. Any change increments it, so a double click or an outdated screen gets `STALE_REQUEST` (409).
- `get` returns `permissions: { decidableItemKeys, canReturn, canWithdraw, canResubmit }`. Clients show actions from this and never re-implement the rules.
- `get` returns `snapshot: { record, items: [{ key, values }] }` — the values captured at submission, limited to the fields and items the reader may view now.
- `list` returns only requests whose source record the reader can view now; `meta.count` counts only those.
- `title` is `#<sourceKey>` when the reader may not view the process's title field.
- A user who is not a participant (and has no `listAll`) gets `NOT_FOUND` (404), so the request's existence is not revealed.

## Administration actions

Require the **pm.mhd-approvals.configure** snippet.

| Action              | Values                                               |
| ------------------- | ---------------------------------------------------- |
| `listProcesses`     | —                                                    |
| `getProcess`        | `id`                                                 |
| `saveProcess`       | `id?`, `values` (process definition)                 |
| `setProcessEnabled` | `id`, `enabled`                                      |
| `deleteProcess`     | `id` (only when the process has no requests)         |
| `metadata`          | — (collections, fields, users, roles for the editor) |

The **pm.mhd-approvals.listAll** snippet enables `list` with `view: "all"`, and reading any request whose source record the user can view.

## Process definition

```json
{
  "title": "Purchase order",
  "collectionName": "orders",
  "mode": "items",
  "itemsField": "lines",
  "titleField": "code",
  "initiators": { "userIds": [], "roleNames": ["staff"] },
  "steps": [
    { "id": "manager", "title": "Manager", "agreement": "all", "reviewerField": "manager" },
    {
      "id": "finance",
      "title": "Finance",
      "agreement": "any",
      "reviewerIds": ["7", "8"],
      "conditions": [{ "field": "total", "operator": "gte", "value": 10000 }]
    }
  ],
  "lockAfterApproval": true,
  "enabled": true
}
```

- `mode`: `items` (decide per line item through a one-to-many association) or `record` (the whole record).
- `initiators`: empty lists mean any user who can view the record.
- Step `agreement`: `all` (every reviewer must approve; one rejection rejects) or `any` (one approval passes; all must reject).
- Step conditions: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `notIn`, `empty`, `notEmpty`. A step applies when all its conditions match.
- Steps and reviewers are frozen on each request at submission.
