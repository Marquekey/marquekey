import type { MailTransport, OutgoingMail, SmtpEndpoint } from "../mail-transport.ts";

export class FakeMail implements MailTransport {
  readonly sent: { endpoint: SmtpEndpoint; mail: OutgoingMail }[] = [];
  failure: Error | null = null;

  async send(endpoint: SmtpEndpoint, mail: OutgoingMail) {
    if (this.failure) {
      throw this.failure;
    }
    this.sent.push({ endpoint, mail });
  }
}
