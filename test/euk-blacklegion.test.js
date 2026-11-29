import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createState, addFormation, setUpgrade, setSize, summarize, validate, withProfiles, rosterProfiles, poolSummary,
} from "../engine/engine.js";
import { buildExport, toToken, parseInput, sanitize } from "../engine/exchange.js";

// Chaos Space Marines - Black Legion (Epic UK quick reference, 210826).
// Expected values come from the PDF, not from the data file. Unit names are the original English names used by the PDF.
const load = (p) => JSON.parse(readFileSync(new URL(`../data/euk/chaos/${p}.json`, import.meta.url), "utf8"));
const raw = load("blacklegion");
const profiles = load("blacklegion.profiles");
const data = withProfiles(raw, profiles);
const ARMY = "euk/chaos/blacklegion";

function army(...ids) {
  let s = createState();
  const uids = ids.map((id) => {
    s = addFormation(s, id);
    return s.nextUid - 1;
  });
  return [s, uids];
}
// Limits that depend on the rest of the army (elite/support per formation, navy share, 0-1 formations) are tested in
// the "limits" section with allCodes; every other test looks at one formation and ignores them.
const allCodes = (s) => validate(data, s).map((v) => v.code);
const codes = (s) => allCodes(s).filter((c) => c !== "formation-limit" && c !== "share-limit");
const entry = (s, i = 0) => summarize(data, s).entries[i];
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const pick = (s, uid, upgrade, variant, count = 1) => setUpgrade(s, uid, upgrade, variant, 0, count);

// ---------------------------------------------------------------- data integrity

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
    "f-bl-retinue": [275, { "bl-lord": 1, "bl-chaos-marine": 8 }],
    "f-bl-armoured-company": [175, { "bl-predator": 4 }],
    "f-bl-terminators": [225, { "bl-lord": 1, "bl-terminator": 4 }],
    "f-bl-chosen": [125, { "bl-chosen": 4 }],
    "f-bl-bike-company": [300, { "bl-lord": 1, "bl-bike": 8 }],
    "f-bl-havocs": [225, { "bl-lord": 1, "bl-havoc": 4, "bl-rhino": 2 }],
    "f-bl-defiler-assault-pack": [275, { "bl-defiler": 4 }],
    "f-bl-raptor-cult": [175, { "bl-lord": 1, "bl-raptor": 4 }],
    "f-bl-hellblade-flight": [200, { "bl-hellblade": 3 }],
    "f-bl-helltalon-flight": [225, { "bl-helltalon": 2 }],
    "f-bl-spacecraft": [150, { "bl-devastation-cruiser": 1 }],
    "f-bl-decimators": [225, { "bl-decimator": 1 }],
    "f-bl-death-wheels": [275, { "bl-death-wheel": 1 }],
    "f-bl-feral-titan": [275, { "bl-feral-titan": 1 }],
    "f-bl-ravager-titan": [650, { "bl-ravager-titan": 1 }],
    "f-bl-banelord-titan": [800, { "bl-banelord-titan": 1 }],
    "f-lesser-daemon-pool": [0, {}],
    "f-greater-daemon-pool": [0, {}],
  };
  assert.deepEqual(Object.keys(expected).sort(), data.formations.map((f) => f.id).sort(), "table covers every formation");
  for (const [id, [pts, roster]] of Object.entries(expected)) {
    const [s] = army(id);
    assert.equal(entry(s).pts, pts, `${id} points`);
    assert.deepEqual(entry(s).roster, roster, `${id} roster`);
  }
});

