const SYMBOLS = { USD: '$', HKD: 'HK$', INR: '₹', EUR: '€', GBP: '£', SGD: 'S$', BTC: '₿', ETH: 'Ξ' };
const PALETTE = ['#10b981', '#38bdf8', '#f59e0b', '#a78bfa', '#fb7185', '#64748b'];

let sessionUnlocked = false;
let sessionBinanceSecret = null;
let sessionLockTimer = null;
let sessionPinHash = null;
let selectedRangeDays = 30;

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

async function verifyPbkdf2Pin(pin, storedPinObj) {
  const enc = new TextEncoder();
  const salt = Uint8Array.from(atob(storedPinObj.salt), c => c.charCodeAt(0));
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits', 'deriveKey']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, baseKey, 256);
  const hashB64 = btoa(String.fromCharCode(...new Uint8Array(bits)));
  return hashB64 === storedPinObj.hash;
}

async function decryptSecretWithPin(pin, encObj) {
  if (!encObj || !encObj.salt || !encObj.iv || !encObj.data) return null;
  const enc = new TextEncoder();
  const salt = Uint8Array.from(atob(encObj.salt), c => c.charCodeAt(0));
  const iv = Uint8Array.from(atob(encObj.iv), c => c.charCodeAt(0));
  const data = Uint8Array.from(atob(encObj.data), c => c.charCodeAt(0));
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, data);
  return new TextDecoder().decode(plain);
}

function convertFromUSD(amountUSD, toMode, fx, crypto, monthlyBurnUSD) {
  if (toMode === 'RUNWAY') return monthlyBurnUSD > 0 ? amountUSD / monthlyBurnUSD : 0;
  if (toMode === 'BTC') return amountUSD / (crypto.BTC || 44477.78);
  if (toMode === 'ETH') return amountUSD / (crypto.ETH || 1389.95);
  return amountUSD * (fx[toMode] || 1);
}

function fmt(val, mode, privacyMode = false) {
  if (privacyMode) return '••••••';
  if (mode === 'RUNWAY') return Number(val || 0).toFixed(1) + ' mo';
  if (mode === 'BTC' || mode === 'ETH') return (SYMBOLS[mode] || '') + Number(val || 0).toFixed(4);
  const sym = SYMBOLS[mode] || (mode + ' ');
  const abs = Math.abs(Number(val || 0));
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (val < 0 ? '-' : '') + sym + formatted;
}

function setStatus(msg, isError = false) {
  const el = document.getElementById('statusMsg');
  el.textContent = msg;
  el.style.color = isError ? '#f87171' : '#34d399';
}

