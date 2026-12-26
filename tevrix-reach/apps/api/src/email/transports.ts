import { Logger } from '@nestjs/common';

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface SentResult {
  providerMessageId: string;
}

export interface EmailTransport {
  readonly name: string;
  send(mail: OutgoingEmail): Promise<SentResult>;
}

// Default transport for dev/test: records nothing externally, sends nothing over the network.
// It just logs and returns a synthetic id, so the whole pipeline is exercisable without SMTP.
export class DevEmailTransport implements EmailTransport {
  readonly name = 'dev';
  private readonly log = new Logger('DevEmailTransport');
  async send(mail: OutgoingEmail): Promise<SentResult> {
    this.log.log(`[dev] would send to ${mail.to}: ${mail.subject}`);
    return { providerMessageId: 'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) };
  }
}

// Real SMTP via nodemailer, required lazily so the dependency is only needed when SMTP is configured.
export class SmtpEmailTransport implements EmailTransport {
  readonly name = 'smtp';
  private transporter: any;
  constructor(private readonly url: string) {}
  private getTransporter() {
    if (!this.transporter) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const nodemailer = require('nodemailer');
      this.transporter = nodemailer.createTransport(this.url);
    }
    return this.transporter;
  }
  async send(mail: OutgoingEmail): Promise<SentResult> {
    const info = await this.getTransporter().sendMail(mail);
    return { providerMessageId: info?.messageId || 'smtp-' + Date.now() };
  }
}

export function makeTransport(smtpUrl?: string): EmailTransport {
  return smtpUrl ? new SmtpEmailTransport(smtpUrl) : new DevEmailTransport();
}
