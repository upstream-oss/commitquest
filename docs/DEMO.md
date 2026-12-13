# Running the demo

Needs Node 22+ and a GitHub login (`gh auth login`, or `GITHUB_TOKEN`).

```bash
npm install
export CQ_HOME=$(mktemp -d)/cq        # optional: a throwaway save folder

node bin/commitquest.js demo          # offline story with sample data, no GitHub needed
node bin/commitquest.js sync          # your real activity becomes XP (safe to repeat)
node bin/commitquest.js profile       # level, class, stats, streak
node bin/commitquest.js quests        # daily and weekly goals
node bin/commitquest.js achievements
node bin/commitquest.js inventory     # equip items from achievements and battles
node bin/commitquest.js battle        # boss fight from a merged PR
node bin/commitquest.js duel <github-user>   # animated duel on public activity (see docs/DUELS.md)
```

Sound is on in interactive terminals; `--no-sound` turns it off. `COMMITQUEST_CORE=mock` runs everything on sample
data instead of GitHub.

Known gaps: history older than ~90 days is not imported, the class is always Full Stack Ranger (events carry no
file data), and duels use public activity only.
