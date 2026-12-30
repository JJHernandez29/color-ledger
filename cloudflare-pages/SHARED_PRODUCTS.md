# Sharing a product shelf

Open **Products > Sync devices > Create shared shelf** and copy the link. On the second device, open the link and confirm **Connect**, or paste it into **Products > Sync devices > Connect**.

**Treat the link as a password.** Anyone with the link can read and edit the shelf. The client extracts the credential from the URL fragment and sends it in the authorization header. The server stores a hash. Each shelf has a separate credential.

## What moves between devices

Only product details travel with shelf edits, including price, package size, unit and category. Client names, notes and saved calculations stay local. A device backup contains its current product copy and excludes the shared link. Disconnect before restoring a backup.

## Offline changes

The app queues edits in IndexedDB and compares the saved base revision with the server revision. Deleted products leave a marker. If two devices edit the same item, choose **Use this device** or **Use shared** to resolve the conflict. When a second device joins, matching products merge. Drafts and saved formulas point to the shared product, while historical prices and descriptions stay intact. Reusing a formula picks up the current price.

If a product changes while you are editing, the app waits for a pause before applying the update. An interrupted merge can resume offline after a restart. Finish merging before switching shelves. If a device rejoins with a product that another device deleted, review the conflict before restoring it.

Requests carry up to 10 edits per batch. Downloads return at most 50 changed products per page. Automatic checks pause during interaction and retry after reconnecting. Use **Sync now** to drain pending edits while the app is open.

See [the two-device tests](tests/shelf.test.mjs) for reconciliation, conflict and deletion examples.
