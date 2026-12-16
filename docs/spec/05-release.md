Forge Hub (Forge v2) and Phase 6 · Stage 5 Release · Status: released 2026-12-08 (deployed at 035ea75) · Updated 2026-12-08 · Owner: Michael

# 5 · Release

This release closes hub Phase 1 (M-01 to M-13, `01-brief.md` to `04-build-plan.md`) and Phase 6 (M-14 to M-32, `phase-6-next-version.md`), wrapped up together as one run (D-53, step H). Everything is merged on `main`. Nothing here is deployed: deploy, homebox, the live database and the phone are Michael's (D-56). The launch list below is what is left, in order.

The launch list covers `main` at 618381c: everything in this version, including the whole calculator round F-39 (M-33 to M-43, last one PR 101). Michael asked for the instructions at 13:43 Toronto on 2026-12-08.

## Where things stand

| Part | State |
|---|---|
| Hub M-01 to M-12 | Merged (PRs 42, 54, 61, 66, 67, 70, 72, 75, 77, 78, 79, 80) |
| Phase 6 M-14 to M-31 | Merged (PRs 50 to 80) |
| Phase 6 M-33 to M-42 (F-39 calculator steps) | Merged (PRs 82, 84, 85, 87, 88, 90, 94, 96, 97, 98, 100) |
| Phase 6 M-43 (last F-39 step, finance) | Merged (PR 101) |
| M-13 + M-32 wrap-up | This pull request: old `/dashboard/todos` alias removed, docs and baselines current, debt logged, Must AC table below |
| Live site (homebox) | Still on d9fd57d (deployed 2026-12-08 08:04 Toronto). None of the above is live yet |
| Phone app on the A54 | Older APK. Needs the new one (new native modules: `expo-font`, `react-native-svg`; new icon) |

## Definition of done (from 01-brief.md and phase-6-next-version.md)

| Item | State |
|---|---|
| Sharing a link or text from the phone lands in the Forge inbox | Built and unit-tested; **A54 check pending** (step 6, Share) |
| Every item can be tagged, linked to a project, filed or archived, on web and phone | Done on web (tests + smoke); phone A54 check pending |
| Search finds any item and can filter by tag and kind | Done (AC-27 to AC-29, server keyset paging test) |
| New automation output appears in Forge with no manual step, with one notification | Done since M-01; live check in step 7 |
| Claude on homebox can read items and add to the inbox with a token that can do nothing else | Done (AC-30 to AC-40); token made in step 4e |
| All server and JS suites pass in the cloud; nothing private is reachable from public endpoints | Done: see "Test record". AC-17 leak test passes |
| Phase 6: every Must AC has a passing test, or is on the A54 list | 211 Must AC: 204 named by a passing test, 7 on the A54 list or reviewed by hand. Table below |

## Test record (Claude cloud, merged tree)

Run on 2026-12-08 on `main` c94c01b (after M-42) merged into this branch (wrap-up changes included). Postgres 16, Debug + ASan server build.

| Check | Result |
|---|---|
| Server `./forge-tests` | All tests passed: 6613 assertions in 931 test cases (the count moves by 1 to 3 between runs: some tests loop until a timer fires), none skipped |
| `npm test` (SDK invariants first) | SDK 954, sdk-react 99, frontend 407, mobile 426: all pass |
| SDK and sdk-react `tsc --noEmit` | 0 errors |
| Frontend `tsc -b`, lint, build | 0 errors; lint 1 old warning (L9); build OK |
| Mobile `tsc --noEmit` | 0 errors |
| Browser smoke `node e2e/smoke/core.mjs` on a Debug server with a fresh database | SMOKE PASS |

After that run, M-43 (PR 101) and the M-39 to M-43 AC (spec PR 91) merged. On `main` 618381c the JS suites were run again: SDK 969, sdk-react 99, frontend 410, mobile 427, all pass. M-43 changed no server code, so the server result above stands.

GitHub Actions is off (billing); it is not a check here either way. No test was skipped or disabled.

## Launch list for Michael

Every block is pasted on **homebox** unless the heading says otherwise, and ends with a "works if" line. Steps 1 to 3 are in order; the rest can follow in any order once step 2 works.

### Before you start: the storage move

The offline-library thread moved the library to `/mnt/storage/library` (`/srv/library` is now a link) and has a large download running there. It has also proposed moving Forge's files to the 4 TB drive and the restic backup to `/srv`, waiting on your pick. Steps 1 to 7 do not touch storage paths: the backup uses whatever `/etc/forge/backup.env` says today, and the deploy only replaces `/opt/forge`. Do not run the deploy while a Forge storage or backup move is half done; do one, then the other. The library download can keep running.

### 1. Before the deploy: tag-case check (PR 70)

Migration 022 merges project tags that differ only by case (first spelling wins). This shows what it will merge on `forge_live`. Read-only.
```bash
sudo -u postgres psql -d forge_live -c "SELECT p.owner_id, lower(btrim(pt.tag)) AS merged_as, array_agg(DISTINCT pt.tag) AS spellings FROM project_tags pt JOIN projects p ON p.id = pt.project_id GROUP BY 1, 2 HAVING count(DISTINCT pt.tag) > 1;"
```
Works if it prints `(0 rows)`, or only rows you are happy to see merged into one tag.

### 2. Back up, then deploy `main` (docs/hosting-homebox.md, "Updating Forge later")

