/**
 * Standardized API Response DTOs
 *
 * Ensures consistent response format across all endpoints
 * Following industry best practices for API contract design
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Standard API response wrapper for single resources
 */
export class ApiResponse<T> {
  @ApiProperty({ description: 'Response data' })
  data: T;

  @ApiPropertyOptional({ description: 'Error message if request failed' })
  error?: string | null;

  @ApiProperty({ description: 'Request timestamp' })
  timestamp: string;

  @ApiProperty({ description: 'Request correlation ID for tracing' })
  correlationId?: string;

  constructor(data: T, correlationId?: string) {
    this.data = data;
    this.error = null;
    this.timestamp = new Date().toISOString();
    this.correlationId = correlationId;
  }
}


/**
 * Helper to create successful single resource responses
 */
export function createResponse<T>(data: T, correlationId?: string): ApiResponse<T> {
  return new ApiResponse(data, correlationId);
}

