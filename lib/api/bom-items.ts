import { apiClient } from './client';

export interface CADAnalysisResult {
  success: boolean;
  analysis: {
    id: string;
    partNumber?: string;
    analysisTimestamp: string;
    analysisVersion: string;
    optimizationStrategy: string;
    geometryFeatures: {
      volumeMm3?: number;
      surfaceAreaMm2?: number;
      complexityScore?: number;
      boundingBox?: any;
      manufacturingFeatures?: any;
      fullAnalysis?: any;
    };
    dfmAnalysis: {
      manufacturabilityScore?: number;
      difficultyLevel?: string;
      recommendedProcesses?: string[];
      warnings?: string[];
      aiInsights?: {
        costOptimization: string[];
        designImprovements: string[];
        materialSuggestions: string[];
        processRecommendations: string[];
      };
      competitiveAnalysis?: any;
      sustainabilityMetrics?: any;
      costFactors?: any;
      geometricConstraints?: any;
      manufacturingWarnings?: string[];
      fullAnalysis?: any;
    };
    memoryOptimization: {
      memoryReductionPercent?: number;
      processingTimeMs?: number;
      lodLevelsAvailable?: number;
      cacheEfficiency?: number;
      compressionRatio?: number;
      fullMetrics?: any;
    };
    analysisFreshness: string;
    manufacturingReadiness?: string;
  };
  processingTimeMs?: number;
  metadata?: { timestamp: string };
}

export const bomItemsApi = {
  /**
   * Get CAD analysis results for a BOM item
   */
  getCADAnalysis: async (bomItemId: string): Promise<CADAnalysisResult> => {
    const response = await apiClient.get<CADAnalysisResult>(
      `/bom-items/${bomItemId}/cad-analysis`
    );
    return response;
  },

  /**
   * Get file URL for a BOM item
   */
  getFileUrl: async (bomItemId: string, fileType: '3d' | '2d'): Promise<{ success: boolean; url: string }> => {
    const response = await apiClient.get<{ success: boolean; url: string }>(
      `/bom-items/${bomItemId}/file-url/${fileType}`
    );
    return response;
  }
};