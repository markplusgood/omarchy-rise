// Rise alarm engine: pure functions, no QML. Service.qml owns the clock and
// calls in here with an explicit `now`; tests run the same file under node.
//
// Alarms are the user's data (~/.config/rise/alarms.json). Everything that
// changes on its own (when an alarm last fired, a skipped occurrence, the
// alarm that is ringing) is runtime state kept beside it. Times are absolute
// milliseconds, so a suspend or a shell restart never shifts an alarm: on the
// next tick it is either still ahead, due now, or missed.

var SECOND = 1000
var MINUTE = 60 * SECOND
var HOUR = 60 * MINUTE
var DAY = 24 * HOUR

var GLYPH = "\u{F0020}"         // nf-md-alarm
var GLYPH_SNOOZE = "\u{F068E}"  // nf-md-alarm_snooze
var GLYPH_OFF = "\u{F0023}"     // nf-md-alarm_off
var GLYPH_BELL = "\u{F078E}"    // nf-md-alarm_bell

var DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
var WEEKDAYS = [1, 2, 3, 4, 5]
var WEEKENDS = [0, 6]
var EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]

var DEFAULT_SOUND = "/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga"
var LABEL_MAX = 40

var DEFAULTS = {
  sound: "",
  volume: 70,
  fadeSeconds: 30,
  minVolume: 40,
  snoozeMinutes: 9,
  ringMinutes: 10,
  graceMinutes: 30,
  barFace: "time",
  hideWhenIdle: false,
  clock: "24h",
  notifications: true,
  ringCommand: ""
}

// ------------------------------------------------------------- settings

function clampInt(value, min, max, fallback) {
  var n = Math.round(Number(value))
  if (!isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function oneOf(value, options, fallback) {
  return options.indexOf(value) !== -1 ? value : fallback
}

function normalizeSettings(raw) {
  var s = raw || {}
  return {
    sound: typeof s.sound === "string" ? s.sound.trim() : DEFAULTS.sound,
    volume: clampInt(s.volume, 1, 130, DEFAULTS.volume),
    fadeSeconds: clampInt(s.fadeSeconds, 0, 600, DEFAULTS.fadeSeconds),
    minVolume: clampInt(s.minVolume, 0, 100, DEFAULTS.minVolume),
    snoozeMinutes: clampInt(s.snoozeMinutes, 1, 60, DEFAULTS.snoozeMinutes),
    ringMinutes: clampInt(s.ringMinutes, 1, 120, DEFAULTS.ringMinutes),
    graceMinutes: clampInt(s.graceMinutes, 0, 720, DEFAULTS.graceMinutes),
    barFace: oneOf(s.barFace, ["time", "countdown", "icon"], DEFAULTS.barFace),
    hideWhenIdle: s.hideWhenIdle === true,
    clock: oneOf(s.clock, ["24h", "12h"], DEFAULTS.clock),
    notifications: s.notifications !== false,
    ringCommand: typeof s.ringCommand === "string" ? s.ringCommand.trim() : DEFAULTS.ringCommand
  }
}

// -------------------------------------------------------------- parsing

function pad2(n) { return (n < 10 ? "0" : "") + n }

// "7", "7am", "7:30pm", "19:00", "0730", "7.30", "7h30". Returns HH:MM.
function parseClock(text) {
  var s = String(text === undefined || text === null ? "" : text).trim().toLowerCase().replace(/\s+/g, "")
  var m = /^(\d{1,2})(?:[:.h])?(\d{2})?(am|pm|a|p)?$/.exec(s)
  if (!m) return { ok: false, error: "Not a time: \"" + String(text).trim() + "\". Try 7am, 6:45 or 19:00." }
  var hour = Number(m[1])
  var minute = m[2] === undefined ? 0 : Number(m[2])
  var mer = m[3] ? m[3].charAt(0) : ""
  if (mer) {
    if (hour < 1 || hour > 12) return { ok: false, error: "With am/pm the hour is 1–12." }
    if (mer === "p" && hour !== 12) hour += 12
    if (mer === "a" && hour === 12) hour = 0
  }
  if (hour > 23 || minute > 59) return { ok: false, error: "Not a time of day: \"" + String(text).trim() + "\"." }
  return { ok: true, hour: hour, minute: minute, time: pad2(hour) + ":" + pad2(minute) }
}

// "+20m", "+1h30m", "+90" (minutes), "+45s". Returns milliseconds.
function parseOffset(text) {
  var s = String(text || "").trim().toLowerCase().replace(/\s+/g, "")
  if (s.charAt(0) !== "+") return { ok: false, error: "An offset starts with +, like +20m." }
  s = s.slice(1)
  var ms = 0
  if (/^\d+$/.test(s)) ms = Number(s) * MINUTE
  else {
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s)
    if (!m || s === "") return { ok: false, error: "Not an offset: \"+" + s + "\". Try +20m or +1h30m." }
    ms = Number(m[1] || 0) * HOUR + Number(m[2] || 0) * MINUTE + Number(m[3] || 0) * SECOND
  }
  if (ms < 10 * SECOND) return { ok: false, error: "That is too soon. The shortest offset is +10s." }
  if (ms > 7 * DAY) return { ok: false, error: "Offsets go up to a week. Use a time and days instead." }
  return { ok: true, ms: ms }
}

var DAY_WORDS = {
  daily: EVERY_DAY, everyday: EVERY_DAY, "every-day": EVERY_DAY, all: EVERY_DAY,
  weekdays: WEEKDAYS, workdays: WEEKDAYS, weekday: WEEKDAYS,
  weekends: WEEKENDS, weekend: WEEKENDS,
  once: [], never: []
}

function dayIndex(word) {
  var w = String(word || "").toLowerCase()
  if (w.length < 2) return -1
  var names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
  for (var i = 0; i < names.length; i++) if (names[i].indexOf(w) === 0) return i
  return -1
}

function uniqueDays(list) {
  var out = []
  for (var i = 0; i < list.length; i++) {
    var d = Number(list[i])
    if (d >= 0 && d <= 6 && Math.floor(d) === d && out.indexOf(d) === -1) out.push(d)
  }
  return out.sort(function (a, b) { return a - b })
}

// One token of a repeat spec: a word ("weekdays"), a day ("mon"), a
// comma list ("mon,wed,fri") or a range ("mon-fri", which may wrap: "fri-mon").
function parseDaysToken(token) {
  var t = String(token || "").toLowerCase()
  if (Object.prototype.hasOwnProperty.call(DAY_WORDS, t)) return DAY_WORDS[t].slice()
  var parts = t.split(",")
  var out = []
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i]
    if (p === "") continue
    var range = p.split("-")
    if (range.length === 2) {
      var a = dayIndex(range[0]), b = dayIndex(range[1])
      if (a === -1 || b === -1) return null
      for (var d = a; ; d = (d + 1) % 7) { out.push(d); if (d === b) break }
    } else {
      var one = dayIndex(p)
      if (one === -1) return null
      out.push(one)
    }
  }
  return out.length > 0 ? uniqueDays(out) : null
}

