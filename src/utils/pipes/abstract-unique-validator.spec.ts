import { AbstractUniqueValidator } from './abstract-unique-validator';

/**
 * PN-87, the other half of the same mistake. This one counts rather than
 * finds, and the count was of the whole table whenever the value was absent:
 * the key is dropped from the where, `count()` returns everything, and
 * `count <= 0` is false — "already exists".
 *
 * That is what answered POST /roles with no name. @IsNotEmpty was on the
 * property all along and had the honest message; this constraint ran beside it
 * and, once the flag refuses an undefined, raised a 500 before the 422 could
 * be assembled.
 */
class TestUniqueValidator extends AbstractUniqueValidator {
  constructor(connection: any) {
    super(connection);
  }
}

describe('AbstractUniqueValidator', () => {
  let count: jest.Mock;
  let validator: TestUniqueValidator;

  const args = (value: unknown, constraints: unknown[] = ['RoleEntity']) =>
    ({
      constraints,
      property: 'name',
      value,
    }) as any;

  beforeEach(() => {
    count = jest.fn(() => Promise.resolve(0));
    validator = new TestUniqueValidator({
      getRepository: jest.fn(() => ({ count })),
    });
  });

  it.each([[undefined], [null], ['']])(
    'accepts a blank value (%p) without counting anything',
    async (value) => {
      await expect(validator.validate(value as any, args(value))).resolves.toBe(
        true,
      );

      expect(count).not.toHaveBeenCalled();
    },
  );

  it('accepts a value no row holds', async () => {
    await expect(validator.validate('free', args('free'))).resolves.toBe(true);

    expect(count).toHaveBeenCalledWith({ where: { name: 'free' } });
  });

  it('rejects a value some row holds', async () => {
    count.mockResolvedValue(1);

    await expect(validator.validate('taken', args('taken'))).resolves.toBe(
      false,
    );
  });

  it('leaves a custom condition to decide for itself', async () => {
    // It builds its own criteria and need not depend on this value at all, so
    // a blank one is not this guard's business.
    const condition = jest.fn(() => ({ organization: { id: 1 } }));

    await expect(
      validator.validate(
        undefined as any,
        args(undefined, ['RoleEntity', condition]),
      ),
    ).resolves.toBe(true);

    expect(condition).toHaveBeenCalled();
    expect(count).toHaveBeenCalledWith({ where: { organization: { id: 1 } } });
  });
});
