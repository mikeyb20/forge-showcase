Forge Hub (Forge v2) · Phase 6 Next version (site feedback) · Status: approved, go given 2026-12-08 (D-55); M-14 to M-43 merged, released 2026-12-08 (05-release.md) · Updated 2026-12-08 · Owner: Michael

# Phase 6 · Next version, from Michael's site feedback

One file for the whole phase (D-36). It carries the stage headings of the project-spec format in order: Intake, Brief, Product, Technical, Build plan. IDs continue the hub spec's numbering and are never renumbered. Anything Michael did not say is marked [ASSUMED] and has a question in `open-questions.md`.

Source: Michael's 22 comments on the live site, 2026-12-08, logged in the project file `feedback/forge-site-feedback.md` ("item N" below). Example pictures: `docs/spec/phase-6-examples/` (drawn mock-ups with sample data, not screenshots of the site).

Code facts were read from `main` at d9fd57d on 2026-12-08.

## 0 · Intake

- **Pitch:** make the live site feel finished: brand art without brand words, a chat that reads like a chat, readable briefs, his own font, a private "My day" column, to-dos he can edit from Forge, projects pulled from GitHub with his approval, a real graphing calculator, and assistant usage numbers.
- **Problem / who has it:** Michael uses the live site daily and hit 21 rough spots in one sitting.
- **Why now:** the site is live and he is reading his briefs there.
- **Size:** L (19 new milestones, plus 12 left from the hub).
- **Kill criteria:** none for the phase; each milestone stands alone and can be cut.
- **Lane:** build. The remaining hub milestones M-02 to M-13 are folded into this version's build order (D-53).

## 1 · Brief

### Goal and success metric
Every item in the feedback log that is not marked Later is built, deployed to homebox and checked by Michael against its AC. Number and date: blank until Michael sets them.

### Scope in / scope out

| In (this version) | Out (later) |
|---|---|
| Items 1 to 9, 12 to 21 | Item 10: phone photo backup and video hosting (F-36, later phase) |
| Item 15 as a check: calendar data stays per user | Item 11: family-calendar link, calendar sync, importing a shared Google calendar (F-37, Phase 7, needs its own Brief) |
| Report reader M-02 with the reading layout of item 19 | Claude doing math research with the calculator (item 5, "future") |
| | Booking a to-do on a day from Forge (stays in the automation project chat) |

### Constraints
- Keep every theme ever built. Nothing is deleted from `THEMES`; the brand theme's id `m-blachford` stays (Themes rule, 2026-12-07).
- No words from the incorporation brand kit anywhere in Forge (item 2). Art only.
- Hosting in-house only. No new paid service. New outside calls: none beyond GitHub and the Bank of Canada, both already used.
- Tests run in the Claude cloud or on homebox, not GitHub Actions.
- Phone changes need a new APK and a check on the A54.

### Risks

| ID | Risk | Mitigation |
|---|---|---|
| R-13 | Forge writing the automation to-do list could break the rule that `scripts/todos.py` is its only writer, and corrupt a file the briefs read | D-41: Forge never edits the JSON itself; it runs `todos.py` in a clone on homebox. Q-39 |
| R-14 | A wider GitHub token (all repos) sits on homebox | Read-only scopes only (Metadata, Contents read); Forge has no route that lists repos (AC-83); the write path of R-13 uses a separate deploy key limited to the automation repo |
| R-15 | Own math library gives wrong answers | Every function is cross-checked against mathjs in tests (NF-13); mathjs is never shipped |
| R-16 | Graphing blocks the page on heavy functions | Budgets NF-14; a Web Worker only if a benchmark misses the budget |
| R-17 | Removing page titles from page bodies hurts screen readers | Each page keeps a visually hidden `h1` (AC-69) |
| R-18 | Per-request assistant usage rows grow without limit | One small row per request; rows older than 400 days are rolled into daily totals (NF-15) |

### Rough effort
19 milestones (M-14 to M-32) plus the existing M-02. One Opus run each; L milestones may need a second run.

### Definition of done
All Must AC below pass in tests; Michael has checked the visual items on homebox and the phone items on the A54; `CLAUDE.md` baselines and `docs/api_reference.md` are current.

### Decision
Pending Michael's approval of this file (gate at the end).

## 2 · Product

Priorities: Must unless stated. Example pictures are named per feature.

### F-17 Login is one centred card (item 1) · Must
Example: `1-login.png`, option A.
- AC-60 Given the login or signup page on web at any width, then the form is one centred card and there is no split panel.
- AC-61 Given the card, then it shows the hat mark (72 px), the word "Forge" and the form, and a 4 px accent line runs across the top of the page.
- AC-62 Given the phone login and signup screens, then they show the hat mark and "Log in" / "Sign up" with no navy name band.

### F-18 Brand art only, no brand words (item 2) · Must
Words that must not appear anywhere a user can see or a screen reader can read: "M Blachford", "Blachford", "by M Blachford", "Technical Solutions", "ARCANE", and the tagline words as a tagline (Advisory · Research · Code · Automation · Networks · Equipment).
- AC-63 Given the built web app and the phone app, when every screen's text, alt text, aria-label and title is searched for the words above, then there are no matches. A test enforces this on the SDK `BRAND` object and on rendered Login, NavBar, Sidebar, About and theme picker.
- AC-64 Given any place that showed the round emblem (its ring has lettering), then it shows the hat mark instead. The emblem files stay in the repo, unused.
- AC-65 Given the theme picker, then the theme with id `m-blachford` is still there, still the default, with the label "Navy & Copper" and a description with none of the words above. No theme is removed.
- AC-66 Given the phone app icon, adaptive icon and splash, then they show the hat from the logo alone (Michael, item 22, 2026-12-08). Given the favicon and the header mark, then they also show the hat with no "MB" letters.
- AC-67 Given the About page (web Settings, phone More), then it shows the hat mark, "Forge", the version, and "What this demo shows"; no name, byline or tagline.

### F-19 Header: larger mark, current tab name, more flavour (items 9, 12) · Must
Example: `2-header.png`.
- AC-68 Given the web header, then the mark is the hat alone at 40 px inside the unchanged 56 px header, followed by "Forge", an accent "/" and the current page's name (for example "Forge / Calendar").
- AC-69 Given any page whose body only repeated its own name as a big title (Calendar, Activity, Settings, Users, Invites, Config, Profile), then that visible title is gone from the body and a visually hidden `h1` with the same text remains. Pages whose title is content (a note's title, a project's name, the Files breadcrumb, "Welcome, {name}") keep it. Applies to every page.
- AC-70 Given the header in any theme, then it has a 2 px accent line under it and a left-to-right fade from the theme's secondary accent surface, built from theme tokens only (a new token pair per theme, not hard-coded colours).
- AC-71 Given the phone app, then stack headers keep their native titles (already the tab name) and no brand words.

### F-20 Messaging reads like a chat app (item 3) · Must
Example: `3-messaging.png`.
- AC-72 Given consecutive messages from one sender less than 5 minutes apart with no day change between them, then they form one group: the sender's icon shows once, beside the first message.
- AC-73 Given a message from someone else, then no name is printed beside it; the icon is their avatar photo, or their initial on a colour that is fixed per user. Hovering (web) or tapping (phone) the icon shows their display name.
- AC-74 Given my own messages, then they sit on the right in an accent bubble with no icon; others sit on the left.
- AC-75 Given messages on different local days, then a centred day line separates them ("Today", "Yesterday", or "Monday, December 7").
- AC-76 Given a gap of 60 minutes or more inside a day, then a centred time line shows before the next message. Otherwise no time is shown until the message is hovered (web) or tapped (phone), which shows its exact time; "(edited)" stays visible.
- AC-77 Given the SDK `Message`, then it carries the sender's display name and avatar path (the server already sends both; `mapMessage` drops them today).
- AC-78 Given web and phone, then both use the same grouping function from the SDK, with unit tests for the 5 minute, day change and 60 minute rules.

### F-21 Add projects from GitHub, only the ones Michael names (item 4) · Must
Changed 2026-12-08 (D-51): Forge can read all his repos but never shows a general list of them. He names a repo; Forge shows that one; he approves it.
- AC-79 Given the admin opens Projects and chooses "Add from GitHub", then there is a box to type a repo name (`name` or `owner/name`). Forge shows no list of repos, no suggestions and no count of repos.
- AC-80 Given a typed name that matches exactly one repo the token can read, then Forge shows a preview of that repo only (name, description, private or public, last push) with an "Add" button; nothing is created until he presses it, and one press adds exactly one project.
- AC-81 Given an added project, then it has the repo's name as title, its description, its GitHub link, status active, `is_public` false and `is_featured` false.
- AC-82 Given a name that matches nothing, or a repo that already has a Forge project (matched on `github_url`), then Forge says so and adds nothing.
- AC-83 Given any scheduled job or start-up path, then no code creates a project from GitHub and no endpoint returns a list of his repos. Tests assert the create-from-repo function has one caller (the admin endpoint) and that the server has no route that lists repos.
- AC-84 Given a non-admin, then the lookup and add endpoints return 403.
- AC-85 Given GitHub is unreachable or the token cannot read the repo, then the page says so and names the token setting; nothing else breaks.

### F-22 Calculator engine and scientific mode (item 5) · Must
Our own math library in the SDK. Other libraries are used only in tests, to check ours.
- AC-86 Given an expression typed as text, then it is parsed with the usual precedence: `+ - * /`, `^` (right associative), unary minus, implicit multiplication (`2x`, `3(4+1)`, `2pi`), parentheses, `!`, `%`.
- AC-87 Given the function list in "Graphing-calculator checklist" rows 1 to 4, then each is available, in degree or radian mode where that applies.
- AC-88 Given `a = 5` or `f(x) = x^2 + 1`, then the variable or function is stored for the session and usable in later lines; `ans` holds the last result.
- AC-89 Given an error (syntax, domain, divide by zero, overflow), then the line shows a named error and nothing crashes; earlier lines stay.
- AC-90 Given the history, then earlier lines can be scrolled, re-used and edited; it survives a page reload on the same device.
- AC-91 Given the existing keypad calculator, then its behaviour and its 20 tests are unchanged; it now evaluates through the new engine (no second evaluator).
- AC-92 Given web and phone, then both offer scientific mode from the same SDK engine.

### F-23 Graphing (item 5) · Must on web, Should on phone
- AC-93 Given up to 6 functions `y = f(x)`, then they are drawn in different theme colours on one set of axes with grid and labels, and can be shown or hidden one by one.
- AC-94 Given the graph, then it can be panned and zoomed (drag, wheel, pinch, buttons, and typed window values), and reset.
- AC-95 Given a function with a break (`1/x`, `tan x`), then no false vertical line joins the two sides.
- AC-96 Given trace mode, then moving along a curve shows x and y.
- AC-97 Given the analyse tools, then Forge finds, inside the visible window: zeros, minimum, maximum, the intersection of two curves, the value at a typed x, the slope at a point and the area under the curve between two x values.
- AC-98 Given a table view, then it lists x and each f(x) from a start value with a step.
- AC-99 Given parametric (`x(t), y(t)`) and polar (`r(θ)`) modes, then they plot with a t or θ range. · Should
- AC-100 Given the phone app, then graphing works there with pinch and drag. · Should

### F-24 Calculator: statistics, matrices, solver and more (item 5) · Should
- AC-101 Lists: enter lists; one-variable stats (n, mean, median, quartiles, min, max, sum, sample and population standard deviation); two-variable stats and regressions (linear, quadratic, exponential, power, logarithmic) with r²; the fitted curve can be sent to the graph with a scatter plot of the points.
- AC-102 Matrices up to 10 × 10: add, subtract, multiply, scalar multiply, transpose, determinant, inverse, row-reduced form, solve `Ax = b`.
- AC-103 Solver: numeric solve of `f(x) = 0` from a guess or a range; polynomial roots up to degree 6, including complex roots.
- AC-104 Calculus: numeric derivative at a point, definite integral, sum and product over a range.
- AC-105 Complex numbers in rectangular and polar form through all of rows 1 to 4 of the checklist.
- AC-106 Number tools: fractions in and out (`0.75 → 3/4`), bases 2, 8, 16, gcd, lcm, mod, prime factors, combinations and permutations, random numbers.
- AC-107 Probability: normal, binomial and Poisson pdf and cdf; inverse normal.

#### Graphing-calculator checklist (what "anything a graphing calculator can do" means here)

| # | Group | Contents | Feature |
|---|---|---|---|
| 1 | Arithmetic | + − × ÷, powers, roots, nth root, absolute value, sign, floor, ceil, round, percent, factorial | F-22 |
| 2 | Exponentials and logs | e^x, 10^x, ln, log10, log base b | F-22 |
| 3 | Trigonometry | sin, cos, tan and inverses; sinh, cosh, tanh and inverses; degree and radian modes | F-22 |
| 4 | Constants and memory | π, e, ans, user variables, user functions, history | F-22 |
| 5 | Function graphs | y = f(x), window, zoom, trace, table | F-23 |
| 6 | Graph analysis | zero, min, max, intersect, value, slope, area | F-23 |
| 7 | Other graph modes | parametric, polar | F-23 (Should) |
| 8 | Statistics | lists, 1-var and 2-var stats, regressions, scatter plot | F-24 |
| 9 | Matrices | arithmetic, determinant, inverse, rref, solve | F-24 |
| 10 | Solver and calculus | numeric solve, polynomial roots, derivative, integral, sum | F-24 |
| 11 | Complex, bases, number theory, probability | as AC-105 to AC-107 | F-24 |
| 12 | Added by F-39 (D-62) | symbolic algebra (CAS), financial (TVM), sequence graphs, units, more statistics, 3D graphs, differential equations | F-39 |
| 13 | Not included | a programming language on the calculator | Won't in this version [ASSUMED] |

