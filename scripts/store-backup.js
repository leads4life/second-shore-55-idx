'use strict';
/* Store export / import / backup CLI.
 *
 *   node scripts/store-backup.js status
 *   node scripts/store-backup.js backup [label]
 *   node scripts/store-backup.js export <file.json>
 *   node scripts/store-backup.js verify <file.json>
 *   node scripts/store-backup.js import <file.json> --yes
 *   node scripts/store-backup.js restore <backup-name> --yes
 *
 * Honors DATA_DIR / STORE_FILE exactly like the server. Import and
 * restore always take a pre-change backup first and refuse to run
 * without --yes, and the incoming file must parse and carry the store
 * shape before anything is replaced. Stop the server before importing
 * into a live DATA_DIR, or its next write will win.
 */
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR, STORE_FILE, BACKUP_DIR, listBackups, backupStore, validateStore } = require('../lib/store');

function fail(msg) { console.error(msg); process.exit(1); }
function readCandidate(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { fail('Cannot read ' + file + ': ' + e.message); }
  let obj;
  try { obj = JSON.parse(raw); } catch (e) { fail(file + ' is not valid JSON: ' + e.message); }
  const problem = validateStore(obj);
  if (problem) fail(file + ' is not a store: ' + problem);
  return obj;
}
function describe(obj) {
  return {
    leads: Object.keys(obj.leads || {}).length,
    visitors: Object.keys(obj.visitors || {}).length,
    userAccounts: (obj.userAccounts || []).length,
    savedSearches: (obj.savedSearches || []).length,
    inquiries: (obj.inquiries || []).length,
    ownerSetUp: !!obj.agentAuth,
  };
}
function install(obj, label) {
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  const before = backupStore('pre-' + label);
  const tmp = STORE_FILE + '.import-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, STORE_FILE);
  console.log(JSON.stringify({ ok: true, installed: STORE_FILE, preChangeBackup: before, ...describe(obj) }, null, 1));
}

const [cmd, arg, ...rest] = process.argv.slice(2);
const yes = rest.includes('--yes') || arg === '--yes';
if (cmd === 'status') {
  let bytes = 0; try { bytes = fs.statSync(STORE_FILE).size; } catch { /* first run */ }
  console.log(JSON.stringify({ dataDir: DATA_DIR, dataDirFromEnv: !!process.env.DATA_DIR, storeFile: STORE_FILE, storeBytes: bytes, backupDir: BACKUP_DIR, backups: listBackups() }, null, 1));
} else if (cmd === 'backup') {
  const name = backupStore(arg || 'manual');
  if (!name) fail('No store file to back up yet (' + STORE_FILE + ')');
  console.log(JSON.stringify({ ok: true, backup: name }));
} else if (cmd === 'export') {
  if (!arg) fail('Usage: store-backup.js export <file.json>');
  const obj = readCandidate(STORE_FILE);
  fs.writeFileSync(arg, JSON.stringify(obj, null, 1), { mode: 0o600 });
  console.log(JSON.stringify({ ok: true, exported: arg, ...describe(obj) }, null, 1));
} else if (cmd === 'verify') {
  if (!arg) fail('Usage: store-backup.js verify <file.json>');
  console.log(JSON.stringify({ ok: true, file: arg, ...describe(readCandidate(arg)) }, null, 1));
} else if (cmd === 'import') {
  if (!arg || arg === '--yes') fail('Usage: store-backup.js import <file.json> --yes');
  if (!yes) fail('Refusing to replace ' + STORE_FILE + ' without --yes. A pre-change backup is taken first either way.');
  install(readCandidate(arg), 'import');
} else if (cmd === 'restore') {
  if (!arg || arg === '--yes') fail('Usage: store-backup.js restore <backup-name> --yes  (see: status)');
  if (!yes) fail('Refusing to restore over ' + STORE_FILE + ' without --yes.');
  install(readCandidate(path.join(BACKUP_DIR, path.basename(arg))), 'restore');
} else {
  fail('Commands: status | backup [label] | export <file> | verify <file> | import <file> --yes | restore <backup-name> --yes');
}