function parseDays(text) {
  var tokens = String(text || "").trim().split(/\s+/).filter(function (x) { return x !== "" })
  if (tokens.length === 0) return { ok: true, days: [] }
  var all = []
  for (var i = 0; i < tokens.length; i++) {
    var d = parseDaysToken(tokens[i])
    if (d === null) return { ok: false, error: "Not a day: \"" + tokens[i] + "\". Try weekdays, weekends or mon,wed,fri." }
    all = all.concat(d)
  }
  return { ok: true, days: uniqueDays(all) }
}

// The add field and the terminal share one grammar:
//   <time|+offset> [days...] [label...]
//   7am · 6:45 weekdays Gym · +20m Nap · 19:00 mon,wed,fri Climbing
function parseQuickAdd(text) {
  var tokens = String(text || "").trim().split(/\s+/).filter(function (x) { return x !== "" })
  if (tokens.length === 0) return { ok: false, error: "Type a time, like 7am or +20m." }
  var out = { ok: true, time: "", offsetMs: 0, days: [], label: "" }
  var head = tokens[0]
  if (head.charAt(0) === "+") {
    var off = parseOffset(head)
    if (!off.ok) return off
    out.offsetMs = off.ms
  } else {
    // "7:30 pm" arrives as two tokens.
    if (tokens.length > 1 && /^(am|pm|a|p)$/i.test(tokens[1])) { head += tokens[1]; tokens.splice(1, 1) }
    var c = parseClock(head)
    if (!c.ok) return c
    out.time = c.time
  }
  var i = 1
  var days = []
  while (i < tokens.length) {
    var d = parseDaysToken(tokens[i])
    if (d === null) break
    days = days.concat(d)
    i++
  }
  if (out.offsetMs > 0 && days.length > 0) return { ok: false, error: "An offset alarm rings once; leave out the days." }
  out.days = uniqueDays(days)
  out.label = cleanLabel(tokens.slice(i).join(" "))
  return out
}

function cleanLabel(text) {
  return String(text || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX)
}

// --------------------------------------------------------------- alarms

function newId(now, taken) {
  var base = Math.floor(Number(now) / 1000).toString(36).slice(-4)
  var id = base
  for (var n = 1; taken.indexOf(id) !== -1; n++) id = base + n.toString(36)
  return id
}

// Anything readable from a hand-edited file becomes a valid alarm, or null.
function normalizeAlarm(raw) {
  if (!raw || typeof raw !== "object") return null
  var id = String(raw.id || "").trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24)
  if (!id) return null
  var at = Number(raw.at) > 0 ? Math.round(Number(raw.at)) : 0
  var time = ""
  if (at > 0) {
    var when = new Date(at)
    time = pad2(when.getHours()) + ":" + pad2(when.getMinutes())
  } else {
    var c = parseClock(raw.time)
    if (!c.ok) return null
    time = c.time
  }
  var days = []
  if (at === 0) {
    if (Array.isArray(raw.days)) days = uniqueDays(raw.days)
    else if (typeof raw.days === "string") { var p = parseDays(raw.days); if (p.ok) days = p.days }
  }
  return {
    id: id,
    time: time,
    at: at,
    days: days,
    label: cleanLabel(raw.label),
    enabled: raw.enabled !== false,
    sound: typeof raw.sound === "string" ? raw.sound.trim() : ""
  }
}

