import type { Deps } from "../infra/context.ts";
import { sweepChatMessages } from "./chat-integrations.deliver.ts";
import { purgeChatMessages } from "./chat-integrations.retention.ts";

export const tasks = (deps: Deps) => ({
  "chat.deliver": { run: () => sweepChatMessages(deps) },
  "chat.purge": { run: () => purgeChatMessages(deps) },
});
