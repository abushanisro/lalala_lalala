import { MACHINING_MATERIAL } from '../lookup/machining-material-hardness';

import type { MaterialClass } from '../process/cost-machining-engine';

/**
 * The material a cutting tool's reference row is looked up for.
 *
 * The reference tables key their rows by a material cut code (its integer part is the cut-code family) and a Brinell hardness. A part's
 * material record carries both (raw_materials.cut_code, hardness with its hardness_system): when it does, they are the key, and a
 * row of the part's own code can be read. A record with no code is keyed as the cutting data is today: by its material class, the
 * class's cut-code families and its representative hardness (MACHINING_MATERIAL). The basis says which, so a tool row says what it
 * was matched on.
 */
export interface MachiningMaterialKey {
  /** The part's own cut code, or the class's (read from the reference tables for it); null when neither is known. */
  cutCode: number | null;
  /** Brinell hardness to match rows by; null when the record has none in Brinell and the class has no representative value. */
  hardnessHb: number | null;
  /** The cut-code families a row of this material is in. */
  families: readonly number[];
  basis: 'material_record' | 'material_class';
  /** The key in words, for the tool row's source. */
  source: string;
}

/** The fields of a material record the key is taken from (MaterialResolutionService.resolveCutCode). */
export interface MaterialRecordKey {
  materialName?: string | null;
  cutCode?: number | null;
  hardness?: number | null;
  hardnessSystem?: string | null;
}

const BRINELL = /^(brinell|hb|hbw|bhn)$/i;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function machiningMaterialKey(matClass: MaterialClass, record?: MaterialRecordKey | null, classCutCode?: number | null): MachiningMaterialKey {
  const ofClass = MACHINING_MATERIAL[matClass];
  const classHb = finite(ofClass.hb) ? ofClass.hb : null;
  if (record && finite(record.cutCode)) {
    const ownHb = finite(record.hardness) && BRINELL.test((record.hardnessSystem ?? '').trim()) ? record.hardness : null;
    const name = record.materialName?.trim() ? record.materialName.trim() : 'the material record';
    return {
      cutCode: record.cutCode,
      hardnessHb: ownHb ?? classHb,
      families: [Math.trunc(record.cutCode)],
      basis: 'material_record',
      source: `${name}: cut code ${record.cutCode}${ownHb != null ? `, ${ownHb} HB` : classHb != null ? ` (no Brinell hardness on the record: the ${matClass} class value ${classHb} HB)` : ''} (raw_materials)`,
    };
  }
  return {
    cutCode: finite(classCutCode) ? classCutCode : null,
    hardnessHb: classHb,
    families: ofClass.cutCodeFamilies,
    basis: 'material_class',
    source: `material class ${matClass}: cut-code ${ofClass.cutCodeFamilies.length > 1 ? 'families' : 'family'} ${ofClass.cutCodeFamilies.join(', ')}${classHb != null ? `, ${classHb} HB` : ''} (the material record has no cut code)`,
  };
}
