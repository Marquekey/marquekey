import type { Deps } from "../infra/context.ts";
import { expirePaymentLinks } from "./payment-links.service.ts";

export const tasks = (deps: Deps) => ({ "paymentLinks.expire": { run: () => expirePaymentLinks(deps) } });