// alarms.json is either {"alarms": [...]} or a bare array. A file that does
// not parse is an error, not an empty list: the service refuses to write
// over it so a typo never costs the user their alarms.
function parseAlarms(text) {
  var raw = String(text || "").trim()
  if (raw === "") return { ok: true, alarms: [] }
  var data
  try { data = JSON.parse(raw) } catch (e) { return { ok: false, alarms: [], error: "alarms.json is not valid JSON: " + e.message } }
  var list = Array.isArray(data) ? data : (data && Array.isArray(data.alarms) ? data.alarms : null)
  if (list === null) return { ok: false, alarms: [], error: "alarms.json needs an \"alarms\" list." }
  var out = []
  var seen = []
  for (var i = 0; i < list.length; i++) {
    var a = normalizeAlarm(list[i])
    if (!a || seen.indexOf(a.id) !== -1) continue
    seen.push(a.id)
    out.push(a)
  }
  return { ok: true, alarms: out }
}

function serializeAlarms(alarms) {
  var list = alarms.map(function (a) {
    var o = { id: a.id, time: a.time }
    if (a.at > 0) o.at = a.at
    o.days = a.days.map(function (d) { return DAY_SHORT[d].toLowerCase() }).join(",")
    o.label = a.label
    o.enabled = a.enabled
    if (a.sound) o.sound = a.sound
    return o
  })
  return JSON.stringify({ alarms: list }, null, 2) + "\n"
}

// Builds an alarm from the quick-add grammar plus optional explicit fields.
function createAlarm(input, now, taken) {
  var p = input || {}
  var parsed = p.text !== undefined ? parseQuickAdd(p.text) : { ok: true, time: "", offsetMs: 0, days: [], label: "" }
  if (!parsed.ok) return parsed
  if (!parsed.time && !parsed.offsetMs) {
    if (!p.time) return { ok: false, error: "Type a time, like 7am or +20m." }
    var c = parseClock(p.time)
    if (!c.ok) return c
    parsed.time = c.time
  }
  var days = parsed.days
  if (p.days !== undefined) {
    var d = Array.isArray(p.days) ? { ok: true, days: uniqueDays(p.days) } : parseDays(p.days)
    if (!d.ok) return d
    days = d.days
  }
  var raw = {
    id: newId(now, taken || []),
    time: parsed.time,
    at: parsed.offsetMs > 0 ? now + parsed.offsetMs : 0,
    days: parsed.offsetMs > 0 ? [] : days,
    label: p.label !== undefined && String(p.label).trim() !== "" ? p.label : parsed.label,
    enabled: true,
    sound: p.sound || ""
  }
  return { ok: true, alarm: normalizeAlarm(raw) }
}

// Applies a partial edit. Changing the time drops an offset alarm's exact
// moment and makes it a plain one-shot at that time of day.
function editAlarm(alarm, patch) {
  var p = patch || {}
  var next = {}
  for (var k in alarm) next[k] = alarm[k]
  if (p.time !== undefined && String(p.time).trim() !== alarm.time) {
    var c = parseClock(p.time)
    if (!c.ok) return c
    next.time = c.time
    next.at = 0
  }
  if (p.days !== undefined) {
    var d = Array.isArray(p.days) ? { ok: true, days: uniqueDays(p.days) } : parseDays(p.days)
    if (!d.ok) return d
    next.days = d.days
    if (d.days.length > 0) next.at = 0
  }
  if (p.label !== undefined) next.label = cleanLabel(p.label)
  if (p.sound !== undefined) next.sound = String(p.sound || "").trim()
  if (p.enabled !== undefined) next.enabled = !!p.enabled
  return { ok: true, alarm: normalizeAlarm(next) }
}

function isRepeating(alarm) { return alarm.at === 0 && alarm.days.length > 0 }

// First occurrence strictly after `after`, or 0 when there is none. Dates are
// built from local fields, so DST is the platform's business: a 02:30 alarm on
// the night the clocks skip 02:00–03:00 rings at 03:30, never twice.
function nextFire(alarm, after) {
  if (!alarm || !alarm.enabled) return 0
  if (alarm.at > 0) return alarm.at > after ? alarm.at : 0
  var c = parseClock(alarm.time)
  if (!c.ok) return 0
  var base = new Date(after)
  for (var d = 0; d <= 8; d++) {
    var t = new Date(base.getFullYear(), base.getMonth(), base.getDate() + d, c.hour, c.minute, 0, 0)
    var ms = t.getTime()
    if (ms <= after) continue
    if (alarm.days.length > 0 && alarm.days.indexOf(t.getDay()) === -1) continue
    return ms
  }
  return 0
}

// ---------------------------------------------------------------- state

// state = { alarms: { id: { since, skipUntil, sig } }, ring: null | {...}, owned: {...} }
//   since      occurrences at or before this moment are done (fired, missed,
//              or before the alarm was set)
//   skipUntil  the user skipped the occurrence at this moment
//   sig        what the alarm looked like when `since` was set; an edit
//              (new time, days, re-enabled) starts it over from now

function emptyState() { return { alarms: {}, ring: null, volume: null } }

function parseState(text) {
  var s = emptyState()
  try {
    var data = JSON.parse(String(text || ""))
    if (data && typeof data === "object") {
      if (data.alarms && typeof data.alarms === "object") {
        for (var id in data.alarms) {
          var a = data.alarms[id]
          if (!a || typeof a !== "object") continue
          s.alarms[id] = { since: Number(a.since) || 0, skipUntil: Number(a.skipUntil) || 0, sig: String(a.sig || "") }
        }
      }
      if (data.ring && typeof data.ring === "object" && Number(data.ring.startedAt) > 0) s.ring = normalizeRing(data.ring)
      if (data.volume && typeof data.volume === "object" && isFinite(Number(data.volume.level)))
        s.volume = { level: Number(data.volume.level), muted: !!data.volume.muted }
    }
  } catch (e) {}
  return s
}

