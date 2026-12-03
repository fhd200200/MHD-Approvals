-- Adds :n finished and open approval requests (with their records and tasks) directly in
-- PostgreSQL, to test reading with a large history. After `run.mjs setup`, on a test
-- database only:
--
--   psql -v n=100000 -v process=<record process id> -v first_user=<id of lt_u1> \
--        -f scripts/load/bulk-requests.sql <database>
--
-- Users lt_u1..lt_u90 are the initiators and lt_u91..lt_u100 the reviewers (ids
-- first_user .. first_user + 99). 10% of the requests are in review, 20% rejected,
-- 70% approved.
BEGIN;

CREATE TEMP TABLE bulk AS
SELECT g AS n,
       (:first_user + (g % 90))::bigint AS initiator,
       (:first_user + 90 + (g % 10))::bigint AS manager,
       CASE (g / 10) % 10 WHEN 0 THEN 'in_review' WHEN 1 THEN 'rejected' WHEN 2 THEN 'rejected' ELSE 'approved' END AS status,
       now() - (g || ' minutes')::interval AS at
FROM generate_series(1, :n) AS g;

ALTER TABLE bulk ADD COLUMN order_id bigint;
UPDATE bulk SET order_id = nextval('lt_orders_id_seq');
INSERT INTO lt_orders (id, code, total, "managerId")
SELECT order_id, 'B-' || n, n, manager FROM bulk;

ALTER TABLE bulk ADD COLUMN request_id bigint;
UPDATE bulk SET request_id = nextval('"mhdApprovalRequests_id_seq"');
INSERT INTO "mhdApprovalRequests" (
  id, "createdAt", "updatedAt", "processId", "processRevision", "processTitle", number, mode,
  "sourceCollection", "sourceKey", title, "titleField", "initiatorId", status, "currentStep",
  steps, version, "lockAfterApproval", "completedAt"
)
SELECT request_id, at, at, :process, 1, 'Load record', 'B-' || lpad(n::text, 7, '0'), 'record',
       'lt_orders', order_id::text, 'B-' || n, 'code', initiator::text, status, 0,
       json_build_array(json_build_object(
         'id', 'm', 'title', 'Manager', 'agreement', 'all',
         'reviewerIds', json_build_array(manager::text))),
       CASE WHEN status = 'in_review' THEN 1 ELSE 2 END, false,
       CASE WHEN status = 'in_review' THEN NULL ELSE at END
FROM bulk;

INSERT INTO "mhdApprovalItems" ("createdAt", "updatedAt", "requestId", "itemKey", status)
SELECT at, at, request_id, '__record__',
       CASE status WHEN 'in_review' THEN 'pending' ELSE status END
FROM bulk;

INSERT INTO "mhdApprovalTasks" ("createdAt", "updatedAt", "requestId", "stepIndex", "userId", status)
SELECT at, at, request_id, 0, manager::text,
       CASE WHEN status = 'in_review' THEN 'pending' ELSE 'done' END
FROM bulk;

INSERT INTO "mhdApprovalLocks" ("createdAt", "updatedAt", "requestId", "collectionName", "recordKey")
SELECT at, at, request_id, 'lt_orders', order_id::text FROM bulk WHERE status = 'in_review';

COMMIT;
ANALYZE;
