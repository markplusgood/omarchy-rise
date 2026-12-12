# Rise

A wake-up alarm for the Omarchy bar and terminal. Set it in a word, snooze it from the bar, and the laptop won't fall
asleep before it rings.

- Several alarms, each with its own days, label and sound
- Type it the way you'd say it: `7am`, `6:45 weekdays Gym`, `+20m nap`
- Fades in, raises a muted system volume, and puts everything back when you dismiss it
- Snooze, skip just tomorrow, auto-stop with a missed-alarm notice
- Blocks sleep while an alarm is set; survives shell restarts and resumes after suspend
- Alarms in one plain JSON file you can edit by hand or keep in your dotfiles

## Install

```bash
omarchy plugin add https://github.com/markplusgood/omarchy-rise --enable
```

The widget goes to the right side of the bar; move it with `omarchy bar move io.github.markplusgood.rise --section center`.
For the terminal command:

```bash
ln -s ~/.config/omarchy/plugins/io.github.markplusgood.rise/bin/rise ~/.local/bin/rise
```

### Dependencies

Everything Rise needs ships with Omarchy: PipeWire (`pw-play`, `wpctl`), systemd (`systemd-inhibit`, `busctl`), GLib (`gdbus`) and
Python 3 for the `rise` command. Optional: `mpv` for fade-in, folders and URLs (`sudo pacman -S mpv`). Without it Rise
plays the system alarm sound.

### Remove

```bash
omarchy plugin remove io.github.markplusgood.rise
rm -f ~/.local/bin/rise
rm -rf ~/.config/rise ~/.local/state/rise   # optional: your alarms, copied sounds and state
```

## Use

### In the bar

The bar shows just a clock icon: bright when an alarm is set, dim when every alarm is off. Hover it and the next
alarm's time slides out beside it (`󰀠 07:00`). A snoozed alarm keeps its countdown out; a ringing one pulses.

| | Left click | Right click | Middle click |
|---|---|---|---|
| Nothing ringing | open the popup | skip the next repeating alarm (again to undo) | open the popup |
| Ringing | open the popup | dismiss | snooze |
| Snoozed | open the popup | dismiss | open the popup |

When it rings, a toast appears even under Do Not Disturb: **click it to snooze, close it to stop the alarm**.
A skipped day only covers that one occurrence; the alarm is back on its own the next time it's due.

The popup shows what rings next, the list of alarms with a switch each, and an add form with a sound picker. Click an
alarm to edit its time, label, days and sound. **Delete** asks for a second press.

Keys: `↑` `↓` pick · `Space` on/off (snooze while ringing) · `Enter` edit (dismiss while ringing) · `S` skip next ·
`T` test · `N` add · `Del` or `X` delete · `Esc` close.

### Sounds

Every alarm picks its sound from a dropdown: **Default**, four sounds that come with Rise, and your own files. 󰐊 plays
the selection for a few seconds.

| Sound | |
|---|---|
| Twin bell (the default) | a wind-up clock's hammer between two bells |
| Digital beeps | the bedside digital clock |
| Morning chimes | a gentle rising arpeggio |
| 6 AM clock radio | a flip-clock radio clicks on, tunes in, and plays a cheerful tune |

**+** opens the file chooser. Rise copies the file into `~/.config/rise/sounds/`, so the alarm still works after you move
or delete the original. Files you drop into that folder show up in the dropdown too. All bundled sounds are
synthesized for Rise (`tools/make-sounds.py`) and MIT-licensed like the rest of the plugin.

### In the terminal

```bash
rise                         # list alarms and what rings next
rise 7am                     # once, at the next 7:00
rise 6:45 weekdays Gym       # repeating, with a label
rise 7:30 mon,wed,fri        # also: weekends, daily, mon-fri, sat sun
rise +20m nap                # in 20 minutes
rise 7am ~/Music/wake.mp3    # with a sound file; Rise keeps its own copy
rise 7am -s builtin/digital.oga   # a bundled sound: bell, digital, chimes, clock-radio
rise off 2 | on 2 | rm 2     # numbers from `rise list`
rise skip                    # skip the next ring of a repeating alarm
rise snooze | dismiss        # `rise off` with nothing named also dismisses
rise test [SOUND]            # hear it for a few seconds
rise next                    # one line, handy for scripts
rise status --json
```

