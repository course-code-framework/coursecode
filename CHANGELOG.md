# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.2] - 2026-12-24

### Fixed
- **Answers typed just before closing** are kept when a SCORM course runs through a proxy such as CourseCode Cloud's SCORM Proxy. The course now writes its newest state when the page is asked to close. Rebuild the course to get this.

## [0.6.1] - 2026-12-24

Courses are now tested in real Moodle and ILIAS sites and a real cmi5 player. Most fixes below come from those tests. Exported courses need a rebuild to get them.

### Fixed
**Proxy packages** (rebuild the course and re-upload every proxy package)
- **Packages now start:** The bundled `pipwerks.js` could not run in a browser, so the course never connected to the LMS.
- **Closing the window** keeps the last changes, the browser's Back button starts a new session, and no session ends without a status.
- **Course not loading:** The package offers "Try again", and calls wait up to 30 seconds for a slow LMS.

**LMS reporting**
- **A pass is kept when a finished course is reopened:** Complete & Exit ended the attempt in SCORM 2004, so an LMS such as ILIAS started the next visit from nothing and could replace the pass with incomplete. The course now stays resumable; Restart Course still starts over.
- **Resume after a crash:** If the browser crashed, lost power or was closed by the system, SCORM LMSs restarted the learner at the first slide although their progress was saved. The course now asks to resume from launch.
- **Unfinished courses in SCORM 2004** were recorded with completion "unknown" until the last slide. They are now "incomplete" from launch, as in SCORM 1.2.
- **True/false questions in SCORM 1.2** were reported with an empty ID, so LMSs rejected or misfiled them.
- **Practice questions with several answers:** Multi-select and fill-in answers were reported as raw JSON. They now use the format of their type, such as `mars[,]venus` (`mars,venus` in SCORM 1.2).
- **Several learner comments in SCORM 1.2** ran together in LMSs that append them, such as Moodle. Each now starts on a new line.
- **Completed and passed are kept** when a learner returns and the saved answers are missing, because they didn't fit in the LMS or the course was updated. Before, the last slide reported the course as incomplete.
- **Failed without an attempt:** Opening a required assessment on the last slide and leaving without submitting it no longer reports the learner as failed (all formats).
- **cmi5 without a mastery score:** When the LMS sends an empty `masteryScore`, the course's own passing score decides. Before, every score was reported as Passed, and a course without an assessment never reported Passed.
- **cmi5 comments** are no longer refused by the LMS because of their time format.
- **cmi5 over plain HTTP:** Closing the tab now ends the session and keeps the result.
- **cmi5 results are not sent twice** when the LMS stored a result but its answer was lost, or when the learner closed the tab right after finishing.
- **cmi5 when the tab closes:** Progress is saved before the session ends, so an LMS can't refuse it.
- **cmi5 reload and restart:** Reloading the page tells the learner to launch the course again. Restart Course returns to the LMS, and the next launch starts over; the failed attempt is reported first. Before, both ended in an initialization error.
- **cmi5 answers** are sent in order, and together after an exam instead of one request per question.
- **Course rating:** The completion dialog had a Check Answer button that reported the rating twice, and hid the fifth star.

## [0.6.0] - 2026-12-24

### Changed
- **Default passing score:** Assessments without a `passingScore` now need 70%, as documented. Before, any score passed. An explicit `passingScore: 0` still passes everyone.
- **Stricter lint:** `coursecode lint` now checks every assessment question and question bank, including `weight`, question types and duplicate IDs. Before, these checks were skipped whenever questions were found, so some courses may show errors for the first time.
- **`coursecode token --add`** refuses to replace a client's existing token. Add `--replace` to issue a new one.
- **Media uploads in the preview** go to `assets/video` and `assets/audio` instead of `assets/docs`. Existing files stay where they are.
- **cmi5 results:** Failed is sent when the session ends instead of right away, because a session may report only one result.

### Added
- **Learner comments in the LMS:** Comments are now reported in SCORM 1.2 (if the LMS supports them), SCORM 2004 and cmi5. LTI has no field for them. Proxy packages need a rebuild.
- **`slideVideoComplete`** completes when every video file on the slide has been watched, and lint checks it. YouTube and Vimeo videos don't count, because they don't report playback.

### Fixed
**Leaving and saving**
- **Exit in every layout:** Presentation, focused, article and mobile layouts offer an Exit control when no sidebar does.
- **Exit during an outage:** An LTI grade service or cmi5 record store that refuses results no longer traps the learner. The result is retried, the learner is told, and it is sent at the next launch.
- **Unsubmitted answers** are kept when the course closes, without being scored.
- **Error reports** still waiting are sent when the page closes.

**LMS reporting**
- **cmi5:** Failed is never sent after Passed, and each session with a new failed attempt reports it.
- **Numeric questions** with only a minimum or only a maximum are scored and reported correctly.

**Course content**
- **Reused media IDs:** Different audio or video files that share an ID no longer share progress. Changing the file under an ID starts its progress over.
- **Presentation layout:** On phones, controls no longer cover the slide. On larger screens, the narration player doesn't either.
- **Custom components and interactions** are no longer skipped because their file name contains `-base` or ends in `index.js`.

**Preview and command line**
- **Visual editing** always changes the element you clicked, or refuses and says why. Before, it could change another element when a slide had several templates. Changing an element's tag now works.
- **Reconnecting:** The preview page reconnects and reloads after a server restart, without losing unsaved edits. Rebuilds no longer reload the course while you type.
- **`/__lms/configure`** also applies to the preview page that is open.
- **`coursecode login`** keeps waiting through network failures until the code expires.
- **Exports and review panels** show the 70% default passing score, and treat empty numeric limits as missing.

## [0.5.0] - 2026-12-24