test("one to three Decimators and Death Wheels, cruiser or battleship", () => {
  const rows = [
    ["f-bl-decimators", "1", 225, { "bl-decimator": 1 }],
    ["f-bl-decimators", "2", 450, { "bl-decimator": 2 }],
    ["f-bl-decimators", "3", 675, { "bl-decimator": 3 }],
    ["f-bl-death-wheels", "1", 275, { "bl-death-wheel": 1 }],
    ["f-bl-death-wheels", "2", 550, { "bl-death-wheel": 2 }],
    ["f-bl-death-wheels", "3", 825, { "bl-death-wheel": 3 }],
    ["f-bl-spacecraft", "devastation", 150, { "bl-devastation-cruiser": 1 }],
    ["f-bl-spacecraft", "despoiler", 250, { "bl-despoiler-battleship": 1 }],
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

test("Warlord: 0-1 per army, replaces the Lord; a replaced Warlord becomes a Supreme Commander Daemon Prince", () => {
  let [s, [retinue]] = army("f-bl-retinue");
  s = pick(s, retinue, "u-bl-warlord", "1");
  assert.equal(entry(s).pts, 325);
  assert.deepEqual(entry(s).roster, { "bl-warlord": 1, "bl-chaos-marine": 8 });
  assert.deepEqual(codes(s), []);

  s = pick(s, retinue, "u-bl-daemon-prince", "prince-supreme");
  assert.equal(entry(s).pts, 375);
  assert.deepEqual(entry(s).roster, { "bl-daemon-prince-supreme": 1, "bl-chaos-marine": 8 });
  assert.deepEqual(codes(s), []);

  let [t, [first, second]] = army("f-bl-retinue", "f-bl-retinue");
  t = pick(t, first, "u-bl-warlord", "1");
  t = pick(t, second, "u-bl-warlord", "1");
  assert.deepEqual(allCodes(t), ["upgrade-limit"]);
  assert.equal(validate(data, t)[0].params.id, "warlord-per-army");
});

test("Daemon Prince variants: Lord or Warlord, with or without wings", () => {
  const rows = [
    ["prince", 325, { "bl-daemon-prince": 1, "bl-chaos-marine": 8 }],
    ["prince-winged", 325, { "bl-daemon-prince-winged": 1, "bl-chaos-marine": 8 }],
  ];
  for (const [variant, pts, roster] of rows) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, "u-bl-daemon-prince", variant);
    assert.equal(entry(s).pts, pts, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  for (const [variant, roster] of [
    ["prince-supreme", { "bl-daemon-prince-supreme": 1, "bl-chaos-marine": 8 }],
    ["prince-supreme-winged", { "bl-daemon-prince-supreme-winged": 1, "bl-chaos-marine": 8 }],
  ]) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, "u-bl-warlord", "1");
    s = pick(s, u, "u-bl-daemon-prince", variant);
    assert.equal(entry(s).pts, 375, variant);
    assert.deepEqual(entry(s).roster, roster, variant);
    assert.deepEqual(codes(s), [], variant);
  }
  // Without a Warlord there is nothing for the Supreme Commander variant to replace.
  let [s, [u]] = army("f-bl-retinue");
  s = pick(s, u, "u-bl-daemon-prince", "prince-supreme");
  assert.deepEqual(codes(s), ["replace-insufficient"]);
});

test("Rhinos: exactly enough to carry the formation (no spare seats)", () => {
  const rows = [
    [4, 315, { "bl-lord": 1, "bl-chaos-marine": 8, "bl-rhino": 4 }, []],
    [3, 305, { "bl-lord": 1, "bl-chaos-marine": 8, "bl-rhino": 3 }, ["transport-incomplete"]],
    [5, 325, { "bl-lord": 1, "bl-chaos-marine": 8, "bl-rhino": 5 }, ["vehicle-surplus"]],
  ];
  for (const [n, pts, roster, want] of rows) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, "u-bl-rhinos", "1", n);
    assert.equal(entry(s).pts, pts, `${n} Rhinos points`);
    assert.deepEqual(entry(s).roster, roster, `${n} Rhinos roster`);
    assert.deepEqual(codes(s), want, `${n} Rhinos`);
  }
  let [s, [u]] = army("f-bl-retinue");
  s = pick(s, u, "u-bl-rhinos", "1", 9);
  assert.ok(codes(s).includes("variant-max"), "no more than eight Rhinos");
});

test("Armoured Company: up to four extra Predators, any number may become Land Raiders (+25 each)", () => {
  let [s, [u]] = army("f-bl-armoured-company");
  s = pick(s, u, "u-bl-armoured-predators", "1", 4);
  assert.equal(entry(s).pts, 175 + 4 * 50);
  assert.deepEqual(entry(s).roster, { "bl-predator": 8 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-bl-armoured-company");
  s = pick(s, u, "u-bl-armoured-land-raiders", "1", 4);
  assert.equal(entry(s).pts, 175 + 4 * 25);
  assert.deepEqual(entry(s).roster, { "bl-land-raider": 4 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-bl-armoured-company");
  s = pick(s, u, "u-bl-armoured-predators", "1", 4);
  s = pick(s, u, "u-bl-armoured-land-raiders", "1", 8);
  assert.equal(entry(s).pts, 175 + 4 * 50 + 8 * 25);
  assert.deepEqual(entry(s).roster, { "bl-land-raider": 8 });
  assert.deepEqual(codes(s), []);

  [s, [u]] = army("f-bl-armoured-company");
  s = pick(s, u, "u-bl-armoured-land-raiders", "1", 5);
  assert.ok(codes(s).includes("replace-insufficient"), "cannot replace more Predators than are present");
});

test("Terminators: one or two extra units for 60 each, all may Teleport for 50", () => {
  let [s, [u]] = army("f-bl-terminators");
  s = pick(s, u, "u-bl-terminator-extra", "1", 2);
  assert.equal(entry(s).pts, 225 + 2 * 60);
  assert.deepEqual(entry(s).roster, { "bl-lord": 1, "bl-terminator": 6 });
  assert.deepEqual(codes(s), []);

  s = pick(s, u, "u-bl-terminator-extra", "1", 3);
  assert.deepEqual(codes(s), ["variant-max"], "no more than two extra Terminators");

  [s, [u]] = army("f-bl-terminators");
  s = pick(s, u, "u-bl-teleport", "1");
  assert.equal(entry(s).pts, 275);
  assert.deepEqual(entry(s).roster, { "bl-lord": 1, "bl-terminator": 4 });
  assert.deepEqual(codes(s), []);
});

test("Land Raiders: 75 each or two for 125, up to eight", () => {
  const rows = [
    ["1", 1, 300, 1],
    ["1", 8, 825, 8],
    ["2", 1, 350, 2],
    ["2", 4, 725, 8],
  ];
  for (const [variant, n, pts, landRaiders] of rows) {
    let [s, [u]] = army("f-bl-terminators");
    s = pick(s, u, "u-bl-land-raiders", variant, n);
    assert.equal(entry(s).pts, pts, `${variant}/${n} points`);
    assert.equal(entry(s).roster["bl-land-raider"], landRaiders, `${variant}/${n} Land Raiders`);
    assert.deepEqual(codes(s), [], `${variant}/${n}`);
  }
});

test("Havocs: two Rhinos may be replaced by two Land Raiders for 125", () => {
  let [s, [u]] = army("f-bl-havocs");
  s = pick(s, u, "u-bl-havoc-land-raiders", "1");
  assert.equal(entry(s).pts, 350);
  assert.deepEqual(entry(s).roster, { "bl-lord": 1, "bl-havoc": 4, "bl-land-raider": 2 });
  assert.deepEqual(codes(s), []);
});

test("Cult Marines: four units of the cult matching the Retinue's faction for 150", () => {
  const rows = [
    ["khorne", "bl-berzerker"],
    ["slaanesh", "bl-noise-marine"],
    ["nurgle", "bl-plague-marine"],
    ["tzeentch", "bl-thousand-son"],
  ];
  for (const [variant, unit] of rows) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, "u-bl-cult-marines", variant);
    assert.equal(entry(s).pts, 425, variant);
    assert.deepEqual(entry(s).roster, { "bl-lord": 1, "bl-chaos-marine": 8, [unit]: 4 }, variant);
    assert.deepEqual(codes(s), [], variant);
  }
});

test("single-model upgrades: points and limits", () => {
  const rows = [
    ["u-bl-champion", 1, 50],
    ["u-bl-icon-bearer", 1, 25],
    ["u-bl-vindicators", 3, 105],
    ["u-bl-defilers", 3, 195],
    ["u-bl-dreadnoughts", 3, 150],
    ["u-bl-obliterators", 3, 225],
    ["u-bl-havocs", 1, 150],
    ["u-bl-dreadclaws", 4, 20],
  ];
  for (const [upgrade, n, pts] of rows) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, upgrade, "1", n);
    assert.equal(entry(s).pts, 275 + pts, `${upgrade} points`);
    assert.deepEqual(codes(s), [], upgrade);
  }
  for (const [upgrade, n] of [["u-bl-vindicators", 4], ["u-bl-defilers", 4], ["u-bl-dreadnoughts", 4], ["u-bl-obliterators", 4]]) {
    let [s, [u]] = army("f-bl-retinue");
    s = pick(s, u, upgrade, "1", n);
    assert.deepEqual(codes(s), ["variant-max"], `${upgrade} maximum`);
  }
});

