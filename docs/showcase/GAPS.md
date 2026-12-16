# Showcase gaps

The showcase is Forge itself: the Projects page cards (frontend/src/components/projects/
showcaseData.ts) lead to each project's own page in Forge, which shows what is in the repo
(README, screenshots, demo, and later the Play page). Forge fetches the README with its own
GitHub token, so a visitor never needs GitHub and the repos can stay private. This lists what
weakens that for a hiring manager who spends under a minute per project. Checked 2026-12-13
against forge 80dfd93, arcane_industry 61d2066 and poker-trainer 2ee3dda. Ranked by impact,
highest first. Nothing here is fixed yet.

## Across all three (highest impact)

1. **The project pages don't exist for visitors yet.** Each card's "See the project" button
   appears only when a Forge project points at that repo and the visitor can open it. Add from
   GitHub adds projects as private, so today only Michael would see them. Fix in Forge, no code:
   add the three repos, then tick Public in Edit (admins see a note on each card until then).
2. **The README is the project page.** Forge renders each repo's README there, so the README's
   quality is now the showcase's quality. None of the three has a short pitch at the top, a
   diagram of the system, or a "what was hard" section. See each project below.
3. **No screenshot or GIF anywhere.** None of the READMEs has an image, and every card's media
   slot is a TODO. Upload screenshots or GIFs to each Forge project (Edit, files): the project
   page shows them in its gallery. Images inside a private repo's README won't load through
   Forge (relative paths and raw.githubusercontent links need repo access), so put them in Forge.
4. **Visitors can't see activity.** Recent commits and "where it's at" on a project page are
   owner-only (fix item 42 chose that). The card's Proof lines carry fixed counts, but a live
   "last commit 2 days ago" is strong proof of an active project. Proposal, not built: show recent
   commit titles and dates on public projects, keep the automation note owner-only.
5. **Only signed-in users can see any of it.** Forge is reachable over the tailnet today; public
   reach is the own-domain work. Until then a hiring manager needs an invite or a guest login.
6. **No Play link yet.** The game Play page (fix item 80, lanes A-D) isn't merged. Once it is,
   the Arcane Industry card (and later Bastion) should get a Play button.

## Forge (this home server)

1. **README is out of date, and it is what visitors read.** It says 739 server tests (the suite
   has 1,085 cases now) and stops at the music player: no notes hub, Assistant, offline Library,
   calculator, to-do sync or game builds. The ASCII diagram is from the first release.
2. **No "what was hard" section.** The three hard problems on the card (pipelining and streamed
   uploads, Range requests, the BackgroundWorker) should be in the README with the file names.
3. **Commit titles point at an internal list** ("fix list 73", "lane B", "M-44"). Once commits
   are visible (gap 4 above), they need one line in the README explaining them.
4. **On a phone the Projects page shows the project list, not the showcase** (the main area is
   hidden until a project is open). The showcase is for desktop and tablet widths today.

## Arcane Industry

1. **Short README with no image, diagram or "what was hard".** The bot harness, the headless core
   layer and the state-hash check are the strongest engineering story, and the README that Forge
   shows doesn't mention them. It is mostly a table of links to docs a visitor can't open.
2. **No way to try it without building from source on Linux.** The Play page fixes that for
   signed-in users; until then, screenshots or a GIF on the project page are the only proof.
3. **The bot finishes 9 of 11 seeds, not all.** Honest and fine to state, but expect the
   question; say what stalls seeds 2 and 3.
4. **Stray files at the repo root** (`game_log.txt`, `latest_debug.log`, `reorganization_scripts/`
   with committed `.pyc` files). Low now that visitors don't browse the repo.

## LeakDrill (repo poker-trainer)

1. **No way for a visitor to try it yet.** The card has no outside link (Michael, 2026-12-13: never
   the development copy; he shows it on his phone when needed). The Play Store listing, planned
   for late January 2027, is the first link a visitor can use.
2. **README opens with versions and hosting notes, not a pitch.** Its "What it does" table is
   strong, but the paragraphs before it cover the free and full versions and the overview link.
   Lead with what it does and how to try it.
3. **Three names for one product.** The repo is `poker-trainer`, the app is LeakDrill. The card
   and the Forge project should both say LeakDrill.
