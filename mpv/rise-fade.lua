-- Rise: fade the alarm in. Loaded by Service.qml with
--   mpv --script=rise-fade.lua --script-opts=rise-seconds=30,rise-target=70
-- The ramp runs on mpv's clock, so it is one smooth rise however short the
-- sound is and however often the playlist loops.

local opts = { seconds = 30, target = 70 }
require("mp.options").read_options(opts, "rise")

local target = math.max(0, math.min(130, tonumber(opts.target) or 70))
local seconds = tonumber(opts.seconds) or 0

if seconds <= 0 then
  mp.set_property_number("volume", target)
  return
end

-- Start low but audible: a silent first second reads as "broken".
local floor = math.min(target, 8)
local started = mp.get_time()
mp.set_property_number("volume", floor)

local timer
timer = mp.add_periodic_timer(0.2, function()
  local f = math.min(1, (mp.get_time() - started) / seconds)
  mp.set_property_number("volume", floor + (target - floor) * f)
  if f >= 1 then timer:kill() end
end)
