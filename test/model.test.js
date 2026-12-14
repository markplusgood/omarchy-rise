// Engine tests. Times are local; the DST cases pin a zone that has DST.
process.env.TZ = "Europe/Berlin"

const assert = require("node:assert/strict")
const M = require("../Model.js")

const MIN = M.MINUTE
const cfg = M.normalizeSettings({})
// Tuesday 2026-03-10 22:00 local.
const T0 = new Date(2026, 2, 10, 22, 0, 0, 0).getTime()

let failures = 0
function run(name, fn) {
  try {
    fn()
    process.stdout.write("ok - " + name + "\n")
  } catch (e) {
    failures++
    process.stdout.write("not ok - " + name + "\n  " + (e.stack || e) + "\n")
  }
}

function local(y, mo, d, h, mi) { return new Date(y, mo - 1, d, h, mi, 0, 0).getTime() }
function alarm(spec) {
  const r = M.createAlarm(spec, T0, [])
  assert.ok(r.ok, r.error)
  return r.alarm
}
function types(events) { return events.map(e => e.type) }

// ------------------------------------------------------------ parsing

run("parseClock accepts the usual spellings", () => {
  const cases = { "7": "07:00", "7am": "07:00", "7:30pm": "19:30", "19:00": "19:00", "0730": "07:30", "730": "07:30",
    "7.30": "07:30", "7h30": "07:30", "12am": "00:00", "12pm": "12:00", " 6:45 ": "06:45", "23:59": "23:59" }
  for (const k in cases) assert.equal(M.parseClock(k).time, cases[k], k)
})

run("parseClock rejects nonsense", () => {
  for (const bad of ["", "24:00", "7:60", "13pm", "0am", "abc", "7:3", "+20m"]) assert.equal(M.parseClock(bad).ok, false, bad)
})

run("parseOffset", () => {
  assert.equal(M.parseOffset("+20m").ms, 20 * MIN)
  assert.equal(M.parseOffset("+1h30m").ms, 90 * MIN)
  assert.equal(M.parseOffset("+90").ms, 90 * MIN)
  assert.equal(M.parseOffset("+45s").ms, 45 * M.SECOND)
  assert.equal(M.parseOffset("+5s").ok, false)
  assert.equal(M.parseOffset("+").ok, false)
  assert.equal(M.parseOffset("20m").ok, false)
  assert.equal(M.parseOffset("+8d").ok, false)
})

