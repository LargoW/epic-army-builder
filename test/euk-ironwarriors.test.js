import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, addFormation, setUpgrade, setSize, summarize, validate, withProfiles, rosterProfiles, poolSummary,
} from "../engine/engine.js";
import { buildExport, toToken, parseInput, sanitize } from "../engine/exchange.js";

// Chaos Space Marines - Iron Warriors (Epic UK quick reference, 210826).
// Expected values come from the PDF, not from the data file. Unit names are the original English names used by the PDF.
const load = (p) => JSON.parse(readFileSync(new URL(`../data/euk/chaos/${p}.json`, import.meta.url), "utf8"));
const raw = load("ironwarriors");
const profiles = load("ironwarriors.profiles");
const data = withProfiles(raw, profiles);
const ARMY = "euk/chaos/ironwarriors";

function army(...ids) {
  let s = createState();
  const uids = ids.map((id) => {
    s = addFormation(s, id);
    return s.nextUid - 1;
  });
  return [s, uids];
}
const allCodes = (s) => validate(data, s).map((v) => v.code);
const codes = (s) => allCodes(s).filter((c) => c !== "formation-limit" && c !== "share-limit");
const entry = (s, i = 0) => summarize(data, s).entries[i];
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const pick = (s, uid, upgrade, variant, count = 1) => setUpgrade(s, uid, upgrade, variant, 0, count);

test("all unit, upgrade and section references resolve and every unit has a profile", () => {
  const units = new Set(Object.keys(data.units));
  const upgrades = new Set(data.upgrades.map((u) => u.id));
  const formations = new Set(data.formations.map((f) => f.id));
  for (const f of data.formations) {
    for (const slot of f.units) assert.ok(units.has(slot.unit), `${f.id}: unit ${slot.unit}`);
    for (const z of f.sizes || []) for (const slot of z.units || []) assert.ok(units.has(slot.unit), `${f.id}/${z.id}: unit ${slot.unit}`);
    for (const u of f.upgrades) assert.ok(upgrades.has(u), `${f.id}: upgrade ${u}`);
  }
  for (const u of data.upgrades)
    for (const v of u.variants)
      for (const fx of v.effects || []) for (const id of [fx.unit, fx.from, fx.to].filter(Boolean)) assert.ok(units.has(id), `${u.id}/${v.id}: unit ${id}`);
  const inSection = data.sections.flatMap((s) => s.formations);
  for (const id of inSection) assert.ok(formations.has(id), `section lists unknown formation ${id}`);
  for (const f of data.formations) assert.equal(inSection.filter((x) => x === f.id).length, 1, `${f.id} in exactly one section`);
  for (const id of units) assert.ok(profiles.units[id], `profile for ${id}`);
  assert.deepEqual(data.upgrades.filter((u) => !data.formations.some((f) => f.upgrades.includes(u.id))), [], "unused upgrades");
  for (const f of data.formations) {
    const [s] = army(f.id);
    assert.ok(rosterProfiles(data, entry(s).roster).every((r) => r.profile && r.name), `${f.id}: profiles`);
  }
});

test("constraints and initiative have working selectors and an actual limit", () => {
  const tags = new Set(data.formations.flatMap((f) => f.tags || []));
  const ids = new Set([...data.formations.map((f) => f.id), ...data.upgrades.map((u) => u.id)]);
  const bad = [];
  const check = (where, sel) => arr(sel).forEach((s) => {
    if (s === "*") return;
    if (s.startsWith("tag:") ? !tags.has(s.slice(4)) : !ids.has(s)) bad.push(`${where}: "${s}"`);
  });
  for (const c of raw.formationConstraints || []) {
    check(`${c.id}.from`, c.from); check(`${c.id}.forEach`, c.forEach);
    if (!arr(c.from).length || (c.max == null && !c.maxShare)) bad.push(`${c.id}: needs from and max/maxShare`);
  }
  for (const c of raw.upgradeConstraints || []) {
    check(`${c.id}.from`, c.from); check(`${c.id}.appliesTo`, c.appliesTo);
    if (!arr(c.from).length || (c.max == null && c.maxTotal == null)) bad.push(`${c.id}: needs from and max/maxTotal`);
  }
  (raw.initiative || []).forEach((i, n) => check(`initiative[${n}]`, i.formations));
  assert.deepEqual(bad, []);
});

