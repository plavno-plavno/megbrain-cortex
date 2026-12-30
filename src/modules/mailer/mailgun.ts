import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Post,
  Put,
  ServiceUnavailableException,
} from '@nestjs/common';
import { accessEmail } from './access-email';
import { isEmail, isFQDN } from 'class-validator';
import { Permission } from '@utils/decorators/permission.decorator';
import { VaultKv } from '@modules/mailbox/vault-kv';

const path = 'megabrain/connectors/mailgun';
type Config = {
  region: 'us' | 'eu';
  domain: string;
  from: string;
  key: string;
  approvals?: string;
  system: string;
  sandbox: string;
};
type Message = {
  to: unknown;
  subject: unknown;
  text?: unknown;
  html?: unknown;
};
function check(condition: unknown): asserts condition {
  if (!condition)
    throw new BadRequestException('Invalid Mailgun configuration or message');
}
function email(value: unknown): value is string {
  return typeof value === 'string' && !/[\s,;<>]/.test(value) && isEmail(value);
}

@Injectable()
export class MailgunService {
  constructor(private readonly vault: VaultKv) {}
  private async read() {
    if (!this.vault.configured) return null;
    return (await this.vault.get(path)) as Config | null;
  }
  private view(c: Config | null) {
    if (!c) return { configured: false };
    return {
      configured: true,
      region: c.region,
      domain: c.domain,
      from: c.from,
      approvals: c.approvals === 'true',
      system: c.system === 'true',
      sandbox: c.sandbox === 'true',
    };
  }
  async status() {
    return this.view(await this.read());
  }

  private async request(c: Config, form?: FormData) {
    const host = c.region === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
    const url =
      'https://' +
      host +
      (form
        ? '/v3/' + encodeURIComponent(c.domain) + '/messages'
        : '/v4/domains/' + encodeURIComponent(c.domain));
    try {
      const r = await fetch(url, {
        method: form ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          authorization:
            'Basic ' + Buffer.from('api:' + c.key).toString('base64'),
        },
        body: form,
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw new Error();
      return (await r.json()) as {
        domain?: { name: string; state: string; type: string };
        id?: string;
      };
    } catch {
      throw new BadGatewayException(
        form
          ? 'Mailgun did not confirm acceptance'
          : 'Mailgun domain check failed',
      );
    }
  }

  async configure(input: unknown) {
    if (!this.vault.configured)
      throw new ServiceUnavailableException('Secret store unavailable');
    const b = input as Record<string, unknown>;
    check(
      b &&
        (b.region === 'us' || b.region === 'eu') &&
        typeof b.domain === 'string' &&
        isFQDN(b.domain) &&
        email(b.from) &&
        b.from.split('@').pop()?.toLowerCase() === b.domain.toLowerCase() &&
        typeof b.system === 'boolean',
    );
    check(b.approvals === undefined || typeof b.approvals === 'boolean');
    const saved = await this.read();
    const key = b.key || saved?.key;
    check(typeof key === 'string' && /^[!-~]{10,512}$/.test(key));
    const c: Config = {
      region: b.region,
      domain: b.domain.toLowerCase(),
      from: b.from,
      key,
      approvals: String(b.approvals ?? saved?.approvals === 'true'),
      system: String(b.system),
      sandbox: 'false',
    };
    const { domain } = await this.request(c);
    check(domain?.name === c.domain && domain.state === 'active');
    c.sandbox = String(
      domain.type === 'sandbox' || c.domain.endsWith('.mailgun.org'),
    );
    await this.vault.put(path, c);
    return this.view(c);
  }

  private async deliver(c: Config, m: Message) {
    check(
      m &&
        email(m.to) &&
        typeof m.subject === 'string' &&
        m.subject.trim() &&
        m.subject.length <= 250 &&
        !/[\r\n]/.test(m.subject),
    );
    check(
      (typeof m.text === 'string' && m.text.trim()) ||
        (typeof m.html === 'string' && m.html.trim()),
    );
    const form = new FormData();
    form.set('from', 'Meridian <' + c.from + '>');
    form.set('to', m.to);
    form.set('subject', m.subject);
    for (const field of ['text', 'html'] as const) {
      const value = m[field];
      if (value !== undefined) {
        check(typeof value === 'string' && value.length <= 500000);
        form.set(field, value);
      }
    }
    form.set('o:tracking', 'no');
    const { id } = await this.request(c, form);
    if (!id)
      throw new BadGatewayException('Mailgun did not confirm acceptance');
    return { accepted: true };
  }

  async manual(m: Message) {
    const c = await this.read();
    check(c && m && typeof m.text === 'string' && m.text.length <= 30000);
    return this.deliver(c, { to: m.to, subject: m.subject, text: m.text });
  }

  async notifyApproval(
    to: string,
    publicUrl: string,
    automatic = false,
  ): Promise<'queued' | 'disabled' | 'unconfirmed'> {
    try {
      const c = await this.read();
      if (c?.approvals !== 'true') return 'disabled';
      await this.deliver(c, { to, ...accessEmail(publicUrl, automatic) });
      return 'queued';
    } catch {
      return 'unconfirmed';
    }
  }

  async sendSystem(m: Message) {
    const c = await this.read();
    if (!c || c.system !== 'true') return false;
    await this.deliver(c, m);
    return true;
  }
}
const manage = () =>
  Permission({
    name: 'admin:connectors:manage',
    description: 'Manage Meridian connectors',
    resource: 'admin',
  });
@Controller({ path: 'admin/connectors/mailgun', version: '1' })
export class MailgunController {
  constructor(private readonly service: MailgunService) {}
  @Get() @manage() status() {
    return this.service.status();
  }
  @Put() @manage() save(@Body() body: unknown) {
    return this.service.configure(body);
  }
  @Post('send') @manage() send(@Body() body: Message) {
    return this.service.manual(body);
  }
}
