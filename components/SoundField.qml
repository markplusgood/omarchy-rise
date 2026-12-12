import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// Sound picker: a dropdown of the default, the bundled sounds and the user's
// own, a + that adds a file (the widget runs the chooser and copies it), and
// a play button to hear the selection.
Item {
  id: field

  property string value: ""
  property var options: []
  property color foreground: Commons.Color.foreground
  property color accent: Commons.Color.accent
  property string fontFamily: Style.font.family
  readonly property bool popupOpen: dropdown.popupOpen

  signal selected(string value)
  signal addRequested()
  signal testRequested(string value)

  implicitWidth: Style.space(300)
  implicitHeight: dropdown.implicitHeight

  Dropdown {
    id: dropdown
    anchors.left: parent.left
    anchors.right: addButton.left
    anchors.rightMargin: Style.spacing.xs
    anchors.verticalCenter: parent.verticalCenter
    showLabel: false
    value: field.value
    options: field.options
    foreground: field.foreground
    accent: field.accent
    fontFamily: field.fontFamily
    onChanged: function (v) { field.selected(v) }
  }

  Button {
    id: addButton
    anchors.right: testButton.left
    anchors.rightMargin: Style.spacing.xs
    anchors.verticalCenter: parent.verticalCenter
    text: "+"
    tooltipText: "Add a sound file. Rise keeps its own copy."
    bordered: true
    accent: field.accent
    foreground: field.foreground
    fontFamily: field.fontFamily
    fontSize: Style.font.body
    onClicked: field.addRequested()
  }

  Button {
    id: testButton
    anchors.right: parent.right
    anchors.verticalCenter: parent.verticalCenter
    text: "󰐊"
    tooltipText: "Play it for a few seconds"
    bordered: true
    accent: field.accent
    foreground: field.foreground
    fontFamily: field.fontFamily
    fontSize: Style.font.body
    onClicked: field.testRequested(field.value)
  }
}
