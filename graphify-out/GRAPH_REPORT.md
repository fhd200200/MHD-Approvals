# Graph Report - MHD-Approvals  (2026-11-30)

## Corpus Check
- Corpus is ~21,909 words - fits in a single context window. You may not need a graph.

## Summary
- 520 nodes · 987 edges · 49 communities (28 shown, 21 thin omitted)
- Extraction: 91% EXTRACTED · 9% INFERRED · 0% AMBIGUOUS · INFERRED: 86 edges (avg confidence: 0.87)
- Token cost: 99,682 input · 0 output

## Community Hubs (Navigation)
- Error Codes and Engine Tests
- Approval Service and Policy
- CI Workflow
- Access Control and Metadata
- Plugin Entry and Schema
- API and Server Docs
- Record Lock Guards
- Package Manifest
- TypeScript Config
- NocoBase Dev Dependencies
- Contribution Conventions
- Step Conditions Engine
- Bug Report Template
- Integration Test Helpers
- Feature Request Template
- Approval Collections and Layers
- NocoBase Peer Dependencies
- NPM Scripts
- Dependabot Config
- Client Review UI Models
- Concurrency and Locking Model
- Whole-Record Submission
- Decisions and Agreement Rules
- Process Definition and Steps
- Roadmap and Integrations
- Issue Template Config
- ESLint Setup
- NocoBase Version Range
- TS Path Aliases
- Setup Wizard Ideas
- ESLint Dependency
- fast-check Dependency
- MySQL Driver
- Auth Plugin Dep
- Main Data Source Dep
- Data Source Manager Dep
- Error Handler Dep
- Field Sort Dep
- System Settings Dep
- Users Plugin Dep
- Workflow Plugin Dep
- NocoBase Test Dep
- PostgreSQL Driver
- Prettier Dependency
- Coverage Dependency
- Prettier Config
- Integration Test Setup
- Events Collection

## God Nodes (most connected - your core abstractions)
1. `ApprovalError` - 42 edges
2. `ApprovalService` - 33 edges
3. `Actor` - 24 edges
4. `LockGuards` - 17 edges
5. `ApprovalStore` - 17 edges
6. `compilerOptions` - 15 edges
7. `MHD Approvals` - 13 edges
8. `UserId` - 12 edges
9. `scripts` - 11 edges
10. `requireCapability()` - 11 edges

## Surprising Connections (you probably didn't know these)
- `Approval Rules as Pure Engine Functions` --conceptually_related_to--> `Pure Approval Engine (src/server/engine)`  [INFERRED]
  CONTRIBUTING.md → docs/plan.md
- `Security by Design Principles` --semantically_similar_to--> `Server Is the Only Authority`  [INFERRED] [semantically similar]
  docs/plan.md → SECURITY.md
- `Server Is the Only Authority` --semantically_similar_to--> `Server-Returned allowedActions`  [INFERRED] [semantically similar]
  SECURITY.md → docs/plan.md
- `Row Locks and Request Version Serialisation` --semantically_similar_to--> `Transaction + SELECT FOR UPDATE + Version Concurrency`  [INFERRED] [semantically similar]
  SECURITY.md → docs/plan.md
- `Pull Request Checklist` --conceptually_related_to--> `i18n (English and Arabic)`  [INFERRED]
  .github/pull_request_template.md → CONTRIBUTING.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Normalized Internal Approval Collections** — docs_plan_mhdapprovalprocesses, docs_plan_mhdapprovalrequests, docs_plan_mhdapprovalrequestitems, docs_plan_mhdapprovaltasks, docs_plan_mhdapprovaldecisions, docs_plan_mhdapprovalevents, docs_plan_mhdapprovallocks, docs_plan_mhdapprovaloutbox [EXTRACTED 1.00]
- **Pure Approval Engine Functions** — docs_plan_approval_engine, docs_plan_resolvesteps, docs_plan_applydecision, docs_plan_cansubmit, docs_plan_whole_record_single_item [EXTRACTED 1.00]
- **Participant Request Lifecycle Actions** — docs_api_submit_action, docs_api_decide_action, docs_api_return_action, docs_api_withdraw_action, docs_api_stale_request [INFERRED 0.85]

## Communities (49 total, 21 thin omitted)

### Community 0 - "Error Codes and Engine Tests"
Cohesion: 0.08
Nodes (37): vitest@^5.1.2, vitest, ApprovalErrorCode, HTTP_STATUS, currentStepOf(), decidableItems(), decide(), DecisionInput (+29 more)

