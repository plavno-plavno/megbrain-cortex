import { mergeDevicePolicy, normalizeFileTypes } from './device-policy';

describe('политика устройства по ролям', () => {
  it('роль запрещает открывать папки', () => {
    expect(
      mergeDevicePolicy([
        { allowRoots: false, allowWrite: false, uploadFileTypes: [] },
      ]),
    ).toEqual({
      allowRoots: false,
      allowWrite: false,
      uploadFileTypes: [],
    });
  });

  it('несколько ролей: булевы через «или», типы — объединение', () => {
    expect(
      mergeDevicePolicy([
        {
          allowRoots: false,
          allowWrite: true,
          uploadFileTypes: ['pdf', 'docx'],
        },
        {
          allowRoots: true,
          allowWrite: false,
          uploadFileTypes: ['xlsx', 'pdf'],
        },
      ]),
    ).toEqual({
      allowRoots: true,
      allowWrite: true,
      uploadFileTypes: ['docx', 'pdf', 'xlsx'],
    });
  });

  it('запись на этапе 1 сохраняется и отдаётся', () => {
    expect(mergeDevicePolicy([{ allowWrite: true }]).allowWrite).toBe(true);
  });

  it('без ролей — всё запрещено', () => {
    expect(mergeDevicePolicy([])).toEqual({
      allowRoots: false,
      allowWrite: false,
      uploadFileTypes: [],
    });
  });

  it('«*» поглощает остальные типы', () => {
    expect(
      mergeDevicePolicy([
        { uploadFileTypes: ['pdf'] },
        { uploadFileTypes: ['*'] },
      ]).uploadFileTypes,
    ).toEqual(['*']);
  });

  it('нормализация типов', () => {
    expect(normalizeFileTypes(['.PDF', 'docx', 'pdf'])).toEqual([
      'docx',
      'pdf',
    ]);
    expect(normalizeFileTypes(['../x'])).toBeUndefined();
  });
});
