import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nContext } from 'nestjs-i18n';
import { MailData } from './interfaces/mail-data.interface';
import { AllConfigType } from 'src/config/config.type';
import { MaybeType } from '@utils/types/maybe.type';
import { MailerService } from 'src/modules/mailer/mailer.service';
import path from 'path';

@Injectable()
export class MailService {
  constructor(
    private readonly mailerService: MailerService,
    private readonly configService: ConfigService<AllConfigType>,
  ) {}

  async userSignUp(mailData: MailData<{ hash: string }>): Promise<void> {
    const i18n = I18nContext.current();
    let emailConfirmTitle: MaybeType<string>;
    let text1: MaybeType<string>;
    let text2: MaybeType<string>;
    let text3: MaybeType<string>;

    if (i18n) {
      [emailConfirmTitle, text1, text2, text3] = await Promise.all([
        i18n.t('common.confirmEmail'),
        i18n.t('confirm-email.text1'),
        i18n.t('confirm-email.text2'),
        i18n.t('confirm-email.text3'),
      ]);
    }

    await this.mailerService.sendMail({
      to: mailData.to,
      subject: emailConfirmTitle,
      text: `${this.configService.get('app.frontendDomain', {
        infer: true,
      })}${this.configService.get('app.frontendAuthPrefix', {
        infer: true,
      })}/confirm-email?hash=${mailData.data.hash} ${emailConfirmTitle}`,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', {
          infer: true,
        }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'activation.hbs',
      ),
      context: {
        title: emailConfirmTitle,
        url: `${this.configService.get('app.frontendDomain', {
          infer: true,
        })}${this.configService.get('app.frontendAuthPrefix', {
          infer: true,
        })}/confirm-email?hash=${mailData.data.hash}`,
        actionTitle: emailConfirmTitle,
        app_name: this.configService.get('app.name', { infer: true }),
        text1,
        text2,
        text3,
      },
    });
  }

  async forgotPassword(mailData: MailData<{ hash: string }>): Promise<void> {
    const i18n = I18nContext.current();
    let resetPasswordTitle: MaybeType<string>;
    let text1: MaybeType<string>;
    let text2: MaybeType<string>;
    let text3: MaybeType<string>;
    let text4: MaybeType<string>;

    if (i18n) {
      [resetPasswordTitle, text1, text2, text3, text4] = await Promise.all([
        i18n.t('common.resetPassword'),
        i18n.t('reset-password.text1'),
        i18n.t('reset-password.text2'),
        i18n.t('reset-password.text3'),
        i18n.t('reset-password.text4'),
      ]);
    }

    await this.mailerService.sendMail({
      to: mailData.to,
      subject: resetPasswordTitle,
      text: `${this.configService.get('app.frontendDomain', {
        infer: true,
      })}${this.configService.get('app.frontendAuthPrefix', {
        infer: true,
      })}/password-change?hash=${mailData.data.hash} ${resetPasswordTitle}`,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', {
          infer: true,
        }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'reset-password.hbs',
      ),
      context: {
        title: resetPasswordTitle,
        url: `${this.configService.get('app.frontendDomain', {
          infer: true,
        })}${this.configService.get('app.frontendAuthPrefix', {
          infer: true,
        })}/password-change?hash=${mailData.data.hash}`,
        actionTitle: resetPasswordTitle,
        app_name: this.configService.get('app.name', {
          infer: true,
        }),
        text1,
        text2,
        text3,
        text4,
      },
    });
  }

  async loginOtp(mailData: MailData<{ otp: string }>): Promise<void> {
    const i18n = I18nContext.current();
    let loginOtpTitle: MaybeType<string>;

    if (i18n) {
      loginOtpTitle = await i18n.t('common.loginOtp');
    }

    // Minutes until the OTP expires, derived from the same config the auth
    // service uses to set the Redis TTL (AUTH_OTP_EXPIRES_IN_SECONDS, default
    // 1200s = 20 min).
    const otpExpiresInSeconds =
      Number(this.configService.get('auth.otpExpiresIn', { infer: true })) ||
      1200;
    const expiryMinutes = Math.round(otpExpiresInSeconds / 60);

    await this.mailerService.sendMail({
      to: mailData.to,
      subject: loginOtpTitle,
      text: `${loginOtpTitle ?? 'Login code'}: ${mailData.data.otp}`,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', { infer: true }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'login-otp.hbs',
      ),
      context: {
        title: loginOtpTitle,
        app_name: this.configService.get('app.name', { infer: true }),
        otp: mailData.data.otp,
        text1: '',
        text2: '',
        text3: String(expiryMinutes),
        text4: '',
      },
    });
  }

  async accountRegistered(mailData: MailData<any>): Promise<void> {
    const i18n = I18nContext.current();
    let accountRegisteredTitle: MaybeType<string>;
    let text1: MaybeType<string>;
    let text2: MaybeType<string>;
    let text3: MaybeType<string>;
    let text4: MaybeType<string>;

    if (i18n) {
      [accountRegisteredTitle, text1, text2, text3, text4] = await Promise.all([
        i18n.t('common.accountRegistered'),
        i18n.t('account-registered.text1'),
        i18n.t('account-registered.text2'),
        i18n.t('account-registered.text3'),
        i18n.t('account-registered.text4'),
      ]);
    }
    await this.mailerService.sendMail({
      to: mailData.to,
      subject: accountRegisteredTitle,
      text: `Your account has been registered, and we are awaiting payment.`,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', {
          infer: true,
        }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'account-register.hbs',
      ),
      context: {
        title: accountRegisteredTitle,
        app_name: this.configService.get('app.name', {
          infer: true,
        }),
        text1,
        text2,
        text3,
        text4,
      },
    });
  }

  async setPassword(mailData: MailData<{ hash: string }>): Promise<void> {
    const i18n = I18nContext.current();
    let setPasswordTitle: MaybeType<string>;
    let text1: MaybeType<string>;
    let text2: MaybeType<string>;
    let text3: MaybeType<string>;
    let text4: MaybeType<string>;

    if (i18n) {
      [setPasswordTitle, text1, text2, text3, text4] = await Promise.all([
        i18n.t('common.setPassword'),
        i18n.t('set-password.text1'),
        i18n.t('set-password.text2'),
        i18n.t('set-password.text3'),
        i18n.t('set-password.text4'),
      ]);
    }

    await this.mailerService.sendMail({
      to: mailData.to,
      subject: setPasswordTitle,
      text: `${this.configService.get('app.frontendDomain', {
        infer: true,
      })}${this.configService.get('app.frontendAuthPrefix', {
        infer: true,
      })}/setPassword?hash=${mailData.data.hash} ${setPasswordTitle}`,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', {
          infer: true,
        }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'set-password.hbs',
      ),
      context: {
        title: setPasswordTitle,
        url: `${this.configService.get('app.frontendDomain', {
          infer: true,
        })}${this.configService.get('app.frontendAuthPrefix', {
          infer: true,
        })}/setPassword?hash=${mailData.data.hash}`,
        actionTitle: setPasswordTitle,
        app_name: this.configService.get('app.name', {
          infer: true,
        }),
        text1,
        text2,
        text3,
        text4,
      },
    });
  }

  async toggleTwoFA(
    mailData: MailData<{
      attachments: {
        filename: string;
        path: string;
        cid: string;
      };
    }>,
  ): Promise<boolean> {
    const i18n = I18nContext.current();
    let toggleTwoFATitle: MaybeType<string>;
    let text1: MaybeType<string>;
    let text2: MaybeType<string>;
    let text3: MaybeType<string>;

    if (i18n) {
      [toggleTwoFATitle, text1, text2, text3] = await Promise.all([
        i18n.t('common.toggletwofa'),
        i18n.t('toggle-twofa.text1'),
        i18n.t('toggle-twofa.text2'),
        i18n.t('toggle-twofa.text3'),
        i18n.t('toggle-twofa.text4'),
      ]);
    }
    await this.mailerService.sendMail({
      to: mailData.to,
      subject: toggleTwoFATitle,
      templatePath: path.join(
        this.configService.getOrThrow('app.workingDirectory', {
          infer: true,
        }),
        'src',
        'modules',
        'mail',
        'mail-templates',
        'toggle-twofa.hbs',
      ),
      context: {
        url: `${this.configService.get('app.frontendDomain', {
          infer: true,
        })}${this.configService.get('app.frontendAuthPrefix', {
          infer: true,
        })}`,
        title: toggleTwoFATitle,
        actionTitle: toggleTwoFATitle,
        app_name: this.configService.get('app.name', {
          infer: true,
        }),
        text1,
        text2,
        text3,
        qrcode: mailData.data.attachments.path,
      },
      attachments: [mailData.data.attachments],
    });
    return true;
  }
}
