import {
  BadRequestException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';

import { messageOf } from '../../../modules/cost-studio/studio-tools';

describe('messageOf: what a failed tool call tells the model and the client', () => {
  it("keeps the service's own words for a refused request", () => {
    expect(messageOf(new BadRequestException('Name a grade.'))).toBe('Name a grade.');
  });

  it('hides the text of a server failure', () => {
    expect(
      messageOf(
        new InternalServerErrorException(
          'duplicate key value violates unique constraint "bom_items_pkey"',
        ),
      ),
    ).toBe('It did not answer.');
  });

  it('keeps a server failure that carries an explicit code', () => {
    expect(
      messageOf(new HttpException({ message: 'Engine busy', code: 'ENGINE_BUSY' }, 503)),
    ).toBe('Engine busy (ENGINE_BUSY)');
  });
});
