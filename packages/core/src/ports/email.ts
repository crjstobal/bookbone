export interface EmailMessage {
  /** Customer email, full form. The port sees the real address. */
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

export type EmailResult =
  { readonly delivered: true } | { readonly delivered: false; readonly reason: string };

/** The only channel from the engine to the customer. */
export interface EmailPort {
  /** Resolves even on failure; never throws for a delivery failure. */
  send(message: EmailMessage): Promise<EmailResult>;
}
