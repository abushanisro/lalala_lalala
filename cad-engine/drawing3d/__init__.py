"""A vector PDF drawing of a machined part, rebuilt as an exact solid and checked against the drawing.

Every size in the model is a dimension printed on the sheet; a model is `verified` only when every dimension, every
line of every view and every tolerance checks out, else it goes to an engineer (`needs_review`) or is not built.
The benchmark (bench.py) holds the pipeline to one rule above all: no `verified` model may differ from the part's own
CAD model (compare.py).
"""
