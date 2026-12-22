# Running the site

## Settings on the server

| Name | Needed | What it does |
|---|---|---|
| `SPARK_ACCESS_TOKEN` | Yes | BeachesMLS feed through Spark. Without it there are no listings. |
| `SESSION_SECRET` | Yes | Long random text that protects sign-ins. |
| `SITE_URL` | Yes | Public address, used in links, the sitemap and emails. |
| `DATA_DIR` | Yes | Folder on a permanent disk. All client records live here. |
| `SITE_LIVE` | At launch | `1` removes the demo label and lets search engines in. |
| `AGE55_FIELD`, `AGE55_VERIFIED_VALUE`, `AGE55_UNVERIFIED_VALUE` | No | Use only if the automatic lookup of the 55+ field is wrong. |
| `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` | No | Codes from Search Console and Bing Webmaster Tools. |
| `INDEXNOW_KEY` | No | 8 to 128 letters and numbers. Changed pages are announced to Bing and others. |
| `GOOGLE_MAPS_3D_API_KEY` | No | For the optional 3D community view. |
| `STORE_BACKUP_INTERVAL_MS`, `STORE_BACKUP_KEEP` | No | How often a backup is taken, and how many are kept. |

Keep real values out of the code and out of email.

## Client records need a permanent disk

Leads, client accounts, favorites and settings are saved in `store.json` inside `DATA_DIR`, with rotating backups beside it. On a free hosting plan that folder is erased on every restart. `render.persistent.yaml` is a starting point for a paid plan with a disk.

## First start

1. Open `/admin` and create the owner's user name and password.
2. In Configuration, put in the real brokerage name, phone, license line and logo.
3. Turn features on one at a time, testing each.

## Features

On at the start: client accounts with favorites and saved searches, sign-up after two listings, Marina the guided helper, live chat, contact form, home value form, articles.

Off until set up:

| Switch | Set this up first |
|---|---|
| Email notifications | Mail server details, then send a test |
| Saved-search alerts | Email working and `SITE_URL` correct |
| Campaigns | Email working, and the exact text approved |
| Text alerts | A funded Twilio account |
| CRM webhook | Address and secret, tested with a sample lead |
| Lead distribution | Agent list with areas |
| Recently sold | Written approval from BeachesMLS |
| Open houses, agent pages | Real open houses, real agents |
| Meta and Google tags | IDs, and an updated privacy page |
| Social sign-in | Not built yet |

## Getting prospects out

An owner can download the full record as JSON from the back end: contact details, favorites, searches, viewed homes, messages, notes and permissions. Agents can't.

## Tests

None of them contact the live feed.

```bash
for f in scripts/smoke-test.js scripts/backend-audit-test.js scripts/test-*.js; do node "$f" >/dev/null 2>&1 && echo "ok     $f" || echo "FAILED $f"; done
```

## Correcting text after launch

A running site keeps its own copy of the guides, pages and articles. After changing files in `content/`, run `node scripts/seed-fingerprints.js <old git commit>` and commit the file it writes. The next start updates text nobody has edited in the back end and leaves edited text alone.