This deploy runs migrations 022 (tags), 023 (API tokens), 024 (to-dos) and 025 (assistant usage) on `forge_live` when Forge starts. They are forward-only, so the backup comes first.
```bash
sudo systemctl start forge-backup.service; systemctl status forge-backup.service --no-pager | tail -3
```
Works if the status shows `status=0/SUCCESS`.

```bash
git -C ~/forge-main fetch origin && git -C ~/forge-main checkout --detach origin/main && git -C ~/forge-main log -1 --oneline
~/forge-main/scripts/hosting/deploy.sh
sudo -u postgres psql -XAtd forge_live -c "select version || ' ' || name from schema_migrations where version >= 22 order by version"
```
Works if the deploy ends with `[deploy] Forge is up` and the last command prints four lines, `22 ...` to `25 ...`. If Forge does not come back, do not run the rollback line it prints on your own: the database already has the new migrations, so tell the wrap-up thread first (the fix is the backup from the block above plus `/opt/forge.prev`).

Then open the site in a browser and press Ctrl+Shift+R once (new web app).

### 3. Budget rule: $150 admin, $10 every other user, $200 total (PR 57)

These are the built-in defaults; this writes them into the live config so it says what it does, and replaces nothing else. Keeps a dated copy of the old config.
```bash
sudo cp /etc/forge/server.conf /etc/forge/server.conf.bak-$(date +%F)
for kv in "assistant_claude_admin_cap_usd=150" "assistant_claude_user_cap_usd=10" "assistant_claude_total_cap_usd=200"; do
  k=${kv%%=*}
  if sudo grep -q "^$k=" /etc/forge/server.conf; then sudo sed -i "s#^$k=.*#$kv#" /etc/forge/server.conf
  else echo "$kv" | sudo tee -a /etc/forge/server.conf >/dev/null; fi
done
sudo systemctl restart forge.service
sleep 3; sudo grep -E '^assistant_(provider|claude_(admin|user|total|monthly)_cap_usd)=' /etc/forge/server.conf
```
Works if it prints `assistant_provider=claude` and the three lines `..._admin_cap_usd=150`, `..._user_cap_usd=10`, `..._total_cap_usd=200` (an old `assistant_claude_monthly_cap_usd` line may remain; the new admin key wins). In Forge, the Assistant footer then reads `... of $150.00` for you and `everyone $... of $200`.

### 4. Setup paste blocks (after step 2)

**4a. Bank of Canada series check (PR 55).** The cloud can't reach the Bank, so the 24 currency codes in the rates widget were never checked.
```bash
curl -s https://www.bankofcanada.ca/valet/lists/series/json | python3 -c "import json,sys; s=json.load(sys.stdin)['series']; c='AUD BRL CNY EUR HKD INR IDR JPY MYR MXN NZD NOK PEN PLN SGD ZAR KRW SEK CHF TWD THB TRY GBP USD'.split(); print('missing:', [x for x in c if 'FX'+x+'CAD' not in s] or 'none')"
```
Works if it prints `missing: none`. Any code it names shows "unavailable" in the widget; send the list to the thread.

**4b. Re-issue the GitHub token as all-repos read-only (PR 64).** Follow docs/hosting-homebox.md, "GitHub token and Add from GitHub", steps 1 to 3 (browser, `sudoedit`, then the check block). Works if the check prints `automation 200` and `forge 200`, then `github_default_owner=mikeyb20`, and Projects > Add from GitHub with `forge` shows that one repo (Forge never lists repos; you name one, D-51).

**4c. "To-dos from Forge" deploy key and clone (PR 74).** docs/hosting-homebox.md, "To-dos from Forge", steps 1 to 6 (migration 024 is already in from step 2). Works if step 6 prints `To-do change pushed` and `Forge | todos: add from Forge`. Note (D-59): a to-do changed in Forge does not refresh the automation repo's to-do artifact page; that refreshes at the next automation run.

**4d. Claude for the assistant.** Already on since the 2026-12-08 08:04 deploy (Anthropic key returned 200). Nothing to do beyond step 3.

**4e. Token so Claude on homebox can use Forge (PRs 77, 78; docs/claude-access.md).** Step 1 in the browser (Settings > Account > API tokens > New token `claude-homebox`, `notes:read` + `inbox:write`), then steps 2 and 4 of that page on homebox as your own user. Works if step 4 prints `list 200`, `search 200` and `files 403`.

### 5. Build the release APK and install it (homebox, PR 67)

From the checkout you just deployed, with the A54 plugged in over USB:
```bash
cd ~/forge-main/mobile && npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```
Works if the last line prints `Success` and the app icon on the A54 is the hat on navy with no "MB". `INSTALL_FAILED_UPDATE_INCOMPATIBLE` means the old app was signed with another key: `adb uninstall app.forge.mobile` and install again (you then sign in again on the phone). `SDK location not found` means the Android SDK is not on this box: tell the thread.

### 6. A54 checklist (one pass, merged from PRs 56, 59, 62, 66, 67, 68, 69, 75, 80, 84, 85, 94, 96, 97, 98, 100, 101)

Tick each line; send the thread the number of any line that fails, with a screenshot.

**Look and fonts (M-15, M-16)**
1. App icon on the home screen and in the app drawer: hat on navy, no "MB", not clipped by the round mask.
2. Splash on launch: white hat on navy.
3. Log out. Login: thin accent line at the top, hat above "Log in", no navy band; same on Sign up. Try light and dark. (AC-62)
4. More > About Forge: hat, "Forge", the version, demo points; no name or tagline. Stack headers show the screen name and no brand words. (AC-71)
5. Settings > Appearance: first palette reads "Navy & Copper".
6. Appearance > Font > OpenDyslexic, then look at Home, a note, Chat and More: nothing overflows or is clipped. (AC-146 phone)

