import { MyDevicesController } from './devices.controller';

it('exposes only the caller’s upload extensions without registering a device', async () => {
  const policyFor = jest.fn().mockResolvedValue({
    allowRoots: true,
    allowWrite: true,
    uploadFileTypes: ['jpg'],
  });
  const controller = new MyDevicesController({ policyFor } as never, {} as never);
  expect(
    await controller.uploadPolicy({ user: { id: 17 } } as never),
  ).toEqual({ uploadFileTypes: ['jpg'] });
  expect(policyFor).toHaveBeenCalledWith(17);
});
