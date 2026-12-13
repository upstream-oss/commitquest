# Duels: competing on GitHub activity

`commitquest duel <opponent> [challenger]` lets two GitHub users fight. It is the first, serverless step towards
the online battle platform (AGENTS.md "Direction"); the PRD still lists multiplayer as a v1.0 non-goal, so treat
this as a preview and confirm scope with the maintainers before building on it.

## What exists now

- Both fighters are built from **public GitHub events** in one shared window (default 30 days, 1 to 90, in UTC),
  rated with the same XP, streak and stat rules as a player's own character. No equipment, buffs or private data
  take part, so both sides are measured the same way.
- The fight is a **pure function** of the two logins, their ratings and the window end
  ([src/engine/domain/duel.js](../src/engine/domain/duel.js)): seeded by `fnv1a32("duel:v1:<login>:<login>:<window end>")`
  with the logins sorted, so the order of challenger and opponent does not matter and anyone can replay it.
- It is read-only: nothing is written to the journal, and the caller does not need to be set up.

## Known limits

- GitHub's events API keeps only the newest ~300 events (about 90 days). A very active user's window can be cut
  short; the result says `complete: false` and the CLI warns.
- Public activity only. A user who works mostly in private repos looks inactive.
- Nothing proves a result happened: today it is "run it yourself and compare". The seed makes that cheap.
- Activity can be padded (many tiny commits, self-opened and self-closed issues). The XP rules cap commits per day;
  nothing else guards against it yet.

## Towards online play (not built)

1. **Identity.** Key people by GitHub's numeric account id, not the login (logins are renamed), and prove who is
   asking with GitHub OAuth. AGENTS.md asks for a stable id beside the username in new user data.
2. **A service** that stores challenges and signed results, so two people can fight asynchronously, rematch each
   window and appear on a ladder or season board. The client keeps computing the fight locally and the service only
   checks it, using the same domain module (one implementation of each rule).
3. **Rules versioning.** `DUEL_RULES_VERSION` is part of the seed. A rule change must not rewrite old results.
4. **Anti-gaming and privacy.** Decide what counts, and let players choose what is shareable (public events only
   until they opt in), keeping private and shareable data distinguishable.

Open questions for the maintainers: whether duels are in scope for v1.0, the right window length, and whether a
ladder should use window XP or a longer history.
