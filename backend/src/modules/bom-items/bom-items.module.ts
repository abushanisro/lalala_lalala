import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BOMItemsController } from './bom-items.controller';
import { BOMItemsService } from './bom-items.service';
import { BomItemCostingService } from './bom-item-costing.service';
import { HydroformingCostService } from './costing/hydroforming/hydroforming-cost.service';
import { RollFormingCostService } from './costing/roll-forming/roll-forming-cost.service';
import { StockMachiningCostService } from './costing/stock-machining/stock-machining-cost.service';
import { NestingCostService } from './services/nesting-cost.service';
import { GdtAnalysisService } from './services/gdt-analysis.service';
import { CostOverridesService } from './services/cost-overrides.service';
import { MachineRateService } from './services/machine-rate.service';
import { FileStorageService } from './services/file-storage.service';
import { StepConverterService } from './services/step-converter.service';
import { CadPreviewsController } from './cad-previews.controller';
import { PartModelFileService } from './services/part-model-file.service';
import { BomItemCostService } from './services/bom-item-cost.service';
import { CADAnalysisService } from './services/cad-analysis.service';
import { AutoFillService } from './services/auto-fill.service';
import { DFMScoringService } from './services/dfm-scoring.service';
import { MaterialIntelligenceService } from './services/material-intelligence.service';
import { RateResolutionService } from './services/rate-resolution.service';
import { CalculatorCatalogService } from './services/calculator-catalog.service';
import { MaterialResolutionService } from './services/material-resolution.service';
import { MachineDiscoveryService } from './services/machine-discovery.service';
import { BlankOptimizerService } from './costing/sheet-metal/machine/blank-optimizer.service';
import { SheetMetalLookupService } from './costing/sheet-metal/lookup/sheet-metal-lookup.service';
import { BomItemFillSimulationController } from './bom-item-fill-simulation.controller';
import { BomItemPullDirectionController } from './bom-item-pull-direction.controller';
import { BomItemStarsController } from './bom-item-stars.controller';
import { BomItemStarsService } from './services/bom-item-stars.service';
import { RawMaterialsModule } from '../raw-materials/raw-materials.module';
import { MaterialCostSnapshotService } from './services/material-cost-snapshot.service';
import { TimeActualsService } from './services/time-actuals.service';
import { ToolingCostSnapshotService } from './services/tooling-cost-snapshot.service';
import { TimeAccuracyController, TimeActualsController } from './time-actuals.controller';
import { ToolingCostsModule } from '../tooling-costs/tooling-costs.module';
import { CostTableService } from './services/cost-table.service';
import { ScenarioApplicationService } from './services/scenario-application.service';
import { RouteApplicationService } from './services/route-application.service';
import { AnalysisRunService } from './services/analysis-run.service';
import { BomItemReanalysisService } from './services/bom-item-reanalysis.service';
import { FillSimulationService } from './services/fill-simulation.service';
import { BlankModelService } from './services/blank-model.service';
import { NcProgramService } from './services/nc-program.service';
import { GeneratedNcProgramsController, NcProgramToolpathController, NcProgramsController, NcToolpathsController } from './nc-programs.controller';
import { PlasticPullDirectionService } from './services/plastic-pull-direction.service';
import { PlasticCatalogOperationsService } from './costing/plastic-molding/operation/plastic-catalog-operations.service';
import { SheetMetalCatalogOperationsService } from './costing/sheet-metal/operation/catalog-operations.service';
import { MachiningLookupService } from './costing/machining/lookup/machining-lookup.service';
import { SecondaryProcessService } from './services/secondary-process.service';
import { PlasticReferenceService } from './costing/plastic-molding/lookup/plastic-reference.service';
import { PartSummaryService } from './services/part-summary.service';
import { DesignGuidanceService } from './services/design-guidance.service';
import { PlasticDfmService } from './costing/plastic-molding/dfm/plastic-dfm.service';
import { MachiningDfmService } from './costing/machining/dfm/machining-dfm.service';
import { ForgingDfmService } from './costing/forging/dfm/forging-dfm.service';
import { PlasticRouteComparisonService } from './costing/plastic-molding/plastic-route-comparison.service';
import { CastingReferenceService } from './costing/casting/casting-reference.service';
import { SandReferenceService } from './costing/casting/sand/sand-reference.service';
import { FeatureToleranceService } from './services/feature-tolerance.service';
import { PmiReviewService } from './services/pmi-review.service';
import { ToleranceReferenceService } from './costing/shared/tolerance/tolerance-reference.service';
import { NreService } from './services/nre.service';
import { AnalysisStatusService } from './services/analysis-status.service';
import { DatabaseModule } from '../../common/database/database.module';
import { LoggerModule } from '../../common/logger/logger.module';
import { ManufacturingKnowledgeModule } from '../manufacturing-knowledge/manufacturing-knowledge.module';
import { ManufacturingRulesModule } from '../manufacturing-rules/manufacturing-rules.module';
import { ExchangeRateModule } from '../../common/exchange-rate/exchange-rate.module';
import { QuoteRatesModule } from '../../common/quote-rates/quote-rates.module';
import { MHRModule } from '../mhr/mhr.module';
import { SandCastingModule } from '../sand-casting/sand-casting.module';
import { SandMachineService } from './costing/casting/sand/sand-machine.service';
import { SandCatalogOperationsService } from './costing/casting/sand/sand-catalog-operations.service';
import { MachiningAllowanceService } from './costing/casting/machining-allowance.service';
import { SandCostService } from './costing/casting/sand/sand-cost.service';
import { InvestmentCostService } from './costing/casting/investment/investment-cost.service';
import { PowderMetalCostService } from './costing/powder-metal/powder-metal-cost.service';
import { CompositesCostService } from './costing/composites/composites-cost.service';
import { AdditiveCostService } from './costing/additive/additive-cost.service';
import { BarTubeCostService } from './costing/bar-tube/bar-tube-cost.service';
import { RotoBlowCostService } from './costing/roto-blow/roto-blow-cost.service';
import { AssemblyCostService } from './costing/assembly/assembly-cost.service';
import { PartAssemblyCostService } from './costing/part-assembly/part-assembly-cost.service';
import { InsertMoldingService } from './costing/plastic-molding/insert/insert-molding.service';
import { VacuumCastingService } from './costing/plastic-molding/vacuum-casting/vacuum-casting.service';
import { MultiShotService } from './costing/plastic-molding/multi-shot/multi-shot.service';
import { MultiSpindleCostService } from './costing/multi-spindle/multi-spindle-cost.service';
import { ForgingCostService } from './costing/forging/forging-cost.service';
import { InvestmentReferenceService } from './costing/casting/investment/investment-reference.service';
import { SandVariableOverridesService } from './costing/casting/sand/sand-variable-overrides.service';
import { SandVariableOverridesController } from './sand-variable-overrides.controller';
import { CalculatorFieldOverridesController } from './calculator-field-overrides.controller';
import { CalculatorFieldOverridesService } from './services/calculator-field-overrides.service';
import { SandSnapshotsService } from './costing/casting/sand/sand-snapshots.service';
import { SandSnapshotReviewController, SandSnapshotsController } from './sand-snapshots.controller';