function renderHistoryLineChart(snapshots, rangeDays, dc, fx, crypto, burn, privacy) {
  const svg = document.getElementById('historyLineSvg');
  const dodEl = document.getElementById('dodChange');
  const countEl = document.getElementById('snapCountText');
  const sliced = snapshots.slice(-rangeDays);
  countEl.textContent = `${sliced.length} snapshot(s)`;

  if (sliced.length >= 2) {
    const prev = sliced[sliced.length - 2].totalUSD;
    const curr = sliced[sliced.length - 1].totalUSD;
    const diffUSD = curr - prev;
    const pct = prev > 0 ? (diffUSD / prev) * 100 : 0;
    const diffDisp = convertFromUSD(diffUSD, dc, fx, crypto, burn);
    dodEl.textContent = `DoD: ${privacy ? '••••' : (diffDisp >= 0 ? '+' : '') + fmt(diffDisp, dc)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    dodEl.style.color = diffUSD >= 0 ? '#34d399' : '#f87171';
  } else {
    dodEl.textContent = 'DoD: Needs 2+ days of data';
    dodEl.style.color = '#94a3b8';
  }

  if (sliced.length < 2) {
    svg.innerHTML = `<line x1="10" y1="45" x2="342" y2="45" stroke="#1e293b" stroke-dasharray="4 4"/><text x="176" y="40" text-anchor="middle" fill="#64748b" font-size="11">Collecting daily snapshots...</text>`;
    return;
  }

  const vals = sliced.map(s => s.totalUSD);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals.map((v, i) => {
    const x = 10 + (i / (vals.length - 1)) * 332;
    const y = 78 - ((v - min) / span) * 64;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  svg.innerHTML = `<polyline fill="none" stroke="#10b981" stroke-width="2.2" points="${pts}" />`;
}

function renderDonutAndHeatmap(assets, assetsUSD, fx, privacyMode) {
  const svg = document.getElementById('donutSvg');
  const legend = document.getElementById('donutLegend');
  const heatmap = document.getElementById('heatmapGrid');
  document.getElementById('allocCount').textContent = `${assets.length} assets`;

  if (!assets.length || assetsUSD <= 0) {
    svg.innerHTML = `<circle cx="55" cy="55" r="40" fill="none" stroke="#1e293b" stroke-width="14"/>`;
    legend.innerHTML = `<span style="color:#64748b;">No assets yet</span>`;
    heatmap.innerHTML = '';
    return;
  }

  const radius = 40;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  let circles = '';
  let legHtml = '';
  let heatHtml = '';

  assets.slice(0, 6).forEach((item, idx) => {
    const valUSD = (Number(item.amount) || 0) / (fx[item.currency || 'USD'] || 1);
    const pct = Math.max(0, (valUSD / assetsUSD) * 100);
    const dash = (pct / 100) * circ;
    const color = PALETTE[idx % PALETTE.length];
    circles += `<circle cx="55" cy="55" r="${radius}" fill="none" stroke="${color}" stroke-width="14" stroke-dasharray="${dash} ${circ - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 55 55)"/>`;
    offset += dash;

    const safeName = escapeHtml(item.name);
    legHtml += `<div class="row"><span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${color};margin-right:5px;"></span>${safeName.slice(0, 14)}</span><span style="font-weight:600;">${pct.toFixed(1)}%</span></div>`;

    const chg = Number(item.change24h) || 0;
    const bg = chg > 0 ? 'rgba(16,185,129,0.12)' : (chg < 0 ? 'rgba(244,63,94,0.12)' : 'rgba(148,163,184,0.08)');
    heatHtml += `
      <div class="heat-cell" style="background:${bg};">
        <div style="font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${safeName}</div>
        <div class="row" style="margin-top:3px;">
          <span style="font-size:10.5px;color:#cbd5e1;">${pct.toFixed(1)}%</span>
          <span class="${chg >= 0 ? 'pill-green' : 'pill-red'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>
        </div>
      </div>`;
  });

  svg.innerHTML = circles + `<text x="55" y="59" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">${privacyMode ? '••••' : '100%'}</text>`;
  legend.innerHTML = legHtml;
  heatmap.innerHTML = heatHtml;
}

function renderDefiAudits(defiAudit, privacy) {
  const container = document.getElementById('watchedList');
  const entries = Object.values(defiAudit || {});
  if (!entries.length) {
    container.innerHTML = `<span style="color:#94a3b8;">Enter any 0x address to unwrap ETH, Lido stETH, Aave v3, USDC/USDT/WETH &amp; check 15 token/spender approvals in one RPC batch.</span>`;
    return;
  }
  container.innerHTML = entries.map(entry => {
    const addrShort = escapeHtml(`${entry.address.slice(0, 6)}…${entry.address.slice(-4)}`);
    const posHtml = entry.defiPositions.length
      ? entry.defiPositions.map(p => `<div class="row" style="margin-top:3px;"><span>${escapeHtml(p.protocol)} (${escapeHtml(p.asset)})</span><strong>${privacy ? '••••' : `$${p.valueUSD.toLocaleString()}`}</strong></div>`).join('')
      : `<div style="color:#94a3b8;">No ETH, stETH, aWETH, or stablecoins found.</div>`;
    const appHtml = entry.approvals.length
      ? entry.approvals.map(a => `<div class="row" style="margin-top:3px;color:#f87171;"><span>⚠ ${escapeHtml(a.token)} → ${escapeHtml(a.spender)}</span><span>${escapeHtml(a.risk)}</span></div>`).join('')
      : `<div style="color:#34d399;margin-top:4px;">✓ None found among ${Number(entry.checkedPairs || 15)} token/spender pairs checked.</div>`;
    return `<div style="border-top:1px solid #1e293b;padding-top:8px;margin-top:8px;"><div class="row"><strong>${addrShort}</strong><button type="button" class="del-btn" data-del-evm="${escapeHtml(entry.address)}">Remove</button></div>${posHtml}${appHtml}</div>`;
  }).join('');
}