**Chat (M-18)**
7. A channel with 2+ other people: messages from one person within 5 minutes share one bubble run with one avatar; no names printed.
8. Tap an avatar: the name shows above their messages; tap again hides it.
9. Your messages are on the right in the accent colour, with no avatar.
10. Day lines read "Today", "Yesterday" or a weekday and date; a time line shows after a gap of an hour or more.
11. Tap a bubble: its time shows under it. Long-press still opens Edit / Delete / Copy.
12. With the keyboard open, the compose box sits right above the keyboard.

**Notes, inbox, tags, search (M-05, M-19, M-08, M-12)**
13. Apps > Inbox opens the inbox with a count badge; Home shows an Inbox card.
14. File and Archive on an inbox item remove it and lower the count; a bookmark's Open link opens the browser.
15. Notes list: items are separate cards with a gap; an imported report reads "Brief".
16. Edit a note's tags; the note shows them; the Notes and Inbox lists have `#tag` chips that filter.
17. Search > Notes tab: kind, state, project and tag chips filter, and Load more pages.

**Share into Forge (M-06; AC-21, AC-22, AC-24)**
18. In Chrome, open an article, Share > Forge: Capture opens with title and link. Save. (Two taps from the share sheet.)
19. In one other app (Keep, Messages or Gmail), select text, Share > Forge > Save.
20. Apps > Inbox: both items are there (the Chrome one as a Bookmark with Open link).
21. Log out, share text again: Login says something is waiting; after logging in, Capture opens with it.
22. Airplane mode on, share, Save: the message says it can't reach the server and the text stays; off again and Save works.
23. Share a photo: the old "Save to Files / Add to Photos" screen still appears.

**Calculator (M-31, M-34, M-35)**
24. Calculator > Graph, `sin(x)` in y1: the curve draws in the accent colour.
25. One-finger drag pans; pinch zooms about the fingers and the labels update.
26. `tan(x)` in y2 and `1/x` in y3: no vertical lines join the branches.
27. + and − zoom, then Reset.
28. Trace: drag along the graph; the dashed line, dot and x/y readout follow; "Tracing y1" switches curve.
29. Zeros on `x^3 - 2x` gives three dots; Min and Max one each; Intersect `x^2` with `x + 2` gives x = −1 and x = 2.
30. Polar `cos(3θ)` draws a 3-petal rose; parametric x = `cos(t)`, y = `sin(t)` draws a circle.
31. Close and reopen the app: the curves and window are still there.
32. A light theme: grid and labels stay readable.
33. Scroll the function list with the keyboard open: the list scrolls, the graph does not move.
34. Scientific > a+bi: `sqrt(-4)` shows `2i`; r∠θ shows polar.
35. More key page: all keys visible, no sideways scroll, labels readable.
36. Tools > Lists: Fit, then Send to graph opens Graph with the line and points.
37. Tools > Matrices: a 4 × 4 det; a 10-column matrix scrolls inside its box only.
38. The keyboard does not cover the Tools fields; a long list answer wraps in history.
39. Scientific > Exact: `1/3 + 1/6` shows 1/2; `sqrt(8)` shows 2√2.
40. `expand((x+1)^3)` and `diff(sin(x)^2, x)` give expressions; tapping one inserts it. Decimal switch returns to decimals and survives an app restart.

**Statistics 2 (M-39)**
41. Calculator > Scientific > Tools > Stats: the group chips (Describe / Tests / Intervals / Plots) and statistic chips switch the fields.
42. Tests > t-test with `5.1, 4.9, 5.6, 5.8, 6.0, 5.3, 5.5, 4.7, 5.9, 6.2`, μ0 `5.2`, Alternative `>`: Run shows t 1.9188…, df 9, p 0.0436…, "Reject H₀".
43. Tests > One-way ANOVA: three groups on three lines; Run shows F, df and p.
44. Plots > Histogram of a list: Draw, then Send to graph opens Graph with bars; "Clear histogram" removes them.
45. Plots > Box plot of `2, 4, 4, 4, 5, 5, 7, 9, 12, 30`: box 4–9, whiskers 2 and 12, ring at 30; pan and pinch move it with the grid.
46. Lists > Regression chips include Cubic, Quartic, Logistic, Sinusoidal; Fit + Send to graph draws the curve over the points.
47. Restart the app on the graph with a box plot: it is still there.

**Graphing 2 (M-40)**
48. Graph > y1 = `x^2 + y^2 = 16`: a full circle, no gaps; pinch and pan redraw it.
49. y2 = `y < a*sin(b*x)`: sliders a and b appear; drag the a track and tap − / +: the dashed curve and its shading follow.
50. Edit a slider's min, max and step; dragging then snaps to the new step inside the new range.
51. y3 = `x^2/9 + y^2/4 <= 1`: a filled ellipse with a solid edge, no stripes in the fill.
52. y4 = `[(1, 2), (-3, 5)]`: two filled dots in the entry's colour. Clear y2: its sliders go away.
53. Close and reopen the app: entries and slider values are still there.
54. New graph, y1 = `x^2`: tap "f′ off" under the entry and the dashed line y = 2x appears.
55. Type `c` in "tangent x =": a c slider appears; drag it and the tangent line, its dot and the "slope at x = …" line follow. `sqrt(-1)` there gives a short error and no line.
56. y2 = `u(n) = u(n-1) + 2; u(1) = 3`: dots at (1, 3), (2, 5), …, terms listed under "n from … to …"; set "to" to 5 and leave the field: five terms.
57. Close and reopen the app: f′, the tangent x and the n range are still set.