function serializeState(state) { return JSON.stringify(state) + "\n" }

function normalizeRing(r) {
  return {
    alarmId: String(r.alarmId || ""),
    label: cleanLabel(r.label),
    time: String(r.time || ""),
    sound: String(r.sound || ""),
    scheduledAt: Number(r.scheduledAt) || 0,
    startedAt: Number(r.startedAt) || 0,
    snoozeUntil: Number(r.snoozeUntil) || 0,
    snoozes: Number(r.snoozes) || 0,
    stopAt: Number(r.stopAt) || 0,
    test: r.test === true
  }
}

function signature(alarm) {
  return [alarm.time, alarm.at, alarm.days.join(","), alarm.enabled ? 1 : 0].join("|")
}

function cloneState(state) {
  var s = emptyState()
  for (var id in state.alarms) {
    var a = state.alarms[id]
    s.alarms[id] = { since: a.since, skipUntil: a.skipUntil, sig: a.sig }
  }
  s.ring = state.ring ? normalizeRing(state.ring) : null
  s.volume = state.volume ? { level: state.volume.level, muted: state.volume.muted } : null
  return s
}

// New, edited or re-enabled alarms count from now; removed ones are dropped.
function syncState(alarms, state, now) {
  var s = cloneState(state)
  var keep = {}
  for (var i = 0; i < alarms.length; i++) {
    var a = alarms[i]
    var sig = signature(a)
    var cur = s.alarms[a.id]
    if (!cur || cur.sig !== sig) keep[a.id] = { since: now, skipUntil: 0, sig: sig }
    else keep[a.id] = cur
  }
  s.alarms = keep
  return s
}

function entryFor(state, id, now) {
  return state.alarms[id] || { since: now, skipUntil: 0, sig: "" }
}

// The next time this alarm will actually ring, skips included.
function upcoming(alarm, state, now) {
  var e = entryFor(state, alarm.id, now)
  return nextFire(alarm, Math.max(e.since, e.skipUntil, now))
}

// The occurrence a skip would act on (or has acted on): skips excluded.
function scheduled(alarm, state, now) {
  var e = entryFor(state, alarm.id, now)
  return nextFire(alarm, Math.max(e.since, now))
}

function isSkipped(alarm, state, now) {
  var e = entryFor(state, alarm.id, now)
  var t = scheduled(alarm, state, now)
  return t > 0 && e.skipUntil >= t
}

// Advances everything to `now`. Returns the new state, the events the
// service acts on, and the one-shot alarms that are used up.
//   ring        start ringing (also when a snooze ends)
//   missed      an occurrence passed more than graceMinutes ago (suspend, off)
//   unanswered  rang for ringMinutes with nobody there
function tick(alarms, state, now, settings) {
  var cfg = settings || normalizeSettings({})
  var s = syncState(alarms, state, now)
  var events = []
  var used = []

  if (s.ring) {
    var r = s.ring
    if (r.snoozeUntil > 0 && now >= r.snoozeUntil) {
      r.snoozeUntil = 0
      r.startedAt = now
      events.push({ type: "ring", ring: normalizeRing(r), resumed: true })
    } else if (r.snoozeUntil === 0) {
      var limit = r.stopAt > 0 ? r.stopAt : r.startedAt + cfg.ringMinutes * MINUTE
      if (now >= limit) {
        if (!r.test) events.push({ type: "unanswered", ring: normalizeRing(r) })
        s.ring = null
      }
    }
  }

  for (var i = 0; i < alarms.length; i++) {
    var a = alarms[i]
    var e = s.alarms[a.id]
    var due = nextFire(a, Math.max(e.since, e.skipUntil))
    if (due === 0 || due > now) {
      // A skip that the clock has passed is spent.
      if (e.skipUntil > 0 && e.skipUntil <= now) { e.since = Math.max(e.since, e.skipUntil); e.skipUntil = 0 }
      continue
    }
    if (now - due > cfg.graceMinutes * MINUTE) {
      events.push({ type: "missed", alarm: a, at: due })
      e.since = now
    } else {
      s.ring = {
        alarmId: a.id, label: a.label, time: a.time, sound: a.sound,
        scheduledAt: due, startedAt: now, snoozeUntil: 0, snoozes: 0, stopAt: 0, test: false
      }
      events.push({ type: "ring", ring: normalizeRing(s.ring), resumed: false })
      e.since = due
    }
    e.skipUntil = 0
    if (!isRepeating(a)) used.push(a.id)
  }
  return { state: s, events: events, used: used }
}

function snooze(state, now, settings) {
  if (!state.ring || state.ring.snoozeUntil > 0) return { ok: false, error: "Nothing is ringing.", state: state }
  if (state.ring.test) return dismiss(state)
  var s = cloneState(state)
  s.ring.snoozeUntil = now + settings.snoozeMinutes * MINUTE
  s.ring.snoozes += 1
  return { ok: true, state: s }
}

function dismiss(state) {
  if (!state.ring) return { ok: false, error: "No alarm is ringing or snoozed.", state: state }
  var s = cloneState(state)
  s.ring = null
  return { ok: true, state: s }
}

function testRing(state, now, sound) {
  var s = cloneState(state)
  s.ring = {
    alarmId: "", label: "Test", time: "", sound: sound || "",
    scheduledAt: now, startedAt: now, snoozeUntil: 0, snoozes: 0, stopAt: now + 8 * SECOND, test: true
  }
  return s
}

