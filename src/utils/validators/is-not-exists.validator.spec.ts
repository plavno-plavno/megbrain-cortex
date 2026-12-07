import { IsNotExist } from './is-not-exists.validator';

/**
 * PN-87. The validator asked the database whether anything already holds the
 * value, with the value the request supplied — including when the request
 * supplied nothing. `findOne({ [property]: undefined })` drops the key, so it
 * returned the first row of the table and the field was reported as already
 * taken. POST /roles with no name answered 422 saying the name was in use, and
 * POST /organizations with no domain said the same about the domain: the right
 * status for the wrong reason, and with the flag this ticket sets, a 500.
 *
 * A blank value collides with nothing, and whether a required field may be
 * absent is @IsNotEmpty's business.
 */
describe('IsNotExist', () => {
  let findOne: jest.Mock;
  let validator: IsNotExist;

  const args = (property: string, object: object = {}) =>
    ({
      constraints: ['RoleEntity'],
      property,
      object,
    }) as any;

  beforeEach(() => {
    findOne = jest.fn(() => Promise.resolve(null));
    const dataSource = { getRepository: jest.fn(() => ({ findOne })) };
    validator = new IsNotExist(dataSource as any);
  });

  it.each([[undefined], [null], ['']])(
    'accepts a blank value (%p) without asking the database',
    async (value) => {
      await expect(
        validator.validate(value as any, args('name')),
      ).resolves.toBe(true);

      expect(findOne).not.toHaveBeenCalled();
    },
  );

  it('accepts a value nothing else holds', async () => {
    await expect(validator.validate('free', args('name'))).resolves.toBe(true);

    expect(findOne).toHaveBeenCalledWith({ where: { name: 'free' } });
  });

  it('rejects a value another row already holds', async () => {
    findOne.mockResolvedValue({ id: 5 });

    await expect(validator.validate('taken', args('name'))).resolves.toBe(
      false,
    );
  });

  it('still accepts the row updating itself', async () => {
    findOne.mockResolvedValue({ id: 5 });

    await expect(
      validator.validate('taken', args('name', { id: 5 })),
    ).resolves.toBe(true);
  });
});