### Community 1 - "Approval Service and Policy"
Cohesion: 0.14
Nodes (9): Actor, requireCapability(), requireVisibleRecord(), ApprovalError, submissionPolicy(), EngineState, ApprovalService, plain() (+1 more)

### Community 2 - "CI Workflow"
Cohesion: 0.05
Nodes (42): name, runs-on, steps, concurrency, cancel-in-progress, group, DB_DIALECT, DB_PORT (+34 more)

### Community 3 - "Access Control and Metadata"
Cohesion: 0.09
Nodes (36): @nocobase/database, can(), canReadField(), Data, hasCapability(), missingFilterField(), readableFields(), viewScope() (+28 more)

### Community 4 - "Plugin Entry and Schema"
Cohesion: 0.10
Nodes (26): CONFIGURE_ACTIONS, PARTICIPANT_ACTIONS, base, COLLECTIONS, id, INTERNAL_PREFIX, RESOURCE, comment (+18 more)

### Community 5 - "API and Server Docs"
Cohesion: 0.09
Nodes (22): metadata.ts Process Validation and Audit Snapshots, plugin.ts NocoBase Plugin Entry, validation.ts Zod Input Schemas, Administration Actions (listProcesses, getProcess, saveProcess, setProcessEnabled, deleteProcess, metadata), pm.mhd-approvals.configure Snippet, get Action, list Action, pm.mhd-approvals.listAll Snippet (+14 more)

### Community 6 - "Record Lock Guards"
Cohesion: 0.16
Nodes (4): actorOf(), LockGuards, MhdApprovalsServer, run()

### Community 7 - "Package Manifest"
Cohesion: 0.12
Nodes (17): dependencies, zod@^4.6.7, description, displayName, displayName.ar-EG, engines, node, files (+9 more)

### Community 8 - "TypeScript Config"
Cohesion: 0.12
Nodes (16): compilerOptions, esModuleInterop, exactOptionalPropertyTypes, isolatedModules, jsx, module, moduleResolution, noFallthroughCasesInSwitch (+8 more)

### Community 9 - "NocoBase Dev Dependencies"
Cohesion: 0.12
Nodes (16): devDependencies, @nocobase/database@^2.2.53, @nocobase/plugin-acl@^2.2.53, @nocobase/plugin-notification-manager@^2.2.53, @nocobase/plugin-ui-schema-storage@^2.2.53, @nocobase/utils@^2.2.53, portfinder@^1.0.38, @types/node@^22.0.0 (+8 more)

### Community 10 - "Contribution Conventions"
Cohesion: 0.21
Nodes (13): Pull Request Checklist, Changelog, Keep a Changelog, Semantic Versioning, Contributing Guide, Conventional Commits, i18n (English and Arabic), npm run check (+5 more)

### Community 11 - "Step Conditions Engine"
Cohesion: 0.27
Nodes (12): compare(), Data, isEmpty(), matchesCondition(), numeric(), readPath(), resolveSteps(), userIdsFrom() (+4 more)

### Community 12 - "Bug Report Template"
Cohesion: 0.15
Nodes (12): description, label, placeholder, body, attributes, id, type, validations (+4 more)

### Community 13 - "Integration Test Helpers"
Cohesion: 0.23
Nodes (9): lineProcess(), Snap, Agent, call(), createOrder(), createWorld(), idOf(), PLUGINS (+1 more)

### Community 14 - "Feature Request Template"
Cohesion: 0.17
Nodes (11): description, label, body, attributes, id, type, validations, description (+3 more)

### Community 15 - "Approval Collections and Layers"
Cohesion: 0.18
Nodes (9): access.ts ACL and Data-Scope Checks, service.ts Operations Layer, store.ts Row-Level Persistence, mhdApprovalDecisions Collection, mhdApprovalRequestItems Collection, mhdApprovalRequests Collection, mhdApprovalTasks Collection, Immutable Unique Decisions (+1 more)

### Community 16 - "NocoBase Peer Dependencies"
Cohesion: 0.18
Nodes (11): @nocobase/acl@^2.2.53, @nocobase/actions@^2.2.53, @nocobase/server@^2.2.53, peerDependencies, @nocobase/acl@>=2.2.0 <3, @nocobase/actions@>=2.2.0 <3, @nocobase/database@>=2.2.0 <3, @nocobase/server@>=2.2.0 <3 (+3 more)

