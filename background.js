const DEFAULT_FX = { USD: 1, HKD: 7.83515, INR: 93.0413, EUR: 0.95, GBP: 0.79, SGD: 1.34 };
const DEFAULT_PRICES = { BTC: 44477.78, ETH: 1389.95, SOL: 56.85, BNB: 440.11, USDT: 1.0, USDC: 1.0 };
const DEFAULT_RPC = "https://eth.llamarpc.com";

const STETH_CONTRACT = "0xae7ab96520de3a18e5e111b5eaab095312d7fe84";
const AAVE_AWETH = "0x4d5f47fa6a74757f35c14fd3a6ef8e3c9bc514e8";
const TOKENS_TO_CHECK = [
  { symbol: "USDC", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
  { symbol: "USDT", address: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
  { symbol: "WETH", address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", decimals: 18 }
];
const SPENDERS_TO_CHECK = [
  { name: "Permit2", address: "0x000000000022d473030f116ddee9f6b43ac78ba3" },
  { name: "Uniswap Universal Router", address: "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad" },
  { name: "Uniswap SwapRouter02", address: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45" },
  { name: "1inch Router", address: "0x1111111254fb6c44bac0bed2854e76f90643097d" },
  { name: "OpenSea Seaport", address: "0x00000000000000adc04c56bf30ac9d3c0aaf14dc" }
];

let writeQueue = Promise.resolve();
function enqueueStorageWrite(taskFn) {
  const next = writeQueue.then(taskFn, taskFn);
  writeQueue = next.catch(() => {});
  return next;
}

function getLocalDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getYesterdayLocalKey() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return getLocalDateKey(d);
}

function hostMatchesPattern(host, pattern) {
  if (!host || !pattern) return false;
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return host === base || host.endsWith('.' + base);
  }
  return host === pattern;
}

function isHostAuthorized(host, authorizedHosts) {
  return authorizedHosts.some(pat => hostMatchesPattern(host, pat));
}

async function ensureAlarms() {
  if (!(await chrome.alarms.get('tabScan1m'))) chrome.alarms.create('tabScan1m', { periodInMinutes: 1 });
  if (!(await chrome.alarms.get('autoRenewMarket'))) chrome.alarms.create('autoRenewMarket', { periodInMinutes: 5 });
}

async function syncRegisteredContentScripts() {
  try {
    const { authorizedHosts = [] } = await chrome.storage.local.get(['authorizedHosts']);
    const existing = await chrome.scripting.getRegisteredContentScripts();
    if (existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: existing.map(s => s.id) });
    }
    const grantedMatches = [];
    for (const pat of authorizedHosts) {
      const origin = `https://${pat}/*`;
      try {
        if (await chrome.permissions.contains({ origins: [origin] })) grantedMatches.push(origin);
      } catch (e) {}
    }
    if (grantedMatches.length) {
      await chrome.scripting.registerContentScripts([{
        id: 'vaultview-auto-reader',
        matches: grantedMatches,
        js: ['content.js'],
        allFrames: true,
        runAt: 'document_idle',
        persistAcrossSessions: true
      }]);
    }
  } catch (e) {}
}

