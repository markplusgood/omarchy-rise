# Changelog

## 1.0.0 — 2026-12-12

First release as an Omarchy 4 plugin.

- Several alarms, each with its own repeat days, label and sound. An alarm with no days rings once and switches off.
- One add field and one terminal grammar: `7am`, `6:45 weekdays Gym`, `+20m nap`.
- The ringing toast is a remote: click to snooze, close to dismiss. It gets through Do Not Disturb.
- Snooze, skip-next (one occurrence, then the alarm carries on by itself), auto-stop after `ringMinutes` with a missed-alarm notice, late ring after suspend within
  `graceMinutes`.
- Four bundled alarm sounds (twin bell, digital beeps, morning chimes, 6 AM clock radio) and a sound dropdown on
  every alarm and in the add form. **+** picks a file and Rise keeps its own copy in `~/.config/rise/sounds/`.
- Fade-in with mpv (files, folders as playlists, URLs); falls back to the system alarm sound with `pw-play`.
  Raises and restores the system volume. `ringCommand` replaces the player with any command.
- Blocks sleep while an alarm is set (`systemd-inhibit`, released with the process). Rings over the lock screen;
  the example snooze and dismiss keybindings use `locked = true`, so they work there.
- Alarms in a hand-editable `~/.config/rise/alarms.json`, applied live. A broken file is reported and never
  overwritten.
- State survives shell restarts: a snooze, a ringing alarm and skips carry on.
- A quiet bar face on the right of the bar: one clock icon, bright while an alarm is set and dim when all are off.
  The next alarm's time slides out on hover; a snooze countdown and a ringing alarm stay visible.

### Before 1.0

Rise replaces a waybar-era `alarm` bash script built on hypridle, hyprlock and waybar signals, none of which exist in
Omarchy 4. `rise` keeps that script's `alarm 7am [sound]` and `alarm off` usage.