test("strategy rating and initiative match the quick reference", () => {
  assert.equal(raw.strategy, 4);
  const initiative = Object.fromEntries(raw.initiative.map((i) => [i.formations.join(","), i.value]));
  assert.deepEqual(initiative, { "tag:navy": "2+", "*": "1+" });
});

test("section and tag agree: core, elite, support, titans", () => {
  const tagsOf = {
    core: ["core"],
    elite: ["elite"],
    support: ["support"],
    titans: ["aircraft", "spacecraft", "war-engine"],
  };
  for (const s of data.sections)
    for (const id of s.formations) {
      const f = data.formations.find((x) => x.id === id);
      assert.ok(tagsOf[s.id].some((t) => f.tags.includes(t)), `${id} in ${s.id}`);
    }
});

test("every formation is valid in its base configuration (elite/support need a core formation, titans are limited by share)", () => {
  for (const f of data.formations) {
    const [s] = army(f.id);
    assert.deepEqual(codes(s), [], f.id);
  }
});

// ---------------------------------------------------------------- formations

test("base points and units of every formation", () => {
  const expected = {
    "f-iw-company": [300, { "iw-lord": 1, "iw-csm": 6, "iw-havoc": 2 }],
    "f-iw-defiler-assault-pack": [275, { "iw-defiler": 4 }],
    "f-iw-vindicator-company": [250, { "iw-vindicator": 6 }],
    "f-iw-armoured-company": [175, { "iw-predator": 4 }],
    "f-iw-artillery-battery": [275, { "iw-basilisk": 4 }],
    "f-iw-havocs": [350, { "iw-lord": 1, "iw-havoc": 4, "iw-land-raider": 2 }],
    "f-iw-stormsword-company": [550, { "iw-stormsword": 3 }],
    "f-iw-siegehammer": [225, { "iw-lord": 1, "iw-assault-marine": 6 }],
    "f-iw-obliterators": [425, { "iw-obliterator": 5 }],
    "f-iw-decimators": [225, { "iw-decimator": 1 }],
    "f-iw-chosen": [125, { "iw-chosen": 4 }],
    "f-iw-terminators": [225, { "iw-lord": 1, "iw-terminator": 4 }],
    "f-iw-dreadnought-pack": [250, { "iw-dreadnought": 5 }],
    "f-iw-hellblade-flight": [200, { "iw-hellblade": 3 }],
    "f-iw-helltalon-flight": [225, { "iw-helltalon": 2 }],
    "f-iw-harbinger": [400, { "iw-harbinger": 1 }],
    "f-iw-spacecraft": [150, { "iw-devastation-cruiser": 1 }],
    "f-iw-ordinatus-chaotica": [525, { "iw-ordinatus-chaotica": 1 }],
    "f-iw-ravager-titan": [650, { "iw-ravager-titan": 1 }],
    "f-iw-siegelord-titan": [800, { "iw-siegelord-titan": 1 }],
  };
  assert.deepEqual(Object.keys(expected).sort(), data.formations.map((f) => f.id).sort(), "table covers every formation");
  for (const [id, [pts, roster]] of Object.entries(expected)) {
    const [s] = army(id);
    assert.equal(entry(s).pts, pts, `${id} points`);
    assert.deepEqual(entry(s).roster, roster, `${id} roster`);
  }
});

test("spacecraft sizes: Devastation Class Cruiser or Despoiler Class Battleship", () => {
  const rows = [
    ["f-iw-spacecraft", "devastation", 150, { "iw-devastation-cruiser": 1 }],
    ["f-iw-spacecraft", "despoiler", 250, { "iw-despoiler-battleship": 1 }],
  ];
  for (const [formation, size, pts, roster] of rows) {
    let [s, [u]] = army(formation);
    s = setSize(s, u, size);
    assert.equal(entry(s).pts, pts, `${formation}/${size} points`);
    assert.deepEqual(entry(s).roster, roster, `${formation}/${size} roster`);
  }
});