chrome.runtime.onInstalled.addListener(async () => {
  await enqueueStorageWrite(async () => {
    const existing = await chrome.storage.local.get([
      'fxRates', 'cryptoPrices', 'crypto24h', 'sources', 'manualItems', 'growwHoldings',
      'binanceHoldings', 'displayCurrency', 'privacyMode', 'monthlyBurnUSD', 'goalUSD',
      'watchedAddresses', 'historySnapshots', 'badgeMode', 'customRpcUrl', 'authorizedHosts',
      'siteDiagnostics', 'autoLockMinutes', 'mfHoldings'
    ]);
    await chrome.storage.local.set({
      fxRates: existing.fxRates || DEFAULT_FX,
      cryptoPrices: existing.cryptoPrices || DEFAULT_PRICES,
      crypto24h: existing.crypto24h || {},
      sources: existing.sources || {},
      manualItems: existing.manualItems || [],
      growwHoldings: existing.growwHoldings || [],
      binanceHoldings: existing.binanceHoldings || [],
      mfHoldings: existing.mfHoldings || [],
      displayCurrency: existing.displayCurrency || 'USD',
      privacyMode: Boolean(existing.privacyMode),
      monthlyBurnUSD: existing.monthlyBurnUSD || 2500,
      goalUSD: existing.goalUSD || 100000,
      watchedAddresses: existing.watchedAddresses || [],
      historySnapshots: existing.historySnapshots || [],
      badgeMode: existing.badgeMode || 'networth',
      customRpcUrl: existing.customRpcUrl || DEFAULT_RPC,
      authorizedHosts: existing.authorizedHosts || [],
      siteDiagnostics: existing.siteDiagnostics || {},
      autoLockMinutes: existing.autoLockMinutes ?? 10
    });
  });
  await ensureAlarms();
  await syncRegisteredContentScripts();
  await scanAuthorizedOpenTabs();
  await refreshAllMarketData();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarms();
  await syncRegisteredContentScripts();
  await scanAuthorizedOpenTabs();
  await refreshAllMarketData();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tabScan1m') scanAuthorizedOpenTabs();
  if (alarm.name === 'autoRenewMarket') refreshAllMarketData();
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.url?.startsWith('https://')) {
      const host = new URL(tab.url).hostname.toLowerCase();
      const { authorizedHosts = [] } = await chrome.storage.local.get(['authorizedHosts']);
      if (isHostAuthorized(host, authorizedHosts)) {
        await chrome.tabs.sendMessage(tabId, { type: 'CAPTURE_PAGE' }).catch(() => {});
      }
    }
  } catch (e) {}
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab?.url?.startsWith('https://')) {
    const host = new URL(tab.url).hostname.toLowerCase();
    const { authorizedHosts = [] } = await chrome.storage.local.get(['authorizedHosts']);
    if (isHostAuthorized(host, authorizedHosts)) {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] }).catch(() => {});
      await chrome.tabs.sendMessage(tabId, { type: 'CAPTURE_PAGE' }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'Unauthorized sender' });
    return false;
  }

  if (msg.type === 'SAVE_SOURCE_BALANCE') {
    enqueueStorageWrite(() => handleSaveSource(msg.payload))
      .then(() => enqueueStorageWrite(updateBadgeAndHistory))
      .then((res) => sendResponse(res || { ok: true }));
    return true;
  }
  if (msg.type === 'RESOLVE_JUMP') {
    enqueueStorageWrite(() => resolveJump(msg.id, msg.accept))
      .then(() => enqueueStorageWrite(updateBadgeAndHistory))
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'SAVE_GROWW_HOLDINGS') {
    enqueueStorageWrite(() => handleSaveGrowwHoldings(msg.payload))
      .then(() => enqueueStorageWrite(updateBadgeAndHistory))
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'SAVE_PICKED_SELECTOR') {
    enqueueStorageWrite(async () => {
      const { customSelectors = {}, authorizedHosts = [] } = await chrome.storage.local.get(['customSelectors', 'authorizedHosts']);
      const list = Array.isArray(customSelectors[msg.host]) ? customSelectors[msg.host] : [];
      const existingIdx = list.findIndex(x => x.label.toLowerCase() === msg.label.toLowerCase());
      const entry = { id: msg.pickId, label: msg.label, selector: msg.selector };
      if (existingIdx >= 0) list[existingIdx] = entry;
      else list.push(entry);
      customSelectors[msg.host] = list;
      const pattern = msg.scopePattern || msg.host;
      if (!authorizedHosts.includes(pattern)) authorizedHosts.push(pattern);
      await chrome.storage.local.set({ customSelectors, authorizedHosts });
    }).then(() => syncRegisteredContentScripts()).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'REGISTER_HOST') {
    enqueueStorageWrite(async () => {
      const { authorizedHosts = [] } = await chrome.storage.local.get(['authorizedHosts']);
      if (msg.host && !authorizedHosts.includes(msg.host)) {
        authorizedHosts.push(msg.host);
        await chrome.storage.local.set({ authorizedHosts });
      }
    }).then(() => syncRegisteredContentScripts()).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'REVOKE_HOST') {
    revokeHost(msg.host).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'RECORD_DIAGNOSTIC') {
    enqueueStorageWrite(async () => {
      const { siteDiagnostics = {} } = await chrome.storage.local.get(['siteDiagnostics']);
      siteDiagnostics[msg.host] = { status: msg.status, message: msg.message, updatedAt: Date.now() };
      await chrome.storage.local.set({ siteDiagnostics });
    }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'REFRESH_ALL') {
    scanAuthorizedOpenTabs().then(() => refreshAllMarketData(msg.sessionSecret)).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === 'SCAN_EVM_ADDRESS') {
    scanEvmAddress(msg.address).then((res) => sendResponse(res));
    return true;
  }
  if (msg.type === 'REMOVE_EVM_ADDRESS') {
    removeEvmAddress(msg.address).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'UPDATE_BADGE') {
    enqueueStorageWrite(updateBadgeAndHistory).then(() => sendResponse({ ok: true }));
    return true;
  }
});

