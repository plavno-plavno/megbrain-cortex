import { ContactsError, validateContacts } from './contacts';

describe('validateContacts', () => {
  it('принимает номер E.164 и канал WhatsApp', () => {
    expect(
      validateContacts({ phone: '+375291234567', channel: 'whatsapp' }),
    ).toEqual({
      phone: '+375291234567',
      channel: 'whatsapp',
    });
  });
  it('убирает пробелы и дефисы', () => {
    expect(
      validateContacts({ phone: '+375 (29) 123-45-67', channel: 'email' })
        .phone,
    ).toBe('+375291234567');
  });
  it.each(['375291234567', '+0123456789', '+12', 'abc'])(
    'отклоняет %s',
    (phone) => {
      expect(() => validateContacts({ phone, channel: 'email' })).toThrow(
        ContactsError,
      );
    },
  );
  it('WhatsApp без номера отклоняется', () => {
    expect(() =>
      validateContacts({ phone: null, channel: 'whatsapp' }),
    ).toThrow(/requires a phone/);
  });
  it('номер можно убрать', () => {
    expect(validateContacts({ phone: null, channel: 'email' })).toEqual({
      phone: null,
      channel: 'email',
    });
  });
  it('неизвестный канал', () => {
    expect(() => validateContacts({ channel: 'sms' })).toThrow(ContactsError);
  });
});
