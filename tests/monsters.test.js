import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONSTERS_DIR = path.join(__dirname, "../data/monsters");

test("all monster difficulties have at least one monster", async () => {
  const files = await readdir(MONSTERS_DIR);

  const monsterFiles = files.filter((file) => file.endsWith(".json"));

  const monsters = await Promise.all(
    monsterFiles.map(async (file) => {
      const content = await readFile(path.join(MONSTERS_DIR, file), "utf-8");

      return JSON.parse(content);
    }),
  );

  const requiredDifficulties = ["easy", "medium", "hard", "boss"];

  const availableDifficulties = new Set(
    monsters.map((monster) => monster.difficulty),
  );

  const missingDifficulties = requiredDifficulties.filter(
    (difficulty) => !availableDifficulties.has(difficulty),
  );

  assert.deepEqual(
    missingDifficulties,
    [],
    `Missing monster difficulties: ${missingDifficulties.join(", ")}`,
  );
});