### Added
- **Assessment explanations:** Set `resultsDisplay.showExplanations: true` and give questions an `explanation` to show it under each question on the results screen. Questions without one use their `feedback.correct` / `feedback.incorrect` message. It's off by default. Explanations only appear in the per-question list (`showQuestions`), and a wrong answer's explanation only appears when `showIncorrectAnswers` is on, so they never reveal an answer you've chosen to hide. They're shown as plain text and nothing extra is saved to the LMS.
- **Drag-and-drop marks misplaced cards:** After Check Answer, practice drag-and-drop questions mark each card that's in the wrong zone with a ✗ icon, a dashed border and screen-reader text, alongside the score or your custom `feedback.incorrect` message. Moving or removing a card clears its mark and Reset clears them all. Assessment questions never show these marks, and scoring and what's saved to the LMS are unchanged.
- **Learner preview:** `coursecode preview --learner-preview` (also with `--export`, or `?learnerPreview=true` on the preview URL) enforces slide locks, `blockNavigation`, and engagement requirements as a learner would meet them, even with the authoring tools open, `environment.development.disableGating: true`, or `?skipGating=true`. The Skip Gating toggle is locked off and a "Learner preview" badge shows in the header. The default preview and LMS packages are unchanged.
- **Lint:** `coursecode lint` and the build warn when a `.checkbox-option` has no `<span class="checkbox-custom">` after its `<input type="checkbox">`, which leaves the option without a visible box or checked state.
- **`--color-on-secondary` token:** Text and icons on secondary-colored fills now use one foreground token. By default it is black or white, whichever reaches at least 4.5:1 against `--color-secondary`, for light and dark secondary colors and in dark mode. It applies to drag-and-drop and sequencing cards, step numbers, checkmarks, secondary buttons and badges, the filled tip callout, and secondary flip-card backs. `--color-secondary-text` remains as an alias.
- **Hero height tokens:** `--hero-min-height` and `--hero-split-min-height` set the hero's minimum height in `theme.css` or per hero.
- **Brand colors set once, with readable dark mode:** Set brand colors as `--brand-*` tokens on `:root` in `theme.css` (`--brand-blue`, `--brand-orange`, `--brand-charcoal`, and the other palette colors). In dark mode, blue, orange, and charcoal become lighter versions of the same hue that read on dark surfaces, instead of the framework's generic dark colors. Add `-dark-mode` or `-light-mode` (for example `--brand-blue-dark-mode: #8fb3ff`) for an exact value in one mode, without a special selector. Without `--brand-*` tokens, light and dark mode look as before. The derived colors need CSS relative colors (Chrome 119+, Firefox 128+, Safari 18+); older browsers use the framework's dark palette.
- **Dark blocks in `theme.css`:** `[data-theme="dark"] { ... }` now works the same as `:root[data-theme="dark"] { ... }`, in any order relative to `:root`. The build marks custom properties in these blocks `!important` so they win over the framework's dark tokens.
- **Preview config panel:** Theme Colors edits `--brand-*` on `:root` in `theme.css` (an existing `--palette-*` line on `:root` is updated in place), adds Charcoal, and reads and edits the file with a CSS parser, so commented-out examples and dark blocks are no longer picked up or changed.

### Changed
- **Assessment defaults:** Assessments that leave out `settings` now allow review and show progress, as documented.
- **`timeOnSlide` with `seconds`:** `seconds` is now enforced like `minSeconds`. Before, such a requirement passed at once.
- **Video captions:** `data-video-captions` now shows captions, with a CC button to turn them off.
- **Editing or resetting a checked practice answer:** Changing an answer after Check Answer makes it unchecked again: on the next visit it's restored without feedback, instead of being graded as if it had been submitted. Reset clears the saved answer, so the question comes back blank. Engagement progress isn't affected.
- **Practice after a correct answer:** An interaction the learner has answered correctly stays correct for engagement. Before, trying it again and getting it wrong could lock a slide with `requireCorrect` again.
- **Lint for framework development:** ESLint now reports undefined variables (`no-undef`).
- **Hero height:** The default hero minimum is now `clamp(16rem, 45vh, 30rem)` instead of `60vh` (`clamp(20rem, 55vh, 36rem)` instead of `70vh` for split heroes). Taller content still grows the hero.
- **Step numbers:** Step numbers use a secondary-only gradient (`--gradient-secondary`) with `--color-on-secondary` text, so the number stays readable across the whole circle. Before, white text sat on a primary-to-secondary gradient.
- **Palette inputs:** `--palette-*` tokens are now resolved by the framework from the `--brand-*` inputs. A `:root { --palette-blue: ... }` in `theme.css` keeps working: the build treats it as `--brand-blue`, so it now also gets a derived dark-mode color instead of the framework's generic one. Read `var(--palette-*)` in custom CSS as before. CSS injected at runtime (for example a slide `<style>` tag) is not mapped, so set brand colors in `theme.css`.
- **Dark mode header:** In dark mode the header background and text both come from the dark theme (or both from a dark block in `theme.css`). Before, a light-mode `--header-bg` from `:root` stayed in dark mode next to the dark theme's light text. Light mode and no-customization headers are unchanged.