// ---------------------------------------------------------------- upgrades

test("switching between variants of one upgrade replaces the previous choice (never adds)", () => {
  for (const f of data.formations)
    for (const upId of f.upgrades) {
      const up = data.upgrades.find((u) => u.id === upId);
      const basePts = entry(army(f.id)[0]).pts;
      for (const a of up.variants)
        for (const b of up.variants) {
          let [s, [u]] = army(f.id);
          s = setUpgrade(s, u, up.id, a.id);
          s = setUpgrade(s, u, up.id, b.id);
          assert.equal(s.formations[0].upgrades.length, 1, `${f.id}/${up.id} ${a.id}->${b.id}: one entry`);
          assert.equal(entry(s).pts, basePts + b.pts, `${f.id}/${up.id} ${a.id}->${b.id}: points`);
        }
    }
});

test("Warsmith: 0-1 per army, replaces the Lord", () => {
  let [s, [u]] = army("f-iw-company");
  s = pick(s, u, "u-iw-warsmith", "1");
  assert.equal(entry(s).pts, 350);
  assert.deepEqual(entry(s).roster, { "iw-warsmith": 1, "iw-csm": 6, "iw-havoc": 2 });
  assert.deepEqual(codes(s), []);

  let [t, [first, second]] = army("f-iw-company", "f-iw-company");
  t = pick(t, first, "u-iw-warsmith", "1");
  t = pick(t, second, "u-iw-warsmith", "1");
  assert.deepEqual(allCodes(t), ["upgrade-limit"]);
  assert.equal(validate(data, t)[0].params.id, "warlord-per-army");
});

