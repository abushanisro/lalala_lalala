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