### Fixed
- **Custom feedback in multiple choice and drag-and-drop:** Practice multiple-choice (single and multi-select) and drag-and-drop questions now show your `feedback.correct` / `feedback.incorrect` messages after Check Answer, as the guide already described, instead of always using the built-in messages. Without `feedback`, the messages are unchanged.
- **Header logo path:** `branding.logo` now accepts course-relative paths such as `assets/images/logo.svg`, the same form slide assets use. `./course/assets/...` keeps working. Unsafe values (absolute or protocol-relative URLs, other URL schemes, `..` segments, backslashes, files outside `course/assets/`) are rejected, and lint reports them and missing logo files as errors. A logo that fails to load is removed with a warning instead of showing a broken image, and inlined SVG logos have scripts, event handlers, and external links stripped. The header course title is now set as text.
- **Article header theming:** `--header-bg` and `--header-text` set in `theme.css` `:root` now apply to the article layout's header in light mode (dark mode: see Dark mode header). Before, the layout replaced them on the header element. Defaults are unchanged in every layout. `data-header-style="solid"` and `"dark"` now take effect in the article layout as well.
- **Dark mode contrast on secondary fills:** Drag items, sequence items, and secondary buttons no longer render light text on the orange secondary color in dark mode.
- Dark mode no longer uses a course's light-mode surface, text, or header colors from `:root` (for example a cream `--bg-page`); brand colors get a derived dark counterpart instead (see Added). The checkbox example includes the visible box.
- **Assessments could reveal numeric answers:** Pressing Enter in a numeric question showed the expected answer during an assessment, and the input's `min`/`max` attributes exposed the accepted range. Enter now does nothing in an assessment. In practice it works like Check Answer, so the result also counts for engagement and is sent to the LMS (before, it wasn't).
- **Unchecked answers are kept:** Matching, drag-and-drop, sequencing, and hotspot answers, and multiple-choice answers chosen with Enter or Space, are now restored when the learner leaves the slide before checking, like other question types.
- **`allInteractionsComplete`:** Finished slides no longer lock again, and unfinished ones no longer unlock, depending on how many interactions the current slide has.
- **LMS records:** Sequencing questions are reported as `sequencing`, and likert questions with one statement as `likert`, with their correct answer; both were reported as `other` without one. Likert questions with several statements stay `other`, which keeps every answer. Hotspot records include the prompt and correct regions, inline fill-in records include their sentence, and auto-checked true/false questions are now recorded and emit `interaction-checked`.
- **Matching:** Check Answer and Reset work with the keyboard. Questions where items share a match text, or where a match contains HTML or entities, can be answered correctly. A new match made just after a wrong check is no longer removed. `feedbackMode: 'immediate'` questions now complete, so they count for engagement and are sent to the LMS. Screen readers hear which items are paired.
- **Fill-in:** An empty blank is no longer accepted as a typo of a short answer. Answers containing quotes, HTML, or `$` are restored as typed.
- **Numeric:** Values exactly on the tolerance are accepted (1.1 for 1 ± 0.1). Units are separated from the number in feedback ("4 items").
- **True/false:** With `autoCheck`, choosing the other answer within two seconds of a wrong one no longer clears it. The wrong option doesn't stay marked after a new check.
- **Likert:** Check Answer with nothing selected asks for an answer instead of thanking the learner and counting as complete. The score only counts statements that have a correct answer.
- **Drag-and-drop:** The remove button on a placed card works with Enter and Space.
- **Assessment results and review:** Results list the correct order for sequencing, the zone of each drag-and-drop item, one-sided numeric ranges, and likert labels when scale values are numbers. The review list no longer breaks when a prompt contains HTML, and shows the sentence for inline fill-in questions. The intro screen shows the passing score set by the LMS (cmi5 mastery score) when there is one.
- **Tabs:** The last open tab is restored on required slides when the learner returns.
- **Timeline and flip cards:** Links, buttons, and fields inside a timeline event or flip card work instead of toggling it. Sequential timelines keep viewed events unlocked on revisit.
- **Keyboard and screen readers:** Dropdowns open with the arrow keys, close with Escape from the trigger, and expose the selected item. Off-screen carousel slides are out of the Tab order. Focus stays inside modals opened with `hideCloseButton`. Sequencing announces an item's new position after a keyboard move.
- **Interaction configuration errors** name the interaction and the invalid property instead of failing with "type is not defined".
- **Cloudflare channel relay example:** `cloudflare-channel-relay.js` failed on every listener connection. If you deployed it, deploy the updated file.
- **Preview content panel** can be resized again.

**LMS reporting and saving**
- **SCORM 1.2 courses marked complete too early:** An LMS could mark a course complete when a learner opened it and left. The course now reports `incomplete` at launch.
- **SCORM 2004 launches:** Externally hosted courses start for first-time learners on LMSs that report unset values as errors, and courses open when an earlier session saved no progress.
- **Progress on reload and Back:** Reloading an externally hosted course in its first session no longer resets progress. Going back to a finished session with the browser's Back button no longer continues in a session that can't save.
- **Strict LMSs:** Survey answers, long prompts, and long SCORM 1.2 responses are recorded instead of rejected (SCORM 1.2 responses are cut to its 255-character limit). Numeric answer ranges use the correct `min[:]max` format.
- **Closing the course:** LTI grades are no longer lost when the learner closes the course while one is being sent. Exiting retries the save after a short network failure. Queued learning data reaches endpoints on other domains when the page closes, and a backlog after an outage is sent in batches of 100 records.
- **cmi5:** Slide records show the right slide and time.
- **Error reporting:** Errors raised while another report is being sent are now reported too.
- **Proxy packages** finish the LMS session on close if the first attempt failed. This needs a rebuilt package.
- **Example channel relay:** One stalled listener no longer blocks the others.

**Navigation and completion**
- **Next and Previous:** Next works on slides with `nextTarget` or `exitTarget`. Previous is disabled when there's nothing before the slide, and enabled when `previousTarget` is set. The course starts on the first slide in the learner's sequence.
- **`navigation.sequence.insert`** now moves the slide to the documented place in the Next/Previous order. It was ignored before.
- **Gating:** The menu unlocks as soon as the required content is complete. `timeOnSlide` gates count the current visit and open by themselves. The `flag` type is accepted, and `objectiveStatus` checks both `completion_status` and `success_status` when both are set.
- **Completion:** An assessment on the last slide completes the course right away. Conditional assessments that aren't in the learner's path no longer block completion. Complete & Exit and Exit can be tried again after a failure, and a rating is recorded once.
- **Exiting:** Email and phone links work without ending the session, Restart no longer triggers a "Leave site?" warning, and leaving partway shows "Session Closed".
- **Messages:** Startup errors show what went wrong, and learners are told when their progress can't be saved. Error notifications stay until dismissed.
- **Menu and sidebar:** Labels can contain quotes and `<`, nested sections stay open, document gallery downloads work, and a closed sidebar can't be reached with the keyboard. The presentation layout with a sidebar has Exit and settings. Shortcut hints for keys that did nothing are gone.

**Assessments and engagement**
- Minimal assessment configurations no longer crash. Remedial returns respect the attempt limit, `remedialSlideId` works again, and an assessment can't be submitted twice.
- Engagement progress never shows 100% while the slide is locked, and it handles `mode: 'any'`. The slide's `message` is shown.
- Every tab group and accordion on a slide counts toward `viewAllTabs` and `viewAllPanels`, and each tab group restores its own open tab.
- `viewAllModals` counts only modals with a `data-modal-id`. `viewAllLightboxes` works.

