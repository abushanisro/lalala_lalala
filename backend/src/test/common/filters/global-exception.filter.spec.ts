import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { GlobalExceptionFilter } from '../../../common/filters/global-exception.filter';
import { TryAgainLaterException } from '../../../common/http/try-again-later.exception';
import { cadEngineNotAnswering } from '../../../modules/bom-items/services/auto-fill.service';

describe('GlobalExceptionFilter', () => {
  it('never logs or echoes the query string', () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const json = jest.fn();
    const response = { status: jest.fn().mockReturnValue({ json }), headersSent: false };
    const request = {
      url: '/api/health/probe?token=SECRET-TOKEN-123',
      method: 'GET',
      headers: {},
      ip: '127.0.0.1',
      get: () => 'jest',
      connection: {},
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(new UnauthorizedException(), host);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain('SECRET-TOKEN-123');
    expect(JSON.stringify(json.mock.calls)).not.toContain('SECRET-TOKEN-123');
    expect(json.mock.calls[0][0].metadata.path).toBe('/api/health/probe');
  });

  it("passes a refusal's machine-readable code and details to the client", () => {
    const json = jest.fn();
    const response = { status: jest.fn().mockReturnValue({ json }), headersSent: false };
    const request = {
      url: '/internal/bom-items/1',
      method: 'DELETE',
      headers: {},
      ip: '127.0.0.1',
      get: () => 'jest',
      connection: {},
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new ConflictException({
        code: 'BOM_ITEM_IN_PRODUCTION_LOTS',
        message: 'in use',
        details: { visibleLotIds: ['l1'], hiddenLotCount: 2 },
      }),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(json.mock.calls[0][0].error).toEqual({
      code: 'BOM_ITEM_IN_PRODUCTION_LOTS',
      message: 'in use',
      details: { visibleLotIds: ['l1'], hiddenLotCount: 2 },
    });
  });

  it('on /api/v1 sends the same refusal as problem details, with its code and details', () => {
    const json = jest.fn();
    const type = jest.fn().mockReturnValue({ json });
    const response = { status: jest.fn().mockReturnValue({ type }), headersSent: false };
    const request = {
      url: '/api/v1/bom-items/1',
      originalUrl: '/api/v1/bom-items/1?x=1',
      method: 'DELETE',
      headers: { 'x-request-id': 'r1' },
      ip: '127.0.0.1',
      get: () => 'jest',
      connection: {},
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as unknown as ArgumentsHost;

    new GlobalExceptionFilter().catch(
      new ConflictException({
        code: 'BOM_ITEM_IN_PRODUCTION_LOTS',
        message: 'in use',
        details: { visibleLotIds: ['l1'], hiddenLotCount: 2 },
      }),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(type).toHaveBeenCalledWith('application/problem+json');
    expect(json.mock.calls[0][0]).toMatchObject({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      detail: 'in use',
      instance: '/api/v1/bom-items/1',
      code: 'BOM_ITEM_IN_PRODUCTION_LOTS',
      details: { visibleLotIds: ['l1'], hiddenLotCount: 2 },
      requestId: 'r1',
    });
  });

  describe('server errors', () => {
    const DB_MESSAGE =
      "Quote rates unavailable: failed to read factory_quote_rates: Could not find the table 'public.factory_quote_rates' in the schema cache";

    function send(exception: unknown, headers: Record<string, string> = {}) {
      const lines: string[] = [];
      jest.spyOn(Logger.prototype, 'error').mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
      const json = jest.fn();
      const type = jest.fn().mockReturnValue({ json });
      const response = {
        status: jest.fn().mockReturnValue({ type, json }),
        setHeader: jest.fn(),
        headersSent: false,
      };
      const request = {
        url: '/api/v1/quote-rates',
        originalUrl: '/api/v1/quote-rates',
        method: 'GET',
        headers,
        ip: '127.0.0.1',
        get: () => 'jest',
        connection: {},
      };
      const host = {
        switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
      } as unknown as ArgumentsHost;
      new GlobalExceptionFilter().catch(exception, host);
      return {
        body: json.mock.calls[0][0] as Record<string, unknown>,
        status: response.status.mock.calls[0][0] as number,
        log: lines.join('\n'),
      };
    }

    afterEach(() => jest.restoreAllMocks());

    it('hides the database message from the client, gives a reference, and logs the message under it', () => {
      const { body, status, log } = send(new ServiceUnavailableException(DB_MESSAGE), {
        'x-request-id': 'req-42',
      });

      expect(status).toBe(503);
      expect(JSON.stringify(body)).not.toMatch(/factory_quote_rates|schema cache/);
      expect(body.detail).toContain('reference req-42');
      expect(body.requestId).toBe('req-42');
      expect(log).toContain('schema cache');
      expect(log).toContain('req-42');
    });

    it('makes a reference when the request has none, the same in the reply and the log', () => {
      const { body, log } = send(
        new Error('column bom_items.blank_model_path does not exist'),
      );

      expect(body.status).toBe(500);
      expect(JSON.stringify(body)).not.toContain('blank_model_path');
      expect(typeof body.requestId).toBe('string');
      expect(body.detail).toContain(`reference ${body.requestId as string}`);
      expect(log).toContain(body.requestId as string);
    });

    it('also hides it on a plain InternalServerErrorException', () => {
      const { body } = send(
        new InternalServerErrorException(
          'Failed to save the PMI review: permission denied for table pmi_reviews',
        ),
      );
      expect(JSON.stringify(body)).not.toContain('pmi_reviews');
    });

    it("keeps a 5xx message written for the user: one with a code, and 'try again later'", () => {
      expect(
        send(
          new ServiceUnavailableException({
            code: 'AI_DISABLED',
            message: 'AI features are switched off by the operator.',
          }),
        ).body,
      ).toMatchObject({
        status: 503,
        code: 'AI_DISABLED',
        detail: 'AI features are switched off by the operator.',
      });
      expect(
        send(
          new TryAgainLaterException(
            HttpStatus.SERVICE_UNAVAILABLE,
            'The server is busy. Try again in a minute.',
            60,
          ),
        ).body,
      ).toMatchObject({
        status: 503,
        detail: 'The server is busy. Try again in a minute.',
      });
    });

    it('says that the CAD engine is not answering in those words, not as an unexplained failure with a reference', () => {
      const { body } = send(cadEngineNotAnswering('bracket.step', 'analysed'));
      expect(body).toMatchObject({
        status: 503,
        code: 'CAD_ENGINE_NOT_ANSWERING',
        detail:
          'The CAD engine is not answering, so bracket.step was not analysed. Nothing is wrong with the file: try again in a minute.',
      });
    });

    it('leaves client errors (4xx) as they are', () => {
      expect(send(new BadRequestException('Name is required')).body).toMatchObject({
        status: 400,
        detail: 'Name is required',
      });
    });

    it("hides the database's words in a client error (4xx) too: plain words by status, a reference, the words in the log", () => {
      const { body, status, log } = send(
        new BadRequestException(
          'Failed to update criteria: duplicate key value violates unique constraint "nomination_criteria_pkey"',
        ),
        { 'x-request-id': 'req-7' },
      );
      expect(status).toBe(400);
      expect(JSON.stringify(body)).not.toMatch(/duplicate key|nomination_criteria/);
      expect(body.detail).toBe(
        'The request could not be completed. If it keeps happening, contact support and quote reference req-7.',
      );
      expect(log).toContain('nomination_criteria_p');
      expect(log).toContain('req-7');
      expect(
        send(
          new ConflictException(
            'duplicate key value violates unique constraint "organizations_slug_key"',
          ),
        ).body.detail,
      ).toMatch(/^This conflicts with a record that already exists\. .*quote reference /);
      expect(
        send(
          new BadRequestException(
            "Failed to get production lots: Could not find the table 'public.production_lots' in the schema cache",
          ),
        ).body.detail,
      ).not.toContain('production_lots');
    });

    it("keeps a client error that only names a reference table the person asked for: those are not the database's words", () => {
      expect(
        send(new BadRequestException('No costing table "tblHoleTypes"')).body,
      ).toMatchObject({ status: 400, detail: 'No costing table "tblHoleTypes"' });
    });
  });
});