test("Raptor Cult: one to four extra Raptors for 35 each", () => {
  let [s, [u]] = army("f-bl-raptor-cult");
  s = pick(s, u, "u-bl-raptor-extra", "1", 4);
  assert.equal(entry(s).pts, 175 + 4 * 35);
  assert.deepEqual(entry(s).roster, { "bl-lord": 1, "bl-raptor": 8 });
  assert.deepEqual(codes(s), []);
  s = pick(s, u, "u-bl-raptor-extra", "1", 5);
  assert.deepEqual(codes(s), ["variant-max"]);
});

test("upgrades are only offered where the list allows them", () => {
  let [s, [u]] = army("f-bl-terminators");
  assert.ok(codes(pick(s, u, "u-bl-rhinos", "1")).includes("upgrade-not-allowed"));
  [s, [u]] = army("f-bl-defiler-assault-pack");
  assert.ok(codes(pick(s, u, "u-bl-vindicators", "1")).includes("upgrade-not-allowed"));
  [s, [u]] = army("f-bl-bike-company");
  assert.ok(codes(pick(s, u, "u-bl-vindicators", "1")).includes("upgrade-not-allowed"));
  [s, [u]] = army("f-bl-chosen");
  assert.ok(codes(pick(s, u, "u-bl-vindicators", "1")).includes("upgrade-not-allowed"));
});

// ---------------------------------------------------------------- daemons

test("Daemonic Pact adds 1 lesser daemon to the pool for free", () => {
  let [s, [u]] = army("f-bl-retinue");
  s = pick(s, u, "u-bl-daemonic-pact", "1");
  assert.equal(entry(s).pts, 300);
  const pools = poolSummary(data, s);
  const lesser = pools.find((p) => p.id === "lesser");
  assert.equal(lesser.paid, 0);
  assert.equal(lesser.free, 1);
  assert.equal(lesser.total, 1);
  assert.deepEqual(lesser.sources.map((x) => [x.label, x.points]), [["Daemonic Pact", 1]]);
});

test("lesser daemon pool: 15 points per daemon, any mix", () => {
  let [s, [u]] = army("f-lesser-daemon-pool");
  s = pick(s, u, "u-bl-lesser-bloodletters", "1", 3);
  s = pick(s, u, "u-bl-lesser-flamers", "1", 2);
  assert.equal(entry(s).pts, 5 * 15);
  assert.deepEqual(entry(s).roster, { "bl-bloodletters": 3, "bl-flamers": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "lesser").total, 5);
});

