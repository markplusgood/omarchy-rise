pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "components"

// Bar face and popup. Every monitor gets its own copy; all of them show the
// one service, so nothing here keeps time.
Panel {
  id: root
  moduleName: "io.github.markplusgood.rise"
  manageIpc: false

  // serviceFor() is a plain call, not a binding, so poll until it answers.
  // Under a replacement bar it never will (Omarchy withholds services there
  // by design); after a short wait the widget falls back to IPC.
  property var localService: null
  property bool useRemote: false
  readonly property var service: root.localService ? root.localService : (remoteLoader.item ? remoteLoader.item : null)
  property bool settingsArrived: false

  property string editingId: ""
  property string deleteArmedId: ""
  property int cursorIndex: -1
  property string addError: ""
  property bool editorFocus: false

  // Sounds: the add form's pick, the user's copied files, and a file picked
  // with + on its way to the alarm (or "add") that asked for it.
  property string addSound: ""
  property var userSounds: []
  property var pendingPick: null
  property string pickTarget: ""
  property bool resumeAfterPick: false
  readonly property string home: Quickshell.env("HOME") || ""
  readonly property string configDir: (Quickshell.env("XDG_CONFIG_HOME") || (root.home + "/.config")) + "/rise"
  readonly property string omarchyPath: Quickshell.env("OMARCHY_PATH") || "/usr/share/omarchy"

  readonly property var cfg: root.service ? root.service.settings : Model.normalizeSettings({})
  readonly property var summary: root.service ? root.service.summary : Model.summary([], Model.emptyState(), Date.now(), root.cfg)
  readonly property var rows: root.summary.alarms || []
  // The summary is rebuilt every second; a Repeater over it would rebuild
  // each row (and lose an open editor) just as often. Rows are keyed by id
  // and read their data live instead.
  property var rowIds: []
  onRowsChanged: {
    var ids = root.rows.map(function (r) { return r.id })
    if (ids.join("\n") !== root.rowIds.join("\n")) root.rowIds = ids
  }
  readonly property var ring: root.summary.ring
  readonly property var next: root.summary.next
  readonly property bool vertical: !!(root.bar && root.bar.vertical)
  readonly property var face: Model.face(root.summary, root.cfg, root.vertical)

  readonly property string screenName: root.QsWindow.window && root.QsWindow.window.screen ? root.QsWindow.window.screen.name : ""
  readonly property bool onFocusedScreen: Hyprland.focusedMonitor && root.screenName !== ""
    ? Hyprland.focusedMonitor.name === root.screenName : false

  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color accent: Commons.Color.accent
  readonly property color urgent: Commons.Color.urgent
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  function toneColor(tone) {
    switch (tone) {
    case "ringing": return root.urgent
    case "snoozed": return root.accent
    }
    return root.bar ? root.bar.barForeground : root.foreground
  }

  visible: root.face.glyph !== ""
  implicitWidth: root.visible ? button.implicitWidth : 0
  implicitHeight: button.implicitHeight

  function resolveService() {
    if (root.localService || !root.bar || !root.bar.shell) return
    var shell = root.bar.shell
    var found = typeof shell.serviceFor === "function" ? shell.serviceFor(root.moduleName) : null
    if (!found) return
    root.localService = found
    root.useRemote = false
    root.attachService()
  }

  // The bar builds a widget before handing it settings; pushing the empty
  // placeholder first would briefly reset every option.
  function attachService() {
    if (!root.service) return
    if (root.settingsArrived) root.service.applySettings(root.settings)
    root.service.registerWidget(root)
  }

  onServiceChanged: root.attachService()
  onBarChanged: root.resolveService()
  onSettingsChanged: {
    root.settingsArrived = true
    root.attachService()
  }
  Component.onCompleted: root.resolveService()
  Component.onDestruction: if (root.service) root.service.unregisterWidget(root)

  Timer {
    interval: 250
    repeat: true
    running: root.localService === null
    triggeredOnStart: true
    onTriggered: root.resolveService()
  }

  Timer {
    interval: 2000
    running: root.localService === null && !root.useRemote
    onTriggered: if (!root.localService) root.useRemote = true
  }

  Loader {
    id: remoteLoader
    active: root.useRemote && !root.localService
    sourceComponent: RemoteService {}
  }

  // Keybindings and `rise open` reach the popup here. One copy exists per
  // monitor; only the focused monitor's copy answers.
  IpcHandler {
    target: "io.github.markplusgood.rise.popup"
    enabled: root.onFocusedScreen || !Hyprland.focusedMonitor

    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
  }

  onOpenedChanged: if (opened) {
    if (root.service) root.service.refresh()
    soundLister.running = true
    // Back from the file chooser: keep the open editor and the add form.
    if (root.resumeAfterPick) {
      root.resumeAfterPick = false
    } else {
      root.cursorIndex = -1
      root.editingId = ""
      root.deleteArmedId = ""
      root.addError = ""
    }
    Qt.callLater(function () { keyCatcher.forceActiveFocus() })
  }

  // ---------------------------------------------------------------- sounds

  Process {
    id: soundLister
    command: ["bash", "-c", 'ls -1 -- "$1" 2>/dev/null; true', "rise-ls", root.configDir + "/sounds"]
    stdout: StdioCollector {
      onStreamFinished: root.userSounds = String(text).split("\n").filter(function (n) { return Model.isAudioFile(n) })
    }
  }

  // The chooser is a normal window and the popup is a full-screen overlay
  // above everything, so the popup steps aside while it is open.
  function pickSound(target) {
    if (soundChooser.running || soundImporter.running) return
    root.pickTarget = target
    root.resumeAfterPick = true
    root.addError = ""
    root.close()
    soundChooser.running = true
  }

  function pickDone(error) {
    if (error) root.addError = error
    root.open()
  }

  Process {
    id: soundChooser
    command: [root.omarchyPath + "/bin/omarchy-file-select", "--title", "Choose an alarm sound",
              "--extensions", Model.AUDIO_EXTENSIONS.join(" ")]
    property string picked: ""
    stdout: StdioCollector { onStreamFinished: soundChooser.picked = String(text).split("\n")[0].trim() }
    onExited: function (code) {
      var path = soundChooser.picked
      soundChooser.picked = ""
      if (code !== 0 || path === "") { root.pickDone(code === 1 ? "" : "The file chooser didn't open."); return }
      soundImporter.command = Model.importSoundCommand(path, root.configDir)
      soundImporter.running = true
    }
  }

  Process {
    id: soundImporter
    property string ref: ""
    stdout: StdioCollector { onStreamFinished: soundImporter.ref = String(text).trim() }
    stderr: StdioCollector { id: importErrors }
    onExited: function (code) {
      var ref = soundImporter.ref
      soundImporter.ref = ""
      if (code !== 0 || ref === "") { root.pickDone("Couldn't copy that file: " + String(importErrors.text).trim()); return }
      if (root.pickTarget === "add") root.addSound = ref
      else root.pendingPick = { id: root.pickTarget, ref: ref }
      root.pickDone("")
    }
  }

  // Settings are this widget's inline entry in shell.json. Write the whole
  // entry back (the host replaces it), then hand it to the service.
  function saveSettings(patch) {
    var entry = { id: root.moduleName }
    for (var k in root.settings) if (k !== "id") entry[k] = root.settings[k]
    for (var p in patch) entry[p] = patch[p]
    root.settings = entry
    if (root.bar && root.bar.shell && typeof root.bar.shell.updateEntryInline === "function")
      root.bar.shell.updateEntryInline(root.moduleName, entry)
    if (root.service) root.service.applySettings(entry)
  }

  // ----------------------------------------------------------- bar clicks

  function rightClick() {
    if (!root.service) return
    if (root.ring) root.service.dismiss()
    else if (root.next && root.rowOf(root.next.id) && root.rowOf(root.next.id).repeating) root.service.skip("")
    else root.toggle()
  }

  function middleClick() {
    if (!root.service) return
    if (root.ring && root.ring.phase === "ringing") root.service.snooze()
    else root.toggle()
  }

  function rowOf(id) {
    for (var i = 0; i < root.rows.length; i++) if (root.rows[i].id === id) return root.rows[i]
    return null
  }

  // ---------------------------------------------------------------- popup

  function addFromField() {
    if (!root.service) return
    var text = addField.text.trim()
    if (text === "") { root.addError = ""; return }
    var payload = { text: text }
    if (root.addSound) payload.sound = root.addSound
    var out = root.service.add(payload)
    if (!out.ok) { root.addError = out.error; return }
    addField.text = ""
    root.addSound = ""
    root.addError = ""
    keyCatcher.forceActiveFocus()
  }

  function cursorRow() {
    return root.cursorIndex >= 0 && root.cursorIndex < root.rows.length ? root.rows[root.cursorIndex] : null
  }

  function requestDelete(id) {
    if (root.deleteArmedId !== id) { root.deleteArmedId = id; deleteDisarm.restart(); return }
    root.deleteArmedId = ""
    if (root.editingId === id) root.editingId = ""
    if (root.service) root.service.remove(id)
    root.cursorIndex = Math.min(root.cursorIndex, root.rows.length - 2)
  }

  Timer {
    id: deleteDisarm
    interval: 5000
    onTriggered: root.deleteArmedId = ""
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    // The button keeps its clicks, tooltip and hover; the label is drawn below
    // so the time can slide out to the right of the icon.
    text: root.face.glyph + root.face.detail
    labelVisible: false
    fixedWidth: root.vertical ? -1
      : button.scaledHorizontalMargin * 2 + glyphLabel.implicitWidth + button.reveal * (button.detailGap + detailLabel.implicitWidth)
    foreground: root.toneColor(root.face.tone)
    useActiveColor: false
    dimmed: root.face.tone === "idle"
    tooltipText: root.face.tooltip

    readonly property real detailGap: Style.spaceReal(5)
    // 0: icon only, 1: the time fully out. Pinned (snoozed, ringing) stays out.
    property real reveal: root.face.detail !== "" && (root.face.pinned || button.tooltipHovered) ? 1 : 0
    Behavior on reveal {
      NumberAnimation { duration: 220; easing.type: Easing.OutCubic }
    }

    Text {
      id: glyphLabel
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      x: root.vertical ? (parent.width - width) / 2 : button.scaledHorizontalMargin
      text: root.face.glyph
      color: button.foreground
      font.family: button.fontFamily
      font.pixelSize: button.fontSize
      renderType: Text.NativeRendering
      Behavior on color { ColorAnimation { duration: 160 } }
    }

    Item {
      anchors.left: glyphLabel.right
      anchors.top: parent.top
      anchors.bottom: parent.bottom
      width: button.reveal * (button.detailGap + detailLabel.implicitWidth)
      clip: true
      visible: width > 0

      Text {
        id: detailLabel
        textFormat: Text.PlainText
        anchors.verticalCenter: parent.verticalCenter
        x: button.detailGap - (1 - button.reveal) * implicitWidth * 0.5
        opacity: button.reveal
        text: root.face.detail
        color: button.foreground
        font.family: button.fontFamily
        font.pixelSize: button.fontSize
        renderType: Text.NativeRendering
        Behavior on color { ColorAnimation { duration: 160 } }
      }
    }
    onPressed: function (code) {
      if (code === Qt.RightButton) root.rightClick()
      else if (code === Qt.MiddleButton) root.middleClick()
      else root.toggle()
    }

    // Ringing pulses; it has to read even in a monochrome theme.
    SequentialAnimation on opacity {
      running: root.face.tone === "ringing"
      loops: Animation.Infinite
      alwaysRunToEnd: true
      NumberAnimation { from: 1; to: 0.35; duration: 700; easing.type: Easing.InOutQuad }
      NumberAnimation { from: 0.35; to: 1; duration: 700; easing.type: Easing.InOutQuad }
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(360))
    contentHeight: panel.fittedContentHeight(column.implicitHeight, Style.space(600))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      blocked: addField.activeFocus || addSoundField.popupOpen || root.editorFocus

      // The catcher reports Space as "activate", the same as Enter. Space
      // switches the alarm under the cursor on and off (snoozes while
      // ringing); Enter opens the editor (dismisses while ringing).
      Keys.onSpacePressed: function (event) {
        if (keyCatcher.blocked) { event.accepted = false; return }
        var r = root.cursorRow()
        if (root.ring && root.ring.phase === "ringing") root.service.snooze()
        else if (r) root.service.toggle(r.id)
      }
      Keys.onDeletePressed: function (event) {
        if (keyCatcher.blocked) { event.accepted = false; return }
        var r = root.cursorRow()
        if (r) root.requestDelete(r.id)
      }

      onMoveRequested: function (dx, dy) {
        if (dy === 0 || root.rows.length === 0) return
        root.cursorIndex = Math.max(0, Math.min(root.rows.length - 1, root.cursorIndex + dy))
      }
      onActivateRequested: {
        if (root.ring) { root.service.dismiss(); return }
        var r = root.cursorRow()
        if (r) root.editingId = root.editingId === r.id ? "" : r.id
      }
      onCloseRequested: {
        if (root.deleteArmedId !== "") root.deleteArmedId = ""
        else if (root.editingId !== "") root.editingId = ""
        else root.close()
      }
      onTabRequested: function (direction) { root.switchPanel(direction) }
      onDeleteRequested: { var r = root.cursorRow(); if (r) root.requestDelete(r.id) }
      onTextKey: function (t) {
        var k = String(t).toLowerCase()
        var r = root.cursorRow()
        if (k === "s" && r) root.service.skip(r.id)
        else if (k === "t") root.service.test("")
        else if (k === "n" || k === "a") Qt.callLater(function () { addField.forceActiveFocus() })
      }

      Flickable {
        id: flick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          width: flick.width
          spacing: Style.space(8)

          // ------------------------------------------------------ hero
          Column {
            width: parent.width
            spacing: Style.spacing.xs

            Text {
              textFormat: Text.PlainText
              text: root.ring ? (root.ring.test ? "Test" : root.ring.clock)
                : root.next ? root.next.clock : "No alarm"
              color: root.ring ? (root.ring.phase === "ringing" ? root.urgent : root.accent)
                : root.next ? root.foreground : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.display * 1.5
              font.weight: Font.DemiBold
            }

            Text {
              width: parent.width
              wrapMode: Text.WordWrap
              textFormat: Text.PlainText
              text: {
                if (root.ring) {
                  var who = root.ring.label || "Alarm"
                  return root.ring.phase === "ringing" ? who + " is ringing"
                    : who + " snoozed · rings again in " + Model.formatCountdown(root.ring.remainingMs)
                }
                if (root.next) return root.next.day.charAt(0).toUpperCase() + root.next.day.slice(1) + " · in " + root.next.inText
                  + (root.next.label ? " · " + root.next.label : "")
                return root.rows.length > 0 ? "Every alarm is off." : "Add one below, or run rise 7am in a terminal."
              }
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
            }

            Row {
              visible: !!root.ring
              spacing: Style.spacing.sm
              topPadding: Style.spacing.sm

              Button {
                visible: !!root.ring && root.ring.phase === "ringing" && !root.ring.test
                text: "Snooze " + root.cfg.snoozeMinutes + " min"
                tooltipText: "Space · middle-click the bar"
                bordered: true
                selected: true
                accent: root.accent
                foreground: root.foreground
                fontFamily: root.fontFamily
                fontSize: Style.font.subtitle
                onClicked: root.service.snooze()
              }
              Button {
                text: root.ring && root.ring.test ? "Stop" : "Dismiss"
                tooltipText: "Enter · right-click the bar"
                bordered: true
                accent: root.urgent
                foreground: root.foreground
                fontFamily: root.fontFamily
                fontSize: Style.font.subtitle
                onClicked: root.service.dismiss()
              }
            }
          }

          PanelSeparator { width: parent.width; foreground: root.foreground }

          // ---------------------------------------------------- alarms
          Repeater {
            model: root.rowIds
            AlarmRow {
              id: alarmRow
              required property string modelData
              required property int index
              width: column.width
              alarm: root.rowOf(alarmRow.modelData) || ({})
              service: root.service
              userSounds: root.userSounds
              defaultSound: root.cfg.sound
              pendingPick: root.pendingPick
              foreground: root.foreground
              accent: root.accent
              urgent: root.urgent
              fontFamily: root.fontFamily
              hasCursor: root.cursorIndex === alarmRow.index
              expanded: root.editingId === alarmRow.modelData
              deleteArmed: root.deleteArmedId === alarmRow.modelData
              onExpandRequested: { root.editingId = alarmRow.modelData; root.cursorIndex = alarmRow.index }
              onCollapseRequested: { root.editingId = ""; keyCatcher.forceActiveFocus() }
              onDeleteRequested: root.requestDelete(alarmRow.modelData)
              onPickRequested: root.pickSound(alarmRow.modelData)
              onInputFocusChanged: root.editorFocus = alarmRow.inputFocus
            }
          }

          Item {
            width: parent.width
            implicitHeight: addField.implicitHeight

            TextField {
              id: addField
              anchors.left: parent.left
              anchors.right: addButton.left
              anchors.rightMargin: Style.spacing.sm
              placeholderText: "7am  ·  6:45 weekdays Gym  ·  +20m nap"
              foreground: root.foreground
              accent: root.accent
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              onAccepted: root.addFromField()
              Keys.onEscapePressed: keyCatcher.forceActiveFocus()
            }

            Button {
              id: addButton
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: "Add"
              bordered: true
              accent: root.accent
              foreground: root.foreground
              fontFamily: root.fontFamily
              fontSize: Style.font.caption
              onClicked: root.addFromField()
            }
          }

          SoundField {
            id: addSoundField
            width: parent.width
            value: root.addSound
            options: Model.soundOptions(root.userSounds, root.addSound, root.cfg.sound)
            foreground: root.foreground
            accent: root.accent
            fontFamily: root.fontFamily
            onSelected: function (v) { root.addSound = v }
            onAddRequested: root.pickSound("add")
            onTestRequested: function (v) { if (root.service) root.service.test(v) }
          }

          Text {
            width: parent.width
            wrapMode: Text.WordWrap
            textFormat: Text.PlainText
            text: root.addError !== "" ? root.addError
              : "A time, then days if it repeats (weekdays, weekends, mon,wed,fri), then a label."
            color: root.addError !== "" ? root.urgent : root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }

          PanelSeparator { width: parent.width; foreground: root.foreground }

          Text {
            width: parent.width
            wrapMode: Text.WordWrap
            textFormat: Text.PlainText
            text: root.service ? root.service.status : "Starting…"
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }

          Text {
            width: parent.width
            visible: !!root.service && root.service.configError !== ""
            wrapMode: Text.WordWrap
            textFormat: Text.PlainText
            text: root.service ? root.service.configError + " Rise keeps the alarms it had and won't save until the file is fixed." : ""
            color: root.urgent
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }

          Text {
            width: parent.width
            wrapMode: Text.WordWrap
            textFormat: Text.PlainText
            text: "↑↓ pick · Space on/off · Enter edit · S skip · T test · N add · Del delete"
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }
        }
      }
    }
  }
}
