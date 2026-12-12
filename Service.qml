pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// The one alarm clock. Every bar (one per monitor) shows this service, the
// terminal client talks to its IPC target, and only this object changes an
// alarm or makes noise. Alarms live in ~/.config/rise/alarms.json (yours to
// edit by hand); what the clock has done with them lives in
// ~/.local/state/rise/state.json, so a restart or a suspend resumes exactly
// where it was.
Item {
  id: root

  property string omarchyPath: ""
  property var shell: null
  property var manifest: null

  readonly property string pluginId: (root.manifest && root.manifest.id) || "io.github.markplusgood.rise"
  readonly property string pluginDir: String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "").replace(/\/$/, "")
  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string configDir: (Quickshell.env("XDG_CONFIG_HOME") || (root.home + "/.config")) + "/rise"
  readonly property string stateDir: (Quickshell.env("XDG_STATE_HOME") || (root.home + "/.local/state")) + "/rise"
  readonly property string alarmsPath: root.configDir + "/alarms.json"
  readonly property string fadeScript: root.pluginDir + "/mpv/rise-fade.lua"

  property var settings: Model.normalizeSettings({})
  property string settingsKey: ""

  property var alarms: []
  property bool alarmsLoaded: false
  property string configError: ""
  property var state: Model.emptyState()
  property bool stateLoaded: false
  readonly property bool ready: root.alarmsLoaded && root.stateLoaded
  property double nowMs: Date.now()

  readonly property var summary: Model.summary(root.alarms, root.state, root.nowMs, root.settings)
  readonly property bool armed: root.ready && root.summary.armed
  readonly property bool playing: root.ready && root.summary.playing
  readonly property string status: Model.statusLine(root.summary, root.settings)

  function resolvedOmarchyPath() {
    return root.omarchyPath !== "" ? root.omarchyPath : (Quickshell.env("OMARCHY_PATH") || "/usr/share/omarchy")
  }

  function omarchyBin(name) { return root.resolvedOmarchyPath() + "/bin/" + name }

  // ------------------------------------------------------------ settings

  // Each per-monitor widget pushes the same inline settings; only real
  // changes count.
  function applySettings(next) {
    var key = JSON.stringify(next || {})
    if (key === root.settingsKey) return
    root.settingsKey = key
    root.settings = Model.normalizeSettings(next || {})
  }

  // Remote widgets (components/RemoteService.qml) call these; here the data
  // is always current.
  function registerWidget(widget) {}
  function unregisterWidget(widget) {}
  function refresh() { root.step() }

  // ------------------------------------------------------------- the clock

  function setState(next) {
    var text = Model.serializeState(next)
    root.state = next
    if (root.stateLoaded && text !== root.lastStateText) {
      root.lastStateText = text
      stateFile.setText(text)
    }
  }
  property string lastStateText: ""

  function step() {
    if (!root.ready) return
    var now = Date.now()
    root.nowMs = now
    var out = Model.tick(root.alarms, root.state, now, root.settings)
    root.setState(out.state)
    if (out.used.length > 0) {
      // A one-shot is used up: switch it off, keep it in the list to reuse.
      root.writeAlarms(root.alarms.map(function (a) {
        return out.used.indexOf(a.id) === -1 ? a : Model.editAlarm(a, { enabled: false }).alarm
      }))
    }
    for (var i = 0; i < out.events.length; i++) root.handleEvent(out.events[i])
  }

  Timer {
    interval: 1000
    repeat: true
    running: root.ready
    triggeredOnStart: true
    onTriggered: root.step()
  }

  function handleEvent(e) {
    // Light the screens (they may be blanked or locked); the lock itself
    // stays, and the sound plays over it.
    if (e.type === "ring") Quickshell.execDetached(["bash", "-c", root.omarchyBin("omarchy-system-wake") + " >/dev/null 2>&1"])
    root.notify(e)
  }

  // -------------------------------------------------------- notifications

  property string shownTitle: ""
  // The ringing toast's id at the notification server. 0 once Rise lets go
  // of it (snoozed, dismissed elsewhere), so the close that follows is not
  // taken for the user's.
  property int ringNoteId: 0

  function notify(e) {
    if (!root.settings.notifications) return
    var note = Model.notificationFor(e, root.settings)
    if (!note) return
    if (note.ring) {
      root.ringNoteId = 0
      root.shownTitle = note.title
      ringNoteSender.command = Model.notifyCommand(note)
      ringNoteSender.running = true
    } else {
      Quickshell.execDetached(Model.notifyCommand(note))
    }
  }

  function dismissNotification() {
    root.ringNoteId = 0
    if (root.shownTitle === "") return
    Quickshell.execDetached([root.omarchyBin("omarchy-shell"), "-q", "notifications", "dismiss", root.shownTitle])
    root.shownTitle = ""
  }

  Process {
    id: ringNoteSender
    stdout: StdioCollector { onStreamFinished: root.ringNoteId = Model.parseNotifyId(text) }
  }

  // Closing the ringing toast dismisses the alarm; clicking it snoozes.
  Process {
    id: noteMonitor
    command: ["gdbus", "monitor", "--session", "--dest", "org.freedesktop.Notifications",
              "--object-path", "/org/freedesktop/Notifications"]
    running: root.ready
    stdout: SplitParser {
      onRead: function (line) {
        var act = Model.noteReaction(Model.parseNoteSignal(line), root.ringNoteId, root.state)
        if (act === "snooze") root.snooze()
        else if (act === "dismiss") root.dismiss()
      }
    }
    onExited: noteMonitorRestart.start()
  }

  Timer {
    id: noteMonitorRestart
    interval: 3000
    onTriggered: if (root.ready) noteMonitor.running = true
  }

  // After a shell restart mid-ring the old toast is a restored copy with no
  // live id, so closing it would reach nobody. Replace it with a live one
  // (called once ready, from onReadyChanged).
  function renotify() {
    var r = root.state.ring
    if (!r || r.snoozeUntil > 0 || !root.settings.notifications) return
    var note = Model.notificationFor({ type: "ring", ring: r }, root.settings)
    staleNoteDismiss.command = [root.omarchyBin("omarchy-shell"), "-q", "notifications", "dismiss", note.title]
    staleNoteDismiss.running = true
  }

  Process {
    id: staleNoteDismiss
    onExited: {
      var r = root.state.ring
      if (r && r.snoozeUntil === 0) root.notify({ type: "ring", ring: r })
    }
  }

  // ---------------------------------------------------------------- sound

  property bool hasMpv: false
  property bool usingFallback: false

  Process {
    id: mpvProbe
    command: ["bash", "-c", "command -v mpv >/dev/null && echo yes || echo no"]
    running: true
    stdout: StdioCollector { onStreamFinished: root.hasMpv = String(text).trim() === "yes" }
  }

  onPlayingChanged: {
    if (root.playing) root.startRinging()
    else root.stopRinging()
  }

  function startRinging() {
    root.usingFallback = false
    root.launchPlayer()
    if (root.settings.minVolume > 0 && !root.state.volume) volumeProbe.running = true
  }

  function launchPlayer() {
    var ring = root.state.ring
    if (!ring) return
    var sound = root.usingFallback ? Model.DEFAULT_SOUND : Model.resolveSound(Model.soundFor(ring, root.settings), root.pluginDir, root.configDir, root.home)
    var cfg = root.settings
    if (root.usingFallback) {
      var plain = {}
      for (var k in cfg) plain[k] = cfg[k]
      plain.ringCommand = ""
      cfg = plain
    }
    player.command = Model.playerCommand(sound, cfg, root.fadeScript, root.hasMpv && !root.usingFallback)
    player.environment = { RISE_LABEL: ring.label || "", RISE_TIME: ring.time || "", RISE_SOUND: sound }
    player.running = true
  }

  function stopRinging() {
    player.running = false
    restartPlayer.stop()
    root.dismissNotification()
    if (root.state.volume) {
      var cmds = Model.volumeRestoreArgs(root.state.volume)
      for (var i = 0; i < cmds.length; i++) Quickshell.execDetached(cmds[i])
      var next = Model.parseState(Model.serializeState(root.state))
      next.volume = null
      root.setState(next)
    }
  }

  // mpv loops forever, so an exit while ringing means the sound could not
  // be played (a moved file, a dead URL). Fall back to the system alarm
  // sound rather than ring silently. pw-play plays once; go again.
  // A ringCommand may legitimately exit at once ("spotify play").
  Process {
    id: player
    onExited: function (exitCode) {
      if (!root.playing) return
      var custom = root.settings.ringCommand !== "" && !root.usingFallback
      if (custom && exitCode === 0) return
      if (!root.usingFallback && (custom || root.hasMpv)) root.usingFallback = true
      restartPlayer.restart()
    }
  }

  Timer {
    id: restartPlayer
    interval: 400
    onTriggered: if (root.playing) root.launchPlayer()
  }

  Process {
    id: volumeProbe
    command: ["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"]
    stdout: StdioCollector {
      onStreamFinished: {
        var cur = Model.parseWpctl(text)
        if (!cur || !root.playing || root.state.volume) return
        var cmds = Model.volumeBoostArgs(cur, root.settings)
        if (cmds.length === 0) return
        var next = Model.parseState(Model.serializeState(root.state))
        next.volume = cur
        root.setState(next)
        for (var i = 0; i < cmds.length; i++) Quickshell.execDetached(cmds[i])
      }
    }
  }

  // ------------------------------------------------- staying awake

  // logind holds off suspend while this process lives. Lid-close still
  // suspends unless logind's LidSwitchIgnoreInhibited=no (see README).
  Process {
    id: sleepInhibitor
    running: root.armed
    command: ["systemd-inhibit", "--what=sleep", "--who=Rise", "--why=An alarm is set", "--mode=block", "sleep", "infinity"]
  }

  onReadyChanged: if (root.ready) Qt.callLater(root.renotify)

  // --------------------------------------------------------------- alarms

  function writeAlarms(list) {
    root.alarms = list
    // A file that doesn't parse is the user's work in progress: keep the
    // change in memory (a used-up one-shot switching off) and leave it alone.
    if (root.configError) return
    alarmsFile.setText(Model.serializeAlarms(list))
  }

  function loadAlarms(text) {
    var parsed = Model.parseAlarms(text)
    if (!parsed.ok) {
      // Keep ringing what we had; refuse to write over the user's file.
      root.configError = parsed.error
      root.alarmsLoaded = true
      return
    }
    root.configError = ""
    root.alarms = parsed.alarms
    root.alarmsLoaded = true
    root.step()
  }

  function guard() {
    if (!root.ready) return { ok: false, error: "Rise is still starting." }
    if (root.configError) return { ok: false, error: root.configError.replace(/\.?$/, ".") + " Fix " + root.alarmsPath + " first." }
    return null
  }

  function indexOf(id) {
    for (var i = 0; i < root.alarms.length; i++) if (root.alarms[i].id === id) return i
    return -1
  }

  function rowFor(id) {
    var rows = root.summary.alarms
    for (var i = 0; i < rows.length; i++) if (rows[i].id === id) return rows[i]
    return null
  }

  function add(input) {
    var g = root.guard()
    if (g) return g
    var out = Model.createAlarm(input || {}, Date.now(), root.alarms.map(function (a) { return a.id }))
    if (!out.ok) return out
    var list = root.alarms.slice()
    list.push(out.alarm)
    root.writeAlarms(list)
    root.step()
    return { ok: true, id: out.alarm.id, alarm: root.rowFor(out.alarm.id) }
  }

  function update(id, patch) {
    var g = root.guard()
    if (g) return g
    var i = root.indexOf(id)
    if (i === -1) return { ok: false, error: "No alarm " + id + "." }
    var out = Model.editAlarm(root.alarms[i], patch || {})
    if (!out.ok) return out
    var list = root.alarms.slice()
    list[i] = out.alarm
    root.writeAlarms(list)
    root.step()
    return { ok: true, id: id, alarm: root.rowFor(id) }
  }

  function remove(id) {
    var g = root.guard()
    if (g) return g
    var i = root.indexOf(id)
    if (i === -1) return { ok: false, error: "No alarm " + id + "." }
    var list = root.alarms.slice()
    list.splice(i, 1)
    root.writeAlarms(list)
    root.step()
    return { ok: true, id: id }
  }

  function setEnabled(id, value) { return root.update(id, { enabled: !!value }) }

  function toggle(id) {
    var i = root.indexOf(id)
    if (i === -1) return { ok: false, error: "No alarm " + id + "." }
    return root.setEnabled(id, !root.alarms[i].enabled)
  }

  // Empty id: the next alarm to ring.
  function skip(id) {
    var g = root.guard()
    if (g) return g
    var target = id || (root.summary.next ? root.summary.next.id : "")
    var i = root.indexOf(target)
    if (i === -1) return { ok: false, error: id ? "No alarm " + id + "." : "No alarm is coming up." }
    var out = Model.toggleSkip(root.alarms[i], root.state, Date.now())
    if (!out.ok) return out
    root.setState(out.state)
    root.step()
    return { ok: true, id: target, skipped: out.skipped, alarm: root.rowFor(target) }
  }

  function snooze() {
    var out = Model.snooze(root.state, Date.now(), root.settings)
    if (!out.ok) return out
    root.setState(out.state)
    root.step()
    return { ok: true, until: root.state.ring ? root.state.ring.snoozeUntil : 0 }
  }

  function dismiss() {
    var out = Model.dismiss(root.state)
    if (!out.ok) return out
    root.setState(out.state)
    root.step()
    return { ok: true }
  }

  // Rings for a few seconds with a sound (default: the configured one).
  function test(sound) {
    if (!root.ready) return { ok: false, error: "Rise is still starting." }
    if (root.state.ring && !root.state.ring.test) return { ok: false, error: "An alarm is ringing or snoozed. Dismiss it first." }
    // A second test while one plays restarts the sound: `playing` stays true,
    // so onPlayingChanged would not.
    var again = root.playing
    root.setState(Model.testRing(root.state, Date.now(), String(sound || "")))
    if (again) { player.running = false; root.startRinging() }
    root.step()
    return { ok: true }
  }

  function statusJson() {
    var out = {}
    for (var k in root.summary) out[k] = root.summary[k]
    out.status = root.status
    out.configError = root.configError
    out.alarmsPath = root.alarmsPath
    out.face = Model.face(root.summary, root.settings, false)
    out.settings = root.settings
    return out
  }

  // --------------------------------------------------------------- files

  Process {
    id: mkDirs
    command: ["mkdir", "-p", root.stateDir, root.configDir]
    running: true
    onExited: {
      stateFile.path = root.stateDir + "/state.json"
      alarmsFile.path = root.alarmsPath
    }
  }

  FileView {
    id: stateFile
    printErrors: false
    atomicWrites: true
    onLoaded: {
      root.state = Model.parseState(text())
      root.lastStateText = Model.serializeState(root.state)
      root.stateLoaded = true
      root.step()
    }
    onLoadFailed: {
      if (!stateFile.path) return
      root.stateLoaded = true
      root.step()
    }
  }

  // Hand edits apply live. A first start writes an empty list, so the file
  // is there to find and edit.
  FileView {
    id: alarmsFile
    printErrors: false
    atomicWrites: true
    watchChanges: true
    onFileChanged: alarmsFile.reload()
    onLoaded: root.loadAlarms(text())
    onLoadFailed: {
      if (!alarmsFile.path) return
      if (!root.alarmsLoaded) root.writeAlarms([])
      root.alarmsLoaded = true
      root.step()
    }
  }

  // ----------------------------------------------------------------- IPC

  function reply(obj) { return JSON.stringify(obj) }

  function parsePayload(text) {
    var raw = String(text || "").trim()
    if (raw === "") return {}
    if (raw.charAt(0) !== "{") return { text: raw }
    try { return JSON.parse(raw) } catch (e) { return null }
  }

  IpcHandler {
    target: "io.github.markplusgood.rise"

    function ping(): string { return "ok" }
    function status(): string { return root.reply(root.statusJson()) }
    // Widgets under a replacement bar have no service handle and push their
    // inline settings this way instead.
    function applySettings(json: string): string {
      try { root.applySettings(JSON.parse(String(json || "{}"))) } catch (e) { return root.reply({ ok: false, error: "Settings are not valid JSON." }) }
      return root.reply({ ok: true })
    }
    // A quick-add line ("6:45 weekdays Gym") or JSON {text|time, days, label, sound}.
    function add(payload: string): string {
      var p = root.parsePayload(payload)
      if (p === null) return root.reply({ ok: false, error: "Payload is not valid JSON." })
      return root.reply(root.add(p))
    }
    // JSON {id, time?, days?, label?, sound?, enabled?}.
    function update(payload: string): string {
      var p = root.parsePayload(payload)
      if (!p || !p.id) return root.reply({ ok: false, error: "Payload needs an id." })
      return root.reply(root.update(String(p.id), p))
    }
    function remove(id: string): string { return root.reply(root.remove(id)) }
    function enable(id: string): string { return root.reply(root.setEnabled(id, true)) }
    function disable(id: string): string { return root.reply(root.setEnabled(id, false)) }
    function toggle(id: string): string { return root.reply(root.toggle(id)) }
    function skip(id: string): string { return root.reply(root.skip(id)) }
    function snooze(): string { return root.reply(root.snooze()) }
    function dismiss(): string { return root.reply(root.dismiss()) }
    function test(sound: string): string { return root.reply(root.test(sound)) }
    function reload(): string { alarmsFile.reload(); return root.reply({ ok: true }) }
  }
}
