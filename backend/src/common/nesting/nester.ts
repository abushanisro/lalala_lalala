import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

import { HttpStatus } from '@nestjs/common';

import { TryAgainLaterException } from '../http/try-again-later.exception';

export interface NestBody {
  outline_points_mm: number[][];
  holes_mm: Array<{ cx_mm: number; cy_mm: number; diameter_mm: number }>;
  sheet_width_mm: number;
  sheet_length_mm: number;
  quantity: number;
  kerf_mm: number;
  edge_margin_mm: number;
  allowed_rotations_deg?: number[];
}

export interface NestResult {
  sheet_width_mm: number;
  sheet_length_mm: number;
  parts_per_sheet: number;
  placements: Array<{ x_mm: number; y_mm: number; rotation_deg: number }>;
  utilization_pct: number;
  sheets_required: number | null;
  capped: boolean;
}

export type NestAnswer = { ok: true; result: NestResult } | { ok: false; reason: string };

export class NesterUnavailable extends Error {}

const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

let active = 0;
const waiting: Array<() => void> = [];

function envWhole(name: string, fallback: number): number {
  const configured = Number(process.env[name]);
  return Number.isInteger(configured) && configured > 0 ? configured : fallback;
}

function concurrencyLimit(): number {
  return envWhole(
    'NESTER_CONCURRENCY',
    Math.max(1, Math.floor(availableParallelism() / 2)),
  );
}

const RETRY_AFTER_SECONDS = 5;
const busy = (why: string) =>
  new TryAgainLaterException(
    HttpStatus.SERVICE_UNAVAILABLE,
    `The server is busy nesting other parts (${why}). Try again shortly.`,
    RETRY_AFTER_SECONDS,
  );

async function acquire(): Promise<void> {
  if (active < concurrencyLimit()) {
    active += 1;
    return;
  }
  if (waiting.length >= envWhole('NESTER_MAX_QUEUE', 64)) throw busy('queue full');
  await new Promise<void>((resolve, reject) => {
    const turn = () => {
      clearTimeout(timer);
      active += 1;
      resolve();
    };
    const timer = setTimeout(
      () => {
        const at = waiting.indexOf(turn);
        if (at >= 0) waiting.splice(at, 1);
        reject(busy('waited too long'));
      },
      envWhole('NESTER_QUEUE_WAIT_MS', 120_000),
    );
    waiting.push(turn);
  });
}

async function slot<T>(work: () => Promise<T>): Promise<T> {
  await acquire();
  try {
    return await work();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

export function nesterEnabled(): boolean {
  return process.env.NESTING_ENGINE === 'rust';
}

function isAnswer(value: unknown): value is NestAnswer {
  const v = value as Partial<{
    ok: unknown;
    reason: unknown;
    result: Partial<NestResult>;
  }> | null;
  if (!v || typeof v !== 'object') return false;
  if (v.ok === false) return typeof v.reason === 'string';
  const r = v.result;
  return (
    v.ok === true &&
    !!r &&
    typeof r.parts_per_sheet === 'number' &&
    Array.isArray(r.placements) &&
    typeof r.utilization_pct === 'number' &&
    typeof r.capped === 'boolean'
  );
}

export function runNester(
  body: NestBody,
  timeoutMs = Number(process.env.NESTER_TIMEOUT_MS) || 60_000,
): Promise<NestAnswer> {
  const bin = process.env.NESTER_BIN || '/usr/local/bin/nester';
  return slot(
    () =>
      new Promise<NestAnswer>((resolve, reject) => {
        const isWin = process.platform === 'win32';
        const child = spawn(
          bin,
          ['--deadline-ms', String(Math.max(1000, timeoutMs - 2000))],
          {
            env: isWin
              ? {
                  SystemRoot: process.env.SystemRoot,
                  COMSPEC: process.env.COMSPEC,
                  PATH: process.env.PATH,
                }
              : {},
            shell: isWin,
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        );
        let out = '';
        let err = '';
        let settled = false;
        const finish = (done: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          done();
        };
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          finish(() =>
            reject(
              new NesterUnavailable(
                `the nester did not answer within ${timeoutMs} ms and was killed`,
              ),
            ),
          );
        }, timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
          if (out.length > MAX_OUTPUT_BYTES) {
            child.kill('SIGKILL');
            finish(() =>
              reject(
                new NesterUnavailable('the nester answered with more data than allowed'),
              ),
            );
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          if (err.length < 2000) err += chunk.toString('utf8');
        });
        child.on('error', (error) =>
          finish(() =>
            reject(
              new NesterUnavailable(`cannot run the nester (${bin}): ${error.message}`),
            ),
          ),
        );
        child.on('close', (code, signal) =>
          finish(() => {
            if (code !== 0) {
              return reject(
                new NesterUnavailable(
                  `the nester ${signal ? `was stopped by ${signal}` : `exited with code ${code}`}: ${err.trim().slice(0, 300)}`,
                ),
              );
            }
            let answer: unknown;
            try {
              answer = JSON.parse(out);
            } catch {
              return reject(
                new NesterUnavailable(
                  'the nester answered with something that is not JSON',
                ),
              );
            }
            if (!isAnswer(answer))
              return reject(
                new NesterUnavailable('the nester answered outside its contract'),
              );
            resolve(answer);
          }),
        );
        child.stdin.on('error', () => undefined);
        child.stdin.end(JSON.stringify(body));
      }),
  );
}