**Differential equations (M-41)**
58. Calculator > Scientific > Tools > ODE: f = `x - y`, x0 0, y0 1, to x1 2, Steps 8; Solve shows 9 rows and y(1) = 0.735758882…
59. Send to graph: Graph opens with `y' = x - y; (0, 1)`, faint slope marks and one solution curve through (0, 1) with a dot.
60. Graph entry `y' = a y; (0, 1)`: an `a` slider appears; dragging it bends the curve and the marks. Pinch and pan: marks stay evenly spaced, no stutter.
61. Entry `y' = y^2; (0, 1)`: the curve stops before x = 1 with no error and no stray line; Tools > ODE with f = `y^2` to x1 2 says "…blows up near x = 1".
62. Scientific line `odesolve([v, -y], t, [y, v], 0, [1, 0], pi)` gives about [-1, 0].
63. Close and reopen the app: the ODE graph entry is still there.

**3D graphs (M-42, web first)**
64. Calculator > Graph on the phone: the kind row still shows y = f(x), Parametric and Polar (no 3D), graphs draw as before, and after a restart the entries are unchanged. (3D is checked on the web in step 7.)

**Finance (M-43, PR 101)**
65. Calculator > Scientific > Tools > Finance > TVM: N 300, I% 5, PV 250000, FV 0, P/Y 12, C/Y 2, PMT blank; Solve shows "PMT (solved) −1454.01246259" and fills PMT.
66. Tap "At the beginning", clear N, Solve: N is solved and is a little under 300.
67. Cash flows: CF0 −10000, then 3000, 4200, 6800, rate 8: NPV 1776.66006198, IRR % 16.3405600689.
68. Amortization: I% 6, PV 10000, PMT −304.219374516, from 1 to 12: 12 lines, balance after 12 is 6864.06…
69. TVM with PV 1000, PMT 100, FV 100, N 10, I% blank: the error "No interest rate solves it…".
70. Scientific line `tvmpmt(300, 5, 250000, 0, 12)` gives −1461.47510377.

Works if all 70 lines pass.

### 7. Live checks (web, after steps 2 to 4)

1. **Assistant with the new skills (PR 86, first real Claude call).** In Forge > Assistant ask, one at a time: "what's on my to-do list", "add buy furnace filter to my to-dos", "what's 1 US dollar in Canadian", "calculate 2^10 + sqrt(16)", "open today's brief", "how are my projects", "how much storage is left", "play some music". Works if each answers (the to-do add asks to confirm only for done; the music one offers tracks or plays), `Claude Opus 5.5` shows under the answers, and Assistant > Usage shows the requests with a cost of cents.
2. **Today's brief.** Dashboard: the Today's brief card opens today's brief in the reader (17 px text, readable width, in the font you picked). Works if it shows today's date; if not, Notes > Reports > Check now, then reload.
3. **My day.** Widen the browser to 1536 px or more (or zoom out): a My day column shows on the right with today's events and your open to-dos, and folds with its button. Works if it matches the calendar and the To-dos widget.
4. **Inbox.** Notes > Inbox: type `launch test` in the capture box and press Enter; it appears at the top; File it. Then on the phone, Apps > Inbox shows the count without it. Works if both agree.
5. **3D graph (web).** Calculator > Graph > 3D: `z = sin(x)*cos(y)` draws a surface you can drag to turn, with a hover readout.
6. A look at the visual changes: login, header with the page name, chat, users table, note cards, activity ranges, rates widget, calculator.

## Ship checklist

| Item | State |
|---|---|
| Server build + all suites green in the cloud | Done (test record above) |
| Web app build | Done (`npm -w frontend run build`) |
| Browser smoke `e2e/smoke/core.mjs` on a Debug server | Done (test record above) |
| Release APK | Michael, step 5 (no Android SDK in the cloud) |
| Deploy | Michael, step 2 |
| Docs current | `docs/overview.md`, `docs/api_reference.md`, `docs/hosting-homebox.md`, `deploy/homebox/server.conf`, `docs/server_config.md`, `CLAUDE.md` baselines |
| Backup before deploy | Step 2, first block |
| Leftover debt logged | `docs/debt.md` (was `docs/improvement_plan.md`, "Debt left after the hub and Phase 6", L1 to L11) |
| AC renumbering (D-69) | Done: lane 5 renamed the Assistant skill AC to AC-200 to AC-228 in PR 89 |

## After launch

Check on **2026-12-15** (one week): briefs imported every weekday with one notification each; Assistant > Usage under budget (no user over their cap, total well under $200); no watchdog alerts; no open A54 failures. Continue rule: if all four hold, the version stays and the next work comes from the feedback log. If the budget ledger and the Anthropic Console disagree by more than $1, switch `assistant_provider=local` and report it to the thread before going on.

## Every Must AC and the test that proves it

`[x]` = a test that names the AC passes in the test record above. `[ ]` = on the A54 list, checked by hand, or in progress; the reason is in the row. Should and Could features (F-06, F-11, F-12, F-24, F-31) are not listed: all 43 of their AC are covered by passing tests (AC-224 by the `storage_status` test in `server/tests/test_assistant_skills.cpp`, whose name gives the range AC-223 to AC-225; AC-25 by `QuickNotesWidget.test.tsx`).

**F-01 Item kinds**

