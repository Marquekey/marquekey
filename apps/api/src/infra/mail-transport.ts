import { Socket } from "node:net";
import nodemailer from "nodemailer";

export interface SmtpEndpoint {
  host: string;
  port: number;
  servername: string | null;
  security: "tls" | "starttls" | "none";
  auth: { user: string; pass: string } | null;
  connectionTimeoutMs: number;
  socketTimeoutMs: number;
  deadlineMs: number;
}

export interface OutgoingMail {
  messageId: string;
  from: { name: string; address: string };
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  html: string;
}

export interface MailTransport {
  send: (endpoint: SmtpEndpoint, mail: OutgoingMail) => Promise<void>;
}

export class MailSendError extends Error {
  readonly code: string;

  constructor(code: string, detail: string) {
    super(detail);
    this.code = code;
  }
}

export function messageOf(mail: OutgoingMail) {
  return {
    messageId: mail.messageId,
    from: mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address,
    to: mail.to,
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  };
}

export const smtpTransport: MailTransport = {
  async send(endpoint, mail) {
    const socket = new Socket();
    const transport = nodemailer.createTransport({
      host: endpoint.host,
      port: endpoint.port,
      ...(endpoint.servername ? { servername: endpoint.servername } : {}),
      secure: endpoint.security === "tls",
      requireTLS: endpoint.security === "starttls",
      ignoreTLS: endpoint.security === "none",
      ...(endpoint.auth ? { auth: endpoint.auth } : {}),
      connectionTimeout: endpoint.connectionTimeoutMs,
      greetingTimeout: endpoint.connectionTimeoutMs,
      socketTimeout: endpoint.socketTimeoutMs,
      getSocket: (_options, callback) => callback(null, { socket }),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        socket.destroy();
        reject(new MailSendError("send_deadline_exceeded", `no delivery within ${endpoint.deadlineMs} ms`));
      }, endpoint.deadlineMs);
    });
    try {
      await Promise.race([transport.sendMail(messageOf(mail)), deadline]);
    } finally {
      clearTimeout(timer);
      socket.destroy();
      transport.close();
    }
  },
};
