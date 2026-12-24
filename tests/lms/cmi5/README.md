# cmi5 tests with a real player and LRS

These tests import cmi5 packages into [ADL's CATAPULT player](https://github.com/adlnet/CATAPULT), take the course in Chrome as a learner would, and compare what the [LRS](https://github.com/yetanalytics/lrsql) stored and what the player recorded with the cmi5 specification.

## Run

On GitHub: **Actions > cmi5 LMS Tests > Run workflow**. The workflow also runs every night, on pushes to `main`, and on pull requests that touch drivers, state, build or packaging. A failed run has an artifact with screenshots, statements, requests, console output and service logs for each failed test.

On your computer (needs Docker, Chrome, `zip` and `unzip`):

```bash
node tests/lms/cmi5/lib/services.mjs up      # The first time builds the player, which takes a few minutes
node tests/lms/cmi5/lib/build-packages.mjs
npm run test:lms:cmi5
node tests/lms/cmi5/lib/services.mjs down
```

Run one test with `npm run test:lms:cmi5 -- -t "crashed browser"`.

## Test another package

Set `CMI5_SCORED_ZIP` or `CMI5_SIMPLE_ZIP` to a package made from `courses/scored` or `courses/simple`, for example one from a cloud host. The workflow has the same inputs as URLs.

## Parts

| Part | Files |
|------|-------|
| Start the services | `services/docker-compose.yml`, `lib/services.mjs` |
| Build and import a package | `lib/build-packages.mjs`, `lib/packages.mjs`, `lib/player.mjs` |
| Drive the course | `lib/browser.mjs` |
| Read the records | `lib/records.mjs` |
| cmi5 rules | `lib/cmi5-rules.mjs` |
| All together, per learner | `lib/learner.mjs` |

```
browser -> edge -> CATAPULT player -> gate -> LRS
```

`edge` and `gate` are the same small proxy (`services/recorder.mjs`). It records every request, and can refuse, hold or lose the answer to outcome statements for one learner.

## Checks in every test

`learner.record()` fails if the player refused any request. The CATAPULT content test suite calls a package non-conformant for the same refusals. It then checks rules the player doesn't enforce, such as statement order, categories, durations and times (`lib/cmi5-rules.mjs`). A test that expects a refusal, during an outage for example, says so with `learner.expectRefused`.
