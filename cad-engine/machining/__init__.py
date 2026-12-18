# The version of what the analysis reads off a machined part: its features and its stock (every file of this package). The backend
# stamps it on a machining part's analysis as MACHINING_FEATURES_VERSION and analyses the part again when it is another, so a change
# here with no step reaches no saved part. cam/planner_lock.py ties it to this package's code, and a backend spec to its own constant.
VERSION = "mf_v7"   # mf_v7 (2026-12-17): the analysis states a part's outside edges apart from its inside corners, by the angle their faces meet at (shared/edge_length.burr_edges)
# mf_v6 (2026-12-17): a hole, counterbore, countersink, chamfer or outer diameter keeps its measured diameter on its own occurrence (the entry's is its 0.1 mm size group)
# mf_v5 (2026-12-15): a cylinder face shorter than 0.02 mm along its axis is a sliver, not a hole (shared/machining_geometry.SLIVER_MM)
# mf_v4 (2026-12-15): a recessed floor narrower than 0.02 mm is a sliver, not a pocket (machining_feature_recognizer._SLIVER_FLOOR_MM)
# mf_v3 (2026-12-12): stock_envelope stk_v3 (a plate with a hole through its middle was measured along the hole)
