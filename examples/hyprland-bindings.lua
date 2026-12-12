-- Rise keybindings. Copy what you want into ~/.config/hypr/bindings.lua.
-- Pick keys that are free: `omarchy menu keybindings --print` lists the taken ones.

-- Open or close the Rise popup.
o.bind("SUPER + CTRL + A", "Rise", "omarchy-shell io.github.markplusgood.rise.popup toggle")

-- Snooze or dismiss a ringing alarm. `locked = true` makes them work on the
-- lock screen too, so there is no password to type half-asleep.
o.bind("SUPER + CTRL + Z", "Rise: snooze", "omarchy-shell io.github.markplusgood.rise snooze", { locked = true })
o.bind("SUPER + CTRL + SHIFT + Z", "Rise: dismiss", "omarchy-shell io.github.markplusgood.rise dismiss", { locked = true })
