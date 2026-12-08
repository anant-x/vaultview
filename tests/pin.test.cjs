const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { webcrypto } = require('node:crypto');

const globals = {
  crypto: webcrypto,
  TextEncoder,
  TextDecoder,
  btoa,
  atob,
  document: { addEventListener() {} },
};
const options = vm.createContext(globals);
const popup = vm.createContext({ ...globals });
for (const [file, context] of [['options.js', options], ['popup.js', popup]]) {
  vm.runInContext(fs.readFileSync(new URL('../' + file, 'file://' + __filename), 'utf8'), context);
}

test('adding a PIN migrates an existing plaintext secret to encrypted storage', async () => {
  const result = await options.planPinUpdate({ binanceSecret: 'test-secret' }, 'first-pin', '', '');
  assert.equal(result.binanceSecret, null);
  assert.equal(await popup.decryptSecretWithPin('first-pin', result.encryptedBinanceSecret), 'test-secret');
});

test('changing or clearing a PIN preserves the existing secret', async () => {
  const initial = await options.planPinUpdate({}, 'first-pin', '', 'test-secret');
  const changed = await options.planPinUpdate(initial, 'second-pin', 'first-pin', '');
  assert.equal(changed.binanceSecret, null);
  assert.equal(await popup.decryptSecretWithPin('second-pin', changed.encryptedBinanceSecret), 'test-secret');
  const cleared = await options.planPinUpdate(changed, 'CLEAR', 'second-pin', '');
  assert.equal(cleared.pinHashObj, null);
  assert.equal(cleared.encryptedBinanceSecret, null);
  assert.equal(cleared.binanceSecret, 'test-secret');
});

test('replacing a protected secret requires the current PIN and keeps it encrypted', async () => {
  const initial = await options.planPinUpdate({}, 'first-pin', '', 'test-secret');
  await assert.rejects(options.planPinUpdate(initial, '', '', 'replacement'), /current PIN/);
  await assert.rejects(options.planPinUpdate(initial, 'CLEAR', 'wrong-pin', ''), /current PIN/);
  const replaced = await options.planPinUpdate(initial, '', 'first-pin', 'replacement');
  assert.equal(replaced.binanceSecret, null);
  assert.equal(await popup.decryptSecretWithPin('first-pin', replaced.encryptedBinanceSecret), 'replacement');
});

test('saving unrelated preferences does not rewrite credentials', async () => {
  assert.equal(Object.keys(await options.planPinUpdate({ binanceSecret: 'unchanged' }, '', '', '')).length, 0);
});

test('an expired popup session clears the in-memory secret', async () => {
  const lockScreen = { style: {} };
  const mainApp = { style: {} };
  const context = vm.createContext({
    ...globals,
    clearTimeout() {},
    chrome: { storage: { local: { get: async () => ({ pinHashObj: { hash: 'current' }, lastUnlockedAt: 1, autoLockMinutes: 1 }) } } },
    document: { addEventListener() {}, getElementById: id => ({ lockScreen, mainApp }[id]) },
  });
  vm.runInContext(fs.readFileSync(new URL('../popup.js', 'file://' + __filename), 'utf8'), context);
  vm.runInContext("sessionUnlocked = true; sessionBinanceSecret = 'test-secret'; sessionPinHash = 'current';", context);
  await context.render();
  assert.equal(vm.runInContext('sessionBinanceSecret', context), null);
  assert.equal(lockScreen.style.display, 'block');
  assert.equal(mainApp.style.display, 'none');
});