run("parseDays: words, names, lists, wrapping ranges", () => {
  assert.deepEqual(M.parseDays("weekdays").days, [1, 2, 3, 4, 5])
  assert.deepEqual(M.parseDays("weekends").days, [0, 6])
  assert.deepEqual(M.parseDays("daily").days, [0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual(M.parseDays("mon,wed,fri").days, [1, 3, 5])
  assert.deepEqual(M.parseDays("Monday Friday").days, [1, 5])
  assert.deepEqual(M.parseDays("mon-fri").days, [1, 2, 3, 4, 5])
  assert.deepEqual(M.parseDays("fri-mon").days, [0, 1, 5, 6])
  assert.deepEqual(M.parseDays("").days, [])
  assert.equal(M.parseDays("m").ok, false)
  assert.equal(M.parseDays("funday").ok, false)
})

run("parseQuickAdd splits time, days and label", () => {
  let p = M.parseQuickAdd("6:45 weekdays Gym time")
  assert.deepEqual([p.time, p.days, p.label], ["06:45", [1, 2, 3, 4, 5], "Gym time"])
  p = M.parseQuickAdd("7:30 pm sat sun")
  assert.deepEqual([p.time, p.days, p.label], ["19:30", [0, 6], ""])
  p = M.parseQuickAdd("+20m Nap")
  assert.deepEqual([p.offsetMs, p.days, p.label], [20 * MIN, [], "Nap"])
  assert.equal(M.parseQuickAdd("+20m weekdays").ok, false)
  assert.equal(M.parseQuickAdd("").ok, false)
  assert.equal(M.parseQuickAdd("later").ok, false)
})

run("labels are cleaned and capped", () => {
  assert.equal(M.cleanLabel("  a\n\tb  "), "a b")
  assert.equal(M.cleanLabel("x".repeat(80)).length, 40)
})

// -------------------------------------------------------------- files

run("alarms.json round-trips and tolerates hand edits", () => {
  const text = JSON.stringify({ alarms: [
    { id: "a", time: "7am", days: "weekdays", label: "Work" },
    { id: "b", time: "08:15", days: [6, 0, 6], enabled: false },
    { id: "a", time: "09:00" },
    { id: "c", time: "nope" },
    { time: "10:00" }
  ] })
  const p = M.parseAlarms(text)
  assert.ok(p.ok)
  assert.deepEqual(p.alarms.map(a => a.id), ["a", "b"])
  assert.equal(p.alarms[0].time, "07:00")
  assert.deepEqual(p.alarms[1].days, [0, 6])
  const again = M.parseAlarms(M.serializeAlarms(p.alarms))
  assert.deepEqual(again.alarms, p.alarms)
})

run("a broken alarms.json is an error, not an empty list", () => {
  assert.equal(M.parseAlarms("{ oops").ok, false)
  assert.equal(M.parseAlarms("{\"x\": 1}").ok, false)
  assert.deepEqual(M.parseAlarms("").alarms, [])
  assert.deepEqual(M.parseAlarms("[]").alarms, [])
})

run("state survives a round-trip and junk", () => {
  const s = M.emptyState()
  s.alarms.a = { since: 5, skipUntil: 6, sig: "x" }
  s.volume = { level: 0.3, muted: true }
  assert.deepEqual(M.parseState(M.serializeState(s)), s)
  assert.deepEqual(M.parseState("garbage"), M.emptyState())
})

run("newId avoids collisions", () => {
  const a = M.newId(T0, [])
  const b = M.newId(T0, [a])
  assert.notEqual(a, b)
})

// ----------------------------------------------------------- schedule

run("nextFire: one-shot later today, else tomorrow", () => {
  const a = alarm({ text: "23:00" })
  assert.equal(M.nextFire(a, T0), local(2026, 3, 10, 23, 0))
  const b = alarm({ text: "7am" })
  assert.equal(M.nextFire(b, T0), local(2026, 3, 11, 7, 0))
})

run("nextFire: repeat days skip to the next matching day", () => {
  const a = alarm({ text: "7am sat" })
  assert.equal(M.nextFire(a, T0), local(2026, 3, 14, 7, 0))
  const w = alarm({ text: "7am weekdays" })
  const fri = local(2026, 3, 13, 8, 0)
  assert.equal(M.nextFire(w, fri), local(2026, 3, 16, 7, 0))
})

run("nextFire: off alarms never fire; offsets are exact", () => {
  const a = alarm({ text: "7am" })
  a.enabled = false
  assert.equal(M.nextFire(a, T0), 0)
  const n = alarm({ text: "+20m" })
  assert.equal(M.nextFire(n, T0), T0 + 20 * MIN)
  assert.equal(M.nextFire(n, T0 + 20 * MIN), 0)
})

run("nextFire: DST spring-forward gap rings once, after the gap", () => {
  // Europe/Berlin skips 02:00–03:00 on 2026-03-29.
  const a = alarm({ text: "2:30 daily" })
  const before = local(2026, 3, 29, 1, 0)
  const t = M.nextFire(a, before)
  assert.equal(new Date(t).getDate(), 29)
  assert.ok(t > before && t - before <= 2 * M.HOUR)
  assert.ok(M.nextFire(a, t) > t + 20 * M.HOUR)
})

run("nextFire: DST fall-back rings once", () => {
  // 2026-10-25 02:00–03:00 happens twice.
  const a = alarm({ text: "2:30 daily" })
  const t = M.nextFire(a, local(2026, 10, 25, 0, 0))
  const again = M.nextFire(a, t)
  assert.equal(new Date(again).getDate(), 26)
})

// --------------------------------------------------------------- tick

function ticked(alarms, state, now) { return M.tick(alarms, state, now, cfg) }

run("a new alarm counts from now, then rings at its time", () => {
  const a = alarm({ text: "23:00" })
  let r = ticked([a], M.emptyState(), T0)
  assert.deepEqual(types(r.events), [])
  r = ticked([a], r.state, local(2026, 3, 10, 23, 0))
  assert.deepEqual(types(r.events), ["ring"])
  assert.equal(r.state.ring.alarmId, a.id)
  assert.deepEqual(r.used, [a.id])
  const s = M.summary([a], r.state, local(2026, 3, 10, 23, 0), cfg)
  assert.equal(s.playing, true)
})

run("setting an alarm for a time already past today does not ring now", () => {
  const a = alarm({ text: "21:00" })
  const r = ticked([a], M.emptyState(), T0)
  assert.deepEqual(types(r.events), [])
  assert.equal(M.upcoming(a, r.state, T0), local(2026, 3, 11, 21, 0))
})

run("waking from suspend inside the grace window rings late", () => {
  const a = alarm({ text: "23:00" })
  let r = ticked([a], M.emptyState(), T0)
  r = ticked([a], r.state, local(2026, 3, 10, 23, 20))
  assert.deepEqual(types(r.events), ["ring"])
})

run("waking long after is a missed alarm, reported once", () => {
  const a = alarm({ text: "23:00 daily" })
  let r = ticked([a], M.emptyState(), T0)
  r = ticked([a], r.state, local(2026, 3, 12, 9, 0))
  assert.deepEqual(types(r.events), ["missed"])
  assert.deepEqual(r.used, [])
  r = ticked([a], r.state, local(2026, 3, 12, 9, 0) + 1000)
  assert.deepEqual(types(r.events), [])
  assert.equal(M.upcoming(a, r.state, local(2026, 3, 12, 9, 1)), local(2026, 3, 12, 23, 0))
})

run("editing an alarm starts it over from now", () => {
  const a = alarm({ text: "23:00" })
  let r = ticked([a], M.emptyState(), T0)
  const moved = M.editAlarm(a, { time: "21:00" }).alarm
  r = ticked([moved], r.state, T0 + 1000)
  assert.deepEqual(types(r.events), [])
})

run("snooze, then it rings again", () => {
  const a = alarm({ text: "23:00 daily" })
  const at = local(2026, 3, 10, 23, 0)
  let r = ticked([a], ticked([a], M.emptyState(), T0).state, at)
  const sn = M.snooze(r.state, at + MIN, cfg)
  assert.ok(sn.ok)
  let s = M.summary([a], sn.state, at + 2 * MIN, cfg)
  assert.equal(s.ring.phase, "snoozed")
  assert.equal(s.armed, true)
  assert.equal(s.playing, false)
  r = ticked([a], sn.state, at + MIN + 9 * MIN)
  assert.deepEqual(types(r.events), ["ring"])
  assert.equal(r.events[0].resumed, true)
  assert.equal(M.snooze(M.dismiss(r.state).state, at, cfg).ok, false)
})

run("ringing stops by itself after ringMinutes", () => {
  const a = alarm({ text: "23:00" })
  const at = local(2026, 3, 10, 23, 0)
  let r = ticked([a], ticked([a], M.emptyState(), T0).state, at)
  r = ticked([], r.state, at + 10 * MIN)
  assert.deepEqual(types(r.events), ["unanswered"])
  assert.equal(r.state.ring, null)
})

run("a test ring stops after a few seconds and says nothing", () => {
  let s = M.testRing(M.emptyState(), T0, "")
  assert.equal(M.summary([], s, T0, cfg).playing, true)
  const r = ticked([], s, T0 + 9000)
  assert.deepEqual(types(r.events), [])
  assert.equal(r.state.ring, null)
})

run("skip the next occurrence, then undo", () => {
  const a = alarm({ text: "7am weekdays" })
  let st = ticked([a], M.emptyState(), T0).state
  let k = M.toggleSkip(a, st, T0)
  assert.ok(k.ok && k.skipped)
  assert.equal(M.upcoming(a, k.state, T0), local(2026, 3, 12, 7, 0))
  assert.equal(M.isSkipped(a, k.state, T0), true)
  // The skipped morning passes quietly.
  let r = ticked([a], k.state, local(2026, 3, 11, 7, 0))
  assert.deepEqual(types(r.events), [])
  assert.equal(M.isSkipped(a, r.state, local(2026, 3, 11, 7, 1)), false)
  r = ticked([a], r.state, local(2026, 3, 12, 7, 0))
  assert.deepEqual(types(r.events), ["ring"])
  k = M.toggleSkip(a, st, T0)
  const undo = M.toggleSkip(a, k.state, T0)
  assert.ok(undo.ok && !undo.skipped)
  assert.equal(M.upcoming(a, undo.state, T0), local(2026, 3, 11, 7, 0))
})

run("a skip covers one morning, then the alarm is back by itself", () => {
  // T0 is Tue 2026-03-10 22:00. Skip Wednesday.
  const a = alarm({ text: "7am weekdays" })
  const k = M.toggleSkip(a, ticked([a], M.emptyState(), T0).state, T0)
  // Through a shell restart, ticking every minute across Wednesday morning.
  let st = M.parseState(M.serializeState(k.state))
  let rang = []
  for (let t = T0; t <= local(2026, 3, 18, 7, 5); t += M.MINUTE) {
    const r = ticked([a], st, t)
    st = r.state
    if (r.events.some(e => e.type === "ring")) { rang.push(new Date(t).getDate()); st = M.dismiss(st).state }
  }
  // Wed 11 skipped; Thu, Fri, then Mon and Wed of the next week ring.
  assert.deepEqual(rang, [12, 13, 16, 17, 18])
  assert.equal(st.alarms[a.id].skipUntil, 0)

  // Asleep from Tuesday night until Thursday 07:02: Thursday still rings.
  const r = ticked([a], k.state, local(2026, 3, 12, 7, 2))
  assert.deepEqual(types(r.events), ["ring"])
  assert.equal(r.state.alarms[a.id].skipUntil, 0)
})

run("one-shot alarms cannot skip", () => {
  const a = alarm({ text: "7am" })
  assert.equal(M.toggleSkip(a, M.emptyState(), T0).ok, false)
})

// ---------------------------------------------------------- read-outs

run("summary picks the soonest and sorts by time of day", () => {
  const a = alarm({ text: "9:00 weekdays Late" })
  const b = alarm({ text: "6:30 Early" })
  b.id = "zz"
  const st = ticked([a, b], M.emptyState(), T0).state
  const s = M.summary([a, b], st, T0, cfg)
  assert.deepEqual(s.alarms.map(r => r.label), ["Early", "Late"])
  assert.equal(s.next.label, "Early")
  assert.equal(s.next.day, "tomorrow")
  assert.equal(s.next.inText, "8h 30m")
  assert.equal(s.armed, true)
})

run("face: idle, armed, countdown, snoozed, ringing, vertical", () => {
  const a = alarm({ text: "7am weekdays Work" })
  const st = ticked([a], M.emptyState(), T0).state
  let f = M.face(M.summary([], M.emptyState(), T0, cfg), cfg, false)
  assert.equal(f.tone, "idle")
  assert.equal(f.glyph, M.GLYPH)
  assert.equal(M.face(M.summary([], M.emptyState(), T0, cfg), M.normalizeSettings({ hideWhenIdle: true }), false).glyph, "")
  const off = Object.assign({}, a, { enabled: false })
  f = M.face(M.summary([off], M.emptyState(), T0, cfg), cfg, false)
  assert.equal(f.tone, "idle")
  assert.equal(f.glyph, M.GLYPH)
  f = M.face(M.summary([a], st, T0, cfg), cfg, false)
  assert.equal(f.tone, "armed")
  assert.equal(f.glyph, M.GLYPH)
  assert.equal(f.detail, "07:00")
  assert.equal(f.pinned, false)
  assert.match(f.tooltip, /Right: skip tomorrow's/)
  const cd = M.normalizeSettings({ barFace: "countdown" })
  assert.equal(M.face(M.summary([a], st, T0, cd), cd, false).detail, "9h")
  assert.equal(M.face(M.summary([a], st, T0, cfg), cfg, true).detail, "")
  const at = local(2026, 3, 11, 7, 0)
  const ring = ticked([a], st, at).state
  assert.equal(M.face(M.summary([a], ring, at, cfg), cfg, false).tone, "ringing")
  const sn = M.snooze(ring, at, cfg).state
  f = M.face(M.summary([a], sn, at + 1000, cfg), cfg, false)
  assert.equal(f.tone, "snoozed")
  assert.equal(f.glyph, M.GLYPH_SNOOZE)
  assert.equal(f.detail, "8:59")
  assert.equal(f.pinned, true)
})

run("12-hour clock", () => {
  assert.equal(M.formatClock("00:05", "12h"), "12:05 AM")
  assert.equal(M.formatClock("13:30", "12h"), "1:30 PM")
  assert.equal(M.formatClock("13:30", "24h"), "13:30")
})

run("spans and days", () => {
  assert.equal(M.formatSpan(30 * 1000), "<1m")
  assert.equal(M.formatSpan(7 * M.HOUR + 12 * MIN), "7h 12m")
  assert.equal(M.formatSpan(27 * M.HOUR), "1d 3h")
  assert.equal(M.formatCountdown(65 * 1000), "1:05")
  assert.equal(M.daysText([1, 2, 3, 4, 5]), "Weekdays")
  assert.equal(M.daysText([0, 1, 3]), "Mon Wed Sun")
  assert.equal(M.daysText([]), "Once")
})

run("statusLine explains what is held off", () => {
  const a = alarm({ text: "7am" })
  const st = ticked([a], M.emptyState(), T0).state
  assert.match(M.statusLine(M.summary([a], st, T0, cfg), cfg), /^Sleep is blocked until tomorrow 07:00\. It rings over the lock screen too\.$/)
  assert.equal(M.statusLine(M.summary([], M.emptyState(), T0, cfg), cfg), "No alarms yet.")
})

// -------------------------------------------------------- side effects

run("player: mpv with the fade script, pw-play fallback, custom command", () => {
  const mpv = M.playerCommand("/x.mp3", cfg, "/p/fade.lua", true)
  assert.equal(mpv[0], "mpv")
  assert.ok(mpv.includes("--script=/p/fade.lua"))
  assert.ok(mpv.includes("--script-opts=rise-seconds=30,rise-target=70"))
  assert.equal(mpv[mpv.length - 1], "/x.mp3")
  assert.equal(mpv[mpv.length - 2], "--")
  assert.deepEqual(M.playerCommand("/x.oga", cfg, "", false), ["pw-play", "--volume=0.70", "/x.oga"])
  const custom = M.normalizeSettings({ ringCommand: "spotify play" })
  assert.deepEqual(M.playerCommand("/x", custom, "", true), ["bash", "-lc", "spotify play"])
})

run("sound: alarm, then setting, then the bundled bell", () => {
  assert.equal(M.soundFor({ sound: "/a" }, M.normalizeSettings({ sound: "/b" })), "/a")
  assert.equal(M.soundFor({ sound: "" }, M.normalizeSettings({ sound: "/b" })), "/b")
  assert.equal(M.soundFor({ sound: "" }, cfg), M.DEFAULT_ALARM_SOUND)
})

run("volume boost unmutes and raises, restore puts it back", () => {
  const cur = M.parseWpctl("Volume: 0.20 [MUTED]")
  assert.deepEqual(cur, { level: 0.2, muted: true })
  assert.deepEqual(M.volumeBoostArgs(cur, cfg), [
    ["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "0"],
    ["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "0.40"]])
  assert.deepEqual(M.volumeBoostArgs({ level: 0.8, muted: false }, cfg), [])
  assert.deepEqual(M.volumeBoostArgs(cur, M.normalizeSettings({ minVolume: 0 })), [])
  assert.equal(M.volumeRestoreArgs(cur)[1][3], "1")
  assert.equal(M.parseWpctl("nope"), null)
})

run("notifications", () => {
  const ring = { type: "ring", ring: { label: "Gym", time: "06:45", test: false } }
  const n = M.notificationFor(ring, cfg)
  assert.equal(n.title, "Gym · 06:45")
  assert.equal(n.urgency, "critical")
  assert.equal(n.ring, true)
  const cmd = M.notifyCommand(n)
  assert.deepEqual(cmd.slice(9, 18), ["omarchy-action", "0", "", "Gym · 06:45", n.body, "2", "default", "Snooze", "2"])
  assert.deepEqual(cmd.slice(-7), ["urgency", "y", "2", "omarchy-glyph", "s", M.GLYPH_BELL, "0"])
  const missed = M.notifyCommand(M.notificationFor({ type: "missed", alarm: { time: "07:00", label: "" }, at: T0 }, cfg))
  assert.equal(missed[9], "Rise")
  assert.equal(missed[14], "0")
  assert.equal(M.parseNotifyId("u 42\n"), 42)
  assert.equal(M.parseNotifyId(""), 0)
  assert.match(M.notificationFor({ type: "missed", alarm: { time: "07:00", label: "" }, at: T0 }, cfg).title, /Missed/)
})

run("notification close dismisses, click snoozes", () => {
  const P = "/org/freedesktop/Notifications: org.freedesktop.Notifications."
  assert.deepEqual(M.parseNoteSignal(P + "NotificationClosed (uint32 5, uint32 2)"), { type: "closed", id: 5, reason: 2 })
  assert.deepEqual(M.parseNoteSignal(P + "ActionInvoked (uint32 6, 'default')"), { type: "action", id: 6, action: "default" })
  assert.equal(M.parseNoteSignal("Monitoring signals on object"), null)

  const ringing = { ring: { snoozeUntil: 0 } }
  const snoozed = { ring: { snoozeUntil: T0 } }
  const closed = (id, reason) => ({ type: "closed", id: id, reason: reason })
  assert.equal(M.noteReaction(closed(5, 2), 5, ringing), "dismiss")
  assert.equal(M.noteReaction(closed(5, 1), 5, ringing), "", "expired")
  assert.equal(M.noteReaction(closed(5, 3), 5, ringing), "", "closed by Rise")
  assert.equal(M.noteReaction(closed(4, 2), 5, ringing), "", "someone else's toast")
  assert.equal(M.noteReaction(closed(5, 2), 0, ringing), "", "Rise already let go of it")
  assert.equal(M.noteReaction(closed(5, 2), 5, { ring: null }), "")
  assert.equal(M.noteReaction({ type: "action", id: 5, action: "default" }, 5, ringing), "snooze")
  // The close that follows a click finds the alarm snoozed.
  assert.equal(M.noteReaction(closed(5, 2), 5, snoozed), "")
})

run("sound references resolve, label and list", () => {
  const P = "/plug", C = "/home/u/.config/rise", H = "/home/u"
  assert.equal(M.resolveSound("", P, C, H), "/plug/sounds/bell.oga")
  assert.equal(M.resolveSound("builtin/digital.oga", P, C, H), "/plug/sounds/digital.oga")
  assert.equal(M.resolveSound("user/wake.mp3", P, C, H), "/home/u/.config/rise/sounds/wake.mp3")
  assert.equal(M.resolveSound("~/Music", P, C, H), "/home/u/Music")
  assert.equal(M.resolveSound("https://radio.example/stream", P, C, H), "https://radio.example/stream")
  assert.equal(M.soundFor({ sound: "" }, M.normalizeSettings({})), "builtin/bell.oga")
  assert.equal(M.soundFor({ sound: "" }, M.normalizeSettings({ sound: "user/a.mp3" })), "user/a.mp3")

  assert.equal(M.soundLabel("builtin/clock-radio.oga"), "6 AM clock radio")
  assert.equal(M.soundLabel("user/My Song.mp3"), "My Song")
  assert.equal(M.soundLabel("/music/mornings/"), "mornings")
  assert.equal(M.soundLabel("https://radio.example/stream"), "radio.example")

  const opts = M.soundOptions(["b.mp3", "notes.txt", "a.flac"], "/x/old.wav", "")
  assert.deepEqual(opts.map(o => o.value), ["", "builtin/bell.oga", "builtin/digital.oga", "builtin/chimes.oga",
    "builtin/clock-radio.oga", "user/a.flac", "user/b.mp3", "/x/old.wav"])
  assert.equal(opts[0].label, "Default · Twin bell")
  assert.equal(M.soundOptions([], "user/a.flac", "").length, 6, "a missing user file still shows")
})

run("a picked sound is copied, reused, and never overwritten", () => {
  const cp = require("child_process"), fs = require("fs"), os = require("os"), path = require("path")
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "rise-test-"))
  const imp = f => { const c = M.importSoundCommand(f, d + "/cfg"); return cp.execFileSync(c[0], c.slice(1), { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() }
  fs.mkdirSync(d + "/a"); fs.mkdirSync(d + "/b")
  fs.writeFileSync(d + "/a/wake up.mp3", "first")
  fs.writeFileSync(d + "/b/wake up.mp3", "second")
  assert.equal(imp(d + "/a/wake up.mp3"), "user/wake up.mp3")
  assert.equal(imp(d + "/a/wake up.mp3"), "user/wake up.mp3", "same file: reused")
  assert.equal(imp(d + "/b/wake up.mp3"), "user/wake up-2.mp3", "same name, other file")
  fs.rmSync(d + "/a", { recursive: true })
  assert.equal(fs.readFileSync(d + "/cfg/sounds/wake up.mp3", "utf8"), "first", "survives the original")
  assert.throws(() => imp(d + "/nope.mp3"))

  // A symlink planted at the target name is skipped, never written through.
  fs.writeFileSync(d + "/victim", "keep")
  fs.symlinkSync(d + "/victim", d + "/cfg/sounds/bell.ogg")
  fs.writeFileSync(d + "/bell.ogg", "ring")
  assert.equal(imp(d + "/bell.ogg"), "user/bell-2.ogg")
  assert.equal(fs.readFileSync(d + "/victim", "utf8"), "keep")
  // Over the size cap: refused, nothing left behind.
  const big = M.importSoundCommand(d + "/bell.ogg", d + "/cfg"); big[big.length - 1] = "3"
  assert.throws(() => cp.execFileSync(big[0], big.slice(1), { stdio: "ignore" }))
  assert.deepEqual(fs.readdirSync(d + "/cfg/sounds").filter(f => f.startsWith(".")), [], "no staging files left")
  assert.equal(M.MAX_SOUND_BYTES, 256 * 1024 * 1024)
  fs.rmSync(d, { recursive: true })
})

run("settings are clamped and defaulted", () => {
  const s = M.normalizeSettings({ volume: 999, snoozeMinutes: 0, barFace: "nope", clock: "12h" })
  assert.equal(s.volume, 130)
  assert.equal(s.snoozeMinutes, 1)
  assert.equal(s.barFace, "time")
  assert.equal(s.clock, "12h")
})

if (failures > 0) {
  process.stdout.write(failures + " failed\n")
  process.exit(1)
}