// Skip the next occurrence of a repeating alarm, or undo the skip.
function toggleSkip(alarm, state, now) {
  if (!alarm.enabled) return { ok: false, error: "That alarm is off.", state: state }
  if (!isRepeating(alarm)) return { ok: false, error: "Only repeating alarms can skip a day; switch this one off instead.", state: state }
  var s = syncState([alarm], state, now)
  var merged = cloneState(state)
  merged.alarms[alarm.id] = s.alarms[alarm.id]
  var e = merged.alarms[alarm.id]
  var t = nextFire(alarm, Math.max(e.since, now))
  if (t === 0) return { ok: false, error: "That alarm has nothing coming up.", state: state }
  var skipped = e.skipUntil >= t
  e.skipUntil = skipped ? 0 : t
  return { ok: true, skipped: !skipped, state: merged }
}

// ------------------------------------------------------------ formatting

function formatClock(time, clock) {
  var c = parseClock(time)
  if (!c.ok) return String(time || "")
  if (clock !== "12h") return c.time
  var h = c.hour % 12
  return (h === 0 ? 12 : h) + ":" + pad2(c.minute) + (c.hour < 12 ? " AM" : " PM")
}

function clockOf(ms, clock) {
  var d = new Date(ms)
  return formatClock(pad2(d.getHours()) + ":" + pad2(d.getMinutes()), clock)
}

// "7h 12m", "45m", "<1m", "1d 3h".
function formatSpan(ms) {
  var m = Math.max(0, Math.floor(ms / MINUTE))
  if (ms > 0 && m === 0) return "<1m"
  var d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60
  if (d > 0) return d + "d" + (h > 0 ? " " + h + "h" : "")
  if (h > 0) return h + "h" + (mm > 0 ? " " + mm + "m" : "")
  return mm + "m"
}

// Bar-sized: "7h12m", "45m".
function formatSpanShort(ms) { return formatSpan(ms).replace(" ", "") }

// "4:59" for a running snooze.
function formatCountdown(ms) {
  var total = Math.max(0, Math.ceil(ms / SECOND))
  var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60
  return (h > 0 ? h + ":" + pad2(m) : String(m)) + ":" + pad2(sec)
}

function startOfDay(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }

function dayWord(at, now) {
  var diff = Math.round((startOfDay(at) - startOfDay(now)) / DAY)
  if (diff === 0) return "today"
  if (diff === 1) return "tomorrow"
  return DAY_SHORT[new Date(at).getDay()]
}

function daysText(days) {
  if (!days || days.length === 0) return "Once"
  var key = days.join(",")
  if (key === EVERY_DAY.join(",")) return "Every day"
  if (key === WEEKDAYS.join(",")) return "Weekdays"
  if (key === WEEKENDS.join(",")) return "Weekends"
  // Monday first, the way people read a week.
  var order = [1, 2, 3, 4, 5, 6, 0]
  return order.filter(function (d) { return days.indexOf(d) !== -1 }).map(function (d) { return DAY_SHORT[d] }).join(" ")
}

function displayName(row) { return row.label || "Alarm" }

// ------------------------------------------------------------- read-outs

// Everything the bar, popup and terminal show, from one call.
function summary(alarms, state, now, settings) {
  var cfg = settings || normalizeSettings({})
  var rows = alarms.map(function (a) {
    var at = upcoming(a, state, now)
    var skipped = isSkipped(a, state, now)
    return {
      id: a.id, time: a.time, at: a.at, clock: formatClock(a.time, cfg.clock), label: a.label,
      days: a.days, daysText: a.at > 0 ? "Once · exact" : daysText(a.days), repeating: isRepeating(a),
      enabled: a.enabled, sound: a.sound, nextAt: at, skipped: skipped,
      nextText: !a.enabled ? "Off"
        : at === 0 ? "Done"
        : (skipped ? "Skipping " + dayWord(scheduled(a, state, now), now) + " · then " : "")
          + dayWord(at, now) + " " + clockOf(at, cfg.clock) + " · in " + formatSpan(at - now)
    }
  })
  rows.sort(function (x, y) {
    var tx = x.at > 0 ? clockOf(x.at, "24h") : x.time, ty = y.at > 0 ? clockOf(y.at, "24h") : y.time
    return tx < ty ? -1 : tx > ty ? 1 : (x.id < y.id ? -1 : 1)
  })

  var next = null
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r.nextAt > 0 && (!next || r.nextAt < next.nextAt)) next = r
  }

  var ring = null
  if (state.ring) {
    var g = state.ring
    var snoozed = g.snoozeUntil > 0
    ring = {
      phase: snoozed ? "snoozed" : "ringing",
      alarmId: g.alarmId, label: g.label, test: g.test, snoozes: g.snoozes,
      clock: g.time ? formatClock(g.time, cfg.clock) : clockOf(g.scheduledAt, cfg.clock),
      remainingMs: snoozed ? Math.max(0, g.snoozeUntil - now) : 0,
      snoozeUntil: g.snoozeUntil, startedAt: g.startedAt
    }
  }

  return {
    now: now,
    alarms: rows,
    next: next ? { id: next.id, label: next.label, at: next.nextAt, clock: clockOf(next.nextAt, cfg.clock),
                   day: dayWord(next.nextAt, now), inMs: next.nextAt - now, inText: formatSpan(next.nextAt - now) } : null,
    ring: ring,
    // Sleep is held off while something will ring: an alarm ahead or a snooze.
    armed: !!next || !!(ring && ring.phase === "snoozed"),
    playing: !!(ring && ring.phase === "ringing")
  }
}

