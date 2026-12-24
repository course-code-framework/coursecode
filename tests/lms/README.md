# Tests in real LMSs

These tests install an LMS, import a course package, take the course in Chrome, and compare the LMS's own
database records with what the learner did. The `LMS Tests` workflow runs them; they aren't part of `npm test`.

| LMS | Format | Notes |
|-----|--------|-------|
| Moodle 5.3 | SCORM 1.2 | Twice: default settings, and SCORM 1.2 standard mode (4,096-character `suspend_data`). Moodle doesn't support SCORM 2004. |
| ILIAS 11 | SCORM 2004 4th Edition | Has a known problem, see below |

## Run them

You need Docker, Chrome, and port 80 free. `CHROME_PATH` selects another browser.

```bash
node tests/lms/build-course.js scorm1.2     # or scorm2004
tests/lms/moodle/install.sh                 # or tests/lms/ilias/install.sh
LMS=moodle npm run test:lms                 # or LMS=ilias
docker compose --file tests/lms/moodle/compose.yml down --volumes
```

| Variable | Purpose |
|----------|---------|
| `MOODLE_SCORM_STANDARD=1` | Installs Moodle in SCORM 1.2 standard mode |
| `LMS_COURSE_ZIP` | Tests this package instead, such as a cloud proxy zip of the same course |
| `LMS_COURSE_EXAM_LAST_ZIP` | The same, for the course that ends with the exam |
| `LMS_COURSE_NO_ASSESSMENT_ZIP` | The same, for the course without an exam |

Screenshots, the browser log and the packages of failed tests are in `tests/lms/.work`, and in the artifacts of the
workflow run.

## Known problem

One ILIAS test is marked `it.fails`: "keeps a pass when the learner opens the course again". Complete & Exit reports a
normal exit, which ends a SCORM 2004 attempt. ILIAS then starts the next visit from nothing, so a learner who only looks
at a passed course goes back to "in progress". When the course no longer does this, the test turns red: set
`keepsFinishedAttempt` in `lib/ilias.js` to `true`.

## Layout

| Path | Purpose |
|------|---------|
| `course/` | The test course |
| `build-course.js` | Builds the course into three packages: `exam`, `exam-last` and `no-assessment` |
| `<lms>/install.sh`, `<lms>/compose.yml` | Installs the LMS at `http://lms.test`, with pinned versions |
| `<lms>/cli/` | PHP scripts that run inside the LMS: add a learner, import a zip, read the records |
| `lib/<lms>.js` | Adapter: `importPackage`, `addLearner`, `login`, `launch`, `leaveByLink`, `records` |
| `lib/course.js` | Takes the course with real clicks and keys, in whichever frame it runs |
| `lib/expected.js` | What each format should hold for the course |
| `scorm.lms.test.js` | The scenarios |

cmi5 is tested apart, in `cmi5/`. To add an LMS, write its `install.sh`, `cli/` and adapter, and add it to `lms` in `scorm.lms.test.js` and to the
matrix in `.github/workflows/lms-tests.yml`. `records()` returns the same fields for every LMS.
