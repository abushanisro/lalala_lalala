import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../../../common/database/database.service';
import { resolveGdtCallouts } from '../costing/shared/physics/gdt-callouts';

import { resolveInspectionRule, SEVERITY_RANK } from '../costing/shared/physics/gdt-severity';
import type { GdtSeverity, InspectionMethod } from '../costing/shared/physics/gdt-severity';
import { InspectionKnowledgeService } from '../../manufacturing-knowledge/services/inspection-knowledge.service';
import type { GdtAnalysisDto, GdtFeatureDto } from '../dto/gdt-analysis.dto';


/** The GD&T analysis of a part: its tolerance callouts from the model or the drawing, each with its severity and inspection method. */
@Injectable()
export class GdtAnalysisService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly inspectionKnowledge: InspectionKnowledgeService,
  ) { }

  async getGdtAnalysis(id: string, accessToken: string): Promise<GdtAnalysisDto> {
    const client = this.databaseService.getClient(accessToken);
    const { data: rows, error } = await client
      .from("bom_items")
      .select("id, drawing_intelligence, feature_graph")
      .eq("id", id)
      .limit(1);
    if (error) throw new NotFoundException(`BOM item ${id} not found`);
    const item = Array.isArray(rows) ? rows[0] : rows;
    if (!item) throw new NotFoundException(`BOM item ${id} not found`);

    const di = (item as any).drawing_intelligence as Record<string, any> | null;
    const callouts = resolveGdtCallouts((item as any).feature_graph, di);
    const generalTolerance: string | null = di?.general_tolerances ?? null;

    const INSPECTION_PRIORITY: InspectionMethod[] = ["cmm", "height_gauge", "caliper", "visual"];

    if (callouts.length === 0) {
      return {
        bomItemId: id,
        source: "no_data",
        features: [],
        overallSeverity: null,
        maxCostImpactPercent: 0,
        maxCostImpactRange: "none",
        inspectionMethods: [],
        recommendedInspectionMethod: null,
        totalInspectionTimeMin: 0,
        analysisConfidence: 0,
        generalTolerance,
      };
    }

    // DB-backed rule bands (inspection_rules) with the code matrix as fallback —
    // the same resolution the cost engine's inspection line uses.
    const inspectionRules = await this.inspectionKnowledge.getInspectionRules(accessToken);
    const features: GdtFeatureDto[] = callouts.map((c) => ({
      type: c.type,
      toleranceMm: c.toleranceMm,
      datum: c.datum,
      confidence: c.confidence,
      ...resolveInspectionRule(inspectionRules, c.type, c.toleranceMm),
    }));

    const overallSeverity = features.reduce<GdtSeverity>(
      (best, f) => SEVERITY_RANK[f.severity] > SEVERITY_RANK[best] ? f.severity : best,
      "low",
    );

    const maxFeature = features.reduce((a, b) =>
      a.costImpactPercent >= b.costImpactPercent ? a : b,
    );

    const methodSet = new Set(features.map((f) => f.inspectionMethod));
    const inspectionMethods = INSPECTION_PRIORITY.filter((m) => methodSet.has(m));
    const recommendedInspectionMethod = inspectionMethods[0] ?? null;

    const totalInspectionTimeMin = features.reduce((s, f) => s + f.inspectionTimeMin, 0);

    const withConfidence = features.filter((f) => f.confidence !== null);
    const analysisConfidence =
      withConfidence.length > 0
        ? withConfidence.reduce((s, f) => s + (f.confidence as number), 0) / withConfidence.length
        : 0;

    return {
      bomItemId: id,
      source: callouts[0]!.source === "step_pmi" ? "step_pmi" : "drawing_intelligence",
      features,
      overallSeverity,
      maxCostImpactPercent: maxFeature.costImpactPercent,
      maxCostImpactRange: maxFeature.costImpactRange,
      inspectionMethods,
      recommendedInspectionMethod,
      totalInspectionTimeMin,
      analysisConfidence: Math.round(analysisConfidence * 100) / 100,
      generalTolerance,
    };
  }

}