// The bar face: { glyph, detail, pinned, tone, tooltip }. Tones: idle, armed,
// snoozed, ringing. The bar shows the glyph and slides the detail out beside it
// on hover, or keeps it out while pinned (a snooze countdown, a ringing alarm).
function face(sum, settings, vertical) {
  var cfg = settings || normalizeSettings({})
  var ring = sum.ring
  var hint
  if (ring && ring.phase === "ringing") {
    return {
      glyph: GLYPH_BELL, detail: vertical ? "" : (ring.test ? "Test" : ring.clock), pinned: true,
      tone: "ringing",
      tooltip: (ring.label || "Alarm") + (ring.test ? "" : " · " + ring.clock) + "\nMiddle: snooze · Right: dismiss · Left: open"
    }
  }
  if (ring && ring.phase === "snoozed") {
    return {
      glyph: GLYPH_SNOOZE, detail: vertical ? "" : formatCountdown(ring.remainingMs), pinned: true,
      tone: "snoozed",
      tooltip: (ring.label || "Alarm") + " snoozed · rings again in " + formatCountdown(ring.remainingMs)
        + "\nRight: dismiss · Left: open"
    }
  }
  var next = sum.next
  if (next) {
    var body = cfg.barFace === "countdown" ? formatSpanShort(next.inMs) : cfg.barFace === "icon" ? "" : next.clock
    hint = "Left: open"
    var row = null
    for (var i = 0; i < sum.alarms.length; i++) if (sum.alarms[i].id === next.id) row = sum.alarms[i]
    if (row && row.repeating) hint += " · Right: skip " + next.day + "'s"
    return {
      glyph: GLYPH, detail: vertical ? "" : body, pinned: false,
      tone: "armed",
      tooltip: "Next: " + next.day + " " + next.clock + (next.label ? " · " + next.label : "") + "\nin " + next.inText
        + skippedNote(sum) + "\n" + hint
    }
  }
  var anyOff = sum.alarms.length > 0
  return {
    glyph: cfg.hideWhenIdle ? "" : GLYPH, detail: "", pinned: false,
    tone: "idle",
    tooltip: (anyOff ? "All alarms are off" : "No alarms") + "\nLeft: open · or run: rise 7am"
  }
}

function skippedNote(sum) {
  for (var i = 0; i < sum.alarms.length; i++) if (sum.alarms[i].skipped) return "\n" + displayName(sum.alarms[i]) + ": next one skipped"
  return ""
}

// One line for the popup footer.
function statusLine(sum, settings) {
  var cfg = settings || normalizeSettings({})
  if (sum.ring && sum.ring.phase === "ringing") return "Ringing" + (cfg.ringMinutes ? ", stops on its own after " + cfg.ringMinutes + " min" : "")
  if (!sum.armed) return sum.alarms.length === 0 ? "No alarms yet." : "Every alarm is off. Nothing keeps the laptop awake."
  var until = sum.ring && sum.ring.phase === "snoozed" ? "the snooze ends" : sum.next.day + " " + sum.next.clock
  return "Sleep is blocked until " + until + ". It rings over the lock screen too."
}

// ------------------------------------------------------- side effects

function notificationFor(e, settings) {
  var cfg = settings || normalizeSettings({})
  switch (e.type) {
  case "ring":
    var r = e.ring
    return {
      title: r.test ? "Rise · test" : (r.label || "Alarm") + " · " + formatClock(r.time, cfg.clock),
      body: r.test ? "Close this to stop it." : "Click to snooze " + cfg.snoozeMinutes + " min · close to stop.",
      urgency: "critical", glyph: GLYPH_BELL, expireMs: 0, ring: true
    }
  case "missed":
    return {
      title: "Missed alarm · " + formatClock(e.alarm.time, cfg.clock),
      body: (e.alarm.label ? e.alarm.label + ". " : "") + "It was due " + clockOf(e.at, cfg.clock) + " while the computer was asleep or off.",
      urgency: "normal", glyph: GLYPH_OFF, expireMs: 0, ring: false
    }
  case "unanswered":
    return {
      title: (e.ring.label || "Alarm") + " stopped",
      body: "It rang for " + cfg.ringMinutes + " min with no answer.",
      urgency: "normal", glyph: GLYPH_OFF, expireMs: 0, ring: false
    }
  }
  return null
}

// The Notify call, straight over D-Bus like omarchy-notification-send does,
// plus the one thing that script can't send: a "default" action, so a click
// is told apart from a close. The ringing toast goes out as omarchy-action,
// Omarchy's identity for toasts the user has to act on: those get through Do
// Not Disturb, and an alarm must. Prints "u <id>".
function notifyCommand(note) {
  var hints = [["urgency", "y", note.urgency === "critical" ? "2" : note.urgency === "low" ? "0" : "1"],
               ["omarchy-glyph", "s", note.glyph]]
  var args = ["busctl", "--user", "--", "call", "org.freedesktop.Notifications", "/org/freedesktop/Notifications",
              "org.freedesktop.Notifications", "Notify", "susssasa{sv}i",
              note.ring ? "omarchy-action" : "Rise", "0", "", note.title, note.body || ""]
  if (note.ring) args.push("2", "default", "Snooze")
  else args.push("0")
  args.push(String(hints.length))
  for (var i = 0; i < hints.length; i++) args.push(hints[i][0], hints[i][1], hints[i][2])
  args.push(String(note.expireMs > 0 ? note.expireMs : note.ring ? 0 : -1))
  return args
}

