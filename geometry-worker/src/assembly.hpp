// The assembly structure of a STEP file, read through XDE. A STEP assembly is part *definitions* plus *instances* that reference
// them; reading it as one merged shape loses that. Here instances of one definition under one parent collapse into a node with a
// quantity, and each distinct part definition is returned once, so it is measured and exported once however often it is used.
// A product is one part, whatever its shape is made of: one written as several bodies in representations of their own (a solid
// with loose surfaces beside it) comes back from the kernel as if it were an assembly of a "SOLID" and a "COMPOUND". It is read
// as one part, made of its solid bodies.
// Port of cad-engine/shared/assembly.py.
#pragma once

#include <array>
#include <map>
#include <string>
#include <vector>

#include <TopoDS_Shape.hxx>

namespace gw {

constexpr int kMaxDepth = 64;  // real product trees are a few levels deep; this stops a hostile file exhausting the stack

// Specification: a product listed by name only, with no solid and no surface (a CAD system's specification, requirement or
// note item, written as a placement and nothing else). A line of the bill of materials with no shape and no file of its own.
enum class Kind { Part, Assembly, EmptyAssembly, Specification };

struct Node {
  std::string definition;  // document-unique id (label entry, with the file prefix) of the definition this node instances
  std::string name;
  Kind kind = Kind::Part;
  long quantity = 1;
  // Where each instance sits in its parent's frame, one entry per instance: the matrix row by row (r11 .. r33), then the
  // translation (tx ty tz) in mm. Empty for a root. As cad-engine/shared/assembly.py Node.placements.
  std::vector<std::array<double, 12>> placements;
  std::vector<Node> children;  // empty unless kind == Assembly
};

struct Assembly {
  std::vector<Node> roots;
  // part definition id -> its shape (kind == Part only, one per definition), in first-seen order via `order`
  std::map<std::string, TopoDS_Shape> shapes;
  std::vector<std::string> order;
};

// `prefix` keeps definition ids unique when several files are read together ("0:", "1:", ...). Throws StepError.
Assembly read_assembly(const std::string& step_path, const std::string& prefix);

// Total quantity of every part definition: quantities multiply down each path. Keys come back in first-seen (depth-first) order.
std::vector<std::pair<std::string, long>> part_totals(const std::vector<Node>& roots);

const char* kind_name(Kind kind);

}  // namespace gw
