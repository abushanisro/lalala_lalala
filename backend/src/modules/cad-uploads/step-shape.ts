/**
 * Whether a STEP file holds a 3D shape at all, read from its text. A specification or requirement item that a CAD system lists in an
 * assembly (NX writes an anodizing spec as a product whose shape representation is a placement and nothing else) holds no solid,
 * no shell and no face: the import used to store it as a part's own STEP file, a model with nothing in it.
 *
 * The test is on the STEP entities that carry geometry a part is made of (ISO 10303-42 / AP214 / AP242): solids, shells, faces and
 * tessellated (mesh) items. A file with none of them has nothing to draw, measure or make. Conservative on purpose: any one of them
 * makes the file a shape, so a real part is never taken for a specification.
 */
const SHAPE_ENTITIES = [
  'MANIFOLD_SOLID_BREP',
  'BREP_WITH_VOIDS',
  'FACETED_BREP',
  'SHELL_BASED_SURFACE_MODEL',
  'OPEN_SHELL',
  'CLOSED_SHELL',
  'ADVANCED_FACE',
  'FACE_SURFACE',
  'TESSELLATED_SOLID',
  'TESSELLATED_SHELL',
  'TRIANGULATED_FACE',
  'COMPLEX_TRIANGULATED_FACE',
] as const;

// Anywhere in an instance, so a complex instance "#5 = ( ... MANIFOLD_SOLID_BREP(...) ... )" counts too.
const SHAPE_ENTITY = new RegExp(`\\b(?:${SHAPE_ENTITIES.join('|')})\\s*\\(`, 'i');

/** True when the STEP text holds no solid, shell, face or mesh: a product listed by name only. False for anything that is not STEP. */
export function stepHoldsNoShape(text: string): boolean {
  if (!/^\s*ISO-10303-21\s*;/.test(text) || !/\bDATA\s*;/.test(text)) return false;
  return !SHAPE_ENTITY.test(text);
}
