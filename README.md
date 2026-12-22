# Second Shore Realty: a 55+ home search

A demonstration real estate site for a **made-up** firm. It shows only homes inside 55+ communities. It covers five Florida counties: Palm Beach (86 communities), Broward (22), Miami-Dade (3), Martin (10) and St. Lucie (15). Each of the 136 communities has its own guide, and each county has its own section.

## See it on a computer

You need Node 20 or newer. The zip file already holds a finished build, so you can skip the first two commands and only run the last one.

```bash
npm install --prefix client --include=dev
```

```bash
npm run build
```

```bash
SESSION_SECRET=any-long-random-text node server.js
```

Then open http://localhost:3000. Guides, articles, client sign-up, favorites and the back end at `/admin` all work. Homes for sale appear only after the BeachesMLS token is added. The site never shows invented listings.

## Turn on the listings

1. Copy `.env.example` to `.env` and fill in `SPARK_ACCESS_TOKEN` and `SESSION_SECRET`.
2. Before showing the site to anyone, run:

```bash
node scripts/check-55-feed.js
```

It prints which 55+ field it found in the feed, how homes are being filtered, how many homes each city has, and a sample to check by eye.

## How the 55+ filter works

All of it is in `lib/age55.js`. Search, map, home page row, market numbers, sold homes, email alerts and direct links all go through it.

| What the MLS record says | Shown? |
|---|---|
| Verified 55+ housing | Yes |
| 55+, but not verified | Only if the community is on the checked list |
| Nothing | Only if the community is on the checked list |
| Not 55+ | No |

The checked list is `content/age55-communities.json`. The site looks the field up by itself. **Its exact name in the live feed has not been confirmed**, because the site was built without a token. If the lookup picks the wrong field, set `AGE55_FIELD`, `AGE55_VERIFIED_VALUE` and `AGE55_UNVERIFIED_VALUE`. If the feed has no usable field, the checked list does the work alone.

## Add a community

1. Confirm the age rule from the association, the builder or recorded documents. If you can't, leave it out.
2. Add it to `content/age55-communities.json`: its name, guide city, the mailing cities the MLS uses, and the spellings the MLS uses.
3. Add its guide to `content/communities-seed.json` under the same `slug`, or in the back end once the site is running.
4. Run `node scripts/test-age55.js`. It fails if a guide and the list disagree.

## Add a county

1. Add the county to `content/counties.json`. `feedName` must match the county name in the feed.
2. Add its cities and communities as above. Give each city guide `"county": "<slug>"`.
3. Build and run the tests.

## Before it goes live

The site is hidden from search engines and carries a demo label until `SITE_LIVE=1` is set. Before that:

- [ ] A Florida-licensed brokerage puts in its real name, address, phone, license numbers and logo. Everything there now is a placeholder.
- [ ] BeachesMLS approves the site for IDX display, including the 55+ only search and the middle-price figures.
- [ ] The feed check above has been run and reviewed.
- [ ] A Florida attorney reads the privacy, terms and fair housing pages.
- [ ] The site has a permanent disk for client records (see `RUNBOOK.md`).
- [ ] Email is set up and tested, so alerts and password resets are sent.
- [ ] `SITE_URL` is the real address.

More on running it: `RUNBOOK.md`.
