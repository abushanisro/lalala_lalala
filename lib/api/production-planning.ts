/**
 * API functions for production planning: lot dates and status, processes by lot, process templates
 */

import { apiClient } from './client';

export const productionPlanningApi = {
  /**
   * Update production lot dates - for main planned task dates
   */
  updateProductionLotDates: async (
    lotId: string,
    dateData: {
      plannedStartDate?: string;
      plannedEndDate?: string;
    }
  ) => {
    return apiClient.put(
      `/production-lots/${lotId}`,
      dateData,
      {
        timeout: 20000, // Longer timeout for date updates
      }
    );
  },

  /**
   * Get all processes for a production lot
   */
getProcessesByLot: async (lotId: string, _useCache: boolean = true) => {
    return apiClient.get(
      `/production-processes/lot/${lotId}`
    );
  },

  /**
   * Get production lot by ID - includes main lot dates
   */
  getProductionLotById: async (lotId: string, _useCache: boolean = true) => {
    return apiClient.get(
      `/production-lots/${lotId}`
    );
  },

  /**
   * Prefetch related data for better UX
   */
  prefetchLotData: async (lotId: string) => {
    // Fire and forget - prefetch commonly accessed data
    Promise.all([
      productionPlanningApi.getProductionLotById(lotId),
      productionPlanningApi.getProcessesByLot(lotId),
    ]).catch(() => {

    });
  },

  /**
   * Batch update multiple lot dates (for bulk operations)
   */
  batchUpdateLotDates: async (
    updates: Array<{
      lotId: string;
      dateData: {
        plannedStartDate?: string;
        plannedEndDate?: string;
      };
    }>
  ) => {
    // Execute updates with limited concurrency to avoid overwhelming the server
    const BATCH_SIZE = 3;
    const results = [];

    for (let i = 0; i < updates.length; i += BATCH_SIZE) {
      const batch = updates.slice(i, i + BATCH_SIZE);
      const batchPromises = batch.map(update =>
        productionPlanningApi.updateProductionLotDates(update.lotId, update.dateData)
      );

      const batchResults = await Promise.allSettled(batchPromises);
      results.push(...batchResults);

      // Small delay between batches to respect rate limits
      if (i + BATCH_SIZE < updates.length) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    return results;
  },

  /**
   * Clear all production planning related cache
   */
  clearCache: () => {
    // No-op: handled by React Query
  },

  /**
   * Get cache statistics for debugging
   */
  getCacheStats: () => {
    return { size: 0, keys: [] };
  },

  /**
   * Update production lot status
   */
  updateLotStatus: async (lotId: string, status: string) => {
    return apiClient.put(
      `/production-lots/${lotId}`,
      { status }
    );
  },
};

