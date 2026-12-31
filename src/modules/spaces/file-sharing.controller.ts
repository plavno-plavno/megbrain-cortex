import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Request,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { randomBytes } from 'node:crypto';
import { Public } from '@utils/decorators/public-route.decorator';
import { Permission } from '@utils/decorators/permission.decorator';
import { Internal } from '@modules/technical-accounts/internal.decorator';
import { FileSharingService } from './file-sharing.service';

@Controller({ path: 'file-shares', version: '1' })
export class FileSharingController {
  constructor(private readonly sharing: FileSharingService) {}
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  command(@Request() req: { user: { id: number } }, @Body() raw: unknown) {
    return this.sharing.execute(req.user.id, raw);
  }
  @Public()
  @Post('redeem')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  redeem(@Body() raw: unknown) {
    return this.sharing.redeem(raw);
  }
  @Get('audit')
  @Permission({
    name: 'admin:policy:read',
    description: 'View tenant policy',
    resource: 'admin',
  })
  audit() {
    return this.sharing.audit();
  }
  @Get('policy')
  @Permission({
    name: 'admin:policy:read',
    description: 'View tenant policy',
    resource: 'admin',
  })
  policy() {
    return this.sharing.policy();
  }
  @Put('policy')
  @Permission({
    name: 'admin:policy:update',
    description: 'Change tenant policy',
    resource: 'admin',
  })
  configure(@Body() raw: unknown) {
    return this.sharing.configure(raw);
  }
  @Public()
  @Get('open')
  open(@Res() reply: FastifyReply) {
    const nonce = randomBytes(18).toString('base64');
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header(
        'content-security-policy',
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      )
      .header('x-content-type-options', 'nosniff')
      .type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Получение файла · Meridian</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{background:#f5f6fa;color:#162238;font:16px/1.5 system-ui;margin:0;padding:8vh 16px}
main{max-width:460px;margin:auto;border-radius:24px;padding:32px;background:white;box-shadow:0 12px 55px #1b2a4410}
b{letter-spacing:.06em;color:#3156bd}h1{font-size:26px;line-height:1.2;margin:32px 0 10px}p,small{color:#536178}
button,input{width:100%;font:inherit;padding:12px;border-radius:12px;border:1px solid #ccd3e1;margin:6px 0}
button{background:#294ec0;color:white;border:0;font-weight:600;cursor:pointer}button:disabled{opacity:.45}
input{letter-spacing:.24em;text-align:center}#status{overflow-wrap:anywhere}button.secondary{background:#eef2fd;color:#2546a5}
</style><main><b>MERIDIAN</b><h1>Вам передали файл</h1><small id="until"></small>
<p id="status" role="status">Проверяем ссылку…</p>
<input hidden aria-label="Код из письма" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="00000000">
<button hidden id="download">Скачать файл</button><button hidden id="send">Получить код на почту</button>
</main><script nonce="${nonce}">
const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);
const el=id=>document.getElementById(id),statusEl=el('status'),code=el('code'),send=el('send'),download=el('download');
const post=async(path,data)=>{
 const res=await fetch(path,{method:'POST',credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
 if(!res.ok)throw Error(res.status===429?'Подождите перед повторной отправкой кода.':'Доступ закрыт, ссылка истекла или код неверен.');
 return res
};
async function run(op){
 send.disabled=download.disabled=true;
 try{
  const result=await (await post('redeem',{token,op,code:op==='download'&&!code.hidden?code.value:undefined})).json();
  if(op==='info'){
   el('until').textContent='Доступ до '+new Date(result.expiresAt).toLocaleString('ru');
   const verify=result.mode==='email';send.hidden=!verify;download.hidden=verify;
   statusEl.textContent=verify?'Подтвердите доступ к почте получателя. Регистрация не нужна.':'Файл доступен всем, у кого есть эта ссылка.';
  } else if(op==='request'){
   code.hidden=download.hidden=false;code.value='';code.focus();send.className='secondary';send.textContent='Отправить код повторно';
   statusEl.textContent='Введите 8 цифр из нового письма. Код действует 10 минут.';
  } else {
   statusEl.textContent='Загрузка…';
   const file=await post('content',{ticket:result.ticket});
   const a=document.createElement('a');a.href=URL.createObjectURL(await file.blob());a.download=result.name;
   document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
   statusEl.textContent='Файл передан браузеру. Проверьте загрузки.';
   if(!code.hidden)code.hidden=download.hidden=true;
  }
 }catch(e){statusEl.textContent=e.message}
 finally{send.disabled=download.disabled=false}
}
send.onclick=()=>run('request');download.onclick=()=>run('download');code.onkeydown=e=>{if(e.key==='Enter')download.click()};run('info')
</script></html>`);
  }
}

@Controller({ path: 'internal/v1/file-shares', version: VERSION_NEUTRAL })
export class InternalFileSharingController {
  constructor(private readonly sharing: FileSharingService) {}
  @Post('consume')
  @Internal('internal:runtime')
  consume(@Body() raw: unknown) {
    return this.sharing.consume(raw);
  }
}
