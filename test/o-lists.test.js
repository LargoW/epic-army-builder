import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  createState,
  addFormation,
  setSize,
  setChoice,
  setUpgrade,
  computeEntry,
  validate,
} from "../engine/engine.js";

const root = fileURLToPath(new URL("../data/", import.meta.url));
const load = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));

test("Orks: every formation in all 5 lists is valid in its base configuration and all refs resolve", () => {
  const files = [
    "ear-de/o/goffsclan.json",
    "ear-de/o/bloodaxeclan.json",
    "ear-de/o/gargants.json",
    "ear-de/o/snakebiteclan.json",
    "ear-de/o/speedfreks.json",
  ];
  for (const rel of files) {
    const data = load(rel);
    const upgIds = new Set(data.upgrades.map((u) => u.id));
    const fmIds = new Set(data.formations.map((f) => f.id));
    for (const s of data.sections) {
      for (const id of s.formations) assert.ok(fmIds.has(id), `${rel}: section fm ${id}`);
    }
    for (const f of data.formations) {
      for (const u of f.upgrades || []) assert.ok(upgIds.has(u), `${rel}: upgrade ${u}`);
      const st = addFormation(createState(), f.id);
      const entry = computeEntry(data, st.formations[0]);
      assert.deepEqual(entry.problems, [], `${rel}: base ${f.id}`);
    }
  }
});

test("Blood Axes: Plünderer-Brigade, Mek-Stampfa-Mob, Mek-Dread-Mob and Oddboy requires", () => {
  const data = load("ear-de/o/bloodaxeclan.json");
  let s = createState();
  s = addFormation(s, "ba-pluenderer");
  let e = computeEntry(data, s.formations[0]);
  assert.equal(e.pts, 150);
  assert.equal(e.roster["ba-erbeuteter-leman-russ"], 4);

  s = setSize(s, 1, "g");
  s = setUpgrade(s, 1, "ba-upgrade-oddboy-pluenderer", "n", 0, 1);
  assert.ok(validate(data, s).some((v) => v.code === "variant-requires"));
  s = setUpgrade(s, 1, "ba-upgrade-mega-wummenpanza-115-max1", "n", 0, 2);
  assert.deepEqual(validate(data, s), []);
  assert.equal(computeEntry(data, s.formations[0]).pts, 250 + 230 + 50);

  let s2 = addFormation(createState(), "ba-mekstampfa");
  s2 = setSize(s2, 1, "r");
  s2 = setUpgrade(s2, 1, "ba-upgrade-supap-275-max1", "n", 0, 2);
  assert.deepEqual(validate(data, s2), []);
  assert.equal(computeEntry(data, s2.formations[0]).pts, 525 + 550);

  const s3 = addFormation(createState(), "ba-mekdread");
  assert.equal(computeEntry(data, s3.formations[0]).roster["ba-deffdread"], 1);
});

test("Bad Moons Gargantenmob: Großer Gargant banner choice, Festungsmob, Pulsa price, support limit", () => {
  const data = load("ear-de/o/gargants.json");
  let s = createState();
  s = addFormation(s, "bam-greatgargant");
  s = setUpgrade(s, 1, "bam-upgrade-banner-greatgargant", "gork");
  assert.equal(computeEntry(data, s.formations[0]).pts, 800);

  s = addFormation(s, "bam-festung");
  assert.equal(computeEntry(data, s.formations[1]).roster["bam-megawummen"], 1);

  s = addFormation(s, "bam-rokkitz");
  s = setUpgrade(s, 3, "bam-upgrade-pulsa", "n", 0, 4);
  assert.equal(computeEntry(data, s.formations[2]).pts, 150 + 120);

  s = addFormation(s, "bam-mekwummen");
  assert.deepEqual(validate(data, s), []);
  s = addFormation(s, "bam-mekdread");
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit"));
});

test("Snakebites: Boarboyz, Junka-Brigade, Mob der Snakebites and Wildboyz", () => {
  const data = load("ear-de/o/snakebiteclan.json");
  let s = createState();
  s = addFormation(s, "sn-mob");
  assert.deepEqual(computeEntry(data, s.formations[0]).roster, {
    "sn-grobiane": 2,
    "sn-jager": 6,
    "sn-grots": 3,
  });
  s = setUpgrade(s, 1, "sn-upgrade-wyrdboy-brute", "n", 0, 1);
  s = setUpgrade(s, 1, "sn-upgrade-gross-squig-transport", "orkosaurus");
  assert.deepEqual(validate(data, s), []);
  assert.equal(computeEntry(data, s.formations[0]).pts, 200 + 25 + 175);

  s = addFormation(s, "sn-boarboyz");
  assert.deepEqual(computeEntry(data, s.formations[1]).roster, {
    "sn-pigdok": 1,
    "sn-wildschweinreiter": 8,
  });

  s = addFormation(s, "sn-junka");
  assert.deepEqual(computeEntry(data, s.formations[2]).roster, {
    "sn-grobiane": 1,
    "sn-schrottkarren": 5,
    "sn-schrottpikkup": 6,
  });
  assert.deepEqual(validate(data, s), []);
});

test("Speedfreaks: Mob, Festungsmob, Blitz-Brigade Spleenrippa and Dakkajets perUnit", () => {
  const data = load("ear-de/o/speedfreks.json");
  let s = createState();
  s = addFormation(s, "sef-mob");
  s = setSize(s, 1, "g");
  s = setChoice(s, 1, 3, { "sef-waghbikes": 4, "sef-brennabuggy": 4 });
  s = setUpgrade(s, 1, "sef-upgrade-mob-bossbike-replace", "n", 0, 1);
  const mobE = computeEntry(data, s.formations[0]);
  assert.equal(mobE.pts, 350);
  assert.equal(mobE.roster["sef-boss"], 1);
  assert.equal(mobE.roster["sef-bosswaaghbikes"], 1);
  assert.equal(mobE.roster["sef-heizakultpikkup"], 7);

  s = addFormation(s, "sef-blitz");
  s = setChoice(s, 2, 0, { "sef-kampfpanza": 3, "sef-flakpanza": 1 });
  s = setUpgrade(s, 2, "sef-upgrade-spleenrippa", "n", 0, 2);
  const blitzE = computeEntry(data, s.formations[1]);
  assert.equal(blitzE.roster["sef-spleenrippa"], 2);
  assert.equal(blitzE.roster["sef-kampfpanza"], 1);
  assert.equal(blitzE.pts, 150 + 40);

  s = addFormation(s, "sef-jagdbomma");
  s = setUpgrade(s, 3, "sef-upgrade-dakkajet", "n", 0, 4);
  assert.equal(computeEntry(data, s.formations[2]).pts, 200 + 140);
  assert.ok(validate(data, s).some((v) => v.code === "share-limit"));
});