async function render() {
  const data = await chrome.storage.local.get([
    'fxRates', 'cryptoPrices', 'sources', 'manualItems', 'mfHoldings', 'displayCurrency',
    'lastMarketSync', 'marketStatus', 'binanceError', 'privacyMode', 'monthlyBurnUSD',
    'goalUSD', 'defiAudit', 'historySnapshots', 'pinHashObj', 'autoLockMinutes',
    'lastUnlockedAt', 'onboardingDismissed', 'authorizedHosts', 'binanceKey'
  ]);

  clearTimeout(sessionLockTimer);
  if (data.pinHashObj) {
    const lockMs = (data.autoLockMinutes || 10) * 60 * 1000;
    const remaining = data.lastUnlockedAt ? lockMs - (Date.now() - data.lastUnlockedAt) : 0;
    if (!sessionUnlocked || remaining <= 0 || sessionPinHash !== data.pinHashObj.hash) {
      sessionUnlocked = false;
      sessionBinanceSecret = null;
      sessionPinHash = null;
      document.getElementById('lockScreen').style.display = 'block';
      document.getElementById('mainApp').style.display = 'none';
      return;
    }
    sessionLockTimer = setTimeout(render, Math.min(remaining, 2147483647));
  } else {
    sessionUnlocked = false;
    sessionBinanceSecret = null;
    sessionPinHash = null;
  }
  document.getElementById('lockScreen').style.display = 'none';
  document.getElementById('mainApp').style.display = 'block';

  const fx = data.fxRates || { USD: 1, HKD: 7.83515, INR: 93.0413 };
  const crypto = data.cryptoPrices || { BTC: 44477.78, ETH: 1389.95 };
  const dc = data.displayCurrency || 'USD';
  const privacy = Boolean(data.privacyMode);
  const burn = data.monthlyBurnUSD || 2500;
  const goalUSD = data.goalUSD || 100000;

  document.getElementById('currencySelect').value = dc;
  document.getElementById('privacyBtn').classList.toggle('active', privacy);
  document.getElementById('privacyBtn').textContent = privacy ? '🙈' : '👁';

  const isStale = data.marketStatus !== 'live' || !data.lastMarketSync || (Date.now() - data.lastMarketSync > 15 * 60 * 1000);
  const badgeEl = document.getElementById('marketBadge');
  badgeEl.textContent = isStale ? 'Stale / Offline' : 'Live';
  badgeEl.className = isStale ? 'badge badge-stale' : 'badge';

  const sources = Object.values(data.sources || {});
  const manual = data.manualItems || [];
  const mfs = data.mfHoldings || [];
  const all = [
    ...sources.map(s => ({ ...s, isManual: false })),
    ...mfs.map(m => ({ ...m, isManual: true, isMf: true })),
    ...manual.map(m => ({ ...m, isManual: true }))
  ];

  // Onboarding Checklist
  const onboardBox = document.getElementById('onboardingBox');
  if (!data.onboardingDismissed && (all.length === 0 || !(data.authorizedHosts || []).length)) {
    onboardBox.style.display = 'block';
    const s1 = (data.authorizedHosts || []).length > 0 ? '✓' : '○';
    const s2 = data.binanceKey ? '✓' : '○';
    const s3 = Object.keys(data.defiAudit || {}).length > 0 ? '✓' : '○';
    document.getElementById('onboardSteps').innerHTML = `${s1} Enable or Pick a bank/broker tab<br>${s2} Add Binance Read-Only API in Settings<br>${s3} Scan a 0x wallet in DeFi &amp; Audit`;
  } else {
    onboardBox.style.display = 'none';
  }

  let assetsUSD = 0;
  let liabilitiesUSD = 0;
  let weightedChg = 0;
  const assetsOnly = [];

  all.forEach(item => {
    let amt = Number(item.amount) || 0;
    // Annual revaluation for Property & Vehicles
    if (item.assetClass === 'Property & Vehicles' && item.annualPct && item.updatedAt) {
      const years = (Date.now() - item.updatedAt) / (365.25 * 24 * 3600 * 1000);
      amt = amt * Math.pow(1 + item.annualPct / 100, years);
    }
    const valUSD = amt / (fx[item.currency || 'USD'] || 1);
    if (item.assetClass === 'Liability') liabilitiesUSD += valUSD;
    else {
      assetsUSD += valUSD;
      weightedChg += valUSD * ((Number(item.change24h) || 0) / 100);
      assetsOnly.push({ ...item, effectiveAmt: amt });
    }
  });
  const liveNetWorthUSD = assetsUSD - liabilitiesUSD;

  // Goal Progress
  const goalPct = goalUSD > 0 ? Math.min(100, Math.max(0, (liveNetWorthUSD / goalUSD) * 100)) : 0;
  document.getElementById('goalText').textContent = `Goal: ${goalPct.toFixed(1)}%`;
  document.getElementById('goalBarFill').style.width = `${goalPct}%`;

  // Group by Asset Class
  const groups = {};
  all.forEach(item => {
    const cls = item.assetClass || 'Banking';
    if (!groups[cls]) groups[cls] = [];
    groups[cls].push(item);
  });

  const listEl = document.getElementById('accountsList');
  if (!all.length) {
    listEl.innerHTML = `<div class="card"><div><div class="card-title">No accounts synced yet</div><div class="card-meta">Open any bank, Coinbase, Binance, or Groww tab and click "Enable &amp; Read" or "Pick Balance".</div></div></div>`;
  } else {
    listEl.innerHTML = Object.entries(groups).map(([cls, items]) => {
      const cards = items.map(item => {
        const valUSD = (Number(item.amount) || 0) / (fx[item.currency || 'USD'] || 1);
        const converted = convertFromUSD(valUSD, dc, fx, crypto, burn);
        const isLiab = item.assetClass === 'Liability';
        const pct = assetsUSD > 0 ? ((valUSD / assetsUSD) * 100).toFixed(1) : '0.0';
        const daysOld = item.updatedAt ? Math.floor((Date.now() - item.updatedAt) / (24 * 3600 * 1000)) : 0;
        const staleHtml = daysOld >= 1 ? `<span class="pill-orange"> · updated ${daysOld}d ago</span>` : '';
        const dueHtml = item.dueDate ? `<span class="pill-orange"> · Due ${escapeHtml(item.dueDate)}</span>` : '';
        const jumpHtml = item.pendingJump
          ? `<div class="row" style="margin-top:6px;padding-top:6px;border-top:1px solid #1e293b;">
               <span class="pill-orange">⚠ Big jump: ${escapeHtml(fmt(item.pendingJump.amount, item.pendingJump.currency, privacy))}</span>
               <div>
                 <button type="button" class="btn-warn" data-jump-accept="${escapeHtml(item.id)}">Confirm</button>
                 <button type="button" class="del-btn" data-jump-reject="${escapeHtml(item.id)}">Dismiss</button>
               </div>
             </div>`
          : '';

        return `
          <div class="card">
            <div class="row">
              <div>
                <div class="card-title">${escapeHtml(item.name)}</div>
                <div class="card-meta">${escapeHtml(item.mode || 'Manual')} · ${privacy ? `${pct}%` : escapeHtml(fmt(item.amount, item.currency))}${staleHtml}${dueHtml}</div>
              </div>
              <div class="card-val" style="${isLiab ? 'color:#f87171;' : ''}">
                ${isLiab && !privacy ? '-' : ''}${escapeHtml(fmt(converted, dc, privacy))}
                ${item.isManual ? `<button type="button" class="del-btn" data-del="${escapeHtml(item.id)}" data-ismf="${item.isMf ? '1' : ''}">✕</button>` : ''}
              </div>
            </div>
            ${jumpHtml}
          </div>`;
      }).join('');
      return `<div class="group-title">${escapeHtml(cls)}</div>${cards}`;
    }).join('');
  }

  const heroVal = convertFromUSD(liveNetWorthUSD, dc, fx, crypto, burn);
  document.getElementById('totalNetWorth').textContent = fmt(heroVal, dc, privacy);
  document.getElementById('fxInfo').textContent = `1 USD = ${(fx.HKD || 7.83).toFixed(2)} HKD · ${(fx.INR || 93.04).toFixed(2)} INR`;

  const pct24h = assetsUSD > 0 ? (weightedChg / assetsUSD) * 100 : 0;
  const perfEl = document.getElementById('perf24h');
  perfEl.textContent = `24h: ${pct24h >= 0 ? '+' : ''}${pct24h.toFixed(2)}%`;
  perfEl.className = pct24h >= 0 ? 'pill-green' : 'pill-red';

  if (data.lastMarketSync) {
    const d = new Date(data.lastMarketSync);
    document.getElementById('lastSyncText').textContent = `Synced: ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
  if (data.binanceError) setStatus(data.binanceError, true);

  renderHistoryLineChart(data.historySnapshots || [], selectedRangeDays, dc, fx, crypto, burn, privacy);
  renderDonutAndHeatmap(assetsOnly, assetsUSD, fx, privacy);
  const clsTotals = {};
  all.forEach(i => {
    const c = i.assetClass || 'Banking';
    const v = (Number(i.amount) || 0) / (fx[i.currency || 'USD'] || 1);
    clsTotals[c] = (clsTotals[c] || 0) + v;
  });
  document.getElementById('classBreakdown').innerHTML = Object.entries(clsTotals).map(([c, v]) => {
    const disp = convertFromUSD(v, dc, fx, crypto, burn);
    const pct = assetsUSD > 0 ? ((v / assetsUSD) * 100).toFixed(1) : '0.0';
    return `<div class="row"><span>${escapeHtml(c)} (${pct}%)</span><strong>${escapeHtml(fmt(disp, dc, privacy))}</strong></div>`;
  }).join('');
  renderDefiAudits(data.defiAudit, privacy);
}

function getDomainPattern(hostname) {
  const mode = document.getElementById('scopeMode')?.value || 'host';
  if (mode === 'wildcard') {
    const parts = hostname.split('.');
    if (parts.length >= 2) {
      const base = parts.slice(-2).join('.');
      return '*.' + base;
    }
  }
  return hostname;
}

async function ensureHostPermissionAndInject(tab) {
  if (!tab?.url || !tab.url.startsWith('https://')) {
    setStatus('Open an HTTPS bank, broker, or wallet tab first.', true);
    return null;
  }
  const url = new URL(tab.url);
  const host = url.hostname.toLowerCase();
  const pattern = getDomainPattern(host);
  const origin = `https://${pattern}/*`;
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) {
    setStatus('Site permission declined.', true);
    return null;
  }
  await chrome.runtime.sendMessage({ type: 'REGISTER_HOST', host: pattern });
  await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
  return pattern;
}

