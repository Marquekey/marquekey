import { generateMessageId } from "@lingui/message-utils/generateMessageId";

export { compileMessage } from "@lingui/message-utils/compileMessage";

export interface ApiMessage {
  id: string;
  message: string;
  context?: string;
}

export function defineMessage(message: string, context?: string): ApiMessage {
  const id = generateMessageId(message, context);
  return context === undefined ? { id, message } : { id, message, context };
}
