pragma ComponentBehavior: Bound

import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "../Model.js" as Model

// One alarm in the popup: time, label, repeat and when it rings next, with a
// switch. Clicking it opens an inline editor underneath.
Item {
  id: row

  property var alarm: ({})
  property var service: null
  property color foreground: Commons.Color.foreground
  property color accent: Commons.Color.accent
  property color urgent: Commons.Color.urgent
  property string fontFamily: Style.font.family
  property bool hasCursor: false
  property bool expanded: false
  property bool deleteArmed: false
  // Sound dropdown rows come from these; a file picked with + arrives as
  // pendingPick ({ id, ref }) once the widget has copied it.
  property var userSounds: []
  property string defaultSound: ""
  property var pendingPick: null

  readonly property color dim: Qt.darker(row.foreground, 1.55)
  readonly property bool inputFocus: timeField.activeFocus || labelField.activeFocus || soundField.popupOpen
  property var draftDays: []
  property string draftSound: ""
  property string error: ""

  signal expandRequested()
  signal collapseRequested()
  signal deleteRequested()
  signal pickRequested()

  implicitWidth: parent ? parent.width : Style.space(340)
  implicitHeight: head.height + (row.expanded ? editor.implicitHeight + Style.space(8) : 0)

  onExpandedChanged: if (row.expanded) row.loadDraft()
  Component.onCompleted: if (row.expanded) row.loadDraft()
  onPendingPickChanged: if (row.pendingPick && row.pendingPick.id === row.alarm.id) row.draftSound = row.pendingPick.ref

  function loadDraft() {
    timeField.text = row.alarm.time || ""
    labelField.text = row.alarm.label || ""
    row.draftSound = row.alarm.sound || ""
    row.draftDays = (row.alarm.days || []).slice()
    row.error = ""
  }

  function toggleDay(d) {
    var next = row.draftDays.slice()
    var i = next.indexOf(d)
    if (i === -1) next.push(d)
    else next.splice(i, 1)
    row.draftDays = next
  }

  function save() {
    if (!row.service) return
    var patch = { label: labelField.text, days: row.draftDays, sound: row.draftSound }
    if (timeField.text.trim() !== row.alarm.time) patch.time = timeField.text
    var out = row.service.update(row.alarm.id, patch)
    if (!out.ok) { row.error = out.error; return }
    row.error = ""
    row.collapseRequested()
  }

  // Head: the summary line, always visible.
  Rectangle {
    id: head
    width: parent.width
    height: Math.max(Style.space(46), texts.implicitHeight + Style.space(12))
    radius: Style.cornerRadius
    color: row.hasCursor || headMouse.containsMouse ? Qt.rgba(row.foreground.r, row.foreground.g, row.foreground.b, 0.07) : "transparent"
    border.width: row.hasCursor || row.deleteArmed ? Math.max(1, Style.normalBorderWidth) : 0
    border.color: row.deleteArmed ? row.urgent : row.accent

    MouseArea {
      id: headMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: row.expanded ? row.collapseRequested() : row.expandRequested()
    }

    Text {
      id: clock
      anchors.left: parent.left
      anchors.leftMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      text: row.alarm.clock || ""
      color: row.alarm.enabled ? row.foreground : row.dim
      font.family: row.fontFamily
      font.pixelSize: Style.font.heading
      font.weight: Font.DemiBold
    }

    Column {
      id: texts
      anchors.left: clock.right
      anchors.leftMargin: Style.space(12)
      anchors.right: toggle.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.xxs

      Text {
        width: parent.width
        elide: Text.ElideRight
        textFormat: Text.PlainText
        text: (row.alarm.label ? row.alarm.label + " · " : "") + (row.alarm.daysText || "")
        color: row.alarm.enabled ? row.foreground : row.dim
        font.family: row.fontFamily
        font.pixelSize: Style.font.body
      }
      Text {
        width: parent.width
        elide: Text.ElideRight
        textFormat: Text.PlainText
        text: row.deleteArmed ? "Delete? Press Del again · Esc keeps it" : (row.alarm.nextText || "")
        color: row.deleteArmed ? row.urgent : row.alarm.skipped ? row.accent : row.dim
        font.family: row.fontFamily
        font.pixelSize: Style.font.caption
      }
    }

    ToggleSwitch {
      id: toggle
      anchors.right: parent.right
      anchors.rightMargin: Style.space(6)
      anchors.verticalCenter: parent.verticalCenter
      checked: !!row.alarm.enabled
      foreground: row.foreground
      accent: row.accent
      cursorRing: false
      onToggled: if (row.service) row.service.toggle(row.alarm.id)
    }
  }

  // Editor: time, label, days, sound.
  Column {
    id: editor
    anchors.top: head.bottom
    anchors.topMargin: Style.space(8)
    anchors.left: parent.left
    anchors.right: parent.right
    anchors.leftMargin: Style.space(8)
    anchors.rightMargin: Style.space(8)
    spacing: Style.space(8)
    visible: row.expanded

    Item {
      width: parent.width
      implicitHeight: timeField.implicitHeight

      TextField {
        id: timeField
        anchors.left: parent.left
        width: Style.space(84)
        placeholderText: "07:00"
        foreground: row.foreground
        accent: row.accent
        font.family: row.fontFamily
        font.pixelSize: Style.font.body
        onAccepted: row.save()
        Keys.onEscapePressed: row.collapseRequested()
      }

      TextField {
        id: labelField
        anchors.left: timeField.right
        anchors.leftMargin: Style.spacing.sm
        anchors.right: parent.right
        placeholderText: "Label"
        maximumLength: 40
        foreground: row.foreground
        accent: row.accent
        font.family: row.fontFamily
        font.pixelSize: Style.font.body
        onAccepted: row.save()
        Keys.onEscapePressed: row.collapseRequested()
      }
    }

    // Monday first; an empty week means "once".
    Flow {
      width: parent.width
      spacing: Style.spacing.xs
      Repeater {
        model: [1, 2, 3, 4, 5, 6, 0]
        Button {
          id: dayChip
          required property int modelData
          text: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dayChip.modelData]
          bordered: true
          selected: row.draftDays.indexOf(dayChip.modelData) !== -1
          accent: row.accent
          foreground: row.foreground
          fontFamily: row.fontFamily
          fontSize: Style.font.caption
          onClicked: row.toggleDay(dayChip.modelData)
        }
      }
    }

    Text {
      width: parent.width
      textFormat: Text.PlainText
      text: row.draftDays.length === 0 ? "Rings once, then switches itself off." : "Repeats: " + Model.daysText(row.draftDays.slice().sort())
      color: row.dim
      font.family: row.fontFamily
      font.pixelSize: Style.font.caption
    }

    SoundField {
      id: soundField
      width: parent.width
      value: row.draftSound
      options: Model.soundOptions(row.userSounds, row.draftSound, row.defaultSound)
      foreground: row.foreground
      accent: row.accent
      fontFamily: row.fontFamily
      onSelected: function (v) { row.draftSound = v }
      onAddRequested: row.pickRequested()
      onTestRequested: function (v) { if (row.service) row.service.test(v) }
    }

    Row {
      spacing: Style.spacing.sm

      Button {
        text: "Save"
        bordered: true
        selected: true
        accent: row.accent
        foreground: row.foreground
        fontFamily: row.fontFamily
        fontSize: Style.font.caption
        onClicked: row.save()
      }
      Button {
        visible: !!row.alarm.repeating && !!row.alarm.enabled
        text: row.alarm.skipped ? "Don't skip" : "Skip next"
        tooltipText: "Skip only the next time it rings"
        bordered: true
        accent: row.accent
        foreground: row.foreground
        fontFamily: row.fontFamily
        fontSize: Style.font.caption
        onClicked: if (row.service) row.service.skip(row.alarm.id)
      }
      Button {
        text: row.deleteArmed ? "Delete it?" : "Delete"
        bordered: true
        accent: row.urgent
        foreground: row.deleteArmed ? row.urgent : row.foreground
        fontFamily: row.fontFamily
        fontSize: Style.font.caption
        onClicked: row.deleteRequested()
      }
    }

    Text {
      width: parent.width
      visible: row.error !== ""
      wrapMode: Text.WordWrap
      textFormat: Text.PlainText
      text: row.error
      color: row.urgent
      font.family: row.fontFamily
      font.pixelSize: Style.font.caption
    }
  }
}
