const ALLOWED_BACKUP_KEYS = new Set([
  'fxRates', 'cryptoPrices', 'crypto24h', 'sources', 'manualItems', 'mfHoldings',
  'growwHoldings', 'binanceHoldings', 'displayCurrency', 'privacyMode',
  'monthlyBurnUSD', 'goalUSD', 'watchedAddresses', 'historySnapshots', 'badgeMode',
  'customRpcUrl', 'customSelectors', 'authorizedHosts', 'defiAudit', 'autoLockMinutes'
]);

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function createPinHashObj(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, baseKey, 256);
  return { salt: uint8ToBase64(salt), hash: uint8ToBase64(new Uint8Array(bits)) };
}

async function encryptWithPassphrase(pass, text, iterations = 600000) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(text)));
  return { salt: uint8ToBase64(salt), iv: uint8ToBase64(iv), data: uint8ToBase64(cipher) };
}

async function deriveKey(password, salt, iterations = 600000) {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}

async function verifyStoredPin(pin, stored) {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: base64ToUint8(stored.salt), iterations: 150000, hash: 'SHA-256' }, baseKey, 256);
  return uint8ToBase64(new Uint8Array(bits)) === stored.hash;
}

async function planPinUpdate(stored, pin, currentPin, newSecret) {
  if (!pin && !newSecret) return {};
  if (stored.pinHashObj && (!currentPin || !(await verifyStoredPin(currentPin, stored.pinHashObj)))) {
    throw new Error('Enter your current PIN to change the PIN or update the Binance secret.');
  }

  const effectivePin = pin === 'CLEAR' ? '' : (pin || (stored.pinHashObj ? currentPin : ''));
  let secret = newSecret || stored.binanceSecret || '';
  if (!newSecret && stored.encryptedBinanceSecret) {
    const encrypted = stored.encryptedBinanceSecret;
    try {
      const key = await deriveKey(currentPin, base64ToUint8(encrypted.salt), 150000);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToUint8(encrypted.iv) }, key, base64ToUint8(encrypted.data));
      secret = new TextDecoder().decode(plain);
    } catch {
      throw new Error('The saved Binance secret could not be decrypted. Enter a replacement secret to continue.');
    }
  }

  return {
    pinHashObj: effectivePin ? await createPinHashObj(effectivePin) : null,
    encryptedBinanceSecret: effectivePin && secret ? await encryptWithPassphrase(effectivePin, secret, 150000) : null,
    binanceSecret: !effectivePin && secret ? secret : null,
    lastUnlockedAt: null
  };
}

function sanitizeBackup(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    if (ALLOWED_BACKUP_KEYS.has(k)) clean[k] = v;
  }
  if (clean.manualItems && !Array.isArray(clean.manualItems)) return null;
  if (clean.historySnapshots && !Array.isArray(clean.historySnapshots)) return null;
  return clean;
}

