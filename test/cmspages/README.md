# Browser tests for CmsPages

Tests for CmsPages with a lot of client script (currently `system/lunucos`) in a real browser,
on desktop (mouse) and on an emulated phone (touch: tap, swipe, long press).

```bash
npm i -D playwright && npx playwright install chromium   # once, playwright is not a dependency of lunuc
npm run test:cmspages                                  # all specs
npm run test:cmspages -- --only trash                  # tests whose name contains "trash"
npm run test:cmspages -- --headed                      # visible browser
npm run test:cmspages -- --screenshots /tmp/shots      # a screenshot after every test
```

How it works

- The page files are read from `dbscripts/cmspages/<slug>/` (the local mirror of the database), so the tests
  check what you are about to import.
- `harness/entry.js` renders the page with React like JsonDom (template evaluation, `$for`/`$is`, events,
  `on(...)`, `forceUpdate`, the css preprocessor). Embedded `Cms` components are stubs.
- Graphql calls of the generic types (`query`, `create`, `update`, `delete`) go to an in-memory database
  (`window.CMSPAGE.db`) that supports the filters used by the pages. `window.__calls` logs every call,
  `setKeyValue` and `history.push`.
- The harness is bundled with the project's webpack into the temp folder on every run (about 1 second).

Writing tests: see `specs/lunucos.e2e.mjs`. A spec exports `{slug, fixture, tests}`; every test gets `t` with
`page`, `assert`, `calls()`, `scope(fn)`, `box()`, `center()`, `drag()`, `touch()`, `longPress()`, `open(fixture)`.
A test fails on any uncaught error in the page.
