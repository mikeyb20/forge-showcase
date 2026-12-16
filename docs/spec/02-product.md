Forge Hub (Forge v2) · Stage 2 Product · Status: approved (D-14) · Updated 2026-12-07 · Owner: Michael

# 2 · Product

Phase 1 only. An "item" is a row in the existing notes store (D-02). Anything Michael has not said is marked [ASSUMED].

## Users / personas

| Persona | Who | Needs |
|---|---|---|
| Michael | Owner, admin, only human user of the hub in Phase 1 | Capture in seconds from the phone, find it later, see automation output in one place |
| Claude on homebox | A token holder, not a login | Read items, add to the inbox, nothing else (D-07) |
| Automation pull | A Forge scheduler job | Import new report files from GitHub without duplicates (D-05) |
| Members | Other Forge accounts | Nothing in Phase 1. They never see Michael's items |

## Core flows

Flow A, capture from the phone
1. In any Android app, Michael taps Share and picks Forge.
2. Forge opens a small capture sheet with the shared text or link filled in.
3. He taps Save (tags optional). The item lands in the inbox.

Flow B, capture on the web
1. He types into the quick-notes box on the dashboard, or the capture box on the Inbox page.
2. Enter saves it to the inbox.

Flow C, triage
1. He opens Inbox (web or phone).
2. For each item he sets a kind, adds tags, links a project if wanted, then files or archives it.
3. The item leaves the inbox.

Flow D, find
1. He searches, or opens Items and filters by kind, tag or project.
2. He opens the item.

Flow E, automation output
1. At set times after each Routine is due, Forge checks `outputs/` in mikeyb20/automation (D-25). The admin can also press Check now.
2. Each new file becomes a report item, already filed, not in the inbox.
3. He gets one notification per pull that found something new.

Flow F, Claude
1. Michael creates a token in Settings, picks its scopes, and copies it once.
2. On homebox, Claude uses the token to read items or add one to the inbox.
3. Michael can see when it was last used and revoke it.

## Features

Priority: Must / Should / Could / Won't (Phase 1).

### F-01 Item kinds · Must
Every item has one kind: note, idea, bookmark, how-to, config, report [ASSUMED list, Q-19]. A bookmark also has a link.
- AC-01 Given an existing note from before the upgrade, when the upgrade runs, then it is kind note, filed, with title and body unchanged.
- AC-02 Given a new item, when no kind is given, then it is saved as kind note.
- AC-03 Given kind bookmark, when the link is missing or is not http or https, then the save is refused with a clear error.
- AC-04 Given an unknown kind, when saved through the API, then the request is refused as a bad request.

### F-02 Inbox and triage · Must
Every item has a state: inbox, filed or archived.
- AC-05 Given an item captured by share, widget, capture box or token, then its state is inbox.
- AC-06 Given the Inbox view, then it lists only inbox items of the signed-in user, newest first, with cursor pagination.
- AC-07 Given an inbox item, when Michael files or archives it, then it leaves the Inbox view and the inbox count drops by one, on web and phone.
- AC-08 Given an archived item, then it is hidden from default lists and default search, and shown when "include archived" is on.
- AC-09 Given another user's item id, when any read or change is tried, then the answer is the same as for an item that does not exist.

### F-03 Tags · Must
One tag system for items and projects (D-03).
- AC-10 Given an item, Michael can add and remove tags on web and phone; tag names are trimmed and compared without case.
- AC-11 Given the Items view, when one or more tags are picked, then only items with all picked tags show.
- AC-12 Given a project with tags before the upgrade, when the upgrade runs, then the project shows the same tags, and the public project pages return the same tags as before.
- AC-13 Given two users with a tag of the same name, then neither sees the other's tag or its items.
- AC-14 Given a tag list request, then it returns the user's tags with a use count, with cursor pagination.

### F-04 Item to project links · Must
An item can belong to one project [ASSUMED one, not many].
- AC-15 Given an item, Michael can set or clear its project on web and phone.
- AC-16 Given a project page (signed in as owner), then it lists its linked items.
- AC-17 Given any public endpoint under /api/v1/public, when a project has linked items, then no item title, body, tag-only-on-items or count appears in the response. A test asserts this.
- AC-18 Given a project is deleted, then its items stay and lose the link.

### F-05 Share to Forge from the phone · Must
- AC-19 Given the Android share sheet with plain text, when Forge is picked and Save is tapped, then an inbox item exists with that text.
- AC-20 Given a shared link, then the item is kind bookmark with the link set and the shared page title as its title when the sending app gives one.
- AC-21 Given a shared file or image, then today's file-upload flow still runs unchanged.
- AC-22 Given the phone is not signed in, then Forge asks for sign-in and keeps the shared content until saved.
- AC-23 Given the server cannot be reached, then the sheet says so and nothing is lost while the sheet is open. Offline queueing is a non-goal.
- AC-24 Checked on the Galaxy A54 with a release APK: share from Chrome and from one other app, two taps from share sheet to saved (D-08).

### F-06 Web capture · Should
- AC-25 Given the dashboard quick-notes widget, when a note is added, then it is an inbox item (same store as today).
- AC-26 Given the Inbox page, then a capture box at the top saves on Enter and the new item appears without a page reload.

### F-07 Find: search and filters · Must
- AC-27 Given a search, then items of every kind are found by title and body, as notes are today.
- AC-28 Given a search or the Items view, then results can be narrowed by kind, tag, project and state.
- AC-29 Given more results than one page, then search returns a cursor and the next page has no repeats or gaps.

