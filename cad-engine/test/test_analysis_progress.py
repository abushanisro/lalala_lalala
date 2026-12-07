"""Progress of an analysis: its step and time always; percent and time left only from what an analysis of its kind took before."""
from shared import analysis_progress
from shared.analysis_progress import AnalysisProgress
from shared.kept_results import KeptResults


class _Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


def _progress(tmp_path, clock):
    return AnalysisProgress(KeptResults(tmp_path, ttl_seconds=3600, max_files=10), clock=clock)


def _run(progress, clock, run_id, kind, steps, completed=True):
    """A whole run: (step, seconds) in order."""
    token = progress.begin(run_id, kind, steps[0][0])
    for (_, seconds), following in zip(steps, steps[1:] + [None]):
        clock.now += seconds
        if following is not None:
            analysis_progress.step(following[0])
    progress.end(run_id, token, completed)


def test_the_first_analysis_of_a_kind_gives_its_step_and_time_and_no_made_up_numbers(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    token = progress.begin("r1", "forged", "Reading the model")
    clock.now += 2
    analysis_progress.step("Measuring the geometry")
    clock.now += 5
    assert progress.read("r1") == {"step": "Measuring the geometry", "elapsed_seconds": 7.0, "percent": None, "remaining_seconds": None}
    progress.end("r1", token, True)
    assert progress.read("r1") is None


def test_the_next_one_is_measured_against_what_the_last_took(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 60), ("Relating the features to each other", 30)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 5
    assert progress.read("r2") == {"step": "Reading the model", "elapsed_seconds": 5.0, "percent": 5, "remaining_seconds": 95}
    clock.now += 5
    analysis_progress.step("Measuring the geometry")
    clock.now += 30
    assert progress.read("r2") == {"step": "Measuring the geometry", "elapsed_seconds": 40.0, "percent": 40, "remaining_seconds": 60}
    progress.end("r2", token, True)


def test_a_slower_part_has_proportionally_more_time_left(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 60), ("Relating the features to each other", 30)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 20                                   # twice as long as last time
    analysis_progress.step("Measuring the geometry")
    clock.now += 60                                   # half way through a step now expected to take 120
    state = progress.read("r2")
    assert state["percent"] == 40 and state["remaining_seconds"] == 60 + 60
    progress.end("r2", token, True)


def test_a_step_that_overruns_never_reads_as_finished_and_gives_no_time_left(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 90)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 10
    analysis_progress.step("Measuring the geometry")
    clock.now += 500
    state = progress.read("r2")
    assert state["percent"] == 95 and state["remaining_seconds"] is None
    progress.end("r2", token, True)


def test_kinds_are_learned_apart_and_a_failed_run_teaches_nothing(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 90)])
    _run(progress, clock, "r2", "die_cast", [("Reading the model", 1), ("Measuring the geometry", 1)], completed=False)
    token = progress.begin("r3", "die_cast", "Reading the model")
    clock.now += 3
    assert progress.read("r3")["percent"] is None
    progress.end("r3", token, True)


def test_what_was_learned_outlives_the_process(tmp_path):
    clock = _Clock()
    _run(_progress(tmp_path, clock), clock, "r1", "", [("Reading the model", 10), ("Measuring the geometry", 30)])
    later = _progress(tmp_path, clock)
    token = later.begin("r2", "", "Reading the model")
    clock.now += 5
    assert later.read("r2")["percent"] == 12
    later.end("r2", token, True)


def test_a_step_named_outside_a_run_does_nothing():
    analysis_progress.step("Measuring the geometry")