**Audio, video, and components**
- **Narration:** Audio, video, and modal requirements complete with the documented markup, without extra `data-…-required` attributes. Play retries narration that failed to load. Seeking while paused updates the progress bar, and leaving before the media loads keeps the saved position.
- **Several players on one slide** no longer disable each other. Play and mute work after opening several audio modals.
- **Video:** The mute button shows its state, fullscreen works on iPhone, videos that can't load report an error, and YouTube and Vimeo embeds have an accessible name.
- **Portable HTML:** Audio, video, lightboxes, and embeds work in single-file exports.
- **Modals and lightboxes:** They open without waiting for narration, can be opened from one another, and keep and return focus. Body text can start with `#`.
- **Accordions, tooltips, and hotspots:** Interactions inside short-form accordions work, collapse panels don't cut off content, tooltips keep their descriptions, and viewed hotspots stay marked.
- **Conditional content** updates immediately and hides correctly with reduced motion.

**Preview**
- **Visual editing changes only what you edited.** Saving text, tags, questions, or Config settings could land on the wrong element or rewrite unrelated code, comments, functions, and line endings. Values computed in code are refused with a message instead of being damaged. Failed saves always show a message, and leaving Edit Mode saves the text you were typing.
- **Interactions and Config panels** can edit every question type, including question banks and multi-select questions, and save valid scoring, gating, objective, and engagement values.
- **Simulated LMS:** It follows SCORM, cmi5, and LTI more closely, including counts, statuses, and resuming after a live reload. The Debug panel shows objective scores, responses, xAPI verbs, and readable errors.
- **Startup:** The course loads once and remembers your Skip Gating choice. `?skipGating` and `?debug=true` work in the live preview.
- **Review and exported previews** show answer choices, assessments, tables, and full formatting, print correctly, and support LTI builds. Media can be seeked. After `preview --export`, the next build no longer fails lint on the exported files.
- **MCP tools** recover from failed starts and preview restarts without leaving browsers running.

**Command line**
- **PowerPoint import:** Imported courses open, preview, and build, keep the slide order, and use `--name`. Images are checked before anything is written.
- **Convert:** PDFs with percent signs convert, PowerPoint text keeps the order shown, files with the same name don't overwrite each other, and failures are reported.
- **Narration:** Text is read exactly as written, so some audio shows as out of date once. Regenerating one slide keeps the others, a dry run needs no API key, and environment variables take priority over `.env`.
- **Content export:** Tables, tabs, layout components, code, and question banks are included. JSON export respects `--no-answers`, `--no-feedback`, `--no-interactions`, and `--interactions-only`; before, answers were included anyway.
- **Create, new, clean, and upgrade:** Titles can contain `$`, names with punctuation work, `clean` keeps demo files you replaced, and `upgrade` works without a recorded version and never overwrites an earlier config backup.
- **Build and dev:** `build --no-zip` works (existing projects need `coursecode upgrade --configs`). `dev` reports failures. `dev` and `export html` work without a local install.
- **Cloud commands:** Clear messages for expired sessions, closed input, and folder names that can't be used. An expired session asks you to sign in again. A course deleted in Cloud can be deployed again, and GitHub-linked courses are stopped before the build starts.
- **Lint:** Fewer false errors, new checks for assessment settings, objectives, and gating, and a clear message when an assessment file has a syntax error. Custom icons appear in the catalog.

## [0.4.6] - 2026-12-02

### Fixed
- **`coursecode login` after Deny:** The browser sign-in fallback (used when Cloud has no device-code login) now stops as soon as you click Deny and says so, instead of waiting until the login times out.

## [0.4.5] - 2026-11-06

### Added
- **Workflow skills in every project:** `coursecode create` and `coursecode agent-setup` now copy the plugin's `outline`, `build-slides`, `review`, and `publish` skills into the project as `coursecode-outline`, `coursecode-build-slides`, `coursecode-review`, and `coursecode-publish`, in `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex, Cursor, VS Code). AI tools get the guided workflow without installing the plugin. Existing skill files are never overwritten, and `--plugin` skips them because the plugin provides the same skills.

### Changed
- **Getting started:** The README, User Guide, and plugin docs lead with one prompt to paste into any AI tool, which runs `npx coursecode@latest create .`. The Claude Code and Codex plugin is described as optional.
- **First-run guidance:** `coursecode create` now says to quit and restart an AI tool that is already open, so it loads the project's CourseCode tools, and the project `AGENTS.md` tells the AI what to say when the tools are missing.

## [0.4.4] - 2026-10-30

### Added
- **Node.js check at session start:** In Claude Code, the plugin now tells the AI when Node.js is missing or older than 22.15, so it can run the `setup` skill, which asks before installing anything. Before, the CourseCode tools just failed to appear, because the MCP server needs Node.js to start. The check prints nothing when Node.js is fine, and it isn't included in the Codex directory package.

### Changed
- **First-run guidance:** `coursecode create` now tells you to open the project in your AI tool and describe the course. Projects created through the plugin skip that step because the AI tool is already running.
- **README:** Quick Start leads with the Claude Code and Codex plugin, then the `npx` path.
- **New project tooling:** New projects use ESLint 10, and `create` no longer prints npm's audit and funding notices.
- **Package homepage:** The npm `homepage` points to coursecodeframework.com.

### Fixed
- **Commands that failed without a global install:** The commands `create` prints now use `npx coursecode`, so they work after `npx coursecode create`.
- **New course metadata:** New projects start at version `1.0.0` instead of `2.0.0` and no longer carry the template author's name. Their first package is named `<course>_v1.0.0_<format>.zip`.
- **`narration` help:** The command description lists all five text-to-speech providers instead of only ElevenLabs.

## [0.4.3] - 2026-10-29