async function revokeHost(pattern) {
  try { await chrome.permissions.remove({ origins: [`https://${pattern}/*`] }); } catch (e) {}
  await enqueueStorageWrite(async () => {
    const { authorizedHosts = [], customSelectors = {}, siteDiagnostics = {} } = await chrome.storage.local.get(['authorizedHosts', 'customSelectors', 'siteDiagnostics']);
    delete customSelectors[pattern];
    delete siteDiagnostics[pattern];
    await chrome.storage.local.set({
      authorizedHosts: authorizedHosts.filter(h => h !== pattern),
      customSelectors,
      siteDiagnostics
    });
  });
  await syncRegisteredContentScripts();
}

async function scanAuthorizedOpenTabs() {
  try {
    const { authorizedHosts = [] } = await chrome.storage.local.get(['authorizedHosts']);
    if (!authorizedHosts.length) return;
    const granted = [];
    for (const pat of authorizedHosts) {
      const origin = `https://${pat}/*`;
      try { if (await chrome.permissions.contains({ origins: [origin] })) granted.push(origin); } catch (e) {}
    }
    if (!granted.length) return;
    const tabs = await chrome.tabs.query({ url: granted });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
        await chrome.tabs.sendMessage(tab.id, { type: 'CAPTURE_PAGE' });
      } catch (e) {}
    }
  } catch (e) {}
}

async function handleSaveSource(payload) {
  const { sources = {}, siteDiagnostics = {} } = await chrome.storage.local.get(['sources', 'siteDiagnostics']);
  const prev = sources[payload.id];
  const newAmt = Number(payload.amount) || 0;

  // >40% Big Jump Safety Guard (bypassed when payload.force === true from deliberate re-pick)
  if (!payload.force && prev && prev.amount > 0 && Math.abs(newAmt - prev.amount) / prev.amount > 0.40) {
    sources[payload.id] = {
      ...prev,
      lastCheckedAt: Date.now(),
      pendingJump: { amount: newAmt, currency: payload.currency || prev.currency, detectedAt: Date.now() }
    };
    if (payload.host) {
      siteDiagnostics[payload.host] = { status: 'Flagged', message: `>40% jump (${prev.amount} -> ${newAmt}) held`, updatedAt: Date.now() };
    }
    await chrome.storage.local.set({ sources, siteDiagnostics });
    return { ok: true, flaggedJump: true };
  }

  sources[payload.id] = {
    id: payload.id,
    name: payload.name,
    amount: newAmt,
    currency: payload.currency || 'USD',
    assetClass: payload.assetClass || 'Banking',
    updatedAt: payload.updatedAt || Date.now(),
    lastCheckedAt: Date.now(),
    mode: payload.mode || 'Auto Tab Sync',
    change24h: payload.change24h ?? 0,
    pendingJump: null
  };
  if (payload.host) {
    siteDiagnostics[payload.host] = { status: 'OK', message: `Read ${payload.name}`, updatedAt: Date.now() };
  }
  await chrome.storage.local.set({ sources, siteDiagnostics });
  return { ok: true, flaggedJump: false };
}

