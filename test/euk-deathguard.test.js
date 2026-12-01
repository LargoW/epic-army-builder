import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, addFormation, setUpgrade, setSize, summarize, validate, withProfiles, rosterProfiles, poolSummary,
} from "../engine/engine.js";
import { buildExport, toToken, parseInput, sanitize } from "../engine/exchange.js";

// Chaos Space Marines - Death Guard (Epic UK quick reference, 210826).
// Expected values come from the PDF, not from the data file. Unit names are the original English names used by the PDF.
const load = (p) => JSON.parse(readFileSync(new URL(`../data/euk/chaos/${p}.json`, import.meta.url), "utf8"));
const raw = load("deathguard");
const profiles = load("deathguard.profiles");
const data = withProfiles(raw, profiles);
const ARMY = "euk/chaos/deathguard";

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
  assert.deepEqual(initiative, { "tag:daemon-pool,tag:navy": "2+", "f-dg-plague-engines,f-dg-zombie-infestation": "2+", "*": "1+" });
});

test("section and tag agree: core, elite, support, titans, daemons", () => {
  const tagsOf = {
    core: ["core"],
    elite: ["elite"],
    support: ["support"],
    titans: ["aircraft", "spacecraft", "war-engine"],
    "navy-titans": ["aircraft", "spacecraft", "war-engine"],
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
    "f-dg-retinue": [300, { "dg-lord": 1, "dg-plague-marine": 7 }],
    "f-dg-terminators": [350, { "dg-lord": 1, "dg-terminator": 4 }],
    "f-dg-defiler-pack": [275, { "dg-defiler": 4 }],
    "f-dg-armoured-company": [175, { "dg-predator": 4 }],
    "f-dg-plague-reaper-company": [200, { "dg-plague-reaper": 1 }],
    "f-dg-plague-engines": [325, { "dg-contagion-engine": 4 }],
    "f-dg-chaos-space-marines": [225, { "dg-csm": 6, "dg-rhino": 3 }],
    "f-dg-blight-drones": [200, { "dg-blight-drone": 4 }],
    "f-dg-zombie-infestation": [175, { "dg-plague-zombie": 3 }],
    "f-dg-hellblade-flight": [200, { "dg-hellblade": 3 }],
    "f-dg-helltalon-flight": [225, { "dg-helltalon": 2 }],
    "f-dg-spacecraft": [100, { "dg-plagueship": 1 }],
    "f-dg-plaguehound-titan": [275, { "dg-plaguehound-titan": 1 }],
    "f-dg-repugnant-titan": [650, { "dg-repugnant-titan": 1 }],
    "f-dg-plaguelord-titan": [800, { "dg-plaguelord-titan": 1 }],
    "f-dg-lesser-daemon-pool": [0, {}],
    "f-dg-greater-daemon-pool": [0, {}],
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
  let [s, [u]] = army("f-dg-retinue");
  s = pick(s, u, "u-dg-warlord", "1");
  assert.equal(entry(s).pts, 350);
  assert.deepEqual(entry(s).roster, { "dg-warlord": 1, "dg-plague-marine": 7 });
  assert.deepEqual(codes(s), []);

  let [t, [first, second]] = army("f-dg-retinue", "f-dg-retinue");
  t = pick(t, first, "u-dg-warlord", "1");
  t = pick(t, second, "u-dg-warlord", "1");
  assert.deepEqual(allCodes(t), ["upgrade-limit"]);
  assert.equal(validate(data, t)[0].params.id, "warlord-per-army");
});

test("Daemon Prince variants: Lord or Warlord, with or without wings", () => {
  const rows = [
    ["prince", 350, { "dg-daemon-prince": 1, "dg-plague-marine": 7 }],
    ["prince-winged", 350, { "dg-daemon-prince-winged": 1, "dg-plague-marine": 7 }],
  ];
  for (const [variant, pts, roster] of rows) {
    let [s, [u]] = army("f-dg-retinue");
    s = pick(s, u, "u-dg-daemon-prince", variant);
    assert.equal(entry(s).pts, pts, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  for (const [variant, roster] of [
    ["prince-supreme", { "dg-daemon-prince": 1, "dg-plague-marine": 7 }],
    ["prince-supreme-winged", { "dg-daemon-prince-winged": 1, "dg-plague-marine": 7 }],
  ]) {
    let [s, [u]] = army("f-dg-retinue");
    s = pick(s, u, "u-dg-warlord", "1");
    s = pick(s, u, "u-dg-daemon-prince", variant);
    assert.equal(entry(s).pts, 400, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
});

test("Rhinos: exactly enough to carry the formation (no spare seats)", () => {
  const rows = [
    [4, 340, { "dg-lord": 1, "dg-plague-marine": 7, "dg-rhino": 4 }, []],
    [3, 330, { "dg-lord": 1, "dg-plague-marine": 7, "dg-rhino": 3 }, ["transport-incomplete"]],
    [5, 350, { "dg-lord": 1, "dg-plague-marine": 7, "dg-rhino": 5 }, ["variant-max", "vehicle-surplus"]],
  ];
  for (const [n, pts, roster, want] of rows) {
    let [s, [u]] = army("f-dg-retinue");
    s = pick(s, u, "u-dg-rhinos", "1", n);
    assert.equal(entry(s).pts, pts, `${n} Rhinos points`);
    assert.deepEqual(entry(s).roster, roster, `${n} Rhinos roster`);
    assert.deepEqual(codes(s), want, `${n} Rhinos`);
  }
});

test("Armoured Company: up to three extra Predators, any number may become Land Raiders (+25 each)", () => {
  let [s, [u]] = army("f-dg-armoured-company");
  s = pick(s, u, "u-dg-armoured-predators", "1", 3);
  assert.equal(entry(s).pts, 175 + 3 * 50);
  assert.deepEqual(entry(s).roster, { "dg-predator": 7 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-dg-armoured-company");
  s = pick(s, u, "u-dg-armoured-land-raiders", "1", 2);
  assert.equal(entry(s).pts, 175 + 2 * 25);
  assert.deepEqual(entry(s).roster, { "dg-predator": 2, "dg-land-raider": 2 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-dg-armoured-company");
  s = pick(s, u, "u-dg-armoured-land-raiders", "1", 4);
  assert.equal(entry(s).pts, 175 + 4 * 25);
  assert.deepEqual(entry(s).roster, { "dg-land-raider": 4 });
  assert.deepEqual(codes(s), []);
});

test("Terminators: one or two extra units for 60 each, all may Teleport for 50", () => {
  let [s, [u]] = army("f-dg-terminators");
  s = pick(s, u, "u-dg-terminator-extra", "1", 2);
  assert.equal(entry(s).pts, 350 + 2 * 60);
  assert.deepEqual(entry(s).roster, { "dg-lord": 1, "dg-terminator": 6 });
  assert.deepEqual(codes(s), []);

  s = pick(s, u, "u-dg-terminator-extra", "1", 3);
  assert.deepEqual(codes(s), ["variant-max"], "no more than two extra Terminators");

  [s, [u]] = army("f-dg-terminators");
  s = pick(s, u, "u-dg-teleport", "1");
  assert.equal(entry(s).pts, 400);
  assert.deepEqual(entry(s).roster, { "dg-lord": 1, "dg-terminator": 4 });
  assert.deepEqual(codes(s), []);
});

test("Havocs: replace up to three Plague Marine units with Death Guard Havoc units for 25", () => {
  let [s, [u]] = army("f-dg-retinue");
  s = pick(s, u, "u-dg-havocs", "1");
  assert.equal(entry(s).pts, 325);
  assert.deepEqual(entry(s).roster, { "dg-havoc": 3, "dg-plague-marine": 4, "dg-lord": 1 });
  assert.deepEqual(codes(s), []);
});

test("Defilers, Contagion Engines, Plague Reapers, Plague Tower and Daemon Pact", () => {
  let [s, [u]] = army("f-dg-retinue");
  s = pick(s, u, "u-dg-defilers", "1", 3);
  assert.equal(entry(s).pts, 300 + 3 * 75);
  assert.deepEqual(entry(s).roster, { "dg-defiler": 3, "dg-lord": 1, "dg-plague-marine": 7 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-dg-plague-engines");
  s = pick(s, u, "u-dg-plague-tower", "1");
  assert.equal(entry(s).pts, 650);
  assert.deepEqual(entry(s).roster, { "dg-contagion-engine": 4, "dg-plague-tower": 1 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-dg-plague-reaper-company");
  s = pick(s, u, "u-dg-contagion-engines", "1");
  assert.equal(entry(s).pts, 275);
  assert.deepEqual(codes(s), []);

  let [p, [pu]] = army("f-dg-retinue");
  p = pick(p, pu, "u-dg-daemonic-pact", "1");
  assert.equal(entry(p).pts, 325);
  const pools = poolSummary(data, p);
  const lesser = pools.find((x) => x.id === "lesser");
  assert.equal(lesser.free, 1);
  assert.equal(lesser.total, 1);
});

test("upgrades are only offered where the list allows them", () => {
  let [s, [u]] = army("f-dg-terminators");
  assert.ok(codes(pick(s, u, "u-dg-rhinos", "1")).includes("upgrade-not-allowed"));
  [s, [u]] = army("f-dg-defiler-pack");
  assert.ok(codes(pick(s, u, "u-dg-vindicators", "1")).includes("upgrade-not-allowed"));
  [s, [u]] = army("f-dg-blight-drones");
  assert.ok(codes(pick(s, u, "u-dg-vindicators", "1")).includes("upgrade-not-allowed"));
});

// ---------------------------------------------------------------- daemons

test("Daemonic Pact adds 1 lesser daemon to the pool for free", () => {
  let [s, [u]] = army("f-dg-retinue");
  s = pick(s, u, "u-dg-daemonic-pact", "1");
  const pools = poolSummary(data, s);
  const lesser = pools.find((p) => p.id === "lesser");
  assert.equal(lesser.free, 1);
  assert.equal(lesser.total, 1);
  assert.deepEqual(lesser.sources.map((x) => [x.label, x.points]), [["Daemonic Pact", 1]]);
});

test("lesser daemon pool: 15 points per daemon, any mix", () => {
  let [s, [u]] = army("f-dg-lesser-daemon-pool");
  s = pick(s, u, "u-dg-plague-bearers", "1", 2);
  assert.equal(entry(s).pts, 30);
  assert.deepEqual(entry(s).roster, { "dg-plague-bearers": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "lesser").total, 2);
});

test("greater daemon pool: 50 points per daemon, any mix", () => {
  let [s, [u]] = army("f-dg-greater-daemon-pool");
  s = pick(s, u, "u-dg-greater-daemon", "1", 2);
  assert.equal(entry(s).pts, 100);
  assert.deepEqual(entry(s).roster, { "dg-greater-daemon": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "greater").total, 2);
});

test("daemon upgrades do not count towards the four-upgrade limit of the pool", () => {
  let [s, [u]] = army("f-dg-lesser-daemon-pool");
  for (const up of ["u-dg-daemon-beasts", "u-dg-plague-bearers", "u-dg-nurglings"]) s = pick(s, u, up, "1");
  assert.deepEqual(codes(s), []);
  assert.equal(entry(s).pts, 45);
});

// ---------------------------------------------------------------- limits

test("elite formations: one per Death Guard Retinue", () => {
  let [s] = army("f-dg-retinue", "f-dg-terminators");
  assert.deepEqual(allCodes(s), []);
  [s] = army("f-dg-retinue", "f-dg-terminators", "f-dg-defiler-pack");
  assert.deepEqual(allCodes(s), ["formation-limit"]);
  assert.equal(validate(data, s)[0].params.id, "elite-per-retinue");
});

test("support formations: two per core formation, none without a core formation", () => {
  let [s] = army("f-dg-retinue", "f-dg-armoured-company", "f-dg-blight-drones");
  assert.deepEqual(allCodes(s), [], "two Support formations per Retinue");
  [s] = army("f-dg-retinue", "f-dg-armoured-company", "f-dg-blight-drones", "f-dg-zombie-infestation");
  assert.ok(allCodes(s).includes("formation-limit"));
  assert.equal(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "support-per-retinue"), true);
  [s] = army("f-dg-armoured-company");
  assert.deepEqual(allCodes(s), ["formation-limit"], "support formation without a core formation");
});

test("0-1 Spacecraft and 0-1 daemon pools", () => {
  let [s] = army("f-dg-retinue", "f-dg-retinue", "f-dg-spacecraft");
  assert.deepEqual(allCodes(s), [], "100 of 650 is below one third");
  [s] = army("f-dg-retinue", "f-dg-retinue", "f-dg-retinue", "f-dg-spacecraft", "f-dg-spacecraft");
  assert.ok(allCodes(s).includes("formation-limit"));
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "spacecraft-limit"));
  [s] = army("f-dg-lesser-daemon-pool", "f-dg-lesser-daemon-pool");
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "lesser-daemon-pool-limit"));
  [s] = army("f-dg-greater-daemon-pool", "f-dg-greater-daemon-pool");
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "greater-daemon-pool-limit"));
});

test("Aircraft, Spacecraft, War Engines and Titans: at most one third of the army (exactly one third is allowed)", () => {
  let [s] = army("f-dg-retinue", "f-dg-retinue", "f-dg-plaguehound-titan");
  assert.equal(summarize(data, s).total, 875);
  assert.deepEqual(allCodes(s), [], "275 of 875 is below one third");
  [s] = army("f-dg-retinue", "f-dg-plaguelord-titan");
  assert.deepEqual(allCodes(s), ["share-limit"], "800 of 1075");
  assert.equal(validate(data, s)[0].params.id, "titans-navy-share");
  let [s2] = army("f-dg-retinue", "f-dg-retinue", "f-dg-retinue", "f-dg-hellblade-flight");
  assert.deepEqual(allCodes(s2), [], "200 of 1025 is below one third");
  [s] = army("f-dg-retinue", "f-dg-plague-engines", "f-dg-plague-reaper-company");
  assert.deepEqual(allCodes(s), ["share-limit"], "war engines count towards the limit");
});

test("up to four upgrades per formation, each upgrade only once", () => {
  let [s, [u]] = army("f-dg-retinue");
  for (const [up, v] of [["u-dg-champion", "1"], ["u-dg-icon-bearer", "1"], ["u-dg-defilers", "1"], ["u-dg-daemonic-pact", "1"]])
    s = pick(s, u, up, v);
  assert.deepEqual(codes(s), [], "four upgrades");
  s = pick(s, u, "u-dg-vindicators", "1");
  assert.deepEqual(codes(s), ["upgrade-limit"], "a fifth upgrade");
});

// ---------------------------------------------------------------- profiles

test("unit names are the original English names from the quick reference", () => {
  const expected = {
    "dg-lord": "Chaos Space Marine Lord",
    "dg-warlord": "Chaos Space Marine Warlord",
    "dg-champion": "Chaos Space Marine Champion",
    "dg-icon-bearer": "Chaos Space Marine Icon Bearer",
    "dg-havoc": "Death Guard Havoc",
    "dg-daemon-prince": "Death Guard Daemon Prince",
    "dg-daemon-prince-winged": "Death Guard Daemon Prince with Wings",
    "dg-plague-marine": "Plague Marines",
    "dg-plague-zombie": "Plague Zombies",
    "dg-csm": "Chaos Space Marines",
    "dg-terminator": "Death Guard Terminator",
    "dg-defiler": "Death Guard Defiler",
    "dg-rhino": "Chaos Space Marine Rhino",
    "dg-predator": "Chaos Space Marine Predator",
    "dg-vindicator": "Chaos Space Marine Vindicator",
    "dg-land-raider": "Chaos Space Marine Land Raider",
    "dg-dreadnought": "Chaos Dreadnought",
    "dg-contagion-engine": "Chaos Contagion Engine",
    "dg-plague-reaper": "Chaos Plague Reaper",
    "dg-blight-drone": "Chaos Blight Drone",
    "dg-plague-tower": "Chaos Plague Tower",
    "dg-hellblade": "Chaos Hellblade Fighter",
    "dg-helltalon": "Chaos Helltalon Fighter Bomber",
    "dg-plagueship": "Chaos Plagueship",
    "dg-plaguehound-titan": "Chaos Plaguehound Titan",
    "dg-repugnant-titan": "Chaos Repugnant Titan",
    "dg-plaguelord-titan": "Chaos Plaguelord Titan",
    "dg-daemon-beasts": "Daemonic Beasts \u2013 Lesser Daemons",
    "dg-plague-bearers": "Plague Bearers \u2013 Lesser Daemons of Nurgle",
    "dg-nurglings": "Nurglings \u2013 Lesser Daemon",
    "dg-greater-daemon": "Great Unclean One \u2013 Greater Daemon of Nurgle",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, name] of Object.entries(expected)) {
    assert.equal(profiles.units[id].name, name, id);
    assert.equal(data.units[id].name, name, `${id} army name`);
  }
});

test("unit profiles match the quick reference (type, speed, armour, close combat, firefight)", () => {
  const expected = {
    "dg-lord": ["CH", "n/a", null, null, null],
    "dg-warlord": ["CH", "n/a", null, null, null],
    "dg-champion": ["CH", "n/a", null, null, null],
    "dg-icon-bearer": ["CH", "n/a", null, null, null],
    "dg-daemon-prince": ["INF", "15cm", "3+", "3+", "3+"],
    "dg-daemon-prince-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "dg-plague-marine": ["INF", "15cm", "3+", "3+", "4+"],
    "dg-plague-zombie": ["INF", "10cm", "5+", "6+", "6+"],
    "dg-csm": ["INF", "15cm", "4+", "4+", "4+"],
    "dg-terminator": ["INF", "15cm", "4+", "3+", "3+"],
    "dg-defiler": ["AV", "20cm", "3+", "3+", "4+"],
    "dg-rhino": ["AV", "25cm", "5+", "6+", "6+"],
    "dg-predator": ["AV", "30cm", "4+", "6+", "5+"],
    "dg-vindicator": ["AV", "25cm", "4+", "6+", "4+"],
    "dg-land-raider": ["AV", "25cm", "4+", "6+", "4+"],
    "dg-dreadnought": ["AV", "15cm", "4+", "4+", "4+"],
    "dg-contagion-engine": ["AV", "15cm", "5+", "5+", "5+"],
    "dg-havoc": ["INF", "15cm", "3+", "5+", "3+"],
    "dg-plague-reaper": ["WE", "15cm", "4+", "5+", "4+"],
    "dg-blight-drone": ["AV", "25cm", "4+", "6+", "4+"],
    "dg-plague-tower": ["WE", "15cm", "4+", "4+", "4+"],
    "dg-hellblade": ["AC", "Fighter", "6+", null, null],
    "dg-helltalon": ["AC", "Fighter Bomber", "5+", null, null],
    "dg-plagueship": ["SC", "n/a", null, null, null],
    "dg-plaguehound-titan": ["WE", "25cm", "5+", "4+", "5+"],
    "dg-repugnant-titan": ["WE", "20cm", "4+", "3+", "4+"],
    "dg-plaguelord-titan": ["WE", "15cm", "4+", "2+", "3+"],
    "dg-daemon-beasts": ["INF", "20cm", "4+", "3+", null],
    "dg-plague-bearers": ["INF", "15cm", "3+", "4+", null],
    "dg-nurglings": ["INF", "15cm", "6+", null, null],
    "dg-greater-daemon": ["WE", "15cm", "4+", "4+", "4+"],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected)) {
    const p = profiles.units[id];
    assert.deepEqual([p.type, p.speed, p.armour, p.cc, p.ff], want, id);
  }
});

test("weapons match the quick reference (name | range | firepower)", () => {
  const expected = {
    "dg-lord": ["Daemon Weapon|Base Contact|Assault Wpn, MW, EA (+1)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "dg-warlord": ["Daemon Weapon|Base Contact|Assault Wpn, MW, EA (+1)"],
    "dg-champion": ["Daemonic Artefact|Base Contact|Assault Wpns, EA (+1), First Str", "Daemonic Bolt|15cm|Small Arms, EA (+1), First Str"],
    "dg-icon-bearer": [],
    "dg-daemon-prince": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Cloud of Corruption|15cm|Small Arms, MW, EA (+1)"],
    "dg-daemon-prince-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Cloud of Corruption|15cm|Small Arms, MW, EA (+1)"],
    "dg-plague-marine": ["Bolters|15cm|Small Arms", "Plague Knives|Base Contact|Assault Wpns"],
    "dg-plague-zombie": ["Claws and Teeth|Base Contact|Assault Wpns"],
    "dg-csm": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "dg-terminator": ["Combi-Bolters|15cm|Small Arms", "Power Weapons|Base Contact|Assault Wpns, MW, EA (+1)", "2 \u00d7 Blighted Reaper Autocannons|30cm|AP3+/AT6+"],
    "dg-defiler": ["Plague Cannon|45cm|AP3+/AT5+, AA5+", "Reaper Autocannons|30cm|AP4+/AT6+", "Battle Claws|Base Contact|Assault Wpns, MW, EA (+1)", "Plague Flail|Base Contact|Assault Wpns"],
    "dg-rhino": ["Twin Bolters|15cm|Small Arms"],
    "dg-predator": ["2 \u00d7 Heavy Bolter|30cm|AP5+", "Twin Lascannons|45cm|AT4+"],
    "dg-vindicator": ["Demolisher Cannon|30cm|AP3+/AT4+, Ignore Cover"],
    "dg-land-raider": ["Twin Heavy Bolters|30cm|AP4+", "Twin Lascannons|45cm|AT4+"],
    "dg-dreadnought": ["Power Fist|Base Contact|Assault Wpns, MW, EA (+1)", "Twin Autocannons|45cm|AP4+/AT5+"],
    "dg-contagion-engine": ["Vomit Cannon|30cm|AP4+/AT6+", "Plague Catapult|45cm|1BP, Indirect, Disrupt"],
    "dg-plague-reaper": ["Pus Cannon|30cm|3BP, Disrupt, Ignore Cover, FF Arc", "Demolisher Cannon|30cm|AP3+/AT4+, Ignore Cover, FF Arc", "3 \u00d7 Heavy Bolters|30cm|AP5+", "3 \u00d7 Lascannon|45cm|AT5+"],
    "dg-blight-drone": ["Maw Cannon|30cm|AP3+/AT6+, Ignore Cover", "Reaper Autocannon|30cm|AP4+/AT6+"],
    "dg-plague-tower": ["2 \u00d7 Battlecannon|75cm|AP4+/AT4+, FF Arc", "Plague Mortar|60cm|D3+3BP, Disrupt, FF Arc", "Rot Cannon|90cm|AP3+/AT5+, Ignore Cover, FF Arc"],
    "dg-havoc": ["Bolters|15cm|Small Arms", "2 \u00d7 Autocannon|45cm|AP5+/AT6+"],
    "dg-hellblade": ["2 \u00d7 Reaper Autocannons|30cm|AP4+/AT6+/AA6+, FF Arc"],
    "dg-helltalon": ["Incendiary Bombs|15cm|2BP, Ignore Cover, FF Arc", "Twin Lascannons|30cm|AT4+/AA4+, FF Arc", "Havoc Launcher|45cm|AP5+/AT6+, FF Arc"],
    "dg-plagueship": ["Orbital Bombardment|n/a|7BP, MW"],
    "dg-plaguehound-titan": ["Pus Cannon|30cm|3BP, Disrupt, Ignore Cover, Front Arc", "Decay Cannon|30cm|4 \u00d7 AP3+/AT6+, Disrupt, Front Arc"],
    "dg-repugnant-titan": ["Plague Maw|15cm|Small Arms, EA (+2), Disrupt, Ignore Cover, FF Arc", "Plague Flail|Base Contact|Assault Wpn, TK (1), EA (+3), F Arc", "Pestilence Barrage|45cm|3BP, Disrupt, Ignore Cover, FF Arc", "Putrifier Cannon|60cm|Assault Wpn, TK (1), EA (+3), F Arc", "Heavy Plague Mortar|45cm|4 \u00d7 AP3+/AT5+, Disrupt, FF Arc"],
    "dg-plaguelord-titan": ["Plague Maw|15cm|Small Arms, EA (+2), Disrupt, Ignore Cover, FF Arc", "Plague Claw|Base Contact|Assault Wpn, TK (D3), EA (+2), F Arc", "Corruption Cannon|60cm|4 \u00d7 MW4+, F Arc", "Heavy Plague Mortar|45cm|6BP, Disrupt, FF Arc", "Putrifier Cannon|60cm|4 \u00d7 AP3+/AT5+, Disrupt, FF Arc"],
    "dg-daemon-beasts": ["Claws and Fangs|Base Contact|Assault Wpns"],
    "dg-plague-bearers": ["Plague Swords|Base Contact|Assault Wpns", "Cloud of Flies|15cm|Small Arms"],
    "dg-nurglings": ["Tiny Teeth|Base Contact|Assault Weapons"],
    "dg-greater-daemon": ["Nurgling Swarms|Base Contact|Assault Wpns, EA (+1)", "Stream of Corruption|15cm|3BP, Ignore Cover", "Stream of Corruption|15cm|Small Arms, Ignore Cover, EA (+1)"],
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
    "Summoned Units", "Favour of the Gods", "Augment Summoning", "Daemonic Focus", "Implacable Advance", "Chaos Lords", "Infestation",
  ]);
  const expected = {
    "dg-lord": ["Invulnerable Save", "Commander", "Leader", "Lord has Daemon Weapon, Sorcerer has Warp Bolt"],
    "dg-warlord": ["Invulnerable Save", "Supreme Commander"],
    "dg-champion": ["Augment Summoning (2D3)", "Invulnerable Save", "Khorne, Nurgle and Undivided have Daemonic Artefact; Tzeentch and Slaanesh have Daemonic Bolt", "Sacrifice to gain Augment Summoning (6)"],
    "dg-icon-bearer": ["Daemonic Focus", "Invulnerable Save", "Leader"],
    "dg-daemon-prince": ["Commander", "Fearless", "Leader", "Reinforced Armour", "Teleport", "May have wings for speed 30cm, Armour 4+"],
    "dg-plague-marine": ["Fearless"],
    "dg-plague-zombie": ["Fearless", "Infiltrators", "Infestation"],
    "dg-csm": [],
    "dg-terminator": ["Fearless", "Reinforced Armour", "Thick Rear Armour", "Invulnerable Save"],
    "dg-defiler": ["Fearless", "Infiltrator", "Invulnerable Save", "Walker"],
    "dg-rhino": ["Invulnerable Save", "Transport (up to two: Death Guard Havocs, Plague Marines)"],
    "dg-predator": [],
    "dg-vindicator": ["Walker"],
    "dg-land-raider": ["Reinforced Armour", "Thick Rear Armour", "Transport (one Death Guard Terminator or up to two: Death Guard Havocs, Plague Marines)"],
    "dg-dreadnought": ["Fearless", "Walker"],
    "dg-contagion-engine": ["Fearless", "Invulnerable Save"],
    "dg-plague-reaper": ["Fearless", "Reinforced Armour", "Dam Cap: 3", "Crit: Destroyed, models within 5cm hit on 6+"],
    "dg-blight-drone": ["Fearless", "Invulnerable Save", "Skimmer"],
    "dg-plague-tower": ["Fearless", "Reinforced Armour", "Transport (up to sixteen Chaos Space Marine, Death Guard Havoc, Death Guard Daemon Prince, Death Guard Terminator, and Plague Marine units. Death Guard Daemon Prince, Death Guard Terminators take two spaces each)", "Dam Cap: 6", "Crit: +1 dam, D3 random transported units destroyed"],
    "dg-hellblade": [],
    "dg-plagueship": ["Slow and Steady"],
    "dg-plaguehound-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 4", "Void Shields: 2", "Crit: +1 dam, staggers D6cm in random direction, models contacted hit on 6+"],
    "dg-repugnant-titan": ["Fearless", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 7", "Void Shields: 4", "Crit: Roll a D6 every turn: on 1 destroyed, units within 5cm hit on 5+, on 2-3 +1 dam, on 4-6 repaired no further trouble."],
    "dg-plaguelord-titan": ["Fearless", "Thick Rear Armour", "Reinforced Armour", "Walker", "May step over units and terrain lower than knees and 2cm across.", "Dam Cap: 9", "Void Shields: 6", "Crit: Roll a D6 every turn: on 1 destroyed, units within 5cm hit on 5+, on 2-3 +1 dam, on 4-6 repaired no further trouble."],
    "dg-daemon-beasts": ["Infiltrators", "Invulnerable Save", "Summoning Cost (1)"],
    "dg-plague-bearers": ["Invulnerable Save", "Summoning Cost (1)"],
    "dg-nurglings": ["Invulnerable Save", "Summoning Cost (1)", "Infestation"],
    "dg-greater-daemon": ["Daemonic Focus", "Fearless", "Inspiring", "Invulnerable Save", "Reinforced Armour", "Walker", "Summoning Cost (8)", "Dam Cap: 4", "Crit: Destroyed, daemons within 5cm destroyed on 6+"],
  };
  for (const [id, want] of Object.entries(expected)) assert.deepEqual(names(id), want, id);
});

// ---------------------------------------------------------------- exchange

test("export -> link -> import round-trips sizes, per-unit counts and upgrades", () => {
  let [s, [retinue, terminators, reapers]] = army("f-dg-retinue", "f-dg-terminators", "f-dg-plague-reaper-company");
  s = pick(s, retinue, "u-dg-warlord", "1");
  s = pick(s, retinue, "u-dg-rhinos", "1", 4);
  s = pick(s, retinue, "u-dg-defilers", "1");
  s = pick(s, retinue, "u-dg-daemon-prince", "prince");
  s = pick(s, terminators, "u-dg-terminator-extra", "1", 2);
  s = pick(s, reapers, "u-dg-contagion-engines", "1");
  s = setSize(s, reapers, "2");
  const { total, entries } = summarize(data, s);
  const exp = buildExport({ army: ARMY, armyVersion: raw.version, name: "Death Guard", state: s, entries, total });
  assert.equal(exp.ruleset, "euk");
  assert.equal(exp.formations[2].formation, "f-dg-plague-reaper-company");
  assert.equal(exp.formations[2].size, "2");
  assert.equal(exp.formations[0].upgrades.find((u) => u.upgrade === "u-dg-rhinos").count, 4);
  const back = sanitize(parseInput(toToken(exp)), data);
  assert.deepEqual(back.state, JSON.parse(JSON.stringify(s)));
  assert.equal(back.dropped, 0);
  assert.equal(summarize(data, back.state).total, total);
});
