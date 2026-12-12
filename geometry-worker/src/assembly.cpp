#include "assembly.hpp"

#include <array>
#include <cmath>
#include <fstream>
#include <iterator>
#include <optional>
#include <set>

#include <BRep_Builder.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDF_Tool.hxx>
#include <TDataStd_Name.hxx>
#include <TopLoc_Location.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS_Compound.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <gp_Trsf.hxx>

#include "step_io.hpp"

namespace gw {

namespace {

// OCCT stores names as UTF-16; the report is UTF-8.
std::string to_utf8(const TCollection_ExtendedString& text) {
  std::string out;
  const Standard_ExtString units = text.ToExtString();
  const int n = text.Length();
  for (int i = 0; i < n; ++i) {
    unsigned code = units[i];
    if (code >= 0xD800 && code < 0xDC00 && i + 1 < n && units[i + 1] >= 0xDC00 && units[i + 1] < 0xE000) {
      code = 0x10000 + ((code - 0xD800) << 10) + (units[++i] - 0xDC00);
    }
    if (code < 0x80) {
      out += static_cast<char>(code);
    } else if (code < 0x800) {
      out += static_cast<char>(0xC0 | (code >> 6));
      out += static_cast<char>(0x80 | (code & 0x3F));
    } else if (code < 0x10000) {
      out += static_cast<char>(0xE0 | (code >> 12));
      out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (code & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (code >> 18));
      out += static_cast<char>(0x80 | ((code >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (code & 0x3F));
    }
  }
  return out;
}

std::string label_name(const TDF_Label& label) {
  Handle(TDataStd_Name) name;
  if (label.FindAttribute(TDataStd_Name::GetID(), name)) return to_utf8(name->Get());
  return {};
}

std::string entry_of(const TDF_Label& label, const std::string& prefix) {
  TCollection_AsciiString text;
  TDF_Tool::Entry(label, text);
  return prefix + text.ToCString();
}

// What the kernel calls a shape that has no product of its own: the kind of shape it is, in the order of TopAbs_ShapeEnum.
constexpr std::array<const char*, 8> kBodyNames{"COMPOUND", "COMPSOLID", "SOLID", "SHELL", "FACE", "WIRE", "EDGE", "VERTEX"};

bool is_space(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }

// The names among kBodyNames that a product of the file really carries (= PRODUCT ( 'SOLID' ...): a kernel that writes an
// unnamed part names its product "SOLID". A label of such a name is then a product placed in an assembly, not a body.
std::set<std::string> products_named_as_bodies(const std::string& step_path) {
  std::set<std::string> found;
  std::ifstream file(step_path, std::ios::binary);
  const std::string text((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
  static const std::string word = "PRODUCT";
  for (size_t at = text.find(word); at != std::string::npos; at = text.find(word, at + word.size())) {
    size_t before = at;
    while (before > 0 && is_space(text[before - 1])) --before;
    if (before == 0 || text[before - 1] != '=') continue;                      // "#12 = PRODUCT (", not PRODUCT_DEFINITION or a word in a string
    size_t i = at + word.size();
    while (i < text.size() && is_space(text[i])) ++i;
    if (i >= text.size() || text[i] != '(') continue;
    ++i;
    while (i < text.size() && is_space(text[i])) ++i;
    if (i >= text.size() || text[i] != '\'') continue;
    const size_t end = text.find('\'', i + 1);
    if (end == std::string::npos) continue;
    const std::string name = text.substr(i + 1, end - i - 1);
    for (const char* body : kBodyNames) {
      if (name == body) found.insert(name);
    }
  }
  return found;
}

bool holds(const TopoDS_Shape& shape, TopAbs_ShapeEnum kind) { return TopExp_Explorer(shape, kind).More(); }

// The shapes of the components, as they sit in their product, when every one of them is a body of that product and not a
// product of its own: it is not an assembly, and it carries the name the kernel gives a shape nobody named, which no
// product of the file has. Nothing as soon as one component is a product: the label is an assembly.
std::optional<std::vector<TopoDS_Shape>> bodies_of(const Handle(XCAFDoc_ShapeTool)& tool, const TDF_LabelSequence& components,
                                                    const std::set<std::string>& products_named_as_bodies) {
  std::vector<TopoDS_Shape> bodies;
  for (int i = 1; i <= components.Length(); ++i) {
    const TDF_Label& component = components.Value(i);
    TDF_Label body;
    if (!tool->IsReference(component) || !tool->GetReferredShape(component, body) || tool->IsAssembly(body)) return std::nullopt;
    const TopoDS_Shape shape = tool->GetShape(component);
    if (shape.IsNull()) return std::nullopt;
    const size_t kind = static_cast<size_t>(shape.ShapeType());
    const std::string name = label_name(body);
    if (kind >= kBodyNames.size() || name != kBodyNames[kind] || products_named_as_bodies.count(name) != 0) return std::nullopt;
    bodies.push_back(shape);
  }
  return bodies;
}

// The shape of a part given as several bodies: its solid bodies. Loose surfaces written beside a solid are not what is made,
// and are left out: kept, they would be measured as area the part does not have. A part with no solid body at all is its
// surfaces, as a part of one surface body is. One with neither has nothing to measure or to make.
TopoDS_Shape part_shape(const std::vector<TopoDS_Shape>& bodies, const std::string& name) {
  std::vector<TopoDS_Shape> kept;
  for (const TopoDS_Shape& body : bodies) {
    if (holds(body, TopAbs_SOLID)) kept.push_back(body);
  }
  if (kept.empty()) {
    for (const TopoDS_Shape& body : bodies) {
      if (holds(body, TopAbs_FACE)) kept.push_back(body);
    }
  }
  if (kept.empty()) throw StepError("Part '" + name + "' has no solid and no surface");
  if (kept.size() == 1) return kept.front();
  TopoDS_Compound whole;
  BRep_Builder builder;
  builder.MakeCompound(whole);
  for (const TopoDS_Shape& body : kept) builder.Add(whole, body);
  return whole;
}

}  // namespace

const char* kind_name(Kind kind) {
  switch (kind) {
    case Kind::Part: return "part";
    case Kind::Assembly: return "assembly";
    case Kind::EmptyAssembly: return "empty_assembly";
    case Kind::Specification: return "specification";
  }
  return "part";
}

Assembly read_assembly(const std::string& step_path, const std::string& prefix) {
  Handle(TDocStd_Document) doc = read_document(step_path);
  Handle(XCAFDoc_ShapeTool) tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  Assembly assembly;
  const std::set<std::string> named_as_bodies = products_named_as_bodies(step_path);

  struct Builder {
    const Handle(XCAFDoc_ShapeTool)& tool;
    const std::string& prefix;
    Assembly& out;
    const std::set<std::string>& named_as_bodies;

    // The instance's own location (its transformation inside its parent): the matrix row by row, then the translation in mm.
    // The kernel's matrix already carries the scale factor of a mirrored or scaled placement (gp_Trsf::Value). Rounded as
    // cad-engine/shared/assembly.py placement_numbers rounds.
    static std::array<double, 12> placement_of(const TDF_Label& component) {
      const gp_Trsf trsf = XCAFDoc_ShapeTool::GetLocation(component).Transformation();
      std::array<double, 12> numbers{};
      size_t at = 0;
      for (int row = 1; row <= 3; ++row) {
        for (int col = 1; col <= 3; ++col) numbers[at++] = std::round(trsf.Value(row, col) * 1e9) / 1e9;
      }
      for (int row = 1; row <= 3; ++row) numbers[at++] = std::round(trsf.Value(row, 4) * 1e6) / 1e6;
      return numbers;
    }

    Node build(const TDF_Label& label, int depth) {
      if (depth > kMaxDepth) throw StepError("Assembly nested deeper than " + std::to_string(kMaxDepth) + " levels");
      TDF_Label definition;
      if (tool->IsReference(label)) {
        tool->GetReferredShape(label, definition);
      } else {
        definition = label;
      }
      const std::string key = entry_of(definition, prefix);
      std::string name = label_name(definition);
      if (name.empty()) name = key;

      Node node;
      node.definition = key;
      node.name = name;
      if (!tool->IsAssembly(definition)) {
        TopoDS_Shape shape = tool->GetShape(definition);
        if (shape.IsNull() || !(holds(shape, TopAbs_SOLID) || holds(shape, TopAbs_FACE))) {
          node.kind = Kind::Specification;
          return node;
        }
        if (out.shapes.emplace(key, shape).second) out.order.push_back(key);
        node.kind = Kind::Part;
        return node;
      }

      TDF_LabelSequence components;
      tool->GetComponents(definition, components);
      if (components.Length() == 0) {
        node.kind = Kind::EmptyAssembly;
        return node;
      }
      // One product whose shape came back as several bodies (a solid with loose surfaces beside it, each written as a
      // representation of its own): one part, never an assembly of "SOLID" and "COMPOUND".
      if (const auto bodies = bodies_of(tool, components, named_as_bodies)) {
        if (out.shapes.emplace(key, part_shape(*bodies, name)).second) out.order.push_back(key);
        node.kind = Kind::Part;
        return node;
      }
      node.kind = Kind::Assembly;
      std::map<std::string, size_t> by_definition;  // definition id -> index in node.children (file order is kept)
      for (int i = 1; i <= components.Length(); ++i) {
        Node child = build(components.Value(i), depth + 1);
        const std::array<double, 12> placement = placement_of(components.Value(i));
        auto found = by_definition.find(child.definition);
        if (found != by_definition.end()) {
          node.children[found->second].quantity += 1;
          node.children[found->second].placements.push_back(placement);
        } else {
          child.placements.push_back(placement);
          by_definition.emplace(child.definition, node.children.size());
          node.children.push_back(std::move(child));
        }
      }
      return node;
    }
  } builder{tool, prefix, assembly, named_as_bodies};

  TDF_LabelSequence free_shapes;
  tool->GetFreeShapes(free_shapes);
  if (free_shapes.Length() == 0) throw StepError("STEP file contains no shapes");
  for (int i = 1; i <= free_shapes.Length(); ++i) assembly.roots.push_back(builder.build(free_shapes.Value(i), 0));
  return assembly;
}

std::vector<std::pair<std::string, long>> part_totals(const std::vector<Node>& roots) {
  std::vector<std::pair<std::string, long>> totals;
  std::map<std::string, size_t> index;
  struct Walk {
    std::vector<std::pair<std::string, long>>& totals;
    std::map<std::string, size_t>& index;
    void operator()(const Node& node, long factor) {
      factor *= node.quantity;
      if (node.kind == Kind::Part) {
        auto found = index.find(node.definition);
        if (found == index.end()) {
          index.emplace(node.definition, totals.size());
          totals.emplace_back(node.definition, factor);
        } else {
          totals[found->second].second += factor;
        }
      }
      for (const Node& child : node.children) (*this)(child, factor);
    }
  } walk{totals, index};
  for (const Node& root : roots) walk(root, 1);
  return totals;
}

}  // namespace gw
