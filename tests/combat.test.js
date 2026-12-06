import test from "node:test";
import assert from "node:assert/strict";
import { encounter } from "../src/combat.js";

const character = {
  str: 30,
  con: 8,
  level: 5,
};

test("player wins when attack damage defeats the monster", async (t) => {
  t.mock.method(Math, "random", () => 0);

  const result = await encounter(character, 50);

  assert.equal(result.won, true);
  assert.equal(result.remainingMonsterHP, 0);
  assert.equal(result.xpEarned, 25);
});

test("player loses when monster defeats the player", async (t) => {
  t.mock.method(Math, "random", () => 0);

  const weakCharacter = {
    str: 0,
    con: 1,
    level: 1,
  };

  const result = await encounter(weakCharacter, 50);

  assert.equal(result.won, false);
  assert.equal(result.remainingPlayerHP, 0);
  assert.equal(result.xpEarned, 0);
  assert.equal(result.itemDropped, null);
});

test("item is dropped when drop chance succeeds", async (t) => {
  const randomValues = [0, 0, 0];

  t.mock.method(Math, "random", () => randomValues.shift() ?? 0);

  const result = await encounter(character, 50);

  assert.equal(result.itemDropped, "Debugger's Lens");
});

test("item is not dropped when drop chance fails", async (t) => {
  const randomValues = [0, 0, 0.99];

  t.mock.method(Math, "random", () => randomValues.shift() ?? 0.99);

  const result = await encounter(character, 50);

  assert.equal(result.itemDropped, null);
});

test("rejects invalid character data", async () => {
  await assert.rejects(encounter(null, 50), /A valid character is required/);
});

test("rejects invalid STR", async () => {
  await assert.rejects(
    encounter({ ...character, str: -1 }, 50),
    /Character STR must be a non-negative integer/,
  );
});

test("rejects invalid CON", async () => {
  await assert.rejects(
    encounter({ ...character, con: 0 }, 50),
    /Character CON must be a positive integer/,
  );
});

test("rejects invalid character level", async () => {
  await assert.rejects(
    encounter({ ...character, level: 0 }, 50),
    /Character level must be a positive integer/,
  );
});

test("rejects invalid PR size", async () => {
  await assert.rejects(
    encounter(character, -1),
    /PR size must be a non-negative integer/,
  );
});
