import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { hasCode } from "./api.ts";
import { ReauthDialog } from "./reauth.dialog.tsx";
import { cancelledReauth, createReauthQueue } from "./reauth.queue.ts";

export type WithReauth = <T>(
  action: (password?: string) => Promise<T>,
  options?: { needsPassword?: boolean },
) => Promise<T>;

const ReauthContext = createContext<WithReauth | null>(null);

export function ReauthProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isPasswordOnly, setIsPasswordOnly] = useState(false);
  const queue = useRef(createReauthQueue()).current;

  const withReauth = useCallback<WithReauth>(
    async (action, options) => {
      const ask = async () => {
        const waiting = queue.wait();
        if (options?.needsPassword) {
          setIsPasswordOnly(true);
        }
        setIsOpen(true);
        return action(await waiting);
      };
      if (options?.needsPassword) {
        return ask();
      }
      try {
        return await action();
      } catch (error) {
        if (!hasCode(error, "reauth_required")) {
          throw error;
        }
        return ask();
      }
    },
    [queue],
  );

  const finish = (error?: unknown, password?: string) => {
    setIsOpen(false);
    setIsPasswordOnly(false);
    queue.finish(error, password);
  };

  return (
    <ReauthContext.Provider value={withReauth}>
      {children}
      <ReauthDialog
        open={isOpen}
        isPasswordOnly={isPasswordOnly}
        onDone={(password) => finish(undefined, password)}
        onCancel={() => finish(cancelledReauth())}
      />
    </ReauthContext.Provider>
  );
}

export function useReauth(): WithReauth {
  const value = useContext(ReauthContext);
  if (!value) {
    throw new Error("useReauth needs the ReauthProvider of the layout");
  }
  return value;
}
