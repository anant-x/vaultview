# Chrome Web Store Listing & Review Package — VaultView

- **Name:** VaultView — Universal Read-Only Net Worth & DeFi Audit
- **Single-Purpose Statement:** VaultView has one single purpose: aggregating a user's personal financial balances across user-approved banking/brokerage tabs, read-only crypto/stock APIs, and on-chain EVM wallets into a local-only net worth dashboard.
- **Why `optional_host_permissions` (`https://*/*`) + `scripting`:** Users bank with thousands of institutions worldwide. Instead of requesting broad upfront access to all websites, VaultView requests permission **only** for the exact host or `*.domain.com` the user is actively viewing when they click **Enable & Read** or **Pick Balance**. Zero page data ever leaves the user's device.
- **PIN & Storage Disclosure:** The optional PIN is a UI screen lock that also encrypts the Binance API secret at rest; balances and history remain in `chrome.storage.local`.
- **Short Demo Video Script (60s):**
  1. (0:00–0:15) Open popup on a sample bank tab, select `This host` or `*.domain.com`, click **Pick Balance**, and click a balance element (or suggested chip).
  2. (0:15–0:30) Reload or switch tabs to show automatic background reading + toolbar badge ticker.
  3. (0:30–0:45) Press `Cmd/Ctrl + Shift + H` for Privacy Blur, switch currency to `HKD` / `Runway`, and view the 30D History chart & Asset-Class Breakdown.
  4. (0:45–0:60) Open Settings to show Approved Sites **Revoke**, Diagnostics, and PBKDF2-600k Encrypted Backup.
