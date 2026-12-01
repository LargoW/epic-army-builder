import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, addFormation, setUpgrade, setSize, summarize, validate, withProfiles, rosterProfiles, poolSummary,
} from "../engine/engine.js";
import { buildExport, toToken, parseInput, sanitize } from "../engine/exchange.js";

// Chaos Space Marines - Emperor's Children (Epic UK quick reference, 171126).
// Expected values come from the PDF, not from the data file. Unit names are the original English names used by the PDF.
const load = (p) => JSON.parse(readFileSync(new URL(`../data/euk/chaos/${p}.json`, import.meta.url), "utf8"));
const raw = load("emperorschildren");
const profiles = load("emperorschildren.profiles");
const data = withProfiles(raw, profiles);
const ARMY = "euk/chaos/emperorschildren";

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
  assert.deepEqual(initiative, { "tag:navy": "2+", "f-ec-daemonic-knights": "2+", "*": "1+" });
});

test("section and tag agree: core, elite, support, titans, daemons", () => {
  const tagsOf = {
    core: ["core"],
    elite: ["elite"],
    support: ["support"],
    titans: ["aircraft", "spacecraft", "war-engine"],
    daemons: ["daemon-pool"],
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
    "f-ec-retinue": [275, { "ec-lord": 1, "ec-noise-marine": 6 }],
    "f-ec-blade-host": [275, { "ec-lord": 1, "ec-infractor": 6 }],
    "f-ec-terminators": [350, { "ec-lord": 1, "ec-terminator": 4 }],
    "f-ec-bike-company": [300, { "ec-lord": 1, "ec-bike": 6 }],
    "f-ec-armoured-company": [175, { "ec-predator": 4 }],
    "f-ec-defiler-pack": [275, { "ec-defiler": 4 }],
    "f-ec-chaos-space-marines": [225, { "ec-csm": 6, "ec-rhino": 3 }],
    "f-ec-daemonic-knights": [300, { "ec-daemon-knight": 4 }],
    "f-ec-hellblade-flight": [200, { "ec-hellblade": 3 }],
    "f-ec-helltalon-flight": [225, { "ec-helltalon": 2 }],
    "f-ec-spacecraft": [150, { "ec-devastation-cruiser": 1 }],
    "f-ec-questor-titan": [275, { "ec-questor-titan": 1 }],
    "f-ec-subjugator-titan": [225, { "ec-subjugator-titan": 1 }],
    "f-ec-reviler-titan": [650, { "ec-reviler-titan": 1 }],
    "f-ec-painlord-titan": [800, { "ec-painlord-titan": 1 }],
    "f-ec-lesser-daemon-pool": [0, {}],
    "f-ec-greater-daemon-pool": [0, {}],
  };
  assert.deepEqual(Object.keys(expected).sort(), data.formations.map((f) => f.id).sort(), "table covers every formation");
  for (const [id, [pts, roster]] of Object.entries(expected)) {
    const [s] = army(id);
    assert.equal(entry(s).pts, pts, `${id} points`);
    assert.deepEqual(entry(s).roster, roster, `${id} roster`);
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

test("Warlord: 0-1 per army, replaces the Lord", () => {
  let [s, [u]] = army("f-ec-retinue");
  s = pick(s, u, "u-ec-warlord", "1");
  assert.equal(entry(s).pts, 325);
  assert.deepEqual(entry(s).roster, { "ec-warlord": 1, "ec-noise-marine": 6 });
  assert.deepEqual(codes(s), []);

  let [t, [first, second]] = army("f-ec-retinue", "f-ec-retinue");
  t = pick(t, first, "u-ec-warlord", "1");
  t = pick(t, second, "u-ec-warlord", "1");
  assert.deepEqual(allCodes(t), ["upgrade-limit"]);
  assert.equal(validate(data, t)[0].params.id, "warlord-per-army");
});

test("Daemon Prince variants: Lord or Warlord, with or without wings", () => {
  const rows = [
    ["prince", 325, { "ec-daemon-prince": 1, "ec-noise-marine": 6 }],
    ["prince-winged", 325, { "ec-daemon-prince-winged": 1, "ec-noise-marine": 6 }],
  ];
  for (const [variant, pts, roster] of rows) {
    let [s, [u]] = army("f-ec-retinue");
    s = pick(s, u, "u-ec-daemon-prince", variant);
    assert.equal(entry(s).pts, pts, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  for (const [variant, roster] of [
    ["prince-supreme", { "ec-daemon-prince-supreme": 1, "ec-noise-marine": 6 }],
    ["prince-supreme-winged", { "ec-daemon-prince-supreme-winged": 1, "ec-noise-marine": 6 }],
  ]) {
    let [s, [u]] = army("f-ec-retinue");
    s = pick(s, u, "u-ec-warlord", "1");
    s = pick(s, u, "u-ec-daemon-prince", variant);
    assert.equal(entry(s).pts, 375, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
});

test("Rhinos: exactly enough to carry the formation (no spare seats)", () => {
  let [s, [u]] = army("f-ec-retinue");
  s = pick(s, u, "u-ec-rhinos", "1", 3);
  assert.equal(entry(s).pts, 275);
  assert.deepEqual(entry(s).roster, { "ec-lord": 1, "ec-noise-marine": 6, "ec-rhino": 3 });
  assert.deepEqual(codes(s), []);

  let [s2, [u2]] = army("f-ec-retinue");
  s2 = pick(s2, u2, "u-ec-rhinos", "1", 2);
  assert.deepEqual(codes(s2), ["transport-incomplete"], "two Rhinos for six units is not enough");
});

test("Havocs: replace two Noise Marine units with Emperor’s Children Havocs for 25", () => {
  let [s, [u]] = army("f-ec-retinue");
  s = pick(s, u, "u-ec-havocs", "1");
  assert.equal(entry(s).pts, 300);
  assert.deepEqual(entry(s).roster, { "ec-lord": 1, "ec-havoc": 2, "ec-noise-marine": 4 });
  assert.deepEqual(codes(s), []);
});

test("Defilers, Flawless Blade and upgrade lists of the formations", () => {
  let [s, [u]] = army("f-ec-retinue");
  s = pick(s, u, "u-ec-defilers", "1", 2);
  assert.equal(entry(s).pts, 275 + 2 * 75);

  let [s2, [u2]] = army("f-ec-blade-host");
  s2 = pick(s2, u2, "u-ec-flawless-blade", "1");
  assert.equal(entry(s2).pts, 300);
  assert.deepEqual(entry(s2).roster, { "ec-lord": 1, "ec-infractor": 4, "ec-flawless-blade": 2 });
  assert.deepEqual(codes(s2), []);
});

test("upgrades are only offered where the list allows them", () => {
  let [s, [u]] = army("f-ec-terminators");
  assert.ok(codes(s).length === 0);
  let [s2, [u2]] = army("f-ec-armoured-company");
  assert.ok(codes(s2).length === 0);
  let [s3, [u3]] = army("f-ec-retinue");
  assert.ok(codes(pick(s3, u3, "u-ec-rhinos", "1", 4)).includes("variant-max"));
  assert.ok(codes(pick(s3, u3, "u-ec-land-raiders", "1", 5)).includes("variant-max"));
});

// ---------------------------------------------------------------- daemons

test("Daemonic Pact adds 1 lesser daemon to the pool for free", () => {
  let [s, [u]] = army("f-ec-retinue");
  s = pick(s, u, "u-ec-daemonic-pact", "1");
  const pools = poolSummary(data, s);
  const lesser = pools.find((p) => p.id === "lesser");
  assert.equal(lesser.free, 1);
  assert.equal(lesser.total, 1);
  assert.deepEqual(lesser.sources.map((x) => [x.label, x.points]), [["Daemonic Pact", 1]]);
});

test("lesser daemon pool: 15 points per daemon, any mix of Slaanesh daemons", () => {
  let [s, [u]] = army("f-ec-lesser-daemon-pool");
  s = pick(s, u, "u-ec-daemonettes", "1", 2);
  assert.equal(entry(s).pts, 30);
  assert.deepEqual(entry(s).roster, { "ec-daemonettes": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "lesser").total, 2);

  let [s2, [u2]] = army("f-ec-lesser-daemon-pool");
  s2 = pick(s2, u2, "u-ec-daemon-beasts", "1", 2);
  assert.equal(entry(s2).pts, 30);
  assert.deepEqual(entry(s2).roster, { "ec-daemon-beasts": 2 });
});

test("greater daemon pool: 50 points per daemon, the Keeper of Secrets", () => {
  let [s, [u]] = army("f-ec-greater-daemon-pool");
  s = pick(s, u, "u-ec-greater-keeper-of-secrets", "1", 2);
  assert.equal(entry(s).pts, 100);
  assert.deepEqual(entry(s).roster, { "ec-keeper-of-secrets": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "greater").total, 2);
});

test("daemon upgrades do not count towards the four-upgrade limit of the pool", () => {
  let [s, [u]] = army("f-ec-lesser-daemon-pool");
  for (const up of ["u-ec-daemon-beasts", "u-ec-daemonettes", "u-ec-daemonettes-steeds"]) s = pick(s, u, up, "1");
  assert.deepEqual(codes(s), []);
  assert.equal(entry(s).pts, 45);
});

// ---------------------------------------------------------------- limits

test("elite formations: one per Emperor’s Children core formation", () => {
  let [s] = army("f-ec-retinue", "f-ec-terminators");
  assert.deepEqual(allCodes(s), []);
  let [s2] = army("f-ec-retinue", "f-ec-terminators", "f-ec-bike-company");
  assert.deepEqual(allCodes(s2), ["formation-limit"]);
  assert.equal(validate(data, s2)[0].params.id, "elite-per-core");
});

test("support formations: two per core formation, none without a core formation", () => {
  let [s] = army("f-ec-retinue", "f-ec-armoured-company", "f-ec-defiler-pack");
  assert.deepEqual(allCodes(s), []);
  let [s2] = army("f-ec-retinue", "f-ec-armoured-company", "f-ec-defiler-pack", "f-ec-chaos-space-marines");
  assert.ok(allCodes(s2).includes("formation-limit"));
  assert.equal(validate(data, s2).some((v) => v.code === "formation-limit" && v.params.id === "support-per-core"), true);
  let [s3] = army("f-ec-armoured-company");
  assert.deepEqual(allCodes(s3), ["formation-limit"], "support formation without a core formation");
});

test("0-1 Spacecraft and 0-1 daemon pools", () => {
  let [s] = army("f-ec-retinue", "f-ec-retinue", "f-ec-spacecraft");
  assert.deepEqual(allCodes(s), [], "150 of 700 is below one third");
  let [s2] = army("f-ec-retinue", "f-ec-retinue", "f-ec-retinue", "f-ec-spacecraft", "f-ec-spacecraft");
  assert.ok(allCodes(s2).includes("formation-limit"));
  assert.ok(validate(data, s2).some((v) => v.code === "formation-limit" && v.params.id === "spacecraft-limit"));
  let [s3] = army("f-ec-lesser-daemon-pool", "f-ec-lesser-daemon-pool");
  assert.ok(validate(data, s3).some((v) => v.code === "formation-limit" && v.params.id === "lesser-daemon-pool-limit"));
  let [s4] = army("f-ec-greater-daemon-pool", "f-ec-greater-daemon-pool");
  assert.ok(validate(data, s4).some((v) => v.code === "formation-limit" && v.params.id === "greater-daemon-pool-limit"));
});

test("Aircraft, Spacecraft, War Engines and Titans: at most one third of the army (exactly one third is allowed)", () => {
  let [s] = army("f-ec-retinue", "f-ec-retinue", "f-ec-questor-titan");
  assert.equal(summarize(data, s).total, 825);
  assert.deepEqual(allCodes(s), [], "275 of 825 is exactly one third");
  let [s2] = army("f-ec-retinue", "f-ec-retinue", "f-ec-retinue", "f-ec-painlord-titan");
  assert.deepEqual(allCodes(s2), ["share-limit"], "800 of 1675");
  assert.equal(validate(data, s2)[0].params.id, "titans-navy-share");
  let [s3] = army("f-ec-retinue", "f-ec-retinue", "f-ec-retinue", "f-ec-hellblade-flight");
  assert.deepEqual(allCodes(s3), [], "200 of 1225 is below one third");
});

test("up to four upgrades per formation, each upgrade only once", () => {
  let [s, [u]] = army("f-ec-retinue");
  for (const [up, v] of [["u-ec-champion", "1"], ["u-ec-icon-bearer", "1"], ["u-ec-defilers", "1"], ["u-ec-daemonic-pact", "1"]])
    s = pick(s, u, up, v);
  assert.deepEqual(codes(s), [], "four upgrades");
  s = pick(s, u, "u-ec-vindicators", "1");
  assert.deepEqual(codes(s), ["upgrade-limit"], "a fifth upgrade");
});

// ---------------------------------------------------------------- profiles

test("unit names are the original English names from the quick reference", () => {
  const expected = {
    "ec-lord": "Chaos Space Marine Lord",
    "ec-warlord": "Chaos Space Marine Warlord",
    "ec-champion": "Chaos Space Marine Champion",
    "ec-icon-bearer": "Chaos Space Marine Icon Bearer",
    "ec-daemon-prince": "Emperor's Children Daemon Prince",
    "ec-daemon-prince-winged": "Emperor's Children Daemon Prince with Wings",
    "ec-daemon-prince-supreme": "Emperor's Children Daemon Prince (Supreme Commander)",
    "ec-daemon-prince-supreme-winged": "Emperor's Children Daemon Prince with Wings (Supreme Commander)",
    "ec-csm": "Chaos Space Marines",
    "ec-noise-marine": "Noise Marines",
    "ec-havoc": "Emperor's Children Havocs",
    "ec-infractor": "Infractors",
    "ec-flawless-blade": "Flawless Blade",
    "ec-terminator": "Emperor's Children Terminators",
    "ec-bike": "Emperor's Children Bikes",
    "ec-dreadnought": "Chaos Dreadnought",
    "ec-rhino": "Chaos Space Marine Rhino",
    "ec-predator": "Chaos Space Marine Predator",
    "ec-land-raider": "Chaos Space Marine Land Raider",
    "ec-vindicator": "Chaos Space Marine Vindicator",
    "ec-defiler": "Emperor's Children Defiler",
    "ec-daemon-knight": "Chaos Daemon Knight",
    "ec-hellblade": "Chaos Hellblade Fighter",
    "ec-helltalon": "Chaos Helltalon Fighter Bomber",
    "ec-devastation-cruiser": "Chaos Devastation Class Cruiser",
    "ec-despoiler-battleship": "Chaos Despoiler Class Battleship",
    "ec-questor-titan": "Chaos Questor Titan",
    "ec-subjugator-titan": "Chaos Subjugator Titan",
    "ec-reviler-titan": "Chaos Reviler Titan",
    "ec-painlord-titan": "Chaos Painlord Titan",
    "ec-daemon-beasts": "Daemonic Beasts – Lesser Daemons",
    "ec-daemonettes": "Daemonettes – Lesser Daemons of Slaanesh",
    "ec-daemonettes-steeds": "Daemonettes on Steeds – Lesser Daemons of Slaanesh",
    "ec-keeper-of-secrets": "Keeper of Secrets – Greater Daemon of Slaanesh",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, name] of Object.entries(expected)) {
    assert.equal(profiles.units[id].name, name, id);
    assert.equal(data.units[id].name, name, `${id} army name`);
  }
});

test("unit profiles match the quick reference (type, speed, armour, close combat, firefight)", () => {
  const expected = {
    "ec-lord": ["CH", "n/a", null, null, null],
    "ec-warlord": ["CH", "n/a", null, null, null],
    "ec-champion": ["CH", "n/a", null, null, null],
    "ec-icon-bearer": ["CH", "n/a", null, null, null],
    "ec-daemon-prince": ["INF", "15cm", "3+", "3+", "3+"],
    "ec-daemon-prince-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "ec-daemon-prince-supreme": ["INF", "15cm", "3+", "3+", "3+"],
    "ec-daemon-prince-supreme-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "ec-csm": ["INF", "15cm", "4+", "4+", "4+"],
    "ec-noise-marine": ["INF", "15cm", "4+", "4+", "3+"],
    "ec-havoc": ["INF", "15cm", "4+", "5+", "3+"],
    "ec-infractor": ["INF", "15cm", "4+", "3+", "5+"],
    "ec-flawless-blade": ["INF", "15cm", "4+", "3+", "5+"],
    "ec-terminator": ["INF", "15cm", "4+", "3+", "3+"],
    "ec-bike": ["INF", "35cm", "4+", "4+", "4+"],
    "ec-dreadnought": ["AV", "15cm", "4+", "4+", "4+"],
    "ec-rhino": ["AV", "30cm", "5+", "6+", "6+"],
    "ec-predator": ["AV", "30cm", "4+", "6+", "5+"],
    "ec-land-raider": ["AV", "25cm", "4+", "6+", "4+"],
    "ec-vindicator": ["AV", "25cm", "4+", "6+", "4+"],
    "ec-defiler": ["AV", "20cm", "4+", "4+", "3+"],
    "ec-daemon-knight": ["AV", "30cm", "4+", "5+", "4+"],
    "ec-hellblade": ["AC", "Fighter", "6+", null, null],
    "ec-helltalon": ["AC", "Fighter Bomber", "5+", null, null],
    "ec-devastation-cruiser": ["SC", "n/a", null, null, null],
    "ec-despoiler-battleship": ["SC", "n/a", null, null, null],
    "ec-questor-titan": ["WE", "35cm", "5+", "5+", "3+"],
    "ec-subjugator-titan": ["WE", "35cm", "5+", "3+", "5+"],
    "ec-reviler-titan": ["WE", "20cm", "4+", "3+", "3+"],
    "ec-painlord-titan": ["WE", "15cm", "4+", "2+", "3+"],
    "ec-daemon-beasts": ["INF", "20cm", "4+", "3+", null],
    "ec-daemonettes": ["INF", "15cm", "4+", "3+", null],
    "ec-daemonettes-steeds": ["INF", "30cm", "5+", "3+", null],
    "ec-keeper-of-secrets": ["WE", "15cm", "4+", "3+", "4+"],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected)) {
    const p = profiles.units[id];
    assert.deepEqual([p.type, p.speed, p.armour, p.cc, p.ff], want, id);
  }
});

test("weapons match the quick reference (name | range | firepower)", () => {
  const expected = {
    "ec-lord": ["Daemon Weapon|Base Contact|Assault Wpns, MW, EA (+1)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "ec-warlord": ["Daemon Weapon|Base Contact|Assault Wpns, MW, EA (+1)"],
    "ec-champion": ["Daemonic Bolt|15cm|Small Arms, EA (+1), First Str"],
    "ec-icon-bearer": [],
    "ec-daemon-prince": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Lash of Pain|15cm|Small Arms, MW, EA (+1), First Str"],
    "ec-daemon-prince-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Lash of Pain|15cm|Small Arms, MW, EA (+1), First Str"],
    "ec-daemon-prince-supreme": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Lash of Pain|15cm|Small Arms, MW, EA (+1), First Str"],
    "ec-daemon-prince-supreme-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Lash of Pain|15cm|Small Arms, MW, EA (+1), First Str"],
    "ec-csm": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "ec-noise-marine": ["Sonic Blasters|15cm|Small Arms", "Blast Masters|30cm|AP5+/AT6+, Disrupt"],
    "ec-havoc": ["Sonic Blasters|15cm|Small Arms", "2 × Blast Masters|30cm|AP5+/AT6+, Disrupt"],
    "ec-infractor": ["Dueling Blades|Base Contact|Assault Wpns, First Strike"],
    "ec-flawless-blade": ["Bliss Blades|Base Contact|Assault Wpns, MW, EA (+1)"],
    "ec-terminator": ["Doom Sirens|15cm|Small Arms, First Str", "Power Weapons|Base Contact|Assault Wpns, MW, EA (+1)", "2 × Blast Masters|30cm|AP5+/AT6+, Disrupt"],
    "ec-bike": ["Doom Sirens|15cm|Small Arms, First Str"],
    "ec-dreadnought": ["Power Fist|Base Contact|Assault Wpns, MW, EA (+1)", "Twin Autocannons|45cm|AP4+/AT5+"],
    "ec-rhino": ["Twin Bolters|15cm|Small Arms"],
    "ec-predator": ["2 × Heavy Bolter|30cm|AP5+", "Twin Lascannons|45cm|AT4+"],
    "ec-land-raider": ["Twin Heavy Bolters|30cm|AP4+", "2 × Twin Lascannons|45cm|AT4+"],
    "ec-vindicator": ["Demolisher Cannon|30cm|AP3+/AT4+, Ignore Cover"],
    "ec-defiler": ["Sonic Disruptor|45cm|AP5+/AT6+, Disrupt", "2 × Blast Masters|30cm|AP5+/AT6+, Disrupt", "Battle Claws|Base Contact|Assault Wpns, MW, EA (+1)", "Warp Scream|15cm|Small Arms, First Str, Ignore Cover"],
    "ec-daemon-knight": ["Castigator Cannon|45cm|3 × AP3+/AT5+"],
    "ec-hellblade": ["2 × Reaper Autocannons|30cm|AP4+/AT6+/AA6+, FF Arc"],
    "ec-helltalon": ["Incendiary Bombs|15cm|2BP, Ignore Cover, FF Arc", "Twin Lascannons|30cm|AT4+/AA4+, FF Arc", "Havoc Launcher|45cm|AP5+/AT6+, FF Arc"],
    "ec-devastation-cruiser": ["Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
    "ec-despoiler-battleship": ["3 × Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
    "ec-questor-titan": ["2 × Castigator Cannon|45cm|3 × AP3+/AT5+", "2 × Battlecannon|75cm|AP4+/AT4+"],
    "ec-subjugator-titan": ["2 × Hellclaw|75cm|Assault Wpns, TK (D3), EA (+1)", "2 × Battlecannon|75cm|AP4+/AT4+"],
    "ec-reviler-titan": ["Battlehead|15cm|Small Arms, EA (+2), FF Arc", "Sonic Devastator|45cm|4 × AP3+/AT4+, Disrupt, FF Arc", "Castigator Cannon|45cm|3 × AP3+/AT5+, F Arc", "Tail|75cm|AP4+/AT4+"],
    "ec-painlord-titan": ["Battlehead|15cm|Small Arms, EA (+2), FF Arc", "Lash of Torment|45cm|MW3+, TK (D3+1), F Arc", "Sonic Devastator Beam|60cm|4 × AP3+/AT4+, Disrupt, FF Arc", "Beam of Pleasure|75cm|MW3+, TK (D3+1), F Arc"],
    "ec-daemon-beasts": ["Claws and Fangs|Base Contact|Assault Wpns"],
    "ec-daemonettes": ["Daemonic Claws|Base Contact|Assault Wpns"],
    "ec-daemonettes-steeds": ["Daemonic Claws|Base Contact|Assault Wpns"],
    "ec-keeper-of-secrets": ["Lash of Torment|Base Contact|Assault Wpn, MW, EA (+1), First Strike", "Gaze of Slaanesh|30cm|3 × MW4+", "Gaze of Slaanesh|15cm|Small Arms, MW, EA (+1), First Strike"],
  };
  const expectedKeys = new Set(Object.keys(expected));
  for (const id of Object.keys(profiles.units)) {
    if (profiles.units[id] && profiles.units[id].weapons) assert.ok(expectedKeys.has(id), `no expected weapons for ${id}`);
  }
  for (const id of Object.keys(expected)) assert.ok(Object.hasOwn(profiles.units, id), `no profile for ${id}`);
  for (const [id, want] of Object.entries(expected))
    assert.deepEqual(profiles.units[id].weapons.map((w) => `${w.name}|${w.range}|${w.firepower}`), want, id);
});

test("special rules match the quick reference", () => {
  const names = (id) => (profiles.units[id].specialRules || []).map((r) => r.name || r);
  assert.deepEqual(profiles.specialRules.map((r) => r.name), [
    "Summoned Units", "Favour of the Gods", "Augment Summoning", "Daemonic Focus", "Dreadclaws", "Chaos Lords",
  ]);
  const expected = {
    "ec-lord": ["Invulnerable Save", "Commander", "Leader", "Lord has Daemon Weapon, Sorcerer has Warp Bolt"],
    "ec-warlord": ["Invulnerable Save", "Supreme Commander"],
    "ec-champion": ["Augment Summoning (2D3)", "Invulnerable Save", "Sacrifice to gain Augment Summoning (6)"],
    "ec-icon-bearer": ["Daemonic Focus", "Invulnerable Save", "Leader"],
    "ec-daemon-prince": ["Commander", "Fearless", "Leader", "Reinforced Armour", "Teleport", "May have wings for speed 30cm, Armour 4+"],
    "ec-daemon-prince-winged": ["Commander", "Fearless", "Leader", "Reinforced Armour", "Teleport"],
    "ec-csm": [],
    "ec-noise-marine": ["Fearless"],
    "ec-havoc": ["Fearless"],
    "ec-infractor": ["Fearless", "Infiltrate"],
    "ec-flawless-blade": ["Fearless", "Infiltrate", "Invulnerable Save", "First Strike"],
    "ec-terminator": ["Fearless", "Reinforced Armour", "Thick Rear Armour"],
    "ec-bike": ["Fearless", "Mounted"],
    "ec-dreadnought": ["Fearless", "Walker"],
    "ec-rhino": ["Invulnerable Save", "Transport (up to two: Chaos Space Marines, Emperor’s Children Havocs, Noise Marines, Infractors, Flawless Blade)"],
    "ec-predator": [],
    "ec-land-raider": ["Reinforced Armour", "Thick Rear Armour", "Transport (one Emperor’s Children Terminator or up to two: Emperor’s Children Havocs, Noise Marines, Infractors, Flawless Blade)"],
    "ec-vindicator": ["Walker"],
    "ec-defiler": ["Fearless", "Infiltrator", "Invulnerable Save", "Walker"],
    "ec-daemon-knight": ["Fearless", "Invulnerable Save", "Scout", "Walker"],
    "ec-hellblade": [],
    "ec-helltalon": [],
    "ec-devastation-cruiser": ["May carry up to twenty units to deploy in Dreadclaws"],
    "ec-despoiler-battleship": ["May carry up to forty units to deploy in Dreadclaws", "Slow and Steady"],
    "ec-questor-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 3", "Void Shields: 2", "Crit: +1 dam, staggers D6cm in random direction, models contacted hit on 6+"],
    "ec-subjugator-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 3", "Void Shields: 2", "Crit: +1 dam, staggers D6cm in random direction, models contacted hit on 6+"],
    "ec-reviler-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 6", "Void Shields: 4", "Crit: Roll a D6 every turn: on 1 destroyed, units within 5cm hit on 5+, on 2-3 +1 dam, on 4-6 repaired no further trouble."],
    "ec-painlord-titan": ["Fearless", "Thick Rear Armour", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 8", "Void Shields: 6", "Crit: Roll a D6 every turn: on 1 destroyed, units within 5cm hit on 5+, on 2-3 +1 dam, on 4-6 repaired no further trouble."],
    "ec-daemon-beasts": ["Infiltrators", "Invulnerable Save", "Summoning Cost (1)"],
    "ec-daemonettes": ["First Strike", "Invulnerable Save", "Summoning Cost (1)"],
    "ec-daemonettes-steeds": ["First Strike", "Invulnerable Save", "Summoning Cost (1)"],
    "ec-keeper-of-secrets": ["Daemonic Focus", "Fearless", "Inspiring", "Invulnerable Save", "Reinforced Armour", "Walker", "Summoning Cost (8)", "Dam Cap: 3", "Crit: Destroyed, daemons within 5cm destroyed on 6+"],
  };
  for (const [id, want] of Object.entries(expected)) assert.deepEqual(names(id), want, id);
});

// ---------------------------------------------------------------- exchange

test("export -> link -> import round-trips sizes, per-unit counts and upgrades", () => {
  let [s, [retinue, terminators, lesser]] = army("f-ec-retinue", "f-ec-terminators", "f-ec-lesser-daemon-pool");
  s = pick(s, retinue, "u-ec-warlord", "1");
  s = pick(s, retinue, "u-ec-rhinos", "1", 3);
  s = pick(s, retinue, "u-ec-havocs", "1");
  s = pick(s, terminators, "u-ec-teleport", "1");
  s = pick(s, lesser, "u-ec-daemon-beasts", "1", 2);
  const { total, entries } = summarize(data, s);
  const exp = buildExport({ army: ARMY, armyVersion: raw.version, name: "Emperor's Children", state: s, entries, total });
  assert.equal(exp.ruleset, "euk");
  assert.equal(exp.formations[0].formation, "f-ec-retinue");
  assert.equal(exp.formations[1].formation, "f-ec-terminators");
  assert.equal(exp.formations[2].formation, "f-ec-lesser-daemon-pool");
  assert.equal(exp.formations[0].upgrades.find((u) => u.upgrade === "u-ec-rhinos").count, 3);
  const back = sanitize(parseInput(toToken(exp)), data);
  assert.deepEqual(back.state, JSON.parse(JSON.stringify(s)));
  assert.equal(back.dropped, 0);
  assert.equal(summarize(data, back.state).total, total);
});
