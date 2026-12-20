import { required } from "../required";

export const netFlow = {
  notDeployed: "Novera isn’t deployed on Monad Testnet yet",
  wrongNetwork: required.wrongNetwork,
  manualSwitch:
    "Your wallet can’t switch automatically. Open it and choose Monad Testnet (chain ID 10143).",
  rpcDown: "Monad Testnet isn’t responding. Nothing was sent.",
  "rpcDown.readOnly":
    "Showing the last data we loaded. Onchain actions are paused here until the connection returns. Your funds stay in the Novera contract.",
  linkUnavailable: "We can’t load this link right now.",
  offline: "You’re offline. Novera will reconnect when your connection is back.",
  maintenance:
    "Novera is being updated until about {endTime}. Your funds stay in the Novera contract on Monad Testnet, and nothing you’ve earned changes during maintenance.",
} as const satisfies Record<string, string>;