async function resolveJump(id, accept) {
  const { sources = {} } = await chrome.storage.local.get(['sources']);
  const item = sources[id];
  if (!item || !item.pendingJump) return;
  if (accept) {
    item.amount = item.pendingJump.amount;
    item.currency = item.pendingJump.currency;
    item.updatedAt = item.pendingJump.detectedAt;
  }
  item.lastCheckedAt = Date.now();
  item.pendingJump = null;
  sources[id] = item;
  await chrome.storage.local.set({ sources });
}

async function handleSaveGrowwHoldings(holdings) {
  if (!Array.isArray(holdings) || !holdings.length) return;
  const totalINR = holdings.reduce((s, h) => s + (Number(h.valueINR) || 0), 0);
  const { sources = {} } = await chrome.storage.local.get(['sources']);
  sources.groww = {
    id: 'groww',
    name: `Groww (${holdings.length} holdings)`,
    amount: Number(totalINR.toFixed(2)),
    currency: 'INR',
    assetClass: 'Stocks & ETFs',
    updatedAt: Date.now(),
    lastCheckedAt: Date.now(),
    mode: 'Groww Tab Sync',
    change24h: 0
  };
  await chrome.storage.local.set({ growwHoldings: holdings, sources });
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function getBinanceServerTime() {
  try {
    const res = await fetch('https://api.binance.com/api/v3/time');
    if (res.ok) { const d = await res.json(); if (d?.serverTime) return d.serverTime; }
  } catch (e) {}
  return Date.now();
}

function computeBinanceValuation(holdings, cryptoPrices, crypto24h) {
  let totalUSD = 0, weightedChg = 0;
  for (const h of holdings) {
    const asset = (h.asset || '').toUpperCase();
    const qty = Number(h.qty) || 0;
    if (qty <= 0) continue;
    let val = 0, chg = 0;
    if (['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD'].includes(asset)) { val = qty; chg = crypto24h[asset] ?? 0; }
    else if (cryptoPrices[asset]) { val = qty * cryptoPrices[asset]; chg = crypto24h[asset] ?? 0; }
    else if (h.lastPriceUSD) { val = qty * h.lastPriceUSD; }
    totalUSD += val;
    weightedChg += val * (chg / 100);
  }
  return { totalUSD: Number(totalUSD.toFixed(2)), change24h: Number((totalUSD > 0 ? (weightedChg / totalUSD) * 100 : 0).toFixed(2)) };
}

function parseBigIntUnits(hex, decimals) {
  if (!hex || hex === '0x') return 0;
  try {
    const raw = BigInt(hex);
    const divisor = 10n ** BigInt(decimals);
    return Number(raw / divisor) + Number(raw % divisor) / Number(divisor);
  } catch (e) { return 0; }
}

async function rpcBatchCall(rpcUrl, calls) {
  const endpoints = [rpcUrl, ...RPC_ENDPOINTS.filter(u => u !== rpcUrl)];
  const body = calls.map((c, idx) => ({ jsonrpc: '2.0', id: idx + 1, method: c.method, params: c.params }));
  for (const url of endpoints) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json)) {
          const map = {};
          json.forEach(item => { map[item.id] = item.result; });
          return calls.map((_, idx) => map[idx + 1] ?? null);
        }
      }
    } catch (e) {}
  }
  return calls.map(() => null);
}

function pad32(hex) { return hex.replace(/^0x/i, '').toLowerCase().padStart(64, '0'); }

