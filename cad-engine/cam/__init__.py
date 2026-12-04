"""
CAM: machining time from motion, the second way a part's cycle time is found beside the costing calculators.

  gcode.py     reads an NC program (Fanuc-style G-code, as Mastercam and most CAM systems post it) into motion
  motion.py    times that motion on a machine: acceleration, jerk, cornering, arcs, rapids per axis, block rate
  nc_time.py   the whole program's time, by operation and by tool, with what it assumed and what it could not read

Pure Python: no geometry kernel, no I/O. The toolpaths this engine will generate are timed by the same motion model.
"""
