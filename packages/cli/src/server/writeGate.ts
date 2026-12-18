/** Studio saves a file, then claims the save in a second request. */
const CLAIM_FOLLOWS_WITHIN_MS = 500;
const POLL_MS = 25;

export interface WriteGate {
  begin(kind: "write" | "claim"): Promise<() => void>;
  /** Holds new writes, not claims, until the returned call. */
  shut(): () => void;
  quiet(): boolean;
  quietBy(deadline: number): Promise<boolean>;
}

export function createWriteGate(): WriteGate {
  let inFlight = 0;
  let lastWriteEndedAt = Number.NEGATIVE_INFINITY;
  let reopened: Promise<void> | null = null;
  const quiet = () =>
    inFlight === 0 && performance.now() - lastWriteEndedAt >= CLAIM_FOLLOWS_WITHIN_MS;

  return {
    quiet,
    begin: async (kind) => {
      while (reopened && kind === "write") await reopened;
      inFlight += 1;
      return () => {
        inFlight -= 1;
        if (kind === "write") lastWriteEndedAt = performance.now();
      };
    },
    shut: () => {
      let open = () => {};
      reopened = new Promise<void>((resolve) => (open = resolve));
      return () => {
        reopened = null;
        open();
      };
    },
    quietBy: async (deadline) => {
      while (!quiet()) {
        if (performance.now() >= deadline) return false;
        await new Promise((settle) => setTimeout(settle, POLL_MS));
      }
      return true;
    },
  };
}