Times can be `7`, `7am`, `7:30pm`, `19:00` or `0730`. A time that has already passed today means tomorrow.

### Keybindings and menu

Snooze and dismiss bindings with `locked = true` work on the lock screen, so a ringing alarm never needs your
password. Add them to `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + CTRL + Z", "Rise: snooze", "omarchy-shell io.github.markplusgood.rise snooze", { locked = true })
o.bind("SUPER + CTRL + SHIFT + Z", "Rise: dismiss", "omarchy-shell io.github.markplusgood.rise dismiss", { locked = true })
```

More in [`examples/hyprland-bindings.lua`](examples/hyprland-bindings.lua) and
[`examples/omarchy-menu.jsonc`](examples/omarchy-menu.jsonc). IPC targets: `io.github.markplusgood.rise` (`add`,
`snooze`, `dismiss`, `skip`, `status`, …) and `io.github.markplusgood.rise.popup` (`open`, `close`, `toggle`).

## Settings

Open the widget's settings in the shell, or edit its entry in `~/.config/omarchy/shell.json`:

| Key | Default | Meaning |
|---|---|---|
| `sound` | `""` | default sound: `builtin/<name>.oga`, `user/<file>`, a path, a folder (played as a playlist) or a URL. Empty: Twin bell |
| `volume` | `70` | player volume, percent |
| `fadeSeconds` | `30` | fade in over this many seconds; `0` starts at full volume |
| `minVolume` | `40` | unmute and raise the system volume to at least this while ringing, then restore it; `0` leaves it alone |
| `snoozeMinutes` | `9` | snooze length |
| `ringMinutes` | `10` | stop ringing after this long with no answer and leave a missed-alarm notice |
| `graceMinutes` | `30` | after a suspend, an alarm at most this late still rings; older ones only notify |
| `barFace` | `time` | what slides out on hover: the `time` of the next alarm, the `countdown` to it, or nothing (`icon`) |
| `hideWhenIdle` | `false` | hide the icon when no alarm is set |
| `clock` | `24h` | `24h` or `12h` |
| `notifications` | `true` | desktop notifications (ringing, snoozed, missed) |
| `ringCommand` | `""` | a shell command to run instead of the player, e.g. a light or a playlist script. Gets `RISE_LABEL`, `RISE_TIME`, `RISE_SOUND`; killed on dismiss |

### The alarms file

`~/.config/rise/alarms.json` is yours. Rise applies changes as soon as you save:

```json
{
  "alarms": [
    { "id": "work", "time": "06:45", "days": "mon,tue,wed,thu,fri", "label": "Gym", "enabled": true },
    { "id": "sun", "time": "09:30", "days": "sat,sun", "sound": "builtin/chimes.oga", "enabled": true },
    { "id": "nap", "time": "14:00", "sound": "user/slow.mp3", "enabled": false }
  ]
}
```

If the file doesn't parse, Rise keeps the alarms it had, says so in the popup and in `rise list`, and won't write to
the file until you fix it.

## What Rise can and can't do

- **It blocks sleep, it doesn't wake from it.** While an alarm is set Rise holds a `systemd-inhibit` sleep lock, so
  idle suspend waits. It can't wake a machine that is already asleep (that needs root). **Closing the lid still
  suspends**: logind ignores inhibitors for the lid by default. To ring with the lid closed, set
  `HandleLidSwitch=ignore` (or `HandleLidSwitchExternalPower=ignore`) in `/etc/systemd/logind.conf`.
- **It rings over the lock screen**, and lights the display. The bar and the toast are behind the lock, so snooze or
  dismiss with the `locked = true` keybindings above, or unlock.
- After a suspend, a missed alarm rings late if it's within `graceMinutes`, otherwise you get a notice.

## Troubleshooting

- `rise: Rise is not enabled`: `omarchy plugin enable io.github.markplusgood.rise`, then `omarchy restart shell`.
- No sound: `rise test`. If the system sound plays but yours doesn't, check the path or install `mpv`.
- Check the inhibitor: `systemd-inhibit --list | grep Rise`.
- Logs: `journalctl --user -t omarchy-shell -f | grep -i rise`.

## License

MIT