function parseNotifyId(text) {
  var m = /^u (\d+)/.exec(String(text || "").trim())
  return m ? Number(m[1]) : 0
}

// One line of `gdbus monitor` on the notification server.
function parseNoteSignal(line) {
  var m = /\.NotificationClosed \(uint32 (\d+), uint32 (\d+)\)/.exec(line)
  if (m) return { type: "closed", id: Number(m[1]), reason: Number(m[2]) }
  m = /\.ActionInvoked \(uint32 (\d+), '([^']*)'\)/.exec(line)
  if (m) return { type: "action", id: Number(m[1]), action: m[2] }
  return null
}

// What a signal about the ringing toast means. A click arrives as the
// "default" action and then a close; the click snoozes, so by the time the
// close comes nothing is ringing and it is ignored. A close on its own
// (reason 2: the user dismissed it) dismisses the alarm. Expiry (1) and
// closes Rise asked for (3) mean nothing.
function noteReaction(sig, noteId, state) {
  if (!sig || !noteId || sig.id !== noteId) return ""
  var r = state && state.ring
  if (!r || r.snoozeUntil > 0) return ""
  if (sig.type === "action") return sig.action === "default" ? "snooze" : ""
  return sig.type === "closed" && sig.reason === 2 ? "dismiss" : ""
}

// --------------------------------------------------------------- sounds
//
// An alarm's sound is a reference:
//   ""               the default (the `sound` setting, else the twin bell)
//   builtin/<file>   bundled with Rise, in <plugin>/sounds/
//   user/<file>      the user's own, copied into ~/.config/rise/sounds/ when
//                    picked, so deleting or moving the original breaks nothing
//   anything else    a path, folder (played as a playlist) or URL, as typed

var BUILTIN_SOUNDS = [
  { value: "builtin/bell.oga", label: "Twin bell" },
  { value: "builtin/digital.oga", label: "Digital beeps" },
  { value: "builtin/chimes.oga", label: "Morning chimes" },
  { value: "builtin/clock-radio.oga", label: "6 AM clock radio" }
]
var DEFAULT_ALARM_SOUND = "builtin/bell.oga"
var AUDIO_EXTENSIONS = ["mp3", "ogg", "oga", "opus", "flac", "wav", "m4a", "aac", "webm", "mka"]

function soundFor(ring, settings) {
  return (ring && ring.sound) || (settings && settings.sound) || DEFAULT_ALARM_SOUND
}

function resolveSound(ref, pluginDir, configDir, home) {
  var r = String(ref || "").trim() || DEFAULT_ALARM_SOUND
  if (r.indexOf("builtin/") === 0) return pluginDir + "/sounds/" + r.slice(8)
  if (r.indexOf("user/") === 0) return configDir + "/sounds/" + r.slice(5)
  if (r === "~" || r.indexOf("~/") === 0) return home + r.slice(1)
  return r
}

function isAudioFile(name) {
  var m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""))
  return !!m && AUDIO_EXTENSIONS.indexOf(m[1].toLowerCase()) !== -1
}

