"""The drawing parser's route runs on the server's thread pool: its PDF text extraction is CPU work that held every other request to the
engine (health checks, part analyses) while one drawing was parsed, when it ran on the event loop."""
import inspect

from shared.drawing_analyzer import analyze_drawing


def test_the_drawing_route_is_not_run_on_the_event_loop():
    assert not inspect.iscoroutinefunction(analyze_drawing)