| AC | Proved by |
|---|---|
| [x] AC-01 | `server/tests/test_migrations.cpp` |
| [x] AC-02 | `server/tests/test_notes.cpp` |
| [x] AC-03 | `server/tests/test_notes.cpp` |
| [x] AC-04 | `server/tests/test_notes.cpp` |

**F-02 Inbox and triage**

| AC | Proved by |
|---|---|
| [x] AC-05 | `server/tests/test_notes.cpp` |
| [x] AC-06 | `frontend/src/components/notes/notesView.test.ts`, `frontend/src/pages/NotesPage.test.tsx`, `mobile/src/state/noteListMode.test.ts` (+2 more) |
| [x] AC-07 | `frontend/src/components/notes/notesView.test.ts`, `frontend/src/pages/NotesPage.test.tsx`, `packages/forge-sdk/src/core/noteFields.test.ts` (+1 more) |
| [x] AC-08 | `frontend/src/components/notes/notesView.test.ts`, `frontend/src/pages/NotesPage.test.tsx`, `packages/forge-sdk/src/api/notes.test.ts` (+2 more) |
| [x] AC-09 | `server/tests/test_notes.cpp` |

**F-03 Tags**

| AC | Proved by |
|---|---|
| [x] AC-10 | `frontend/src/components/notes/NoteEditor.test.tsx`, `frontend/src/components/ui/TagInput.test.tsx`, `frontend/src/pages/NotesPage.test.tsx` (+3 more) |
| [x] AC-11 | `frontend/src/components/notes/notesView.test.ts`, `frontend/src/pages/NotesPage.test.tsx`, `mobile/src/state/noteListMode.test.ts` (+2 more) |
| [x] AC-12 | `server/tests/test_migrations.cpp` |
| [x] AC-13 | `server/tests/test_notes.cpp` |
| [x] AC-14 | `packages/forge-sdk/src/api/tags.test.ts`, `server/tests/test_notes.cpp` |

**F-04 Item to project links**

| AC | Proved by |
|---|---|
| [x] AC-15 | `packages/forge-sdk/src/api/notes.test.ts`, `server/tests/test_notes.cpp` |
| [x] AC-16 | `frontend/src/components/projects/LinkedNotes.test.tsx`, `frontend/src/pages/ProjectDetailPage.test.tsx`, `packages/forge-sdk-react/src/useProjectNotes.test.tsx` |
| [x] AC-17 | `server/tests/test_projects.cpp` |
| [x] AC-18 | `server/tests/test_notes.cpp` |

**F-05 Share to Forge from the phone**

| AC | Proved by |
|---|---|
| [x] AC-19 | `mobile/src/state/shareCapture.test.ts` |
| [x] AC-20 | `mobile/src/state/shareCapture.test.ts` |
| [ ] AC-21 | A54 check (launch step 6, line 23) |
| [ ] AC-22 | A54 check (launch step 6, line 21); keep-until-saved logic in `mobile/src/state/shareCapture.test.ts` |
| [x] AC-23 | `mobile/src/state/shareCapture.test.ts` |
| [ ] AC-24 | A54 check (launch step 6, lines 18 to 20) |

**F-07 Find: search and filters**

| AC | Proved by |
|---|---|
| [x] AC-27 | `frontend/src/components/search/NoteSearchResults.test.tsx`, `mobile/src/state/searchResults.test.ts`, `server/tests/test_search.cpp` |
| [x] AC-28 | `frontend/src/components/search/NoteSearchResults.test.tsx`, `mobile/src/state/searchResults.test.ts`, `packages/forge-sdk/src/api/search.test.ts` (+1 more) |
| [x] AC-29 | `frontend/src/components/search/NoteSearchResults.test.tsx`, `mobile/src/state/searchResults.test.ts`, `packages/forge-sdk/src/api/search.test.ts` (+1 more) |

**F-08 API tokens with scopes**

| AC | Proved by |
|---|---|
| [x] AC-30 | `frontend/src/components/settings/ApiTokensSection.test.tsx` |
| [x] AC-31 | `server/tests/test_api_tokens.cpp`, `server/tests/test_migrations.cpp` |
| [x] AC-32 | `server/tests/test_api_tokens.cpp` |
| [x] AC-33 | `server/tests/test_api_tokens.cpp` |
| [x] AC-34 | `server/tests/test_api_tokens.cpp` |
| [x] AC-35 | `frontend/src/components/settings/ApiTokensSection.test.tsx` |
| [x] AC-36 | `server/tests/test_api_tokens.cpp` |

**F-09 Claude access**

| AC | Proved by |
|---|---|
| [x] AC-37 | `server/tests/test_api_tokens.cpp` |
| [x] AC-38 | `server/tests/test_api_tokens.cpp` |
| [x] AC-39 | `server/tests/test_api_tokens.cpp` |
| [ ] AC-40 | No automated test. The page is `docs/claude-access.md`; its check block ends with a "works if" line (launch step 4e) |

**F-10 Automation report import**

| AC | Proved by |
|---|---|
| [x] AC-41 | `server/tests/test_automation_import.cpp` |
| [x] AC-42 | `server/tests/test_automation_import.cpp` |
| [x] AC-43 | `server/tests/test_automation_import.cpp` |
| [x] AC-44 | `server/tests/test_automation_import.cpp` |
| [x] AC-45 | `server/tests/test_automation_import.cpp` |
| [x] AC-46 | `server/tests/test_automation_import.cpp` |
| [x] AC-47 | `server/tests/test_automation_import.cpp` |
| [x] AC-48 | `server/tests/test_automation_import.cpp` |