test("greater daemon pool: 50 points per daemon, any mix", () => {
  let [s, [u]] = army("f-greater-daemon-pool");
  s = pick(s, u, "u-bl-greater-bloodthirster", "1");
  s = pick(s, u, "u-bl-greater-lord-of-change", "1", 2);
  assert.equal(entry(s).pts, 3 * 50);
  assert.deepEqual(entry(s).roster, { "bl-bloodthirster": 1, "bl-lord-of-change": 2 });
  assert.deepEqual(codes(s), []);
  assert.equal(poolSummary(data, s).find((p) => p.id === "greater").total, 3);
});

test("daemon upgrades do not count towards the four-upgrade limit of the pool", () => {
  let [s, [u]] = army("f-lesser-daemon-pool");
  for (const up of ["u-bl-lesser-daemonic-beasts", "u-bl-lesser-bloodletters", "u-bl-lesser-daemonettes", "u-bl-lesser-flamers", "u-bl-lesser-plague-bearers"])
    s = pick(s, u, up, "1");
  assert.deepEqual(codes(s), []);
  assert.equal(entry(s).pts, 5 * 15);
});

// ---------------------------------------------------------------- limits

test("elite formations: one per Black Legion Retinue, not per Armoured Company", () => {
  let [s] = army("f-bl-retinue", "f-bl-terminators");
  assert.deepEqual(allCodes(s), []);
  [s] = army("f-bl-retinue", "f-bl-terminators", "f-bl-chosen");
  assert.deepEqual(allCodes(s), ["formation-limit"]);
  assert.equal(validate(data, s)[0].params.id, "elite-per-retinue");
  [s] = army("f-bl-retinue", "f-bl-retinue", "f-bl-terminators", "f-bl-chosen");
  assert.deepEqual(allCodes(s), [], "two Retinues allow two Elite formations");
  [s] = army("f-bl-armoured-company", "f-bl-terminators");
  assert.deepEqual(allCodes(s), ["formation-limit"], "an Armoured Company does not unlock Elite formations");
});

test("support formations: two per core formation, none without a core formation", () => {
  let [s] = army("f-bl-retinue", "f-bl-bike-company", "f-bl-havocs");
  assert.deepEqual(allCodes(s), []);
  [s] = army("f-bl-retinue", "f-bl-bike-company", "f-bl-havocs", "f-bl-raptor-cult");
  assert.deepEqual(allCodes(s), ["formation-limit"]);
  assert.equal(validate(data, s)[0].params.id, "support-per-core");
  [s] = army("f-bl-retinue", "f-bl-armoured-company", "f-bl-bike-company", "f-bl-havocs", "f-bl-raptor-cult", "f-bl-defiler-assault-pack");
  assert.deepEqual(allCodes(s), [], "two core formations allow four Support formations");
  [s] = army("f-bl-bike-company");
  assert.deepEqual(allCodes(s), ["formation-limit"], "support formation without a core formation");
});

test("0-1 Spacecraft and 0-1 daemon pools", () => {
  let [s] = army("f-bl-retinue", "f-bl-retinue", "f-bl-spacecraft");
  assert.deepEqual(allCodes(s), [], "150 of 700 is below one third");
  [s] = army("f-bl-retinue", "f-bl-retinue", "f-bl-retinue", "f-bl-spacecraft", "f-bl-spacecraft");
  assert.ok(allCodes(s).includes("formation-limit"));
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "spacecraft-limit"));
  [s] = army("f-lesser-daemon-pool", "f-lesser-daemon-pool");
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "lesser-daemon-pool-limit"));
  [s] = army("f-greater-daemon-pool", "f-greater-daemon-pool");
  assert.ok(validate(data, s).some((v) => v.code === "formation-limit" && v.params.id === "greater-daemon-pool-limit"));
});

test("Aircraft, Spacecraft, War Engines and Titans: at most one third of the army (exactly one third is allowed)", () => {
  let [s] = army("f-bl-retinue", "f-bl-retinue", "f-bl-feral-titan");
  assert.equal(summarize(data, s).total, 825);
  assert.deepEqual(allCodes(s), [], "275 of 825 is exactly one third");
  [s] = army("f-bl-retinue", "f-bl-banelord-titan");
  assert.deepEqual(allCodes(s), ["share-limit"], "800 of 1075");
  assert.equal(validate(data, s)[0].params.id, "titans-navy-share");
  [s] = army("f-bl-retinue", "f-bl-retinue", "f-bl-retinue", "f-bl-hellblade-flight");
  assert.deepEqual(allCodes(s), [], "200 of 1025 is below one third");
  [s] = army("f-bl-retinue", "f-bl-decimators", "f-bl-death-wheels");
  assert.deepEqual(allCodes(s), ["share-limit"], "war engines count towards the limit");
});

test("up to four upgrades per formation, each upgrade only once", () => {
  let [s, [u]] = army("f-bl-retinue");
  for (const [up, v] of [["u-bl-champion", "1"], ["u-bl-icon-bearer", "1"], ["u-bl-cult-marines", "khorne"], ["u-bl-daemonic-pact", "1"]])
    s = pick(s, u, up, v);
  assert.deepEqual(codes(s), [], "four upgrades");
  assert.equal(entry(s).pts, 275 + 50 + 25 + 150 + 25);
  s = pick(s, u, "u-bl-vindicators", "1");
  assert.deepEqual(codes(s), ["upgrade-limit"], "a fifth upgrade");
});