### Added
- **MCP Registry listing:** `server.json` describes the CourseCode MCP server for the [MCP Registry](https://registry.modelcontextprotocol.io): the npm package `coursecode`, run locally over stdio with the `mcp` argument. `package.json` declares the matching `mcpName`.

## [0.4.2] - 2026-10-29

### Changed
- **Listings:** The npm description and keywords name Claude Code, Codex, and MCP. The Claude Code and Codex plugin manifests share one name (CourseCode Framework) and description, and the Codex listing describes what the plugin does instead of repeating the product boundary statement.
- **CourseCode Desktop is no longer promoted.** The README and user guide no longer mention it; build courses with Claude Code, Codex, or another MCP-capable AI tool. The README docs link points to coursecodeframework.com/docs.
- **Package file names:** The course title part of a package name is hyphenated, like project folders: `client-manager-course_v1.0.0_cmi5.zip` instead of `client_manager_course_v1.0.0_cmi5.zip`. Underscores still separate the version and format, so patterns such as `*_cmi5.zip` keep matching. Punctuation is dropped, and letters in any script are kept.
- **Node.js setup:** When Node.js is missing or too old, the plugin's `setup` skill offers to install it (Homebrew or the official installer on macOS, `winget` on Windows) and then asks the author to restart their AI tool, instead of only pointing to nodejs.org.

### Fixed
- **Duplicate tools with the plugin:** A project created through the Claude Code plugin had both the plugin's MCP server and its own `.mcp.json` server, so Claude Code listed every CourseCode tool twice. `create`, `init`, `import`, and `agent-setup` accept `--plugin`, which leaves out `.mcp.json` and keeps the Codex, Cursor, and VS Code settings. The plugin's `new-course` skill passes it, and the `setup` skill offers to remove a duplicate entry from existing projects.

## [0.4.1] - 2026-10-29

### Fixed
- **`coursecode create` folder names:** `coursecode create my-course` now creates `my-course/`, as the docs show, instead of `my_course/`. Titles with spaces or punctuation become hyphenated folder and package names, such as `safety-training-101`.

## [0.4.0] - 2026-10-29

### Added
- **Projects open ready in AI coding tools:** `coursecode create` writes MCP settings for Claude Code (`.mcp.json`), Codex (`.codex/config.toml`), Cursor (`.cursor/mcp.json`), and VS Code (`.vscode/mcp.json`), plus an `AGENTS.md` with the authoring workflow and a `CLAUDE.md` that imports it. The settings run the project's own CLI. Existing files are added to, never overwritten. `coursecode agent-setup` does the same for existing projects. The project `.gitignore` now keeps `.vscode/mcp.json`.
- **Codex plugin:** `plugin/` is now one plugin for Claude Code and Codex. Install it in Codex with `codex plugin marketplace add course-code-framework/coursecode`, then `codex plugin add coursecode@coursecode`. Both tools share the skills and the MCP launcher. `npm run plugin:pack` builds a Codex directory package with a bundled runtime; see `plugin/CODEX.md`.
- **`setup` skill:** checks Node.js, the CLI, and the MCP connection, and diagnoses missing tools.

### Changed
- **`coursecode mcp`** honors `COURSECODE_PROJECT_DIR`, hands off to the project's own `coursecode` dependency when run from a global or npx install, and, when started outside a project, switches to the workspace root the client reports through MCP roots.
- **Plugin launcher** passes its arguments through, so skills can run any CLI command with it, and uses a bundled runtime when a packaged plugin has one. When an AI tool starts it inside the plugin's install folder, it uses the session's working directory instead.
- **`publish` skill** checks Cloud sign-in with `whoami`, confirms what is being deployed, verifies the ZIP before reporting it, and never starts a checkout or upgrade.
- **MCP tool annotations** declare `readOnlyHint`, `destructiveHint`, and `openWorldHint` on every tool. Interaction, assessment, reset, screenshot, build, and narration are marked as writes; narration is marked open-world.
- **Docs:** The README, plugin README, and user guide lead with Claude Code, Codex, and other MCP-capable AI tools, and the user guide covers Codex setup. The plugin's listed author is Lakeside Labs LLC.

## [0.3.0] - 2026-10-28

### Added
- **Plugin API for custom interactions:** `CourseCode.interactionHelpers` exposes the helpers the built-in interactions use (Check Answer and Reset controls, feedback, engagement tracking, LMS reporting, and answer save/restore), so plugins in `course/interactions/` no longer need to import framework internals. The user guide's "Extending with Plugins" section documents the interaction and component contracts with complete examples.

### Changed
- **Docs:** The README and user guide lead with local build and export; CourseCode Cloud is described as an optional hosted service. The user guide's "Sharing and Deploying" section is now "Exporting and Sharing", ordered from LMS packages to Cloud.

### Fixed
- **Custom plugins in tooling:** `coursecode lint`, the MCP catalogs, and the preview's catalog now find custom interactions and components in the course project. They looked inside the installed package instead, so `coursecode lint` warned that every custom component was unknown.
- **Docs:** Corrected the plugin contract (it described an export the framework never loads), build ZIP location, canvas navigation, proxy build requirements, navigation and gating options, narration setup, and several framework guide paths.

## [0.2.0] - 2026-10-28

### Added
- **Claude Code plugin** (`plugin/`, listed by `.claude-plugin/marketplace.json`): bundles the MCP server with five skills (`new-course`, `outline`, `build-slides`, `review`, `publish`). Install with `claude plugin marketplace add course-code-framework/coursecode`, then `claude plugin install coursecode@coursecode`. No global CLI install is needed: the plugin runs the project's own `coursecode` dependency, or the matching published CLI through `npx` outside a project. The launcher reports an outdated Node.js version with install instructions.
- **No browser prerequisite for MCP runtime tools:** besides Chrome and Chromium, the headless browser now finds Edge (preinstalled on Windows) and Brave. With none installed, the first runtime tool call downloads the Chrome Headless Shell build that `puppeteer-core` is tested against (about 100 MB, once) into the shared Puppeteer cache (`~/.cache/puppeteer` or `PUPPETEER_CACHE_DIR`). `@puppeteer/browsers` is now a direct dependency.

- **MCP `coursecode_assessment` tool:** Starts, steps through, and submits graded assessments by pressing the same buttons a learner would, including the unanswered-questions dialog, and reports the view, available actions, and results. `coursecode_interact` answers the assessment question on screen (graded on submit), and `coursecode_state`/`coursecode_navigate` include the assessment state. Backed by new automation methods `getAssessmentState()`, `assessmentAction()` and `answerAssessmentQuestion()`.

### Fixed
- **MCP:** Runtime tools no longer drive another project's preview. Each preview server sends an `X-CourseCode-Course` id; the MCP connects only to the preview serving its own course, searching ports 4173–4188, so two projects can preview side by side (start the second with `coursecode preview --port 4174`). `coursecode mcp --port` still pins a single port. The headless browser re-checks the preview on every call and reattaches if it moved or was replaced.
- **MCP:** `coursecode_interact` rejects responses the interaction can't take instead of silently answering nothing: unknown multiple-choice values and fill-in blanks (the error lists the valid ones), sequencing orders that aren't a permutation of the items, and values the interaction drops. Fill-in responses accept bare blank IDs as documented. Checking an interaction with no response is an error rather than an empty result plus a "Failed to record interaction" warning. `listInteractions()` reports the specific interaction type and no longer marks untouched multiple-choice and fill-in questions as answered.
- **MCP:** The CLI run outside a course project (installed, `npx`, or a framework checkout used from another folder) no longer treats its bundled template as the author's course; the template fallback now applies only inside the framework checkout. It reports stage 0 with short instructions, so MCP clients that start the server in every session no longer get course instructions in unrelated folders. Stage 0 now recommends creating the project in the current folder (`coursecode create .`), which the MCP server can see.
- **MCP:** `coursecode_viewport` portrait breakpoints are now taller than wide (`mobile-portrait` 479×852, `tablet-portrait` 1023×1364); they were sized 16:9 landscape (479×269). The MCP server reports the package version instead of a hardcoded `2.0.0`, and the export-stage guidance points to `coursecode build` instead of a nonexistent `coursecode package` command.
- **Focus styling:** Callouts no longer draw a focus outline when navigation moves focus to a heading inside them, or when a control inside them is clicked with the mouse; the outline now shows only for keyboard focus on a control. MCP screenshots clear the navigation focus first, since automation has no pointer input and the browser otherwise draws it as keyboard focus.
- **CLI:** `coursecode create` now points to `coursecode preview` (the server at localhost:4173) instead of `coursecode dev`, which only runs a watch build, and `--start` starts the preview server.
- **Assessments:** Retake now works for randomized and question-bank assessments (it previously returned to the results screen), and reloading mid-retake resumes the attempt. Attempt limits, remedial gating and `allowRetake` are now honoured on resumed results (`allowRetake` defaults to `true`, as documented). Scores are rounded before threshold comparison, so 29/50 no longer fails a 58% pass mark, and the results display never contradicts pass/fail. Non-randomized assessments now store a short question-set signature (about 20 bytes of SCORM 1.2 suspend_data per assessment) so resume detects questions inserted, removed, reordered or retyped by a course update: answers are kept when questions were only appended, otherwise the in-progress attempt restarts cleanly (attempt counts and results kept) instead of scoring saved answers against different questions. Sessions saved before this change still resume.
- **Interactions:** Drag-drop and matching stay interactive after a question is re-shown or restored; moving an item between drop zones no longer duplicates it; distractor items no longer make drag-drop unwinnable and `maxItems` defaults to the zone's accepted count. Sequencing and likert no longer stack click handlers; sequencing uses a proper shuffle that never starts in the correct order. Multi-select shows every correct answer. Learner-typed text is escaped in fill-in and numeric results. Correct answers are no longer exposed through `data-correct` attributes, and hotspot regions no longer default to green/red styling by correctness.
- **Navigation:** `blockNavigation` is enforced for sidebar menu navigation. `?skipGating=true` and the stub-player bypass flag only work in preview/development contexts, never in LMS-launched production builds. A slide whose render throws no longer bricks resume or desyncs navigation state. Focus moves to the slide heading on navigation and to the question/results heading in assessments, with screen-reader announcements.
- **Engagement:** Time-on-slide no longer counts time between sessions; required audio and video can't be satisfied by scrubbing (video no longer counts as complete just because `ended` fired after a seek); time-progress events are throttled.
- **SCORM 1.2/2004:** Oversized suspend_data is trimmed in tiers (interaction history first) and an overflow never blocks committing status, score and location. Closing the window now commits and terminates. SCORM 2004 suspend_data uses an ASCII-safe `CC04:` encoding (legacy UTF-16 still read), and unreadable suspend_data starts the learner fresh instead of locking them out, without overwriting the stored value until they progress.
- **cmi5:** A launch `masteryScore` with a missing or low score no longer wedges the session — the verb follows the score and Terminated is always sent. Pending outcome statements are flushed on page close, sent flags are persisted per statement (no duplicate Completed), unscored objectives no longer report 0%, and non-graded interactions omit `success`. Failed xAPI statements are retried from a bounded queue.
- **cmi5/LTI:** Bookmark and grade updates made while a request is in flight are no longer lost; commits are serialized behind the real in-flight request.
- **Packaging:** The preview-only `_content-manifest.json` (which contains answer keys) is no longer written to production builds, listed in manifests, zipped, or copied into static preview exports. Edit-path injection no longer corrupts slides whose tags contain `>` inside `${...}` or quoted attributes. Manifest `<file href>` and gallery paths are URI-encoded. `adlnav:presentation` is now a child of `<item>`. cmi5 `masteryScore` keeps authored precision (87.5 → `0.875`). Titles with no ASCII letters get a stable hashed identifier instead of all sharing `course`; `metadata.identifier` is now passed through to manifests and the linter warns when it should be set. Existing identifiers for other titles are unchanged.
- **Package:** `stampFormatInHtml` is exported as typed; `lintCourse` is typed as async; type declarations added for `./vite-plugin-content-discovery` and `./portable-html`; `getSchemaFiles()` returns complete include sets. The template declares `globals`. `create` no longer copies unused `lib/manifest`, `build-packaging.js` and proxy templates into projects.

### Security
- The preview server rejects requests whose `Host` isn't this machine and state-changing requests from foreign origins (DNS rebinding / CSRF). Tunnels can opt in with `COURSECODE_PREVIEW_ALLOWED_HOSTS`. Non-loopback `--host` binds print a warning, and remote clients don't receive the edit token.
- Slide source editing endpoints are confined to `slides/` and escape spliced text.
- `coursecode import` passes PowerPoint paths to AppleScript as arguments (no string interpolation) and uses a private temp directory.
- `preview --export` refuses to delete the project, its parents, the home directory, source folders, or non-export directories (`--force` for the latter), and now works outside the framework repo.
- The system CA bundle is stored in `~/.coursecode/certs` (private, verified before reuse) instead of a predictable shared temp path.
- Static-export password gate uses salted PBKDF2 and is documented as a soft gate, not security.
- Preview hardening: no wildcard CORS on `/__lms`, request body size limits, `</script>`-safe inline JSON, safe markdown link schemes, dashboard builds no longer clobber the watched `dist/`, the MCP browser only attaches to a real CourseCode preview, credentials file permissions enforced on every write, lint child process receives paths via environment, and the CLI forwards signals to its re-exec'd child.
- Updated dependencies with advisories (`@modelcontextprotocol/sdk` ^1.32.2, `vite` ~8.1.6, transitive updates). `puppeteer-core` is upgraded to ^25.16.0 (clears the `basic-ftp`, `extract-zip` and nested `zod` advisories). The unmaintained `win-ca` dependency, whose `node-forge` advisory has no patched release, is removed: Windows system CA certificates now come from Node's built-in `tls.getCACertificates('system')`. They are added in-process on Node 22.19+/24.5+ and through a `NODE_EXTRA_CA_CERTS` re-exec on earlier Node 22 releases. `npm audit --omit=dev` now reports 0 vulnerabilities.

### Changed
- **Node requirement raised to 22.15+** (from 20.19+) for the framework, generated projects (`engines` in the template), and `framework/version.json`. `puppeteer-core` 25 requires Node 22.12+, and 22.15 adds the built-in system CA reader that replaces `win-ca`.

## [0.1.61] - 2026-07-20

### Fixed
- MCP screenshots now normalize Puppeteer's binary output before base64 encoding, preventing invalid image payloads when Puppeteer returns a plain `Uint8Array`.

## [0.1.60] - 2026-07-14

### Fixed
- `coursecode upgrade` now synchronizes the project-local CourseCode CLI dependency with the installed framework version.
- `coursecode info` now reports the most recently built course package when multiple ZIP archives exist.
- Success buttons now honor the theme's `--color-on-success` foreground token, and runtime contrast checks recognize custom computed gradient backgrounds.
- MCP screenshots now scroll the framework's real content container and include preview chrome when sizing full-page captures.
- Interactive images now apply their required positioning and responsive image hooks from the documented `data-component="interactive-image"` markup.
- Hotspot answer checks now address the correct feedback container and honor authored correct and incorrect feedback during learner and automation flows.
- Structured interaction responses now restore as their original arrays or objects, and learner, automation, and restored checks emit the documented `interaction-checked` event.
- Automation registry entries now retain the interaction's SCORM type so structured responses are normalized correctly after MCP-driven checks.

## [0.1.59] - 2026-07-13

### Changed
- Expanded build linting to validate interaction schemas, authored asset references, and menu icons before packaging.
- Build completion output now reports the detected LMS format and only archives produced by the current build.
- Course interaction assets now resolve consistently from author-facing paths in both standard and portable builds.

### Fixed
- Aligned drag-drop, fill-in, hotspot, and matching schemas with their runtime contracts and corrected the example lightbox document reference.
- Applied global accordion variants to accordion containers while preserving component-level overrides, and restored article-layout breadcrumb clearance.
- Prevented runtime and responsive smoke checks from reporting false results for generated hotspot markup, screen-reader-only content, occupied ports, or failed preview startup.

## [0.1.58] - 2026-07-13

### Changed
- Declarative UI components now expose and run deterministic teardown hooks when views are re-rendered or removed, replacing observer-based cleanup and preventing stacked DOM, document, and event-bus listeners.
- Standalone audio and video completion thresholds now share strict normalization, preserving valid zero values while rejecting malformed or out-of-range authored input.
- Child-process commands avoid unnecessary shells, report spawn failures consistently, and open browser URLs without shell interpolation.
- Preview startup now waits for a confirmed fresh Vite build and rejects invalid ports, spawn failures, and build timeouts instead of serving stale output.

### Fixed
- Preserved valid engagement progress when revisiting a slide, pruned removed component IDs, and prevented repeated interactive-image and lightbox registration from inflating required totals.
- Fixed multiple rendered video players overwriting one another's active context, misattributing progress/completion, and leaving stale manager state after detach.
- Fixed automation-completed standalone audio being tracked under its internal context prefix instead of the authored audio ID.
- Rejected non-finite scroll depth, scores, weights, seek positions, and malformed LMS numeric fields before they could corrupt progress, scoring, or SCORM caches.
- Made objective status-and-score updates atomic, validated objective status vocabularies at both manager and state boundaries, and restored support for all SCORM completion states.
- Fixed the lightbox component metadata to map to the `viewAllLightboxes` engagement requirement.
- Hardened proxy-driver listener and pending-request teardown across initialization, termination, timeout, and synchronous `postMessage` failures.
- Fixed deep cloning of objects that shadow `hasOwnProperty`, blocked prototype-polluting deep merges and flag keys, and preserved non-plain values during merges.
- Resolved assessment IDs consistently from derived `assessmentId` values with the documented slide `id` fallback.

### Security
- Removed avoidable shell execution from build, development, creation, narration, and preview-export subprocesses, and replaced shell-based browser launching with argument-safe process execution.

## [0.1.57] - 2026-07-11

### Changed
- Upgraded ZIP generation to `archiver` 8 and its ESM `ZipArchive` API, removing the deprecated `archiver-utils` and `glob` dependency chain from framework and generated-project installs.

### Fixed
- `coursecode create` and `coursecode init` now explicitly create Git-persistent `course/references/` and `course/references/converted/` directories instead of relying on template `.gitkeep` files that npm excludes from the published package.
- The packed consumer smoke test now verifies both reference directories survive real npm packing and project creation.

## [0.1.56] - 2026-07-11

### Fixed
- `coursecode create .` and unnamed `coursecode init` now derive a human-readable, title-cased course title and a conventional hyphenated npm package name from the current directory while preserving explicit-name behavior.
- The packed consumer smoke test now exercises the complete `create . --blank` workflow through dependency installation, lint, and production build.

## [0.1.55] - 2026-07-11

### Added
- Added `coursecode init [name]` and `coursecode create .` workflows for safely initializing an existing directory while preserving Git metadata and merging project control rules.
- Added a packed-tarball consumer smoke test that creates a blank course, installs its dependencies, generates slide and assessment scaffolds, verifies Git ignore behavior, lints, builds, and produces an LMS ZIP as part of the release gate.

### Changed
- Clarified the slide render contract as `render(_root, context)`: the first argument is reserved and currently `null`, while slides create and return their own root element.
- Package-safe `gitignore` and `gitattributes` template sources are now materialized as `.gitignore` and `.gitattributes` in generated projects.

### Fixed
- Fixed isolated generated projects failing to build by adding the creating `coursecode` version to generated development dependencies.
- Fixed blank and newly generated slides failing strict ESLint checks because of unused render arguments.
- Fixed generated assessments passing questions in the override slot and attempting to render into the reserved `null` slide argument.
- Fixed blank projects retaining demo documents, images, widgets, narration cache data, and failing builds when no learner assets exist.
- Fixed generated Git repositories exposing dependencies, build output, LMS ZIPs, narration caches, and local environment files as untracked content.

## [0.1.54] - 2026-07-10

### Added
- Added release guards for learner-package contents, static-copy output layout, XML manifest escaping, preview-server trust boundaries, and generated-project upgrades.
- Added an explicit `lms.masteryScore` setting for courses that need one package-level LMS threshold; manifests no longer invent a default score.

### Changed
- Replaced the IE11/Babel/SystemJS dual-bundle pipeline with a single ESM build targeting Chrome 111+, Edge 111+, Firefox 114+, and Safari 16.4+.
- Upgraded generated projects and framework builds to Vite 8 and `vite-plugin-static-copy` 4.
- Migrated Vite configuration from the deprecated `build.rollupOptions` alias to `build.rolldownOptions`.
- Raised the authoring runtime requirement from Node 18 to Node 20.19+.
- Changed live preview to bind to loopback by default and require a per-process token for source-changing requests.
- Changed LTI 1.3 delivery to require a trusted backend for launch validation, key custody, state persistence, and AGS writes; the browser no longer treats raw launch parameters as trusted claims.
- Moved external-hosting client credentials out of learner-facing course configuration and into the gitignored `.coursecode/access-control.json`; the delivery layer must authorize files before serving them.
- `coursecode upgrade --configs` now synchronizes managed build dependencies, removes the retired legacy plugin, updates the Node engine, and backs up customized configuration files.

### Fixed
- Fixed path traversal and unsafe project-path handling in preview and project utilities.
- Fixed permissive cross-window messaging in external proxy packages by validating message source and origin.
- Fixed XML-invalid course metadata and filenames in SCORM/cmi5 manifests.
- Fixed static-copy v4 nesting that could place schemas, course assets, and vendor files at invalid package paths.
- Fixed generated-course theme loading, startup cleanup, unobserved error events, and failed reporting batches that previously waited indefinitely for another learner event.

### Removed
- Removed `@vitejs/plugin-legacy`, IE11 targeting, legacy chunks, and automatic modern polyfill bundles. SCORM support continues unchanged because SCORM defines LMS packaging and runtime communication rather than a browser JavaScript version.

## [0.1.37] - 2026-04-27

### Fixed
- `coursecode create` now honors `COURSECODE_NPM_CLI` and `COURSECODE_NPX_CLI`, allowing CourseCode Desktop to create and start projects with its bundled npm toolchain.
- CLI argument parsing now handles Electron's `ELECTRON_RUN_AS_NODE` runtime so bundled Desktop launches do not treat the CLI script path as a command.

## [0.1.36] - 2026-04-25

### Fixed
- `coursecode deploy`: friendly error messages for direct-to-R2 upload failures (connect timeout, DNS, reset, TLS). Identifies the failing file and host, suggests `--dns-result-order=ipv4first` and VPN/proxy checks. Per-attempt timeout raised to 60s; backoff is exponential with jitter.
- CLI no longer prints raw Node/undici stack traces on unhandled errors. Set `COURSECODE_DEBUG=1` to opt back in.
- Dashboard URL in deploy success output now uses the canonical `www.coursecodecloud.com` domain instead of the internal hosting origin.

### Removed
- The `*.vercel.app` fallback URL behavior in `cloudFetch`. Block pages from corporate web filters are now a terminal error directing the user to whitelist `coursecodecloud.com`. The `cloud_url` field is no longer written to `~/.coursecode/credentials.json` (existing values are ignored).

## [0.2.0] - 2026-02-02

### Added
- Multi-format LMS support: SCORM 2004 4th Edition, SCORM 1.2, and cmi5
- CLI tools: `coursecode create`, `dev`, `build`, `upgrade`, `preview`, `narration`
- Rich interaction types: multiple choice, drag & drop, fill-in-blank, matching, hotspots, sequencing
- Assessment engine with question banks, randomization, and remediation flows
- Engagement tracking system for slide completion requirements
- Audio narration support with ElevenLabs TTS integration
- Stub LMS player for local development with debug panel
- Automation API for programmatic testing
- Accessibility features: dark mode, high contrast, reduced motion (WCAG 2.1 AA)
- State persistence with automatic LMS data management and compression
- Keep-alive system to prevent LMS session timeouts

### Documentation
- Comprehensive FRAMEWORK_GUIDE.md for framework developers
- COURSE_AUTHORING_GUIDE.md for course authors
- CSS reference merged into COURSE_AUTHORING_GUIDE.md
- CONTRIBUTING.md with contribution guidelines
