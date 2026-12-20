import "server-only";
import publicHistory from "../../../../api/scripts/me/testnet-history.json";
import manifest from "../../../../api/scripts/me/testnet.json";
import { replayData } from "./replay";

export const { record, replay } = replayData(publicHistory, manifest);