function soundLabel(ref) {
  var r = String(ref || "").trim()
  if (!r) return "Default"
  for (var i = 0; i < BUILTIN_SOUNDS.length; i++) if (BUILTIN_SOUNDS[i].value === r) return BUILTIN_SOUNDS[i].label
  var url = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(r)
  if (url) return url[1]
  var base = r.replace(/\/+$/, "").replace(/^.*\//, "")
  return base.replace(/\.[A-Za-z0-9]+$/, "") || r
}

// Dropdown rows: the default, the bundled sounds, the user's copied files,
// and whatever the alarm uses now if it is none of those (a hand-typed path).
function soundOptions(userFiles, current, defaultRef) {
  var out = [{ value: "", label: "Default · " + soundLabel(defaultRef || DEFAULT_ALARM_SOUND) }]
  var i
  for (i = 0; i < BUILTIN_SOUNDS.length; i++) out.push(BUILTIN_SOUNDS[i])
  var files = (userFiles || []).filter(isAudioFile).slice().sort()
  for (i = 0; i < files.length; i++) out.push({ value: "user/" + files[i], label: soundLabel(files[i]) })
  var cur = String(current || "").trim()
  if (cur && !out.some(function (o) { return o.value === cur })) out.push({ value: cur, label: soundLabel(cur) })
  return out
}

// Copies a picked file into the user's sound folder and prints its
// reference. The same file picked twice is reused; a different file with a
// taken name gets "-2", "-3". The copy is staged in a fresh mktemp file and
// published with link(2), which never follows or replaces an existing entry,
// so a symlink or a concurrent import can't redirect or clobber anything.
var MAX_SOUND_BYTES = 256 * 1024 * 1024
var IMPORT_SCRIPT = [
  'src=$1; dir=$2; max=$3',
  '[ -f "$src" ] || { echo "Not a file: $src" >&2; exit 1; }',
  'size=$(stat -L -c %s -- "$src") || exit 1',
  '[ "$size" -le "$max" ] || { echo "Larger than $((max / 1048576)) MB: $src" >&2; exit 1; }',
  'mkdir -p -- "$dir" || exit 1',
  'tmp=$(mktemp -- "$dir/.import.XXXXXXXX") || exit 1',
  'trap \'rm -f -- "$tmp"\' EXIT',
  'head -c "$((max + 1))" -- "$src" > "$tmp" || exit 1',
  '[ "$(stat -c %s -- "$tmp")" -le "$max" ] || { echo "Larger than $((max / 1048576)) MB: $src" >&2; exit 1; }',
  'base=${src##*/}; stem=${base%.*}; [ -n "$stem" ] || stem=$base; ext=${base#"$stem"}',
  'name=$base; i=2',
  'while :; do',
  '  dest=$dir/$name',
  '  ln -T -- "$tmp" "$dest" 2>/dev/null && break',
  '  [ -e "$dest" ] || [ -L "$dest" ] || { echo "Could not save $dest" >&2; exit 1; }',
  '  [ -f "$dest" ] && [ ! -L "$dest" ] && cmp -s -- "$tmp" "$dest" && break',
  '  [ "$i" -le 999 ] || { echo "Too many files named $base" >&2; exit 1; }',
  '  name="$stem-$i$ext"; i=$((i + 1))',
  'done',
  'printf "user/%s\\n" "$name"'
].join("\n")

function importSoundCommand(src, configDir) {
  return ["bash", "-c", IMPORT_SCRIPT, "rise-import", src, configDir + "/sounds", String(MAX_SOUND_BYTES)]
}

// The command that makes noise while ringing. mpv plays files, folders,
// playlists and URLs; the bundled script fades the volume in. Without mpv,
// pw-play repeats the sound (the service restarts it when it ends).
function playerCommand(sound, settings, scriptPath, hasMpv) {
  if (settings.ringCommand) return ["bash", "-lc", settings.ringCommand]
  if (hasMpv) {
    return ["mpv", "--no-video", "--no-terminal", "--really-quiet", "--loop-playlist=inf",
            "--volume=0", "--script=" + scriptPath,
            "--script-opts=rise-seconds=" + settings.fadeSeconds + ",rise-target=" + settings.volume,
            "--", sound]
  }
  return ["pw-play", "--volume=" + (Math.min(100, settings.volume) / 100).toFixed(2), sound]
}

// `wpctl get-volume` prints "Volume: 0.40" or "Volume: 0.40 [MUTED]".
function parseWpctl(text) {
  var m = /Volume:\s*([0-9.]+)(\s*\[MUTED\])?/.exec(String(text || ""))
  if (!m) return null
  return { level: Number(m[1]), muted: !!m[2] }
}

// What to run so the alarm is audible: unmute, and raise to minVolume if lower.
function volumeBoostArgs(current, settings) {
  if (!current || settings.minVolume <= 0) return []
  var cmds = []
  if (current.muted) cmds.push(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "0"])
  var min = settings.minVolume / 100
  if (current.level < min) cmds.push(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", min.toFixed(2)])
  return cmds
}

function volumeRestoreArgs(saved) {
  if (!saved) return []
  return [["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", Number(saved.level).toFixed(2)],
          ["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", saved.muted ? "1" : "0"]]
}

if (typeof module !== "undefined") {
  module.exports = {
    SECOND: SECOND, MINUTE: MINUTE, HOUR: HOUR, DAY: DAY, DEFAULTS: DEFAULTS, DEFAULT_SOUND: DEFAULT_SOUND,
    GLYPH: GLYPH, GLYPH_SNOOZE: GLYPH_SNOOZE, GLYPH_OFF: GLYPH_OFF, GLYPH_BELL: GLYPH_BELL,
    normalizeSettings: normalizeSettings, parseClock: parseClock, parseOffset: parseOffset, parseDays: parseDays,
    parseQuickAdd: parseQuickAdd, cleanLabel: cleanLabel, newId: newId, normalizeAlarm: normalizeAlarm,
    parseAlarms: parseAlarms, serializeAlarms: serializeAlarms, createAlarm: createAlarm, editAlarm: editAlarm,
    isRepeating: isRepeating, nextFire: nextFire, emptyState: emptyState, parseState: parseState,
    serializeState: serializeState, syncState: syncState, upcoming: upcoming, isSkipped: isSkipped, tick: tick,
    snooze: snooze, dismiss: dismiss, testRing: testRing, toggleSkip: toggleSkip, formatClock: formatClock,
    clockOf: clockOf, formatSpan: formatSpan, formatCountdown: formatCountdown, dayWord: dayWord, daysText: daysText,
    summary: summary, face: face, statusLine: statusLine, notificationFor: notificationFor, soundFor: soundFor,
    notifyCommand: notifyCommand,
    BUILTIN_SOUNDS: BUILTIN_SOUNDS, DEFAULT_ALARM_SOUND: DEFAULT_ALARM_SOUND, AUDIO_EXTENSIONS: AUDIO_EXTENSIONS,
    resolveSound: resolveSound, isAudioFile: isAudioFile, soundLabel: soundLabel, soundOptions: soundOptions,
    importSoundCommand: importSoundCommand, MAX_SOUND_BYTES: MAX_SOUND_BYTES, parseNotifyId: parseNotifyId, parseNoteSignal: parseNoteSignal, noteReaction: noteReaction,
    playerCommand: playerCommand, parseWpctl: parseWpctl, volumeBoostArgs: volumeBoostArgs,
    volumeRestoreArgs: volumeRestoreArgs
  }
}
