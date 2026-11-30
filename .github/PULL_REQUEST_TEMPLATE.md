## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## Which layer

- [ ] `core.mjs` — pure logic (state machine, trigger words, search, guard judgement)
- [ ] `index.js` — host wiring (tools, events, config)
- [ ] `locale/` or `icon.svg` — display metadata
- [ ] docs only

## Checks

- [ ] `node --check index.js && node --check core.mjs` passes
- [ ] `node test.mjs` passes
- [ ] I added or updated a test for the behaviour I changed
- [ ] If this touches a tool schema or a config key, the README table is updated too
- [ ] No new runtime dependency, no network call, no cache on disk

## Notes for review

<!-- Anything a reviewer should know: trade-offs, alternatives you rejected, edge cases. -->