**F-16 Report reader**

| AC | Proved by |
|---|---|
| [x] AC-53 | `frontend/src/components/reports/ReportReader.test.tsx`, `frontend/src/components/ui/Markdown.test.tsx`, `packages/forge-sdk/src/core/reports.test.ts` |
| [x] AC-54 | `frontend/src/components/reports/ReportReader.test.tsx`, `frontend/src/components/ui/Markdown.test.tsx` |
| [x] AC-55 | `frontend/src/pages/NotesPage.test.tsx`, `mobile/src/navigation/navigationRef.test.ts`, `mobile/src/state/deeplink.test.ts` |
| [x] AC-56 | `frontend/src/components/reports/ReportReader.test.tsx`, `packages/forge-sdk/src/api/reports.test.ts`, `packages/forge-sdk/src/core/reports.test.ts` |
| [x] AC-57 | `frontend/src/pages/NotesPage.test.tsx`, `packages/forge-sdk/src/core/reports.test.ts` |
| [x] AC-58 | `frontend/src/components/dashboard/TodaysBriefWidget.test.tsx`, `packages/forge-sdk/src/core/reports.test.ts`, `server/tests/test_dashboard.cpp` |

**F-17 Login is one centred card (item 1)**

| AC | Proved by |
|---|---|
| [x] AC-60 | `frontend/src/components/brand/brand.test.tsx` |
| [x] AC-61 | `frontend/src/components/brand/brand.test.tsx` |
| [ ] AC-62 | A54 check (launch step 6, line 3) |

**F-18 Brand art only, no brand words (item 2)**

| AC | Proved by |
|---|---|
| [x] AC-63 | `frontend/src/components/brand/brand.test.tsx`, `frontend/src/components/layout/Sidebar.test.tsx`, `mobile/src/brand/brandWords.test.ts` (+1 more) |
| [x] AC-64 | `frontend/src/components/brand/brand.test.tsx` |
| [x] AC-65 | `packages/forge-sdk/src/design/tokens.test.ts` |
| [x] AC-66 | `frontend/src/components/brand/brand.test.tsx` |
| [x] AC-67 | `frontend/src/components/brand/brand.test.tsx` |

**F-19 Header: larger mark, current tab name, more flavour (items 9, 12)**

| AC | Proved by |
|---|---|
| [x] AC-68 | `frontend/src/__tests__/page-titles.test.ts`, `frontend/src/components/layout/NavBar.test.tsx` |
| [x] AC-69 | `frontend/src/__tests__/page-titles.test.ts`, `frontend/src/components/calendar/CalendarView.test.tsx` |
| [x] AC-70 | `frontend/src/components/layout/NavBar.test.tsx`, `packages/forge-sdk/src/design/tokens.test.ts` |
| [ ] AC-71 | A54 check (launch step 6, line 4) |

**F-20 Messaging reads like a chat app (item 3)**

| AC | Proved by |
|---|---|
| [x] AC-72 | `frontend/src/components/chat/MessageList.test.tsx`, `mobile/src/state/threadRows.test.ts`, `packages/forge-sdk/src/core/chatGrouping.test.ts` |
| [x] AC-73 | `frontend/src/components/chat/MessageList.test.tsx`, `packages/forge-sdk/src/core/chatGrouping.test.ts` |
| [x] AC-74 | `frontend/src/components/chat/MessageList.test.tsx`, `packages/forge-sdk/src/core/chatGrouping.test.ts` |
| [x] AC-75 | `frontend/src/components/chat/MessageList.test.tsx`, `packages/forge-sdk/src/core/chatGrouping.test.ts` |
| [x] AC-76 | `frontend/src/components/chat/MessageList.test.tsx`, `mobile/src/state/threadRows.test.ts`, `packages/forge-sdk/src/core/chatGrouping.test.ts` |
| [x] AC-77 | `packages/forge-sdk/src/api/chat.test.ts`, `packages/forge-sdk/src/ws/validation.test.ts` |
| [x] AC-78 | `packages/forge-sdk/src/core/chatGrouping.test.ts` |

**F-21 Add projects from GitHub, only the ones Michael names (item 4)**

| AC | Proved by |
|---|---|
| [x] AC-79 | `frontend/src/components/projects/AddFromGithub.test.tsx`, `frontend/src/pages/ProjectsPage.test.tsx`, `packages/forge-sdk/src/api/githubImport.test.ts` (+1 more) |
| [x] AC-80 | `frontend/src/components/projects/AddFromGithub.test.tsx`, `packages/forge-sdk/src/api/githubImport.test.ts`, `server/tests/test_github_import.cpp` |
| [x] AC-81 | `packages/forge-sdk/src/api/githubImport.test.ts`, `server/tests/test_github_import.cpp` |
| [x] AC-82 | `frontend/src/components/projects/AddFromGithub.test.tsx`, `packages/forge-sdk/src/api/githubImport.test.ts`, `server/tests/test_github_import.cpp` |
| [x] AC-83 | `server/tests/test_github_import.cpp` |
| [x] AC-84 | `frontend/src/pages/ProjectsPage.test.tsx`, `server/tests/test_github_import.cpp`, `server/tests/test_projects.cpp` |
| [x] AC-85 | `frontend/src/components/projects/AddFromGithub.test.tsx`, `server/tests/test_github_import.cpp` |

**F-22 Calculator engine and scientific mode (item 5)**