### Community 17 - "NPM Scripts"
Cohesion: 0.18
Nodes (11): scripts, check, coverage, format, format:check, lint, test, test:integration (+3 more)

### Community 18 - "Dependabot Config"
Cohesion: 0.20
Nodes (9): dependency-type, dev-dependencies, interval, updates, directory, groups, package-ecosystem, schedule (+1 more)

### Community 19 - "Client Review UI Models"
Cohesion: 0.25
Nodes (7): bulkCreate updateOnDuplicate Guard, guards.ts Record Lock Hooks, Approval Block/Action Models (Actions, Timeline, StatusField, Approve/RejectSelected, SubmitForApproval, ListBlock), Client V2 FlowModel Models, Synthetic Snapshot Resources (removed), Native NocoBase Review Pages, Record Locking

### Community 20 - "Concurrency and Locking Model"
Cohesion: 0.25
Nodes (5): TRANSACTION_REQUIRED Error, STALE_REQUEST (409), Global Mutex (replaced), mhdApprovalLocks Collection, Row Locks and Request Version Serialisation

### Community 21 - "Whole-Record Submission"
Cohesion: 0.33
Nodes (5): Engine Unit and Property-Based Tests, eligibility Action, Pure Approval Engine (src/server/engine), canSubmit(history) Resubmission Policy, Whole-Record Approval

### Community 22 - "Decisions and Agreement Rules"
Cohesion: 0.33
Nodes (6): decide Action, applyDecision(state, decision), All / Any Agreement Rules, Line-Item Approval, Partially Approved Status, Sequential Steps with Parallel Reviewers

### Community 23 - "Process Definition and Steps"
Cohesion: 0.33
Nodes (6): Process Definition, Step Condition Operators, submit Action, mhdApprovalProcesses Collection, resolveSteps(process, record), Conditional Steps and Field Reviewers

### Community 24 - "Roadmap and Integrations"
Cohesion: 0.33
Nodes (6): Implementation Phases (Spike to Release), mhdApprovalOutbox Collection, Playwright-Generated Screenshots and Browser Tests, VitePress Bilingual Documentation Site, Notification Manager Notifications, Workflow Bridge

### Community 25 - "Issue Template Config"
Cohesion: 0.33
Nodes (5): blank_issues_enabled, contact_links, about, name, url

### Community 26 - "ESLint Setup"
Cohesion: 0.40
Nodes (4): @eslint/js@^10.0.1, typescript-eslint@^8.35.0, @eslint/js, typescript-eslint

### Community 27 - "NocoBase Version Range"
Cohesion: 0.67
Nodes (3): nocobase, minVersion, supportedVersions

## Knowledge Gaps
- **26 isolated node(s):** `Keep a Changelog`, `Semantic Versioning`, `TRANSACTION_REQUIRED Error`, `bulkCreate updateOnDuplicate Guard`, `Engine Unit and Property-Based Tests` (+21 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 180 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **21 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `@nocobase/database` connect `Access Control and Metadata` to `Error Codes and Engine Tests`, `Plugin Entry and Schema`, `Package Manifest`, `NocoBase Dev Dependencies`, `Integration Test Helpers`, `NocoBase Peer Dependencies`?**
  _High betweenness centrality (0.067) - this node is a cross-community bridge._
- **What connects `Keep a Changelog`, `Semantic Versioning`, `TRANSACTION_REQUIRED Error` to the rest of the system?**
  _26 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Error Codes and Engine Tests` be split into smaller, more focused modules?**
  _Cohesion score 0.07767722473604827 - nodes in this community are weakly interconnected._
- **Why does `ApprovalError` connect `Approval Service and Policy` to `Error Codes and Engine Tests`, `Access Control and Metadata`, `Plugin Entry and Schema`, `Record Lock Guards`, `Step Conditions Engine`?**
  _High betweenness centrality (0.052) - this node is a cross-community bridge._
- **Should `Approval Service and Policy` be split into smaller, more focused modules?**
  _Cohesion score 0.13918439716312056 - nodes in this community are weakly interconnected._
- **Why does `vitest` connect `Error Codes and Engine Tests` to `Step Conditions Engine`, `Integration Test Helpers`, `Package Manifest`?**
  _High betweenness centrality (0.039) - this node is a cross-community bridge._
- **Should `CI Workflow` be split into smaller, more focused modules?**
  _Cohesion score 0.04983388704318937 - nodes in this community are weakly interconnected._