# VaultView Privacy Policy

- **Zero Developer Backend:** VaultView has no backend server, analytics, or telemetry. No webpage content or balance data ever leaves your device.
- **What the PIN Protects:** Your optional PIN acts as a **UI screen lock** and encrypts your Binance API secret at rest in `chrome.storage.local`. Local balances and daily history snapshots remain readable in `chrome.storage.local` unless exported via the password-encrypted backup (PBKDF2 600k + AES-256-GCM).
- **Per-Site Optional Permissions:** VaultView uses `optional_host_permissions` (`https://*/*`) and `scripting` only on specific domains (or `*.domain.com`) you explicitly approve. You can revoke any site anytime in Settings.
- **Public Market & On-Chain APIs:** Direct browser requests to `api.coingecko.com`, `open.er-api.com`, `query1.finance.yahoo.com`, `api.mfapi.in`, `api.binance.com` (if configured), and your chosen Ethereum RPC expose your IP address and queried tickers/addresses to those services.