| AC | Proved by |
|---|---|
| [x] AC-86 | `packages/forge-sdk/src/math/engine.test.ts` |
| [x] AC-87 | `packages/forge-sdk/src/math/engine.test.ts` |
| [x] AC-88 | `packages/forge-sdk/src/math/engine.test.ts` |
| [x] AC-89 | `packages/forge-sdk/src/math/engine.test.ts` |
| [x] AC-90 | `frontend/src/components/calculator/ScientificCalculator.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/history.test.ts` |
| [x] AC-91 | `packages/forge-sdk/src/core/calculator.test.ts` |
| [x] AC-92 | `frontend/src/components/calculator/ScientificCalculator.test.tsx` |

**F-23 Graphing (item 5)**

| AC | Proved by |
|---|---|
| [x] AC-93 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/plot.test.ts` |
| [x] AC-94 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/plot.test.ts` |
| [x] AC-95 | `packages/forge-sdk/src/math/plot.test.ts` |
| [x] AC-96 | `frontend/src/components/calculator/GraphPanel.test.tsx` |
| [x] AC-97 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/analyse.test.ts` |
| [x] AC-98 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/plot.test.ts` |
| [x] AC-99 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/plot.test.ts` |
| [x] AC-100 | `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/plotView.test.ts` |

**F-39 Calculator, second round: "essentially everything"**

| AC | Proved by |
|---|---|
| [x] AC-159 | `packages/forge-sdk/src/math/m33.test.ts` |
| [x] AC-160 | `packages/forge-sdk/src/math/m33.test.ts` |
| [x] AC-161 | `packages/forge-sdk/src/math/m33.test.ts` |
| [x] AC-162 | `frontend/src/components/assistant/AssistantReplyExtras.test.tsx`, `packages/forge-sdk/src/math/m33.test.ts` |
| [x] AC-163 | `packages/forge-sdk/src/math/m33.test.ts` |
| [x] AC-164 | `mobile/src/state/calculatorTools.test.ts` |
| [x] AC-165 | `mobile/src/state/calculatorTools.test.ts` |
| [x] AC-166 | `mobile/src/state/calculatorStore.test.ts`, `mobile/src/state/calculatorTools.test.ts` |
| [x] AC-167 | `mobile/src/state/calculatorTools.test.ts` |
| [x] AC-168 | `frontend/src/components/calculator/ScientificCalculator.test.tsx`, `mobile/src/state/calculatorTools.test.ts`, `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-169 | `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-170 | `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-171 | `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-172 | `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-173 | `packages/forge-sdk/src/math/m35.test.ts` |
| [x] AC-174 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-175 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-176 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-177 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-178 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-179 | `packages/forge-sdk/src/math/m36.test.ts` |
| [x] AC-180 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-181 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-182 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-183 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-184 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-185 | `packages/forge-sdk/src/math/m37.test.ts` |
| [x] AC-186 | `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-187 | `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-188 | `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-189 | `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-190 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-191 | `packages/forge-sdk/src/math/m38.test.ts` |
| [x] AC-192 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-193 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-194 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-195 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-196 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-197 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-198 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-199 | `packages/forge-sdk/src/math/m39.test.ts` |
| [x] AC-229 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-230 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-231 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-232 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-233 | `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-234 | `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-253 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-254 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m40.test.ts` |
| [x] AC-235 | `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-236 | `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-237 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-238 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-239 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-240 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m41.test.ts` |
| [x] AC-241 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-242 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-243 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-244 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-245 | `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-246 | `packages/forge-sdk/src/math/m42.test.ts` |
| [x] AC-247 | `packages/forge-sdk/src/math/m43.test.ts` |
| [x] AC-248 | `packages/forge-sdk/src/math/m43.test.ts` |
| [x] AC-249 | `packages/forge-sdk/src/math/m43.test.ts` |
| [x] AC-250 | `packages/forge-sdk/src/math/m43.test.ts` |
| [x] AC-251 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`, `packages/forge-sdk/src/math/m43.test.ts` |
| [x] AC-252 | `frontend/src/components/calculator/ToolsPanel.test.tsx`, `packages/forge-sdk/src/math/m43.test.ts` |

**F-25 Activity date ranges (item 6)**

| AC | Proved by |
|---|---|
| [x] AC-108 | `frontend/src/__tests__/activity-ranges.test.tsx`, `packages/forge-sdk/src/core/activityRange.test.ts` |
| [x] AC-109 | `packages/forge-sdk/src/api/activity.test.ts`, `server/tests/test_activity.cpp` |
| [x] AC-110 | `frontend/src/__tests__/activity-ranges.test.tsx` |

**F-26 Exchange rates: many currencies against CAD (item 7)**

| AC | Proved by |
|---|---|
| [x] AC-111 | `frontend/src/components/dashboard/FxRateWidget.test.tsx`, `packages/forge-sdk/src/api/dashboard.test.ts`, `server/tests/test_exchange_rate.cpp` |
| [x] AC-112 | `frontend/src/components/dashboard/FxRateWidget.test.tsx` |
| [x] AC-113 | `frontend/src/components/dashboard/FxRateWidget.test.tsx`, `server/tests/test_dashboard.cpp`, `server/tests/test_exchange_rate.cpp` |
| [x] AC-114 | `frontend/src/components/dashboard/FxRateWidget.test.tsx` |
| [x] AC-115 | `frontend/src/components/dashboard/FxRateWidget.test.tsx`, `server/tests/test_exchange_rate.cpp` |

**F-27 To-dos you can change from Forge (item 8)**

