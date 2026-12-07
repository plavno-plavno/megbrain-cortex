export type Channel = 'email' | 'whatsapp';

export const E164 = /^\+[1-9]\d{6,14}$/;

export class ContactsError extends Error {
  constructor(
    readonly code: 'invalid_phone' | 'invalid_channel',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Проверка изменения контактов: номер — E.164 или `null`; канал WhatsApp — только при номере.
 * Пробелы, скобки и дефисы в номере допускаются при вводе и убираются.
 */
export function validateContacts(input: {
  phone?: unknown;
  channel?: unknown;
}): {
  phone: string | null;
  channel: Channel;
} {
  let phone: string | null = null;
  if (input.phone !== null && input.phone !== undefined && input.phone !== '') {
    if (typeof input.phone !== 'string')
      throw new ContactsError('invalid_phone', 'phone must be a string');
    const p = input.phone.replace(/[\s()-]/g, '');
    if (!E164.test(p)) {
      throw new ContactsError(
        'invalid_phone',
        'phone must be in E.164 format, e.g. +375291234567',
      );
    }
    phone = p;
  }
  const channel = input.channel ?? 'email';
  if (channel !== 'email' && channel !== 'whatsapp') {
    throw new ContactsError(
      'invalid_channel',
      'channel must be email or whatsapp',
    );
  }
  if (channel === 'whatsapp' && !phone) {
    throw new ContactsError(
      'invalid_phone',
      'WhatsApp channel requires a phone number',
    );
  }
  return { phone, channel };
}
