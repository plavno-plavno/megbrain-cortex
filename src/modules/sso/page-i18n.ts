import {
  DEFAULT_LANGUAGE,
  isLanguage,
  RTL_LANGUAGES,
} from '@modules/profile/language';

/**
 * Copy for server-rendered cortex pages (login, mail connection callback). Pages are script-free (CSP),
 * so language is chosen at render time: `ui_locales` from the login request (OIDC), then browser
 * `Accept-Language`, then Russian. Key is the Russian text.
 */
const T: Record<string, Record<string, string>> = {
  'Meridian0 — вход': {
    en: 'Meridian0 — sign in',
    de: 'Meridian0 — Anmeldung',
    es: 'Meridian0 — iniciar sesión',
    sv: 'Meridian0 — logga in',
    fi: 'Meridian0 — kirjautuminen',
    pl: 'Meridian0 — logowanie',
    ar: 'Meridian0 — تسجيل الدخول',
    ur: 'Meridian0 — سائن اِن',
  },
  'Сменить тему': {
    en: 'Switch theme',
    de: 'Design wechseln',
    es: 'Cambiar tema',
    sv: 'Byt tema',
    fi: 'Vaihda teema',
    pl: 'Zmień motyw',
    ar: 'تبديل المظهر',
    ur: 'تھیم تبدیل کریں',
  },
  'Вход в организацию': {
    en: 'Sign in to your organization',
    de: 'Bei Ihrer Organisation anmelden',
    es: 'Iniciar sesión en su organización',
    sv: 'Logga in i din organisation',
    fi: 'Kirjaudu organisaatioosi',
    pl: 'Logowanie do organizacji',
    ar: 'تسجيل الدخول إلى مؤسستك',
    ur: 'اپنی تنظیم میں سائن اِن کریں',
  },
  Пароль: {
    en: 'Password',
    de: 'Passwort',
    es: 'Contraseña',
    sv: 'Lösenord',
    fi: 'Salasana',
    pl: 'Hasło',
    ar: 'كلمة المرور',
    ur: 'پاس ورڈ',
  },
  Войти: {
    en: 'Sign in',
    de: 'Anmelden',
    es: 'Iniciar sesión',
    sv: 'Logga in',
    fi: 'Kirjaudu',
    pl: 'Zaloguj się',
    ar: 'تسجيل الدخول',
    ur: 'سائن اِن',
  },
  'E-mail или логин': {
    en: 'E-mail or username',
    de: 'E-Mail oder Benutzername',
    es: 'Correo electrónico o usuario',
    sv: 'E-postadress eller användarnamn',
    fi: 'Sähköposti tai käyttäjätunnus',
    pl: 'E-mail lub login',
    ar: 'البريد الإلكتروني أو اسم المستخدم',
    ur: 'ای میل یا صارف نام',
  },
  'Слишком много попыток входа. Попробуйте через 15 минут.': {
    en: 'Too many sign-in attempts. Try again in 15 minutes.',
    de: 'Zu viele Anmeldeversuche. Versuchen Sie es in 15 Minuten erneut.',
    es: 'Demasiados intentos de inicio de sesión. Inténtelo de nuevo en 15 minutos.',
    sv: 'För många inloggningsförsök. Försök igen om 15 minuter.',
    fi: 'Liian monta kirjautumisyritystä. Yritä uudelleen 15 minuutin kuluttua.',
    pl: 'Zbyt wiele prób logowania. Spróbuj ponownie za 15 minut.',
    ar: 'محاولات تسجيل دخول كثيرة جدًا. حاول مرة أخرى بعد 15 دقيقة.',
    ur: 'سائن اِن کی بہت زیادہ کوششیں۔ 15 منٹ بعد دوبارہ کوشش کریں۔',
  },
  'Неверный e-mail или пароль': {
    en: 'Incorrect e-mail or password',
    de: 'E-Mail oder Passwort ist falsch',
    es: 'Correo electrónico o contraseña incorrectos',
    sv: 'Fel e-postadress eller lösenord',
    fi: 'Virheellinen sähköposti tai salasana',
    pl: 'Nieprawidłowy e-mail lub hasło',
    ar: 'البريد الإلكتروني أو كلمة المرور غير صحيحة',
    ur: 'ای میل یا پاس ورڈ غلط ہے',
  },
  'Запрос входа устарел или уже использован. Начните вход заново в приложении.':
    {
      en: 'The sign-in request has expired or was already used. Start signing in again from the app.',
      de: 'Die Anmeldeanfrage ist abgelaufen oder wurde bereits verwendet. Starten Sie die Anmeldung in der App erneut.',
      es: 'La solicitud de inicio de sesión ha caducado o ya se ha usado. Vuelva a iniciar sesión desde la aplicación.',
      sv: 'Inloggningsbegäran har gått ut eller har redan använts. Börja logga in igen från appen.',
      fi: 'Kirjautumispyyntö on vanhentunut tai jo käytetty. Aloita kirjautuminen uudelleen sovelluksesta.',
      pl: 'Żądanie logowania wygasło lub zostało już użyte. Rozpocznij logowanie ponownie w aplikacji.',
      ar: 'انتهت صلاحية طلب تسجيل الدخول أو تم استخدامه بالفعل. ابدأ تسجيل الدخول من جديد في التطبيق.',
      ur: 'سائن اِن کی درخواست کی میعاد ختم ہو گئی ہے یا پہلے ہی استعمال ہو چکی ہے۔ ایپ میں دوبارہ سائن اِن شروع کریں۔',
    },
  'Не удалось начать вход. Начните заново в приложении.': {
    en: 'Could not start signing in. Start again from the app.',
    de: 'Die Anmeldung konnte nicht gestartet werden. Starten Sie sie in der App erneut.',
    es: 'No se pudo iniciar sesión. Vuelva a empezar desde la aplicación.',
    sv: 'Det gick inte att börja logga in. Börja om från appen.',
    fi: 'Kirjautumista ei voitu aloittaa. Aloita uudelleen sovelluksesta.',
    pl: 'Nie udało się rozpocząć logowania. Zacznij ponownie w aplikacji.',
    ar: 'تعذّر بدء تسجيل الدخول. ابدأ من جديد في التطبيق.',
    ur: 'سائن اِن شروع نہیں ہو سکا۔ ایپ میں دوبارہ شروع کریں۔',
  },
  'Готово! {provider} {address} подключён для уведомлений.': {
    en: 'Done! {provider} {address} is connected for notifications.',
    de: 'Fertig! {provider} {address} ist für Benachrichtigungen verbunden.',
    es: '¡Listo! {provider} {address} está conectado para las notificaciones.',
    sv: 'Klart! {provider} {address} är anslutet för aviseringar.',
    fi: 'Valmis! {provider} {address} on yhdistetty ilmoituksia varten.',
    pl: 'Gotowe! {provider} {address} jest połączone na potrzeby powiadomień.',
    ar: 'تم! تم ربط {provider} {address} للإشعارات.',
    ur: 'ہو گیا! {provider} {address} اطلاعات کے لیے منسلک ہو گیا ہے۔',
  },
  'Можно закрыть эту вкладку и вернуться в Meridian0.': {
    en: 'You can close this tab and return to Meridian0.',
    de: 'Sie können diesen Tab schließen und zu Meridian0 zurückkehren.',
    es: 'Puede cerrar esta pestaña y volver a Meridian0.',
    sv: 'Du kan stänga den här fliken och gå tillbaka till Meridian0.',
    fi: 'Voit sulkea tämän välilehden ja palata Meridian0-sovellukseen.',
    pl: 'Możesz zamknąć tę kartę i wrócić do Meridian0.',
    ar: 'يمكنك إغلاق علامة التبويب هذه والعودة إلى Meridian0.',
    ur: 'آپ یہ ٹیب بند کر کے Meridian0 پر واپس جا سکتے ہیں۔',
  },
  'Доступ не выдан — почта не подключена. Вернитесь в Meridian0 и попробуйте ещё раз.':
    {
      en: 'Access was not granted, so the mailbox is not connected. Return to Meridian0 and try again.',
      de: 'Der Zugriff wurde nicht erteilt, das Postfach ist nicht verbunden. Kehren Sie zu Meridian0 zurück und versuchen Sie es erneut.',
      es: 'No se concedió el acceso: el correo no está conectado. Vuelva a Meridian0 e inténtelo de nuevo.',
      sv: 'Åtkomst gavs inte, så e-posten är inte ansluten. Gå tillbaka till Meridian0 och försök igen.',
      fi: 'Käyttöoikeutta ei myönnetty, joten sähköpostia ei yhdistetty. Palaa Meridian0-sovellukseen ja yritä uudelleen.',
      pl: 'Nie udzielono dostępu — poczta nie jest połączona. Wróć do Meridian0 i spróbuj ponownie.',
      ar: 'لم يتم منح الوصول، لذا لم يتم ربط البريد. عُد إلى Meridian0 وحاول مرة أخرى.',
      ur: 'رسائی نہیں دی گئی، اس لیے میل منسلک نہیں ہوئی۔ Meridian0 پر واپس جائیں اور دوبارہ کوشش کریں۔',
    },
  'Провайдер не разрешил отправку писем без вашего участия. Попробуйте подключить ещё раз и подтвердите все разрешения.':
    {
      en: 'The provider did not allow sending e-mail without your involvement. Try connecting again and approve all permissions.',
      de: 'Der Anbieter hat das Senden von E-Mails ohne Ihre Mitwirkung nicht erlaubt. Verbinden Sie erneut und bestätigen Sie alle Berechtigungen.',
      es: 'El proveedor no permitió enviar correos sin su intervención. Intente conectarlo de nuevo y acepte todos los permisos.',
      sv: 'Leverantören tillät inte att e-post skickas utan din medverkan. Försök ansluta igen och godkänn alla behörigheter.',
      fi: 'Palveluntarjoaja ei sallinut sähköpostin lähettämistä ilman sinua. Yritä yhdistää uudelleen ja hyväksy kaikki käyttöoikeudet.',
      pl: 'Dostawca nie zezwolił na wysyłanie wiadomości bez Twojego udziału. Spróbuj połączyć ponownie i zatwierdź wszystkie uprawnienia.',
      ar: 'لم يسمح المزوّد بإرسال الرسائل دون مشاركتك. حاول الربط مرة أخرى ووافق على جميع الأذونات.',
      ur: 'فراہم کنندہ نے آپ کی شمولیت کے بغیر ای میل بھیجنے کی اجازت نہیں دی۔ دوبارہ منسلک کرنے کی کوشش کریں اور تمام اجازتیں منظور کریں۔',
    },
  'Не получилось подключить почту. Вернитесь в Meridian0 и начните заново.': {
    en: 'Could not connect the mailbox. Return to Meridian0 and start again.',
    de: 'Das Postfach konnte nicht verbunden werden. Kehren Sie zu Meridian0 zurück und beginnen Sie von vorn.',
    es: 'No se pudo conectar el correo. Vuelva a Meridian0 y empiece de nuevo.',
    sv: 'Det gick inte att ansluta e-posten. Gå tillbaka till Meridian0 och börja om.',
    fi: 'Sähköpostia ei voitu yhdistää. Palaa Meridian0-sovellukseen ja aloita alusta.',
    pl: 'Nie udało się połączyć poczty. Wróć do Meridian0 i zacznij od nowa.',
    ar: 'تعذّر ربط البريد. عُد إلى Meridian0 وابدأ من جديد.',
    ur: 'میل منسلک نہیں ہو سکی۔ Meridian0 پر واپس جائیں اور دوبارہ شروع کریں۔',
  },
  'получит право управлять cortex от вашего имени в пределах ваших прав.': {
    en: 'will be able to manage cortex on your behalf within your permissions.',
    de: 'darf cortex in Ihrem Namen im Rahmen Ihrer Berechtigungen verwalten.',
    es: 'podrá administrar cortex en su nombre dentro de sus permisos.',
    sv: 'får hantera cortex för din räkning inom dina behörigheter.',
    fi: 'saa hallita cortexia puolestasi oikeuksiesi rajoissa.',
    pl: 'będzie mógł zarządzać cortex w Twoim imieniu w granicach Twoich uprawnień.',
    ar: 'سيتمكن من إدارة cortex نيابةً عنك ضمن حدود صلاحياتك.',
    ur: 'آپ کی اجازتوں کی حد میں آپ کی جانب سے cortex کا انتظام کر سکے گا۔',
  },
  'Адрес возврата: {uri}': {
    en: 'Return address: {uri}',
    de: 'Rücksprungadresse: {uri}',
    es: 'Dirección de retorno: {uri}',
    sv: 'Returadress: {uri}',
    fi: 'Paluuosoite: {uri}',
    pl: 'Adres powrotu: {uri}',
    ar: 'عنوان الرجوع: {uri}',
    ur: 'واپسی کا پتہ: {uri}',
  },
  Разрешить: {
    en: 'Allow',
    de: 'Erlauben',
    es: 'Permitir',
    sv: 'Tillåt',
    fi: 'Salli',
    pl: 'Zezwól',
    ar: 'السماح',
    ur: 'اجازت دیں',
  },
  'Вход выполнен': {
    en: 'Signed in',
    de: 'Angemeldet',
    es: 'Sesión iniciada',
    sv: 'Inloggad',
    fi: 'Kirjauduttu sisään',
    pl: 'Zalogowano',
    ar: 'تم تسجيل الدخول',
    ur: 'سائن اِن ہو گیا',
  },
  'Если приложение не открылось само, нажмите кнопку.': {
    en: 'If the app did not open by itself, press the button.',
    de: 'Wenn sich die App nicht von selbst geöffnet hat, drücken Sie die Schaltfläche.',
    es: 'Si la aplicación no se abrió sola, pulse el botón.',
    sv: 'Om appen inte öppnades av sig själv, tryck på knappen.',
    fi: 'Jos sovellus ei avautunut itsestään, paina painiketta.',
    pl: 'Jeśli aplikacja nie otworzyła się sama, naciśnij przycisk.',
    ar: 'إذا لم يُفتح التطبيق تلقائيًا، فاضغط الزر.',
    ur: 'اگر ایپ خود نہیں کھلی تو بٹن دبائیں۔',
  },
  'Открыть Meridian0': {
    en: 'Open Meridian0',
    de: 'Meridian0 öffnen',
    es: 'Abrir Meridian0',
    sv: 'Öppna Meridian0',
    fi: 'Avaa Meridian0',
    pl: 'Otwórz Meridian0',
    ar: 'فتح Meridian0',
    ur: 'Meridian0 کھولیں',
  },
  Отклонить: {
    en: 'Deny',
    de: 'Ablehnen',
    es: 'Rechazar',
    sv: 'Neka',
    fi: 'Hylkää',
    pl: 'Odrzuć',
    ar: 'رفض',
    ur: 'مسترد کریں',
  },
};

export type PageT = (text: string, vars?: Record<string, string>) => string;

/** Page language: first supported from `ui_locales` (space-separated), then from `Accept-Language`. */
export function pickLanguage(
  uiLocales?: string,
  acceptLanguage?: string,
): string {
  const fromList = (list: string[]) =>
    list
      .map((l) => l.trim().toLowerCase().split(/[-_;]/)[0])
      .find((l) => isLanguage(l));
  return (
    (uiLocales && fromList(uiLocales.split(/\s+/))) ||
    (acceptLanguage && fromList(acceptLanguage.split(','))) ||
    DEFAULT_LANGUAGE
  );
}

export function pageT(lang: string): PageT {
  return (text, vars) => {
    const s = T[text]?.[lang] ?? text;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m) : s;
  };
}

export const pageDir = (lang: string) =>
  (RTL_LANGUAGES as readonly string[]).includes(lang) ? 'rtl' : 'ltr';
