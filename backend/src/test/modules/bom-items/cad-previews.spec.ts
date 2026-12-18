import {
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';

import {
  CadPreviewsController,
  isStepUpload,
} from '../../../modules/bom-items/cad-previews.controller';
import { MeshTooLargeError } from '../../../modules/bom-items/services/step-converter.service';

const STEP = Buffer.from('ISO-10303-21;\nHEADER;\nENDSEC;\n');
const upload = (name: string, buffer: Buffer) =>
  ({ originalname: name, buffer }) as Express.Multer.File;
const engineSaid = (status: number) =>
  new AxiosError('engine', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: null,
  });

describe('a STEP file previewed before anything is created', () => {
  it('is told by its name and its first bytes', () => {
    expect(isStepUpload('Back cover.STEP', STEP)).toBe(true);
    expect(isStepUpload('part.stp', Buffer.concat([Buffer.from('\n  '), STEP]))).toBe(
      true,
    );
    expect(isStepUpload('part.step', Buffer.from('%PDF-1.7'))).toBe(false);
    expect(isStepUpload('part.pdf', STEP)).toBe(false);
  });

  it('answers the mesh the CAD engine makes of it, and stores nothing', async () => {
    const converter = {
      convertStepToStl: jest.fn(async () => Buffer.from('solid mesh')),
    };
    const answer = await new CadPreviewsController(converter as never).preview(
      upload('Back cover.STEP', STEP),
    );
    expect(converter.convertStepToStl).toHaveBeenCalledWith(STEP, 'Back cover.STEP');
    expect(answer.getHeaders()).toMatchObject({ type: 'model/stl', length: 10 });
  });

  it('says plainly what went wrong: not a STEP file, a file the engine cannot read, a model too large, the engine away', async () => {
    const failing = (error: unknown) =>
      new CadPreviewsController({
        convertStepToStl: jest.fn(async () => {
          throw error;
        }),
      } as never);
    await expect(
      failing(null).preview(upload('drawing.pdf', Buffer.from('%PDF'))),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    await expect(
      failing(engineSaid(422)).preview(upload('a.step', STEP)),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      failing(new MeshTooLargeError('big')).preview(upload('a.step', STEP)),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    await expect(
      failing(engineSaid(503)).preview(upload('a.step', STEP)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      failing(new Error('socket hang up')).preview(upload('a.step', STEP)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
