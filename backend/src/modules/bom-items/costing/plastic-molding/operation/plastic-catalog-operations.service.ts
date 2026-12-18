import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../../../common/database/database.service';
import { RateResolutionService } from '../../../services/rate-resolution.service';
import { catalogRowsByProcess } from '../../shared/catalog-rows-by-process';
import type { ProcessLineCost } from '../../../dto/cost-breakdown.dto';
import type { FeatureRules } from '../plastic-reference';
import {
  resolvePlasticCatalogOperations,
  type PlasticFeature,
} from './plastic-catalog-operation-resolver';
import {
  resolveRouteFeatureRecognition,
  type RouteFeatureRecognition,
} from './route-feature-recognition';

export interface PlasticFeatureGraph {
  schema: string;
  items: PlasticFeature[];
  not_yet_recognized: string[];
  unclassified_faces: number;
}

const SCHEMA = 'plastic_feature_graph_v1';

export interface PlasticAttachResult {
  warnings: string[];
  featureRecognition: RouteFeatureRecognition | null;
}

@Injectable()
export class PlasticCatalogOperationsService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly rateResolutionService: RateResolutionService,
  ) {}

  async attach(input: {
    lines: ProcessLineCost[];
    graph: PlasticFeatureGraph | null | undefined;
    rules: FeatureRules | null;
    family: string;
    accessToken: string;
  }): Promise<PlasticAttachResult> {
    const { lines, graph, rules, family, accessToken } = input;
    const none = (warnings: string[]): PlasticAttachResult => ({
      warnings,
      featureRecognition: null,
    });
    if (!graph || graph.schema !== SCHEMA || lines.length === 0) return none([]);
    const warnings: string[] = [];
    if (graph.not_yet_recognized.length > 0) {
      warnings.push(
        `Not assessed from the CAD yet: ${graph.not_yet_recognized.join(', ')}. Their operations (cores, lifters, slides, trimming) are not in the catalog operations shown.`,
      );
    }
    if (graph.items.length === 0) return none(warnings);

    const client = this.databaseService.getClient(accessToken);
    const classOf = (l: ProcessLineCost) => l.hostMachineClass ?? l.machineClass;
    const identities = await this.rateResolutionService.resolveProcessIdentities(
      accessToken,
      [...new Set(lines.map(classOf))],
      family,
    );
    const canonicalIds = [
      ...new Set(
        Object.values(identities)
          .map((i) => i.canonicalProcessId)
          .filter((id): id is string => !!id),
      ),
    ].sort();
    if (canonicalIds.length === 0) return none(warnings);

    const catalog = await catalogRowsByProcess(client, canonicalIds);
    if ('error' in catalog)
      return none([
        ...warnings,
        `Catalog operations not shown: process_taxonomy_operations could not be read (${catalog.error}).`,
      ]);

    let featureRecognition: RouteFeatureRecognition | null = null;
    for (const line of lines) {
      if (line.catalogOperations?.length) continue;
      const canonicalId = identities[classOf(line)]?.canonicalProcessId;
      const catalogRaw = canonicalId ? catalog.get(canonicalId) : undefined;
      if (!catalogRaw?.length) continue;
      const operations = resolvePlasticCatalogOperations({
        catalogRaw,
        features: graph.items,
        rules,
      });
      if (operations.length > 0) line.catalogOperations = operations;
      featureRecognition ??= resolveRouteFeatureRecognition({
        catalogRaw,
        features: graph.items,
        notYetRecognized: graph.not_yet_recognized,
        operations,
      });
    }
    return { warnings, featureRecognition };
  }
}