### F-39 Calculator, second round: "essentially everything" · Must (approved 2026-12-08, D-62)
Michael, 2026-12-08 (calculator thread): the calculator should "essentially have everything", and Claude will use it from the Assistant. Proposed by the calculator build thread; Michael picked "All, in the order listed" on its card (D-62). They run one at a time in lane 3, in the order of the table. Each milestone gets its AC written and logged through decisions.md before its run, except M-33, whose AC are below. Checklist row 12 is changed by D-62: exact math (CAS) and finance are now included.

| M-ID | Deliverable | Size | Depends on |
|---|---|---|---|
| M-33 | One-line everything: every calculator tool reachable from a single typed expression, so the Assistant's `calculate` skill can use all of it | L | M-30 |
| M-34 | Phone parity for M-30: complex switch, more keys, Tools panel | M | M-30 |
| M-35 | Exact math 1: exact fractions, root and π forms, expand, simplify, exact derivatives | L | M-33 |
| M-36 | Exact math 2: factor, exact polynomial solve, limits, Taylor series, partial fractions | L | M-35 |
| M-37 | Exact math 3: symbolic integrals (table, substitution, parts, rational functions; no Risch). Decide after M-36 | XL | M-36 |
| M-38 | Units and physical constants | M | M-33 |
| M-39 | Statistics 2: t, chi-square and F distributions, tests and confidence intervals, more regressions, histogram and box plot | M | M-33 |
| M-40 | Graphing 2: implicit curves, inequalities with shading, sliders, tangent and derivative curves, sequences | L | M-29 |
| M-41 | Differential equations: RK45 and slope fields | M | M-40 |
| M-42 | 3D graphs, web first | L | M-40 |
| M-43 | Finance: time value of money | S | M-33 |

All of it stays Forge's own code in `packages/forge-sdk/src/math/` (D-44). Tests cross-check against mathjs where it has the function (simplify, derivative, rationalize) and against fixed reference values where it does not (integrals, distributions), saying which in each pull request.

AC for M-33:
- AC-159 Given list and matrix literals (`[1,2,3]`, `[[1,2],[3,4]]`) in an expression, then they parse and can be stored in variables and passed to functions.
- AC-160 Given the functions `mean`, `median`, `stdev`, `det`, `inv`, `rref`, `solve`, `roots`, `deriv`, `integral`, `sum`, `prod` and `regress`, then each works from a typed expression and returns the same result as the matching Tools panel action from M-30.
- AC-161 Given comparisons (`<`, `<=`, `>`, `>=`, `==`, `!=`) and `if(cond, a, b)` or a piecewise form, then they evaluate, and a piecewise function can be graphed.
- AC-162 Given one function `calculate(expression, options)` exported from the SDK, then it takes a string and returns a result or a named error as plain data, with no access to anything outside the math engine, and it stops with a "too long" error after a fixed step budget so a hostile or huge expression cannot hang the caller.
- AC-163 Given every function added here, then it is in the mathjs cross-check (NF-13).

AC for M-34 (phone parity; proposed by the calculator thread, accepted D-63):
- AC-164 Given phone Scientific mode, then it has the Real / a+bi / r∠θ switch and gives the same results as web for the M-30 complex cases.
- AC-165 Given the phone, then the More key page uses the same SDK key list as web, sits inside the safe-area insets, and does not scroll sideways at 360 px.
- AC-166 Given the phone Tools panel, then it has Lists, Matrices, Solver, Calculus and Numbers through the shared SDK `tools.ts`, results match web, and a regression fit can be sent to the phone graph.
- AC-167 Given phone history, then lists and matrices (M-33) are shown wrapped, with no sideways scroll.

AC for M-35 (exact math 1; proposed by the calculator thread, accepted D-64). Design: a small symbolic layer in `packages/forge-sdk/src/math/cas`, own code, no new dependency, exact rationals on BigInt.
- AC-168 Given the Exact / Decimal switch on web and phone (and `calculate` option `exact: true`), then rational answers show as fractions: 1/3 + 1/6 = 1/2, 0.1 + 0.2 = 3/10.
- AC-169 Given an answer that is a sum of rational multiples of √n and π, then it stays exact: sqrt(8) = 2√2, sqrt(1/2) = √2/2, 3pi/4, sin(pi/6) = 1/2, cos(pi/4) = √2/2. Anything else falls back to the decimal answer.
- AC-170 Given `expand(expr)`, then polynomials in any number of variables are multiplied out with exact coefficients: expand((x+1)^3) = x^3 + 3x^2 + 3x + 1.
- AC-171 Given `simplify(expr)`, then constants are folded, like terms and powers collected, and common polynomial factors in one variable cancelled: (x^2-1)/(x-1) = x + 1.
- AC-172 Given `diff(expr, x)`, then it returns the exact, simplified derivative for + − × ÷, powers, sqrt, exp, ln, log, trig and inverse trig, and hyperbolics.
- AC-173 Given any symbolic answer, then it is valid input again and agrees with the original expression, and with mathjs simplify and derivative, at 50 random points (NF-13).

