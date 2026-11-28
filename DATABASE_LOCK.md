# Temporary Database Write Lock

## Current status

The temporary write lock is active. The single switch is
`DATABASE_WRITES_LOCKED` in `src/services/dataService.ts`, currently set to
`true`.

The lock is enforced in the data service, which is called by the app's API
routes. It does not disconnect MongoDB Atlas, change the Vercel database
connection, delete records, or alter the database schema.

## What is blocked

When the lock is active, data-service create, update, delete, restore, and
account-write operations stop before changing records. This includes products,
stock and inventory movements, categories, brands, suppliers, purchases, sales
and returns, customers and Khata entries/payments, expenses, custom fields,
product posts, shop settings, password/profile changes, and backup restores.
Audit-log writes are skipped while locked.

The same guard protects API requests because those routes call the guarded
data-service functions. The API returns the lock message in its error response;
the existing UI displays API errors to the user.

Read APIs remain available. Background data migrations and seeding that could
write to MongoDB during a read are also suppressed while locked. The read paths
continue fetching existing MongoDB records.

## Error shown for a blocked write

> Your database free trial is complete. Adding new data is temporarily unavailable. Please try again later.

## Unlocking

1. Open `src/services/dataService.ts`.
2. Change `const DATABASE_WRITES_LOCKED = true;` to
   `const DATABASE_WRITES_LOCKED = false;`.
3. Keep `assertDatabaseWritesAllowed`, the mutation guards, and the read-side
   write checks in place. The single flag change re-enables normal write and
   migration behavior.
4. Run the normal project checks, then deploy the updated application.
5. Confirm that existing data still reads correctly and that an authorized
   create/update operation works as expected.

Unlocking does not require a database restore, migration, deletion, or change
to MongoDB Atlas/Vercel configuration. Changing the flag only re-enables
operations; it does not itself modify existing records.

## Configuration and maintenance

- The lock is controlled only by `DATABASE_WRITES_LOCKED` in
  `src/services/dataService.ts`; there is no environment variable to configure.
- The error message is defined alongside the flag in that file.
- Keep all database writes routed through the data-service guards. If a new
  API or service introduces a direct database write, add the same lock check
  before enabling that code.
- While locked, audit events and automatic backfills are not written. They are
  not replayed automatically after unlocking.
