/**
 * Raw Material Cost Calculation Constants (INR-Native)
 *
 * Industry-standard constants and validation rules for material costing
 * All monetary values in INR (₹)
 *
 * @author Manufacturing Cost Engineering Team
 * @version 2.0.0 (INR-Native)
 */

export const RAW_MATERIAL_COST_CONSTANTS = {
  /**
   * Precision settings for rounding calculations
   */
  PRECISION: {
    // 6 decimal places: costs are stored in USD per the engine's actual callers
    // (raw-material-cost.service.ts always resolves unitCost to USD before
    // calling calculate()). A cheap per-kg material in a low-value-currency
    // location (e.g. India, ~$0.0137/kg) produces sub-cent intermediate costs
    // (overheadCost ~$0.00005) that collapse to exactly 0 at 3-4 decimal
    // places — 6 keeps them representable. Matches the widened DECIMAL(18,6)
    // columns from migration 476.
    COST: 6,
    RATE: 6,
    USAGE: 2,           // 2 decimal places for usage amounts (e.g., 247.28 KG)
    PERCENTAGE: 2,      // 2 decimal places for percentages (e.g., 36.70%)
  },

  /**
   * Validation ranges for input parameters
   */
  VALIDATION: {
    UNIT_COST: {
      MIN: 0,
      MAX: 10000000,       // Maximum unit cost in INR (₹1 crore)
    },
    USAGE: {
      MIN: 0,
      MAX: 1000000000,    // Maximum usage amount
    },
    SCRAP: {
      MIN: 0,
      MAX: 100,           // Scrap percentage (0-100%)
    },
    OVERHEAD: {
      MIN: 0,
      MAX: 500,           // Overhead percentage (0-500%)
    },
    RECLAIM_RATE: {
      MIN: 0,
      MAX: 10000000,      // Maximum reclaim rate in INR
    },
  },

  /**
   * Default values
   */
  DEFAULTS: {
    RECLAIM_RATE: 0,
    UOM: 'KG',
    SCRAP: 0,
    OVERHEAD: 0,
  },

  /**
   * Common units of measure for Indian manufacturing
   */
  UNITS_OF_MEASURE: {
    // Weight (Mass)
    KG: 'Kilogram',
    G: 'Gram',
    MT: 'Metric Ton',      // Common in Indian industry
    QUINTAL: 'Quintal',    // 100 KG - common in India
    TON: 'Tonne',

    // Length
    M: 'Meter',
    CM: 'Centimeter',
    MM: 'Millimeter',
    FT: 'Foot',
    IN: 'Inch',

    // Area
    SQM: 'Square Meter',
    SQFT: 'Square Foot',

    // Volume
    L: 'Liter',
    ML: 'Milliliter',
    CUM: 'Cubic Meter',

    // Count
    EA: 'Each',
    PC: 'Piece',
    NOS: 'Numbers',        // Common in Indian industry
  } as const,

  /**
   * Material categories for Indian manufacturing
   */
  MATERIAL_CATEGORIES: {
    METALS_FERROUS: 'Metals - Ferrous',
    METALS_NON_FERROUS: 'Metals - Non Ferrous',
    PLASTICS: 'Plastics',
    COMPOSITES: 'Composites',
    RUBBER: 'Rubber',
    PAINT: 'Paint & Coatings',
    WOOD: 'Wood & Timber',
    CERAMICS: 'Ceramics',
    GLASS: 'Glass',
    TEXTILES: 'Textiles & Fabrics',
    CHEMICALS: 'Chemicals',
    ELECTRONICS: 'Electronic Components',
  } as const,

  /**
   * Common ferrous material types in India
   */
  FERROUS_TYPES: {
    STEEL_BILLET: 'Steel - Billet',
    STEEL_HOT_WORKED: 'Steel - Hot Worked',
    STEEL_COLD_DRAWN: 'Steel - Cold Drawn Bright',
    STAINLESS_STEEL: 'Stainless Steel',
    CAST_IRON: 'Cast Iron',
    MILD_STEEL: 'Mild Steel',
  } as const,

  /**
   * Common non-ferrous material types in India
   */
  NON_FERROUS_TYPES: {
    ALUMINUM: 'Aluminum',
    COPPER: 'Copper',
    BRASS: 'Brass',
    BRONZE: 'Bronze',
    ZINC: 'Zinc',
  } as const,
} as const;