import { PcbBoardAnalysisService } from './costing/pcb/board-graph/pcb-board-analysis.service';
import { PcbCostService } from './costing/pcb/pcb-cost.service';
// The board client lives in the electronics module until that module is retired (the PCB plan's last step); it holds no state of its own.
import { BoardExtractionClient } from './costing/pcb/board-graph/board-extraction.client';

@Module({
  imports: [DatabaseModule, LoggerModule, ConfigModule, ManufacturingKnowledgeModule, ManufacturingRulesModule, ExchangeRateModule, MHRModule, SandCastingModule, RawMaterialsModule, ToolingCostsModule, QuoteRatesModule],
  controllers: [CadPreviewsController, NcProgramsController, GeneratedNcProgramsController, NcProgramToolpathController, NcToolpathsController, BOMItemsController, TimeActualsController, TimeAccuracyController, BomItemStarsController, BomItemPullDirectionController, BomItemFillSimulationController, SandVariableOverridesController, CalculatorFieldOverridesController, SandSnapshotsController, SandSnapshotReviewController],
  providers: [BlankModelService, NcProgramService, TimeActualsService, BOMItemsService, BomItemCostingService, NestingCostService, GdtAnalysisService, CostOverridesService, MachineRateService, FileStorageService, StepConverterService, PartModelFileService, BomItemCostService, CADAnalysisService, AutoFillService, DFMScoringService, MaterialIntelligenceService, BlankOptimizerService, SheetMetalLookupService, MachiningLookupService, RateResolutionService, CalculatorCatalogService, MaterialResolutionService, MachineDiscoveryService, SecondaryProcessService, NreService, PlasticReferenceService, PlasticDfmService, MachiningDfmService, ForgingDfmService, PowderMetalCostService, CompositesCostService, AdditiveCostService, BarTubeCostService, RotoBlowCostService, AssemblyCostService, PartAssemblyCostService, InsertMoldingService, VacuumCastingService, MultiShotService, MultiSpindleCostService, PartSummaryService, DesignGuidanceService, PlasticRouteComparisonService, CastingReferenceService, SandReferenceService, SandMachineService, SandCostService, InvestmentReferenceService, InvestmentCostService, ForgingCostService, SandCatalogOperationsService, MachiningAllowanceService, SandVariableOverridesService, CalculatorFieldOverridesService, SandSnapshotsService, FeatureToleranceService, PmiReviewService, ToleranceReferenceService, SheetMetalCatalogOperationsService, PlasticCatalogOperationsService, PlasticPullDirectionService, BomItemReanalysisService, FillSimulationService, AnalysisRunService, RouteApplicationService, MaterialCostSnapshotService, ToolingCostSnapshotService, ScenarioApplicationService, CostTableService, HydroformingCostService, RollFormingCostService, StockMachiningCostService, AnalysisStatusService, BomItemStarsService, PcbBoardAnalysisService, BoardExtractionClient, PcbCostService],
  exports: [
    BOMItemsService, BomItemCostingService, NestingCostService, CostOverridesService, AnalysisStatusService, FileStorageService, BomItemCostService, CADAnalysisService, AutoFillService, SheetMetalLookupService, MachiningLookupService,
    // The cost workspace (modules/cost-studio) changes a part's inputs through these, the services that own them.
    ScenarioApplicationService, CalculatorFieldOverridesService, CostTableService,
    // A model the chat rebuilds is stored and analysed the way an uploaded one is.
    PartModelFileService, BomItemReanalysisService, AnalysisRunService,
    // The model preview queue (modules/model-previews) makes the mesh a browser shows from a stored model.
    StepConverterService,
    // The chat beside a part (modules/cost-studio) reads the part's design-for-manufacturing findings from the engines the part's own page asks.
    MachiningDfmService, ForgingDfmService, PlasticDfmService,
    // It reads what is required of a part's features, and what its process makes of it, from the service the part's own page asks.
    FeatureToleranceService, ToleranceReferenceService,
    BlankModelService,
    // The chats read a part's measured cycle times against their estimates from the service the part's own page asks.
    TimeActualsService,
    // The chat says a part's mass from its volume and its material's density, matched as the costing matches it.
    MaterialResolutionService,
  ],
})
export class BOMItemsModule {}