async function togglePrivacy() {
  const { privacyMode = false } = await chrome.storage.local.get(['privacyMode']);
  await chrome.storage.local.set({ privacyMode: !privacyMode });
  chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
  await render();
}

document.addEventListener('DOMContentLoaded', async () => {
  await render();
  chrome.runtime.sendMessage({ type: 'REFRESH_ALL', sessionSecret: sessionBinanceSecret }, async () => { await render(); });

  document.getElementById('unlockBtn').addEventListener('click', async () => {
    const pin = document.getElementById('unlockPinInput').value;
    const { pinHashObj, encryptedBinanceSecret } = await chrome.storage.local.get(['pinHashObj', 'encryptedBinanceSecret']);
    if (pinHashObj && await verifyPbkdf2Pin(pin, pinHashObj)) {
      sessionUnlocked = true;
      sessionPinHash = pinHashObj.hash;
      sessionBinanceSecret = null;
      document.getElementById('unlockPinInput').value = '';
      document.getElementById('lockMsg').textContent = '';
      await chrome.storage.local.set({ lastUnlockedAt: Date.now() });
      if (encryptedBinanceSecret) {
        try { sessionBinanceSecret = await decryptSecretWithPin(pin, encryptedBinanceSecret); } catch {
          await render();
          setStatus('Binance secret could not be unlocked. Replace it in Settings.', true);
          return;
        }
      }
      chrome.runtime.sendMessage({ type: 'REFRESH_ALL', sessionSecret: sessionBinanceSecret }, async () => { await render(); });
      await render();
    } else {
      document.getElementById('lockMsg').textContent = 'Incorrect PIN';
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
      e.preventDefault();
      togglePrivacy();
    }
  });

  document.getElementById('privacyBtn').addEventListener('click', togglePrivacy);
  document.getElementById('dismissOnboardBtn').addEventListener('click', async () => {
    await chrome.storage.local.set({ onboardingDismissed: true });
    render();
  });

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`panel-${btn.dataset.tab}`).classList.add('active');
    });
  });

  document.querySelectorAll('.range-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.range-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      selectedRangeDays = Number(btn.dataset.range);
      render();
    });
  });

  document.getElementById('currencySelect').addEventListener('change', async (e) => {
    await chrome.storage.local.set({ displayCurrency: e.target.value });
    render();
  });

  document.getElementById('refreshBtn').addEventListener('click', () => {
    setStatus('Scanning approved tabs & renewing live prices...');
    chrome.runtime.sendMessage({ type: 'REFRESH_ALL', sessionSecret: sessionBinanceSecret }, async (res) => {
      await render();
      setStatus(res?.marketStatus === 'live' ? 'Live prices & tabs synced' : 'Offline — showing last known data', res?.marketStatus !== 'live');
    });
  });

  document.getElementById('readTabBtn').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const host = await ensureHostPermissionAndInject(tab);
    if (!host) return;
    chrome.tabs.sendMessage(tab.id, { type: 'CAPTURE_PAGE' }, async (res) => {
      if (res?.ok) {
        setStatus(`Auto-read enabled & synced ${res.name}`);
        await render();
      } else {
        setStatus(res?.reason || 'Use "Pick Balance" to click the balance on this page.', true);
      }
    });
  });

  document.getElementById('pickBtn').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const host = await ensureHostPermissionAndInject(tab);
    if (!host) return;
    chrome.tabs.sendMessage(tab.id, { type: 'START_PICKER', scopePattern: host }, () => window.close());
  });

  document.getElementById('scanEvmBtn').addEventListener('click', () => {
    const addr = document.getElementById('evmAddressInput').value.trim();
    setStatus('Running single-batch RPC scan...');
    chrome.runtime.sendMessage({ type: 'SCAN_EVM_ADDRESS', address: addr }, async (res) => {
      if (res?.ok) { setStatus('On-chain DeFi & approval audit complete'); await render(); }
      else setStatus(res?.error || 'Scan failed', true);
    });
  });

  document.getElementById('watchedList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del-evm]');
    if (btn) chrome.runtime.sendMessage({ type: 'REMOVE_EVM_ADDRESS', address: btn.dataset.delEvm }, () => render());
  });

  document.getElementById('manualForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const assetClass = document.getElementById('mClass').value;
    const name = document.getElementById('mName').value.trim();
    const amount = parseFloat(document.getElementById('mAmount').value);
    const currency = document.getElementById('mCurr').value;
    const extra = document.getElementById('mExtra').value.trim();
    if (!name || isNaN(amount)) return;

    if (assetClass === 'Mutual Fund') {
      const { mfHoldings = [] } = await chrome.storage.local.get(['mfHoldings']);
      mfHoldings.push({ id: 'mf-' + Date.now(), name, schemeCode: extra, units: amount, amount: amount * 10, currency: 'INR', assetClass: 'Mutual Fund', updatedAt: Date.now(), mode: 'AMFI NAV' });
      await chrome.storage.local.set({ mfHoldings });
      chrome.runtime.sendMessage({ type: 'REFRESH_ALL' }, () => render());
    } else {
      const { manualItems = [] } = await chrome.storage.local.get(['manualItems']);
      const item = { id: 'm-' + Date.now(), name, amount, currency, assetClass, updatedAt: Date.now(), mode: 'Manual', change24h: 0 };
      if (assetClass === 'Liability' && extra) item.dueDate = extra;
      if (assetClass === 'Property & Vehicles' && extra && !isNaN(parseFloat(extra))) item.annualPct = parseFloat(extra);
      manualItems.push(item);
      await chrome.storage.local.set({ manualItems });
      chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
    }
    e.target.reset();
    render();
    setStatus(`Added ${name}`);
  });

  document.getElementById('accountsList').addEventListener('click', async (e) => {
    const accBtn = e.target.closest('[data-jump-accept]');
    if (accBtn) { chrome.runtime.sendMessage({ type: 'RESOLVE_JUMP', id: accBtn.dataset.jumpAccept, accept: true }, () => render()); return; }
    const rejBtn = e.target.closest('[data-jump-reject]');
    if (rejBtn) { chrome.runtime.sendMessage({ type: 'RESOLVE_JUMP', id: rejBtn.dataset.jumpReject, accept: false }, () => render()); return; }

    const delBtn = e.target.closest('[data-del]');
    if (delBtn) {
      if (delBtn.dataset.ismf) {
        const { mfHoldings = [] } = await chrome.storage.local.get(['mfHoldings']);
        await chrome.storage.local.set({ mfHoldings: mfHoldings.filter(i => i.id !== delBtn.dataset.del) });
      } else {
        const { manualItems = [] } = await chrome.storage.local.get(['manualItems']);
        await chrome.storage.local.set({ manualItems: manualItems.filter(i => i.id !== delBtn.dataset.del) });
      }
      chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' });
      render();
    }
  });

  document.getElementById('exportCsvBtn').addEventListener('click', async () => {
    const { sources = {}, manualItems = [], mfHoldings = [] } = await chrome.storage.local.get(['sources', 'manualItems', 'mfHoldings']);
    const rows = [['Name', 'AssetClass', 'Amount', 'Currency', 'Mode', 'UpdatedAt']];
    [...Object.values(sources), ...manualItems, ...mfHoldings].forEach(i => {
      rows.push([`"${String(i.name).replace(/"/g, '""')}"`, i.assetClass || 'Banking', i.amount, i.currency, i.mode || 'Manual', i.updatedAt ? new Date(i.updatedAt).toISOString() : '']);
    });
    const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vaultview_networth.csv';
    a.click();
    URL.revokeObjectURL(url);
    setStatus('CSV exported');
  });

  
  document.getElementById('exportTaxBtn').addEventListener('click', async () => {
    const { growwHoldings = [], mfHoldings = [], binanceHoldings = [], cryptoPrices = {} } = await chrome.storage.local.get(['growwHoldings', 'mfHoldings', 'binanceHoldings', 'cryptoPrices']);
    const rows = [['Name', 'AssetClass', 'Units', 'UnitPrice', 'Currency', 'TotalValue', '24hChange%']];
    growwHoldings.forEach(h => rows.push([`"${String(h.name).replace(/"/g, '""')}"`, 'Stocks/ETFs', h.qty || 1, h.unitPriceINR || h.valueINR, 'INR', h.valueINR, h.change24h || 0]));
    mfHoldings.forEach(m => rows.push([`"${String(m.name).replace(/"/g, '""')}"`, 'MutualFund', m.units, m.nav || '', 'INR', m.amount, m.change24h || 0]));
    binanceHoldings.forEach(b => { const p = cryptoPrices[b.asset] || b.lastPriceUSD || 0; rows.push([b.asset, 'Crypto', b.qty, p, 'USD', (b.qty * p).toFixed(2), 0]); });
    const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'vaultview_tax_holdings.csv'; a.click();
    URL.revokeObjectURL(url);
    setStatus('Tax & Holdings CSV exported');
  });

  document.getElementById('openOptionsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
});