| AC | Proved by |
|---|---|
| [x] AC-116 | `frontend/src/components/dashboard/TodosWidget.test.tsx`, `packages/forge-sdk/src/api/todos.test.ts`, `server/tests/test_dashboard.cpp` (+2 more) |
| [x] AC-117 | `frontend/src/components/dashboard/TodosWidget.test.tsx`, `packages/forge-sdk/src/api/todos.test.ts`, `server/tests/test_todos.cpp` |
| [x] AC-118 | `packages/forge-sdk/src/api/todos.test.ts`, `server/tests/test_todos.cpp` |
| [x] AC-119 | `frontend/src/components/dashboard/TodosWidget.test.tsx`, `packages/forge-sdk/src/api/todos.test.ts`, `server/tests/test_todos.cpp` |
| [x] AC-120 | `frontend/src/components/dashboard/TodosWidget.test.tsx`, `packages/forge-sdk/src/api/todos.test.ts`, `server/tests/test_todos.cpp` |
| [x] AC-121 | `frontend/src/components/dashboard/TodosWidget.test.tsx` |
| [x] AC-122 | `server/tests/test_dashboard.cpp` |

**F-28 "My day" column on wide screens (items 14, 15)**

| AC | Proved by |
|---|---|
| [x] AC-123 | `frontend/src/components/layout/MyDayRail.test.tsx` |
| [x] AC-124 | `frontend/src/components/layout/MyDayRail.test.tsx` |
| [x] AC-125 | `frontend/src/components/layout/MyDayRail.test.tsx` |
| [x] AC-126 | `frontend/src/components/layout/MyDayRail.test.tsx` |
| [x] AC-127 | `frontend/src/components/layout/MyDayRail.test.tsx` |

**F-29 Users page uses the width (item 13)**

| AC | Proved by |
|---|---|
| [x] AC-128 | `frontend/src/__tests__/admin-users.test.tsx` |
| [x] AC-129 | `frontend/src/__tests__/admin-users.test.tsx` |
| [x] AC-130 | `frontend/src/__tests__/admin-users.test.tsx` |

**F-30 Assistant can fill the page (item 16)**

| AC | Proved by |
|---|---|
| [x] AC-131 | `frontend/src/pages/AssistantPage.test.tsx` |
| [x] AC-132 (superseded by D-79) | `frontend/src/pages/AssistantPage.test.tsx` ("the header panel keeps its own unsaved chat") |
| [x] AC-133 | `frontend/src/pages/AssistantPage.test.tsx` |

**F-32 Assistant usage statistics (item 18)**

| AC | Proved by |
|---|---|
| [x] AC-134 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-135 | `frontend/src/components/dashboard/AssistantUsageWidget.test.tsx`, `packages/forge-sdk/src/api/assistant.test.ts`, `server/tests/test_assistant_usage.cpp` (+1 more) |
| [x] AC-136 | `frontend/src/pages/AssistantUsagePage.test.tsx` |
| [x] AC-137 | `frontend/src/components/dashboard/AssistantUsageWidget.test.tsx`, `frontend/src/pages/AssistantPage.test.tsx`, `frontend/src/pages/AssistantUsagePage.test.tsx` (+1 more) |
| [x] AC-138 | `server/tests/test_assistant_usage.cpp` |

**F-38 Assistant budgets per user (Michael, 2026-12-08)**

| AC | Proved by |
|---|---|
| [x] AC-152 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-153 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-154 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-155 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-156 | `server/tests/test_assistant_usage.cpp` |
| [x] AC-157 | `frontend/src/pages/AssistantPage.test.tsx`, `server/tests/test_assistant_usage.cpp` |
| [x] AC-158 | `server/tests/test_assistant_usage.cpp` |

**F-16 Report reader, added detail (item 19)**

| AC | Proved by |
|---|---|
| [x] AC-139 | `frontend/src/components/ui/readingStyles.test.ts` |
| [x] AC-140 | `frontend/src/components/ui/Markdown.test.tsx` |
| [x] AC-141 | `frontend/src/components/ui/readingStyles.test.ts` |

**F-33 Fonts you can choose, including a dyslexia font (item 20)**

| AC | Proved by |
|---|---|
| [x] AC-142 | `frontend/src/__tests__/fonts.test.tsx` |
| [x] AC-143 | `frontend/src/__tests__/fonts.test.tsx`, `mobile/src/theme/applyFont.test.ts` |
| [x] AC-144 | `frontend/src/__tests__/fonts.test.tsx`, `mobile/src/state/themeFontStore.test.ts` |
| [x] AC-145 | `frontend/src/__tests__/fonts.test.tsx` |
| [ ] AC-146 | No automated test. Web: OpenDyslexic screenshots at 1280 and 390 px with a scrollWidth check per page, in PR 59 (project files `forge-look/m-16/`). Phone: A54 check (launch step 6, line 6) |

**F-34 Notes list items stand apart (item 21)**

| AC | Proved by |
|---|---|
| [x] AC-147 | `frontend/src/__tests__/note-cards.test.tsx` |
| [x] AC-148 | `frontend/src/__tests__/note-cards.test.tsx`, `packages/forge-sdk/src/core/noteCard.test.ts` |
| [x] AC-149 | `mobile/src/state/noteCardLabel.test.ts` |

**F-35 Calendar page tidy-up and per-user check (items 12, 15)**

| AC | Proved by |
|---|---|
| [x] AC-150 | `frontend/src/components/calendar/CalendarView.test.tsx` |
| [x] AC-151 | `server/tests/test_events.cpp` |
