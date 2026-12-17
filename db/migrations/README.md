# Migrations

Forward-only plain SQL. B1.03 adds the single runner, the `app_rw`, `migrator`, and `backup_ro` roles, and schema A.

No ORM. The Worker does not run DDL. Do not edit a migration after it has been applied: add a new file.