async function scanEvmAddress(address) {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) return { ok: false, error: 'Invalid 0x EVM address' };
  const { cryptoPrices = DEFAULT_PRICES, customRpcUrl = DEFAULT_RPC } = await chrome.storage.local.get(['cryptoPrices', 'customRpcUrl']);
  const ethPrice = cryptoPrices.ETH || DEFAULT_PRICES.ETH;
  const balSelector = '0x70a08231' + pad32(address);

  const calls = [
    { method: 'eth_getBalance', params: [address, 'latest'] },
    { method: 'eth_call', params: [{ to: STETH_CONTRACT, data: balSelector }, 'latest'] },
    { method: 'eth_call', params: [{ to: AAVE_AWETH, data: balSelector }, 'latest'] },
    ...TOKENS_TO_CHECK.map(t => ({ method: 'eth_call', params: [{ to: t.address, data: balSelector }, 'latest'] })),
    ...TOKENS_TO_CHECK.flatMap(t =>
      SPENDERS_TO_CHECK.map(s => ({
        method: 'eth_call',
        params: [{ to: t.address, data: '0xdd62ed3e' + pad32(address) + pad32(s.address) }, 'latest'],
        _meta: { token: t.symbol, spender: s.name }
      }))
    )
  ];

  const results = await rpcBatchCall(customRpcUrl, calls);
  const ethBal = parseBigIntUnits(results[0], 18);
  const stEthBal = parseBigIntUnits(results[1], 18);
  const aWethBal = parseBigIntUnits(results[2], 18);

  const defiPositions = [];
  if (ethBal > 0.0001) defiPositions.push({ protocol: 'Native Wallet', asset: 'ETH', amount: Number(ethBal.toFixed(4)), valueUSD: Number((ethBal * ethPrice).toFixed(2)) });
  if (stEthBal > 0.0001) defiPositions.push({ protocol: 'Lido Staking', asset: 'stETH', amount: Number(stEthBal.toFixed(4)), valueUSD: Number((stEthBal * ethPrice).toFixed(2)) });
  if (aWethBal > 0.0001) defiPositions.push({ protocol: 'Aave v3', asset: 'aEthWETH', amount: Number(aWethBal.toFixed(4)), valueUSD: Number((aWethBal * ethPrice).toFixed(2)) });

  TOKENS_TO_CHECK.forEach((t, i) => {
    const bal = parseBigIntUnits(results[3 + i], t.decimals);
    if (bal > 0.01) {
      const price = t.symbol === 'WETH' ? ethPrice : (cryptoPrices[t.symbol] || 1);
      defiPositions.push({ protocol: 'ERC-20 Wallet', asset: t.symbol, amount: Number(bal.toFixed(4)), valueUSD: Number((bal * price).toFixed(2)) });
    }
  });

  const approvals = [];
  const approvalStartIdx = 3 + TOKENS_TO_CHECK.length;
  for (let i = approvalStartIdx; i < calls.length; i++) {
    const hex = results[i];
    if (hex && hex !== '0x' && hex !== '0x0') {
      try {
        if (BigInt(hex) > 2n ** 200n) approvals.push({ token: calls[i]._meta.token, spender: calls[i]._meta.spender, risk: 'Unlimited' });
      } catch (e) {}
    }
  }

  if (approvals.length > 0) {
    chrome.notifications.create(`appr-${address}`, {
      type: 'basic', iconUrl: 'icons/icon128.png', title: 'VaultView Security Alert',
      message: `${approvals.length} unlimited token approval(s) found on ${address.slice(0, 6)}…${address.slice(-4)}.`
    });
  }

  const totalOnChainUSD = Number(defiPositions.reduce((s, p) => s + p.valueUSD, 0).toFixed(2));
  const auditObj = { address, defiPositions, approvals, checkedPairs: TOKENS_TO_CHECK.length * SPENDERS_TO_CHECK.length, totalUSD: totalOnChainUSD, scannedAt: Date.now() };

  await enqueueStorageWrite(async () => {
    const { defiAudit = {}, watchedAddresses = [], sources = {} } = await chrome.storage.local.get(['defiAudit', 'watchedAddresses', 'sources']);
    const lower = address.toLowerCase();
    defiAudit[lower] = auditObj;
    if (!watchedAddresses.includes(lower)) watchedAddresses.push(lower);
    sources[`evm-${lower.slice(2, 8)}`] = {
      id: `evm-${lower.slice(2, 8)}`, name: `On-Chain (${address.slice(0, 6)}…${address.slice(-4)})`,
      amount: totalOnChainUSD, currency: 'USD', assetClass: 'DeFi & On-Chain', updatedAt: Date.now(), lastCheckedAt: Date.now(), mode: 'Read-Only RPC', change24h: 0
    };
    await chrome.storage.local.set({ defiAudit, watchedAddresses, sources });
  });

  await enqueueStorageWrite(updateBadgeAndHistory);
  return { ok: true, audit: auditObj };
}