// ---------------------------------------------------------------- profiles

test("unit names are the original English names from the quick reference", () => {
  const expected = {
    "bl-warlord": "Chaos Space Marine Warlord",
    "bl-lord": "Chaos Space Marine Lord",
    "bl-champion": "Chaos Space Marine Champion",
    "bl-icon-bearer": "Chaos Space Marine Icon Bearer",
    "bl-daemon-prince": "Daemon Prince",
    "bl-daemon-prince-winged": "Daemon Prince with Wings",
    "bl-daemon-prince-supreme": "Daemon Prince (Supreme Commander)",
    "bl-daemon-prince-supreme-winged": "Daemon Prince with Wings (Supreme Commander)",
    "bl-chaos-marine": "Chaos Space Marine",
    "bl-bike": "Chaos Space Marine Bikes",
    "bl-terminator": "Chaos Space Marine Terminators",
    "bl-chosen": "Chaos Space Marine Chosen",
    "bl-havoc": "Chaos Space Marine Havocs",
    "bl-berzerker": "Berzerkers",
    "bl-noise-marine": "Noise Marines",
    "bl-plague-marine": "Plague Marines",
    "bl-thousand-son": "Thousand Sons",
    "bl-raptor": "Chaos Raptors",
    "bl-obliterator": "Chaos Obliterators",
    "bl-dreadnought": "Chaos Dreadnought",
    "bl-rhino": "Chaos Space Marine Rhino",
    "bl-predator": "Chaos Space Marine Predator",
    "bl-land-raider": "Chaos Space Marine Land Raider",
    "bl-vindicator": "Chaos Space Marine Vindicator",
    "bl-defiler": "Chaos Defiler",
    "bl-decimator": "Chaos Decimator",
    "bl-death-wheel": "Chaos Death Wheel",
    "bl-feral-titan": "Chaos Feral Titan",
    "bl-ravager-titan": "Chaos Ravager Titan",
    "bl-banelord-titan": "Chaos Banelord Titan",
    "bl-hellblade": "Chaos Hellblade Fighter",
    "bl-helltalon": "Chaos Helltalon Fighter Bomber",
    "bl-devastation-cruiser": "Chaos Devastation Class Cruiser",
    "bl-despoiler-battleship": "Chaos Despoiler Class Battleship",
    "bl-bloodthirster": "Bloodthirster – Greater Daemon of Khorne",
    "bl-great-unclean-one": "Great Unclean One – Greater Daemon of Nurgle",
    "bl-keeper-of-secrets": "Keeper of Secrets – Greater Daemon of Slaanesh",
    "bl-lord-of-change": "Lord of Change – Greater Daemon of Tzeentch",
    "bl-daemonic-beasts": "Daemonic Beasts – Lesser Daemons",
    "bl-bloodletters": "Bloodletters – Lesser Daemons of Khorne",
    "bl-daemonettes": "Daemonettes – Lesser Daemons of Slaanesh",
    "bl-flamers": "Flamers – Lesser Daemons of Tzeentch",
    "bl-plague-bearers": "Plague Bearers – Lesser Daemons of Nurgle",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, name] of Object.entries(expected)) {
    assert.equal(profiles.units[id].name, name, id);
    assert.equal(data.units[id].name, name, `${id} army name`);
  }
});

test("unit profiles match the quick reference (type, speed, armour, close combat, firefight)", () => {
  const expected = {
    "bl-warlord": ["CH", "n/a", null, null, null],
    "bl-lord": ["CH", "n/a", null, null, null],
    "bl-champion": ["CH", "n/a", null, null, null],
    "bl-icon-bearer": ["CH", "n/a", null, null, null],
    "bl-daemon-prince": ["INF", "15cm", "3+", "3+", "3+"],
    "bl-daemon-prince-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "bl-daemon-prince-supreme": ["INF", "15cm", "3+", "3+", "3+"],
    "bl-daemon-prince-supreme-winged": ["INF", "30cm", "4+", "3+", "3+"],
    "bl-chaos-marine": ["INF", "15cm", "4+", "4+", "4+"],
    "bl-bike": ["INF", "35cm", "4+", "3+", "4+"],
    "bl-terminator": ["INF", "15cm", "4+", "3+", "3+"],
    "bl-chosen": ["INF", "15cm", "4+", "4+", "4+"],
    "bl-havoc": ["INF", "15cm", "4+", "5+", "3+"],
    "bl-berzerker": ["INF", "15cm", "4+", "2+", "5+"],
    "bl-noise-marine": ["INF", "15cm", "4+", "4+", "3+"],
    "bl-plague-marine": ["INF", "15cm", "3+", "3+", "4+"],
    "bl-thousand-son": ["INF", "15cm", "4+", "5+", "4+"],
    "bl-raptor": ["INF", "30cm", "4+", "3+", "4+"],
    "bl-obliterator": ["INF", "15cm", "4+", "3+", "3+"],
    "bl-dreadnought": ["AV", "15cm", "4+", "4+", "4+"],
    "bl-rhino": ["AV", "30cm", "5+", "6+", "6+"],
    "bl-predator": ["AV", "30cm", "4+", "6+", "5+"],
    "bl-land-raider": ["AV", "25cm", "4+", "6+", "4+"],
    "bl-vindicator": ["AV", "25cm", "4+", "6+", "4+"],
    "bl-defiler": ["AV", "20cm", "4+", "4+", "3+"],
    "bl-decimator": ["WE", "15cm", "4+", "4+", "4+"],
    "bl-death-wheel": ["WE", "30cm", "4+", "5+", "3+"],
    "bl-feral-titan": ["WE", "30cm", "5+", "4+", "5+"],
    "bl-ravager-titan": ["WE", "20cm", "4+", "3+", "4+"],
    "bl-banelord-titan": ["WE", "15cm", "4+", "2+", "4+"],
    "bl-hellblade": ["AC", "Fighter", "6+", null, null],
    "bl-helltalon": ["AC", "Fighter Bomber", "5+", null, null],
    "bl-devastation-cruiser": ["SC", "n/a", null, null, null],
    "bl-despoiler-battleship": ["SC", "n/a", null, null, null],
    "bl-bloodthirster": ["WE", "30cm", "4+", "3+", null],
    "bl-great-unclean-one": ["WE", "15cm", "4+", "4+", "4+"],
    "bl-keeper-of-secrets": ["WE", "15cm", "4+", "3+", "4+"],
    "bl-lord-of-change": ["WE", "30cm", "4+", "5+", "3+"],
    "bl-daemonic-beasts": ["INF", "20cm", "4+", "3+", null],
    "bl-bloodletters": ["INF", "15cm", "4+", "4+", null],
    "bl-daemonettes": ["INF", "15cm", "4+", "3+", null],
    "bl-flamers": ["INF", "15cm", "5+", "5+", "3+"],
    "bl-plague-bearers": ["INF", "15cm", "3+", "4+", "6+"],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected)) {
    const p = profiles.units[id];
    assert.deepEqual([p.type, p.speed, p.armour, p.cc, p.ff], want, id);
  }
});