test("Daemon Prince variants: Lord or Warsmith, with or without wings", () => {
  const rows = [
    ["prince", 350, { "iw-daemon-prince": 1, "iw-csm": 6, "iw-havoc": 2 }],
    ["prince-winged", 350, { "iw-daemon-prince-winged": 1, "iw-csm": 6, "iw-havoc": 2 }],
  ];
  for (const [variant, pts, roster] of rows) {
    let [s, [u]] = army("f-iw-company");
    s = pick(s, u, "u-iw-daemon-prince", variant);
    assert.equal(entry(s).pts, pts, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  for (const [variant, roster] of [
    ["prince-supreme", { "iw-daemon-prince-supreme": 1, "iw-csm": 6, "iw-havoc": 2 }],
    ["prince-supreme-winged", { "iw-daemon-prince-supreme-winged": 1, "iw-csm": 6, "iw-havoc": 2 }],
  ]) {
    let [s, [u]] = army("f-iw-company");
    s = pick(s, u, "u-iw-warsmith", "1");
    s = pick(s, u, "u-iw-daemon-prince", variant);
    assert.equal(entry(s).pts, 400, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  let [s, [u]] = army("f-iw-company");
  s = pick(s, u, "u-iw-daemon-prince", "prince-supreme");
  assert.deepEqual(codes(s), ["replace-insufficient"], "the Supreme Commander variant needs a Warsmith");
});

test("Rhinos: exactly enough to carry the formation (no spare seats)", () => {
  let [s, [u]] = army("f-iw-company");
  s = pick(s, u, "u-iw-rhinos", "1", 4);
  assert.equal(entry(s).pts, 340);
  assert.deepEqual(entry(s).roster, { "iw-lord": 1, "iw-csm": 6, "iw-havoc": 2, "iw-rhino": 4 });
  assert.deepEqual(codes(s), []);

  let [s2, [u2]] = army("f-iw-company");
  s2 = pick(s2, u2, "u-iw-rhinos", "1", 3);
  assert.deepEqual(codes(s2), ["transport-incomplete"], "three Rhinos for eight units is not enough");
});

test("Armoured Company: up to four extra Predators, any number may become Land Raiders (+25 each)", () => {
  let [s, [u]] = army("f-iw-armoured-company");
  s = pick(s, u, "u-iw-armoured-predators", "1", 4);
  assert.equal(entry(s).pts, 175 + 4 * 50);
  assert.deepEqual(entry(s).roster, { "iw-predator": 8 });
  assert.deepEqual(codes(s), []);

  let [s2, [u2]] = army("f-iw-armoured-company");
  s2 = pick(s2, u2, "u-iw-armoured-land-raiders", "1", 1);
  assert.equal(entry(s2).pts, 200);
  assert.deepEqual(entry(s2).roster, { "iw-land-raider": 1 });
  assert.deepEqual(codes(s2), []);
});

test("Terminators: one or two extra units for 60 each, all may Teleport for 50", () => {
  let [s, [u]] = army("f-iw-terminators");
  s = pick(s, u, "u-iw-terminator-extra", "1", 2);
  assert.equal(entry(s).pts, 225 + 2 * 60);
  assert.deepEqual(entry(s).roster, { "iw-lord": 1, "iw-terminator": 6 });
  assert.deepEqual(codes(s), []);

  s = pick(s, u, "u-iw-terminator-extra", "1", 3);
  assert.deepEqual(codes(s), ["variant-max"], "no more than two extra Terminators");

  let [s2, [u2]] = army("f-iw-terminators");
  s2 = pick(s2, u2, "u-iw-teleport", "1");
  assert.equal(entry(s2).pts, 275);
  assert.deepEqual(entry(s2).roster, { "iw-lord": 1, "iw-terminator": 4 });
  assert.deepEqual(codes(s2), []);
});

test("Land Raiders: 75 each or two for 125, up to eight", () => {
  const rows = [
    ["1", 1, 375, 1],
    ["1", 8, 775, 8],
    ["2", 1, 425, 2],
    ["2", 4, 725, 8],
  ];
  for (const [variant, n, pts, landRaiders] of rows) {
    let [s, [u]] = army("f-iw-company");
    s = pick(s, u, "u-iw-land-raiders", variant, n);
    assert.equal(entry(s).pts, pts, `${variant}/${n} points`);
    assert.equal(entry(s).roster["iw-land-raider"], landRaiders, `${variant}/${n} Land Raiders`);
    assert.deepEqual(codes(s), [], `${variant}/${n}`);
  }
});

test("Havocs: add two Havocs units for 75 points", () => {
  let [s, [u]] = army("f-iw-company");
  s = pick(s, u, "u-iw-havocs", "1");
  assert.equal(entry(s).pts, 375);
  assert.deepEqual(entry(s).roster, { "iw-lord": 1, "iw-csm": 6, "iw-havoc": 4 });
  assert.deepEqual(codes(s), []);
});

test("upgrades are only offered where the list allows them", () => {
  let [s, [u]] = army("f-iw-terminators");
  assert.ok(codes(pick(s, u, "u-iw-rhinos", "1")).includes("upgrade-not-allowed"));
  let [s2, [u2]] = army("f-iw-armoured-company");
  assert.ok(codes(pick(s2, u2, "u-iw-daemon-prince", "prince")).includes("upgrade-not-allowed"));
  let [s3, [u3]] = army("f-iw-chosen");
  assert.ok(codes(pick(s3, u3, "u-iw-defilers", "1")).includes("upgrade-not-allowed"));
});

// ---------------------------------------------------------------- limits

test("elite formations: one per Iron Warriors Core Formation, none without a core formation", () => {
  let [s] = army("f-iw-company", "f-iw-terminators");
  assert.deepEqual(allCodes(s), []);
  let [s2] = army("f-iw-company", "f-iw-company", "f-iw-terminators", "f-iw-decimators");
  assert.deepEqual(allCodes(s2), [], "two Core Formations allow two Elite formations");
  let [s3] = army("f-iw-obliterators", "f-iw-decimators");
  assert.deepEqual(allCodes(s3), [], "elite formations without a core formation are valid");
});

test("support formations: two per core formation, none without a core formation", () => {
  let [s] = army("f-iw-company", "f-iw-armoured-company", "f-iw-artillery-battery");
  assert.deepEqual(allCodes(s), []);
  let [s2] = army("f-iw-company", "f-iw-armoured-company", "f-iw-artillery-battery", "f-iw-havocs");
  assert.deepEqual(allCodes(s2), ["formation-limit"]);
  assert.equal(validate(data, s2).some((v) => v.code === "formation-limit" && v.params.id === "support-per-core"), true);
  let [s3] = army("f-iw-armoured-company");
  assert.deepEqual(allCodes(s3), ["formation-limit"], "support formation without a core formation");
});

test("0-1 Spacecraft and war engines; Aircraft, Spacecraft, War Engines and Titans: at most one third of the army", () => {
  let [s] = army("f-iw-company", "f-iw-spacecraft");
  assert.deepEqual(allCodes(s), [], "150 of 450 is exactly one third");
  let [s2] = army("f-iw-hellblade-flight", "f-iw-helltalon-flight", "f-iw-harbinger");
  assert.deepEqual(allCodes(s2), [], "625 of 1225 is below one third");
  let [s3] = army("f-iw-company", "f-iw-ravager-titan");
  assert.deepEqual(allCodes(s3), ["share-limit"], "950 of 1500; the Ravager is 650, more than one third");
  assert.equal(validate(data, s3)[0].params.id, "titans-navy-share");
  let [s4] = army("f-iw-spacecraft", "f-iw-spacecraft");
  assert.ok(validate(data, s4).some((v) => v.code === "formation-limit" && v.params.id === "spacecraft-limit"));
});

test("up to four upgrades per formation, each upgrade only once", () => {
  let [s, [u]] = army("f-iw-company");
  for (const [up, v] of [["u-iw-basilisk", "1"], ["u-iw-dreadnoughts", "1"], ["u-iw-vindicators", "1"], ["u-iw-defilers", "1"]])
    s = pick(s, u, up, v);
  assert.deepEqual(codes(s), [], "four upgrades");
  s = pick(s, u, "u-iw-hunter", "1");
  assert.deepEqual(codes(s), ["upgrade-limit"], "a fifth upgrade");
});

// ---------------------------------------------------------------- profiles

test("unit names are the original English names from the quick reference", () => {
  const expected = {
    "iw-lord": "Iron Warriors Lord",
    "iw-warsmith": "Iron Warriors Warsmith",
    "iw-daemon-prince": "Daemon Prince",
    "iw-daemon-prince-winged": "Daemon Prince with Wings",
    "iw-daemon-prince-supreme": "Daemon Prince (Supreme Commander)",
    "iw-daemon-prince-supreme-winged": "Daemon Prince with Wings (Supreme Commander)",
    "iw-csm": "Chaos Space Marine",
    "iw-chosen": "Chaos Space Marine Chosen",
    "iw-havoc": "Chaos Space Marine Havocs",
    "iw-assault-marine": "Iron Warriors Assault Marines",
    "iw-breacher": "Breachers",
    "iw-terminator": "Iron Warriors Terminators",
    "iw-obliterator": "Chaos Obliterators",
    "iw-dreadnought": "Chaos Siege Dreadnought",
    "iw-rhino": "Chaos Space Marine Rhino",
    "iw-predator": "Chaos Space Marine Predator",
    "iw-land-raider": "Chaos Space Marine Land Raider",
    "iw-vindicator": "Chaos Space Marine Vindicator",
    "iw-basilisk": "Chaos Basilisk",
    "iw-hunter": "Chaos Hunter",
    "iw-defiler": "Chaos Defiler",
    "iw-stormsword": "Chaos Stormsword",
    "iw-decimator": "Chaos Decimator",
    "iw-ordinatus-chaotica": "Chaos Ordinatus Chaotica",
    "iw-ravager-titan": "Chaos Ravager Titan",
    "iw-siegelord-titan": "Chaos Siegelord Titan",
    "iw-hellblade": "Chaos Hellblade Fighter",
    "iw-helltalon": "Chaos Helltalon Fighter Bomber",
    "iw-harbinger": "Chaos Harbinger Bomber",
    "iw-devastation-cruiser": "Chaos Devastation Class Cruiser",
    "iw-despoiler-battleship": "Chaos Despoiler Class Battleship",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, name] of Object.entries(expected)) {
    assert.equal(profiles.units[id].name, name, id);
    assert.equal(data.units[id].name, name, `${id} army name`);
  }
});

test("unit profiles match the quick reference (type, speed, armour, close combat, firefight)", () => {
  const expected = {
    "iw-lord": ["CH", "n/a", null, null, null],
    "iw-warsmith": ["CH", "n/a", null, null, null],
    "iw-daemon-prince": ["INF", "15cm", "3+", "3+", "3+"],
    "iw-daemon-prince-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "iw-daemon-prince-supreme": ["INF", "15cm", "3+", "3+", "3+"],
    "iw-daemon-prince-supreme-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "iw-csm": ["INF", "15cm", "4+", "4+", "4+"],
    "iw-chosen": ["INF", "15cm", "4+", "4+", "4+"],
    "iw-havoc": ["INF", "15cm", "4+", "5+", "3+"],
    "iw-assault-marine": ["INF", "15cm", "4+", "3+", "4+"],
    "iw-breacher": ["INF", "15cm", "5+", "4+", "4+"],
    "iw-terminator": ["INF", "15cm", "4+", "3+", "3+"],
    "iw-obliterator": ["INF", "15cm", "4+", "3+", "3+"],
    "iw-dreadnought": ["AV", "15cm", "4+", "4+", "4+"],
    "iw-rhino": ["AV", "30cm", "5+", "6+", "6+"],
    "iw-predator": ["AV", "30cm", "4+", "6+", "5+"],
    "iw-land-raider": ["AV", "25cm", "4+", "6+", "4+"],
    "iw-vindicator": ["AV", "25cm", "4+", "6+", "4+"],
    "iw-basilisk": ["AV", "20cm", "5+", "6+", "5+"],
    "iw-hunter": ["AV", "30cm", "5+", "6+", "6+"],
    "iw-defiler": ["AV", "20cm", "4+", "4+", "3+"],
    "iw-stormsword": ["WE", "15cm", "4+", "6+", "4+"],
    "iw-decimator": ["WE", "15cm", "4+", "4+", "4+"],
    "iw-ordinatus-chaotica": ["WE", "10cm", "5+", "6+", "5+"],
    "iw-ravager-titan": ["WE", "20cm", "4+", "3+", "4+"],
    "iw-siegelord-titan": ["WE", "15cm", "4+", "2+", "4+"],
    "iw-hellblade": ["AC", "Fighter", "6+", null, null],
    "iw-helltalon": ["AC", "Fighter Bomber", "5+", null, null],
    "iw-harbinger": ["WE", "Fighter Bomber", "5+", null, null],
    "iw-devastation-cruiser": ["SC", "n/a", null, null, null],
    "iw-despoiler-battleship": ["SC", "n/a", null, null, null],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected)) {
    const p = profiles.units[id];
    assert.deepEqual([p.type, p.speed, p.armour, p.cc, p.ff], want, id);
  }
});

test("weapons match the quick reference (name | range | firepower)", () => {
  const expected = {
    "iw-lord": ["Servo arm|Base Contact|Assault Wpns, MW, EA (+1)"],
    "iw-warsmith": ["Servo arm|Base Contact|Assault Wpns, MW, EA (+1)"],
    "iw-daemon-prince": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "iw-daemon-prince-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "iw-daemon-prince-supreme": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "iw-daemon-prince-supreme-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "iw-csm": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "iw-chosen": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "iw-havoc": ["Bolters|15cm|Small Arms", "2 × Autocannon|45cm|AP5+/AT6+"],
    "iw-assault-marine": ["Bolters|15cm|Small Arms", "Chainswords|Base Contact|Assault Wpns"],
    "iw-breacher": ["Breaching Shield|Base Contact|Assault Wpn"],
    "iw-terminator": ["Combi-Bolters|15cm|Small Arms", "Power Weapons|Base Contact|Assault Wpns, MW, EA (+1)", "2 × Heavy Flamers|15cm|AP4+, Ignore Cover"],
    "iw-obliterator": ["3 × Body Weapons|45cm|AP5+/AT5+/AA6+"],
    "iw-dreadnought": ["Siege Drill & Heavy Flamer|Base Contact|Assault Wpns, MW, EA (+1)", "Twin Heavy Bolters|30cm|AP4+"],
    "iw-rhino": ["Twin Bolters|15cm|Small Arms"],
    "iw-predator": ["2 × Heavy Bolter|30cm|AP5+", "Twin Lascannons|45cm|AT4+"],
    "iw-land-raider": ["Twin Heavy Bolters|30cm|AP4+", "2 × Twin Lascannons|45cm|AT4+"],
    "iw-vindicator": ["Demolisher Cannon|30cm|AP3+/AT4+, Ignore Cover"],
    "iw-basilisk": ["Heavy Bolter|30cm|AP5+", "Earthshaker|120cm|AP4+/AT4+ or 1BP, Indirect"],
    "iw-hunter": ["Hunter Killer|60cm|AT4+/AA4+"],
    "iw-defiler": ["Battlecannon|75cm|AP4+/AT4+", "Reaper Autocannons|30cm|AP4+/AT6+", "Twin Heavy Flamers|15cm|AP3+, Ignore Cover", "Battle Claws|Base Contact|Assault Wpns, MW, EA (+1)"],
    "iw-stormsword": ["Siege Cannon|45cm|3BP, Disrupt, Ignore Cover, FF Arc", "Heavy Bolter|30cm|AP5+, FF Arc", "2 × Twin Heavy Bolters|30cm|AP4+", "2 × Heavy Flamers|30cm|AP4+, Ignore Cover"],
    "iw-decimator": ["Decimator Cannon|45cm|3BP, MW, Ignore Cover, FF Arc", "2 × Twin Reaper Autocannons|30cm|AP3+/AT5+, R Arc", "2 × Twin Reaper Autocannons|30cm|AP3+/AT5+, L Arc"],
    "iw-ordinatus-chaotica": ["Doomfire Cannon|60cm|8BP, Disrupt, Indirect, Forward Arc", "2 × Lascannon|45cm|AT5+", "2 × Heavy Bolter|30cm|AP5+"],
    "iw-ravager-titan": ["Battle Head|15cm|Small Arms, EA (+2), FF Arc", "Doom Burner|45cm|MW2+, TK (D3), Ignore Cover, FF Arc", "2 × Death Storm|45cm|4 × AP4+/AT4+, F Arc", "Tail|75cm|AP4+/AT4+", "Tail|15cm|Small Arms, EA (+1)"],
    "iw-siegelord-titan": ["Siegehead|15cm|Small Arms, EA (+1), Ignore Cover, FF Arc", "Siege Hammer|Base Contact|Assault Wpn, TK (D3+1), EA (+2), F Arc", "Ironfist Assault Pod|30cm|6 × AP4+/AT6+, F Arc", "2 × Hellstrike Cannon|60cm|3BP, MW, Ignore Cover, F Arc", "Tail|75cm|AP4+/AT4+"],
    "iw-hellblade": ["2 × Reaper Autocannons|30cm|AP4+/AT6+/AA6+, FF Arc"],
    "iw-helltalon": ["Incendiary Bombs|15cm|2BP, Ignore Cover, FF Arc", "Twin Lascannons|30cm|AT4+/AA4+, FF Arc", "Havoc Launcher|45cm|AP5+/AT6+, FF Arc"],
    "iw-harbinger": ["Incendiary Bombs|15cm|6BP, Ignore Cover, FF Arc", "Reaper Autocannon|30cm|AP4+/AT6+/AA6+, FF Arc", "Reaper Autocannon|15cm|AP4+/AT6+/AA6+, R Arc", "Reaper Autocannon|15cm|AP4+/AT6+/AA6+, L Arc"],
    "iw-devastation-cruiser": ["Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
    "iw-despoiler-battleship": ["3 × Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected))
    assert.deepEqual(profiles.units[id].weapons.map((w) => `${w.name}|${w.range}|${w.firepower}`), want, id);
});

test("special rules match the quick reference", () => {
  const names = (id) => (profiles.units[id].specialRules || []).map((r) => r.name || r);
  assert.deepEqual(profiles.specialRules.map((r) => r.name), ["Dreadclaws", "Iron Warriors Lords"]);
  const expected = {
    "iw-lord": ["Invulnerable Save", "Commander", "Leader"],
    "iw-warsmith": ["Invulnerable Save", "Supreme Commander", "Fearless"],
    "iw-csm": [],
    "iw-chosen": ["Scouts"],
    "iw-havoc": [],
    "iw-assault-marine": [],
    "iw-breacher": ["Reinforced Armour"],
    "iw-terminator": ["Reinforced Armour", "Thick Rear Armour"],
    "iw-obliterator": ["Fearless", "Reinforced Armour", "Teleport", "Thick Rear Armour"],
    "iw-dreadnought": ["Fearless", "Walker"],
    "iw-rhino": ["Transport (up to two: Berzerkers, Chosen, Chaos Space Marines, Chaos Space Marine Havocs, Noise Marines, Plague Marines, Thousand Sons)"],
    "iw-predator": [],
    "iw-land-raider": ["Reinforced Armour", "Thick Rear Armour", "Transport (one Iron Warriors Terminator or up to two: Chaos Space Marines, Chaos Space Marine Havocs, Iron Warriors Assault Marines, Breachers, Chaos Space Marine Chosen)"],
    "iw-vindicator": ["Walker"],
    "iw-basilisk": [],
    "iw-hunter": [],
    "iw-defiler": ["Fearless", "Infiltrator", "Invulnerable Save", "Walker"],
    "iw-stormsword": ["Reinforced Armour", "Dam Cap: 3", "Crit: Destroyed, models within 5cm hit on 6+"],
    "iw-decimator": ["Fearless", "Reinforced Armour", "Dam Cap: 3", "Crit: Destroyed, models within 5cm hit on 6+"],
    "iw-ordinatus-chaotica": ["Fearless", "Reinforced Armour", "Dam Cap: 4", "Void Shields: 4", "Crit: Destroyed, units within 5cm take a hit on a 5+."],
    "iw-ravager-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 6", "Void Shields: 4", "Crit: Roll a D6 every turn: on 1 destroyed, units within 5cm hit on 5+, on 2-3 +1 dam, on 4-6 repaired no further trouble."],
    "iw-siegelord-titan": ["Fearless", "Reinforced Armour", "Thick Rear Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 8", "Void Shields: 6", "Crit: +1 dam, rampages 3D6cm in random direction, models contacted hit on 4+."],
    "iw-hellblade": [],
    "iw-helltalon": [],
    "iw-harbinger": ["Reinforced Armour", "Dam Cap: 4", "Crit: Destroyed."],
    "iw-devastation-cruiser": ["May carry up to twenty units to deploy in Dreadclaws"],
    "iw-despoiler-battleship": ["May carry up to forty units to deploy in Dreadclaws", "Slow and Steady"],
  };
  for (const [id, want] of Object.entries(expected)) assert.deepEqual(names(id), want, id);
});

// ---------------------------------------------------------------- exchange

test("export -> link -> import round-trips sizes, per-unit counts and upgrades", () => {
  let [s, [company, titans, lesser]] = army("f-iw-company", "f-iw-ravager-titan", "f-iw-hellblade-flight");
  s = pick(s, company, "u-iw-warsmith", "1");
  s = pick(s, company, "u-iw-rhinos", "1", 4);
  s = pick(s, company, "u-iw-daemon-prince", "prince");
  const { total, entries } = summarize(data, s);
  const exp = buildExport({ army: ARMY, armyVersion: raw.version, name: "Iron Warriors", state: s, entries, total });
  assert.equal(exp.ruleset, "euk");
  assert.equal(exp.formations[0].formation, "f-iw-company");
  assert.equal(exp.formations[1].formation, "f-iw-ravager-titan");
  assert.equal(exp.formations[2].formation, "f-iw-hellblade-flight");
  assert.equal(exp.formations[0].upgrades.find((u) => u.upgrade === "u-iw-rhinos").count, 4);
  const back = sanitize(parseInput(toToken(exp)), data);
  assert.deepEqual(back.state, JSON.parse(JSON.stringify(s)));
  assert.equal(back.dropped, 0);
  assert.equal(summarize(data, back.state).total, total);
});