async function removeEvmAddress(address) {
  const lower = address.toLowerCase();
  await enqueueStorageWrite(async () => {
    const { defiAudit = {}, watchedAddresses = [], sources = {} } = await chrome.storage.local.get(['defiAudit', 'watchedAddresses', 'sources']);
    delete defiAudit[lower];
    delete sources[`evm-${lower.slice(2, 8)}`];
    await chrome.storage.local.set({ defiAudit, watchedAddresses: watchedAddresses.filter(a => a !== lower), sources });
  });
  await enqueueStorageWrite(updateBadgeAndHistory);
}

async function updateBadgeAndHistory() {
  const data = await chrome.storage.local.get(['fxRates', 'sources', 'manualItems', 'privacyMode', 'badgeMode', 'historySnapshots', 'mfHoldings']);
  const fx = data.fxRates || DEFAULT_FX;
  const all = [...Object.values(data.sources || {}), ...(data.manualItems || []), ...(data.mfHoldings || [])];

  let assetsUSD = 0, liabilitiesUSD = 0, weightedChange = 0;
  const sourceBreakdown = {};
  const currentIds = new Set();

  for (const item of all) {
    currentIds.add(item.id);
    const rate = fx[item.currency || 'USD'] || 1;
    const valUSD = (Number(item.amount) || 0) / rate;
    if (item.assetClass === 'Liability') liabilitiesUSD += valUSD;
    else {
      assetsUSD += valUSD;
      weightedChange += valUSD * ((Number(item.change24h) || 0) / 100);
    }
    sourceBreakdown[item.id] = Number(valUSD.toFixed(2));
  }

  const netWorthUSD = assetsUSD - liabilitiesUSD;
  const pct24h = assetsUSD > 0 ? (weightedChange / assetsUSD) * 100 : 0;

  if (data.privacyMode) {
    chrome.action.setBadgeText({ text: '•••' });
    chrome.action.setBadgeBackgroundColor({ color: '#334155' });
  } else if (data.badgeMode === 'change') {
    const sign = pct24h >= 0 ? '+' : '-';
    const abs = Math.abs(pct24h);
    const txt = abs >= 10 ? `${sign}${Math.round(abs)}%` : `${sign}${abs.toFixed(1)}%`;
    chrome.action.setBadgeText({ text: txt.slice(0, 4) });
    chrome.action.setBadgeBackgroundColor({ color: pct24h >= 0 ? '#10b981' : '#ef4444' });
  } else {
    let label = '$' + Math.round(netWorthUSD);
    if (Math.abs(netWorthUSD) >= 1000000) label = Math.round(netWorthUSD / 1000000) + 'M';
    else if (Math.abs(netWorthUSD) >= 10000) label = Math.round(netWorthUSD / 1000) + 'K';
    else if (Math.abs(netWorthUSD) >= 1000) label = (netWorthUSD / 1000).toFixed(1) + 'K';
    chrome.action.setBadgeText({ text: label.slice(0, 4) });
    chrome.action.setBadgeBackgroundColor({ color: '#059669' });
  }

  const today = getLocalDateKey();
  const yesterday = getYesterdayLocalKey();
  const snapshots = Array.isArray(data.historySnapshots) ? [...data.historySnapshots] : [];
  const prev = snapshots.length ? snapshots[snapshots.length - 1] : null;

  // Only fire 5% drop alert when comparing directly against yesterday AND no source was removed
  if (prev && prev.date === yesterday && prev.totalUSD > 0) {
    const noSourceRemoved = prev.sourceBreakdown && Object.keys(prev.sourceBreakdown).every(id => currentIds.has(id));
    if (noSourceRemoved && ((prev.totalUSD - netWorthUSD) / prev.totalUSD) > 0.05) {
      chrome.notifications.create(`drop-${today}`, {
        type: 'basic', iconUrl: 'icons/icon128.png', title: 'VaultView Net Worth Alert',
        message: 'Your net worth dropped more than 5% compared to yesterday.'
      });
    }
  }

  const idx = snapshots.findIndex(s => s.date === today);
  if (idx >= 0) snapshots[idx] = { date: today, totalUSD: Number(netWorthUSD.toFixed(2)), sourceBreakdown };
  else if (all.length > 0) snapshots.push({ date: today, totalUSD: Number(netWorthUSD.toFixed(2)), sourceBreakdown });

  await chrome.storage.local.set({ historySnapshots: snapshots.slice(-365) });
}