async function renderSites() {
  const { authorizedHosts = [], siteDiagnostics = {} } = await chrome.storage.local.get(['authorizedHosts', 'siteDiagnostics']);
  const listEl = document.getElementById('approvedSitesList');
  if (!authorizedHosts.length) {
    listEl.innerHTML = `<p style="margin:0;">No sites approved yet. Open any bank/broker tab and click <strong>Enable &amp; Read</strong> or <strong>Pick Balance</strong>.</p>`;
    return;
  }
  listEl.innerHTML = authorizedHosts.map(host => {
    const diag = siteDiagnostics[host];
    const diagTxt = diag ? `${diag.status} (${new Date(diag.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : 'Pending';
    return `<div class="row"><span><strong>${escapeHtml(host)}</strong> · <span style="color:#94a3b8;">${escapeHtml(diagTxt)}</span></span><div><button type="button" class="btn btn-sm" data-retest="${escapeHtml(host)}">Test / Re-Pick</button><button type="button" class="btn btn-sm btn-danger" data-revoke="${escapeHtml(host)}">Revoke</button></div></div>`;
  }).join('');
}

document.addEventListener('DOMContentLoaded', async () => {
  await renderSites();
  const data = await chrome.storage.local.get(['binanceKey', 'etherscanKey', 'badgeMode', 'monthlyBurnUSD', 'goalUSD', 'customRpcUrl', 'autoLockMinutes']);
  document.getElementById('binanceKey').value = data.binanceKey || '';
  document.getElementById('etherscanKey').value = data.etherscanKey || '';
  document.getElementById('badgeMode').value = data.badgeMode || 'networth';
  document.getElementById('monthlyBurn').value = data.monthlyBurnUSD || 2500;
  document.getElementById('goalUSD').value = data.goalUSD || 100000;
  document.getElementById('customRpcUrl').value = data.customRpcUrl || 'https://eth.llamarpc.com';
  document.getElementById('autoLockMinutes').value = data.autoLockMinutes ?? 10;

  document.getElementById('approvedSitesList').addEventListener('click', (e) => {
    
    const retestBtn = e.target.closest('[data-retest]');
    if (retestBtn) {
      const pat = retestBtn.dataset.retest;
      const url = 'https://' + pat.replace(/^\*\./, 'www.');
      chrome.tabs.create({ url }, (tab) => {
        setTimeout(() => {
          chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] }, () => {
            chrome.tabs.sendMessage(tab.id, { type: 'START_PICKER', scopePattern: pat });
          });
        }, 2500);
      });
      return;
    }

    const btn = e.target.closest('[data-revoke]');
    if (!btn) return;
    chrome.runtime.sendMessage({ type: 'REVOKE_HOST', host: btn.dataset.revoke }, () => renderSites());
  });

  document.getElementById('saveBtn').addEventListener('click', async () => {
    const secretPlain = document.getElementById('binanceSecret').value.trim();
    const update = {
      binanceKey: document.getElementById('binanceKey').value.trim(),
      etherscanKey: document.getElementById('etherscanKey').value.trim(),
      badgeMode: document.getElementById('badgeMode').value,
      monthlyBurnUSD: parseFloat(document.getElementById('monthlyBurn').value) || 2500,
      goalUSD: parseFloat(document.getElementById('goalUSD').value) || 100000,
      autoLockMinutes: parseInt(document.getElementById('autoLockMinutes').value, 10) || 10,
      customRpcUrl: document.getElementById('customRpcUrl').value.trim() || 'https://eth.llamarpc.com'
    };
    const pinVal = document.getElementById('pinInput').value.trim();
    const currentPin = document.getElementById('currentPinInput').value.trim();
    try {
      const stored = await chrome.storage.local.get(['pinHashObj', 'binanceSecret', 'encryptedBinanceSecret']);
      Object.assign(update, await planPinUpdate(stored, pinVal, currentPin, secretPlain));
      await chrome.storage.local.set(update);
    } catch (err) {
      document.getElementById('saveMsg').textContent = err.message || 'Settings could not be saved.';
      return;
    }
    document.getElementById('pinInput').value = '';
    document.getElementById('currentPinInput').value = '';
    document.getElementById('binanceSecret').value = '';
    chrome.runtime.sendMessage({ type: 'REFRESH_ALL' });
    document.getElementById('saveMsg').textContent = 'Settings saved and live sync triggered.';
  });

  document.getElementById('csvImportFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const rawText = String(ev.target.result || '');
      if (file.name.toLowerCase().endsWith('.pdf')) {
        const matches = [...rawText.matchAll(/(?:USD|HKD|INR|EUR|GBP|SGD|₹|HK\$|\$)\s*([\d,]+\.\d{2})/gi)];
        if (!matches.length) {
          document.getElementById('saveMsg').textContent = 'Compressed/scanned PDF — export CSV from your bank portal instead.';
          return;
        }
        const { manualItems = [] } = await chrome.storage.local.get(['manualItems']);
        const amt = parseFloat(matches[matches.length - 1][1].replace(/,/g, ''));
        manualItems.push({ id: 'pdf-' + Date.now(), name: file.name.replace(/\.pdf$/i, ''), amount: amt, currency: 'USD', assetClass: 'Banking', updatedAt: Date.now(), mode: 'PDF Import', change24h: 0 });
        await chrome.storage.local.set({ manualItems });
        chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
        document.getElementById('saveMsg').textContent = `Extracted balance (${amt}) from PDF.`;
        return;
      }
      const lines = rawText.split(/\r?\n/).filter(Boolean);
      const { manualItems = [] } = await chrome.storage.local.get(['manualItems']);
      let count = 0;
      lines.forEach((line, idx) => {
        if (idx === 0 && line.toLowerCase().includes('name')) return;
        const cols = line.split(',').map(s => s.trim());
        const amt = parseFloat(cols[1]);
        if (cols[0] && !isNaN(amt)) {
          manualItems.push({ id: 'csv-' + Date.now() + '-' + idx, name: cols[0], amount: amt, currency: (cols[2] || 'USD').toUpperCase(), assetClass: 'Banking', updatedAt: Date.now(), mode: 'CSV Import', change24h: 0 });
          count++;
        }
      });
      await chrome.storage.local.set({ manualItems });
      chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
      document.getElementById('saveMsg').textContent = `Imported ${count} rows from CSV.`;
    };
    reader.readAsText(file);
  });

  document.getElementById('exportEncBtn').addEventListener('click', async () => {
    const pass = document.getElementById('backupPass').value;
    if (!pass || pass.length < 6) { document.getElementById('saveMsg').textContent = 'Enter a passphrase (min 6 chars).'; return; }
    const all = await chrome.storage.local.get(null);
    const exportObj = {};
    for (const [k, v] of Object.entries(all)) { if (ALLOWED_BACKUP_KEYS.has(k)) exportObj[k] = v; }
    if (document.getElementById('includeKeysChk').checked) exportObj.binanceKey = all.binanceKey;
    const encPkg = await encryptWithPassphrase(pass, JSON.stringify(exportObj), 600000);
    const payload = { v: 3, alg: 'AES-256-GCM', kdf: 'PBKDF2-600k', ...encPkg };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vaultview-encrypted-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    document.getElementById('saveMsg').textContent = 'Hardened AES-256-GCM backup exported.';
  });

  document.getElementById('importEncFile').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    const pass = document.getElementById('backupPass').value;
    if (!file || !pass) { document.getElementById('saveMsg').textContent = 'Enter your passphrase first.'; return; }
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const pkg = JSON.parse(ev.target.result);
        const key = await deriveKey(pass, base64ToUint8(pkg.salt));
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToUint8(pkg.iv) }, key, base64ToUint8(pkg.data));
        const clean = sanitizeBackup(JSON.parse(new TextDecoder().decode(plain)));
        if (!clean) throw new Error('Invalid schema');
        await chrome.storage.local.set(clean);
        chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
        document.getElementById('saveMsg').textContent = 'Encrypted backup validated and restored.';
      } catch (err) {
        document.getElementById('saveMsg').textContent = 'Decryption or validation failed.';
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('clearBtn').addEventListener('click', () => { document.getElementById('confirmClearBox').style.display = 'block'; });
  document.getElementById('confirmClearNo').addEventListener('click', () => { document.getElementById('confirmClearBox').style.display = 'none'; });
  document.getElementById('confirmClearYes').addEventListener('click', async () => {
    await chrome.storage.local.clear();
    document.getElementById('confirmClearBox').style.display = 'none';
    chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
    await renderSites();
    document.getElementById('saveMsg').textContent = 'All local extension data cleared.';
  });
});
