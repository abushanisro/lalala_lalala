"""The planners' versions are tied to their code (cam/planner_lock.py): a planner changed with no version step fails here."""
import json

import pytest

from cam import planner_lock


def test_every_planner_is_at_the_version_and_the_code_the_lock_records():
    assert planner_lock.problems() == []


def test_changed_code_under_an_unchanged_version_is_named_and_cannot_be_recorded(tmp_path, monkeypatch):
    lock = tmp_path / "planner.lock.json"
    now = planner_lock.current()
    now["cam.generate"]["code"] = "0" * 20                      # the lock was written for other code, at the same VERSION
    lock.write_text(json.dumps(now), encoding="utf-8")
    monkeypatch.setattr(planner_lock, "LOCK", lock)
    found = planner_lock.problems()
    assert len(found) == 1 and "cam.generate's code changed and its VERSION is still" in found[0], found
    with pytest.raises(SystemExit):
        planner_lock.write()
    # With the version stepped the lock is only out of date, and can be written.
    stepped = planner_lock.current()
    stepped["cam.generate"] = {"version": "cam-gen-0", "code": "0" * 20}
    lock.write_text(json.dumps(stepped), encoding="utf-8")
    assert "records cam-gen-0" in planner_lock.problems()[0]
    planner_lock.write()
    assert planner_lock.problems() == []


def test_a_comment_or_a_docstring_is_no_change_and_a_changed_statement_is(tmp_path, monkeypatch):
    source = 'VERSION = "x-1"\n\n\ndef f(a):\n    """What f does."""\n    return a + 1  # one more\n'
    (tmp_path / "m.py").write_text(source, encoding="utf-8")
    monkeypatch.setattr(planner_lock, "_ROOT", tmp_path)
    before = planner_lock.digest(("m.py",))
    (tmp_path / "m.py").write_text(source.replace("What f does.", "Adds one.").replace("# one more", "# plus one").replace('"x-1"', '"x-2"'),
                                   encoding="utf-8")
    assert planner_lock.digest(("m.py",)) == before
    (tmp_path / "m.py").write_text(source.replace("a + 1", "a + 2"), encoding="utf-8")
    assert planner_lock.digest(("m.py",)) != before


def _lock_with_changed_code(tmp_path, monkeypatch, *modules):
    lock = tmp_path / "planner.lock.json"
    now = planner_lock.current()
    for module in modules:
        now[module]["code"] = "0" * 20                          # the lock was written for other code, at the same VERSION
    lock.write_text(json.dumps(now), encoding="utf-8")
    monkeypatch.setattr(planner_lock, "LOCK", lock)
    return lock


def test_changed_code_that_still_makes_the_same_programs_is_recorded_under_its_unchanged_version(tmp_path, monkeypatch):
    """Code moved or split changes what the lock digests and nothing a planner makes: no stored program is to be made again."""
    _lock_with_changed_code(tmp_path, monkeypatch, "cam.generate", "cam.turning")
    assert planner_lock.changed_unstepped() == ["cam.generate", "cam.turning"]
    assert "--same-output" in planner_lock.problems()[0]
    asked = []
    monkeypatch.setattr(planner_lock, "same_output", lambda: asked.append(1) and None)
    planner_lock.write(proven_same_output=True)
    assert asked == [1] and planner_lock.problems() == []


def test_it_is_not_recorded_when_a_part_comes_out_differently_or_nothing_is_recorded_to_compare_with(tmp_path, monkeypatch):
    lock = _lock_with_changed_code(tmp_path, monkeypatch, "cam.generate")
    before = lock.read_text(encoding="utf-8")
    monkeypatch.setattr(planner_lock, "same_output", lambda: "the planners' output is not the recorded one: mill: a deep hole")
    with pytest.raises(SystemExit) as refused:
        planner_lock.write(proven_same_output=True)
    assert "a deep hole" in str(refused.value) and lock.read_text(encoding="utf-8") == before


def test_same_output_proves_nothing_for_a_module_whose_output_is_not_recorded(tmp_path, monkeypatch):
    """The golden test records the planners' programs: not a program's timing, and not the features the analysis reads."""
    for module in ("machining", "cam.nc_time"):
        lock = _lock_with_changed_code(tmp_path, monkeypatch, module)
        before = lock.read_text(encoding="utf-8")
        monkeypatch.setattr(planner_lock, "same_output", lambda: pytest.fail("not to be run: it proves nothing for this module"))
        assert "--same-output" not in planner_lock.problems()[0]
        with pytest.raises(SystemExit) as refused:
            planner_lock.write(proven_same_output=True)
        assert f"proves nothing for {module}" in str(refused.value) and lock.read_text(encoding="utf-8") == before


def test_the_same_output_run_compares_and_never_records(monkeypatch):
    """Asked while the record is being written (CAM_GOLDEN=write in the shell), the proof would record the changed output as the
    one to compare with, and pass. The run is given no such switch."""
    seen = {}

    class Ran:
        returncode, stdout, stderr = 0, "19 passed in 60s", ""

    def fake(cmd, **kwargs):
        seen.update(cmd=cmd, env=kwargs["env"])
        return Ran()

    monkeypatch.setenv("CAM_GOLDEN", "write")
    monkeypatch.setattr(planner_lock.subprocess, "run", fake)
    assert planner_lock.same_output() is None
    assert "CAM_GOLDEN" not in seen["env"] and planner_lock.GOLDEN_TEST in seen["cmd"]
    Ran.stdout = "SKIPPED [17] test/test_cam_planner_golden.py:1: no planner output is recorded for riscv64\n17 skipped, 2 passed"
    assert "no record" in planner_lock.same_output()
    Ran.returncode, Ran.stdout = 1, "FAILED test/test_cam_planner_golden.py::test_the_planners_output_is_the_recorded_one[mill: a deep hole]"
    assert "a deep hole" in planner_lock.same_output()