async function refreshAllMarketData(sessionSecret = null) {
  const initial = await chrome.storage.local.get(['fxRates', 'cryptoPrices', 'crypto24h', 'binanceKey', 'binanceSecret', 'binanceHoldings', 'mfHoldings']);
  const fxRates = { ...(initial.fxRates || DEFAULT_FX) };
  const cryptoPrices = { ...(initial.cryptoPrices || DEFAULT_PRICES) };
  const crypto24h = { ...(initial.crypto24h || {}) };
  let fxLive = false, cryptoLive = false;

  try {
    const fxRes = await fetch('https://open.er-api.com/v6/latest/USD');
    if (fxRes.ok) { const d = await fxRes.json(); if (d?.rates) { Object.assign(fxRates, d.rates); fxLive = true; } }
  } catch (e) {}

  try {
    const cgRes = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana,binancecoin,tether,usd-coin,ripple,dogecoin,cardano,tron&vs_currencies=usd&include_24hr_change=true');
    if (cgRes.ok) {
      const cg = await cgRes.json();
      const map = { bitcoin: 'BTC', ethereum: 'ETH', solana: 'SOL', binancecoin: 'BNB', tether: 'USDT', 'usd-coin': 'USDC', ripple: 'XRP', dogecoin: 'DOGE', cardano: 'ADA', tron: 'TRX' };
      for (const [id, sym] of Object.entries(map)) {
        if (cg[id]?.usd) { cryptoPrices[sym] = cg[id].usd; cryptoLive = true; }
        if (typeof cg[id]?.usd_24h_change === 'number') crypto24h[sym] = Number(cg[id].usd_24h_change.toFixed(2));
      }
    }
  } catch (e) {}

  const mfHoldings = Array.isArray(initial.mfHoldings) ? [...initial.mfHoldings] : [];
  for (const mf of mfHoldings) {
    if (!mf.schemeCode) continue;
    try {
      const res = await fetch(`https://api.mfapi.in/mf/${encodeURIComponent(mf.schemeCode)}`);
      if (res.ok) {
        const json = await res.json();
        const nav = parseFloat(json?.data?.[0]?.nav), prevNav = parseFloat(json?.data?.[1]?.nav);
        if (nav > 0) {
          mf.nav = nav; mf.amount = Number((mf.units * nav).toFixed(2)); mf.updatedAt = Date.now();
          mf.change24h = prevNav > 0 ? Number((((nav - prevNav) / prevNav) * 100).toFixed(2)) : 0;
        }
      }
    } catch (e) {}
  }

  let binanceHoldings = Array.isArray(initial.binanceHoldings) ? [...initial.binanceHoldings] : [];
  let binancePatch = null, binanceError = null;
  const activeSecret = sessionSecret || (typeof initial.binanceSecret === 'string' ? initial.binanceSecret : null);

  if (initial.binanceKey && activeSecret) {
    try {
      const serverTime = await getBinanceServerTime();
      const q = `timestamp=${serverTime}&recvWindow=60000`;
      const sig = await hmacSha256Hex(activeSecret, q);
      const res = await fetch(`https://api.binance.com/api/v3/account?${q}&signature=${sig}`, { headers: { 'X-MBX-APIKEY': initial.binanceKey } });
      if (res.ok) {
        const data = await res.json();
        binanceHoldings = (data.balances || []).map(b => ({ asset: b.asset.toUpperCase(), qty: parseFloat(b.free || 0) + parseFloat(b.locked || 0) }))
          .filter(b => b.qty > 0)
          .map(b => ({ ...b, lastPriceUSD: cryptoPrices[b.asset] || (['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD'].includes(b.asset) ? 1 : 0) }));
        const val = computeBinanceValuation(binanceHoldings, cryptoPrices, crypto24h);
        binancePatch = { id: 'binance', name: 'Binance Wallet', amount: val.totalUSD, currency: 'USD', assetClass: 'Crypto', updatedAt: Date.now(), lastCheckedAt: Date.now(), mode: 'Read-Only API', change24h: val.change24h };
      } else {
        let isGeo = res.status === 451;
        try { const e = await res.json(); if ((e?.msg || '').toLowerCase().includes('restricted location')) isGeo = true; } catch (err) {}
        if (isGeo && binanceHoldings.length) {
          const val = computeBinanceValuation(binanceHoldings, cryptoPrices, crypto24h);
          binancePatch = { id: 'binance', name: 'Binance Wallet', amount: val.totalUSD, currency: 'USD', assetClass: 'Crypto', updatedAt: Date.now(), lastCheckedAt: Date.now(), mode: 'Live CoinGecko (VPN Mode)', change24h: val.change24h };
        }
      }
    } catch (e) {
      if (binanceHoldings.length) {
        const val = computeBinanceValuation(binanceHoldings, cryptoPrices, crypto24h);
        binancePatch = { id: 'binance', name: 'Binance Wallet', amount: val.totalUSD, currency: 'USD', assetClass: 'Crypto', updatedAt: Date.now(), lastCheckedAt: Date.now(), mode: 'Live CoinGecko (VPN Mode)', change24h: val.change24h };
      }
    }
  } else if (initial.binanceKey && !activeSecret && binanceHoldings.length) {
    // PIN locked background refresh: keep valuation live via CoinGecko using cached coin quantities
    const val = computeBinanceValuation(binanceHoldings, cryptoPrices, crypto24h);
    binancePatch = { id: 'binance', name: 'Binance Wallet', amount: val.totalUSD, currency: 'USD', assetClass: 'Crypto', updatedAt: Date.now(), lastCheckedAt: Date.now(), mode: 'Cached Coins (PIN Locked)', change24h: val.change24h };
  }

  const marketStatus = (fxLive || cryptoLive) ? 'live' : 'stale';
  await enqueueStorageWrite(async () => {
    const latest = await chrome.storage.local.get(['sources']);
    const sources = { ...(latest.sources || {}) };
    if (binancePatch) sources.binance = binancePatch;
    await chrome.storage.local.set({
      fxRates, cryptoPrices, crypto24h, sources, mfHoldings, binanceHoldings,
      lastMarketSync: marketStatus === 'live' ? Date.now() : (initial.lastMarketSync || null),
      marketStatus, binanceError
    });
  });

  await enqueueStorageWrite(updateBadgeAndHistory);
  return { ok: true, marketStatus, binanceError };
}
