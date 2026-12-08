(function () {
  if (window.__vaultViewInjected) return;
  window.__vaultViewInjected = true;

  function detectInstitution() {
    const host = window.location.hostname.toLowerCase();
    if (host.includes('hsbc')) return { id: 'hsbc', name: 'HSBC', currency: 'HKD', assetClass: 'Banking' };
    if (host.includes('hangseng')) return { id: 'hangseng', name: 'Hang Seng Bank', currency: 'HKD', assetClass: 'Banking' };
    if (host.includes('icici')) return { id: 'icici', name: 'ICICI Bank', currency: 'INR', assetClass: 'Banking' };
    if (host.includes('niumforex.eftapme.com')) return { id: 'nium', name: 'Nium Forex', currency: 'INR', assetClass: 'Banking' };
    if (host.includes('groww.in')) return { id: 'groww', name: 'Groww Portfolio', currency: 'INR', assetClass: 'Stocks & ETFs' };
    if (host.includes('coinbase.com')) return { id: 'coinbase', name: 'Coinbase', currency: 'USD', assetClass: 'Crypto' };
    if (host.includes('binance.com')) return { id: 'binance', name: 'Binance Wallet', currency: 'USD', assetClass: 'Crypto' };
    const cleanName = host.replace(/^www\./, '').split('.')[0];
    return { id: 'site-' + host.replace(/[^a-z0-9]/g, '-'), name: cleanName.charAt(0).toUpperCase() + cleanName.slice(1), currency: 'USD', assetClass: 'Banking' };
  }

  function parseCurrencyNumber(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/[^\d.,-]/g, '').replace(/,/g, '');
    const num = parseFloat(cleaned);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }

  function detectCurrencyInText(text, fallback = 'USD') {
    if (!text) return fallback;
    const upper = text.toUpperCase();
    if (upper.includes('HK$') || upper.includes('HKD')) return 'HKD';
    if (text.includes('₹') || upper.includes('INR')) return 'INR';
    if (upper.includes('SGD') || upper.includes('S$')) return 'SGD';
    if (text.includes('€') || upper.includes('EUR')) return 'EUR';
    if (text.includes('£') || upper.includes('GBP')) return 'GBP';
    if (upper.includes('AUD') || upper.includes('A$')) return 'AUD';
    if (upper.includes('CAD') || upper.includes('C$')) return 'CAD';
    if (text.includes('¥') || upper.includes('JPY')) return 'JPY';
    if (text.includes('$') || upper.includes('USD')) return 'USD';
    return fallback;
  }

  function buildCssSelector(el) {
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) return `#${el.id}`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      let sel = cur.tagName.toLowerCase();
      if (cur.className && typeof cur.className === 'string') {
        const cls = cur.className.trim().split(/\s+/).filter(c => /^[a-zA-Z][\w-]*$/.test(c)).slice(0, 2);
        if (cls.length) sel += '.' + cls.join('.');
      }
      parts.unshift(sel);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function findSuggestedElements() {
    const keywords = ['balance', 'portfolio', 'total', 'available', 'net worth', 'assets', 'value'];
    const candidates = [];
    const seen = new Set();
    const els = document.querySelectorAll('span, div, strong, p, h1, h2, h3, td');
    for (const el of els) {
      if (el.children.length > 2) continue;
      const txt = (el.innerText || '').trim();
      if (!txt || txt.length > 36) continue;
      const hasNum = /(?:HK\$|₹|\$|€|£|USD|HKD|INR|SGD)\s*[\d,]+(?:\.\d{2})?|[\d,]+\.\d{2}\s*(?:HKD|USD|INR|SGD|EUR|GBP)/i.test(txt);
      if (!hasNum) continue;
      const ctx = (el.parentElement?.innerText || '').toLowerCase();
      if (keywords.some(k => ctx.includes(k))) {
        const val = parseCurrencyNumber(txt);
        if (val !== null && val > 0 && !seen.has(txt)) {
          seen.add(txt);
          candidates.push({ el, text: txt, val, selector: buildCssSelector(el) });
          if (candidates.length >= 3) break;
        }
      }
    }
    return candidates;
  }

  async function scanPickedSelectors(host, inst) {
    const { customSelectors = {} } = await chrome.storage.local.get(['customSelectors']);
    const picks = customSelectors[host];
    if (!Array.isArray(picks) || !picks.length) return [];

    const saved = [];
    for (const pick of picks) {
      const el = document.querySelector(pick.selector);
      const raw = el?.innerText || el?.textContent || '';
      const val = parseCurrencyNumber(raw);
      if (val !== null) {
        const curr = detectCurrencyInText(raw, inst.currency);
        saved.push({
          id: `${inst.id}-${pick.id}`,
          name: `${inst.name} · ${pick.label}`,
          amount: val,
          currency: curr,
          assetClass: inst.assetClass,
          host,
          updatedAt: Date.now(),
          mode: 'Auto Picked'
        });
      }
    }
    return saved;
  }

  async function extractDefaultBalance(inst) {
    const bodyText = document.body?.innerText || '';
    if (!bodyText || bodyText.length < 10) return null;

    if (inst.id === 'icici') {
      const m = bodyText.match(/PORTFOLIO\s+VALUE[\s\S]{0,200}?₹\s*([\d,]+(?:\.\d{1,2})?)/i)
             || bodyText.match(/ACCOUNTS[\s\S]{0,120}?₹\s*([\d,]+(?:\.\d{1,2})?)/i);
      if (m) { const val = parseCurrencyNumber(m[1]); if (val !== null) return { amount: val, currency: 'INR' }; }
    }
    if (inst.id === 'hsbc' || inst.id === 'hangseng') {
      const matches = [...bodyText.matchAll(/(?:([\d,]+\.\d{2})\s*(HKD|USD|GBP|EUR|SGD)|(?:HKD|HK\$)\s*([\d,]+\.\d{2}))/gi)];
      for (const m of matches) {
        const val = parseCurrencyNumber(m[1] || m[3]);
        const curr = (m[2] || 'HKD').toUpperCase();
        if (val !== null && val > 0) return { amount: val, currency: curr };
      }
    }
    if (inst.id === 'nium') {
      const labeled = bodyText.match(/(?:Available\s*Balance|Total\s*Balance|Wallet\s*Balance|Balance)[\s\S]{0,120}?(USD|HKD|INR|SGD|EUR|GBP|AUD|CAD|₹|HK\$|\$|€|£)\s*([\d,]+\.\d{2})/i)
                   || bodyText.match(/([\d,]+\.\d{2})\s*(USD|HKD|INR|SGD|EUR|GBP|AUD|CAD)/i);
      if (labeled) {
        const curr = detectCurrencyInText(labeled[1] || labeled[2] || 'INR', 'INR');
        const val = parseCurrencyNumber(labeled[2] || labeled[1]);
        if (val !== null && val > 0) return { amount: val, currency: curr };
      }
    }
    if (inst.id === 'groww') {
      const m = bodyText.match(/(?:Current\s*Value|Total\s*Value|Current|Portfolio)[\s\S]{0,120}?₹\s*([\d,]+(?:\.\d{1,2})?)/i);
      if (m) { const val = parseCurrencyNumber(m[1]); if (val !== null) return { amount: val, currency: 'INR' }; }
    }
    if (inst.id === 'coinbase' || inst.id === 'binance') {
      const m = bodyText.match(/(?:My\s*Balance|Estimated\s*Balance|Total\s*Balance|Portfolio\s*Balance)[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/i);
      if (m) { const val = parseCurrencyNumber(m[1]); if (val !== null) return { amount: val, currency: 'USD' }; }
    }
    return null;
  }

  let lastSigMap = {};
  async function scanAndSave() {
    const host = window.location.hostname.toLowerCase();
    const inst = detectInstitution();
    if (!inst) return { ok: false, reason: 'Unsupported site' };

    const pickedResults = await scanPickedSelectors(host, inst);
    if (pickedResults.length) {
      for (const item of pickedResults) {
        const sig = `${item.id}:${item.amount}:${item.currency}`;
        if (lastSigMap[item.id] !== sig) {
          lastSigMap[item.id] = sig;
          try { await chrome.runtime.sendMessage({ type: 'SAVE_SOURCE_BALANCE', payload: item }); } catch (e) {}
        }
      }
      return { ok: true, name: pickedResults[0].name, amount: pickedResults[0].amount, currency: pickedResults[0].currency };
    }

    const def = await extractDefaultBalance(inst);
    if (def) {
      const sig = `${inst.id}:${def.amount}:${def.currency}`;
      if (lastSigMap[inst.id] !== sig) {
        lastSigMap[inst.id] = sig;
        try {
          await chrome.runtime.sendMessage({
            type: 'SAVE_SOURCE_BALANCE',
            payload: { id: inst.id, name: inst.name, amount: def.amount, currency: def.currency, assetClass: inst.assetClass, host, updatedAt: Date.now(), mode: 'Auto Tab Sync' }
          });
        } catch (e) {}
      }
      return { ok: true, name: inst.name, amount: def.amount, currency: def.currency };
    }

    try { await chrome.runtime.sendMessage({ type: 'RECORD_DIAGNOSTIC', host, status: 'Failed', message: 'Balance element not found' }); } catch (e) {}
    return { ok: false, reason: 'Balance not detected — use "Pick Balance"' };
  }

  function startElementPicker(scopePattern = null) {
    if (document.getElementById('__vv_picker_banner')) return;
    const banner = document.createElement('div');
    banner.id = '__vv_picker_banner';
    Object.assign(banner.style, {
      position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)',
      zIndex: '2147483647', background: '#0f172a', color: '#f8fafc', border: '2px solid #10b981',
      padding: '8px 14px', borderRadius: '12px', fontFamily: 'sans-serif',
      fontSize: '12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', boxShadow: '0 8px 28px rgba(0,0,0,0.5)'
    });

    const labelText = document.createElement('span');
    labelText.textContent = 'Label:';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'Main';
    Object.assign(input.style, { background: '#020617', color: '#fff', border: '1px solid #334155', borderRadius: '6px', padding: '4px 8px', width: '90px', fontSize: '12px' });

    const hint = document.createElement('span');
    hint.textContent = 'Click balance on page (Esc cancels)';
    hint.style.color = '#34d399';
    hint.style.fontWeight = '700';
    banner.append(labelText, input, hint);

    // Auto-Pick Suggestions
    const suggestions = findSuggestedElements();
    if (suggestions.length) {
      const sugLabel = document.createElement('span');
      sugLabel.textContent = 'Suggested:';
      sugLabel.style.color = '#94a3b8';
      banner.appendChild(sugLabel);
      suggestions.forEach(s => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.textContent = s.text;
        Object.assign(chip.style, { background: '#1e293b', color: '#34d399', border: '1px solid #10b981', borderRadius: '6px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer' });
        chip.addEventListener('click', (ev) => {
          ev.stopPropagation();
          savePickedTarget(s.el, s.selector);
        });
        banner.appendChild(chip);
      });
    }

    document.body.appendChild(banner);

    let lastHovered = null;
    function onMove(e) {
      if (banner.contains(e.target)) return;
      if (lastHovered) lastHovered.style.outline = '';
      lastHovered = e.target;
      lastHovered.style.outline = '2px solid #10b981';
    }
    function cleanup() {
      if (lastHovered) lastHovered.style.outline = '';
      banner.remove();
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
    }
    function onKey(e) { if (e.key === 'Escape') cleanup(); }

    async function savePickedTarget(target, customSel = null) {
      const label = (input.value || 'Main').trim();
      const selector = customSel || buildCssSelector(target);
      const raw = target.innerText || target.textContent || '';
      const val = parseCurrencyNumber(raw);
      cleanup();
      if (val !== null) {
        const host = window.location.hostname.toLowerCase();
        const inst = detectInstitution();
        const curr = detectCurrencyInText(raw, inst.currency);
        const pickId = label.toLowerCase().replace(/[^a-z0-9]/g, '-') || 'main';
        try {
          await chrome.runtime.sendMessage({ type: 'SAVE_PICKED_SELECTOR', host, pickId, label, selector, scopePattern: scopePattern || host });
          await chrome.runtime.sendMessage({
            type: 'SAVE_SOURCE_BALANCE',
            payload: { id: `${inst.id}-${pickId}`, name: `${inst.name} · ${label}`, amount: val, currency: curr, assetClass: inst.assetClass, host, updatedAt: Date.now(), mode: 'Auto Picked', force: true }
          });
        } catch (err) {}
      }
    }

    function onClick(e) {
      if (banner.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      savePickedTarget(e.target);
    }

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  }

  let throttleTimer = null;
  function scheduleAutoScan() {
    if (throttleTimer) return;
    throttleTimer = setTimeout(() => { throttleTimer = null; scanAndSave(); }, 2200);
  }

  setTimeout(scanAndSave, 1500);
  if (document.body) {
    const observer = new MutationObserver(scheduleAutoScan);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  window.addEventListener('hashchange', scheduleAutoScan);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleAutoScan();
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'CAPTURE_PAGE') { lastSigMap = {}; scanAndSave().then(sendResponse); return true; }
    if (msg.type === 'START_PICKER') { startElementPicker(msg.scopePattern); sendResponse({ ok: true }); return false; }
  });
})();
