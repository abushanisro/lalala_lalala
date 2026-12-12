"""Kept results: the same key always gives the same result, on disk across a restart, bounded in number and in age."""
import json
import os
import threading
import time

from shared import kept_results
from shared.kept_results import KeptResults, analysis_key


def _store(tmp_path, **kwargs):
    return KeptResults(tmp_path, **{"ttl_seconds": 3600, "max_files": 10, **kwargs})


def test_a_result_is_given_back_by_a_store_started_later(tmp_path):
    _store(tmp_path).put("abc", {"faces": [1, 2], "volume": 12.5})
    assert _store(tmp_path).get("abc") == {"faces": [1, 2], "volume": 12.5}
    assert _store(tmp_path).get("other") is None


def test_only_the_newest_files_are_kept(tmp_path):
    store = _store(tmp_path, max_files=3)
    for i in range(5):
        store.put(f"k{i}", i)
        os.utime(tmp_path / f"k{i}.json", (time.time() - 100 + i,) * 2)      # written a second apart, oldest first
    store.put("k5", 5)
    assert sorted(p.stem for p in tmp_path.glob("*.json")) == ["k3", "k4", "k5"]


def test_a_result_past_its_age_is_not_given_and_its_file_goes(tmp_path):
    now = [1000.0]
    store = _store(tmp_path, ttl_seconds=60, clock=lambda: now[0])
    store.put("abc", 1)
    now[0] += 61
    assert store.get("abc") is None and not (tmp_path / "abc.json").exists()


def test_a_file_that_cannot_be_read_is_a_miss_and_is_written_over(tmp_path):
    store = _store(tmp_path)
    (tmp_path / "abc.json").write_text("{ not json")
    assert store.get("abc") is None
    store.put("abc", [1])
    assert store.get("abc") == [1]
    assert not list(tmp_path.glob("*.part"))


def test_room_in_memory_keeps_the_most_recently_used(tmp_path):
    store = _store(tmp_path, in_memory=2)
    store.put("a", 1)
    store.put("b", 2)
    store.get("a")
    store.put("c", 3)
    assert list(store._memory) == ["a", "c"]
    assert store.get("b") == 2                       # no longer in memory, still on disk
    assert _store(tmp_path)._memory == {}            # and a store given no room holds nothing in memory


def test_the_key_names_everything_the_analysis_depends_on():
    asked = dict(filename="part.step", family_hint="forged", pull_direction=None, strategy="balanced", user_processes=[], face_graph_max_faces=20000)
    key = analysis_key("f" * 64, **asked)
    assert key == analysis_key("f" * 64, **asked) and len(key) == 64
    others = [
        analysis_key("e" * 64, **asked),
        analysis_key("f" * 64, **{**asked, "family_hint": "machined"}),
        analysis_key("f" * 64, **{**asked, "pull_direction": (0.0, 0.0, 1.0)}),
        analysis_key("f" * 64, **{**asked, "strategy": "aggressive"}),
        analysis_key("f" * 64, **{**asked, "user_processes": [{"processName": "CNC Milling"}]}),
        analysis_key("f" * 64, **{**asked, "filename": "part.stl"}),
        analysis_key("f" * 64, **{**asked, "face_graph_max_faces": 5000}),
    ]
    assert len({key, *others}) == 8


def test_a_change_to_the_engines_code_changes_every_key(monkeypatch):
    asked = dict(family_hint="", pull_direction=None, strategy="balanced", user_processes=[])
    before = analysis_key("f" * 64, **asked)
    real = kept_results.Path.read_bytes
    monkeypatch.setattr(kept_results.Path, "read_bytes", lambda self: real(self) + b"\n# edited" if self.name == "wall_thickness.py" else real(self))
    kept_results.engine_digest.cache_clear()
    try:
        assert analysis_key("f" * 64, **asked) != before
    finally:
        monkeypatch.undo()
        kept_results.engine_digest.cache_clear()
    assert analysis_key("f" * 64, **asked) == before


def test_the_reference_data_and_the_pinned_libraries_are_part_of_the_engine(monkeypatch):
    for name in ("reference_features.json", "requirements.txt"):
        before = kept_results.engine_digest()
        real = kept_results.Path.read_bytes
        monkeypatch.setattr(kept_results.Path, "read_bytes", lambda self, name=name, real=real: real(self) + b" " if self.name == name else real(self))
        kept_results.engine_digest.cache_clear()
        try:
            assert kept_results.engine_digest() != before, name
        finally:
            monkeypatch.undo()
            kept_results.engine_digest.cache_clear()


def test_a_test_file_is_not_engine_code(monkeypatch):
    before = kept_results.engine_digest()
    real = kept_results.Path.read_bytes
    monkeypatch.setattr(kept_results.Path, "read_bytes", lambda self: real(self) + b"\n# edited" if "test" in self.parts else real(self))
    kept_results.engine_digest.cache_clear()
    try:
        assert kept_results.engine_digest() == before
    finally:
        monkeypatch.undo()
        kept_results.engine_digest.cache_clear()


def test_what_is_written_is_plain_json(tmp_path):
    _store(tmp_path).put("abc", {"a": 1})
    assert json.loads((tmp_path / "abc.json").read_text())["value"] == {"a": 1}


def test_a_key_is_worked_by_one_asker_at_a_time_and_the_one_that_waited_reads_what_was_kept(tmp_path):
    store = _store(tmp_path)
    working, finish, seen = threading.Event(), threading.Event(), []

    def first():
        with store.once("model") as waited:
            seen.append(("first", waited))
            working.set()
            finish.wait(5)
            store.put("model", {"programs": 3})

    def second():
        working.wait(5)
        with store.once("model") as waited:
            seen.append(("second", waited, store.get("model")))

    askers = [threading.Thread(target=first), threading.Thread(target=second)]
    for asker in askers:
        asker.start()
    working.wait(5)
    # Another model is not held up by the one being worked.
    with store.once("another model") as waited:
        assert waited is False
    time.sleep(0.05)
    assert seen == [("first", False)]
    finish.set()
    for asker in askers:
        asker.join(5)
    assert seen == [("first", False), ("second", True, {"programs": 3})]
    assert store._working == {}


def test_work_that_failed_leaves_the_key_free_for_the_next_asker(tmp_path):
    store = _store(tmp_path)
    try:
        with store.once("model"):
            raise ValueError("the model could not be read")
    except ValueError:
        pass
    with store.once("model") as waited:
        assert waited is False and store.get("model") is None
