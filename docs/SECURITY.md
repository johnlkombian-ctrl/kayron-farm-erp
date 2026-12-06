# Security — KAYRON FARMS ERP v3.0

## Implemented and covered by automated tests
- Passwords hashed with scrypt (same format as v2, so migrated hashes keep working). Strength policy: ≥10 chars, upper, lower, digit, symbol.
- No hard-coded admin password. A new database gets a random administrator password written to `data/first-run-credentials.txt` (or `ADMIN_PASSWORD` from `.env`). Forced change at first sign-in, enforced by the server, not just the UI.
- Sessions: HttpOnly, SameSite=Strict cookie, 12 h absolute / 240 min idle expiry, server-side revocation, other sessions revoked on password change.
- Lockout: 5 failed sign-ins locks the account for 15 minutes; per-IP rate limit on login.
- CSRF: custom header `X-Kayron-CSRF` plus Origin check on state-changing requests.
- Optional TOTP two-factor authentication (RFC 6238) per user.
- Helmet with a strict Content-Security-Policy; server binds to 127.0.0.1 by default.
- RBAC with 23 permissions and 17 built-in roles (+ migrated read-only role); farm-level data isolation; permission checks on every route.
- Immutable audit log and stock ledger (database triggers). Posted journals immutable.
- Backups verified by SHA-256 + `PRAGMA integrity_check`; restore is CLI-only, takes a safety copy first.

## Not implemented / your responsibility
- **HTTPS.** The app serves HTTP. For any use beyond one computer, put it behind an HTTPS reverse proxy and set `COOKIE_SECURE=true`.
- Encryption of the database file or backups at rest (use BitLocker/disk encryption).
- Off-site backup upload (copy `data/backups` yourself).
- Password reset by email, SSO/LDAP, IP allow-lists, antivirus scanning of uploads (no uploads exist).
- No third-party penetration test has been done. The test suite checks the controls above; it is not a security audit.

## Reporting
Treat `data/first-run-credentials.txt` as a secret; delete it after first sign-in. Never commit `.env` or `data/`.