AC for M-36 (exact math 2; proposed by the calculator thread, accepted D-65). M-35 added a value kind `expr`; `calculate` returns `{kind: 'expression', text}` for symbolic answers.
- AC-174 Given `factor(expr)` on a polynomial in one variable with rational coefficients, up to degree 8, then it returns irreducible factors over the rationals, handling content, repeated factors, rational roots and quadratic factors (the method is the build's choice): factor(x^3 - 6x^2 + 11x - 6) = (x - 1)(x - 2)(x - 3); factor(x^4 - 1) = (x - 1)(x + 1)(x^2 + 1). A polynomial it cannot factor is returned unchanged, not wrongly split.
- AC-175 Given `solve(equation, x)` with two arguments on a polynomial equation up to degree 4, then it gives every exact root where a closed form exists through rational roots or the quadratic formula (with √, and complex roots in complex mode); otherwise numeric roots as today: solve(x^2 == 2, x) = [-√2, √2].
- AC-176 Given `limit(expr, x, a)` and the one-sided `limit(expr, x, a, 1)` or `-1`, including a = ±inf, then the limit comes from the symbolic form (series or L'Hôpital); a numeric fallback is marked approximate: limit(sin(x)/x, x, 0) = 1.
- AC-177 Given `taylor(expr, x, a, n)`, then it returns the exact Taylor polynomial of degree n: taylor(e^x, x, 0, 4) = x^4/24 + x^3/6 + x^2/2 + x + 1.
- AC-178 Given `partfrac(expr, x)` on a rational function whose denominator factors over the rationals, then it is split: partfrac(1/(x^2 - 1), x) = 1/(2(x - 1)) - 1/(2(x + 1)).
- AC-179 Given every new function, then it is cross-checked against mathjs or by numeric evaluation at random points (NF-13).

AC for M-37 (exact math 3, symbolic integrals; proposed by the calculator thread, accepted D-66):
- AC-180 Given `integrate(expr, x)`, then it returns an antiderivative without "+ C", as text that is valid input again, for: polynomials and x^n (1/x gives ln(abs(x))); e^x, a^x, sin, cos, tan, sec^2; 1/(x^2+1) → atan(x); 1/√(1-x^2) → asin(x); sums and constant multiples.
- AC-181 Given a substitution case, then it is solved: a linear inner f(ax+b), and g'(x)·f(g(x)) when the ratio is constant, as in integrate(2x·cos(x^2), x) = sin(x^2).
- AC-182 Given a by-parts case, then it is solved for x^n·e^(ax), x^n·sin(ax), x^n·cos(ax), x^n·ln(x), ln(x) and atan(x).
- AC-183 Given a rational function, then it is integrated through `partfrac` into ln and atan terms: integrate(1/(x^2 - 1), x) = ln(abs(x - 1))/2 - ln(abs(x + 1))/2.
- AC-184 Given `integral(expr, x, a, b)` in Exact mode, then it returns the exact value when an antiderivative is found (integral(x^2, x, 0, 1) = 1/3), checked against the numeric integral; otherwise the numeric answer, as today.
- AC-185 Given any symbolic integral, then the answer is shown only if its derivative equals the input at random points. When nothing is found the error reads "No antiderivative found; integral(expr, x, a, b) gives a number". Each case is cross-checked against numeric integration.

AC for M-38 (units and physical constants; proposed by the calculator thread, accepted D-67):
- AC-186 Given a number with a unit ("5 km", "3 ft + 2 in", "9.81 m/s^2", "20 kg·m/s^2"), then it is a quantity, and "to" or "→" converts it: "60 mi/h to km/h" = 96.56064 km/h. Units: SI base and derived with prefixes (N, J, W, Pa, Hz, C, V, Ω, L, ha); time (s, min, h, day, week, year); imperial and US (in, ft, yd, mi, oz, lb, gal, qt, cup, tbsp, tsp, mph, psi, °F); angle (deg, rad); data (B, KB, MB, GB, TB, and KiB to TiB as powers of 2); energy (cal, kcal, kWh, eV).
- AC-187 Given unit arithmetic, then × and ÷ combine dimensions, and + and − need the same dimension; a mismatch is an error such as "Units don't match: m and s". A result in SI base units shows as a derived unit when one fits exactly (kg·m/s^2 → N).
- AC-188 Given temperatures, then °C, °F and K convert with their offsets ("20 °C to °F" = 68 °F). Arithmetic on temperatures with an offset is refused, except a difference, which is shown in K.
- AC-189 Given the physical constants `_c`, `_h`, `_hbar`, `_G`, `_g` (standard gravity), `_NA`, `_kB`, `_R`, `_e` (elementary charge), `_me`, `_mp`, `_eps0`, `_mu0`, `_sigma`, `_atm`, then each has its unit and its value from one named CODATA release (D-67), exact where SI defines it exactly. No currency here; the rates widget covers that.
- AC-190 Given Tools on web and phone, then a Units page offers category, from unit, to unit and value, and inserts the conversion into the input line.
- AC-191 Given `calculate()`, then a quantity comes back as `{kind: 'quantity', value, unit}` with unit text that is valid input. Conversions are cross-checked against mathjs units at random values. No new dependency.

AC for M-39 (statistics 2; proposed by the calculator thread, AC-198 and AC-199 added by the spec thread from the M-39 row, accepted D-70):
- AC-192 Given the distributions Student t (`tpdf`, `tcdf`, `invt`), chi-square (`chi2pdf`, `chi2cdf`, `invchi2`), F (`fpdf`, `fcdf`, `invf`), exponential (`exppdf`, `expcdf`), continuous uniform (`unifpdf`, `unifcdf`) and geometric (`geompdf`, `geomcdf`), then each works from a typed expression.
- AC-193 Given a hypothesis test, then it returns rows with the statistic, degrees of freedom, p-value and a decision at α (default 0.05): z-test, 1-sample t, 2-sample t (Welch; pooled as an option), paired t, 1-proportion and 2-proportion z, chi-square goodness of fit, chi-square independence (matrix input).
- AC-194 Given a confidence interval (z, t, 2-sample t, 1-proportion, 2-proportion), then it is returned at the chosen confidence level.
- AC-195 Given one-way ANOVA, then it returns F, p and the SS and MS table. Given a linear regression, then it also returns the slope's t-test and p-value.
- AC-196 Given the one-line functions mode, `percentile(list, p)`, iqr, skewness, kurtosis, weighted mean and a frequency table (histogram bins), then each works in `calculate()`.
- AC-197 Given Tools on web and phone, then a Stats page has forms for tests, intervals and ANOVA. Every number in the tests is cross-checked against SciPy reference values computed in the cloud, or against published table values where SciPy is not available, saying which.
- AC-198 Given a list, then a histogram and a box plot (minimum, quartiles, median, maximum, outliers by the 1.5 × IQR rule) can be drawn on the graph, on web, and on the phone graph.
- AC-199 Given two lists, then cubic, quartic, logistic and sinusoidal regressions are available beside the M-30 ones, each with its fit sent to the graph and cross-checked against a reference fit.

AC for M-40 (graphing 2; proposed by the calculator thread, AC-253 and AC-254 added by the spec thread from the M-40 row, accepted D-71):
- AC-229 Given an implicit entry such as x^2 + y^2 = 9 or y^2 = x^3 - x, then F(x, y) = 0 is drawn on web and phone and redrawn on pan and zoom.
- AC-230 Given an inequality (y > f(x), y <= f(x), x < 3, or in two variables like x^2 + y^2 < 4), then its region is shaded in the entry's colour, with a dashed edge when strict and a solid edge for ≤ and ≥; several shaded entries can overlap.
- AC-231 Given a free name in an entry (y = a·sin(b·x)), then it gets a slider with min, max and step; moving it redraws live; values are stored with the graph.
- AC-232 Given a point entry such as (2, 3) or [(0,0), (1,2)], then the points are drawn.
- AC-233 Given any new entry kind, then it is stored in graph state and validated on load, and graphs saved before this milestone still load.
- AC-234 Given an implicit curve on a 1000 × 600 graph, then it draws in under 100 ms in the cloud (best of 5). Before and after screenshots on web; A54 checks listed in the pull request.
- AC-253 Given a function entry, then its derivative curve can be switched on as a second curve, and a tangent line can be drawn at a chosen x, showing the point and the slope; both follow slider changes.
- AC-254 Given a sequence entry, explicit (u(n) = n^2) or recursive (u(n) = u(n-1) + 2 with u(1) given), then its terms are plotted as points over a chosen n range and listed in the table view.

AC for M-41 (differential equations; proposed by the calculator thread, accepted D-72):

- AC-235 One-line solve: `odesolve(f, x, y, x0, y0, x1)` gives y(x1) for y' = f(x, y) by adaptive RK45 (Dormand-Prince). A system or higher order works with lists: `odesolve([v, -y], t, [y, v], 0, [1, 0], pi)` returns [y, v] at t1.
- AC-236 Accuracy: results agree with closed forms (y' = y, y' = -2xy, logistic) to 1e-8 relative, and with SciPy `solve_ivp` (RK45, tight tolerances) on a non-linear system, values hard-coded in tests.
- AC-237 Slope field: a graph entry `y' = f(x, y)` (or `dy/dx = f(x, y)`) draws short slope segments on a grid over the window, on web and phone, redrawn on pan and zoom. Sliders in f work.
- AC-238 Solution curves: an entry `y' = f(x, y); (x0, y0)` also draws the solution through that point both ways across the window, stopping cleanly where it leaves the view or blows up.
- AC-239 Tools > ODE on web and phone: f, x0, y0, x1 and number of rows. It shows a table of x and y (and each component for systems) and can send the solution curve to the graph.
- AC-240 Errors and limits: blow-up, step size too small (stiff) or the step budget give a named error instead of a wrong number. Screenshots before/after and A54 checks in the PR.

AC for M-42 (3D graphs, web first; proposed by the calculator thread, accepted D-73):

- AC-241 Given the web graph page, then a fourth kind "3D" draws z = f(x, y) as a shaded surface mesh with hidden parts behind (depth-sorted), coloured by height from theme tokens, in Forge's own canvas code (no WebGL or 3D library, no new dependency). Up to 3 surfaces.
- AC-242 Given a 3D graph, then drag rotates, wheel or pinch zooms, Reset returns to the default view, x/y/z ranges can be typed, and the three axes show ticks and labels.
- AC-243 Given x(u, v), y(u, v), z(u, v) or x(t), y(t), z(t) entries, then parametric surfaces and 3D space curves draw with typed u, v or t ranges.
- AC-244 Given a free name in a 3D entry, then a slider appears as in AC-231. Points where f is undefined leave holes. Hovering the surface shows (x, y, z) of the nearest mesh point.
- AC-245 Given a 3D graph, then it is stored with the graph (forge_graph_v1) and survives a reload. On the phone the 3D kind shows a short "3D graphs are on the web for now" note and its entries pass through the phone store unchanged.
- AC-246 Given a 60 x 60 mesh, then projecting and depth-sorting one frame takes under 50 ms (best of 5 in tests). Screenshots (before, after, narrow) and an A54 check of the phone note are in the PR.

AC for M-43 (finance: time value of money; proposed by the calculator thread, accepted D-74):

- AC-247 Given any four of N, I% (yearly), PV, PMT and FV plus P/Y, C/Y and payments at end or beginning, then the fifth is solved (cash paid out is negative), matching closed forms and fixed reference values to 1e-9 relative.
- AC-248 Given one-line functions `tvmn`, `tvmi`, `tvmpv`, `tvmpmt` and `tvmfv` (same arguments, P/Y, C/Y and begin optional), then each works from a typed expression and gives the same answer as the Tools form.
- AC-249 Given cash flows, then `npv(rate%, cf0, [cf1, ...])` and `irr(cf0, [cf1, ...])` work. `irr` with no sign change, or no root, gives a named error.
- AC-250 Given a loan, then an amortization table (payment, interest, principal, balance) for payments n1..n2 with totals, and `bal`, `sumint` and `sumprn` one-line functions. `eff(nominal%, C/Y)` and `nom(effective%, C/Y)` convert rates.
- AC-251 Given Tools > Finance on web and phone, then a TVM form solves the field left blank, plus a cash-flow form (NPV, IRR) and the amortization table.
- AC-252 Given impossible inputs (no rate solves it, N not positive, P/Y 0), then a named error shows. Screenshots and A54 checks are in the PR, and the Assistant lane is told the new names.

### F-25 Activity date ranges (item 6) · Must
Example: `6-rates-activity-assistant.png`.
- AC-108 Given the Activity page, then range chips show: Today, 7 days, 30 days, 3 months, 12 months, All. It opens on 30 days. The choice works together with the existing type filter and with paging.
- AC-109 Given the activity endpoints, then they accept `from` and `to` timestamps, parameterized, and keep the member-sees-own rule.
- AC-110 Given a range with nothing in it, then the page says "No activity in this range".

### F-26 Exchange rates: many currencies against CAD (item 7) · Must
Example: `6-rates-activity-assistant.png`.
- AC-111 Given the Exchange rates widget, then it lists several currencies at once, each as "1 unit in CAD", with the day's change, the date and the source.
- AC-112 Given a new widget, then it shows USD, EUR, GBP, CHF, JPY, CNY, AUD.
- AC-113 Given the widget's settings, then any currency the Bank of Canada publishes daily can be switched on or off and re-ordered. The 24 on its daily table (read 2026-11-20 page): AUD, BRL, CNY, EUR, HKD, INR, IDR, JPY, MYR, MXN, NZD, NOK, PEN, PLN, SGD, ZAR, KRW, SEK, CHF, TWD, THB, TRY, GBP, USD. [VERIFY the series codes against the Valet list at build time; only 10 codes were confirmed.]
- AC-114 Given an existing single-pair widget, then it keeps working and shows its one currency in the new layout.
- AC-115 Given one currency fails to load, then the others still show and the failed row says "unavailable".

### F-27 To-dos you can change from Forge (item 8) · Must
- AC-116 Given any signed-in user, then they have a private to-do list in Forge: add, mark done, drop, with cursor pagination. No user can read or change another user's list (tested with two users).
- AC-117 Given the automation owner (`automation_owner_username`, today `forge_tester`; Michael will replace that login with his own later, D-52), then their list in Forge is the list in the automation repo (`state/todos.json`): what Forge shows is read from there, and add, done and drop from Forge are applied there.
- AC-118 Given a change the owner makes in Forge, then it reaches the automation repo's `main` within 60 seconds through `scripts/todos.py`, and the next brief's Today block shows it. Forge never writes the JSON itself (D-41).
- AC-119 Given the repo cannot be reached, then the change is refused with a clear message and nothing is lost or half-written; the list shows its last known state marked stale.
- AC-120 Given an item marked done that is reusable in the automation list, then it behaves as that list defines (returns to open with a done count); Forge shows what the repo says after the change.
- AC-121 Given the dashboard To-dos widget, then it can add and tick off items, for any user, from the same list.
- AC-122 Not in scope: booking an item on a calendar day from Forge.

### F-28 "My day" column on wide screens (items 14, 15) · Must
Example: `5-users-my-day.png`.
- AC-123 Given a window 1536 px wide or more, then a right-hand column 18 rem wide shows on every signed-in page: today's and tomorrow's events from the user's own calendar, then the user's own open to-dos with a box to add one.
- AC-124 Given the column, then it shows only the signed-in user's data. A test signs in as a second user and sees none of the first user's events or to-dos.
- AC-125 Given the arrow on the column, then it folds to a thin strip and the choice is remembered on that device.
- AC-126 Given a window narrower than 1536 px, then the column is not shown and no page layout changes.
- AC-127 Given a to-do ticked or an event added in the column, then the dashboard widgets and the Calendar page show the same change without a reload.

### F-29 Users page uses the width (item 13) · Must
Example: `5-users-my-day.png`.
- AC-128 Given the admin Users page at 1280 px or wider, then users are a table: avatar, display name and username, email, role, joined, last active, storage used (bar with the numbers on hover), and the actions menu at the row's end.
- AC-129 Given the page, then a search box filters by name or email (the API already supports it) and paging still works.
- AC-130 Given a narrow window or phone width, then each user is a stacked card with the same facts.

### F-30 Assistant can fill the page (item 16) · Must
Example: `6-rates-activity-assistant.png`.
- AC-131 Given the Assistant box, then a button at its top left opens the Assistant across the whole content area (route `/assistant`) with a multi-line typing box; the same button shrinks it back.
- AC-132 Given a conversation started in either size, then it is still there after switching size. *Superseded by D-79: the page shows saved conversations; the panel keeps its own unsaved chat, still there after Shrink.*
- AC-133 Given the typing box in full size, then Enter sends and Shift+Enter makes a new line.

### F-31 What the Assistant can do (item 17) · Should
Today it has 14 skills: help, explain, answer, navigate, search, list/create/delete events, list/create/delete notes, unread and mark-read notifications, recent files. Additions Michael accepted on 2026-12-08 (Q-43, all seven): play music (track, album, playlist; pause, next), to-dos (list, add, done), exchange rate lookup, calculate (through the F-22 engine), read me today's brief, project status, storage and backup facts. AC are written at the start of M-26, as an addition through decisions.md, once M-21 and M-27 exist to build on. The existing note skills move onto note kinds (M-03) and token scopes (M-10) instead of keeping a second path.

(AC and decision numbers in this section were moved by D-69: they were AC-159 to AC-187 and D-63 in PR 86.)

**Skills and AC for M-26: approved by Michael on 2026-12-08 (D-68; Q-51 and Q-52 answered with the defaults).** Code facts read from `main` at 8b59810. Ten new skills in the existing registry (`buildAssistantSkills`), 24 in all. Every one runs in Forge after the model picks it, as the signed-in user, through the service the REST route uses, so it works the same with Claude or the local model. "To Anthropic" is what a new skill adds to the request: in every case nothing; the request still carries only the question, up to 6 earlier turns and the fixed skill catalog (`docs/assistant.md`). With `assistant_provider=local` nothing goes out at all.

| Skill | Args | Tier | What the user sees | Who may use it | To Anthropic | On failure |
|---|---|---|---|---|---|---|
| `play_music` | `what`: track, album or playlist; `query` (text) | Read | The match starts in the player on the device that asked; the reply names it, with a link to Music | Any user: own tracks, own playlists, shared playlists they can open | Question only | No match: says so. Several: up to 5 to tap. Browser blocks sound: a Play button |
| `music_control` | `action`: pause, resume or next | Read | The player on that device pauses, resumes or skips | Any user | Question only | Nothing loaded: "Nothing is playing" |
| `list_todos` | none | Read | Open to-dos, oldest first, stale ones marked, link to the full list | Any user, own list. The automation owner's list is the automation repo's (D-42) | Question only | Repo unreachable: last known list, marked stale with its time |
| `add_todo` | `text` (1 to 500 characters) | Create | "Added to your list". For the owner: "Saving", then "Saved" when the push lands | Any user, own list | Question only | Refused with a plain message; nothing half-written (AC-119) |
| `done_todo` | `text` | Confirm | A card "Mark 'buy milk' done?"; after Confirm it is done, reusable items reopen with a done count (AC-120) | Any user, own list | Question only | No match or several: no card, the reply says so with up to 5 choices. Already closed: says so |
| `exchange_rate` | `from` (currency code), `to` (default CAD), `amount` (default 1) | Read | "50 EUR = 73.12 CAD", the rate, its date and "Bank of Canada" | Any user | Question only | Currency the Bank does not publish: says so. Bank down: cached rate marked stale, else "unavailable" |
| `calculate` | `expression` (F-22 syntax) | Read | The expression as Forge read it and the answer, worked out on the device by the SDK engine, with "Open in Calculator" | Any user | Question only | The engine's named error (AC-89) |
| `todays_brief` | none | Read | Today's brief (weekend brief on Saturday and Sunday) opened in the reader | Any user, own reports; in practice the admin who owns the briefs (D-24) | Question only (Q-51) | None yet today: says so and links the latest with its date |
| `project_status` | `name` (optional) | Read | Each project's status, next step and how old the note is; with a name, that one project | Any user: own Forge projects. The automation owner also gets the focus projects | Question only | GitHub unreachable: last copy marked stale. Unknown name: says so with the names to pick |
| `storage_status` | none | Read | Own storage used against quota. Admins also: the storage drive's use, the last good backup and whether it is overdue, and where the Library and backup copies live | Any user: own figures. Admins: drive and backup facts | Question only | No backup recorded: says so |

Common to every new skill:
- AC-200 Given any new skill, then it is one more entry in `buildAssistantSkills` (no second registry), runs as the caller through the same service as the matching REST route, and gives the same result whichever model picked it.
- AC-201 Given a request to Anthropic, then it contains nothing a new skill reads or returns: no track or playlist names, to-do text, brief text, project notes, storage figures or rates. Skill arguments are free text matched inside Forge, and the catalog lists no user data (tested by capturing the outgoing body with seeded data).
- AC-202 Given a new skill's reply, then its one-line `message` holds fixed words, counts, dates, public rates and only item text the user typed in that question; the rest is in `data`. Clients send `message` back as history, so this keeps hub text off the wire.
- AC-203 Given two users, then neither can reach the other's tracks, private playlists, to-dos, reports, projects or storage figures through any skill (a two-user test per skill).

Play music:
- AC-204 Given "play the album Kind of Blue", then `play_music` returns `data.kind: "play"` with the caller's tracks whose album tag matches, in the order the files were added [ASSUMED: tags carry no track number], and the web and phone players start that queue. Matching ignores case; an exact name beats a partial one. Tracks and playlists work the same way.
- AC-205 Given a query that matches several items equally, then nothing plays and the reply lists up to 5 to tap; given no match, it says so. Another user's private playlist never matches.
- AC-206 Given "pause", "resume" or "next song", then `music_control` returns `data.kind: "player"` and the player on the device that asked does it. The server keeps no player state and sends no WebSocket message (D-19).
- AC-207 Given the browser refuses to start sound (no recent tap), then the reply shows a Play button that starts the queue.

To-dos:
- AC-208 Given "what's on my to-do list", then `list_todos` shows the caller's open items from `TodoService` (the table, or the automation list for the owner), oldest first, stale ones marked, with a link to the full list.
- AC-209 Given "add buy milk to my to-dos", then `add_todo` runs at once through `TodoService::add`. For the automation owner the reply carries the job id; the Assistant shows "Saved" or the error when `GET /api/v1/todos/jobs/:id` finishes, and the next brief's Today block shows the item (AC-118).
- AC-210 Given "mark buy milk done", then `done_todo` matches the caller's open items by text and shows a Confirm card naming the item; `TodoService::done` runs only after Confirm.
- AC-211 Given the automation repo cannot be reached, then add and done are refused with a plain message and nothing is half-written (AC-119, NF-17).

Exchange rate:
- AC-212 Given "how much is 50 euros in Canadian", then `exchange_rate` answers from `ExchangeRateService` (the Bank of Canada daily rate): amount to 2 decimals, rate to 4, with the rate's date and source.
- AC-213 Given two currencies that are not CAD ("USD to EUR"), then the rate is worked out through CAD from the same day's two rates and the reply says so; given a currency the Bank does not publish, the reply says so.
- AC-214 Given the Bank cannot be reached, then a cached rate is used and marked stale with its date; with nothing cached, the reply says "unavailable".

Calculate:
- AC-215 Given "what's 15% of 80" or "sqrt(2) times pi", then the model writes the expression and `calculate` returns `data.kind: "calculate"` with it. Forge has no server-side evaluator and none is added: the web and phone client evaluates the expression with the SDK math engine (F-22) and shows the expression and the answer, so a misread question is visible, with "Open in Calculator" carrying the expression.
- AC-216 Given an expression the engine rejects, then the reply shows the engine's named error (AC-89) and nothing crashes. Angles are in radians unless the question says degrees.

Today's brief:
- AC-217 Given "read me today's brief", then `todays_brief` opens the caller's report note for today in the reader, picked by the same rule as the Today's brief card (AC-58, the user's own timezone), with its date in the reply. The brief text is not sent to the model and not summarised by it (Q-51).
- AC-218 Given no brief yet today, then the reply says so and links the latest with its date; given a user with no reports, it says there are none.

Project status:
- AC-219 Given the automation owner asks "project status", then `project_status` lists the focus projects from `AutomationStateService` (status, maturity, next step, note age) in focus order, then their Forge projects with status (active, shipped, paused, retired).
- AC-220 Given "status of forge", then only that project; given a name that matches none, the reply says so with the names to pick.
- AC-221 Given any other user, then only their own Forge projects; the focus projects are never shown to them (tested).
- AC-222 Given GitHub cannot be reached, then the last copy is shown marked stale with its time.

Storage and backup facts:
- AC-223 Given any user, then `storage_status` shows their own storage used against their quota.
- AC-224 Given an admin, then it also shows the storage drive's use (from `SystemStatsService`), the last good backup time and "overdue" past 26 hours (the `BackupAlertService` limit), and fixed pointers: the Library page link and "backup copies are on the 4 TB drive in `forge-backup`". A member asking about the server or backups gets only their own line.
- AC-225 Given the skill, then it reads only `SystemStatsService`, the user's row and the backup timestamp file. It takes no path argument and never lists or opens anything in `/srv/library`, `/srv/models`, `/mnt/storage` or the backup copies; the personal files on the 4 TB drive are never touched (Michael's rule).

Note skills on note kinds and token scopes:
- AC-226 Given `list_notes`, then it takes optional `kind` and `state` (the M-03 values, as enums) and calls `NoteService::listNotes` with `NoteListFilter`, the same path as `GET /api/v1/notes`; archived notes show only when asked for.
- AC-227 Given `create_note`, then it takes an optional `kind` (default note) and saves in state inbox with server-set source `assistant`, so it shows in the Inbox like any other capture. (Today it saves as filed.)
- AC-228 Given an API token on `POST /api/v1/assistant`, `GET /api/v1/assistant/jobs/:id` or `POST /api/v1/assistant/confirm`, then it is refused whatever its scopes: these routes name no scope (D-17), so a token holding `notes:read` or `inbox:write` cannot reach delete, calendar or the new skills through the Assistant (D-07). Tested.

### F-32 Assistant usage statistics (item 18) · Must
Example: `6-rates-activity-assistant.png`.
- AC-134 Given every assistant request, then Forge records one row: time, user, provider, model, skill, input and output tokens, cost in USD, duration, and whether it worked. No question text and no answer text is stored.
- AC-135 Given the dashboard, then an "Assistant usage" widget shows this month's spend against the cap, requests today and this month, and the model in use.
- AC-136 Given the usage page (`/assistant/usage`), then it shows, for a chosen range (7 days, 30 days, 3 months, 12 months): spend and requests per day as a chart, and totals by model, by skill and by user, plus failures and average duration.
- AC-137 Given a member who is not an admin, then the widget and page are not offered and the endpoints return 403 (Michael, 2026-12-08).
- AC-138 Given a month, then the ledger's totals equal the sum of that month's rows, per user and overall (tested).

### F-38 Assistant budgets per user (Michael, 2026-12-08) · Must
Each month the admin may use USD 150 of Claude, every other user USD 10, and all users together never more than USD 200.
- AC-152 Given a user who is not an admin, when their Claude spend this month reaches USD 10, then their next questions are answered by the local model and the answer says which model wrote it; other users are not affected.
- AC-153 Given the admin, then the same happens at USD 150.
- AC-154 Given total Claude spend this month reaches USD 200, then every user's questions go to the local model until the month ends, even if their own budget has room.
- AC-155 Given two requests in flight at once near a limit, then the total still does not pass USD 200: each call reserves an estimated cost before it is sent and settles to the real cost after (tested with two workers).
- AC-156 Given the three amounts, then they are config keys (`assistant_claude_admin_cap_usd` 150, `assistant_claude_user_cap_usd` 10, `assistant_claude_total_cap_usd` 200); the old `assistant_claude_monthly_cap_usd` is read as the admin amount if the new key is absent.
- AC-157 Given a user, then the Assistant shows their own spend and budget for the month ("$1.20 of $10"); only the admin sees everyone's (Michael, 2026-12-08).
- AC-158 Given a new month (server local month, as today), then every budget starts again at zero.

### F-16 Report reader, added detail (item 19) · Must
F-16 and AC-53 to AC-58 stand. Added for "the format is awful for reading". Example: `4-notes-reader-fonts.png`.
- AC-139 Given a report in the reader, then body text is 17 px (web) with line height 1.7, at most 68 characters per line, with space between paragraphs; headings are visibly larger and bolder than body text, second-level headings carry an accent rule; lists are indented with bullets or numbers; tables scroll sideways inside the page; code is in a monospace box.
- AC-140 Given every other place Markdown is shown (project description, README, profile bio, notes, chat), then headings, lists, links and code are styled by the same shared Markdown styles. Today the `prose` classes do nothing because the typography plugin is not installed.
- AC-141 Given the reader, then it uses the reading font the user picked (F-33).

### F-33 Fonts you can choose, including a dyslexia font (item 20) · Must
- AC-142 Given Appearance on web and phone, then a Font choice offers: Inter (default), OpenDyslexic, Atkinson Hyperlegible, Lexend, and the device's own font. Each option is shown in its own font.
- AC-143 Given a font is picked, then all text in the app uses it at once and after a reload, with no flash of the old font on load (web).
- AC-144 Given the choice, then it is stored per device, like the theme.
- AC-145 Given every font, then it is served by Forge itself (no outside font host) and works offline.
- AC-146 Given OpenDyslexic (wider letters), then the header, sidebar, buttons, tables and the chat do not overflow or clip at 1280 px and at phone width. Screenshots in the PR.

### F-34 Notes list items stand apart (item 21) · Must
Example: `4-notes-reader-fonts.png`.
- AC-147 Given the Notes list on web, then each note is its own bordered, rounded card with an 8 px gap; the open note has an accent border and bar. Lesser dividers (inside the reader, between meta lines) use the subtle border colour, so the note borders are the strongest lines in the list.
- AC-148 Given each card, then it shows title, one preview line, a kind label (Note, Idea, Bookmark, How-to, Config, Brief) and a short date.
- AC-149 Given the phone notes list, then rows are cards with the same facts.

### F-35 Calendar page tidy-up and per-user check (items 12, 15) · Must
- AC-150 Given the Calendar page, then it has the same outer padding as other pages and its controls row starts with the month navigation (the title moved to the header, AC-69).
- AC-151 Given two users, then neither sees the other's events on the Calendar page, the calendar widget, My day, or through the Assistant. (The server already scopes events by owner; this AC adds the cross-user test.)

### F-36 Phone photo backup and video hosting (item 10) · Won't (this version)
Later phase. No AC yet.

### F-37 Family calendar link, sync and shared Google calendars (item 11) · Won't (this version)
Phase 7. Needs its own Brief and a design talk with Michael. The repo is `mikeyb20/family-calendar`. No AC yet.

### UI/UX notes
- All new colours come from theme tokens and must pass the existing contrast tests in every theme and mode.
- Empty and error states are named in the AC of each feature.

### Non-goals
Redesigning pages not named above; changing the phone tab bar; any calendar sharing.

### F-40 Library inside Forge (item 26) · Must (approved 2026-12-08, D-77; build waits for the launch and a go; not built)

Michael, 2026-12-08: "With this being powered by kiwix, are we able to fit that navigation inside where the other tabs are? Or will it always go to another page like this? I think we should be able to keep it on the main page without leaving and be able to keep the colour themes continuing."

Today the Library link opens kiwix-serve in a new tab: a separate white site with its own toolbar (`Sidebar.tsx`, `libraryApi.url()`; phone: More > Tools > Library opens the browser). Kiwix is live on homebox with 74 books (coordinator's report, 2026-12-08).

Example: `phase-6-examples/7-library.png`.

How it works (D-75):
- Library becomes a normal Forge page at `/library`, in the side menu like every other tab, same tab, Forge header and theme.
- kiwix-serve stays the engine. Forge does not copy or re-index the books.
- The page talks to kiwix-serve straight from the browser, same origin, using its documented endpoints: book list `catalog/v2/entries` (OPDS XML), full-text search `search?pattern=&format=xml` (with `books.name` for one book), title suggestions `suggest?content=&term=` (JSON). No new C++ route is needed for the web page.
- An article shows in a frame inside the Forge page (`content/BOOK/PATH`). Because the frame is same origin, Forge adds a small style sheet to each article as it loads: Forge background, text and link colours from the theme tokens, and the chosen font (F-33). Images and page layout stay the book's own.
- kiwix-serve moves from `/library` to `/kiwix` so Forge owns `/library` (D-76). One paste block for Michael at deploy.
- Unchanged: kiwix-serve has no login and is reachable only on the tailnet. The Forge page needs a Forge login; the raw `/kiwix/` address does not.

Limits to expect: books are written for a white page. In dark themes some tables, diagrams and info boxes with fixed colours will look off. The "Page colours" switch shows the book's own look for those pages. Books that are web apps (for example some Stack Exchange or video packs) run inside the frame as they are.

AC (web, M-44):
- AC-255 Given a logged-in user on web, when they pick Library in the side menu, then `/library` opens in the same tab inside the Forge shell (header reads "Forge / Library"); no new tab opens.
- AC-256 Given the page, then it lists every book kiwix-serve reports (title, description, size, icon where the book has one), with a count and a filter by category where books carry one.
- AC-257 Given text typed in the search box, then full-text results from all books in one language show as title, book name and snippet, 25 per page with "more". The language is English by default; when the library holds books in more than one language a language picker shows, and a search never mixes languages (kiwix-serve refuses that, D-78). A book page offers the same search limited to that book, with title suggestions while typing. If kiwix-serve refuses a search, its reason is shown in plain words, not a blank list.
- AC-258 Given a result or a book is picked, then the article shows inside the Forge page; the address becomes `/library/read/BOOK/PATH`, so reload, browser Back and a copied link all return to the same article.
- AC-259 Given a link inside an article to another article, then it opens in the same frame and the address and the breadcrumb follow; a link to an outside website opens in a new tab.
- AC-260 Given any theme, light or dark, and any font from F-33, then the Forge shell around the article is fully themed and the article's background, text and link colours come from the theme tokens; switching theme or font updates the open article without a reload. Tested for all four palettes in both modes.
- AC-261 Given the "Page colours" switch set to "Book", then the article shows with its own colours; the choice is remembered on that device.
- AC-262 Given kiwix-serve is not reachable at `/kiwix/`, then the page shows "Library is not set up" with the pointer to `docs/offline.md`, and nothing else on Forge breaks. The old `/library/` address still opening raw Kiwix (before the box change) is detected the same way.
- AC-263 Given a narrow window (phone width in a browser), then books, results and the article each use the full width and the article tools fold into one row.
- AC-264 Given the server's security headers, then Forge pages still cannot be framed by other sites; only Forge framing its own origin is allowed (test on the header values).

AC (phone app, M-45):
- AC-265 Given the phone app, then More > Tools > Library opens a Library screen inside the app (books, search, results) instead of the browser.
- AC-266 Given an article is opened on the phone, then it shows in an in-app web view with the Forge theme colours and font applied, Back returns to the results, and outside links open in the browser. Needs a new APK and an A54 check.

Technical notes:
- SDK: `packages/forge-sdk/src/api/library.ts` grows `KIWIX_PATH = '/kiwix/'`, `books()`, `search()`, `suggest()` and the OPDS/XML parsing as pure functions with tests on saved sample replies. `libraryApi.url()` stays for the raw address.
- Web: new `frontend/src/pages/LibraryPage.tsx` and `components/library/*`; `App.tsx` route `/library/*` replaces `LibraryNotSetUpPage` (its text moves into the new page's empty state); `Sidebar.tsx` Library becomes a normal nav item; `AssistantPanel.tsx` no longer treats `/library` as outside the app.
- Theme style sheet: built from `resolveTheme()` in `forge-sdk/src/design/tokens.ts` by one pure function, shared by web and phone.
- Server: `SecurityHeadersMiddleware` keeps `X-Frame-Options: DENY` and `frame-ancestors 'none'` on Forge's own pages. The kiwix frame is served by kiwix-serve, not Forge, so no header change is expected; AC-264 proves it.
- Phone: `react-native-webview` is a new dependency (none today), so M-45 needs a new APK.
- Box (Michael, paste block written by M-44 into `docs/offline.md` and `deploy/offline/kiwix-serve.service`): `--urlRootLocation=/kiwix`, `tailscale serve --set-path /kiwix`, remove the `/library` path.
- Checked on homebox 2026-12-08 (Michael's paste): a content page answers 200 with `Content-Security-Policy: default-src 'self' data: blob: about: 'unsafe-inline' 'unsafe-eval'; sandbox allow-scripts allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads;` and no `X-Frame-Options`. So the page can be framed by Forge, the frame keeps its origin (`allow-same-origin`) and an added style sheet is allowed (`'unsafe-inline'`): the frame design in D-75 holds. `catalog/v2/entries` answered.
- Checked on homebox 2026-12-08 (Michael's second paste): the service runs `/usr/local/bin/kiwix-serve`, kiwix-tools 3.8.2 (the 3.2.0 seen earlier is an older copy in `/usr/bin`). `search?format=xml` answers in XML. A search over all books is refused with "Two or more books in different languages would participate in search", so every all-books search sends `books.filter.lang` (D-78).
- [VERIFY] in M-44: whether kiwix-serve also caps how many books one search may cover on this box (`--searchLimit`); if it does, the page says how many books were searched.

Milestones:

| M-ID | Deliverable | Covers | Done when | Depends on | Size |
|---|---|---|---|---|---|
| M-44 | Library page on web: books, search, in-page reader, theme carried into articles, box paste block | AC-255 to AC-264 | SDK and frontend suites green; screenshots (books, results, article in a dark and a light palette, narrow, not set up) in the PR; smoke step added | Phase 6 on main | M |
| M-45 | Library screen in the phone app with in-app reader | AC-265, AC-266 | Mobile suite green; APK built; A54 check listed | M-44 | M |

Not in this feature (Q-57): library results in the main Forge search bar, and an Assistant skill that looks things up in the library. Both need a Forge server route to kiwix-serve and are left for later.

Run prompt M-44: "Read `docs/spec/phase-6-next-version.md` F-40 and `docs/offline.md`. Build the web Library page to AC-255 to AC-264. Files in scope: `packages/forge-sdk/src/api/library.ts` (+ tests), `frontend/src/pages/LibraryPage.tsx`, `frontend/src/components/library/*`, `App.tsx` route, `Sidebar.tsx`, `pageTitles.ts`, `AssistantPanel.tsx`, `deploy/offline/kiwix-serve.service`, `docs/offline.md`, `e2e/smoke/core.mjs`. For cloud tests and screenshots run a real kiwix-serve with a small ZIM if the download host is reachable, else a stub server that replays saved replies; say which in the PR. Do not add a C++ proxy. Do not touch homebox. Follow Merge checks (D-56)."

Run prompt M-45: "Read F-40. Build the phone Library screen to AC-265 and AC-266 with `react-native-webview`, reusing the SDK functions and the theme style sheet from M-44. Do not change the web page. Follow Merge checks (D-56); the APK build and A54 check go on the launch list."

### F-41 Calculator: animation, colour and 4D graphs (fix-list item 23, round 2) · Must (approved 2026-12-09, D-80; built, PRs 121 and 126)

Added after launch. Michael approved the round 2 fix plan on 2026-12-09 ("Go with all seven defaults"), which takes item 23 as far as steps 5a and 5b. The plan and its reasoning are in `/mnt/project-files/feedback/forge-fix-plan-round2.md`, item 23. Extends F-39 (M-42, 3D graphs).

The round 2 thread "Add 4D shapes to Forge calculator" built both steps from the plan before these AC existed, so the AC below are written from what merged (D-81). The tests name the plan steps ("5a ...", "5b ..."), not AC numbers: `packages/forge-sdk/src/math/graph4th.test.ts` (5a), `graph4d.test.ts` (5b), `frontend/src/components/calculator/GraphPanel.test.tsx`, `mobile/src/state/calculatorStore.test.ts`.

| M-ID | Deliverable | Covers | Built in | Size |
|---|---|---|---|---|
| M-46 | Round 2 step 5a: play sliders, colour by a second expression, complex `w = f(z)` surfaces, examples list | AC-267 to AC-273 | PR 121 (f71b993) | M |
| M-47 | Round 2 step 5b: 4D entries, rotation in six planes, three projections, colour by w, gallery, versioned saved state | AC-274 to AC-280 | PR 126 (068397d) | L |
| M-48 | Phone follow-up: play/pause and speed on phone graph sliders | AC-281, AC-282 | PR 130 (76e84bf) | S |

Not in this round (logged in the plan as later): `w = c` slices, isosurfaces, 5 to 8 dimensions, drawing 3D or 4D on the phone. Play/pause on the phone's graph sliders was added as a follow-up (M-48, D-82).

AC for M-46 (web):

- AC-267 Given any slider in graph mode or 3D mode on the web, then it has a play/pause button, and the panel has one speed pick (0.25x, 0.5x, 1x, 2x, 4x). Playing sweeps min to max and back, one sweep in 4 s at 1x, and the graph redraws each frame. Play state is per visit and is not saved.
- AC-268 Given a slider is playing, when the browser tab is hidden, then every playing slider stops.
- AC-269 Given the SDK `stepSlider`, then it returns the next value and direction deterministically: it bounces at the ends, never leaves min..max, and counts a long gap between frames as 100 ms (tested without a browser).
- AC-270 Given a 3D surface, parametric surface or curve, then "colour by" takes a second expression (x, y, z and the shape's u, v or t; free names get sliders) with a ramp or wheel pick. Ramp spans the lowest to the highest value in theme colours (info to accent); wheel reads the value as an angle. Blank means no extra colour. A bad colour expression shows a named error on that entry. A colour key under the canvas shows the range.
- AC-271 Given a 3D entry written `w = f(z)`, then z = x + iy over the box, height is |w| and colour is the angle of w on the wheel; poles are holes, not errors; a quad across the -pi/pi seam keeps the seam colour. `w = f(z)` written in x or y is a named error.
- AC-272 Given the 3D panel, then an Examples list fills entries, colour, box and sliders: two complex functions, a ripple to play, a bowl coloured by distance, and a sphere with a travelling colour wave. Every example compiles and has a valid box (test).
- AC-273 Given saved 3D graphs, then entries gain optional `color` and `colorMap`; graphs saved before load unchanged; junk in those fields is dropped. Frame time: goal 16 ms for the complex example at the default 40 x 40 mesh; the test bound is 48 ms, best of 12, because the 16 ms bound failed at times on a busy cloud box. Screenshots in `/mnt/project-files/calculator/round2/` (`5a-*`). The phone is unchanged: it keeps 3D entries, passes the new fields through and shows its 3D note.

AC for M-47 (web):

- AC-274 Given the 4D kind beside 3D on the web, then an entry `(x, y, z, w)` in u and v is a surface and in t is a curve; using both is an error; free names get sliders. Two named shapes are entries too: `tesseract` (16 corners, 32 edges) and `calabiyau(n)` for a whole n from 2 to 6 (n squared patches of z1^n + z2^n = 1). Up to 3 entries.
- AC-275 Given the SDK rotation for the six planes (xy, xz, xw, yz, yw, zw, applied in that order), then every plane rotation and any combined turn is a 4x4 orthonormal matrix with determinant 1, a plane turn moves only its two axes, and 0 and 360 degrees are the identity (tests).
- AC-276 Given the projection switch, then Perspective (eye on the w axis at 2.5 x the box size), Flat (drop w) and Stereographic (from the pole of the point's own 3-sphere, so circles stay circles) map 4D points to 3D, which then go through the 3D view. Tested: unturned tesseract corners land at (+-5/4, ...) for w = 1 and (+-5/6, ...) for w = -1; after a 90 degree xw turn the corner (1, 1, 1, 1) lands at (-5/4, 5/4, 5/4); a point behind the eye and the north pole have no image; stereographic edges bend.
- AC-277 Given the 4D panel, then it has turn sliders for xw, yw and zw, Auto-turn (stops when the tab is hidden), the projection switch, a box-size field, and colour by w after the turn, on by default, with a key. Dragging the picture turns the other three planes.
- AC-278 Given the gallery, then tesseract, 3-sphere Hopf fibres (linked great circles on the unit 3-sphere), Clifford torus, Klein bottle (its 3D shadow crosses itself, but w there is +1 and -1) and the Calabi-Yau cross-section (`calabiyau(5)`) each fill entries and settings; every gallery item compiles and draws something in its box (tests).
- AC-279 Given saved graph state, then a 4D graph is `kind: '4d'` with a `hyper` block carrying `version: 1`; it round-trips save then load; a newer version or junk loads the defaults; a graph saved before loads unchanged. Phone: 4D graphs pass through its store untouched and it shows the web-only note (store test).
- AC-280 Given the default mesh, then the frame-time goal is 16 ms and the test bound is 48 ms, best of 12. Measured on the cloud box (dev build, headless Chromium, median of 30 view turns, render and paint; from PR 126): 3D surface 13.8 ms, tesseract 8.8 ms, Clifford torus 17.6 ms, Calabi-Yau 16.2 ms, so two gallery shapes sit just over the goal there. Screenshots in `/mnt/project-files/calculator/round2/` (`5b-*`). Michael trying the gallery on homebox is a hand check.

AC for M-48 (phone; proposed by the calculator thread, accepted D-82):

- AC-281 Given a slider in phone graph mode, then it has play/pause and the panel has one speed pick (0.25x to 4x); playing sweeps and bounces like the web, using the SDK's `stepSlider`. Play state is per visit and is not saved.
- AC-282 Given a slider is playing on the phone, when the app leaves the foreground, then every slider stops and stays paused.

## 3 · Technical

### Architecture
No new component kinds. Web and phone stay thin over the SDK; new shared logic goes in `packages/forge-sdk/src/`; server work follows controller → service → SQL.

```mermaid
flowchart LR
  Web[Web React] --> SDK
  Phone[Phone RN] --> SDK
  SDK[forge-sdk: math engine, chat grouping, fonts, tokens] --> API[Forge server]
  API --> PG[(PostgreSQL)]
  API -->|GET repos, files| GH[GitHub API]
  API -->|todos.py in a clone, git push| AUTO[automation repo]
  API -->|rates| BOC[Bank of Canada Valet]
```

### Stack choices

| ID | Choice | Tradeoff |
|---|---|---|
| D-37 | Brand words leave the data, not just the screens: `BRAND.name`, `byline`, tagline fields are removed from `brand.ts`; emblem assets stay in the repo unused | Cannot leak back through a forgotten screen; putting them back later is a small change |
| D-38 | Page name in the header comes from one route-to-title map; no per-page header code | One place to change; pages keep a hidden `h1` |
| D-39 | Chat grouping is a pure SDK function used by web and phone | One rule set, tested once |
| D-40 | Fonts: `@fontsource/opendyslexic`, `@fontsource/atkinson-hyperlegible`, `@fontsource-variable/lexend` (all OFL-1.1, npm 5.3.1 read 2026-12-08) on web; the same font files through `expo-font` on phone; choice kept per device | Three new font packages and one Expo module; phone needs a new APK |
| D-41 | Forge changes the owner's automation to-do list only by running `python3 scripts/todos.py <add|done|drop>` in a clone of the automation repo on homebox, then `git push`; never by editing JSON | Keeps `todos.py` the only writer and its validation in one place. Costs: a clone, a deploy key with write access to that one repo, Python 3 and git on the box, and a fixed command list in Forge. Alternative (Q-39): write the file through the GitHub API, simpler to host but a second writer |
| D-42 | Other users' to-dos live in a new `todos` table; one `TodoService` with two backends behind one interface (table, automation repo) | One API and one UI for both kinds of user |
| D-43 | Assistant usage: a new `assistant_usage` table written by the existing spend path. Budgets (F-38) extend the existing `SpendLedger`, not a new mechanism: the ledger is keyed by user id, checks the total ceiling first, then the user's own cap, reserves an estimate before each call and settles after; `FallbackLlmClient` already routes to the local model when a cap says no. The ledger keeps persisting to `runtime_config` key `assistant_claude_spend`, now `{month, total_usd, users: {id: usd}}` | Agreed with the thread that built the cap (PR 47); one cap mechanism |
| D-44 | Math: an own engine in `packages/forge-sdk/src/math/` (lexer, Pratt parser, AST, evaluator, compile-to-function for plotting). IEEE doubles, results shown to 12 significant digits. `mathjs` (Apache-2.0, 15.3.0 read 2026-12-08) is a dev dependency of the SDK used only in tests | His ask: own library, checked against a common one. No arbitrary precision and no symbolic algebra in this version |
| D-45 | Graphs are drawn by our own canvas code on web (no chart library). Phone graphing uses `react-native-svg` | No web dependency; one new native module on phone (Q-46) |
| D-46 | GitHub add looks up one named repo with the existing token setting (`GET /repos/{owner}/{name}`; the owner defaults to config key `github_default_owner`). The token is re-issued to cover all his repos, read-only. No list call, no stored repo list | Michael: show exactly what he names, never a general list (D-51) |
| D-47 | Exchange rates: one batch endpoint that takes several series; the service's per-series cache is reused | One round trip per widget |

### Data model

| Table | Columns | Notes |
|---|---|---|
| `todos` (new) | `id`, `owner_id` FK users ON DELETE CASCADE, `text` (1 to 500 chars), `status` open / done / dropped, `once` bool, `created_at`, `updated_at`, `done_at`, `done_count` int | Index `(owner_id, status, created_at DESC, id DESC)`. The automation owner has no rows here |
| `assistant_usage` (new) | `id`, `created_at`, `user_id` FK users ON DELETE SET NULL, `provider`, `model`, `skill`, `input_tokens`, `output_tokens`, `cost_usd` numeric(10,6), `duration_ms`, `ok` bool | Index `(created_at DESC)`, `(user_id, created_at DESC)`. No text of questions or answers |

Migration numbers are labels (D-34): each build takes the next free number.

SDK types: `Message` gains `senderDisplayName`, `senderAvatarPath`. New: `Todo`, `AssistantUsageSummary`, `FontName`, `GithubRepoCandidate`, math `Value` (number, complex, matrix, list).

### Interfaces

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/v1/activity?from=&to=` and the per-user route | as today | Adds `from`, `to` (RFC 3339) to `buildFilterConditions` |
| `GET /api/v1/dashboard/fx/batch?series=FXUSDCAD,FXEURCAD` | signed in | Up to 24 series; each entry has the existing single-series shape or `{series, error}` |
| `GET /api/v1/todos?cursor=&limit=&status=` | signed in | Own list |
| `POST /api/v1/todos` `{text, once?}` | signed in | Add |
| `POST /api/v1/todos/:id/done`, `POST /api/v1/todos/:id/drop` | signed in | Change; 404 for another user's id |
| `GET /api/v1/admin/github/repo?name=` | admin | Looks up one named repo; returns its preview and `already_imported`, or 404 |
| `POST /api/v1/admin/github/repo/import` `{full_name}` | admin | Creates exactly one project |
| `GET /api/v1/assistant/usage/summary?range=7d|30d|3m|12m` | admin | Per-day series and totals by model, skill, user |
| `GET /api/v1/assistant/usage` | signed in | The caller's own month: spent, budget, model. Admin also gets the total and ceiling |

`GET /api/v1/dashboard/todos` stays for one release as an alias of the owner's list, then is removed in M-32.

Config keys (new): `automation_clone_path` (empty = owner list is read-only as today), `automation_git_ssh_key_path`, `python_path` (default `python3`), `git_path` (default `git`).

Process spawning for `todos.py` and `git` reuses the `posix_spawnp` helper that the visual-track service uses for ffmpeg, off the event loop, with a 20 second limit, a fixed argument list (the to-do text is passed as one argv element, never through a shell) and one job at a time.

### Non-functional

| ID | Requirement |
|---|---|
| NF-11 | No brand word from F-18 in any built asset's user-visible text; enforced by a test |
| NF-12 | Every new list endpoint has cursor pagination; every new mutating endpoint needs auth; SQL is parameterized |
| NF-13 | Math engine: at least 400 expressions across checklist rows 1 to 4 and 8 to 11 agree with mathjs to a relative error of 1e-10 or better (1e-6 for numeric integrals, derivatives and regressions). No import of mathjs outside test files (a test greps for it) |
| NF-14 | Graphing: sampling 4 functions at 2,000 points each takes under 10 ms in the SDK benchmark test on the cloud test machine; any single analyse tool returns in under 100 ms. If a budget is missed, that work moves to a Web Worker |
| NF-15 | `assistant_usage` rows older than 400 days are rolled into one row per day, model and skill by a scheduled job |
| NF-16 | All fonts are self-hosted and load with no network beyond Forge |
| NF-17 | To-do changes to the automation repo are all-or-nothing: on any failure the clone is reset to `origin/main` and the user gets an error |
| NF-18 | The My day column adds no request on pages where it is hidden and at most 2 requests when shown |

### Error handling and logging
`SvcResult<T>` and `mapServiceError()` as everywhere. GitHub and Bank of Canada failures map to `badGateway`. A failed `todos.py` run logs the exit code and stderr (never the token or key) and returns `badGateway` with a plain message.

### Test strategy
- SDK (vitest): chat grouping, font tokens, math engine unit tests and the mathjs cross-check, graph sampling benchmark, brand-word test.
- Server (forge-tests): activity range, fx batch with a fake Valet, todos (two-user isolation; automation backend with a fake runner), GitHub import with a fake GitHub (including "no other caller creates projects"), assistant usage rows and summary, cap equals sum.
- Web and phone (component tests): login, header, messaging, notes cards, users table, My day (two users), font picker, calculator screens.
- Screenshots in each visual PR, taken in the cloud with Playwright, in the default theme and one other.
- A54 checks by Michael for M-15, M-16 (phone), M-18, M-31.

### Feature to component map

| Feature | Main files today |
|---|---|
| F-17 | `frontend/src/components/auth/AuthPageLayout.tsx`, `mobile/src/components/BrandHeader.tsx`, `mobile/src/screens/LoginScreen.tsx`, `SignupScreen.tsx` |
| F-18 | `packages/forge-sdk/src/design/brand.ts`, `brandAssets.ts`, `tokens.ts:225-226`, `frontend/src/components/layout/NavBar.tsx:42-47`, `Sidebar.tsx:189-197`, `frontend/src/components/brand/AboutPanel.tsx`, `mobile/src/screens/AboutScreen.tsx`, `MoreMenuScreen.tsx:72`, `frontend/public/brand/`, `frontend/index.html`, `mobile/assets/` |
| F-19 | `NavBar.tsx`, `AppShell.tsx`, each page's `h1` (list in AC-69), `tokens.ts` |
| F-20 | `frontend/src/components/chat/MessageList.tsx`, `mobile/src/components/MessageItem.tsx`, `mobile/src/screens/MessageThreadScreen.tsx`, `packages/forge-sdk/src/api/chat.ts`, `types/chat.ts`, `mobile/src/components/ui/Avatar.tsx` (web gets a matching shared `Avatar`) |
| F-21 | `server/src/services/GitHubService.*`, `ProjectService.cpp`, `AppContext.cpp`, `frontend/src/pages/ProjectsPage.tsx` |
| F-22 to F-24 | `packages/forge-sdk/src/core/calculator.ts`, new `packages/forge-sdk/src/math/`, `frontend/src/pages/CalculatorPage.tsx`, `mobile/src/screens/CalculatorScreen.tsx` |
| F-25 | `server/src/api/ActivityController.cpp:62-85`, `packages/forge-sdk/src/api/activity.ts`, `frontend/src/components/activity/ActivityFeed.tsx` |
| F-26 | `server/src/services/ExchangeRateService.*`, `DashboardController.cpp`, `frontend/src/components/dashboard/FxRateWidget.tsx`, `fxRate.ts` |
| F-27 | `server/src/services/AutomationStateService.*`, new `TodoService`, `frontend/src/components/dashboard/TodosWidget.tsx` |
| F-28 | `frontend/src/components/layout/AppShell.tsx`, new `MyDayRail` |
| F-29 | `frontend/src/pages/AdminUsersPage.tsx` |
| F-30, F-32, F-38 | `frontend/src/components/common/AssistantPanel.tsx`, `server/src/services/assistant/` (`SpendLedger.h`, `AssistantService.cpp`), `frontend/src/widgetRegistry.ts`, `server/src/services/DashboardService.cpp` |
| F-16 | as M-02, plus a shared Markdown component and styles in `frontend/src/index.css` |
| F-33 | `tokens.ts`, `frontend/src/index.css`, `frontend/index.html` pre-paint script, `frontend/src/context/ThemeContext.tsx`, `SettingsPage.tsx`, `mobile/src/theme/ThemeProvider.tsx`, `mobile/src/screens/AppearanceScreen.tsx` |
| F-34 | `frontend/src/pages/NotesPage.tsx:118-158`, `frontend/src/components/ui/ListRow.tsx`, `mobile/src/screens/NoteListScreen.tsx` |
| F-35 | `frontend/src/components/calendar/CalendarView.tsx:151-178,260` |

## 4 · Build plan

"Rules for every run" in `04-build-plan.md` apply to every prompt here, with these changes: rule 8's starting number is "the next free migration number" (D-34); rule 9 no longer protects the assistant code (PRs 26 to 29 and 47 are merged) and M-15, M-16, M-18, M-31 may touch `mobile/app.json` and `mobile/package.json`; rule 6 allows the dependencies named in D-40, D-44, D-45 in the milestones that name them. Every visual milestone attaches before and after screenshots to its PR and compares against the named example picture.

### Milestones

| M-ID | Deliverable | Covers | Done when | Depends on | Size |
|---|---|---|---|---|---|
| M-14 | Web: centred login, brand words out, hat mark, tab name in header, header flavour, calendar padding | F-17 (AC-60, 61), F-18 (AC-63 to 67 web), F-19 (AC-68 to 70), F-35 (AC-150) | SDK and frontend tests pass incl. the brand-word test; screenshots of login, header on 3 pages, About, theme picker | none | M |
| M-15 | Phone: same brand clean-up, login, About, icon and splash | AC-62, AC-63 to 67 phone, AC-71 | Mobile tests pass; APK built; A54 check list in PR | M-14 | S |
| M-02 | Report reader (existing prompt) plus the reading layout and shared Markdown styles | F-16: AC-52 to 59, AC-139, AC-140 | As M-02, plus screenshots of a real brief at 1280 px and phone width | M-01 (done) | M |
| M-16 | Font picker on web and phone, four fonts plus device font | F-33: AC-142 to 146; AC-141 | SDK, frontend, mobile tests pass; overflow screenshots in OpenDyslexic | M-14 | M |
| M-17 | Chat look on web, SDK grouping, sender name and avatar in the SDK, shared web Avatar | F-20: AC-72 to 78 (web) | SDK and frontend tests pass; screenshot of a 3-person thread | none | M |
| M-18 | Chat look on phone | F-20 phone | Mobile tests pass; A54 check | M-17 | S |
| M-19 | Users table, Notes cards (web and phone), Activity ranges (server, SDK, web) | F-29 (AC-128 to 130), F-34 (AC-147 to 149), F-25 (AC-108 to 110) | Server, SDK, frontend, mobile tests pass; screenshots | M-14 | M |
| M-20 | Exchange rates widget with many currencies | F-26: AC-111 to 115 | Server tests with a fake Valet; frontend tests; series codes verified | none | S |
| M-21 | To-dos: table, service with two backends, endpoints, editable widget, homebox set-up doc | F-27: AC-116 to 122 | Server tests incl. two-user isolation and a fake runner; frontend tests; paste block ends with "works if" | none | L |
| M-22 | My day column | F-28: AC-123 to 127; AC-151 | Frontend tests incl. two users; screenshots at 1536 and 1280 px | M-21, M-14 | M |
| M-23 | Add a project from GitHub by naming the repo | F-21: AC-79 to 85 | Server tests with a fake GitHub incl. AC-83; frontend tests; token doc updated | none | S |
| M-24 | Assistant usage rows, per-user budgets with the USD 200 ceiling, summary endpoint; Assistant full-area mode | F-32 (AC-134, 137, 138), F-38 (AC-152 to 158), F-30 (AC-131 to 133) | Server tests incl. two workers at the ceiling; frontend tests | none | L |
| M-25 | Assistant usage widget and usage page | F-32: AC-135, 136 | Frontend tests pass; screenshots | M-24 | S |
| M-26 | Assistant: seven new skills; note skills moved onto kinds and scopes | F-31: AC-200 to AC-228 (D-68, D-69) | AC written first (see prompt); server tests per skill | M-21, M-27, M-03, M-10 | L |
| M-27 | Math engine and mathjs cross-check; keypad calculator moved onto it | F-22: AC-86 to 89, 91; NF-13 | SDK tests pass, 400+ cross-checks, old 20 tests unchanged | none | L |
| M-28 | Scientific calculator screens on web and phone, history | F-22: AC-90, 92 | Frontend and mobile tests pass; screenshots | M-27 | M |
| M-29 | Graphing on web | F-23: AC-93 to 99; NF-14 | SDK benchmark passes; frontend tests; screenshots of 6 test graphs | M-28 | L |
| M-30 | Statistics, matrices, solver, calculus, complex, number tools, probability | F-24: AC-101 to 107 | SDK cross-checks pass; frontend tests | M-27 | L |
| M-31 | Graphing on phone | AC-100 | Mobile tests pass; A54 check | M-29 | M |
| M-32 | Wrap-up: docs, baselines, remove the old to-dos alias, full suites, release APK, deploy paste block | Definition of done | All suites green on main; deploy doc current | all | S |

### One build order for Phase 6 and the rest of the hub (D-53)

Hub Phase 1 status on main at e3d04cd (checked 2026-12-08): M-01 is merged and deployed. M-02 to M-13 are not built (no reader, note list still takes only cursor and limit, latest migration is 021, no tags or token tables). Their prompts in `04-build-plan.md` stand. They are folded into this version so each screen is touched once, not twice:

| Step | Milestones, in order | Why together | Launch |
|---|---|---|---|
| A · Look and reading | M-14, M-15, M-02, M-16 | What he sees every day; phone parts share one APK | With step H |
| B · Chat and lists | M-17, M-18, M-19 | Same shell and list styles | With step H |
| C · Notes become the hub | M-03, M-04, M-05, M-06 | M-19 restyles the Notes list, M-04 adds the inbox and filters to it straight after; M-05, M-06 are the phone side | With step H |
| D · To-dos, My day, small widgets | M-21, M-22, M-20, M-23 | My day needs the to-do API | With step H |
| E · Tags, tokens, search | M-07, M-08, M-09, M-10, M-11, M-12 | Unchanged hub order | With step H |
| F · Assistant | M-24, M-25, M-26 | M-26 needs M-03, M-10, M-21, M-27, so it runs after M-27 | With step H |
| G · Calculator | M-27, M-28, M-29, M-30, M-31 | Independent of the rest; can start any time after step A | With step H |
| H · Wrap-up | M-13 and M-32 as one run | One final pass | Once, after step H |

That is 31 runs: 12 left from the hub and 19 new, with the two wrap-ups done as one. There is one launch, at the end (D-56): Michael deploys by paste block after step H.

### Running in parallel (D-54)

Steps A to H are the order things reach Michael. The work itself runs in six lanes, one project thread each, on Opus. Inside a lane the milestones run one after another; lanes run side by side. The lanes are cut so that two lanes rarely edit the same file.

| Lane | Milestones, in order | Owns (other lanes keep out) | May start |
|---|---|---|---|
| 1 · Shell and look | M-14, M-16, M-19, M-22 | `tokens.ts`, generated block in `frontend/src/index.css`, `NavBar`, `Sidebar`, `AppShell`, auth pages, Settings, Users, Activity | Now. M-22 waits for M-21 |
| 2 · Reading and notes hub | M-02, M-03, M-04, M-07, M-08, M-09, M-12 | Notes pages and note API, Markdown component and `.md` styles, tags, search | Now. M-04 waits for M-19 (both restyle the Notes list) |
| 3 · Calculator | M-27, M-28, M-29, M-30, M-31 | `packages/forge-sdk/src/math/`, `core/calculator.ts`, calculator page and screen | Now |
| 4 · Server features | M-20, M-23, M-21, M-10, M-11 | Exchange rates, GitHub add, to-dos, API tokens | Now |
| 5 · Assistant | M-24, M-25, M-26 | `server/src/services/assistant/`, `AssistantPanel`, usage widget and page | Now. M-26 waits for M-03, M-10, M-21, M-27 |
| 6 · Phone and chat | M-15, M-17, M-18, M-05, M-06 | `mobile/` screens and navigation, chat components on web and phone, SDK chat | After M-14 merges. M-05 waits for M-03 |

Wrap-up (M-13 with M-32) runs alone, last, in any lane.

At most five lanes run at the start (1 to 5); lane 6 joins when M-14 is merged. Phone work outside lane 6 (fonts in M-16, graphing in M-31) touches only `mobile/package.json`, the theme provider, Appearance and the calculator screen.

Rules that keep the lanes from colliding. Every run prompt carries them in addition to "Rules for every run":

1. One milestone, one branch, one pull request. A lane starts its next milestone from `main` after its previous one is merged.
2. Merges into `main` happen one at a time, and each thread merges its own pull request once the merge checks below pass (D-56). It does not wait for Michael.
3. Migration numbers are reserved, so two lanes never take the same one: 022 tags (M-07), 023 api_tokens (M-10), 024 todos (M-21), 025 assistant_usage (M-24). The runner applies any number not yet applied, so the order they merge in does not matter. Any other new migration asks for a number through decisions.md first.
4. Shared files are append-only for lanes that do not own them: add routes at the end of their block in `server/src/core/AppContext.cpp`, exports at the end of `packages/forge-sdk/src/index.ts`, widget entries at the end of `frontend/src/widgetRegistry.ts` and the list in `DashboardService.cpp`, sections at the end of `docs/api_reference.md`. No re-ordering or re-formatting of those files.
5. A lane that needs a change in a file another lane owns asks that lane's thread; it does not make the change itself.
6. Only lane 1 changes theme tokens. Other lanes that need a new token ask lane 1.
7. A milestone marked "waits for" does not start until the named pull request is merged.
8. Tests run in the Claude cloud. Each lane runs only the suites for what it changed while working; the full server suite and every JS suite run once on the merged tree in the wrap-up.

#### Merge checks (D-56)

Michael, 2026-12-08: the build threads merge their own pull requests "with proper checks so we can launch when it's all done". A thread squash-merges its own milestone pull request only when every line below is true, and says so line by line in the pull request before merging:

1. `main` was merged into the branch just before the final test run, with no conflict left.
2. Every suite for the code it touched passed on that merged tree, in the Claude cloud: the full server suite (`./forge-tests`) if anything under `server/` changed, and `npm test` in each JS workspace it touched (and in every workspace that uses the SDK if the SDK changed). The numbers are in the pull request. A red or unstarted GitHub Actions check does not count either way (Actions is off for billing). The same run also includes the other steps of `.github/workflows/web.yml` for what was touched (frontend lint and build, mobile `tsc`) and, when `server/` or `frontend/` changed, the browser smoke `node e2e/smoke/core.mjs` against a Debug server.
3. Each AC in the milestone's scope has a test, and the pull request lists AC by AC where it is tested. An AC that could not be met is not merged around: the thread stops and asks the spec thread.
4. Visual milestones have the screenshots their prompt asks for, taken from the running app in the cloud, and they match the example picture.
5. A migration, if any, uses its reserved number and passes the migration test on a database built from `main`.
6. The thread has reviewed its own diff once for the project rules in `CLAUDE.md` (parameterized SQL, auth on mutating routes, cursor pagination, path checks, typed service errors, theme tokens only, no brand words) and for files owned by another lane.
7. The baselines in `CLAUDE.md` are updated to the numbers from that run.
8. No other pull request was merged into `main` since step 1. If one was, start again at step 1.

What a thread never does on its own: deploy, touch homebox, restart the service, change the live database, build or install the release APK on the phone, or merge another lane's pull request. A failing check is fixed, never skipped: no test is disabled or deleted to get to green.

What is left for Michael, collected for launch in one list by the wrap-up (M-13 with M-32): the A54 checks for M-15, M-16, M-18, M-05, M-06 and M-31; the paste blocks for homebox (GitHub token re-issue, to-do clone and key, config keys, deploy); and a look at the visual changes on the live site. Until those are done the version is merged but not launched.

### Run prompts

#### M-14
```
Goal: the web app shows brand art only. Login is one centred card, the header has a larger hat-only mark and the current page's name, and no brand words remain.

Read first: "Rules for every run" in docs/spec/04-build-plan.md, then docs/spec/phase-6-next-version.md F-17, F-18, F-19, F-35, D-37, D-38, and the pictures docs/spec/phase-6-examples/1-login.png (option A unless decisions.md says otherwise) and 2-header.png.

In scope:
- packages/forge-sdk/src/design/brand.ts: remove name, byline, taglineAcronym, taglineWords and brandTagline(); keep product "Forge", colours, and the demo points. brandAssets.ts: the default mark is the hat; add a hat-on-navy square tile with no letters (build it from the paths in frontend/public/brand/hat-on-navy.svg) and use it for favicon.svg, favicon-32.png, apple-touch-icon.png. Keep every existing asset file in the repo.
- tokens.ts: theme m-blachford keeps its id and stays default; label "Navy & Copper"; description without brand words. Add the header tokens AC-70 needs to every theme and regenerate the CSS block in frontend/src/index.css (the parity test must pass).
- frontend/src/components/auth/AuthPageLayout.tsx: one centred card as before PR 40 (commit 89e0731 shows the old layout), plus the 72 px hat above "Forge" and the 4 px accent line.
- NavBar.tsx: 40 px hat mark, "Forge", accent "/", page name from a new route-to-title map (one file); remove the byline. Sidebar.tsx footer: "Forge" only. AboutPanel.tsx: hat, "Forge", version, demo points.
- Pages in AC-69: remove the visible h1 that repeats the page name, keep an sr-only h1. CalendarView.tsx: add the standard page padding and start the controls row with the month navigation.
- Tests: a brand-word test (AC-63) over BRAND and rendered Login, NavBar, Sidebar, About, PalettePicker; update tests that expected the old words.

AC: AC-60, AC-61, AC-63 to AC-70 (web), AC-150.
Done when: SDK and frontend suites pass; PR has screenshots of login (1280 px and 390 px), the header on Calendar, Notes and Users, About, and the theme picker, in the default theme and Night Forge.
Do not touch: mobile/, any theme's colour values, the emblem files (leave them, unused), server code.
```

#### M-15
```
Goal: the phone app matches M-14: no brand words, hat-only art.

Read first: Rules, F-17, F-18, AC-62, AC-71, and what M-14 merged.

In scope: mobile/src/components/BrandHeader.tsx (hat only, no name band; or remove it and put the hat above the heading in LoginScreen and SignupScreen), mobile/src/screens/AboutScreen.tsx, MoreMenuScreen.tsx:72 (row "About Forge", no byline), mobile/assets icon.png, adaptive-icon.png, splash-icon.png (hat on navy, no letters; say in the PR if they already have none), palette labels in the Appearance screen come from the SDK.
AC: AC-62, AC-63 to AC-67 (phone), AC-71.
Done when: mobile suite passes; a release APK builds; the PR lists what Michael checks on the A54 (login, About, More, app icon, splash).
Do not touch: navigation structure, the tab bar.
```

#### M-02 (amended)
```
Run the M-02 prompt in docs/spec/04-build-plan.md as written, and add:
- Read docs/spec/phase-6-next-version.md "F-16 Report reader, added detail" and the picture 4-notes-reader-fonts.png.
- Build one shared Markdown component and one set of Markdown styles in frontend/src/index.css (class .md) from theme tokens: headings, paragraphs, lists, links, code, blockquote, tables. Do not add @tailwindcss/typography. Replace the dead `prose` classes in ReadmeViewer.tsx, ProfileDisplay.tsx, ProjectDetailPage.tsx, MessageList.tsx and NotesPage.tsx with it.
- The reader adds .md-reading: 17 px, line height 1.7, max width 68ch, h2 with an accent rule.
- Phone: tune mobile/src/components/markdownTheme.tsx for the reader the same way (17 pt body, heading sizes, spacing).
AC added: AC-139, AC-140.
Done when (added): screenshots of a real imported brief at 1280 px and 390 px.
```

#### M-16
```
Goal: the user picks the app's font on web and phone, including OpenDyslexic.

Read first: Rules, F-33, D-40.

In scope:
- SDK tokens.ts: FontName = 'inter' | 'opendyslexic' | 'atkinson' | 'lexend' | 'system'; FONTS with label and CSS family stack; DEFAULT_FONT_NAME 'inter'; parseFontName; renderAuxCss emits [data-font='x'] rules that set --font-family-sans. Tests.
- Web: add @fontsource/opendyslexic, @fontsource/atkinson-hyperlegible, @fontsource-variable/lexend (latin subsets, 400 and 700); import in index.css; index.html pre-paint script sets data-font from localStorage key `theme-font`; ThemeContext holds font state; a FontPicker beside PalettePicker in Settings > Appearance, each option drawn in its own font, caption "It applies on this device only."
- Phone: add expo-font, bundle the same fonts under mobile/assets/fonts, load before first render, store the choice in AsyncStorage `forge_theme_font`, expose fontFamily from ThemeProvider and apply it through the shared text styles (makeStyles consumers); picker on AppearanceScreen.
- Fix any overflow OpenDyslexic causes in NavBar, Sidebar, buttons, tables, chat.

AC: AC-141 to AC-146.
Done when: SDK, frontend, mobile suites pass; screenshots of Dashboard, Notes reader, Chat and Settings in OpenDyslexic at 1280 px and 390 px; APK builds.
Do not touch: theme colours.
```

#### M-17
```
Goal: web chat looks like a chat app.

Read first: Rules, F-20, D-39, picture 3-messaging.png.

In scope:
- SDK: Message gains senderDisplayName and senderAvatarPath (mapMessage in api/chat.ts; the server already sends sender_display_name and sender_avatar). New pure function groupMessages(messages, myUserId, timeZone) in core/ returning day lines, time lines (gap >= 60 min) and groups (same sender, < 5 min apart, same day). New avatarColor(userId) picking from a fixed list of 8 colours that pass 4.5:1 with dark text. Tests for each rule.
- Web: a shared Avatar component (photo via usersApi.avatarUrl, else initial on avatarColor) replacing the ad-hoc circles in MessageList, NavBar, ActivityFeed, SearchPage. MessageList renders groups: others left with the avatar once per group, own right in an accent bubble; no names; title attribute and a click popover on the avatar give the display name; exact time on hover; "(edited)" stays; edit and delete hover actions stay.
AC: AC-72 to AC-78 (web).
Done when: SDK and frontend suites pass; screenshot of a thread with three people over two days.
Do not touch: WebSocket messages, read state, mobile/.
```

#### M-18
```
Goal: the phone chat follows the same rules as M-17.
Read first: Rules, F-20, what M-17 merged.
In scope: mobile/src/screens/MessageThreadScreen.tsx (inverted list fed by groupMessages), mobile/src/components/MessageItem.tsx (avatar once per group via the existing ui/Avatar with avatarColor, no name line, tap avatar for the name, tap a bubble for its time, day and time lines).
AC: AC-72 to AC-76 on phone.
Done when: mobile suite passes; APK builds; A54 check list in the PR.
Do not touch: the keyboard handling fixed in PR 33.
```

#### M-19
```
Goal: three list pages use their space and read clearly.
Read first: Rules, F-29, F-34, F-25, pictures 5-users-my-day.png, 4-notes-reader-fonts.png, 6-rates-activity-assistant.png.
In scope:
- Users: frontend/src/pages/AdminUsersPage.tsx becomes a table at max-w-6xl (columns in AC-128, using fields the API already returns: displayName, avatarPath, lastActive, storageUsedBytes, storageQuotaBytes), a search box wired to the existing listUsers search, stacked cards below md. Keep the role and delete actions and their confirm steps.
- Notes: NotesPage.tsx list items become cards (AC-147, AC-148); do not change the generic ListRow for other users of it, add a NoteCard. Phone NoteListScreen rows become cards.
- Activity: ActivityController::buildFilterConditions gains from/to (created_at >= $n::timestamptz, < $n), both call sites, validation (400 on a bad timestamp or from > to); SDK activity.ts params; ActivityFeed range chips with default 30 days and the empty text. No migration (indexes exist in 001).
AC: AC-108 to AC-110, AC-128 to AC-130, AC-147 to AC-149.
Done when: server, SDK, frontend, mobile suites pass; screenshots at 1536 px and 390 px.
Do not touch: note kinds or filters (that is hub M-04).
```

#### M-20
```
Goal: the Exchange rates widget lists many currencies against CAD.
Read first: Rules, F-26, D-47.
In scope: ExchangeRateService gains a batch read over its existing per-series cache; GET /api/v1/dashboard/fx/batch (max 24 series, each validated by isAllowedSeries); SDK call; fxRate.ts currency list (code, name) for the currencies in AC-113; FxRateWidget shows a table of the chosen currencies with a settings list to switch and order them; widget config `currencies: string[]`, reading an old `series` config as a one-item list. Verify every series code against https://www.bankofcanada.ca/valet/lists/series/json (ask Michael to run the curl on homebox if the cloud blocks that host) and drop any code that does not exist, saying so in the PR.
AC: AC-111 to AC-115.
Done when: server tests with a fake Valet (one series failing), frontend tests, screenshot.
Do not touch: the 6 hour cache rule.
```

#### M-21
```
Goal: every user has a private to-do list in Forge; the automation owner's list is the automation repo's and can be changed from Forge.
Read first: Rules, F-27, D-41, D-42, NF-17, and decisions.md for the answer to Q-39. If Q-39 is answered "GitHub API", stop and ask for the changed design.
In scope:
- Migration: todos table (Technical > Data model).
- TodoService with an interface and two backends: TableTodoBackend (SQL) and AutomationTodoBackend. The automation backend reads through AutomationStateService (existing) and writes by running, in `automation_clone_path`: git fetch + reset --hard origin/<branch>; python3 scripts/todos.py add "<text>" [--once] | done <id> | drop <id>; git commit; git push; on any failure reset --hard and return badGateway. Use the existing posix_spawnp helper off the event loop, fixed argv, 20 s limit, one run at a time. After a good push, drop the AutomationStateService cache for todos.
- Routes in Interfaces; the owner is chosen by automation_owner_username, and only when automation_clone_path is set (else the owner's list is read-only and POSTs return a clear 503 message).
- SDK api/todos.ts; TodosWidget uses it for every user, with add and tick; keep GET /dashboard/todos as an alias.
- docs/hosting-homebox.md: "To-dos from Forge" paste blocks for Michael (deploy key, clone, config keys), each ending with a "works if" line.
AC: AC-116 to AC-122.
Done when: server tests (two-user isolation; automation backend against a fake runner covering success, script failure, push rejected) and frontend tests pass.
Do not touch: scripts in the automation repo; state/todos.json by any path other than todos.py.
```

#### M-22
```
Goal: a private My day column on wide screens.
Read first: Rules, F-28, picture 5-users-my-day.png.
In scope: frontend/src/components/layout/AppShell.tsx renders MyDayRail (new, components/layout/) to the right of <main> at Tailwind 2xl (1536 px) and up; 18 rem; fold state in localStorage `myday_collapsed`; Agenda from eventsApi.instances for today and tomorrow; To-dos from the M-21 API with add and tick; shared query keys so widgets and the Calendar page update (AC-127). A two-user test for AC-124 and the cross-user calendar test AC-151.
AC: AC-123 to AC-127, AC-151.
Done when: frontend suite passes; screenshots at 1536 px (open and folded) and 1280 px (absent).
Do not touch: the phone app; page max-widths other than what the rail needs.
```

#### M-23
```
Goal: Michael adds a project from GitHub by naming the repo. Forge never shows a list of his repos.
Read first: Rules, F-21, D-46, D-51.
In scope: GitHubService::fetchRepo(owner, name) (GET /repos/{owner}/{name}); a GithubImportService with lookup(name) (adds github_default_owner when no owner is typed; marks already_imported by matching projects.github_url) and importRepo(full_name) (looks the repo up again, then calls the existing ProjectService create path with is_public false, is_featured false); the two admin routes; SDK; an "Add from GitHub" box on ProjectsPage for admins: type a name, see that one repo's preview, press Add. docs/hosting-homebox.md token section: re-issue FORGE_GITHUB_TOKEN as fine-grained, all repositories, Metadata read and Contents read, with a "works if" line.
AC: AC-79 to AC-85.
Done when: server tests with a fake GitHub, including a test that importRepo has one caller and a test that no route lists repos (AC-83); frontend tests.
Do not touch: project public or featured flags; no scheduled job; no call to /user/repos or any search endpoint.
```

#### M-24
```
Goal: every assistant request is recorded, each user has a monthly Claude budget under a hard total, and the Assistant can fill the page.
Read first: Rules, F-30, F-32, F-38, D-43, docs/assistant.md, server/src/services/assistant/SpendLedger.{h,cpp}.
In scope:
- Migration assistant_usage; write one row where the spend is recorded today, for local and Claude requests (local cost 0); the roll-up job of NF-15 on the existing scheduler.
- Extend SpendLedger (do not add a second ledger): key by user id; config keys assistant_claude_admin_cap_usd (150), assistant_claude_user_cap_usd (10), assistant_claude_total_cap_usd (200), with assistant_claude_monthly_cap_usd read as the admin amount when the new key is absent; check the total first, then the user's cap; reserve an estimated cost before the call (from max tokens and the model's price) and settle to the real cost after, releasing the reserve on failure; persist {month, total_usd, users} to runtime_config key assistant_claude_spend and read the old {month, spent_usd} shape as the admin's spend. AnthropicLlmClient passes the job's user id and role. FallbackLlmClient keeps routing to local when the ledger says no.
- GET /api/v1/assistant/usage: any signed-in user gets their own month; admin also gets total and ceiling. GET /api/v1/assistant/usage/summary (admin): per-day rows and totals by model, skill, user.
- Web: lift the assistant conversation state into a context so AssistantPanel and a new /assistant page share it; expand and shrink buttons (AC-131); multi-line input (AC-133); the footer line shows the caller's own spend and budget.
- docs/server_config.md and docs/assistant.md updated.
AC: AC-131 to AC-134, AC-137, AC-138, AC-152 to AC-158.
Done when: server suite passes, including: a member stopped at 10 while the admin still runs; everyone stopped at 200; two workers racing at the ceiling never pass it; rows sum to the ledger. Frontend suite passes.
Do not touch: the skill registry, what is sent to Anthropic.
```

#### M-25
```
Goal: usage numbers on the dashboard and on a full page.
Read first: Rules, F-32, picture 6-rates-activity-assistant.png, what M-24 merged.
In scope: widget type assistant_usage (server DashboardService list, frontend widgetRegistry, admin only); page /assistant/usage with range chips, a per-day chart drawn like SparklineChart (no chart library), and the three totals tables; link from the Assistant header.
AC: AC-135, AC-136.
Done when: frontend and server suites pass; screenshots.
```

#### M-26
```
Goal: the Assistant gains the seven skills Michael accepted, and its note skills use note kinds and token scopes.
First step, before any code: write AC for each skill (play music; to-dos list/add/done; exchange rate; calculate; read today's brief; project status; storage and backup facts) as a new D-ID in decisions.md and under F-31, each with its tier (Read, Create, Confirm) and what, if anything, goes to Anthropic. Stop and ask Michael to approve them. Then build to those AC in the existing skill registry (server/src/services/assistant/AssistantSkills.cpp); no second registry.
Depends on: M-21 (to-dos), M-27 (math engine; the calculate skill calls a server-side evaluator only if one exists, otherwise it returns the expression for the client to evaluate), M-03 and M-10 for the note skills.
```

#### M-27
```
Goal: Forge's own math engine, proven against mathjs.
Read first: Rules, F-22, D-44, NF-13, the checklist rows 1 to 4, packages/forge-sdk/src/core/calculator.ts and its tests.
In scope: packages/forge-sdk/src/math/: lexer.ts, parser.ts (Pratt; AC-86), ast.ts, values.ts (number and complex now; leave room for matrix and list), functions.ts (rows 1 to 3), evaluate.ts with a scope for variables and user functions (AC-88) and angle mode, compile.ts turning an AST into a plain (x) => number for plotting, errors.ts (AC-89), format.ts (12 significant digits). Re-point calculator.ts's evaluate() at the engine without changing its exports. Add mathjs as a devDependency of packages/forge-sdk only; crosscheck.test.ts with 400+ generated and hand-picked expressions; a test that no non-test file imports mathjs.
AC: AC-86 to AC-89, AC-91.
Done when: SDK suite passes with the old 20 calculator tests untouched.
Do not touch: frontend/, mobile/.
```

#### M-28
```
Goal: a scientific calculator on web and phone using the M-27 engine.
Read first: Rules, F-22, what M-27 merged.
In scope: CalculatorPage.tsx and CalculatorScreen.tsx gain a mode switch (Basic keeps today's keypad; Scientific adds a typed input line, function keys, DEG/RAD, variables list, and a history list that can be re-used and edited; history in localStorage / AsyncStorage, last 200 lines). Web page widens beyond max-w-sm in scientific mode.
AC: AC-90, AC-92.
Done when: frontend and mobile suites pass; screenshots.
```

#### M-29
```
Goal: graphing on web.
Read first: Rules, F-23, D-45, NF-14, checklist rows 5 to 7.
In scope: SDK math/plot.ts (sample a compiled function across a window with refinement near steep change and break detection for AC-95; parametric and polar samplers), math/analyse.ts (bisection and Brent for zeros and intersections, golden-section for min and max, central difference slope, adaptive Simpson area), a benchmark test for NF-14. Web: components/calculator/GraphCanvas.tsx (own canvas drawing: axes, grid, labels, up to 6 curves in theme colours, pan, zoom, trace), function list with show/hide, window form, analyse menu, table view. Graph mode is a third calculator mode.
AC: AC-93 to AC-99.
Done when: SDK and frontend suites pass; screenshots of sin x, 1/x, tan x, x^3 - 2x with zeros marked, two curves with their intersection, a polar rose.
Do not touch: no chart library.
```

#### M-30
```
Goal: the rest of the graphing-calculator checklist.
Read first: Rules, F-24, checklist rows 8 to 11, NF-13.
In scope: SDK math/: matrix.ts, stats.ts, regress.ts, solve.ts (numeric solve; polynomial roots by Durand-Kerner), calculus.ts, complex support through all functions, numtools.ts (fractions, bases, gcd, lcm, primes, nCr, nPr, random), prob.ts; cross-check tests against mathjs for every group (probability functions against fixed reference values where mathjs has none; say which in the PR). Web: list editor, matrix editor, and menus for these tools in scientific mode; regression curve and scatter plot sent to the graph.
AC: AC-101 to AC-107.
Done when: SDK and frontend suites pass.
```

#### M-31
```
Goal: graphing on the phone.
Read first: Rules, AC-100, D-45, the answer to Q-46 in decisions.md. If the answer is "not now", skip this milestone.
In scope: add react-native-svg; a GraphView that draws from the same SDK samplers; pinch zoom and drag pan with the gesture handler already in the app; function list, trace, zeros, min, max, intersect.
Done when: mobile suite passes; APK builds; A54 check list in the PR.
```

#### M-32
```
Goal: close the phase.
In scope: remove the /dashboard/todos alias and its SDK call; docs/overview.md, docs/api_reference.md, docs/hosting-homebox.md current; CLAUDE.md baselines; log leftover debt; run every suite and the e2e smoke on the final tree; build the release APK; write the deploy paste block for Michael.
Done when: all suites green on main and the paste block ends with a "works if" line.
```

## Gate

Exit checklist for this file:
- [x] Q-34 to Q-50 answered by Michael 2026-12-08 (D-50): defaults, with changes on Q-41 (D-51), Q-44 (F-38) and Q-50 (D-52).
- [x] Michael approved the build order and said go on 2026-12-08 09:14 Toronto (D-55). Work is handed to Opus threads by lane (D-54).
