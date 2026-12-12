pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import "../Model.js" as Model

// Stand-in for Service.qml when the bar cannot hand a widget its service.
// Omarchy gives widgets under a replacement bar (a cloned omarchy.bar, for
// one) a facade without serviceFor(), by design. The widget then talks to
// the service through the plugin's IPC target, the same door the terminal
// client uses. Same surface as Service.qml, read by BarWidget.qml.
Item {
  id: remote

  property string target: "io.github.markplusgood.rise"
  property string omarchyPath: Quickshell.env("OMARCHY_PATH") || "/usr/share/omarchy"
  readonly property string bin: remote.omarchyPath + "/bin/omarchy-shell"

  property var widgetSettings: ({})
  readonly property var settings: Model.normalizeSettings(remote.widgetSettings)

  property var summary: Model.summary([], Model.emptyState(), Date.now(), remote.settings)
  property string status: ""
  property string configError: ""
  property string alarmsPath: ""
  property bool reachable: false

  function applySettings(next) {
    var key = JSON.stringify(next || {})
    if (key === JSON.stringify(remote.widgetSettings)) return
    remote.widgetSettings = next || {}
    remote.send(["applySettings", key])
  }

  function registerWidget(widget) {}
  function unregisterWidget(widget) {}
  function refresh() { remote.poll() }

  function send(args) {
    Quickshell.execDetached([remote.bin, "-q", remote.target].concat(args))
    refreshSoon.restart()
  }

  // Validate here so the popup can show a parse error without a round trip.
  function add(input) {
    var check = Model.createAlarm(input || {}, Date.now(), [])
    if (!check.ok) return check
    remote.send(["add", JSON.stringify(input || {})])
    return { ok: true }
  }

  function update(id, patch) {
    var p = {}
    for (var k in patch) p[k] = patch[k]
    p.id = id
    remote.send(["update", JSON.stringify(p)])
    return { ok: true }
  }

  function remove(id) { remote.send(["remove", String(id)]); return { ok: true } }
  function setEnabled(id, value) { remote.send([value ? "enable" : "disable", String(id)]); return { ok: true } }
  function toggle(id) { remote.send(["toggle", String(id)]); return { ok: true } }
  function skip(id) { remote.send(["skip", String(id || "")]); return { ok: true } }
  function snooze() { remote.send(["snooze"]); return { ok: true } }
  function dismiss() { remote.send(["dismiss"]); return { ok: true } }
  function test(sound) { remote.send(["test", String(sound || "")]); return { ok: true } }

  Process {
    id: statusProc
    command: [remote.bin, remote.target, "status"]
    stdout: StdioCollector {
      onStreamFinished: {
        var s = null
        try { s = JSON.parse(String(text || "")) } catch (e) {}
        remote.reachable = !!s && Array.isArray(s.alarms)
        if (!remote.reachable) return
        remote.summary = s
        remote.status = s.status || ""
        remote.configError = s.configError || ""
        remote.alarmsPath = s.alarmsPath || ""
      }
    }
  }

  function poll() { if (!statusProc.running) statusProc.running = true }

  // Every second while something is ringing or snoozed (the face counts
  // down), otherwise every few seconds so an alarm set from the terminal
  // shows up promptly.
  Timer {
    interval: remote.summary.ring ? 1000 : 3000
    repeat: true
    running: true
    triggeredOnStart: true
    onTriggered: remote.poll()
  }

  Timer {
    id: refreshSoon
    interval: 150
    onTriggered: remote.poll()
  }
}
