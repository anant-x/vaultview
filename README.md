# VaultView

VaultView is a read-only Chrome extension for tracking net worth. It combines manual assets and liabilities, balances from sites you approve, and public Ethereum wallet data in one dashboard. It does not move money or sign transactions.

## Install from GitHub

1. Choose **Code → Download ZIP** on this repository and extract it, or clone the repo. You’ll need access to the private repository.
2. In desktop Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked**, then choose the extracted folder containing `manifest.json`. Select the folder, not the ZIP. There is no build step.
4. Open Chrome’s Extensions menu and pin **VaultView**.

## First run

- **Start with a manual entry:** Open **Portfolio**, choose an asset category, and enter a name, amount, and currency. Use **Credit Card / Loan (-)** for liabilities.
- **Read a balance from a site you use:** Sign in to your own bank or broker as usual, open the balance page, then open VaultView. Leave **Site Scope** on **This host only**, select **Enable & Read**, and approve access for that site. If the balance isn’t detected, choose **Pick Balance** and click the visible balance on the page. Review the amount and currency before relying on the total.
- **Scan an Ethereum wallet:** In **DeFi & Audit**, enter the public `0x` address and click **Scan**. No wallet connection, seed phrase, or signing is needed. The audit covers supported tokens and approvals; it does not revoke them.
- **Import or back up:** Use **Settings, CSV & Sites** to import a CSV with `Name,Amount,Currency` columns, review or revoke approved sites, or export a password-encrypted backup. API keys are excluded from backups by default.

## Privacy and troubleshooting

- The PIN locks the popup; it does not encrypt the local balance and history records. Keep any exported CSV private.
- Market-data and Ethereum RPC requests go to third-party providers and can expose your IP address and the tickers or public wallet addresses you look up. See [Privacy](PRIVACY.md).
- If you configure the optional Binance API integration, use a read-only key with trading and withdrawals disabled. Never paste banking credentials or wallet recovery phrases into VaultView.
- If **Load unpacked** fails, check that the selected folder contains `manifest.json` and the `icons/` folder. For stale or missing balances, return to the correct balance page and try **Renew Live** or pick the balance again. Manual entries are available if a site does not work.
- To update, replace the files in the existing folder, click **Reload** on VaultView’s card at `chrome://extensions`, and refresh any open site tabs.
