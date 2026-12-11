export type Channel = 'email' | 'whatsapp';

export const E164 = /^\+[1-9]\d{6,14}$/;

/** Placeholder domain assigned during SSO login when the IdP does not provide an email. */
export const PLACEHOLDER_EMAIL_DOMAIN = '@sso.invalid';

/**
 * Real notification email address or `null` if absent (SSO placeholder). Without an address or phone
 * number, notifications stay in-app only in the megabrain client (core spec `notifications`).
 */
export const notificationEmail = (email: string | null | undefined) =>
  email && !email.endsWith(PLACEHOLDER_EMAIL_DOMAIN) ? email : null;

export class ContactsError extends Error {
  constructor(
    readonly code: 'invalid_phone' | 'invalid_channel',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Contact update validation: phone is E.164 or `null`; WhatsApp channel requires a phone number.
 * Spaces, parentheses, and hyphens are accepted on input and stripped.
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
