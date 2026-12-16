#!/usr/bin/env python3
"""Repo health numbers for comparing over time (the 2026-12-13 baseline is in docs/STATUS.md).

    python3 scripts/repo-metrics.py          local numbers only
    python3 scripts/repo-metrics.py --gh     also PR and branch numbers via `gh api` (REST)

Prints one compact table. Read-only: it changes no files and no git state.
"""
import collections, glob, json, os, re, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(REPO)
FIX_RE = re.compile(r"\b(fix|fixes|fixed|revert|regress\w*|hotfix|repair\w*|follow-?up|follow up)\b", re.I)


def row(metric, value, target=""):
    print(f"| {metric} | {value} | {target} |")


def gh_pages(path):
    out, page = [], 1
    while True:
        sep = "&" if "?" in path else "?"
        data = json.loads(subprocess.check_output(["gh", "api", f"{path}{sep}per_page=100&page={page}"]))
        out += data
        if len(data) < 100:
            return out
        page += 1


def main():
    print("| Metric | Value | Target |\n|---|---|---|")
    text = open("CLAUDE.md", encoding="utf-8").read()
    row("CLAUDE.md bytes", len(text.encode()), "<= 8192")
    for sec in re.split(r"(?m)^## ", text)[1:]:
        row(f"  section: {sec.splitlines()[0]}", len(("## " + sec).encode()))
    forced = re.findall(r"[Rr]ead (\S*SKILL\.md)", text)
    row("SKILL.md files CLAUDE.md forces you to read", sum(os.path.getsize(f) for f in forced if os.path.exists(f)), "0")

    skills = sorted(glob.glob(".claude/skills/*/SKILL.md"))
    no_fm = [s for s in skills if not open(s, encoding="utf-8").read().startswith("---")]
    desc = 0
    for s in skills:
        m = re.search(r"(?m)^description:\s*(.*)$", open(s, encoding="utf-8").read())
        desc += len(m.group(1).encode()) if m else 0
    row("project skills", len(skills), "<= 6")
    row("skills without frontmatter", len(no_fm), "0")
    row("skill description bytes (listed every session)", desc)
    row("agents", len(glob.glob(".claude/agents/*.md")))

    ratchet = subprocess.run(["bash", "scripts/debt-ratchet.sh", "--show"], capture_output=True, text=True).stdout
    for line in ratchet.splitlines():
        parts = line.split()
        if len(parts) >= 4:
            row(f"debt: {parts[0]}", f"{parts[1]} (limit {parts[3]})")

    if "--gh" not in sys.argv:
        return
    remote = subprocess.check_output(["git", "remote", "get-url", "origin"], text=True).strip()
    slug = re.sub(r"\.git$", "", re.split(r"github\.com[:/]", remote)[-1])
    slug = "/".join(slug.split("/")[-2:])
    prs = gh_pages(f"repos/{slug}/pulls?state=all")
    merged = [p for p in prs if p["merged_at"]]
    row("PRs total", len(prs))
    row("PRs merged", f"{len(merged)} ({100 * len(merged) / max(len(prs), 1):.1f}%)")
    months = collections.Counter(p["created_at"][:7] for p in prs)
    row("PRs per month (last 3)", ", ".join(f"{k}: {v}" for k, v in sorted(months.items())[-3:]))
    fixes = [p for p in merged if FIX_RE.search(p["title"])]
    row("fix-like merged titles", f"{len(fixes)} ({100 * len(fixes) / max(len(merged), 1):.1f}%)", "falling")
    branches = [b["name"] for b in gh_pages(f"repos/{slug}/branches")]
    by_ref = collections.defaultdict(list)
    for p in prs:
        by_ref[p["head"]["ref"]].append(p)
    stale = [b for b in branches if b in by_ref and all(p["state"] == "closed" for p in by_ref[b])]
    no_pr = [b for b in branches if b not in by_ref and b != "main"]
    row("remote branches", len(branches))
    row("  with only merged/closed PRs", len(stale), "0")
    row("  with no PR", len(no_pr))


if __name__ == "__main__":
    main()
