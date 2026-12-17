# Desktop PIN Security

## First launch

The Electron desktop app no longer uses a shared default PIN. On a fresh installation:

1. Open Maha Enterprise.
2. The lock screen will ask you to create a new four-digit PIN.
3. Enter the PIN once, then enter it again to confirm.
4. The PIN is stored in the local application database and is used by the local API server.

Existing installations with a valid saved PIN continue to use that PIN. If the stored PIN is missing or malformed, the first-run setup screen appears.

## Local API protection

- PINs are accepted through the `X-App-Pin` header (or the Authorization Bearer header), never through a URL query string.
- Five failed attempts within the one-minute window trigger a five-minute lockout.
- The local API refuses to serve business data until a valid four-digit PIN has been configured.
- The PIN itself is never returned by the status endpoint.

## Cloudflare web app

The web deployment keeps its PIN in Cloudflare D1. The desktop first-run setup does not modify the Cloudflare PIN.