### F-08 API tokens with scopes · Must
- AC-30 Given Settings, Michael can create a token with a name and scopes; the secret is shown once and is not readable again from Forge.
- AC-31 Given a token, then only its hash is stored. A test reads the table and finds no secret.
- AC-32 Given a request with a valid token in the Authorization header, when the route's scope is in the token, then it succeeds as that user; when the scope is missing, then it is refused as forbidden.
- AC-33 Given a token sent in a query string or used to open the WebSocket, then it is refused.
- AC-34 Given a revoked or unknown token, then the request is refused as unauthorized, and repeated bad tries are rate limited per client.
- AC-35 Given the token list, then each shows name, scopes, created time and last used time, and can be revoked.
- AC-36 Given a route with no scope assigned, then no token can call it. Only a normal login can.

### F-09 Claude access · Must
Scopes for D-07: read items, add to inbox.
- AC-37 Given Claude's token, then it can list, search and read Michael's items and tags.
- AC-38 Given Claude's token, then it can create an item, which lands in the inbox with source set to the token's name.
- AC-39 Given Claude's token, then edit, delete, files, chat, media, users and settings calls are all refused.
- AC-40 Given docs, then one page explains how to use the token from homebox, with a copy-and-paste check that ends in a "works if" line.

### F-10 Automation report import · Must
- AC-41 Given a new file in `outputs/` that matches an enabled kind (Q-11), when the pull runs, then one report item exists, filed, with the title from the file's first heading, the date from the file name, a source naming the kind, and the body equal to the file.
- AC-42 Given the pull runs again with nothing new, then no item is added or changed.
- AC-43 Given a file that changed in GitHub, then its item is updated, not duplicated.
- AC-44 Given Forge restarts between pulls, then nothing is imported twice and nothing is skipped.
- AC-45 Given GitHub is down or the token is bad, then the pull fails without changing items, retries later, and the failure is visible to the admin.
- AC-46 Given a file larger than the body cap, then it is skipped and reported, not cut.
- AC-47 Given first run, then only files from the backfill window (Q-11) are imported.
- AC-48 Given the pull is long, then event reminders due in that time are delayed by no more than 30 seconds beyond their normal tick. (Reworded 2026-12-07 with NF-04, before any build.)

### F-11 Report notification · Should
- AC-59 Given the admin presses Check now, then one check runs right away and the page shows what it found. (Added 2026-12-07, D-25.)
- AC-49 Given a pull that imported at least one new report, then Michael gets one notification (not one per file) that opens the reports list.
- AC-50 Given the notification type is turned off in notification settings, then none is sent.

### F-12 Items view · Should
One page (web) and one screen (phone) that lists all items with the filters from F-07, replacing today's Notes list rather than sitting beside it.
- AC-51 Given the nav, then there is one entry for items and Inbox, and no second "Notes" list left behind.
- AC-52 Given kind report, then the list can be opened pre-filtered as "Reports".

### F-16 Report reader · Must (added 2026-12-07, D-23)
Briefs are read in Forge, in a view made for reading.
- AC-53 Given a report, when opened on web or phone, then it shows in a reading layout: title, date, section headings, comfortable line width, links that open outside the reader, in every theme.
- AC-54 Given Markdown with raw HTML or script in it, then it is shown sanitized and nothing runs.
- AC-55 Given the "brief ready" notification, when tapped, then that brief opens in the reader.
- AC-56 Given the Reports list, then it is newest first by the report's own date, and the reader has previous and next.
- AC-57 Given a report, then the reader is read-only; Edit is not offered for imported reports [ASSUMED].
- AC-58 Given Home on web and phone, then a "Today's brief" card opens the latest brief, or says when the last check ran if there is none today.

### F-13 Share items with members · Won't (Phase 1)
N/A in Phase 1. D-06.

### F-14 Forge runs jobs · Won't (Phase 1)
Phase 2. Q-05, Q-12 to Q-18.

### F-15 Reminder on an item · Could
"Remind me about this" on an item. No AC yet, so not ready to build.

## UI/UX notes

| Screen | Web | Phone | States |
|---|---|---|---|
| Inbox | Capture box, list, per-item actions: kind, tags, project, File, Archive | Same actions; lives under the existing tabs (no sixth tab) [ASSUMED: under Apps, with a Home shortcut and count] | Empty: "Inbox is clear". Error: retry row |
| Items | Filter bar: kind, tag, project, state; search box | Filter chips | Empty per filter: "Nothing here yet" |
| Item detail and edit | Today's note editor plus kind, link, tags, project | Today's note screens plus the same fields | Bookmark shows the link as a button |
| Capture sheet | N/A, the capture box covers it | Text or link, optional tags, Save | Not signed in; server unreachable |
| Tokens | Settings: list, create (secret shown once), revoke | N/A in Phase 1 [ASSUMED] | Empty: explains what tokens are for |
| Reports | Items pre-filtered to kind report | Same | Empty: last pull time and result |

- [ASSUMED, Q-10] New screens use theme tokens only, no hard-coded colours, and leave room for the brand work's About page (Settings on web, More on phone).
- Live updates over WebSocket always have a REST refresh behind them (repo rule).

## Non-goals
- Imports from Keep, Obsidian or Notion.
- Saving a copy of bookmarked pages; server-side page fetches.
- Secrets storage or encryption of configs.
- Note-to-note links and graph views.
- Offline capture queue on the phone.
- Folders or nested notebooks.
- AI summaries, auto-tagging, semantic search.
- Sharing items with members.
- Forge running jobs (Phase 2).
- Any public or cloud endpoint for capture.

## Exit checklist
- [x] Every Must has AC
- [x] Michael approves the feature list and priorities (D-14)
- [x] Q-10, Q-11, Q-19 answered
