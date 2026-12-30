/** Never include authorization codes, sign-in links or tokens in email. */
export function accessEmail(publicUrl: string, automatic: boolean) {
  const site = new URL(publicUrl);
  if (site.protocol !== 'https:' || site.username || site.password)
    throw new Error('HTTPS public URL required');
  const link = site.origin + '/';
  const subject = automatic
    ? 'Добро пожаловать в Meridian'
    : 'Ваша заявка на доступ к Meridian одобрена';
  const instruction = automatic
    ? 'Ваш рабочий аккаунт Google подключён. Вы уже можете пользоваться Meridian. На другом устройстве скачайте приложение и войдите с тем же аккаунтом Google.'
    : 'Откройте приложение Meridian, нажмите «Войти» и выберите «Войти через Google». Используйте тот же аккаунт, с которого отправили заявку.';
  const note =
    'Если вы не запрашивали доступ, сообщите об этом администратору вашей организации.';
  const text = [
    subject,
    instruction,
    'Скачать Meridian для Windows, macOS или Linux — ' + link,
    note,
  ].join('\n\n');
  const html = `<!doctype html><html lang="ru"><body style="margin:0;padding:32px 14px;background:#f4f4f6;color:#18181b;font:16px/1.55 Arial,sans-serif">
<div style="max-width:500px;margin:auto;padding:32px;background:#fff;border-radius:18px">
<div style="font-weight:bold;letter-spacing:1px;color:#5640b8">Meridian</div>
<h1 style="font-size:25px;line-height:1.2;margin:24px 0 14px">${subject}</h1>
<p>${instruction}</p>
<p style="margin:26px 0 8px"><a href="${link}" style="display:inline-block;padding:12px 22px;background:#211c30;color:#fff;font-weight:bold;text-decoration:none;border-radius:24px">Скачать Meridian</a></p>
<p style="font-size:13px;color:#555;margin-top:0">Windows · macOS · Linux</p>
<p style="margin:28px 0 0;padding-top:16px;border-top:1px solid #ddd;font-size:13px;color:#555">${note}</p>
</div></body></html>`;
  return { subject, text, html };
}
