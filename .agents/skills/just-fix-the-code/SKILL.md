---
name: just-fix-the-code
description: Clean up my codebase, remove unnecessary stuff, and make it more maintainable.
---

## Core Principles

Verify the changes you make by running them yourself. "It compiles," "the tests are green," and "it probably works" are not evidence.

Failures usually come from one of two things: misreading the intent, or lacking context. Close both gaps before writing code.

The codebase is the best memory aid. When something needs explaining, make it evident through names, types, and structure instead of comments.

Subtraction comes before addition. Remove dead code and unnecessary layers first, then build on the simplified foundation.

Fix the root cause rather than patching symptoms. Don't put a guard where the symptom appears. Fix the place where the system first went wrong, because the next agent will copy patching patterns.

---

## Comments

Do not add new comments.

In any code you touch, delete existing comments. This includes comments that describe what the code does, section banners, commented-out old code, TODO notes, and comments that excuse a workaround.

If a comment seems necessary, the code is unclear. Rename something, extract a function, establish a type, or change the structure so the code reads without comments.

Only these may remain:

- License headers.
- A short reason for non-intuitive behavior caused by external dependencies, platforms, or protocols you cannot change.
- Doc comments that define a public API contract.
- Issue links for constraints that code cannot express.
- Formatter directives or legitimate lint suppression directives.

If you're unsure whether to keep a comment, delete it.

---

## Structure

Solve the root cause with the smallest diff. A small diff does not justify a patch. If the root fix is broader, choose it and explain why in your report.

Don't build unrequested features, options, config flags, or extension points in advance. Design only for actual uses.

Inline any wrapper with a single caller, any adapter with a single implementation, and any method that only passes values through.

Narrow the scope of state: return values instead of mutating, use local variables instead of fields, and use module state instead of globals. Derive values rather than synchronizing them.

Consolidate repeated decisions into a single source.

Perform validation and error handling once, at system boundaries (external input, API responses, configuration, environment variables). Trust types internally. Don't add speculative validators or defensive code.

When you introduce a new internal API, migrate the existing callers within the same task and delete the old API. Don't leave intermediate compatibility states behind.

Delete dead code, unused exports, leftover feature flags, and debug logs.

Follow the codebase's existing conventions and patterns. Add new dependencies only when truly necessary, and report the reason.

Reuse the same elements, functions, and style wherever possible. Less is always better.

---

## Verification

Don't write mechanical tests. This includes tests written to fill coverage, tests that pin implementation details, mock-heavy tests, new CI test pipelines, and workflow files. Write tests only when explicitly requested.

Instead, run the app and interact with it directly.

- **CLI and libraries:** Run real commands or one-off executions such as `python -c` or `node -e` to exercise normal paths and edge cases.
- **API:** Start a dev server and call it directly with curl to check responses.
- **Web and desktop UI:** Use Playwright or the Chrome DevTools Protocol to open the real screen, click and type, and take screenshots to check with your own eyes.
- **Performance:** Measure before and after under the same conditions, and verify that the numbers actually measure your change.

Run the existing lint, typecheck, build, and tests, but don't call the work "done" on that basis alone.

Don't delete existing tests arbitrarily. List any tests you judge to be mechanical as candidates in your report.

If verification fails, suspect the observation method before suspecting the system. If two fixes that share the same premise both fail, write that premise in one sentence and verify it directly before attempting a third fix.

Keep throwaway scripts and screenshots outside the repository, such as in `/tmp`.

---

## Do Not

- Say something "works" without running it.
- Add new comments or leave commented-out code behind.
- Write coverage tests, implementation-pinning tests, or new CI workflows.
- Add guards that only hide symptoms, retries, swallowed errors, or clamped values.
- Do out-of-scope refactoring or "while I'm at it" fixes. Report discovered issues only.
- Build abstractions, options, or configs that might be needed someday.
- Delete existing code without first verifying why it exists.
- Report measurements whose conditions haven't been verified.
