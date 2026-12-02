# 1. Install and update

[← Contents](README.md)

## Requirements

- NocoBase **2.2.0 or later** from the 2.x releases, with the modern interface (V2).
- A PostgreSQL or MySQL database.

## First-time install

1. Download the file `mhd-plugin-approvals-<version>.tgz` from the **Releases** page on GitHub, together with its `.sha256` file.
2. (Optional) Check that the file is intact: `shasum -a 256 -c mhd-plugin-approvals-<version>.tgz.sha256`.
3. In NocoBase, open **Settings → Plugin manager → Add & Update → Upload plugin** and choose the file.
4. Enable **MHD Approvals**.
5. You will find the settings in **Settings → MHD Approvals**.

## Update to a new version

1. Upload the new version the same way (Upload plugin), or unpack the file into `storage/plugins/@mhd/plugin-approvals`.
2. Restart NocoBase.
3. **If** the version's entry in `CHANGELOG.md` has "Database: …" under **Changed**, run `yarn nocobase upgrade` (or update from the Plugin manager). Versions that say "No database change" do not need this step.

> Old requests that are still in review continue normally after the update. Each request saves its steps and reviewers when it is submitted. So changing a process or updating the plugin does not change running requests.

## Before you start

- **Notification channel:** so that reviewers know a request is waiting for them, create a channel in **Settings → Notification manager** with the type **In-app message**. Every new process picks the first channel of this type automatically.
- **Collections:** the plugin works with collections of the main data source (Main). If you will approve line items (such as the items of a purchase order), the items must be in a collection linked to the record by a **one-to-many** field (o2m).
