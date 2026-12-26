import type { Config } from './config';
import type { Logger } from './logger';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Development / test mailer: logs messages and keeps them in memory for inspection. */
export class LogMailer implements Mailer {
  readonly sent: Mail[] = [];
  constructor(private readonly log: Logger) {}
  async send(mail: Mail) {
    this.sent.push(mail);
    this.log.info('mail.log', { to: mail.to, subject: mail.subject, text: mail.text });
  }
}

/** Sends through the Resend HTTP API (https://resend.com). */
export class ResendMailer implements Mailer {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}
  async send(mail: Mail) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [mail.to], subject: mail.subject, text: mail.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}`);
  }
}

export function createMailer(config: Config, log: Logger): Mailer {
  return config.MAIL_DRIVER === 'resend' ? new ResendMailer(config.RESEND_API_KEY!, config.MAIL_FROM) : new LogMailer(log);
}
