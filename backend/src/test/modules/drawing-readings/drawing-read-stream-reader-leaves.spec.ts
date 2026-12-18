import { EventEmitter } from 'node:events';

import { DrawingReadingsController } from '../../../modules/drawing-readings/drawing-readings.controller';
import { ReaderLeftError } from '../../../modules/drawing-readings/drawing-readings.service';

describe('POST /drawing-readings/streams when the reader leaves', () => {
  const response = () =>
    Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      write: jest.fn(),
      status() {
        return this;
      },
      set() {
        return this;
      },
      flushHeaders: () => undefined,
      end() {
        this.writableEnded = true;
      },
    });
  const file = { buffer: Buffer.from('%PDF-1.7'), originalname: 'part.pdf' } as never;
  const call = (read: jest.Mock, res: ReturnType<typeof response>) =>
    new DrawingReadingsController({ read } as never, {} as never).readStreamed(
      file,
      {},
      { id: 'user' },
      'token',
      'org',
      {},
      res as never,
    );

  it('tells the reading that the reader has left, and writes nothing to the closed stream', async () => {
    const res = response();
    const read = jest.fn(
      (
        _file: unknown,
        _caller: unknown,
        _note: unknown,
        _say: unknown,
        left: AbortSignal,
      ) =>
        new Promise((_resolve, reject) => {
          left.addEventListener('abort', () => {
            reject(new ReaderLeftError());
          });
        }),
    );
    const done = call(read, res);
    res.destroyed = true;
    res.emit('close');
    await done;
    expect((read.mock.calls[0]?.[4] as AbortSignal).aborted).toBe(true);
    expect(res.write).not.toHaveBeenCalled();
    expect(res.writableEnded).toBe(true);
  });

  it('does not take the stream closing after its answer for the reader leaving', async () => {
    const res = response();
    const read = jest
      .fn()
      .mockResolvedValue({ fileName: 'part.pdf', model: 'm', reading: {} });
    await call(read, res);
    res.emit('close');
    expect((read.mock.calls[0]?.[4] as AbortSignal).aborted).toBe(false);
    expect(res.write).toHaveBeenCalledTimes(1);
  });
});
