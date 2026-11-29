import nodemailer from 'nodemailer';

export function smtpCodes(env:NodeJS.ProcessEnv){
  const names=['SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASSWORD','SMTP_FROM','EMAIL_CODE_SECRET'] as const;
  if(!names.some(name=>env[name]))return undefined;
  for(const name of names)if(!env[name])throw new Error(`${name} is required for email authentication.`);
  const port=Number(env.SMTP_PORT);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid SMTP_PORT.');
  const transporter=nodemailer.createTransport({host:env.SMTP_HOST!,port,secure:port===465,requireTLS:port!==465,
    auth:{user:env.SMTP_USER!,pass:env.SMTP_PASSWORD!},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
  return {secret:env.EMAIL_CODE_SECRET!,sendCode:async(email:string,code:string,purpose:'register'|'login'|'reset'|'delete'|'change')=>{
    const subject=purpose==='register'?'打光助手注册验证码':purpose==='login'?'打光助手登录验证码':purpose==='delete'?'打光助手注销账号验证码':purpose==='change'?'打光助手更换邮箱验证码':'打光助手重置密码验证码';
    await transporter.sendMail({from:env.SMTP_FROM!,to:email,subject,
      text:`你的验证码是 ${code}，10 分钟内有效。若非本人操作，请忽略此邮件。`});
  }};
}
