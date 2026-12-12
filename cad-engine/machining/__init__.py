# The version of what the analysis reads off a machined part: its features and its stock (every file of this package). The backend
# stamps it on a machining part's analysis as MACHINING_FEATURES_VERSION and analyses the part again when it is another, so a change
# here with no step reaches no saved part. cam/planner_lock.py ties it to this package's code, and a backend spec to its own constant.
VERSION = "mf_v3"   # mf_v3 (2026-12-12): stock_envelope stk_v3 (a plate with a hole through its middle was measured along the hole)
