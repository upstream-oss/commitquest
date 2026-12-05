import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MONSTERS_DIR = path.join(__dirname, "../data/monsters");

let monstersCache = null;

async function loadMonsters() {
  if (monstersCache) {
    return monstersCache;
  }

  const files = await readdir(MONSTERS_DIR);

  const monsterFiles = files.filter((file) => file.endsWith(".json"));

  const monsters = await Promise.all(
    monsterFiles.map(async (file) => {
      const filePath = path.join(MONSTERS_DIR, file);
      const content = await readFile(filePath, "utf-8");

      return JSON.parse(content);
    }),
  );

  monstersCache = monsters;

  return monsters;
}

function getDifficulty(prSize) {
  if (!Number.isInteger(prSize) || prSize < 0) {
    throw new Error("PR size must be a non-negative integer");
  }

  if (prSize <= 50) return "easy";
  if (prSize <= 200) return "medium";
  if (prSize <= 500) return "hard";

  return "boss";
}

function selectMonster(monsters, difficulty) {
  const availableMonsters = monsters.filter(
    (monster) => monster.difficulty === difficulty,
  );

  if (availableMonsters.length === 0) {
    throw new Error(`No monsters found for difficulty: ${difficulty}`);
  }

  const randomIndex = Math.floor(Math.random() * availableMonsters.length);

  return availableMonsters[randomIndex];
}

function calculatePlayerHP(character) {
  return character.con * 10;
}

function calculatePlayerAttack(character) {
  const randomBonus = Math.floor(Math.random() * character.level) + 1;

  return character.str + randomBonus;
}

function calculateMonsterAttack(monster) {
  return monster.attack;
}

function simulateCombat(character, monster) {
  let playerHP = calculatePlayerHP(character);
  let monsterHP = monster.hp;
  let rounds = 0;

  const combatLog = [];

  while (playerHP > 0 && monsterHP > 0) {
    rounds++;

    const playerDamage = calculatePlayerAttack(character);

    monsterHP = Math.max(0, monsterHP - playerDamage);

    combatLog.push({
      round: rounds,
      attacker: "player",
      damage: playerDamage,
      monsterHP,
    });

    if (monsterHP <= 0) {
      combatLog.push({
        round: rounds,
        message: `${monster.name} was defeated`,
      });

      break;
    }

    const monsterDamage = calculateMonsterAttack(monster);

    playerHP = Math.max(0, playerHP - monsterDamage);

    combatLog.push({
      round: rounds,
      attacker: "monster",
      damage: monsterDamage,
      playerHP,
    });
  }

  return {
    won: monsterHP <= 0,
    rounds,
    remainingPlayerHP: playerHP,
    remainingMonsterHP: monsterHP,
    combatLog,
  };
}

function calculateRewards(monster, won) {
  if (!won) {
    return {
      xpEarned: 0,
      itemDropped: null,
    };
  }

  const dropChance = monster.drop_chance ?? 0;
  const itemDropped =
    monster.drop && Math.random() < dropChance ? monster.drop : null;

  return {
    xpEarned: monster.xp_reward,
    itemDropped,
  };
}

export async function encounter(character, prSize) {
  if (!character || typeof character !== "object") {
    throw new Error("A valid character is required");
  }

  if (!Number.isInteger(character.str) || character.str < 0) {
    throw new Error("Character STR must be a non-negative integer");
  }

  if (!Number.isInteger(character.con) || character.con <= 0) {
    throw new Error("Character CON must be a positive integer");
  }

  if (!Number.isInteger(character.level) || character.level < 1) {
    throw new Error("Character level must be a positive integer");
  }

  const difficulty = getDifficulty(prSize);

  const monsters = await loadMonsters();

  const monster = selectMonster(monsters, difficulty);

  const combatResult = simulateCombat(character, monster);

  const rewards = calculateRewards(monster, combatResult.won);

  return {
    won: combatResult.won,
    monster: monster.name,
    difficulty,
    rounds: combatResult.rounds,
    remainingPlayerHP: combatResult.remainingPlayerHP,
    remainingMonsterHP: combatResult.remainingMonsterHP,
    xpEarned: rewards.xpEarned,
    itemDropped: rewards.itemDropped,
    combatLog: combatResult.combatLog,
  };
}