test("weapons match the quick reference (name | range | firepower; brackets around small-arms ranges omitted)", () => {
  const expected = {
    "bl-warlord": ["Daemon Weapon|Base Contact|Assault Wpn, MW, EA (+1)"],
    "bl-lord": ["Daemon Weapon|Base Contact|Assault Wpns, MW, EA (+1)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "bl-champion": ["Daemonic Artefact|Base Contact|Assault Wpns, EA (+1), First Str", "Daemonic Bolt|15cm|Small Arms, EA (+1), First Str"],
    "bl-icon-bearer": [],
    "bl-daemon-prince": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "bl-daemon-prince-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "bl-daemon-prince-supreme": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "bl-daemon-prince-supreme-winged": ["Possessed Weapon|Base Contact|Assault Wpns, MW, EA (+2)", "Warp Bolt|15cm|Small Arms, MW, EA (+1)"],
    "bl-chaos-marine": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "bl-bike": ["Bolters|15cm|Small Arms", "Chainswords|Base Contact|Assault Wpns"],
    "bl-terminator": ["Combi-Bolters|15cm|Small Arms", "Power Weapons|Base Contact|Assault Wpns, MW, EA (+1)", "2 × Reaper Autocannons|30cm|AP4+/AT6+"],
    "bl-chosen": ["Bolters|15cm|Small Arms", "Autocannon|45cm|AP5+/AT6+"],
    "bl-havoc": ["Bolters|15cm|Small Arms", "2 × Autocannon|45cm|AP5+/AT6+"],
    "bl-berzerker": ["Bolt Pistols|15cm|Small Arms", "Chainaxes|Base Contact|Assault Wpns"],
    "bl-noise-marine": ["Sonic Blasters|15cm|Small Arms", "Blast Master|30cm|AP5+/AT6+, Disrupt"],
    "bl-plague-marine": ["Bolters|15cm|Small Arms", "Plague Knives|Base Contact|Assault Wpns"],
    "bl-thousand-son": ["Bolters|15cm|Small Arms"],
    "bl-raptor": ["Melta Weapons|15cm|Small Arms", "Chainswords|Base Contact|Assault Wpns"],
    "bl-obliterator": ["3 × Body Weapons|45cm|AP5+/AT5+/AA6+"],
    "bl-dreadnought": ["Power Fist|Base Contact|Assault Wpns, MW, EA (+1)", "Twin Autocannons|45cm|AP4+/AT5+"],
    "bl-rhino": ["Twin Bolters|15cm|Small Arms"],
    "bl-predator": ["2 × Heavy Bolter|30cm|AP5+", "Twin Lascannons|45cm|AT4+"],
    "bl-land-raider": ["Twin Heavy Bolters|30cm|AP4+", "2 × Twin Lascannons|45cm|AT4+"],
    "bl-vindicator": ["Demolisher Cannon|30cm|AP3+/AT4+, Ignore Cover"],
    "bl-defiler": [
      "Battlecannon|75cm|AP4+/AT4+",
      "Reaper Autocannons|30cm|AP4+/AT6+",
      "Twin Heavy Flamers|15cm|AP3+, Ignore Cover",
      "Twin Heavy Flamers|15cm|Small Arms, Ignore Cover",
      "Battle Claws|Base Contact|Assault Wpns, MW, EA (+1)",
    ],
    "bl-decimator": [
      "Decimator Cannon|45cm|3BP, MW, Ignore Cover, FF Arc",
      "2 × Twin Reaper Autocannons|30cm|AP3+/AT5+, R Arc",
      "2 × Twin Reaper Autocannons|30cm|AP3+/AT5+, L Arc",
    ],
    "bl-death-wheel": [
      "Battlecannon|75cm|AP4+/AT4+, R Arc",
      "2 × Reaper Autocannons|30cm|AP4+/AT6+, R Arc",
      "Battlecannon|75cm|AP4+/AT4+, L Arc",
      "2 × Reaper Autocannons|30cm|AP4+/AT6+, L Arc",
    ],
    "bl-feral-titan": [
      "Battle Head|15cm|Small Arms, EA (+2), FF Arc",
      "Hellmouth|30cm|3BP, Ignore Cover, FF Arc",
      "Death Storm|45cm|4 × AP4+/AT4+, F Arc",
    ],
    "bl-ravager-titan": [
      "Battle Head|15cm|Small Arms, EA (+2), FF Arc",
      "Doom Burner|45cm|MW2+, TK (D3), Ignore Cover, FF Arc",
      "2 × Death Storm|45cm|4 × AP4+/AT4+, F Arc",
      "Tail|75cm|AP4+/AT4+",
      "Tail|15cm|Small Arms, EA (+1)",
    ],
    "bl-banelord-titan": [
      "Battle Head|15cm|Small Arms, EA (+2), FF Arc",
      "Doom Fist|45cm|4 × AP4+/AT4+, F Arc",
      "Doom Fist|Base Contact|Assault Wpn, TK (D3), EA (+2), F Arc",
      "6 × Havoc Missile|60cm|2BP, Indirect Fire, Single Shot, F Arc",
      "Hellstrike Cannon|60cm|3BP, MW, Ignore Cover, F Arc",
      "Tail|75cm|AP4+/AT4+",
      "Tail|15cm|Small Arms, EA (+1)",
    ],
    "bl-hellblade": ["2 × Reaper Autocannons|30cm|AP4+/AT6+/AA6+, FF Arc"],
    "bl-helltalon": [
      "Incendiary Bombs|15cm|2BP, Ignore Cover, FF Arc",
      "Twin Lascannons|30cm|AT4+/AA4+, FF Arc",
      "Havoc Launcher|45cm|AP5+/AT6+, FF Arc",
    ],
    "bl-devastation-cruiser": ["Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
    "bl-despoiler-battleship": ["3 × Pin-point Attack|n/a|MW2+, TK (D3)", "Orbital Bombardment|n/a|3BP, MW"],
    "bl-bloodthirster": ["Axe of Khorne|Base Contact|Assault Wpn, TK (1), EA (+2)", "Whip|Base Contact|Assault Wpn, TK (1), EA (+1)"],
    "bl-great-unclean-one": [
      "Nurgling Swarms|Base Contact|Assault Wpn, EA (+1)",
      "Stream of Corruption|15cm|3BP, Ignore Cover",
      "Stream of Corruption|15cm|Small Arms, Ignore Cover, EA (+1)",
    ],
    "bl-keeper-of-secrets": [
      "Lash of Torment|Base Contact|Assault Wpn, MW, EA (+1), First Strike",
      "Gaze of Slaanesh|30cm|3 × MW4+",
      "Gaze of Slaanesh|15cm|Small Arms, MW, EA (+1), First Strike",
    ],
    "bl-lord-of-change": [
      "Bedlam Staff|Base Contact|Assault Wpn, MW, EA (+1)",
      "Withering Gaze|45cm|2 × MW3+",
      "Withering Gaze|15cm|Small Arms, MW, EA (+1)",
    ],
    "bl-daemonic-beasts": ["Claws and Fangs|Base Contact|Assault Wpns"],
    "bl-bloodletters": ["Hellblades|Base Contact|Assault Wpns, EA (+1)"],
    "bl-daemonettes": ["Daemonic Claws|Base Contact|Assault Wpns"],
    "bl-flamers": ["Flames of Tzeentch|15cm|Small Arms"],
    "bl-plague-bearers": ["Plague Swords|Base Contact|Assault Wpns", "Cloud of Flies|15cm|Small Arms"],
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(profiles.units).sort(), "covers every unit");
  for (const [id, want] of Object.entries(expected))
    assert.deepEqual(profiles.units[id].weapons.map((w) => `${w.name}|${w.range}|${w.firepower}`), want, id);
});

test("special rules match the quick reference", () => {
  const names = (id) => (profiles.units[id].specialRules || []).map((r) => r.name || r);
  assert.deepEqual(profiles.specialRules.map((r) => r.name), [
    "Summoned Units", "Favour of the Gods", "Augment Summoning", "Daemonic Focus", "Dreadclaws", "Chaos Lords",
  ]);
  const expected = {
    "bl-warlord": ["Invulnerable Save", "Supreme Commander"],
    "bl-lord": ["Invulnerable Save", "Commander", "Leader", "Lord has Daemon Weapon, Sorcerer has Warp Bolt"],
    "bl-champion": ["Augment Summoning (2D3)", "Invulnerable Save", "Khorne, Nurgle and Undivided have Daemonic Artefact; Tzeentch and Slaanesh have Daemonic Bolt", "Sacrifice to gain Augment Summoning (6)"],
    "bl-icon-bearer": ["Daemonic Focus", "Invulnerable Save", "Leader"],
    "bl-bike": ["Mounted"],
    "bl-terminator": ["Reinforced Armour", "Thick Rear Armour"],
    "bl-chosen": ["Scouts"],
    "bl-berzerker": ["Fearless"],
    "bl-noise-marine": ["Fearless"],
    "bl-plague-marine": ["Fearless"],
    "bl-thousand-son": ["Fearless", "Reinforced Armour"],
    "bl-raptor": ["Jump Packs"],
    "bl-obliterator": ["Fearless", "Reinforced Armour", "Teleport", "Thick Rear Armour"],
    "bl-dreadnought": ["Fearless", "Walker"],
    "bl-vindicator": ["Walker"],
    "bl-defiler": ["Fearless", "Infiltrator", "Invulnerable Save", "Walker"],
    "bl-bloodthirster": ["Daemonic Focus", "Fearless", "Inspiring", "Invulnerable Save", "Jump Pack", "Reinforced Armour", "Walker", "Summoning Cost (8)", "Dam Cap: 3", "Crit: Destroyed, daemons within 5cm destroyed on 6+"],
    "bl-great-unclean-one": ["Daemonic Focus", "Fearless", "Inspiring", "Invulnerable Save", "Reinforced Armour", "Walker", "Summoning Cost (8)", "Dam Cap: 4", "Crit: Destroyed, daemons within 5cm destroyed on 6+"],
    "bl-daemonic-beasts": ["Infiltrators", "Invulnerable Save", "Summoning Cost (1)"],
    "bl-bloodletters": ["Invulnerable Save", "Summoning Cost (1)"],
    "bl-daemonettes": ["First Strike", "Invulnerable Save", "Summoning Cost (1)"],
    "bl-flamers": ["Invulnerable Save", "Summoning Cost (1)"],
    "bl-plague-bearers": ["Invulnerable Save", "Summoning Cost (1)"],
  };
  for (const [id, want] of Object.entries(expected)) assert.deepEqual(names(id), want, id);
  for (const id of ["bl-chaos-marine", "bl-havoc", "bl-predator", "bl-hellblade", "bl-helltalon"])
    assert.deepEqual(names(id), [], id);
  const raider = names("bl-land-raider");
  assert.deepEqual(raider.slice(0, 2), ["Reinforced Armour", "Thick Rear Armour"]);
  assert.ok(raider[2].includes("one Chaos Terminator or up to two"));
  assert.deepEqual(names("bl-rhino"), [
    "Transport (up to two: Berzerkers, Chosen, Chaos Space Marines, Chaos Space Marine Havocs, Noise Marines, Plague Marines, Thousand Sons)",
  ]);
  for (const id of ["bl-feral-titan", "bl-ravager-titan", "bl-banelord-titan"]) {
    const rules = names(id);
    assert.ok(rules.includes("Walker"), `${id}: Walker`);
    assert.ok(rules.some((r) => r.startsWith("Dam Cap:")), `${id}: Dam Cap`);
    assert.ok(rules.some((r) => r.startsWith("Void Shields:")), `${id}: Void Shields`);
    assert.ok(rules.some((r) => r.startsWith("Crit:")), `${id}: Crit`);
  }
  assert.ok(names("bl-despoiler-battleship").includes("Slow and Steady"));
});

// ---------------------------------------------------------------- exchange

test("export -> link -> import round-trips sizes, per-unit counts and upgrades", () => {
  let [s, [retinue, company, terminators, wheels, lesser]] = army(
    "f-bl-retinue", "f-bl-armoured-company", "f-bl-terminators", "f-bl-death-wheels", "f-lesser-daemon-pool"
  );
  s = pick(s, retinue, "u-bl-warlord", "1");
  s = pick(s, retinue, "u-bl-daemon-prince", "prince-supreme");
  s = pick(s, retinue, "u-bl-rhinos", "1", 4);
  s = pick(s, retinue, "u-bl-cult-marines", "khorne");
  s = pick(s, company, "u-bl-armoured-predators", "1", 2);
  s = pick(s, company, "u-bl-armoured-land-raiders", "1", 2);
  s = pick(s, terminators, "u-bl-terminator-extra", "1", 2);
  s = pick(s, terminators, "u-bl-teleport", "1");
  s = setSize(s, wheels, "3");
  s = pick(s, lesser, "u-bl-lesser-bloodletters", "1", 3);
  const { total, entries } = summarize(data, s);
  const exp = buildExport({ army: ARMY, armyVersion: raw.version, name: "Black Legion Ärger", state: s, entries, total });
  assert.equal(exp.ruleset, "euk");
  assert.equal(exp.formations[3].size, "3");
  assert.equal(exp.formations[0].upgrades.find((u) => u.upgrade === "u-bl-rhinos").count, 4);
  const back = sanitize(parseInput(toToken(exp)), data);
  // setUpgrade stores `choices: undefined` on each selection; the export drops it, so compare the serialized state.
  assert.deepEqual(back.state, JSON.parse(JSON.stringify(s)));
  assert.equal(back.dropped, 0);
  assert.equal(summarize(data, back.state).total, total);
});
