import contextlib
import io
import json
import os
import tempfile
import unittest
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader

HERE = os.path.dirname(os.path.abspath(__file__))
_loader = SourceFileLoader("rise_cli", os.path.join(HERE, "..", "bin", "rise"))
_spec = spec_from_loader("rise_cli", _loader)
cli = module_from_spec(_spec)
_loader.exec_module(cli)


def row(**kw):
    base = {"id": "ab12", "time": "07:00", "clock": "07:00", "label": "", "days": [1, 2, 3, 4, 5],
            "daysText": "Weekdays", "enabled": True, "repeating": True, "nextText": "tomorrow 07:00 · in 9h",
            "skipped": False}
    base.update(kw)
    return base


class FakeShell:
    """Records IPC calls; answers like the service would."""

    def __init__(self, alarms=None, ring=None):
        self.calls = []
        self.alarms = alarms if alarms is not None else []
        self.ring = ring

    def __call__(self, args):
        self.calls.append(args)
        target, fn = args[0], args[1]
        if fn == "status":
            nxt = None
            if self.alarms:
                nxt = {"id": self.alarms[0]["id"], "label": "", "clock": "07:00", "day": "tomorrow", "inText": "9h"}
            return json.dumps({"alarms": self.alarms, "next": nxt, "ring": self.ring, "status": "Sleep is blocked.",
                               "configError": ""})
        if fn == "add":
            return json.dumps({"ok": True, "id": "zz", "alarm": row(id="zz")})
        if fn == "snooze" and not self.ring:
            return json.dumps({"ok": False, "error": "Nothing is ringing."})
        return json.dumps({"ok": True})


def run(argv, shell):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = cli.main(argv, cli.Client(shell))
    return code, out.getvalue()


def calls(shell, fn):
    return [c for c in shell.calls if c[1] == fn]


class AddTests(unittest.TestCase):
    def test_add_sends_the_line_to_the_service(self):
        shell = FakeShell()
        code, out = run(["6:45", "weekdays", "Gym"], shell)
        self.assertEqual(code, 0)
        payload = json.loads(calls(shell, "add")[0][2])
        self.assertEqual(payload, {"text": "6:45 weekdays Gym"})
        self.assertIn("⏰", out)

    def test_label_flag(self):
        shell = FakeShell()
        run(["7am", "-l", "Flight"], shell)
        self.assertEqual(json.loads(calls(shell, "add")[0][2])["label"], "Flight")

    def test_legacy_sound_as_last_word_is_copied(self):
        with tempfile.TemporaryDirectory() as home:
            os.environ["XDG_CONFIG_HOME"] = home
            try:
                src = os.path.join(home, "wake.mp3")
                with open(src, "w") as f:
                    f.write("tune")
                shell = FakeShell()
                run(["7am", src], shell)
                payload = json.loads(calls(shell, "add")[0][2])
                self.assertEqual(payload["text"], "7am")
                self.assertEqual(payload["sound"], "user/wake.mp3")
                os.remove(src)
                with open(os.path.join(home, "rise", "sounds", "wake.mp3")) as f:
                    self.assertEqual(f.read(), "tune")
            finally:
                del os.environ["XDG_CONFIG_HOME"]

    def test_import_reuses_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as d:
            dest = os.path.join(d, "sounds")
            for sub, body in (("a", "one"), ("b", "two")):
                os.mkdir(os.path.join(d, sub))
                with open(os.path.join(d, sub, "x.ogg"), "w") as f:
                    f.write(body)
            a, b = os.path.join(d, "a", "x.ogg"), os.path.join(d, "b", "x.ogg")
            self.assertEqual(cli.import_sound(a, dest), "user/x.ogg")
            self.assertEqual(cli.import_sound(a, dest), "user/x.ogg")
            self.assertEqual(cli.import_sound(b, dest), "user/x-2.ogg")
            self.assertEqual(cli.import_sound(d, dest), d, "a folder stays where it is")
            # A symlink planted at the target name is skipped, never written through.
            victim = os.path.join(d, "victim")
            with open(victim, "w") as f:
                f.write("keep")
            os.symlink(victim, os.path.join(dest, "y.ogg"))
            y = os.path.join(d, "a", "y.ogg")
            with open(y, "w") as f:
                f.write("ring")
            self.assertEqual(cli.import_sound(y, dest), "user/y-2.ogg")
            with open(victim) as f:
                self.assertEqual(f.read(), "keep")
            # Over the size cap: refused, nothing left behind.
            with self.assertRaises(SystemExit):
                cli.import_sound(y, dest, max_bytes=3)
            self.assertEqual([n for n in os.listdir(dest) if n.startswith(".")], [])

    def test_builtin_sound_by_name(self):
        shell = FakeShell()
        run(["7am", "-s", "builtin/digital.oga"], shell)
        self.assertEqual(json.loads(calls(shell, "add")[0][2])["sound"], "builtin/digital.oga")

    def test_missing_sound_file_is_an_error(self):
        with self.assertRaises(SystemExit):
            run(["7am", "/nope/song.mp3"], FakeShell())

    def test_service_errors_surface(self):
        bad = lambda args: json.dumps({"ok": False, "error": "Not a time"}) if args[1] == "add" else FakeShell()(args)
        with self.assertRaises(SystemExit) as e:
            cli.main(["later"], cli.Client(bad))
        self.assertEqual(e.exception.code, "Not a time")


class ControlTests(unittest.TestCase):
    def test_off_with_nothing_ringing_disables_the_only_alarm(self):
        shell = FakeShell([row()])
        run(["off"], shell)
        self.assertEqual(calls(shell, "disable")[0][2], "ab12")

    def test_off_dismisses_a_ringing_alarm_first(self):
        shell = FakeShell([row()], ring={"phase": "ringing", "label": ""})
        run(["off"], shell)
        self.assertEqual(len(calls(shell, "dismiss")), 1)
        self.assertEqual(calls(shell, "disable"), [])

    def test_numbers_from_the_list(self):
        shell = FakeShell([row(id="aa"), row(id="bb")])
        run(["rm", "2"], shell)
        self.assertEqual(calls(shell, "remove")[0][2], "bb")

    def test_ambiguous_without_a_number(self):
        with self.assertRaises(SystemExit):
            run(["on"], FakeShell([row(id="aa"), row(id="bb")]))

    def test_skip_without_id_means_the_next_alarm(self):
        shell = FakeShell([row()])
        run(["skip"], shell)
        self.assertEqual(calls(shell, "skip")[0][2], "")

    def test_snooze_when_nothing_rings(self):
        with self.assertRaises(SystemExit):
            run(["snooze"], FakeShell())

    def test_open_toggles_the_popup(self):
        shell = FakeShell()
        run(["open"], shell)
        self.assertEqual(shell.calls[-1][:2], [cli.POPUP, "toggle"])

    def test_list_and_next(self):
        shell = FakeShell([row(label="Gym")])
        code, out = run([], shell)
        self.assertEqual(code, 0)
        self.assertIn("Gym", out)
        self.assertIn("[ab12]", out)
        code, out = run(["next"], shell)
        self.assertEqual(out.strip(), "tomorrow 07:00 · in 9h")

    def test_next_with_nothing_set(self):
        code, out = run(["next"], FakeShell())
        self.assertEqual(code, 1)

    def test_shell_down(self):
        def down(args):
            raise cli.ShellError("omarchy-shell is not running.")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = cli.main(["list"], cli.Client(down))
        self.assertEqual(code, 2)
        self.assertIn("not running", err.getvalue())


if __name__ == "__main__":
    unittest.main()
